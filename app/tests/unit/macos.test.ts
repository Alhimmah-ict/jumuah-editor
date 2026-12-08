import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isMachO, resignTree } from "../../src/main/setup/macos";

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "macos-test "));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const MAGICS = ["feedfacf", "cffaedfe", "cafebabe", "bebafeca"];

describe("isMachO", () => {
  it("true for the four magics, false otherwise", () => {
    for (const m of MAGICS.filter((x) => x !== "bebafeca")) expect(isMachO(Buffer.from(m + "00000002", "hex"))).toBe(true);
    expect(isMachO(Buffer.from("bebafeca02000000", "hex"))).toBe(true);
    expect(isMachO(Buffer.from("cafebabe00000000", "hex"))).toBe(false);
    expect(isMachO(Buffer.from("cafebabe", "hex"))).toBe(false);
    expect(isMachO(Buffer.from("#!/bin", "utf8"))).toBe(false);
    expect(isMachO(Buffer.from("feed", "hex"))).toBe(false);
    // Java class file: cafebabe, minor 0, major 0x34
    expect(isMachO(Buffer.from("cafebabe00000034", "hex"))).toBe(false);
    expect(isMachO(Buffer.alloc(0))).toBe(false);
  });
});

describe("resignTree", () => {
  it("strips quarantine first, re-signs only failures, reports failures without throwing", async () => {
    const macho = (n: string) => writeFile(join(tmp, "sub dir", n), Buffer.concat([Buffer.from("cffaedfe", "hex"), Buffer.from("x")]));
    await mkdir(join(tmp, "sub dir"), { recursive: true });
    await macho("good");
    await macho("bad");
    await macho("worse");
    await writeFile(join(tmp, "script.sh"), "#!/bin/sh\n");
    await writeFile(join(tmp, "tiny"), "ab");
    const calls: Array<[string, string[]]> = [];
    const exec = async (cmd: string, args: string[]) => {
      calls.push([cmd, args]);
      const file = args[args.length - 1]!;
      if (cmd === "codesign" && args[0] === "--verify") return { code: file.endsWith("good") ? 0 : 1, stderr: "invalid" };
      if (cmd === "codesign" && args[0] === "--force") return { code: file.endsWith("worse") ? 1 : 0, stderr: "nope" };
      return { code: 0, stderr: "" };
    };
    const r = await resignTree(tmp, exec);
    expect(calls[0]).toEqual(["xattr", ["-dr", "com.apple.quarantine", tmp]]);
    expect(r.checked).toBe(3);
    expect(r.resigned).toBe(1);
    expect(r.failed).toEqual([join(tmp, "sub dir", "worse")]);
    const signs = calls.filter(([, a]) => a[0] === "--force");
    expect(signs.map(([, a]) => a)).toContainEqual(["--force", "-s", "-", join(tmp, "sub dir", "bad")]);
    expect(signs.some(([, a]) => a[a.length - 1]!.endsWith("good"))).toBe(false);
  });

  it("an exec that throws is a failure, not an exception", async () => {
    await writeFile(join(tmp, "m"), Buffer.from("feedfacf", "hex"));
    const exec = async (cmd: string) => {
      if (cmd === "xattr") return { code: 0, stderr: "" };
      throw new Error("spawn ENOENT");
    };
    const r = await resignTree(tmp, exec);
    expect(r.failed).toEqual([join(tmp, "m")]);
  });

  it("verifies at most 4 files at a time", async () => {
    for (let i = 0; i < 10; i++) await writeFile(join(tmp, `m${i}`), Buffer.from("cafebabe00000002", "hex"));
    let active = 0;
    let peak = 0;
    const exec = async (cmd: string) => {
      if (cmd === "codesign") {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 10));
        active--;
      }
      return { code: 0, stderr: "" };
    };
    const r = await resignTree(tmp, exec);
    expect(r.checked).toBe(10);
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
  });
});
