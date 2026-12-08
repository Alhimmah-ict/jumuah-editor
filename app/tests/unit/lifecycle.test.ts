import { describe, expect, it, vi } from "vitest";
import { EngineLifecycle, syncWhenSettled, type EngineLike } from "../../src/main/engine/lifecycle";
import { artifactResolver } from "../../src/main/media/register";
import type { SupervisorOptions } from "../../src/main/engine/supervisor";

type Events = Record<string, Array<(...a: unknown[]) => void>>;
type FakeSup = EngineLike & { handlers: Array<(m: string, p: unknown) => void>; events: Events; start: ReturnType<typeof vi.fn> };

function setup(current: { path: string; python: string } | null = { path: "/eng/v1", python: "/py/python" }, startFails: { n: number } = { n: 0 }) {
  const created: Array<{ opts: SupervisorOptions; sup: FakeSup }> = [];
  const logs: string[] = [];
  const call = vi.fn<(m: string, p?: Record<string, unknown>, s?: Record<string, string>) => Promise<unknown>>(async () => ({ path: "/lib/a.mp4" }));
  const notifications: Array<[string, unknown]> = [];
  const lc = new EngineLifecycle({
    readCurrent: async () => current,
    createSupervisor: (opts) => {
      const handlers: Array<(m: string, p: unknown) => void> = [];
      const events: Events = {};
      const sup = {
        handlers,
        events,
        start: vi.fn(async () => {
          if (startFails.n-- > 0) throw new Error("spawn boom");
        }),
        stop: vi.fn(async () => {}),
        client: { call },
        onNotification: (cb: (m: string, p: unknown) => void) => {
          handlers.push(cb);
          return () => {};
        },
        on: (ev: string, cb: (...a: unknown[]) => void) => {
          (events[ev] ??= []).push(cb);
        },
      } as unknown as FakeSup;
      created.push({ opts, sup });
      return sup;
    },
    appData: "/data",
    engineSrcDir: "/res/engine/src",
    getLibraryRoot: () => "/lib",
    onNotification: (m, p) => notifications.push([m, p]),
    log: (m) => logs.push(m),
  });
  return { lc, created, call, notifications, logs };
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

  it("sync() after stop() does not start an engine (quit race)", async () => {
    const { lc, created } = setup();
    await lc.sync();
    const pending = lc.sync(); // queued before quit
    await lc.stop();
    await pending;
    await lc.sync();
    expect(created[0].sup.stop).toHaveBeenCalled();
    expect(created.length).toBe(1);
    expect(lc.running).toBe(false);
    await expect(lc.call("x")).rejects.toThrow("engine not running");
  });

  it("stop() before any sync prevents a later start", async () => {
    const { lc, created } = setup();
    await lc.stop();
    await lc.sync();
    expect(created).toHaveLength(0);
  });

  it("supervisor 'failed' marks the engine down once; calls reject; sync restarts it", async () => {
    const { lc, created, logs, call } = setup();
    await lc.sync();
    created[0].sup.events.failed[0]();
    created[0].sup.events.failed[0]();
    expect(lc.running).toBe(false);
    await expect(lc.call("projects.list")).rejects.toThrow(new Error("engine not running"));
    expect(call).not.toHaveBeenCalled();
    expect(logs.filter((l) => /failed repeatedly/.test(l))).toHaveLength(1);
    await lc.sync();
    expect(created).toHaveLength(2);
    await lc.call("projects.list");
    expect(call).toHaveBeenCalledOnce();
  });

  it("a failed sup.start() leaves the engine down and a retry starts a fresh one", async () => {
    const { lc, created } = setup(undefined, { n: 1 });
    await expect(lc.sync()).rejects.toThrow("spawn boom");
    expect(lc.running).toBe(false);
    await expect(lc.call("x")).rejects.toThrow("engine not running");
    await lc.sync();
    expect(created).toHaveLength(2);
    expect(lc.running).toBe(true);
  });

  it("provision failure after beforeSwap restarts the engine via the setup state hook", async () => {
    const { lc, created } = setup();
    await lc.sync();
    const hook = syncWhenSettled(lc, () => {});
    await lc.beforeSwap(); // provision stops the engine, then fails
    hook({ phase: "running" });
    await Promise.resolve();
    expect(lc.running).toBe(false);
    hook({ phase: "error" });
    await vi.waitFor(() => expect(created).toHaveLength(2));
    expect(lc.running).toBe(true);
  });

  it("setup hook ignores running and idle", async () => {
    const { lc, created } = setup();
    const hook = syncWhenSettled(lc, () => {});
    hook({ phase: "running" });
    hook({ phase: "idle" });
    await lc.stop();
    expect(created).toHaveLength(0);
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
