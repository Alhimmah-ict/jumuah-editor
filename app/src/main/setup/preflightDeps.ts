// Production wiring. Imports Electron, so unit tests must not import this module.
import { statfs } from "node:fs/promises";
import { release } from "node:os";
import { dirname } from "node:path";
import { net } from "electron";
import type { Platform } from "../paths";
import { darwinToMacOS } from "./osVersion";
import type { PreflightDeps } from "./preflight";

async function freeBytes(path: string): Promise<number> {
  let p = path;
  for (;;) {
    try {
      const s = await statfs(p);
      return Number(s.bavail) * Number(s.bsize);
    } catch (e) {
      const parent = dirname(p);
      if (parent === p) throw e;
      p = parent;
    }
  }
}

async function reach(url: string): Promise<boolean> {
  try {
    const r = await net.fetch(url, { method: "HEAD", signal: AbortSignal.timeout(10_000) });
    return r.status > 0;
  } catch {
    return false;
  }
}

function osInfo(): PreflightDeps["osInfo"] {
  const platform = process.platform as Platform;
  if (platform === "darwin") return { platform, version: darwinToMacOS(release()) };
  if (platform === "win32") return { platform, version: release() };
  const report = process.report?.getReport() as
    | { header?: { glibcVersionRuntime?: string } }
    | undefined;
  return { platform: "linux", version: report?.header?.glibcVersionRuntime ?? "0.0" };
}

export function defaultPreflightDeps(plannedBytes: number, targetPath: string): PreflightDeps {
  return { osInfo: osInfo(), freeBytes, reach, plannedBytes, targetPath };
}
