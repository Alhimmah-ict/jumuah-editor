import type { Platform } from "../paths";
import { compareVersions, windowsBuild } from "./osVersion";

export const HOSTS = [
  "pypi.org",
  "files.pythonhosted.org",
  "github.com",
  "objects.githubusercontent.com",
  "huggingface.co",
] as const;

export interface PreflightDeps {
  /** version is the product version: macOS "14.0", Windows "10.0.<build>", glibc "2.28". */
  osInfo: { platform: Platform; version: string };
  freeBytes: (path: string) => Promise<number>;
  reach: (url: string) => Promise<boolean>;
  plannedBytes: number;
  /** Folder whose free space is checked. */
  targetPath?: string;
}

export interface PreflightProblem {
  code: "os_too_old" | "disk" | "unreachable";
  message: string;
  detail: string;
}

export interface PreflightResult {
  ok: boolean;
  problems: PreflightProblem[];
}

const MIN_MAC = "14.0";
const MIN_WIN_BUILD = 19045;
const MIN_GLIBC = "2.28";

function osProblem(os: PreflightDeps["osInfo"]): PreflightProblem | null {
  if (os.platform === "darwin") {
    if (compareVersions(os.version, MIN_MAC) >= 0) return null;
    return {
      code: "os_too_old",
      message: `Jumuah Editor needs macOS 14 or newer, but this Mac is running macOS ${os.version}.`,
      detail: `macOS ${os.version} < ${MIN_MAC}`,
    };
  }
  if (os.platform === "win32") {
    const build = windowsBuild(os.version);
    if (build >= MIN_WIN_BUILD) return null;
    return {
      code: "os_too_old",
      message: `Jumuah Editor needs Windows 10 version 22H2 (build ${MIN_WIN_BUILD}) or newer, but this PC is on build ${build}.`,
      detail: `Windows build ${build} < ${MIN_WIN_BUILD}`,
    };
  }
  if (compareVersions(os.version, MIN_GLIBC) >= 0) return null;
  return {
    code: "os_too_old",
    message: `Jumuah Editor needs glibc ${MIN_GLIBC} or newer, but this system has glibc ${os.version}.`,
    detail: `glibc ${os.version} < ${MIN_GLIBC}`,
  };
}

export async function preflight(deps: PreflightDeps): Promise<PreflightResult> {
  const problems: PreflightProblem[] = [];

  const os = osProblem(deps.osInfo);
  if (os) problems.push(os);

  const need = Math.ceil(2.5 * deps.plannedBytes);
  const target = deps.targetPath ?? "";
  const free = await deps.freeBytes(target);
  if (free < need) {
    const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
    problems.push({
      code: "disk",
      message: `Not enough free disk space${target ? ` at ${target}` : ""}: ${gb(need)} GB needed, ${gb(free)} GB free.`,
      detail: `free=${free} need=${need}`,
    });
  }

  const results = await Promise.all(
    HOSTS.map(async (host) => {
      try {
        return await deps.reach(`https://${host}/`);
      } catch {
        return false;
      }
    }),
  );
  HOSTS.forEach((host, i) => {
    if (!results[i]) {
      problems.push({
        code: "unreachable",
        message: `Cannot reach ${host}. Check your internet connection, proxy or firewall.`,
        detail: `HEAD https://${host}/ failed or timed out after 10 s`,
      });
    }
  });

  return { ok: problems.length === 0, problems };
}
