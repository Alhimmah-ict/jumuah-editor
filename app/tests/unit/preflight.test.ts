import { describe, expect, it } from "vitest";
import { appPaths, uvBinary } from "../../src/main/paths";
import { HOSTS, preflight, type PreflightDeps } from "../../src/main/setup/preflight";
import { darwinToMacOS, windowsBuild } from "../../src/main/setup/osVersion";

const GB = 1024 ** 3;
function deps(over: Partial<PreflightDeps> = {}): PreflightDeps {
  return {
    osInfo: { platform: "win32", version: "10.0.19045" },
    freeBytes: async () => 100 * GB,
    reach: async () => true,
    plannedBytes: 4 * GB,
    ...over,
  };
}

describe("appPaths", () => {
  it("windows paths with spaces", () => {
    const home = String.raw`C:\Users\SCO LAPTOP`;
    const p = appPaths("win32", { LOCALAPPDATA: String.raw`C:\Users\SCO LAPTOP\AppData\Local` }, home);
    expect(p.appData).toBe(String.raw`C:\Users\SCO LAPTOP\AppData\Local\Jumuah Editor`);
    expect(p.engineRoot).toBe(`${p.appData}${String.raw`\engine`}`);
    expect(p.modelsDir).toBe(`${p.appData}${String.raw`\models`}`);
    expect(p.libraryDefault.startsWith(home)).toBe(true);
    const fallback = appPaths("win32", {}, home);
    expect(fallback.appData).toBe(String.raw`C:\Users\SCO LAPTOP\AppData\Local\Jumuah Editor`);
  });
  it("mac/linux paths", () => {
    const m = appPaths("darwin", {}, "/Users/a b");
    expect(m.appData).toBe("/Users/a b/Library/Application Support/Jumuah Editor");
    expect(m.pythonDir).toBe(`${m.appData}/python`);
    const l = appPaths("linux", {}, "/home/ü");
    expect(l.appData).toBe("/home/ü/.local/share/jumuah-editor");
    expect(l.uvCache).toBe(`${l.appData}/uv-cache`);
    expect(l.ffmpegDir).toBe(`${l.appData}/ffmpeg`);
  });
  it("uvBinary per platform", () => {
    expect(uvBinary(String.raw`C:\r es`, "win32")).toBe(String.raw`C:\r es\bin\uv.exe`);
    expect(uvBinary("/r", "darwin")).toBe("/r/bin/uv");
    expect(uvBinary("/r", "linux")).toBe("/r/bin/uv");
  });
});

describe("preflight", () => {
  it("ok when everything passes", async () => {
    expect(await preflight(deps())).toEqual({ ok: true, problems: [] });
  });
  it("disk problem when free < 2.5x", async () => {
    const r = await preflight(deps({ plannedBytes: 4 * GB, freeBytes: async () => 10 * GB - 1 }));
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => p.code)).toEqual(["disk"]);
  });
  it("ok at exactly 2.5x", async () => {
    const r = await preflight(deps({ plannedBytes: 4 * GB, freeBytes: async () => 10 * GB }));
    expect(r.ok).toBe(true);
  });
  it("os_too_old: macOS 13.6, build 19044, glibc 2.27", async () => {
    for (const osInfo of [
      { platform: "darwin" as const, version: "13.6" },
      { platform: "win32" as const, version: "10.0.19044" },
      { platform: "linux" as const, version: "2.27" },
    ]) {
      const r = await preflight(deps({ osInfo }));
      expect(r.problems.map((p) => p.code)).toEqual(["os_too_old"]);
    }
    for (const osInfo of [
      { platform: "darwin" as const, version: "14.0" },
      { platform: "linux" as const, version: "2.28" },
    ]) {
      expect((await preflight(deps({ osInfo }))).ok).toBe(true);
    }
  });
  it("unreachable host named in message, one per host", async () => {
    const down = new Set(["huggingface.co", "github.com"]);
    const r = await preflight(deps({ reach: async (u) => !down.has(new URL(u).hostname) }));
    expect(r.problems).toHaveLength(2);
    expect(r.problems.every((p) => p.code === "unreachable")).toBe(true);
    expect(r.problems.some((p) => p.message.includes("huggingface.co"))).toBe(true);
    expect(r.problems.some((p) => p.message.includes("github.com"))).toBe(true);
    expect(HOSTS).toHaveLength(5);
  });
  it("reach throwing counts as unreachable", async () => {
    const r = await preflight(deps({ reach: async () => { throw new Error("x"); } }));
    expect(r.problems).toHaveLength(5);
  });
});

describe("os version helpers", () => {
  it("darwin kernel to macOS", () => {
    expect(darwinToMacOS("23.1.0")).toBe("14.0");
    expect(darwinToMacOS("22.6.0")).toBe("13.0");
  });
  it("windows build", () => {
    expect(windowsBuild("10.0.19045")).toBe(19045);
  });
});
