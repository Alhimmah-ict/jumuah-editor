import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ALLOWED_EVENTS, dispatch, installIpc, registerChannel, resetChannelsForTests } from "../../src/main/ipc/handlers";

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

describe("sender check and event allow-list", () => {
  it("rejects invoke from an untrusted sender", async () => {
    resetChannelsForTests();
    const handler = vi.fn(() => "ok");
    registerChannel("t.ok", z.undefined(), handler);
    let registered: ((e: unknown, c: unknown, a: unknown) => unknown) | undefined;
    const fakeIpc = { handle: (_n: string, fn: typeof registered) => (registered = fn) };
    installIpc(fakeIpc as never, (e: { senderFrame?: { url: string } | null }) => e.senderFrame?.url.startsWith("app://app/") === true);
    const evil = { senderFrame: { url: "https://evil.example/x" } };
    const good = { senderFrame: { url: "app://app/index.html" } };
    expect(() => registered!(evil, "t.ok", undefined)).toThrow("channel not allowed");
    expect(() => registered!({ senderFrame: null }, "t.ok", undefined)).toThrow("channel not allowed");
    expect(handler).not.toHaveBeenCalled();
    await expect(registered!(good, "t.ok", undefined)).resolves.toBe("ok");
  });

  it("preload allow-list matches main allow-list", () => {
    const src = readFileSync(path.join(__dirname, "../../src/preload/index.ts"), "utf8");
    const m = /ALLOWED_EVENTS: readonly string\[\] = \[([^\]]*)\]/.exec(src);
    const list = [...(m?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    expect(list).toEqual([...ALLOWED_EVENTS]);
  });
});
