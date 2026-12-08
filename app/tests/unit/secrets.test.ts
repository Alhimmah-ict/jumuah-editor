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

  it("on Linux refuses basic_text and unknown backends, accepts a real keyring", () => {
    for (const backend of ["basic_text", "unknown"]) {
      const f = path.join(dir, `s-${backend}.bin`);
      const store = new SecretStore(f, { ...fakeCrypto(), getSelectedStorageBackend: () => backend }, "linux");
      expect(() => store.set("obs_password", "x")).toThrow(/secure storage is not available/i);
      expect(() => readFileSync(f)).toThrow();
    }
    const ok = new SecretStore(path.join(dir, "ok.bin"), { ...fakeCrypto(), getSelectedStorageBackend: () => "gnome_libsecret" }, "linux");
    ok.set("obs_password", "x");
    expect(ok.get("obs_password")).toBe("x");
    // a throwing probe is treated as unusable
    const bad = new SecretStore(path.join(dir, "bad.bin"), { ...fakeCrypto(), getSelectedStorageBackend: () => { throw new Error("x"); } }, "linux");
    expect(() => bad.set("obs_password", "x")).toThrow();
  });

  it("the backend check does not apply off Linux", () => {
    const store = new SecretStore(path.join(dir, "w.bin"), { ...fakeCrypto(), getSelectedStorageBackend: () => "basic_text" }, "win32");
    store.set("obs_password", "x");
    expect(store.get("obs_password")).toBe("x");
  });

  it("decrypt failure reads as null", () => {
    const c = fakeCrypto();
    const store = new SecretStore(path.join(dir, "secrets.bin"), c);
    store.set("obs_password", "x");
    const broken = new SecretStore(path.join(dir, "secrets.bin"), {
      ...c,
      decryptString: () => {
        throw new Error("bad key");
      },
    });
    expect(broken.get("obs_password")).toBeNull();
  });

  it("corrupt file reads as empty and set recovers", () => {
    writeFileSync(path.join(dir, "secrets.bin"), "not json");
    const store = new SecretStore(path.join(dir, "secrets.bin"), fakeCrypto());
    expect(store.get("obs_password")).toBeNull();
    store.set("obs_password", "a");
    expect(store.get("obs_password")).toBe("a");
  });
});
