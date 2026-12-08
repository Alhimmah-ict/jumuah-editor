import { describe, expect, it, vi } from "vitest";
import { EngineLifecycle, type EngineLike } from "../../src/main/engine/lifecycle";
import { artifactResolver } from "../../src/main/media/register";
import type { SupervisorOptions } from "../../src/main/engine/supervisor";

function setup(current: { path: string; python: string } | null = { path: "/eng/v1", python: "/py/python" }) {
  const created: Array<{ opts: SupervisorOptions; sup: EngineLike & { handlers: Array<(m: string, p: unknown) => void> } }> = [];
  const call = vi.fn<(m: string, p?: Record<string, unknown>, s?: Record<string, string>) => Promise<unknown>>(async () => ({ path: "/lib/a.mp4" }));
  const notifications: Array<[string, unknown]> = [];
  const lc = new EngineLifecycle({
    readCurrent: async () => current,
    createSupervisor: (opts) => {
      const handlers: Array<(m: string, p: unknown) => void> = [];
      const sup = {
        handlers,
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        client: { call },
        onNotification: (cb: (m: string, p: unknown) => void) => {
          handlers.push(cb);
          return () => {};
        },
        on: () => {},
      } as unknown as EngineLike & { handlers: typeof handlers };
      created.push({ opts, sup });
      return sup;
    },
    appData: "/data",
    engineSrcDir: "/res/engine/src",
    getLibraryRoot: () => "/lib",
    onNotification: (m, p) => notifications.push([m, p]),
    log: () => {},
  });
  return { lc, created, call, notifications };
}

describe("EngineLifecycle", () => {
  it("starts the supervisor with python, src, deps and env when current.json exists", async () => {
    const { lc, created } = setup();
    await lc.sync();
    expect(created).toHaveLength(1);
    const o = created[0].opts;
    expect(o.pythonPath).toBe("/py/python");
    expect(o.engineSrcDir).toBe("/res/engine/src");
    expect(o.extraPythonPath).toEqual([expect.stringMatching(/[\\/]deps$/)]);
    expect(o.extraPythonPath![0]).toContain("eng");
    expect(o.env).toEqual({ JUMUAH_DATA_DIR: "/data", JUMUAH_LIBRARY_DIR: "/lib" });
    expect(created[0].sup.start).toHaveBeenCalledOnce();
    expect(lc.running).toBe(true);
  });

  it("does nothing when setup has not produced current.json", async () => {
    const { lc, created } = setup(null);
    await lc.sync();
    expect(created).toHaveLength(0);
    expect(lc.running).toBe(false);
  });

  it("sync is a no-op while running with the same engine", async () => {
    const { lc, created } = setup();
    await lc.sync();
    await lc.sync();
    expect(created).toHaveLength(1);
  });

  it("beforeSwap stops the supervisor; sync afterwards starts a fresh one", async () => {
    const { lc, created } = setup();
    await lc.sync();
    await lc.beforeSwap();
    expect(created[0].sup.stop).toHaveBeenCalledOnce();
    expect(lc.running).toBe(false);
    await lc.sync();
    expect(created).toHaveLength(2);
  });

  it("engine-down calls reject clearly", async () => {
    const { lc } = setup();
    await expect(lc.call("projects.list")).rejects.toThrow(new Error("engine not running"));
    await lc.sync();
    await lc.beforeSwap();
    await expect(lc.call("projects.list")).rejects.toThrow(new Error("engine not running"));
  });

  it("calls go through the supervisor client, secrets included", async () => {
    const { lc, call } = setup();
    await lc.sync();
    await lc.call("obs.connect", { host: "h" }, { obs_password: "p" });
    expect(call).toHaveBeenCalledWith("obs.connect", { host: "h" }, { obs_password: "p" });
  });

  it("forwards engine notifications to the handler", async () => {
    const { lc, created, notifications } = setup();
    await lc.sync();
    created[0].sup.handlers[0]("job.progress", { id: 1 });
    expect(notifications).toEqual([["job.progress", { id: 1 }]]);
  });

  it("jmedia resolver uses artifacts.resolve through the client", async () => {
    const { lc, call } = setup();
    await lc.sync();
    const id = "a".repeat(32);
    const p = "b".repeat(32);
    await expect(artifactResolver((m, params) => lc.call(m, params))(p, id)).resolves.toBe("/lib/a.mp4");
    expect(call).toHaveBeenCalledWith("artifacts.resolve", { project_id: p, artifact_id: id }, undefined);
  });

  it("jmedia resolver rejects (-> 404) when the engine is down", async () => {
    const { lc } = setup();
    await expect(artifactResolver((m, params) => lc.call(m, params))("a".repeat(32), "b".repeat(32))).rejects.toThrow("engine not running");
  });
});
