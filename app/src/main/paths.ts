import { posix, win32 } from "node:path";

export type Platform = "win32" | "darwin" | "linux";

export interface AppPaths {
  appData: string;
  engineRoot: string;
  pythonDir: string;
  uvCache: string;
  modelsDir: string;
  ffmpegDir: string;
  libraryDefault: string;
}

/** Pure: no process/os access. Uses the target platform's path flavour. */
export function appPaths(
  platform: Platform,
  env: Record<string, string | undefined>,
  home: string,
): AppPaths {
  const p = platform === "win32" ? win32 : posix;
  let appData: string;
  let libraryDefault: string;
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || p.join(home, "AppData", "Local");
    appData = p.join(local, "Jumuah Editor");
    libraryDefault = p.join(home, "Videos", "Jumuah Editor");
  } else if (platform === "darwin") {
    appData = p.join(home, "Library", "Application Support", "Jumuah Editor");
    libraryDefault = p.join(home, "Movies", "Jumuah Editor");
  } else {
    appData = p.join(home, ".local", "share", "jumuah-editor");
    libraryDefault = p.join(home, "Videos", "Jumuah Editor");
  }
  return {
    appData,
    engineRoot: p.join(appData, "engine"),
    pythonDir: p.join(appData, "python"),
    uvCache: p.join(appData, "uv-cache"),
    modelsDir: p.join(appData, "models"),
    ffmpegDir: p.join(appData, "ffmpeg"),
    libraryDefault,
  };
}

export function uvBinary(resourcesPath: string, platform: Platform): string {
  const p = platform === "win32" ? win32 : posix;
  return p.join(resourcesPath, "bin", platform === "win32" ? "uv.exe" : "uv");
}
