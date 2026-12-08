// OBS status polling and recording import. No Electron imports: everything is injected so this is unit-testable.
import { isIP } from "node:net";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ObsStatus } from "../guard/schedule";
import { insideRoots } from "../media/protocol";
import type { Settings } from "../settings";

export const POLL_MS = 10_000;
export const CALL_TIMEOUT_MS = 8_000;
export const OBS_PASSWORD = "obs_password";

const HOSTNAME = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

export const ObsConnectSchema = z.object({
  host: z
    .string()
    .refine((h) => isIP(h) !== 0 || HOSTNAME.test(h), "invalid host")
    .default("localhost"),
  port: z.number().int().min(1).max(65535).default(4455),
  /** Never empty (global constraint). */
  password: z.string().min(1),
});
export type ObsConnectInput = z.infer<typeof ObsConnectSchema>;

export const FridayDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
  }, "invalid date");

const ReadySchema = z.object({ path: z.string().min(1), recorded_at_local: z.string().optional() }).passthrough();

export interface ObsCheck {
  auto_record_when_streaming: boolean | null;
  record_folder: string | null;
}
export interface ConnectResult {
  status: ObsStatus;
  check: ObsCheck | null;
  error?: string;
}
export type ImportOutcome = { imported: true; result: unknown } | { imported: false; reason: string };

export interface ObsWatchDeps {
  call(method: string, params?: Record<string, unknown>, secrets?: Record<string, string>): Promise<unknown>;
  getSettings(): Settings;
  updateSettings(patch: Partial<Settings>): Settings;
  getSecret(name: string): Promise<string | null>;
  setSecret(name: string, value: string): Promise<void>;
  emit(status: ObsStatus): void;
  log(message: string): void;
  timers?: { setInterval(fn: () => void, ms: number): unknown; clearInterval(handle: unknown): void };
}

/** Local calendar date, YYYY-MM-DD (never via UTC). */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The date part of an OBS local timestamp such as 2026-12-04T23:30:00; null if not a real date. */
function dateFromLocal(s: string | undefined): string | null {
  const m = s && /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/.exec(s);
  return m && FridayDateSchema.safeParse(m[1]).success ? m[1] : null;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export class ObsWatch {
  private status: ObsStatus;
  private handle: unknown = null;
  private polling: Promise<void> | null = null;
  private gen = 0;

  constructor(private readonly deps: ObsWatchDeps) {
    this.status = this.base();
  }

  private base(): ObsStatus {
    return { configured: this.deps.getSettings().obsConfigured, connected: false, streaming: false, recording: false };
  }

  /** Configured from settings. A configured OBS that is not reachable is connected:false (-> obs_unknown). */
  getStatus(): ObsStatus {
    return this.status.configured === this.deps.getSettings().obsConfigured ? this.status : { ...this.base() };
  }

  async start(): Promise<void> {
    this.stop();
    const gen = this.gen;
    await this.pollNow();
    if (gen !== this.gen) return; // stop() (or another start()) ran while the first poll was in flight
    const t = this.deps.timers ?? { setInterval: (fn, ms) => setInterval(fn, ms), clearInterval: (h) => clearInterval(h as NodeJS.Timeout) };
    this.handle = t.setInterval(() => void this.pollNow(), POLL_MS);
  }

  stop(): void {
    this.gen++;
    if (this.handle === null) return;
    const t = this.deps.timers ?? { clearInterval: (h: unknown) => clearInterval(h as NodeJS.Timeout) };
    t.clearInterval(this.handle);
    this.handle = null;
  }

  /** One poll (overlapping calls share the in-flight one). */
  pollNow(): Promise<void> {
    this.polling ??= this.poll().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async poll(): Promise<void> {
    const next = this.base();
    if (next.configured) {
      try {
        let r = parseStatus(await this.rpc("obs.status"));
        if (!r.connected && (await this.tryConnect())) r = parseStatus(await this.rpc("obs.status"));
        if (r.connected) Object.assign(next, r);
      } catch (e) {
        this.deps.log(`obs status poll failed: ${errText(e)}`);
      }
    }
    this.status = next;
    this.deps.emit(next);
  }

  /** An engine call that gives up after CALL_TIMEOUT_MS, so a hung OBS cannot pin the poll forever. */
  private rpc(method: string, params?: Record<string, unknown>, secrets?: Record<string, string>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), CALL_TIMEOUT_MS);
      this.deps.call(method, params, secrets).then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e: unknown) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  }

  private async tryConnect(): Promise<boolean> {
    const s = this.deps.getSettings();
    try {
      const password = await this.deps.getSecret(OBS_PASSWORD);
      if (!password) {
        this.deps.log("OBS is configured but no stored password is available");
        return false;
      }
      await this.rpc("obs.connect", { host: s.obsHost, port: s.obsPort }, { [OBS_PASSWORD]: password });
      return true;
    } catch (e) {
      this.deps.log(`obs connect failed: ${errText(e)}`);
      return false;
    }
  }

  /** Test-connection flow. The secret is stored first; if that fails nothing is configured. */
  async connect(input: ObsConnectInput): Promise<ConnectResult> {
    await this.deps.setSecret(OBS_PASSWORD, input.password);
    this.deps.updateSettings({ obsConfigured: true, obsHost: input.host, obsPort: input.port });
    let error: string | undefined;
    try {
      await this.rpc("obs.connect", { host: input.host, port: input.port }, { [OBS_PASSWORD]: input.password });
    } catch (e) {
      error = errText(e);
    }
    await this.pollNow();
    let check: ObsCheck | null = null;
    if (!error) {
      try {
        check = parseCheck(await this.deps.call("obs.check_settings"));
      } catch (e) {
        error = errText(e);
      }
    }
    return { status: this.getStatus(), check, ...(error ? { error } : {}) };
  }

  handleNotification(method: string, params: unknown): void {
    if (method === "obs.recording_ready") {
      this.onRecordingReady(params).catch((e: unknown) => this.deps.log(`recording import failed: ${errText(e)}`));
    } else if (method === "obs.recording_invalid") {
      const p = (params ?? {}) as { path?: unknown };
      this.deps.log(`OBS recording invalid, not imported: ${typeof p.path === "string" ? p.path : "(unknown path)"}`);
    }
  }

  async onRecordingReady(params: unknown): Promise<ImportOutcome> {
    const parsed = ReadySchema.safeParse(params);
    if (!parsed.success) return this.refuse("malformed obs.recording_ready notification");
    const { path: raw, recorded_at_local } = parsed.data;
    let file: string;
    try {
      file = await realpath(raw);
    } catch {
      return this.refuse(`recording not found: ${raw}`);
    }
    let settings = this.deps.getSettings();
    if (settings.obsFolders.length === 0) {
      try {
        const folder = parseCheck(await this.rpc("obs.check_settings")).record_folder;
        if (folder && usableFolder(folder)) settings = this.deps.updateSettings({ obsFolders: [folder] });
      } catch (e) {
        this.deps.log(`could not read OBS record folder: ${errText(e)}`);
      }
    }
    if (!(await insideRoots(file, settings.obsFolders))) return this.refuse(`recording outside the OBS folders was refused: ${raw}`);
    const date = dateFromLocal(recorded_at_local) ?? localDate((await stat(file)).mtime);
    return this.importFile(file, date);
  }

  private refuse(reason: string): ImportOutcome {
    this.deps.log(reason);
    return { imported: false, reason };
  }

  /** Caller has validated the path. */
  async importFile(file: string, fridayDate: string): Promise<ImportOutcome> {
    const result = await this.deps.call("projects.import", { path: file, friday_date: fridayDate });
    return { imported: true, result };
  }

  /** For the projects.import IPC: only paths under obsFolders or libraryRoot. */
  async importUnderRoots(p: string, fridayDate: string): Promise<unknown> {
    if (!path.isAbsolute(p)) throw new Error("path not allowed");
    let file: string;
    try {
      file = await realpath(p);
    } catch {
      throw new Error("path not allowed");
    }
    const s = this.deps.getSettings();
    if (!(await insideRoots(file, [s.libraryRoot, ...s.obsFolders]))) throw new Error("path not allowed");
    return (await this.importFile(file, fridayDate) as { result: unknown }).result;
  }
}

/** A record folder is only trusted when it is absolute and not a filesystem root (e.g. "/" or "C:\"). */
export function usableFolder(folder: string): boolean {
  if (!path.isAbsolute(folder)) return false;
  const resolved = path.resolve(folder);
  return resolved !== path.parse(resolved).root;
}

function parseStatus(v: unknown): { connected: boolean; streaming: boolean; recording: boolean } {
  const o = (v ?? {}) as Record<string, unknown>;
  const connected = o.connected === true;
  return { connected, streaming: connected && o.streaming === true, recording: connected && o.recording === true };
}

function parseCheck(v: unknown): ObsCheck {
  const o = (v ?? {}) as Record<string, unknown>;
  return {
    auto_record_when_streaming: typeof o.auto_record_when_streaming === "boolean" ? o.auto_record_when_streaming : null,
    record_folder: typeof o.record_folder === "string" && o.record_folder ? o.record_folder : null,
  };
}
