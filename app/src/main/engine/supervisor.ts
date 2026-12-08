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
  /** Time allowed for the initial `jobs.resume_all` after a (re)start. Default 30 s. */
  startupTimeoutMs?: number;
  /** After the engine process exits, how long to wait for its stdio to close before failing pending calls
   *  (a grandchild such as ffmpeg may hold the pipes open). Default 2 s. */
  exitGraceMs?: number;
  /** Max engine stdout line length; default 64 MB. An oversize line kills the engine. */
  maxLineLength?: number;
  /** Engine stderr and non-protocol stdout lines, plus supervisor diagnostics. */
  onStderr?: (text: string) => void;
}

/**
 * Runs the engine as a child process, restarts it after a crash (backoff, rate limited)
 * and calls `jobs.resume_all` after every (re)start.
 * Events: `crashed` (code, signal), `restarted`, `failed`, `resume-failed` (error).
 * A spawn failure (e.g. missing interpreter) takes the same crash/restart/failed path.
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
  private readonly startupTimeoutMs: number;

  constructor(private readonly opts: SupervisorOptions) {
    super();
    this.backoff = opts.backoffMs ?? [1000, 2000, 5000];
    this.maxRestarts = opts.maxRestarts ?? 5;
    this.windowMs = opts.windowMs ?? 10 * 60 * 1000;
    this.startupTimeoutMs = opts.startupTimeoutMs ?? 30_000;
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
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.failed = false;
    this.crashTimes = [];
    await this.spawnEngine();
  }

  private async spawnEngine(): Promise<ChildProcess> {
    const o = this.opts;
    this.rpc?.close(new EngineExited("engine replaced"));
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
    const rpc = new RpcClient(child.stdin!, child.stdout!, {
      maxLineLength: o.maxLineLength,
      onNonJson: (line) => o.onStderr?.(line + "\n"),
      onFatal: (err) => {
        o.onStderr?.(`${err.message}; killing engine\n`);
        child.kill(); // the normal exit/crash/restart path takes over
      },
    });
    rpc.onNotification((m, p) => this.handlers.forEach((h) => h(m, p)));
    child.stderr!.on("data", (d: Buffer) => o.onStderr?.(d.toString("utf8")));
    this.child = child;
    this.rpc = rpc;

    let dead = false; // `error` (spawn failure) and `exit` must not both trigger the crash path
    let grace: NodeJS.Timeout | undefined;
    const died = (code: number | null, signal: NodeJS.Signals | null) => {
      if (dead) return;
      dead = true;
      if (this.child !== child) return;
      this.child = null;
      if (!this.stopping) this.onCrash(code, signal);
    };
    child.on("error", () => {
      if (child.pid === undefined) {
        rpc.close(new EngineExited("engine failed to spawn"));
        died(null, null);
      }
    });
    child.on("exit", (code, signal) => {
      // stdio may stay open if a grandchild inherited the pipes; do not hang pending calls on it
      grace = setTimeout(() => rpc.close(new EngineExited("engine exited")), o.exitGraceMs ?? 2000);
      died(code, signal);
    });
    child.on("close", () => {
      clearTimeout(grace);
      rpc.close(new EngineExited("engine stdio closed"));
    });

    await this.resume(rpc);
    return child;
  }

  private async resume(rpc: RpcClient): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        rpc.call("jobs.resume_all"),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("jobs.resume_all timed out")), this.startupTimeoutMs);
        }),
      ]);
    } catch (e) {
      if (e instanceof EngineExited) return; // the exit/error handler deals with it
      this.opts.onStderr?.(`jobs.resume_all failed: ${(e as Error).message}\n`);
      this.emit("resume-failed", e);
    } finally {
      clearTimeout(timer);
    }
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
      this.spawnEngine().then(
        (child) => {
          if (!this.stopping && this.child === child) this.emit("restarted");
        },
        (e: unknown) => {
          // spawn threw synchronously (bad args/cwd): same path as a crash
          this.opts.onStderr?.(`engine restart failed: ${(e as Error).message}\n`);
          this.child = null;
          if (!this.stopping) this.onCrash(null, null);
        },
      );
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
