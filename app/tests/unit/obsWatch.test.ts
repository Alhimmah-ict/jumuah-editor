import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockReason, type ObsStatus } from "../../src/main/guard/schedule";
import { ObsConnectSchema, ObsWatch, localDate, type ObsWatchDeps } from "../../src/main/obs/watch";
import type { Settings } from "../../src/main/settings";

let root: string;
let obsDir: string;
let libDir: string;
beforeEach(() => {
  vi.useFakeTimers();
  root = mkdtempSync(path.join(tmpdir(), "jumuah-obs-é "));
  obsDir = path.join(root, "obs rec");
  libDir = path.join(root, "library");
  mkdirSync(obsDir);
  mkdirSync(libDir);
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

type Call = [string, Record<string, unknown> | undefined, Record<string, string> | undefined];

function make(opts: {
  settings?: Partial<Settings>;
  status?: { connected: boolean; streaming: boolean; recording: boolean };
  connectFails?: boolean;
  check?: { auto_record_when_streaming: boolean | null; record_folder: string | null };
  /** Methods whose promise never settles (a hung OBS). */
  hang?: string[];
  engineDown?: boolean;
}) {
  let settings: Settings = {
    libraryRoot: libDir,
    obsFolders: [obsDir],
    obsConfigured: true,
    obsHost: "localhost",
    obsPort: 4455,
    ...opts.settings,
  };
  const calls: Call[] = [];
  const emitted: ObsStatus[] = [];
  const logs: string[] = [];
  let connected = false;
  const secrets = new Map<string, string>([["obs_password", "pw"]]);
  const deps: ObsWatchDeps = {
    call: async (method, params, sec) => {
      calls.push([method, params, sec]);
      if (opts.engineDown) throw new Error("engine not running");
      if (opts.hang?.includes(method)) return new Promise(() => {});
      switch (method) {
        case "obs.connect":
          if (opts.connectFails) throw new Error("connection refused");
          connected = true;
          return { ok: true };
        case "obs.status":
          return connected ? (opts.status ?? { connected: true, streaming: false, recording: false }) : { connected: false, streaming: false, recording: false };
        case "obs.check_settings":
          return opts.check ?? { auto_record_when_streaming: true, record_folder: obsDir };
        case "projects.import":
          return { duplicate: false, project: { id: "p" } };
        default:
          throw new Error(`unexpected ${method}`);
      }
    },
    getSettings: () => settings,
    updateSettings: (patch) => (settings = { ...settings, ...patch }),
    getSecret: async (n) => secrets.get(n) ?? null,
    setSecret: async (n, v) => void secrets.set(n, v),
    emit: (s) => emitted.push(s),
    log: (m) => logs.push(m),
  };
  const watch = new ObsWatch(deps);
  return { watch, calls, emitted, logs, settings: () => settings, secrets };
}

const imports = (calls: Call[]) => calls.filter((c) => c[0] === "projects.import");

describe("ObsWatch polling", () => {
  it("poll emits status every 10 s (fake timers)", async () => {
    const { watch, calls, emitted } = make({});
    await watch.start();
    const base = emitted.length;
    expect(base).toBeGreaterThanOrEqual(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(emitted.length).toBe(base + 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(emitted.length).toBe(base + 2);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(emitted.length).toBe(base + 2);
    expect(calls.filter((c) => c[0] === "obs.status").length).toBeGreaterThanOrEqual(base + 2);
    watch.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(emitted.length).toBe(base + 2);
  });

  it("connects on start with the stored password via secrets, never params", async () => {
    const { watch, calls } = make({});
    await watch.start();
    const c = calls.find((x) => x[0] === "obs.connect")!;
    expect(c[1]).toEqual({ host: "localhost", port: 4455 });
    expect(c[2]).toEqual({ obs_password: "pw" });
    expect(JSON.stringify(c[1])).not.toContain("pw");
    watch.stop();
  });

  it("app start while OBS recording -> blockReason obs_active on first poll", async () => {
    const { watch } = make({ status: { connected: true, streaming: false, recording: true } });
    await watch.start();
    expect(blockReason(new Date("2026-12-08T10:00:00Z"), watch.getStatus())).toBe("obs_active");
    watch.stop();
  });

  it("OBS configured but refused -> obs_unknown", async () => {
    const { watch } = make({ connectFails: true });
    await watch.start();
    expect(watch.getStatus()).toEqual({ configured: true, connected: false, streaming: false, recording: false });
    expect(blockReason(new Date("2026-12-08T10:00:00Z"), watch.getStatus())).toBe("obs_unknown");
    watch.stop();
  });

  it("configured but not yet polled counts as unknown, not configured-false", () => {
    const { watch } = make({});
    expect(blockReason(new Date("2026-12-08T10:00:00Z"), watch.getStatus())).toBe("obs_unknown");
  });

  it("not configured: no engine calls, status unconfigured", async () => {
    const { watch, calls } = make({ settings: { obsConfigured: false } });
    await watch.start();
    expect(calls).toHaveLength(0);
    expect(watch.getStatus().configured).toBe(false);
    watch.stop();
  });

  it("engine down during poll yields disconnected, no throw", async () => {
    const { watch } = make({ engineDown: true });
    await watch.start();
    expect(watch.getStatus()).toMatchObject({ configured: true, connected: false });
    watch.stop();
  });

  it("a hung obs.status times out after 8 s, falls back to disconnected, and polling continues", async () => {
    const { watch, emitted } = make({ hang: ["obs.status"] });
    const started = watch.start();
    await vi.advanceTimersByTimeAsync(7_999);
    expect(emitted).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await started;
    expect(emitted).toHaveLength(1);
    expect(watch.getStatus()).toEqual({ configured: true, connected: false, streaming: false, recording: false });
    await vi.advanceTimersByTimeAsync(10_000 + 8_000);
    expect(emitted.length).toBeGreaterThanOrEqual(2); // not pinned by the earlier hang
    watch.stop();
  });

  it("a hung obs.connect on the poll path also times out", async () => {
    const { watch, emitted } = make({ hang: ["obs.connect"] });
    const started = watch.start();
    await vi.advanceTimersByTimeAsync(8_000);
    await started;
    expect(emitted).toHaveLength(1);
    expect(watch.getStatus().connected).toBe(false);
    watch.stop();
  });

  it("stop() during the first poll leaves no interval running", async () => {
    const { watch, emitted } = make({ hang: ["obs.status"] });
    const started = watch.start();
    await vi.advanceTimersByTimeAsync(100);
    watch.stop();
    await vi.advanceTimersByTimeAsync(8_000);
    await started;
    const n = emitted.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(emitted.length).toBe(n);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("ObsWatch recording_ready", () => {
  it("recording_ready outside obsFolders rejected", async () => {
    const { watch, calls, logs } = make({});
    const outside = path.join(root, "elsewhere.mkv");
    writeFileSync(outside, "x");
    const r = await watch.onRecordingReady({ path: outside, recorded_at_local: "2026-12-04T12:00:00" });
    expect(r.imported).toBe(false);
    expect(imports(calls)).toHaveLength(0);
    expect(logs.join("\n")).toMatch(/outside/i);
  });

  it("a sibling folder sharing a prefix is outside", async () => {
    const { watch, calls } = make({});
    const sib = path.join(root, "obs rec2");
    mkdirSync(sib);
    const f = path.join(sib, "a.mkv");
    writeFileSync(f, "x");
    expect((await watch.onRecordingReady({ path: f, recorded_at_local: "2026-12-04T12:00:00" })).imported).toBe(false);
    expect(imports(calls)).toHaveLength(0);
  });

  it("recording_ready inside -> projects.import with friday_date from local time", async () => {
    const { watch, calls } = make({});
    const f = path.join(obsDir, "2026-12-04 11-58-01.mkv");
    writeFileSync(f, "x");
    // 23:30 local on the 4th: a UTC conversion would roll to the 5th
    const r = await watch.onRecordingReady({ path: f, recorded_at_local: "2026-12-04T23:30:00", duration_s: 5 });
    expect(r.imported).toBe(true);
    const [, params] = imports(calls)[0];
    expect(params?.friday_date).toBe("2026-12-04");
    expect(typeof params?.path).toBe("string");
    expect(path.basename(params?.path as string)).toBe("2026-12-04 11-58-01.mkv");
  });

  it("falls back to the file's local mtime date when recorded_at_local is missing", async () => {
    const { watch, calls } = make({});
    const f = path.join(obsDir, "a.mkv");
    writeFileSync(f, "x");
    const when = new Date(2026, 11, 4, 23, 30, 0);
    utimesSync(f, when, when);
    await watch.onRecordingReady({ path: f });
    expect(imports(calls)[0][1]?.friday_date).toBe("2026-12-04");
  });

  it("empty obsFolders: record_folder from check_settings is stored, then used", async () => {
    const m = make({ settings: { obsFolders: [] } });
    const f = path.join(obsDir, "a.mkv");
    writeFileSync(f, "x");
    await m.watch.start();
    const r = await m.watch.onRecordingReady({ path: f, recorded_at_local: "2026-12-04T12:00:00" });
    expect(r.imported).toBe(true);
    expect(m.settings().obsFolders).toEqual([obsDir]);
    expect(m.calls.some((c) => c[0] === "obs.check_settings")).toBe(true);
    m.watch.stop();
  });

  it("record_folder that is relative or a filesystem root is not stored", async () => {
    for (const bad of ["relative/dir", path.parse(root).root]) {
      const m = make({ settings: { obsFolders: [] }, check: { auto_record_when_streaming: true, record_folder: bad } });
      const f = path.join(obsDir, "a.mkv");
      writeFileSync(f, "x");
      expect((await m.watch.onRecordingReady({ path: f, recorded_at_local: "2026-12-04T12:00:00" })).imported).toBe(false);
      expect(m.settings().obsFolders).toEqual([]);
      expect(imports(m.calls)).toHaveLength(0);
    }
  });

  it("empty obsFolders and no record_folder: refused", async () => {
    const m = make({ settings: { obsFolders: [] }, check: { auto_record_when_streaming: null, record_folder: null } });
    const f = path.join(obsDir, "a.mkv");
    writeFileSync(f, "x");
    expect((await m.watch.onRecordingReady({ path: f, recorded_at_local: "2026-12-04T12:00:00" })).imported).toBe(false);
    expect(imports(m.calls)).toHaveLength(0);
  });

  it("malformed notification payload is ignored", async () => {
    const { watch, calls } = make({});
    expect((await watch.onRecordingReady({ nope: 1 })).imported).toBe(false);
    expect(imports(calls)).toHaveLength(0);
  });

  it("recording_invalid is only logged", () => {
    const { watch, logs, calls } = make({});
    watch.handleNotification("obs.recording_invalid", { path: "/x/y.mkv" });
    expect(logs.join("\n")).toMatch(/invalid/i);
    expect(calls).toHaveLength(0);
  });
});

describe("ObsWatch.importUnderRoots (projects.import IPC)", () => {
  it("accepts library and obs folder paths, rejects others", async () => {
    const { watch, calls } = make({});
    const a = path.join(obsDir, "a.mkv");
    const b = path.join(libDir, "b.mp4");
    const c = path.join(root, "c.mp4");
    for (const f of [a, b, c]) writeFileSync(f, "x");
    await watch.importUnderRoots(a, "2026-12-04");
    await watch.importUnderRoots(b, "2026-12-04");
    await expect(watch.importUnderRoots(c, "2026-12-04")).rejects.toThrow(/not allowed/i);
    await expect(watch.importUnderRoots(path.join(obsDir, "..", "c.mp4"), "2026-12-04")).rejects.toThrow(/not allowed/i);
    expect(imports(calls)).toHaveLength(2);
  });
});

describe("ObsWatch.connect", () => {
  it("stores the secret, sets obsConfigured, connects, returns status + check", async () => {
    const m = make({ settings: { obsConfigured: false } });
    const r = await m.watch.connect({ host: "192.168.1.5", port: 4456, password: "s3cret" });
    expect(m.secrets.get("obs_password")).toBe("s3cret");
    expect(m.settings().obsConfigured).toBe(true);
    expect(m.settings()).toMatchObject({ obsHost: "192.168.1.5", obsPort: 4456 });
    expect(JSON.stringify(m.settings())).not.toContain("s3cret");
    const c = m.calls.find((x) => x[0] === "obs.connect")!;
    expect(c[1]).toEqual({ host: "192.168.1.5", port: 4456 });
    expect(c[2]).toEqual({ obs_password: "s3cret" });
    expect(r.status.connected).toBe(true);
    expect(r.check?.auto_record_when_streaming).toBe(true);
  });

  it("a refused connection returns the error and a disconnected status, stays configured", async () => {
    const m = make({ settings: { obsConfigured: false }, connectFails: true });
    const r = await m.watch.connect({ host: "localhost", port: 4455, password: "x" });
    expect(r.status).toMatchObject({ configured: true, connected: false });
    expect(r.error).toMatch(/refused/);
    expect(r.check).toBeNull();
  });

  it("when the secret cannot be stored nothing is configured", async () => {
    const m = make({ settings: { obsConfigured: false } });
    (m.watch as unknown as { deps: ObsWatchDeps }).deps.setSecret = async () => {
      throw new Error("Secure storage is not available");
    };
    await expect(m.watch.connect({ host: "localhost", port: 4455, password: "x" })).rejects.toThrow(/secure storage/i);
    expect(m.settings().obsConfigured).toBe(false);
  });
});

describe("ObsConnectSchema", () => {
  it("defaults host and port", () => {
    expect(ObsConnectSchema.parse({ password: "p" })).toEqual({ host: "localhost", port: 4455, password: "p" });
  });
  it("rejects empty password, bad host, bad port", () => {
    expect(() => ObsConnectSchema.parse({ password: "" })).toThrow();
    expect(() => ObsConnectSchema.parse({ password: "p", host: "evil.com/x?y" })).toThrow();
    expect(() => ObsConnectSchema.parse({ password: "p", host: "a b" })).toThrow();
    expect(() => ObsConnectSchema.parse({ password: "p", host: "" })).toThrow();
    expect(() => ObsConnectSchema.parse({ password: "p", port: 0 })).toThrow();
    expect(() => ObsConnectSchema.parse({ password: "p", port: 65536 })).toThrow();
    expect(() => ObsConnectSchema.parse({ password: "p", port: 1.5 })).toThrow();
  });
  it("accepts hostnames, IPv4 and IPv6", () => {
    for (const host of ["obs-pc", "studio.local", "10.0.0.7", "::1"]) expect(ObsConnectSchema.parse({ password: "p", host }).host).toBe(host);
  });
});

describe("localDate", () => {
  it("formats the local calendar date", () => {
    expect(localDate(new Date(2026, 0, 2, 23, 59))).toBe("2026-01-02");
  });
});
