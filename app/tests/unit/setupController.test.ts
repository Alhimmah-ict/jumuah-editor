import { describe, expect, it } from "vitest";
import { SetupController, type SetupState } from "../../src/main/setup/controller";

const names = (s: SetupState) => s.steps.map((x) => `${x.name}:${x.state}`);

describe("SetupController", () => {
  it("tracks per-step progress and ends ready", async () => {
    const events: SetupState[] = [];
    const c = new SetupController(
      async (p) => {
        p({ step: "preflight", index: 0, total: 8 });
        p({ step: "python", index: 1, total: 8 });
        return { state: "ready", backend: "cpu", enginePath: "/e" };
      },
      (s) => events.push(s),
    );
    expect(c.status().phase).toBe("idle");
    const end = await c.start();
    expect(end.phase).toBe("ready");
    expect(events.some((e) => names(e).includes("python:active") && names(e).includes("preflight:done"))).toBe(true);
    expect(end.steps.every((s) => s.state === "done")).toBe(true);
  });

  it("failure marks the active step failed and gives a plain message; retry runs again", async () => {
    let n = 0;
    const c = new SetupController(async (p) => {
      p({ step: "ffmpeg", index: 4, total: 8 });
      if (n++ === 0) throw new Error("ffmpeg failed (exit 1): boom");
      return { state: "ready", backend: "cpu", enginePath: "/e" };
    }, () => {});
    const r1 = await c.start();
    expect(r1.phase).toBe("error");
    expect(r1.message).toMatch(/Setup could not finish.*boom/);
    expect(names(r1)).toContain("ffmpeg:failed");
    expect((await c.retry()).phase).toBe("ready");
  });

  it("deferred explains the Friday window and keeps finished steps", async () => {
    const c = new SetupController(async (p) => {
      p({ step: "python", index: 1, total: 8 });
      return { state: "deferred", reason: "friday_window" };
    }, () => {});
    const r = await c.start();
    expect(r.phase).toBe("deferred");
    expect(r.message).toMatch(/Friday/);
    expect(names(r)).toContain("preflight:done");
    expect(names(r)).toContain("python:pending");
  });

  it("needs_it lists the blocked paths", async () => {
    const c = new SetupController(async () => ({ state: "needs_it", paths: ["C:/a b"] }), () => {});
    const r = await c.start();
    expect(r.phase).toBe("needs_it");
    expect(r.message).toContain("C:/a b");
  });

  it("needs_it carries the technical detail", async () => {
    const c = new SetupController(async () => ({ state: "needs_it", paths: ["/a"], detail: "spawn EPERM" }), () => {});
    expect((await c.start()).detail).toBe("spawn EPERM");
  });

  it("start when already ready does not re-provision", async () => {
    let calls = 0;
    const c = new SetupController(async () => {
      calls++;
      return { state: "ready", backend: "cpu", enginePath: "/e" };
    }, () => {});
    await c.start();
    expect((await c.start()).phase).toBe("ready");
    expect(calls).toBe(1);
  });

  it("start while running shares one run", async () => {
    let calls = 0;
    const c = new SetupController(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return { state: "ready", backend: "cpu", enginePath: "/e" };
    }, () => {});
    await Promise.all([c.start(), c.start()]);
    expect(calls).toBe(1);
  });
});
