import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RpcError } from "../../src/main/engine/rpcClient";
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
    let restarts = 0;
    s.on("restarted", () => restarts++);
    const failed = once(s, "failed");
    await s.start();
    await failed;
    expect(restarts).toBe(5);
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
});
