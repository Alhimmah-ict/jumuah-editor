import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dispatch, resetChannelsForTests } from "../../src/main/ipc/handlers";
import { registerLabelsIpc } from "../../src/main/labels/register";

const PID = "c".repeat(32);
const EVENTS = { open_first_word: 1, seated: 2, stand_start: 3, dua_last_word: 4 };

describe("labels ipc", () => {
  const call = vi.fn(async () => ({ ok: true }));
  beforeEach(() => {
    resetChannelsForTests();
    call.mockClear();
  });

  it("maps get/save/list onto engine methods with snake_case params", async () => {
    registerLabelsIpc({ call, isPackaged: false, repoRoot: "/repo" });
    await dispatch("labels.get", { projectId: PID });
    expect(call).toHaveBeenLastCalledWith("labels.get", { project_id: PID });
    await dispatch("labels.save", { projectId: PID, variant: "standard", labeller: "owner", events: EVENTS });
    expect(call).toHaveBeenLastCalledWith("labels.save", { project_id: PID, variant: "standard", mode: "blind", labeller: "owner", events: EVENTS });
    await dispatch("labels.list", undefined);
    expect(call).toHaveBeenLastCalledWith("labels.list");
  });

  it("rejects malformed ids and events", async () => {
    registerLabelsIpc({ call, isPackaged: false, repoRoot: "/repo" });
    await expect(dispatch("labels.get", { projectId: "../x" })).rejects.toThrow();
    await expect(dispatch("labels.save", { projectId: PID, variant: "x", labeller: "o", events: EVENTS })).rejects.toThrow();
    await expect(dispatch("labels.save", { projectId: PID, variant: "standard", labeller: "o", events: { ...EVENTS, seated: -1 } })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it("exports only in dev, to a fixed repo folder", async () => {
    registerLabelsIpc({ call, isPackaged: false, repoRoot: "/repo" });
    await dispatch("labels.export", undefined);
    expect(call).toHaveBeenCalledWith("labels.export", { dest: path.join("/repo", "eval", "labels") });
    await expect(dispatch("labels.export", { dest: "/etc" })).rejects.toThrow();
  });

  it("refuses to export in a packaged build", async () => {
    registerLabelsIpc({ call, isPackaged: true, repoRoot: "/repo" });
    await expect(dispatch("labels.export", undefined)).rejects.toThrow(/development/);
    expect(call).not.toHaveBeenCalled();
  });
});
