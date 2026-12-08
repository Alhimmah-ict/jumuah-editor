import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SecretStore, type SecretCrypto } from "../../src/main/secrets";
import { getSettings, updateSettings } from "../../src/main/settings";

const fakeCrypto = (available = true): SecretCrypto => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from(`ENC:${Buffer.from(s, "utf8").reverse().toString("hex")}`),
  decryptString: (b) => Buffer.from(b.toString().slice(4), "hex").reverse().toString("utf8"),
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "jumuah-sec-é "));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("SecretStore", () => {
  it("password stored encrypted, never in settings.json", () => {
    const store = new SecretStore(path.join(dir, "secrets.bin"), fakeCrypto());
    store.set("obs_password", "hunter2-pässword");
    updateSettings({ obsConfigured: true }, dir);
    const bin = readFileSync(path.join(dir, "secrets.bin"), "utf8");
    expect(bin).not.toContain("hunter2");
    expect(JSON.parse(bin).obs_password).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(readFileSync(path.join(dir, "settings.json"), "utf8")).not.toContain("hunter2");
    expect(JSON.stringify(getSettings(dir))).not.toContain("hunter2");
    expect(store.get("obs_password")).toBe("hunter2-pässword");
    expect(store.get("missing")).toBeNull();
  });

  it("refuses to store when encryption is unavailable and writes nothing", () => {
    const store = new SecretStore(path.join(dir, "secrets.bin"), fakeCrypto(false));
    expect(() => store.set("obs_password", "x")).toThrow(/secure storage is not available/i);
    expect(() => readFileSync(path.join(dir, "secrets.bin"))).toThrow();
    expect(store.get("obs_password")).toBeNull();
  });

  it("corrupt file reads as empty and set recovers", () => {
    writeFileSync(path.join(dir, "secrets.bin"), "not json");
    const store = new SecretStore(path.join(dir, "secrets.bin"), fakeCrypto());
    expect(store.get("obs_password")).toBeNull();
    store.set("obs_password", "a");
    expect(store.get("obs_password")).toBe("a");
  });
});
