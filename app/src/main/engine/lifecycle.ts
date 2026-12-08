// Thin owner of the EngineSupervisor: starts it once setup has produced current.json, stops it for the
// engine swap, and gives the rest of main one `call` that fails clearly while the engine is down.
// Importable without Electron; the real supervisor is injected from main.ts.
import path from "node:path";
import type { SupervisorOptions } from "./supervisor";

export interface EngineLike {
  start(): Promise<void>;
  stop(): Promise<void>;
  readonly client: {
    call(method: string, params?: Record<string, unknown>, secrets?: Record<string, string>): Promise<unknown>;
  };
  onNotification(cb: (method: string, params: unknown) => void): () => void;
  on(event: "crashed" | "restarted" | "failed" | "resume-failed", cb: (...args: unknown[]) => void): unknown;
}

export interface LifecycleDeps {
  /** Contents of current.json (only what is needed), or null when setup has not finished. */
  readCurrent(): Promise<{ path: string; python: string } | null>;
  createSupervisor(opts: SupervisorOptions): EngineLike;
  appData: string;
  engineSrcDir: string;
  getLibraryRoot(): string;
  /** Every engine notification (job.progress, obs.recording_ready, ...). */
  onNotification(method: string, params: unknown): void;
  /** Called after each successful engine start. */
  onStarted?(): void;
  log(message: string): void;
}

export class EngineLifecycle {
  private sup: EngineLike | null = null;
  private key: string | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: LifecycleDeps) {}

  get running(): boolean {
    return this.sup !== null;
  }

  /** Serialise start/stop so overlapping setup events cannot spawn two engines. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Start the engine from current.json if it is not already running that engine; restart if it changed. */
  sync(): Promise<void> {
    return this.enqueue(async () => {
      const cur = await this.deps.readCurrent();
      if (!cur) return;
      const key = `${cur.path}\0${cur.python}`;
      if (this.sup && this.key === key) return;
      await this.stopNow();
      const d = this.deps;
      const sup = d.createSupervisor({
        pythonPath: cur.python,
        engineSrcDir: d.engineSrcDir,
        extraPythonPath: [path.join(cur.path, "deps")],
        cwd: d.appData,
        env: { JUMUAH_DATA_DIR: d.appData, JUMUAH_LIBRARY_DIR: d.getLibraryRoot() },
        onStderr: (t) => d.log(`[engine] ${t.trimEnd()}`),
      });
      sup.onNotification((m, p) => d.onNotification(m, p));
      sup.on("crashed", (code, signal) => d.log(`engine crashed (code ${String(code)}, signal ${String(signal)})`));
      sup.on("failed", () => d.log("engine failed repeatedly; giving up until the app restarts"));
      sup.on("restarted", () => {
        d.log("engine restarted");
        d.onStarted?.();
      });
      this.sup = sup;
      this.key = key;
      try {
        await sup.start();
      } catch (e) {
        this.sup = null;
        this.key = null;
        throw e;
      }
      d.onStarted?.();
    });
  }

  private async stopNow(): Promise<void> {
    const sup = this.sup;
    this.sup = null;
    this.key = null;
    if (sup) await sup.stop();
  }

  /** provision's beforeSwap: the engine directory is about to be renamed, so stop the engine first. */
  beforeSwap(): Promise<void> {
    return this.enqueue(() => this.stopNow());
  }

  stop(): Promise<void> {
    return this.beforeSwap();
  }

  /** Rejects with `Error("engine not running")` while no engine is running. */
  call<T = unknown>(method: string, params?: Record<string, unknown>, secrets?: Record<string, string>): Promise<T> {
    const sup = this.sup;
    if (!sup) return Promise.reject(new Error("engine not running"));
    return sup.client.call(method, params, secrets) as Promise<T>;
  }
}
