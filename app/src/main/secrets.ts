// Secrets live only as safeStorage ciphertext in <appData>/secrets.bin (JSON map name -> base64).
// Never plaintext, never in settings.json, logs, argv or env. Importable without Electron (lazy import below).
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { appPaths, type Platform } from "./paths";
import { renameWithRetry } from "./settings";

export interface SecretCrypto {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(cipher: Buffer): string;
  /** Electron, Linux only: "basic_text" and "unknown" mean no real keyring (the key is effectively public). */
  getSelectedStorageBackend?(): string;
}

export const UNAVAILABLE_MESSAGE =
  "Secure storage is not available on this computer, so the OBS password cannot be saved. " +
  "On Linux, install and unlock a system keyring (for example GNOME Keyring or KWallet), then try again.";

const NAME = /^[a-z][a-z0-9_]{0,63}$/;

export class SecretStore {
  constructor(
    private readonly file: string,
    private readonly crypto: SecretCrypto,
    private readonly platform: string = process.platform,
  ) {}

  /** Encryption is available AND, on Linux, backed by a real keyring (not basic_text / unknown). */
  private usable(): boolean {
    if (!this.crypto.isEncryptionAvailable()) return false;
    if (this.platform !== "linux") return true;
    try {
      const backend = this.crypto.getSelectedStorageBackend?.();
      return backend !== "basic_text" && backend !== "unknown";
    } catch {
      return false;
    }
  }

  private read(): Record<string, string> {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
      return Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === "string")) as Record<string, string>;
    } catch {
      return {};
    }
  }

  set(name: string, value: string): void {
    if (!NAME.test(name)) throw new Error("invalid secret name");
    if (!this.usable()) throw new Error(UNAVAILABLE_MESSAGE);
    const map = this.read();
    map[name] = this.crypto.encryptString(value).toString("base64");
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(map), { encoding: "utf8", mode: 0o600 });
      renameWithRetry(tmp, this.file);
    } catch (e) {
      try {
        unlinkSync(tmp);
      } catch {
        /* tmp may not exist */
      }
      throw e;
    }
  }

  get(name: string): string | null {
    const b64 = this.read()[name];
    if (b64 === undefined || !this.usable()) return null;
    try {
      return this.crypto.decryptString(Buffer.from(b64, "base64"));
    } catch {
      return null;
    }
  }
}

async function defaultStore(): Promise<SecretStore> {
  const { safeStorage } = await import("electron");
  const file = path.join(appPaths(process.platform as Platform, process.env, homedir()).appData, "secrets.bin");
  return new SecretStore(file, safeStorage);
}

export async function setSecret(name: string, value: string): Promise<void> {
  (await defaultStore()).set(name, value);
}

export async function getSecret(name: string): Promise<string | null> {
  return (await defaultStore()).get(name);
}
