import { describe, expect, it } from "vitest";
import { appPaths } from "../../src/main/paths";
import { itRequestText } from "../../src/renderer/itRequestText";
import { askItPaths, isPolicyBlock } from "../../src/main/setup/policyBlock";

const err = (code: string, errno?: number) => Object.assign(new Error(code), { code, errno }) as NodeJS.ErrnoException;

describe("isPolicyBlock", () => {
  it("EACCES win32 -> true", () => expect(isPolicyBlock({ spawnError: err("EACCES") }, "win32")).toBe(true));
  it("EPERM with errno -4048 (Task 0) -> true", () =>
    expect(isPolicyBlock({ spawnError: err("EPERM", -4048) }, "win32")).toBe(true));
  it("errno -4048 alone -> true", () =>
    expect(isPolicyBlock({ spawnError: err("UNKNOWN", -4048) }, "win32")).toBe(true));
  it("uv stderr os error 5 -> true", () =>
    expect(isPolicyBlock({ exitCode: 2, stderr: "error: x\n  cause: Access denied (os error 5)" }, "win32")).toBe(true));
  it("Dutch ASR message -> true", () => {
    expect(isPolicyBlock({ exitCode: 1, stderr: "niet toegestaan door uw IT-beheerder" }, "win32")).toBe(true);
    expect(isPolicyBlock({ exitCode: 2, stderr: "cause: Toegang geweigerd. (os error 5)" }, "win32")).toBe(true);
    expect(isPolicyBlock({ exitCode: 2, stderr: "Failed to query Python interpreter\nToegang geweigerd." }, "win32")).toBe(true);
  });
  it("ENOENT -> false", () => expect(isPolicyBlock({ spawnError: err("ENOENT", -4058) }, "win32")).toBe(false));
  it("unrelated stderr -> false", () => expect(isPolicyBlock({ exitCode: 1, stderr: "network error" }, "win32")).toBe(false));
  it("darwin EACCES -> false", () => {
    expect(isPolicyBlock({ spawnError: err("EACCES") }, "darwin")).toBe(false);
    expect(isPolicyBlock({ stderr: "os error 5" }, "linux")).toBe(false);
  });
});

const BS = String.fromCharCode(92);
const w = (...parts: string[]): string => parts.join(BS);

describe("askItPaths", () => {
  it("keeps spaces", () => {
    const home = w("C:", "Users", "SCO LAPTOP");
    const local = w(home, "AppData", "Local");
    const paths = appPaths("win32", { LOCALAPPDATA: local }, home);
    const install = w(local, "Programs", "Jumuah Editor");
    expect(askItPaths(paths, install)).toEqual([
      install,
      w(local, "Jumuah Editor"),
      w(local, "Jumuah Editor", "python"),
      w(local, "Jumuah Editor", "ffmpeg"),
    ]);
  });
  it("posix paths keep spaces", () => {
    const paths = appPaths("darwin", {}, "/Users/a b");
    expect(askItPaths(paths, "/Applications/Jumuah Editor.app", "darwin")).toEqual([
      "/Applications/Jumuah Editor.app",
      "/Users/a b/Library/Application Support/Jumuah Editor",
      "/Users/a b/Library/Application Support/Jumuah Editor/python",
      "/Users/a b/Library/Application Support/Jumuah Editor/ffmpeg",
    ]);
  });
  it("request text lists one folder per line", () => {
    const t = itRequestText([w("C:", "A B"), w("C:", "C")]);
    expect(t.split("\n")).toContain(w("C:", "A B"));
    expect(t.split("\n")).toContain(w("C:", "C"));
  });
});
