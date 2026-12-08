import { execFile } from "node:child_process";
import { open, readdir } from "node:fs/promises";
import { join } from "node:path";

/*
 * macOS only: downloaded binaries carry quarantine and may have invalid signatures. Strip quarantine
 * first, then verify every Mach-O file and ad-hoc re-sign only the ones that fail verification.
 */

export interface ExecResult {
  code: number;
  stderr: string;
}
export type ExecFn = (cmd: string, args: string[]) => Promise<ExecResult>;

export interface ResignSummary {
  checked: number;
  resigned: number;
  failed: string[];
}

const THIN = new Set(["feedfacf", "cffaedfe"]);
const PARALLEL = 4;

/** Fat binaries share the 0xcafebabe magic with Java class files; nfat_arch (1..30) tells them apart. */
export function isMachO(buf: Uint8Array): boolean {
  if (buf.length < 4) return false;
  const b = Buffer.from(buf.subarray(0, 8));
  const magic = b.subarray(0, 4).toString("hex");
  if (THIN.has(magic)) return true;
  if (buf.length < 8) return false;
  const n = magic === "cafebabe" ? b.readUInt32BE(4) : magic === "bebafeca" ? b.readUInt32LE(4) : 0;
  return n >= 1 && n <= 30;
}

export const realExec: ExecFn = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 1 << 20, timeout: 60_000 }, (err, _stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : -1) : 0;
      resolve({ code, stderr: String(stderr || err?.message || "") });
    });
  });

async function* walk(dir: string): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) yield* walk(full);
    else if (e.isFile()) yield full; // symlinks are skipped on purpose
  }
}

async function headIsMachO(file: string): Promise<boolean> {
  try {
    const h = await open(file, "r");
    try {
      const buf = Buffer.alloc(8);
      const { bytesRead } = await h.read(buf, 0, 8, 0);
      return isMachO(buf.subarray(0, bytesRead));
    } finally {
      await h.close();
    }
  } catch {
    return false;
  }
}

async function safe(exec: ExecFn, cmd: string, args: string[]): Promise<ExecResult> {
  try {
    return await exec(cmd, args);
  } catch (e) {
    return { code: -1, stderr: String(e) };
  }
}

export async function resignTree(dir: string, exec: ExecFn = realExec): Promise<ResignSummary> {
  // Quarantine is best effort: a tree without the attribute makes xattr fail harmlessly.
  await safe(exec, "xattr", ["-dr", "com.apple.quarantine", dir]);

  const files: string[] = [];
  for await (const f of walk(dir)) if (await headIsMachO(f)) files.push(f);

  const invalid: string[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < files.length) {
      const f = files[next++]!;
      if ((await safe(exec, "codesign", ["--verify", f])).code !== 0) invalid.push(f);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, files.length) }, worker));

  let resigned = 0;
  const failed: string[] = [];
  for (const f of invalid.sort()) {
    if ((await safe(exec, "codesign", ["--force", "-s", "-", f])).code === 0) resigned++;
    else failed.push(f);
  }
  return { checked: files.length, resigned, failed };
}
