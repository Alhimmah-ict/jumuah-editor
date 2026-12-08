import { isPolicyBlock as realIsPolicyBlock } from "../../src/main/setup/policyBlock";
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appPaths, type Platform } from "../../src/main/paths";
import {
  createSpawnRunner,
  lowPriorityCommand,
  provision,
  resolveUv,
  rollback,
  type ProvisionDeps,
  type RunResult,
  type RunSpec,
} from "../../src/main/setup/provision";

const platform = process.platform as Platform;
const hostPlatform = platform;
const OK_OBS = { configured: true, connected: true, streaming: false, recording: false };
// A Wednesday, outside the Friday window.
const NOW = new Date("2026-12-09T10:00:00Z");

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "jum ed "));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

interface Harness {
  deps: ProvisionDeps;
  calls: RunSpec[];
  renames: Array<[string, string]>;
  engineRoot: string;
  ffmpegDir: string;
  resources: string;
  python: string;
  hooks: { failRename?: (to: string) => boolean; failReaddir?: () => boolean };
}

function harness(opts: {
  backend?: string;
  fail?: (s: RunSpec) => boolean;
  obs?: () => typeof OK_OBS;
  isPolicyBlock?: ProvisionDeps["isPolicyBlock"];
  version?: string;
  platform?: Platform;
  resignTree?: ProvisionDeps["resignTree"];
} = {}): Harness {
  const platform = opts.platform ?? hostPlatform;
  const paths = appPaths(platform, { LOCALAPPDATA: join(tmp, "Local App") }, join(tmp, "home dir"));
  const resources = join(tmp, "res ources");
  const uv = join(resources, "bin", "uv");
  const python = join(paths.pythonDir, "cpython 3.12", "python.exe");
  const calls: RunSpec[] = [];
  const renames: Array<[string, string]> = [];
  const hooks: Harness["hooks"] = {};
  const runner = async (spec: RunSpec): Promise<RunResult> => {
    calls.push(spec);
    if (opts.fail?.(spec)) return { code: 1, stdout: "", stderr: "boom" };
    if (spec.args[0] === "export") await writeFile(spec.args[spec.args.length - 1]!, "# reqs");
    if (spec.args.includes("--install-ffmpeg")) {
      const dir = spec.args[spec.args.indexOf("--dest") + 1]!;
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "paths.json"), "{}");
    }
    if (spec.args[0] === "pip") await mkdir(spec.args[spec.args.indexOf("--target") + 1]!, { recursive: true });
    if (spec.cmd === uv && spec.args[0] === "python" && spec.args[1] === "find") {
      await mkdir(join(python, ".."), { recursive: true });
      await writeFile(python, "");
      return { code: 0, stdout: `${python}\n`, stderr: "" };
    }
    if (spec.args.some((a) => a.endsWith("hwprobe.py"))) {
      return { code: 0, stdout: JSON.stringify({ backend: opts.backend ?? "cpu", os: "win32-x64" }), stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const deps: ProvisionDeps = {
    platform,
    paths,
    resourcesPath: resources,
    uv,
    runner,
    fs: {
      readFile,
      writeFile,
      mkdir,
      rm,
      stat,
      open,
      readdir: (async (...a: Parameters<typeof readdir>) => {
        if (hooks.failReaddir?.()) throw new Error("injected readdir crash");
        return readdir(...a);
      }) as typeof readdir,
      rename: async (a, b) => {
        if (hooks.failRename?.(String(b))) throw new Error("injected rename crash");
        renames.push([String(a), String(b)]);
        await rename(a, b);
      },
    },
    preflight: async () => ({ ok: true, problems: [] }),
    obs: opts.obs ?? (() => OK_OBS),
    now: () => NOW,
    progress: () => {},
    isPolicyBlock: opts.isPolicyBlock,
    resignTree: opts.resignTree,
  };
  return { deps, calls, renames, engineRoot: paths.engineRoot, ffmpegDir: paths.ffmpegDir, resources, python, hooks };
}

const STEP5 = (c: RunSpec): boolean => c.args.includes("jumuah_engine");

describe("provision", () => {
  it("steps in order with exact flags and env", async () => {
    const h = harness();
    const r = await provision("1.0.0", h.deps);
    expect(r.state).toBe("ready");
    const engineDir = join(h.engineRoot, "engine-1.0.0");
    const [find, install, probe, exp, pip, download, selftest] = [
      h.calls.find((c) => c.args[0] === "python" && c.args[1] === "find")!,
      h.calls.find((c) => c.args[0] === "python" && c.args[1] === "install")!,
      h.calls.find((c) => c.args.some((a) => a.endsWith("hwprobe.py")))!,
      h.calls.find((c) => c.args[0] === "export")!,
      h.calls.find((c) => c.args[0] === "pip")!,
      h.calls.find((c) => c.args.includes("download"))!,
      h.calls.find((c) => c.args.includes("--selftest"))!,
    ];
    expect(h.calls.indexOf(install)).toBeLessThan(h.calls.indexOf(probe));
    expect(h.calls.indexOf(probe)).toBeLessThan(h.calls.indexOf(exp));
    expect(h.calls.indexOf(exp)).toBeLessThan(h.calls.indexOf(pip));
    expect(h.calls.indexOf(pip)).toBeLessThan(h.calls.indexOf(download));
    expect(h.calls.indexOf(download)).toBeLessThan(h.calls.indexOf(selftest));
    expect(find.args.slice(0, 2)).toEqual(["python", "find"]);

    expect(install.cmd).toBe(h.deps.uv);
    expect(install.args).toEqual([
      "python", "install", "3.12", "--no-bin", "--python-preference", "only-managed", "--native-tls",
    ]);
    expect(install.env.UV_PYTHON_INSTALL_DIR).toBe(h.deps.paths.pythonDir);
    expect(install.env.UV_CACHE_DIR).toBe(h.deps.paths.uvCache);
    expect(install.env.PYTHONUTF8).toBe("1");

    expect(probe.cmd).toBe(h.python);
    expect(probe.args).toEqual([join(h.resources, "engine", "src", "jumuah_engine", "hwprobe.py")]);

    expect(exp.args).toEqual([
      "export", "--frozen", "--no-dev", "--no-emit-project", "--no-emit-workspace", "--extra", "cpu",
      "--project", join(h.resources, "engine"), "-o", join(engineDir, "requirements.txt"),
    ]);
    expect(pip.args).toEqual([
      "pip", "install", "--target", join(engineDir, "deps"), "--python", h.python,
      "--require-hashes", "-r", join(engineDir, "requirements.txt"), "--native-tls",
    ]);
    expect(h.calls.some((c) => c.args.includes("venv") || c.args.includes("sync"))).toBe(false);

    const pyPath = `${join(h.resources, "engine", "src")}${delimiter}${join(engineDir, "deps")}`;
    for (const c of [download, selftest]) {
      expect(c.cmd).toBe(h.python);
      expect(c.env.PYTHONPATH).toBe(pyPath);
      expect(c.env.PYTHONIOENCODING).toBe("utf-8");
      expect(c.env.PYTHONUNBUFFERED).toBe("1");
    }
    expect(download.args).toEqual([
      "-m", "jumuah_engine", "download", "--lock", join(h.resources, "locks", "ffmpeg.lock.json"),
      "--os", "win32-x64", "--backend", "cpu", "--dest", h.ffmpegDir, "--install-ffmpeg",
    ]);
    expect(selftest.args).toEqual(["-m", "jumuah_engine", "--selftest"]);
    expect(h.calls.every((c) => c.lowPriority)).toBe(true);

    const cur = JSON.parse(await readFile(join(h.engineRoot, "current.json"), "utf8"));
    expect(cur).toEqual({
      version: "1.0.0", path: engineDir, backend: "cpu", python: h.python, previous: null,
    });
  });

  it("probe backend used in --extra", async () => {
    const h = harness({ backend: "cuda" });
    const r = await provision("1.0.0", h.deps);
    expect(r).toMatchObject({ state: "ready", backend: "cuda" });
    const exp = h.calls.find((c) => c.args[0] === "export")!;
    expect(exp.args[exp.args.indexOf("--extra") + 1]).toBe("cuda");
  });

  it("selftest failure keeps previous current.json", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    const file = join(h.engineRoot, "current.json");
    const before = await readFile(file, "utf8");
    const h2 = harness({ fail: (s) => s.args.includes("--selftest") });
    await expect(provision("1.1.0", h2.deps)).rejects.toThrow(/selftest/);
    expect(await readFile(file, "utf8")).toBe(before);
    expect((await stat(join(h.engineRoot, "engine-1.0.0", "selftest.ok"))).isFile()).toBe(true);
    expect((await stat(join(h.engineRoot, "engine-1.0.0", "deps"))).isDirectory()).toBe(true);
  });

  it("current.json written via temp+rename", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    const target = join(h.engineRoot, "current.json");
    const r = h.renames.find(([, to]) => to === target);
    expect(r).toBeDefined();
    expect(r![0]).not.toBe(target);
    expect(r![0].startsWith(h.engineRoot)).toBe(true);
    await expect(stat(r![0])).rejects.toThrow();
  });

  it("flips with previous recorded and prunes to current+previous", async () => {
    const h = harness();
    for (const v of ["1.0.0", "1.1.0", "1.2.0"]) await provision(v, h.deps);
    const cur = JSON.parse(await readFile(join(h.engineRoot, "current.json"), "utf8"));
    expect(cur.version).toBe("1.2.0");
    expect(cur.previous.version).toBe("1.1.0");
    expect(cur.previous.previous).toBeUndefined();
    const dirs = (await readdir(h.engineRoot)).filter((d) => d.startsWith("engine-")).sort();
    expect(dirs).toEqual(["engine-1.1.0", "engine-1.2.0"]);
  });

  it("stale engine dir from failed run removed on retry", async () => {
    const h = harness({ fail: (s) => s.args.includes("--selftest") });
    await expect(provision("1.0.0", h.deps)).rejects.toThrow();
    const marker = join(h.engineRoot, "engine-1.0.0", "deps", "stale.txt");
    await mkdir(join(h.engineRoot, "engine-1.0.0", "deps"), { recursive: true });
    await writeFile(marker, "x");
    const h2 = harness();
    await provision("1.0.0", h2.deps);
    await expect(stat(marker)).rejects.toThrow();
    expect((await stat(join(h.engineRoot, "current.json"))).isFile()).toBe(true);
  });

  it("retry does not re-fetch a finished download", async () => {
    let fetches = 0;
    const part = join(tmp, "Local App", "Jumuah Editor", "ffmpeg", "ffmpeg.zip");
    const wrap = (h: Harness) => {
      expect(part.startsWith(h.ffmpegDir)).toBe(true);
      const base = h.deps.runner;
      h.deps.runner = async (s) => {
        if (s.args.includes("download")) {
          if (!(await stat(part).then(() => true, () => false))) {
            fetches++;
            await writeFile(part, "done");
          }
        }
        return base(s);
      };
    };
    const h = harness({ fail: (s) => s.args.includes("--selftest") });
    wrap(h);
    await expect(provision("1.0.0", h.deps)).rejects.toThrow();
    expect(fetches).toBe(1);
    const h2 = harness();
    wrap(h2);
    await provision("1.0.0", h2.deps);
    expect(fetches).toBe(1);
    expect(await readFile(part, "utf8")).toBe("done");
  });

  it("retry reuses finished downloads", async () => {
    const h = harness({ fail: (s) => s.args.includes("--selftest") });
    await mkdir(h.ffmpegDir, { recursive: true });
    const part = join(h.ffmpegDir, "ffmpeg.zip");
    await writeFile(part, "done");
    await expect(provision("1.0.0", h.deps)).rejects.toThrow();
    const h2 = harness();
    await provision("1.0.0", h2.deps);
    expect(await readFile(part, "utf8")).toBe("done");
    const dl = h2.calls.find((c) => c.args.includes("download"))!;
    expect(dl.args).toContain(h.ffmpegDir);
  });

  it("rollback restores previous", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await provision("1.1.0", h.deps);
    await rollback(h.engineRoot, h.deps.fs, platform);
    const cur = JSON.parse(await readFile(join(h.engineRoot, "current.json"), "utf8"));
    expect(cur.version).toBe("1.0.0");
    expect(cur.previous.version).toBe("1.1.0");
    expect(h.renames.filter(([, to]) => to.endsWith("current.json")).length).toBeGreaterThanOrEqual(3);
  });

  it("rollback without previous throws", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await expect(rollback(h.engineRoot, h.deps.fs, platform)).rejects.toThrow(/previous/);
  });

  it("stream starting mid-provision defers at next step, then resumes", async () => {
    let streaming = false;
    const h = harness({ obs: () => ({ ...OK_OBS, streaming }) });
    const base = h.deps.runner;
    h.deps.runner = async (s) => {
      const r = await base(s);
      if (s.args[0] === "python" && s.args[1] === "install") streaming = true;
      return r;
    };
    const r = await provision("1.0.0", h.deps);
    expect(r).toEqual({ state: "deferred", reason: "obs_active" });
    const seen = h.calls.length;
    expect(h.calls.some((c) => c.args[0] === "pip")).toBe(false);
    await expect(stat(join(h.engineRoot, "current.json"))).rejects.toThrow();

    streaming = false;
    const r2 = await provision("1.0.0", h.deps);
    expect(r2.state).toBe("ready");
    const later = h.calls.slice(seen);
    expect(later.some((c) => c.args[0] === "python" && c.args[1] === "install")).toBe(false);
    expect(later.some((c) => c.args[0] === "export")).toBe(true);
  });

  it("deferred before first step runs nothing", async () => {
    const h = harness({ obs: () => ({ ...OK_OBS, recording: true }) });
    expect(await provision("1.0.0", h.deps)).toEqual({ state: "deferred", reason: "obs_active" });
    expect(h.calls).toHaveLength(0);
  });

  it("paths with spaces passed as single argv elements", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    expect(h.deps.uv).toContain(" ");
    const pip = h.calls.find((c) => c.args[0] === "pip")!;
    expect(pip.args[pip.args.indexOf("--target") + 1]).toBe(join(h.engineRoot, "engine-1.0.0", "deps"));
    expect(pip.args).toContain(h.python);
    for (const c of h.calls) for (const a of c.args) expect(a).not.toMatch(/^"|"$/);
  });

  it("policy block becomes needs_it", async () => {
    const h = harness({
      fail: (s) => s.args[0] === "pip",
      isPolicyBlock: () => ["C:/blocked/python.exe"],
    });
    const r = await provision("1.0.0", h.deps);
    expect(r).toMatchObject({ state: "needs_it", paths: ["C:/blocked/python.exe"] });
  });

  it("detector receives exit code and stderr for a failed step, and the thrown error for a spawn failure", async () => {
    const seen: unknown[] = [];
    const h = harness({ fail: (s) => s.args[0] === "pip", isPolicyBlock: (i) => (seen.push(i), false) });
    await expect(provision("1.0.0", h.deps)).rejects.toThrow(/deps failed/);
    expect(seen).toEqual([{ exitCode: 1, stderr: "boom" }]);

    const h2 = harness();
    const eperm = Object.assign(new Error("spawn EPERM"), { code: "EPERM", errno: -4048 });
    const inner = h2.deps.runner;
    h2.deps.runner = async (spec) => {
      if (spec.args[0] === "pip") throw eperm;
      return inner(spec);
    };
    const seen2: unknown[] = [];
    h2.deps.isPolicyBlock = (i) => (seen2.push(i), true);
    expect((await provision("1.0.0", h2.deps)).state).toBe("needs_it");
    expect(seen2).toEqual([{ spawnError: eperm }]);
  });

  it("an EPERM from fs.rename in the flip is not a policy block", async () => {
    const seen: unknown[] = [];
    const h = harness({ isPolicyBlock: (i) => (seen.push(i), realIsPolicyBlock(i, "win32")) });
    const inner = h.deps.fs.rename;
    h.deps.fs.rename = (async (a: string, b: string) => {
      if (String(b).endsWith("current.json")) throw Object.assign(new Error("EPERM rename"), { code: "EPERM", errno: -4048 });
      return inner(a, b);
    }) as typeof inner;
    await expect(provision("1.0.0", h.deps)).rejects.toThrow(/EPERM rename/);
    expect(seen).toEqual([{}]);
  });

  it("needs_it carries the original error text as detail", async () => {
    const h = harness({ fail: (s) => s.args[0] === "pip", isPolicyBlock: () => true });
    const r = await provision("1.0.0", h.deps);
    expect(r).toMatchObject({ state: "needs_it" });
    expect((r as { detail?: string }).detail).toContain("deps failed (exit 1): boom");
  });

  it("preflight failure throws and runs nothing", async () => {
    const h = harness();
    h.deps.preflight = async () => ({
      ok: false,
      problems: [{ code: "disk", message: "no space", detail: "" }],
    });
    await expect(provision("1.0.0", h.deps)).rejects.toThrow(/no space/);
    expect(h.calls).toHaveLength(0);
  });

  it("step5 is the only place the engine CLI is used before selftest", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    expect(h.calls.filter(STEP5).map((c) => c.args[2])).toEqual(["download", "--selftest"]);
  });
});

describe("macOS re-sign step", () => {
  const summary = (failed: string[]) => ({ checked: 2, resigned: failed.length ? 0 : 1, failed });

  it("re-signs the engine dir and the ffmpeg dir after ffmpeg, before selftest", async () => {
    const dirs: string[] = [];
    const h = harness({ platform: "darwin", resignTree: async (d) => (dirs.push(d), summary([])) });
    const r = await provision("1.0.0", h.deps);
    expect(r.state).toBe("ready");
    expect(dirs).toEqual([`${h.engineRoot}/engine-1.0.0`, h.ffmpegDir]);
  });

  it("any failed entry fails the step and the selftest never runs", async () => {
    const h = harness({ platform: "darwin", resignTree: async (d) => summary(d.includes("ffmpeg") ? ["/x/ffmpeg"] : []) });
    await expect(provision("1.0.0", h.deps)).rejects.toThrow(/resign.*[/]x[/]ffmpeg/);
    expect(h.calls.some((c) => c.args.includes("--selftest"))).toBe(false);
  });

  it("is skipped on other platforms", async () => {
    let n = 0;
    const h = harness({ resignTree: async () => (n++, summary([])) });
    await provision("1.0.0", h.deps);
    expect(n).toBe(0);
  });
});

describe("crash windows and resume validation", () => {
  const readCur = async (h: Harness) => JSON.parse(await readFile(join(h.engineRoot, "current.json"), "utf8"));
  const dirs = async (h: Harness) => (await readdir(h.engineRoot)).filter((d) => d.startsWith("engine-")).sort();

  it("crash between pointer rename and prune: valid pointer, pruned on next run", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await provision("1.1.0", h.deps);
    h.hooks.failReaddir = () => true;
    const logs: string[] = [];
    h.deps.log = (m) => logs.push(m);
    expect((await provision("1.2.0", h.deps)).state).toBe("ready");
    expect(logs.join()).toMatch(/prune failed/);
    expect((await readCur(h)).version).toBe("1.2.0");
    expect(await dirs(h)).toEqual(["engine-1.0.0", "engine-1.1.0", "engine-1.2.0"]);
    h.hooks.failReaddir = undefined;
    const before = h.calls.length;
    expect((await provision("1.2.0", h.deps)).state).toBe("ready");
    expect(h.calls.slice(before).map((c) => c.args.at(-1))).toEqual(["--selftest"]);
    expect(await dirs(h)).toEqual(["engine-1.1.0", "engine-1.2.0"]);
    expect((await readCur(h)).previous.version).toBe("1.1.0");
  });

  it("crash between selftest.ok and flip: re-run only flips", async () => {
    const h = harness();
    h.hooks.failRename = (to) => to.endsWith("current.json");
    await expect(provision("1.0.0", h.deps)).rejects.toThrow(/rename/);
    await expect(stat(join(h.engineRoot, "current.json"))).rejects.toThrow();
    h.hooks.failRename = undefined;
    const before = h.calls.length;
    const r = await provision("1.0.0", h.deps);
    expect(r).toMatchObject({ state: "ready", backend: "cpu" });
    expect(h.calls.length).toBe(before);
    expect((await readCur(h)).version).toBe("1.0.0");
  });

  it("corrupt state file restarts from scratch", async () => {
    const h = harness();
    await mkdir(h.engineRoot, { recursive: true });
    await writeFile(join(h.engineRoot, "provision-1.0.0.json"), "{not json");
    await provision("1.0.0", h.deps);
    expect(h.calls.some((c) => c.args[0] === "python" && c.args[1] === "install")).toBe(true);
    expect(h.calls.some((c) => c.args[0] === "pip")).toBe(true);
  });

  it("state file with unknown step names is dropped", async () => {
    const h = harness();
    await mkdir(h.engineRoot, { recursive: true });
    await writeFile(join(h.engineRoot, "provision-1.0.0.json"), JSON.stringify({ done: ["bogus"] }));
    await provision("1.0.0", h.deps);
    expect(h.calls.some((c) => c.args[0] === "python" && c.args[1] === "install")).toBe(true);
  });

  it("stale state (deps marked done, deps/ missing) reinstalls deps and later steps", async () => {
    const h = harness();
    await mkdir(join(h.python, ".."), { recursive: true });
    await writeFile(h.python, "");
    await mkdir(h.engineRoot, { recursive: true });
    await mkdir(join(h.engineRoot, "engine-1.0.0"), { recursive: true });
    const ok = join(h.engineRoot, "engine-1.0.0", "selftest.ok");
    await writeFile(ok, "{}");
    await writeFile(
      join(h.engineRoot, "provision-1.0.0.json"),
      JSON.stringify({ done: ["preflight", "python", "hwprobe", "deps", "ffmpeg"], python: h.python, backend: "cpu" }),
    );
    const base = h.deps.runner;
    let okAtExport: boolean | null = null;
    h.deps.runner = async (s) => {
      if (s.args[0] === "export") okAtExport = await stat(ok).then(() => true, () => false);
      return base(s);
    };
    await provision("1.0.0", h.deps);
    expect(okAtExport).toBe(false);
    expect(h.calls.some((c) => c.args.includes("download"))).toBe(true);
    expect(h.calls.some((c) => c.args[0] === "python" && c.args[1] === "install")).toBe(false);
    expect(h.calls.some((c) => c.args[0] === "export")).toBe(true);
    expect(h.calls.some((c) => c.args[0] === "pip")).toBe(true);
    expect(h.calls.some((c) => c.args.includes("--selftest"))).toBe(true);
  });

  it("pip install starts from an empty deps dir", async () => {
    const h = harness();
    const stale = join(h.engineRoot, "engine-1.0.0", "deps", "half.txt");
    const base = h.deps.runner;
    h.deps.runner = async (s) => {
      if (s.args[0] === "export") {
        await mkdir(join(h.engineRoot, "engine-1.0.0", "deps"), { recursive: true });
        await writeFile(stale, "x");
      }
      if (s.args[0] === "pip") await expect(stat(stale)).rejects.toThrow();
      return base(s);
    };
    await provision("1.0.0", h.deps);
  });

  it("rollback then new provision keeps the rollback target and prunes the right dir", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await provision("1.1.0", h.deps);
    await rollback(h.engineRoot, h.deps.fs, platform);
    await provision("1.2.0", h.deps);
    const cur = await readCur(h);
    expect(cur.version).toBe("1.2.0");
    expect(cur.previous.version).toBe("1.0.0");
    expect(await dirs(h)).toEqual(["engine-1.0.0", "engine-1.2.0"]);
  });


  it("corrupted current engine is repaired by re-provisioning the same version", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await rm(join(h.engineRoot, "engine-1.0.0", "deps"), { recursive: true });
    const before = h.calls.length;
    expect((await provision("1.0.0", h.deps)).state).toBe("ready");
    const later = h.calls.slice(before);
    expect(later.some((c) => c.args[0] === "pip")).toBe(true);
    expect(later.some((c) => c.args.includes("--selftest"))).toBe(true);
    expect((await stat(join(h.engineRoot, "engine-1.0.0", "deps"))).isDirectory()).toBe(true);
    const cur = await readCur(h);
    expect(cur).toMatchObject({ version: "1.0.0", previous: null });
  });

  it("healthy current engine only re-runs the selftest", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    const before = h.calls.length;
    await provision("1.0.0", h.deps);
    expect(h.calls.slice(before).map((c) => c.args.slice(1))).toEqual([["jumuah_engine", "--selftest"]]);
  });

  it("failing selftest on current engine triggers a rebuild", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    let first = true;
    const base = h.deps.runner;
    h.deps.runner = async (s) => {
      if (s.args.includes("--selftest") && first) {
        first = false;
        h.calls.push(s);
        return { code: 1, stdout: "", stderr: "bad" };
      }
      return base(s);
    };
    const before = h.calls.length;
    await provision("1.0.0", h.deps);
    expect(h.calls.slice(before).some((c) => c.args[0] === "pip")).toBe(true);
  });

  it("after rollback, re-provisioning the former current flips back when healthy", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await provision("1.1.0", h.deps);
    await rollback(h.engineRoot, h.deps.fs, platform);
    const before = h.calls.length;
    const r = await provision("1.1.0", h.deps);
    expect(r).toMatchObject({ state: "ready" });
    expect(h.calls.slice(before).map((c) => c.args.at(-1))).toEqual(["--selftest"]);
    const cur = await readCur(h);
    expect(cur.version).toBe("1.1.0");
    expect(cur.previous.version).toBe("1.0.0");
  });

  it("after rollback, re-provisioning a damaged former current rebuilds it", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await provision("1.1.0", h.deps);
    await rollback(h.engineRoot, h.deps.fs, platform);
    await rm(join(h.engineRoot, "engine-1.1.0", "deps"), { recursive: true });
    const before = h.calls.length;
    await provision("1.1.0", h.deps);
    expect(h.calls.slice(before).some((c) => c.args[0] === "pip")).toBe(true);
    const cur = await readCur(h);
    expect(cur.version).toBe("1.1.0");
    expect(cur.previous.version).toBe("1.0.0");
    expect(await dirs(h)).toEqual(["engine-1.0.0", "engine-1.1.0"]);
  });

  const exists = (p: string) => stat(p).then(() => true, () => false);

  it("deferred rebuild of a damaged current resumes without redoing finished steps", async () => {
    let streaming = false;
    const h = harness({ obs: () => ({ ...OK_OBS, streaming }) });
    await provision("1.0.0", h.deps);
    await rm(join(h.engineRoot, "engine-1.0.0", "deps"), { recursive: true });
    const base = h.deps.runner;
    h.deps.runner = async (s) => {
      const r = await base(s);
      if (s.args[0] === "pip") streaming = true;
      return r;
    };
    const before = h.calls.length;
    expect(await provision("1.0.0", h.deps)).toEqual({ state: "deferred", reason: "obs_active" });
    expect(await exists(join(h.engineRoot, "engine-1.0.0.new", "deps"))).toBe(true);
    streaming = false;
    const mid = h.calls.length;
    expect((await provision("1.0.0", h.deps)).state).toBe("ready");
    const later = h.calls.slice(mid);
    expect(later.some((c) => c.args[0] === "pip" || c.args[0] === "export")).toBe(false);
    expect(later.some((c) => c.args[0] === "python")).toBe(false);
    expect(later.some((c) => c.args.includes("download"))).toBe(true);
    expect(h.calls.slice(before).filter((c) => c.args[0] === "pip")).toHaveLength(1);
    expect(await dirs(h)).toEqual(["engine-1.0.0"]);
    expect(await exists(join(h.engineRoot, "engine-1.0.0", "deps"))).toBe(true);
    expect((await readCur(h)).version).toBe("1.0.0");
  });

  it("crash mid-rebuild leaves the live dir and current.json intact", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    const cur = await readFile(join(h.engineRoot, "current.json"), "utf8");
    await rm(join(h.engineRoot, "engine-1.0.0", "selftest.ok"));
    const base = h.deps.runner;
    h.deps.runner = async (s) => (s.args[0] === "pip" ? { code: 1, stdout: "", stderr: "crash" } : base(s));
    await expect(provision("1.0.0", h.deps)).rejects.toThrow(/deps failed/);
    expect(await exists(join(h.engineRoot, "engine-1.0.0", "deps"))).toBe(true);
    expect(await readFile(join(h.engineRoot, "current.json"), "utf8")).toBe(cur);
  });

  it("crash during the swap after the first rename recovers on the next run", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await rm(join(h.engineRoot, "engine-1.0.0", "selftest.ok"));
    const live = join(h.engineRoot, "engine-1.0.0");
    h.hooks.failRename = (to) => to === live; // second rename and the restore both "die"
    await expect(provision("1.0.0", h.deps)).rejects.toThrow(/rename/);
    expect(await exists(live)).toBe(false);
    expect(await exists(`${live}.old`)).toBe(true);
    h.hooks.failRename = undefined;
    const before = h.calls.length;
    expect((await provision("1.0.0", h.deps)).state).toBe("ready");
    expect(h.calls.slice(before).some((c) => c.args[0] === "pip")).toBe(false);
    expect(await dirs(h)).toEqual(["engine-1.0.0"]);
    expect(await exists(join(live, "selftest.ok"))).toBe(true);
    expect(await exists(join(live, "deps"))).toBe(true);
    expect((await readCur(h)).version).toBe("1.0.0");
  });

  it("failed second rename puts the old dir back", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await rm(join(h.engineRoot, "engine-1.0.0", "selftest.ok"));
    const live = join(h.engineRoot, "engine-1.0.0");
    let n = 0;
    h.hooks.failRename = (to) => to === live && n++ === 0;
    await expect(provision("1.0.0", h.deps)).rejects.toThrow(/rename/);
    expect(await exists(join(live, "deps"))).toBe(true);
    expect(await exists(`${live}.old`)).toBe(false);
  });

  it("transient selftest failure keeps the live dir until the new build passes", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    const live = join(h.engineRoot, "engine-1.0.0");
    let first = true;
    const base = h.deps.runner;
    let liveAtPip: boolean | null = null;
    h.deps.runner = async (s) => {
      if (s.args.includes("--selftest") && first) {
        first = false;
        return { code: 1, stdout: "", stderr: "transient" };
      }
      if (s.args[0] === "pip") liveAtPip = await exists(join(live, "deps"));
      return base(s);
    };
    expect((await provision("1.0.0", h.deps)).state).toBe("ready");
    expect(liveAtPip).toBe(true);
    expect(await dirs(h)).toEqual(["engine-1.0.0"]);
    expect(await exists(join(live, "deps"))).toBe(true);
    expect(await exists(`${live}.new`)).toBe(false);
  });

  it("stale .new/.old dirs not pointed at are cleaned", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await mkdir(join(h.engineRoot, "engine-9.9.9.new"), { recursive: true });
    await mkdir(join(h.engineRoot, "engine-1.0.0.old"), { recursive: true });
    await provision("1.0.0", h.deps);
    expect(await dirs(h)).toEqual(["engine-1.0.0"]);
  });

  it("beforeSwap runs once before the first rename on an in-place rebuild, not for a new version", async () => {
    const h = harness();
    const seen: number[] = [];
    h.deps.beforeSwap = async () => {
      seen.push(h.renames.filter(([, to]) => to.endsWith("engine-1.0.0.old")).length);
    };
    await provision("1.0.0", h.deps);
    expect(seen).toEqual([]);
    await rm(join(h.engineRoot, "engine-1.0.0", "selftest.ok"));
    expect((await provision("1.0.0", h.deps)).state).toBe("ready");
    expect(seen).toEqual([0]); // called once, before the live dir was renamed to .old
    expect(h.renames.some(([, to]) => to.endsWith("engine-1.0.0.old"))).toBe(true);
  });

  it("a throwing beforeSwap aborts the flip, keeps live dir and .new, and the next run resumes", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    const live = join(h.engineRoot, "engine-1.0.0");
    await rm(join(live, "selftest.ok"));
    const cur = await readFile(join(h.engineRoot, "current.json"), "utf8");
    h.deps.beforeSwap = async () => {
      throw new Error("supervisor stuck");
    };
    await expect(provision("1.0.0", h.deps)).rejects.toThrow(/supervisor stuck/);
    expect(await exists(join(live, "deps"))).toBe(true);
    expect(await exists(`${live}.new`)).toBe(true);
    expect(await exists(`${live}.old`)).toBe(false);
    expect(await readFile(join(h.engineRoot, "current.json"), "utf8")).toBe(cur);
    h.deps.beforeSwap = undefined;
    const before = h.calls.length;
    expect((await provision("1.0.0", h.deps)).state).toBe("ready");
    expect(h.calls.slice(before).some((c) => c.args[0] === "pip")).toBe(false);
    expect(await dirs(h)).toEqual(["engine-1.0.0"]);
  });

  it("a version literally named 1.0.0-new is not treated as a .new dir", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await provision("1.0.0-new", h.deps);
    await provision("1.0.1", h.deps);
    expect(await dirs(h)).toContain("engine-1.0.0-new");
    expect((await provision("1.0.1", h.deps)).state).toBe("ready");
    expect(await dirs(h)).toContain("engine-1.0.0-new");
    expect((await readCur(h)).previous?.version).toBe("1.0.0-new");
  });

  it("stale-dir regex needs a literal dot: engine-9.9.9-new stays, engine-9.9.9.new goes", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    await mkdir(join(h.engineRoot, "engine-9.9.9-new"), { recursive: true });
    await mkdir(join(h.engineRoot, "engine-9.9.9.new"), { recursive: true });
    const blocked = { ...h.deps, obs: () => ({ ...OK_OBS, streaming: true }) };
    expect((await provision("2.0.0", blocked)).state).toBe("deferred"); // cleanup runs, prune does not
    expect(await exists(join(h.engineRoot, "engine-9.9.9-new"))).toBe(true);
    expect(await exists(join(h.engineRoot, "engine-9.9.9.new"))).toBe(false);
  });

  it("beforeSwap is not called when the rebuild finds no live dir", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    let called = 0;
    h.deps.beforeSwap = async () => {
      called++;
    };
    await rm(join(h.engineRoot, "engine-1.0.0"), { recursive: true, force: true });
    expect((await provision("1.0.0", h.deps)).state).toBe("ready");
    expect(called).toBe(0);
    expect(await exists(join(h.engineRoot, "engine-1.0.0", "deps"))).toBe(true);
  });

  it("spawn env hygiene", async () => {
    const h = harness();
    await provision("1.0.0", h.deps);
    for (const c of h.calls) {
      expect(c.env.PYTHONNOUSERSITE).toBe("1");
      expect(c.env.UV_NO_CONFIG).toBe("1");
    }
  });
});

describe("runner", () => {
  it("lowPriorityCommand wraps per platform", () => {
    expect(lowPriorityCommand("darwin", "/a b/py", ["x"])).toEqual({
      cmd: "taskpolicy", args: ["-b", "/a b/py", "x"],
    });
    expect(lowPriorityCommand("linux", "/a b/py", ["x"])).toEqual({
      cmd: "nice", args: ["-n", "10", "/a b/py", "x"],
    });
    expect(lowPriorityCommand("win32", "C:\\a b\\py.exe", ["x"])).toEqual({
      cmd: "C:\\a b\\py.exe", args: ["x"],
    });
  });

  it("windows sets BELOW_NORMAL right after spawn", async () => {
    const setPriority = vi.fn();
    const { EventEmitter } = await import("node:events");
    const child = Object.assign(new EventEmitter(), {
      pid: 4242,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    });
    const spawn = vi.fn(() => {
      queueMicrotask(() => child.emit("close", 0));
      return child;
    });
    const run = createSpawnRunner({ platform: "win32", spawn: spawn as never, setPriority });
    const r = await run({ cmd: "C:\\a b\\uv.exe", args: ["x y"], env: { A: "1" }, lowPriority: true });
    expect(r.code).toBe(0);
    expect(setPriority).toHaveBeenCalledWith(4242, expect.any(Number));
    const opts = (spawn.mock.calls[0] as unknown[])[2] as { shell?: boolean };
    expect(opts.shell ?? false).toBe(false);
  });

  it("resolveUv honours JUMUAH_UV", () => {
    expect(resolveUv("/r", "linux", { JUMUAH_UV: "/dev/uv" })).toBe("/dev/uv");
    expect(resolveUv("/r", "linux", {})).toBe("/r/bin/uv");
  });
});
