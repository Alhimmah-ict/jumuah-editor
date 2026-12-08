import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { appPaths, type Platform } from "./paths";

const SettingsSchema = z.object({
  libraryRoot: z.string().min(1),
  obsFolders: z.array(z.string().min(1)),
  obsConfigured: z.boolean(),
});
export type Settings = z.infer<typeof SettingsSchema>;
export const SettingsPatchSchema = SettingsSchema.partial();

function defaults(paths = appPaths(process.platform as Platform, process.env, homedir())): Settings {
  return { libraryRoot: paths.libraryDefault, obsFolders: [], obsConfigured: false };
}

function settingsFile(appData?: string): string {
  const dir = appData ?? appPaths(process.platform as Platform, process.env, homedir()).appData;
  return path.join(dir, "settings.json");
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
  const next = SettingsSchema.parse({ ...getSettings(appData), ...SettingsPatchSchema.parse(patch) });
  const file = settingsFile(appData);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
  renameSync(tmp, file);
  return next;
}
