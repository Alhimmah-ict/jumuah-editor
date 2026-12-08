import { posix, win32 } from "node:path";
import type { AppPaths, Platform } from "../paths";

/** What the provisioner knows about a failed child process: a spawn error, or an exit code plus stderr. */
export interface PolicyInput {
  spawnError?: NodeJS.ErrnoException;
  exitCode?: number;
  stderr?: string;
}

/** Recorded in docs/stage0/tooling-check.md: an ASR block gives spawn EPERM, errno -4048. */
const BLOCK_CODES = new Set(["EACCES", "EPERM"]);
const BLOCK_ERRNOS = new Set([-4048]);
/** uv stderr: "os error 5", English and Dutch (this laptop prints "Toegang geweigerd."). */
const BLOCK_STDERR =
  /os error 5|Access is denied|blocked by your administrator|niet toegestaan door uw IT-beheerder|Toegang geweigerd/i;

/** True only on Windows, where Defender ASR / AppLocker can block executables. */
export function isPolicyBlock(input: PolicyInput, platform: Platform): boolean {
  if (platform !== "win32") return false;
  const e = input.spawnError;
  if (e && ((e.code !== undefined && BLOCK_CODES.has(e.code)) || (e.errno !== undefined && BLOCK_ERRNOS.has(e.errno)))) {
    return true;
  }
  return !!input.stderr && BLOCK_STDERR.test(input.stderr);
}

/** The folders IT must allow: install dir, app data, Python and ffmpeg. Spaces are kept as-is. */
export function askItPaths(paths: AppPaths, installDir: string, platform: Platform = "win32"): string[] {
  const p = platform === "win32" ? win32 : posix;
  return [installDir, paths.appData, paths.pythonDir, paths.ffmpegDir].map((x) => p.normalize(x));
}
