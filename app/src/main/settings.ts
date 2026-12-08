import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { appPaths, type Platform } from "./paths";

const SettingsSchema = z.object({
  libraryRoot: z.string().min(1),
  obsFolders: z.array(z.string().min(1)),
  obsConfigured: z.boolean(),
  /** Not secret (the password lives in secrets.bin). */
  obsHost: z.string().min(1),
  obsPort: z.number().int().min(1).max(65535),
});
export type Settings = z.infer<typeof SettingsSchema>;
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Windows AV/indexers can briefly lock the target: retry EPERM/EBUSY. */
export function renameWithRetry(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== "EPERM" && code !== "EBUSY")) throw e;
      sleepSync(20);
    }
  }
}

export const SettingsPatchSchema = SettingsSchema.partial();

function defaults(paths = appPaths(process.platform as Platform, process.env, homedir())): Settings {
  return { libraryRoot: paths.libraryDefault, obsFolders: [], obsConfigured: false, obsHost: "localhost", obsPort: 4455 };
}

function settingsFile(appData?: string): string {
  const dir = appData ?? appPaths(process.platform as Platform, process.env, homedir()).appData;
  return path.join(dir, "settings.json");
}

let rootsCache: string[] | null = null;

/** Cached [libraryRoot, ...obsFolders]; invalidated by updateSettings. */
export function mediaRootsCached(): string[] {
  rootsCache ??= (() => {
    const s = getSettings();
    return [s.libraryRoot, ...s.obsFolders];
  })();
  return rootsCache;
}

/** Corrupt or invalid files fall back to the defaults (missing keys are filled from them). */
export function getSettings(appData?: string): Settings {
  const base = defaults();
  try {
    const parsed = SettingsSchema.safeParse({ ...base, ...JSON.parse(readFileSync(settingsFile(appData), "utf8")) });
    return parsed.success ? parsed.data : base;
  } catch {
    return base;
  }
}

export function updateSettings(patch: Partial<Settings>, appData?: string): Settings {
  const clean = Object.fromEntries(Object.entries(SettingsPatchSchema.parse(patch)).filter(([, v]) => v !== undefined));
  const next = SettingsSchema.parse({ ...getSettings(appData), ...clean });
  const file = settingsFile(appData);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    renameWithRetry(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* tmp may not exist */
    }
    throw e;
  }
  rootsCache = null;
  return next;
}
