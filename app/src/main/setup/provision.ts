import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import * as fsp from "node:fs/promises";
import { constants as osConstants, setPriority as osSetPriority } from "node:os";
import { posix, win32 } from "node:path";
import { blockReason, type BlockReason, type ObsStatus } from "../guard/schedule";
import { uvBinary, type AppPaths, type Platform } from "../paths";
import type { PreflightResult } from "./preflight";

/*
 * Atomic engine provisioning. Nothing here creates a virtualenv: dependencies are
 * installed with `uv pip install --target <engine>/deps` and the engine runs with PYTHONPATH.
 *
 * Progress state (so a deferred run can resume at the first unfinished step) lives in a small
 * file `<engineRoot>/provision-<version>.json`, outside the engine dir. It is deleted on
 * success and on any non-deferral failure, so a failed attempt restarts from scratch and a
 * stale engine dir (no `selftest.ok` marker) is removed first. The uv cache and the ffmpeg
 * download dir are never removed, so finished downloads are reused.
 */

export interface RunSpec {
  cmd: string;
  args: string[];
  env: Record<string, string>;
  lowPriority: boolean;
}
export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type Runner = (spec: RunSpec) => Promise<RunResult>;

export interface ProvisionFs {
  readFile: typeof fsp.readFile;
  writeFile: typeof fsp.writeFile;
  mkdir: typeof fsp.mkdir;
  readdir: typeof fsp.readdir;
  rm: typeof fsp.rm;
  stat: typeof fsp.stat;
  rename: typeof fsp.rename;
  open: typeof fsp.open;
}

export interface EngineRef {
  version: string;
  path: string;
  backend: string;
  python: string;
}
export interface CurrentJson extends EngineRef {
  previous: EngineRef | null;
}

export const STEPS = ["preflight", "python", "hwprobe", "deps", "ffmpeg", "resign", "selftest", "flip"] as const;
export type StepName = (typeof STEPS)[number];

export type ProvisionResult =
  | { state: "ready"; backend: string; enginePath: string }
  | { state: "deferred"; reason: Exclude<BlockReason, null> }
  | { state: "needs_it"; paths: string[] };

export interface ProvisionDeps {
  platform: Platform;
  paths: AppPaths;
  resourcesPath: string;
  uv: string;
  runner: Runner;
  fs: ProvisionFs;
  preflight: () => Promise<PreflightResult>;
  obs: () => ObsStatus;
  now: () => Date;
  progress: (p: { step: StepName; index: number; total: number }) => void;
  /** Task 12 supplies the real detector. Return blocked paths (or true) when the error is a policy block. */
  /** Diagnostics sink (e.g. a failed best-effort prune). */
  log?: (msg: string) => void;
  isPolicyBlock?: (err: unknown) => boolean | string[];
  /** macOS only (Task 11b). */
  resignTree?: (dir: string) => Promise<void>;
}

const REALFS: ProvisionFs = {
  readFile: fsp.readFile,
  writeFile: fsp.writeFile,
  mkdir: fsp.mkdir,
  readdir: fsp.readdir,
  rm: fsp.rm,
  stat: fsp.stat,
  rename: fsp.rename,
  open: fsp.open,
};
export const realFs = REALFS;

const flavor = (p: Platform) => (p === "win32" ? win32 : posix);

/** `<resources>` is process.resourcesPath, or the repo root (app/..) in dev mode. */
export function resolveUv(resourcesPath: string, platform: Platform, env: Record<string, string | undefined>): string {
  return env.JUMUAH_UV || uvBinary(resourcesPath, platform);
}

export function lowPriorityCommand(platform: Platform, cmd: string, args: string[]): { cmd: string; args: string[] } {
  if (platform === "darwin") return { cmd: "taskpolicy", args: ["-b", cmd, ...args] };
  if (platform === "linux") return { cmd: "nice", args: ["-n", "10", cmd, ...args] };
  return { cmd, args }; // win32: priority is set after spawn
}

export interface SpawnRunnerOpts {
  platform: Platform;
  spawn?: typeof nodeSpawn;
  setPriority?: (pid: number, priority: number) => void;
}

function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete env.PYTHONHOME;
  delete env.VIRTUAL_ENV;
  return env;
}

export function createSpawnRunner(opts: SpawnRunnerOpts): Runner {
  const spawn = opts.spawn ?? nodeSpawn;
  const setPriority = opts.setPriority ?? osSetPriority;
  return (spec) =>
    new Promise<RunResult>((resolve, reject) => {
      const wrapped = spec.lowPriority
        ? lowPriorityCommand(opts.platform, spec.cmd, spec.args)
        : { cmd: spec.cmd, args: spec.args };
      const child: ChildProcess = spawn(wrapped.cmd, wrapped.args, {
        env: cleanEnv(spec.env),
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (spec.lowPriority && opts.platform === "win32" && child.pid !== undefined) {
        try {
          setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
        } catch {
          /* best effort */
        }
      }
      let stdout = "";
      let stderr = "";
      child.stdout?.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
      child.stderr?.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
    });
}

interface State {
  done: StepName[];
  python?: string;
  backend?: string;
}

class StepError extends Error {
  constructor(
    readonly step: StepName,
    message: string,
  ) {
    super(message);
  }
}

async function readJson<T>(fs: ProvisionFs, file: string): Promise<T | null> {
  try {
    return JSON.parse(String(await fs.readFile(file, "utf8"))) as T;
  } catch {
    return null;
  }
}

async function renameRetry(fs: ProvisionFs, from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if ((code !== "EPERM" && code !== "EBUSY") || attempt >= 5) throw e;
      await new Promise((r) => setTimeout(r, 40 * attempt));
    }
  }
}

async function writeAtomic(fs: ProvisionFs, file: string, data: unknown): Promise<void> {
  const tmp = `${file}.tmp`;
  const h = await fs.open(tmp, "w");
  try {
    await h.writeFile(JSON.stringify(data, null, 2), "utf8");
    await h.sync();
  } finally {
    await h.close();
  }
  await renameRetry(fs, tmp, file);
}

const exists = (fs: ProvisionFs, p: string): Promise<boolean> =>
  fs.stat(p).then(
    () => true,
    () => false,
  );

export async function provision(version: string, deps: ProvisionDeps): Promise<ProvisionResult> {
  const { fs, paths, platform } = deps;
  const p = flavor(platform);
  const engineRoot = paths.engineRoot;
  const engineDir = p.join(engineRoot, `engine-${version}`);
  const depsDir = p.join(engineDir, "deps");
  const reqFile = p.join(engineDir, "requirements.txt");
  const stateFile = p.join(engineRoot, `provision-${version}.json`);
  const okFile = p.join(engineDir, "selftest.ok");
  const engineProject = p.join(deps.resourcesPath, "engine");
  const engineSrc = p.join(engineProject, "src");
  const lock = p.join(deps.resourcesPath, "locks", "ffmpeg.lock.json");
  const currentFile = p.join(engineRoot, "current.json");

  const baseEnv = {
    PYTHONUTF8: "1",
    PYTHONIOENCODING: "utf-8",
    PYTHONUNBUFFERED: "1",
    PYTHONNOUSERSITE: "1",
    UV_NO_CONFIG: "1",
  };
  const uvEnv = { ...baseEnv, UV_PYTHON_INSTALL_DIR: paths.pythonDir, UV_CACHE_DIR: paths.uvCache };
  const pyEnv = { ...baseEnv, PYTHONPATH: [engineSrc, depsDir].join(platform === "win32" ? ";" : ":") };

  await fs.mkdir(engineRoot, { recursive: true });

  const verify: Record<StepName, (s: State) => Promise<boolean>> = {
    preflight: async () => true,
    python: async (s) => typeof s.python === "string" && (await exists(fs, s.python)),
    hwprobe: async (s) => typeof s.backend === "string" && s.backend.length > 0,
    deps: async () => (await exists(fs, depsDir)) && (await exists(fs, reqFile)),
    ffmpeg: async () => exists(fs, p.join(paths.ffmpegDir, "paths.json")),
    resign: async () => true,
    selftest: async () => exists(fs, okFile),
    flip: async () => false,
  };
  const plan = STEPS.filter((s) => s !== "resign" || (platform === "darwin" && deps.resignTree));
  /** Longest prefix of the plan whose recorded steps are all present and whose outputs still exist. */
  const validPrefix = async (s: State): Promise<StepName[]> => {
    const out: StepName[] = [];
    for (const step of plan) {
      if (!s.done.includes(step) || !(await verify[step](s))) break;
      out.push(step);
    }
    return out;
  };

  const safePrune = async (cur: CurrentJson): Promise<void> => {
    try {
      await prune(fs, engineRoot, cur, platform);
    } catch (e) {
      deps.log?.(`prune failed (will retry next run): ${String(e)}`);
    }
  };

  /** All recorded outputs of an installed engine exist and a fresh selftest passes. */
  const healthy = async (ref: EngineRef): Promise<boolean> => {
    const ok = await verifyAll({ done: [], python: ref.python, backend: ref.backend });
    if (!ok) return false;
    try {
      const r = await deps.runner({
        cmd: ref.python, args: ["-m", "jumuah_engine", "--selftest"], env: pyEnv, lowPriority: true,
      });
      return r.code === 0;
    } catch {
      return false;
    }
  };
  const verifyAll = async (s: State): Promise<boolean> => {
    for (const step of plan) {
      if (step === "flip") continue;
      if (!(await verify[step](s))) return false;
    }
    return true;
  };

  const currentNow = await readJson<CurrentJson>(fs, currentFile);
  let forceRebuild = false;
  if (currentNow && (currentNow.version === version || currentNow.previous?.version === version)) {
    const isCurrent = currentNow.version === version;
    const ref = isCurrent ? currentNow : currentNow.previous!;
    const reason = blockReason(deps.now(), deps.obs());
    if (reason) return { state: "deferred", reason };
    if (await healthy(ref)) {
      await fs.rm(stateFile, { force: true });
      if (isCurrent) {
        // Healthy and live (maybe a crash left stale dirs): just finish pruning.
        await safePrune(currentNow);
        return { state: "ready", backend: currentNow.backend, enginePath: currentNow.path };
      }
      // Healthy rollback target: flip back to it (undo-rollback).
      const next = await rollback(engineRoot, fs, platform);
      await safePrune(next);
      return { state: "ready", backend: next.backend, enginePath: next.path };
    }
    forceRebuild = true; // damaged: rebuild; current.json stays valid until the flip
  }

  let state: State | null = forceRebuild ? null : parseState(await readJson<unknown>(fs, stateFile));
  if (state) {
    state.done = await validPrefix(state);
  } else {
    await fs.rm(stateFile, { force: true }); // corrupt or missing
    const ok = forceRebuild ? null : parseOk(await readJson<unknown>(fs, okFile));
    const cand: State | null = ok
      ? { done: plan.filter((x) => x !== "flip"), python: ok.python, backend: ok.backend }
      : null;
    if (cand && (await validPrefix(cand)).length === cand.done.length) {
      state = cand;
    } else {
      await fs.rm(engineDir, { recursive: true, force: true }); // stale dir without a passing selftest
      state = { done: [] };
    }
  }
  if (!state.done.includes("selftest")) await fs.rm(okFile, { force: true });
  const st: State = state;
  const save = () => writeAtomic(fs, stateFile, st);

  const run = async (step: StepName, cmd: string, args: string[], env: Record<string, string>): Promise<RunResult> => {
    const r = await deps.runner({ cmd, args, env, lowPriority: true });
    if (r.code !== 0) {
      throw new StepError(step, `${step} failed (exit ${r.code}): ${(r.stderr || r.stdout).trim().slice(0, 500)}`);
    }
    return r;
  };
  const uv = (step: StepName, args: string[]) => run(step, deps.uv, args, uvEnv);
  const py = (step: StepName, args: string[]) => run(step, st.python!, args, pyEnv);

  const body: Record<StepName, () => Promise<void>> = {
    preflight: async () => {
      const r = await deps.preflight();
      if (!r.ok) throw new StepError("preflight", r.problems.map((x) => x.message).join(" "));
    },
    python: async () => {
      await uv("python", ["python", "install", "3.12", "--no-bin", "--python-preference", "only-managed", "--native-tls"]);
      const f = await uv("python", ["python", "find", "3.12", "--python-preference", "only-managed"]);
      const found = f.stdout.trim().split(/\r?\n/)[0];
      if (!found) throw new StepError("python", "python: uv did not report a managed interpreter");
      st.python = found;
    },
    hwprobe: async () => {
      const r = await run("hwprobe", st.python!, [p.join(engineSrc, "jumuah_engine", "hwprobe.py")], pyEnv);
      const out = r.stdout.trim();
      let backend = out;
      try {
        const j = JSON.parse(out) as { backend?: string };
        if (typeof j.backend === "string") backend = j.backend;
      } catch {
        /* plain-text backend name */
      }
      if (!backend) throw new StepError("hwprobe", "hwprobe: empty backend");
      st.backend = backend;
    },
    deps: async () => {
      await fs.mkdir(engineDir, { recursive: true });
      await uv("deps", [
        "export", "--frozen", "--no-dev", "--no-emit-project", "--no-emit-workspace", "--extra", st.backend!,
        "--project", engineProject, "-o", reqFile,
      ]);
      await fs.rm(depsDir, { recursive: true, force: true }); // never reuse a half-populated dir
      await uv("deps", [
        "pip", "install", "--target", depsDir, "--python", st.python!,
        "--require-hashes", "-r", reqFile, "--native-tls",
      ]);
    },
    ffmpeg: async () => {
      await fs.mkdir(paths.ffmpegDir, { recursive: true });
      await py("ffmpeg", ["-m", "jumuah_engine", "download", "--lock", lock, "--dest", paths.ffmpegDir]);
      await py("ffmpeg", ["-m", "jumuah_engine", "install-ffmpeg", "--lock", lock, "--dir", paths.ffmpegDir]);
    },
    resign: async () => {
      if (platform === "darwin" && deps.resignTree) await deps.resignTree(engineDir);
    },
    selftest: async () => {
      await py("selftest", ["-m", "jumuah_engine", "--selftest"]);
      await fs.writeFile(okFile, JSON.stringify({ backend: st.backend, python: st.python }), "utf8");
    },
    flip: async () => {
      const old = await readJson<CurrentJson>(fs, currentFile);
      const next: CurrentJson = {
        version,
        path: engineDir,
        backend: st.backend!,
        python: st.python!,
        previous: old ? (old.version === version ? old.previous : refOf(old)) : null,
      };
      await writeAtomic(fs, currentFile, next);
      await safePrune(next);
    },
  };

  try {
    for (const step of plan) {
      if (st.done.includes(step)) continue;
      const reason = blockReason(deps.now(), deps.obs());
      if (reason) {
        await save();
        return { state: "deferred", reason };
      }
      deps.progress({ step, index: plan.indexOf(step), total: plan.length });
      await body[step]();
      st.done.push(step);
      if (step !== "flip") await save();
    }
  } catch (err) {
    await fs.rm(stateFile, { force: true });
    const blocked = deps.isPolicyBlock?.(err) ?? false;
    if (blocked) {
      return { state: "needs_it", paths: Array.isArray(blocked) ? blocked : [paths.pythonDir, engineRoot] };
    }
    throw err;
  }
  await fs.rm(stateFile, { force: true });
  return { state: "ready", backend: st.backend!, enginePath: engineDir };
}

function refOf(c: CurrentJson): EngineRef {
  return { version: c.version, path: c.path, backend: c.backend, python: c.python };
}

async function prune(fs: ProvisionFs, engineRoot: string, cur: CurrentJson, platform: Platform): Promise<void> {
  const p = flavor(platform);
  const keep = new Set([p.basename(cur.path), `engine-${cur.version}`]);
  if (cur.previous) {
    keep.add(p.basename(cur.previous.path));
    keep.add(`engine-${cur.previous.version}`);
  }
  for (const name of (await fs.readdir(engineRoot)) as string[]) {
    if (name.startsWith("engine-") && !keep.has(name)) {
      await fs.rm(p.join(engineRoot, name), { recursive: true, force: true });
    }
  }
}

function parseState(v: unknown): State | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.done) || !o.done.every((d) => (STEPS as readonly unknown[]).includes(d))) return null;
  if (o.python !== undefined && typeof o.python !== "string") return null;
  if (o.backend !== undefined && typeof o.backend !== "string") return null;
  return { done: o.done as StepName[], python: o.python as string | undefined, backend: o.backend as string | undefined };
}

function parseOk(v: unknown): { backend: string; python: string } | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  return typeof o.backend === "string" && o.backend && typeof o.python === "string" && o.python
    ? { backend: o.backend, python: o.python }
    : null;
}

/** Flip `current.json` to `previous` (current becomes the new previous, so rollback can be undone). */
export async function rollback(
  engineRoot: string,
  fs: ProvisionFs = REALFS,
  platform: Platform = process.platform as Platform,
): Promise<CurrentJson> {
  const file = flavor(platform).join(engineRoot, "current.json");
  const cur = await readJson<CurrentJson>(fs, file);
  if (!cur?.previous) throw new Error("rollback: no previous engine to restore");
  if (!(await exists(fs, cur.previous.path))) throw new Error("rollback: previous engine directory is missing");
  const next: CurrentJson = { ...cur.previous, previous: refOf(cur) };
  await writeAtomic(fs, file, next);
  return next;
}
