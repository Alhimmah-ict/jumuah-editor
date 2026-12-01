import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { dispatch, registerChannel, resetChannelsForTests } from "../../src/main/ipc/handlers";

describe("ipc registry", () => {
  beforeEach(() => resetChannelsForTests());

  it("unknown channel rejected", async () => {
    await expect(dispatch("nope", {})).rejects.toThrow(new Error("channel not allowed"));
  });

  it("schema violation rejected", async () => {
    const handler = vi.fn();
    registerChannel("t.echo", z.object({ n: z.number() }), handler);
    await expect(dispatch("t.echo", { n: "x" })).rejects.toThrow();
    expect(handler).not.toHaveBeenCalled();
  });

  it("registered channel called with parsed args", async () => {
    const handler = vi.fn(async (a: { n: number }) => a.n + 1);
    registerChannel("t.echo", z.object({ n: z.coerce.number() }), handler);
    await expect(dispatch("t.echo", { n: "41", extra: 1 })).resolves.toBe(42);
    expect(handler).toHaveBeenCalledWith({ n: 41 });
  });

  it("rejects prototype-chain channel names", async () => {
    await expect(dispatch("toString", undefined)).rejects.toThrow("channel not allowed");
  });
});
