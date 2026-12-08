import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EngineExited, RpcClient, RpcError } from "../../src/main/engine/rpcClient";
import { EngineSupervisor } from "../../src/main/engine/supervisor";

const FAKE = resolve(__dirname, "../fixtures/fake-engine.js");
const sups: EngineSupervisor[] = [];
afterEach(async () => {
  await Promise.all(sups.splice(0).map((s) => s.stop()));
});

function make(env: Record<string, string> = {}, extra: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sup-"));
  const log = join(dir, "log.txt");
  const s = new EngineSupervisor({
    pythonPath: process.execPath,
    engineSrcDir: dir,
    cwd: dir,
    args: [FAKE],
    env: { FAKE_LOG: log, ...env },
    backoffMs: [5, 5, 5],
    ...extra,
  });
  sups.push(s);
  const lines = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  return { s, lines };
}
const once = (s: EngineSupervisor, ev: string) => new Promise<unknown>((r) => s.once(ev, r));

describe("EngineSupervisor", () => {
  it("call resolves on matching id", async () => {
    const { s } = make();
    await s.start();
    expect(await s.client.call("echo", { a: 1 })).toEqual({ echo: { a: 1 } });
  });

  it("rejects on error response", async () => {
    const { s } = make();
    await s.start();
    const err = await s.client.call("boom").catch((e) => e);
    expect(err).toBeInstanceOf(RpcError);
    expect(err).toMatchObject({ code: -32000, message: "bad", data: { type: "ValueError" } });
  });

  it("delivers notifications and rejects pending calls when engine exits", async () => {
    const { s } = make();
    await s.start();
    const got: unknown[] = [];
    s.onNotification((m, p) => got.push([m, p]));
    await s.client.call("notify");
    expect(got).toEqual([["job.progress", { n: 1 }]]);
    const pending = s.client.call("hang").catch((e: Error) => e);
    s.client.notify("crash");
    expect(((await pending) as Error).name).toBe("EngineExited");
  });

  it("restarts after crash and calls jobs.resume_all", async () => {
    const { s, lines } = make();
    await s.start();
    const crashed = once(s, "crashed");
    const restarted = once(s, "restarted");
    s.client.notify("crash");
    await crashed;
    await restarted;
    await s.client.call("echo");
    expect(lines().filter((l) => l === "START")).toHaveLength(2);
    expect(lines().filter((l) => l === "jobs.resume_all")).toHaveLength(2);
  });

  it("failed after 5 crashes in 10 min", async () => {
    const { s } = make({ FAKE_EXIT_NOW: "1" });
    let crashes = 0;
    s.on("crashed", () => crashes++);
    const failed = once(s, "failed");
    await s.start();
    await failed;
    expect(crashes).toBe(6); // the original run plus 5 restarts, then give up
  });

  it("secrets never in env or argv", async () => {
    const { s } = make();
    await s.start();
    const r = (await s.client.call("inspect", { x: 1 }, { obs_password: "s3cr3t-value" })) as {
      env: Record<string, string>;
      argv: string[];
      params: Record<string, unknown>;
    };
    expect(JSON.stringify(r.env)).not.toContain("s3cr3t-value");
    expect(JSON.stringify(r.argv)).not.toContain("s3cr3t-value");
    expect(r.params._secrets).toEqual({ obs_password: "s3cr3t-value" }); // goes over stdin only
    expect(r.env).toMatchObject({ PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" });
  });

  it("puts engineSrcDir and extraPythonPath on PYTHONPATH", async () => {
    const { s } = make({}, { extraPythonPath: ["/deps one"] });
    await s.start();
    const r = (await s.client.call("inspect")) as { env: Record<string, string> };
    expect(r.env.PYTHONPATH).toContain("/deps one");
  });

  it("spawn failure (missing python) goes through crashed then failed", async () => {
    const { s } = make({}, { pythonPath: join(tmpdir(), "no-such-python-binary") });
    let crashes = 0;
    s.on("crashed", () => crashes++);
    const failed = once(s, "failed");
    await s.start();
    await failed;
    expect(crashes).toBe(6);
    expect(s.hasFailed).toBe(true);
  });

  it("a resume_all error emits resume-failed and reaches onStderr", async () => {
    const err: string[] = [];
    const { s } = make({ FAKE_RESUME_ERROR: "1" }, { onStderr: (t: string) => err.push(t) });
    const ev = once(s, "resume-failed");
    await s.start();
    expect(((await ev) as Error).message).toBe("resume broke");
    expect(err.join("")).toContain("resume broke");
    expect(await s.client.call("echo")).toEqual({ echo: null }); // engine stays up
  });

  it("forwards non-JSON stdout lines to onStderr", async () => {
    const err: string[] = [];
    const { s } = make({ FAKE_NONJSON: "1" }, { onStderr: (t: string) => err.push(t) });
    await s.start();
    await s.client.call("echo");
    expect(err.join("")).toContain("hello not json");
  });

  it("stop() does not restart, including during backoff", async () => {
    const { s, lines } = make({}, { backoffMs: [100] });
    await s.start();
    await s.stop();
    await new Promise((r) => setTimeout(r, 200));
    expect(lines().filter((l) => l === "START")).toHaveLength(1);

    const b = make({}, { backoffMs: [100] });
    await b.s.start();
    const crashed = once(b.s, "crashed");
    b.s.client.notify("crash");
    await crashed;
    await b.s.stop(); // while the restart timer is pending
    await new Promise((r) => setTimeout(r, 250));
    expect(b.lines().filter((l) => l === "START")).toHaveLength(1);
  });

  it("uses the default 1s, 2s, 5s, 5s, 5s backoff schedule", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const s = new EngineSupervisor({
        pythonPath: join(tmpdir(), "no-such-python-binary"),
        engineSrcDir: tmpdir(),
        cwd: tmpdir(),
      });
      sups.push(s);
      let crashes = 0;
      s.on("crashed", () => crashes++);
      let next = once(s, "crashed");
      await s.start();
      await next;
      for (const [i, delay] of [1000, 2000, 5000, 5000, 5000].entries()) {
        expect(crashes).toBe(i + 1);
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(crashes).toBe(i + 1); // not yet
        next = once(s, "crashed");
        await vi.advanceTimersByTimeAsync(1);
        await next;
      }
      expect(crashes).toBe(6);
      expect(s.hasFailed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("supervisor robustness", () => {
  it("kills the engine on an oversize line and restarts it", async () => {
    const { s, lines } = make({}, { maxLineLength: 1000 });
    await s.start();
    const restarted = once(s, "restarted");
    const p = s.client.call("flood").catch((e: Error) => e);
    expect(((await p) as Error).message).toContain("maximum length");
    await restarted;
    expect(lines().filter((l) => l === "START")).toHaveLength(2);
    expect(await s.client.call("echo")).toEqual({ echo: null });
  });

  it("rejects pending calls after exit even if a grandchild keeps stdout open", async () => {
    const { s } = make({}, { exitGraceMs: 100 });
    await s.start();
    const t0 = Date.now();
    const p = s.client.call("hang").catch((e: Error) => e);
    s.client.notify("leak");
    expect(((await p) as Error).name).toBe("EngineExited");
    expect(Date.now() - t0).toBeLessThan(2500); // well before the grandchild's 3 s
  });

  it("calling start() twice does not double-spawn", async () => {
    const { s, lines } = make({}, { backoffMs: [100] });
    await s.start();
    const crashed = once(s, "crashed");
    s.client.notify("crash");
    await crashed; // restart timer pending
    await s.start();
    await new Promise((r) => setTimeout(r, 300));
    expect(lines().filter((l) => l === "START")).toHaveLength(2); // initial + the explicit start, no timer spawn
    await s.stop();
  });
});

describe("RpcClient framing", () => {
  it("treats valid-JSON non-object lines as stray lines", async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stray: string[] = [];
    const c = new RpcClient(stdin, stdout, { onNonJson: (l) => stray.push(l) });
    const p = c.call("x");
    stdout.write('null\n123\n"x"\n[]\n{"jsonrpc":"2.0","id":1,"result":7}\n');
    expect(await p).toBe(7);
    expect(stray).toEqual(["null", "123", '"x"', "[]"]);
  });

  it("handles lines split across chunks and multibyte characters split mid-sequence", async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const c = new RpcClient(stdin, stdout);
    const p = c.call("x");
    const frame = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "héllo ✓" }) + "\n", "utf8");
    const cut = frame.indexOf(0xc3) + 1; // between the two bytes of "é"
    stdout.write(frame.subarray(0, cut));
    stdout.write(frame.subarray(cut, cut + 5));
    stdout.write(frame.subarray(cut + 5));
    expect(await p).toBe("héllo ✓");
  });

  it("closes with an error when a line exceeds the cap", async () => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const c = new RpcClient(stdin, stdout, { maxLineLength: 100 });
    const p = c.call("x").catch((e: Error) => e);
    stdout.write("a".repeat(500));
    const e = (await p) as Error;
    expect(e).toBeInstanceOf(EngineExited);
    expect(e.message).toContain("maximum length");
    await expect(c.call("y")).rejects.toBeInstanceOf(EngineExited);
  });
});
