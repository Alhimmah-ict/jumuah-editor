import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EngineSupervisor } from "../../src/main/engine/supervisor";

const REPO = resolve(__dirname, "../../..");
const DEPS = join(REPO, "engine", ".deps");

function findPython(): string | null {
  try {
    return locatePython();
  } catch {
    return null;
  }
}
function locatePython(): string {
  if (process.env.JUMUAH_PYTHON) return process.env.JUMUAH_PYTHON;
  const uv =
    process.platform === "win32"
      ? join(process.env.LOCALAPPDATA ?? "", "Jumuah Editor Dev", "bin", "uv.exe")
      : "uv";
  return execFileSync(uv, ["python", "find", "3.12", "--python-preference", "only-managed"], {
    encoding: "utf8",
  }).trim();
}
const PYTHON = findPython();

// Needs the managed Python 3.12 and installed engine deps (run scripts/dev-py.sh once).
const canRun = PYTHON !== null && existsSync(DEPS);

const sups: EngineSupervisor[] = [];
const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(sups.splice(0).map((s) => s.stop()));
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function make(srcDir: string, cwd: string) {
  const dataDir = mkdtempSync(join(tmpdir(), "jumuah-data-"));
  tempDirs.push(dataDir);
  const s = new EngineSupervisor({
    pythonPath: PYTHON!,
    engineSrcDir: srcDir,
    extraPythonPath: [DEPS],
    cwd,
    env: { JUMUAH_DATA_DIR: dataDir, JUMUAH_TEST: "1" },
    backoffMs: [50],
  });
  sups.push(s);
  return s;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!canRun)("real engine", () => {
  it("kill mid-job resumes remaining steps", async () => {
    const s = make(join(REPO, "engine", "src"), REPO);
    await s.start();
    const stepDone = new Promise<void>((res) =>
      s.onNotification((m, p) => {
        const q = p as { step?: string; message?: string };
        if (m === "job.progress" && q.step === "a" && q.message === "step done") res();
      }),
    );
    const { job_id } = await s.client.call<{ job_id: string }>("jobs.submit", {
      kind: "_test.sleep",
      project_id: "p",
      steps: ["a", "sleep:2", "c"],
    });
    await stepDone;
    await sleep(500); // now inside step 2
    const restarted = new Promise((r) => s.once("restarted", r));
    process.kill(s.pid!);
    await restarted;
    let st: { state: string; done_steps: string[] } | undefined;
    for (let i = 0; i < 100; i++) {
      st = await s.client.call("jobs.status", { job_id });
      if (st!.state === "done") break;
      await sleep(100);
    }
    expect(st).toMatchObject({ state: "done", done_steps: ["a", "sleep:2", "c"] });
  }, 30_000);

  it("real selftest with cwd and engineSrcDir containing spaces and é", async () => {
    const base = mkdtempSync(join(tmpdir(), "jé sp "));
    tempDirs.push(base);
    const src = join(base, "src dé");
    cpSync(join(REPO, "engine", "src"), src, {
      recursive: true,
      filter: (p) => !p.includes("__pycache__"),
    });
    const cwd = join(base, "cwd é");
    mkdirSync(cwd);
    const s = make(src, cwd);
    await s.start();
    const r = await s.client.call<{ ok: boolean }>("engine.selftest");
    expect(r.ok).toBe(true);
  }, 30_000);
});
