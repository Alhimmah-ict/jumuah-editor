import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { delimiter } from "node:path";
import { EngineExited, type NotificationHandler, RpcClient } from "./rpcClient";

export interface SupervisorOptions {
  /** Python interpreter (absolute path; may contain spaces/non-ASCII). */
  pythonPath: string;
  /** Directory containing the `jumuah_engine` package; first entry of PYTHONPATH. */
  engineSrcDir: string;
  /** Working directory of the engine process. */
  cwd: string;
  /** Extra PYTHONPATH entries after engineSrcDir (e.g. a directory of installed dependencies). */
  extraPythonPath?: string[];
  /** Extra environment variables (e.g. JUMUAH_DATA_DIR). Never put secrets here. */
  env?: Record<string, string>;
  /** Override the interpreter arguments (tests). Default: ["-m", "jumuah_engine", "serve"]. */
  args?: string[];
  /** Restart delays in ms; the last one repeats. Default 1 s, 2 s, 5 s. */
  backoffMs?: number[];
  /** Max restarts within `windowMs`. Default 5. */
  maxRestarts?: number;
  /** Default 10 minutes. */
  windowMs?: number;
  onStderr?: (text: string) => void;
}

/**
 * Runs the engine as a child process, restarts it after a crash (backoff, rate limited)
 * and calls `jobs.resume_all` after every (re)start.
 * Events: `crashed` (code, signal), `restarted`, `failed`.
 */
export class EngineSupervisor extends EventEmitter {
  private child: ChildProcess | null = null;
  private rpc: RpcClient | null = null;
  private stopping = false;
  private failed = false;
  private crashTimes: number[] = [];
  private timer: NodeJS.Timeout | null = null;
  private readonly handlers = new Set<NotificationHandler>();
  private readonly backoff: number[];
  private readonly maxRestarts: number;
  private readonly windowMs: number;

  constructor(private readonly opts: SupervisorOptions) {
    super();
    this.backoff = opts.backoffMs ?? [1000, 2000, 5000];
    this.maxRestarts = opts.maxRestarts ?? 5;
    this.windowMs = opts.windowMs ?? 10 * 60 * 1000;
  }

  get client(): RpcClient {
    if (!this.rpc) throw new EngineExited("engine not running");
    return this.rpc;
  }

  /** Notifications survive restarts (unlike `client.onNotification`). */
  onNotification(cb: NotificationHandler): () => void {
    this.handlers.add(cb);
    return () => this.handlers.delete(cb);
  }

  async start(): Promise<void> {
    this.stopping = false;
    this.failed = false;
    await this.spawnEngine();
  }

  private async spawnEngine(): Promise<void> {
    const o = this.opts;
    const child = spawn(o.pythonPath, o.args ?? ["-m", "jumuah_engine", "serve"], {
      cwd: o.cwd,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        ...o.env,
        PYTHONPATH: [o.engineSrcDir, ...(o.extraPythonPath ?? [])].join(delimiter),
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
        PYTHONUNBUFFERED: "1",
      },
    });
    const rpc = new RpcClient(child.stdin!, child.stdout!);
    rpc.onNotification((m, p) => this.handlers.forEach((h) => h(m, p)));
    child.stderr!.on("data", (d: Buffer) => o.onStderr?.(d.toString("utf8")));
    child.on("error", () => rpc.close(new EngineExited("engine failed to spawn")));
    child.on("exit", (code, signal) => {
      rpc.close(new EngineExited(`engine exited (code ${code}, signal ${signal})`));
      if (this.child !== child) return;
      this.child = null;
      if (!this.stopping) this.onCrash(code, signal);
    });
    this.child = child;
    this.rpc = rpc;
    await rpc.call("jobs.resume_all").catch(() => undefined); // a crash here is handled by `exit`
  }

  private onCrash(code: number | null, signal: NodeJS.Signals | null): void {
    this.emit("crashed", code, signal);
    const now = Date.now();
    this.crashTimes = this.crashTimes.filter((t) => now - t < this.windowMs);
    if (this.crashTimes.length >= this.maxRestarts) {
      this.failed = true;
      this.emit("failed");
      return;
    }
    const delay = this.backoff[Math.min(this.crashTimes.length, this.backoff.length - 1)];
    this.crashTimes.push(now);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.stopping) return;
      void this.spawnEngine().then(() => this.emit("restarted"));
    }, delay);
  }

  /** PID of the running engine process, if any. */
  get pid(): number | undefined {
    return this.child?.pid;
  }

  get hasFailed(): boolean {
    return this.failed;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const kill = setTimeout(() => child.kill(), 2000);
      child.once("exit", () => {
        clearTimeout(kill);
        resolve();
      });
      child.stdin?.end(); // EOF ends the engine's serve loop
    });
  }
}
