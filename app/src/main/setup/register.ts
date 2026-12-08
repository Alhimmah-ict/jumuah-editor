// Production wiring for first-run setup. Imports Electron, so unit tests must not import this module.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { app, clipboard } from "electron";
import { z } from "zod";
import type { ObsStatus } from "../guard/schedule";
import { emitEvent, registerChannel } from "../ipc/handlers";
import { appPaths, type Platform } from "../paths";
import { askItPaths, isPolicyBlock } from "./policyBlock";
import { SetupController, type SetupState } from "./controller";
import { resignTree } from "./macos";
import { preflight } from "./preflight";
import { defaultPreflightDeps } from "./preflightDeps";
import { STEPS, createSpawnRunner, provision, realFs, resolveUv } from "./provision";

/** Task 15b supplies the real OBS status; until then OBS is treated as not configured. */
export const NO_OBS: ObsStatus = { configured: false, connected: false, streaming: false, recording: false };

/** Rough space for Python, dependencies and models on top of the ffmpeg download. */
const BASE_BYTES = 3 * 1024 ** 3;

function plannedBytes(lockFile: string, platform: Platform): number {
  try {
    const entries = JSON.parse(readFileSync(lockFile, "utf8")) as Array<{ size: number; platforms: string[] }>;
    const key = `${platform}-${process.arch}`;
    return BASE_BYTES + entries.filter((e) => e.platforms.includes(key)).reduce((n, e) => n + e.size, 0);
  } catch {
    return BASE_BYTES;
  }
}

export interface SetupWiring {
  getWindow: () => { webContents: { send(channel: string, ...args: unknown[]): void; isDestroyed?(): boolean } } | null;
  obsStatus?: () => ObsStatus;
  /** Stops the engine just before the engine directory is swapped. */
  beforeSwap?: () => Promise<void>;
  /** Every setup state change (main uses it to (re)start the engine when setup ends). */
  onState?: (state: SetupState) => void;
}

export function registerSetup(w: SetupWiring): SetupController {
  const platform = process.platform as Platform;
  const paths = appPaths(platform, process.env, homedir());
  const resourcesPath = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), "..");
  // The folder holding the app itself: the install dir when packaged. In dev it is the app/ project folder,
  // which is only illustrative (nothing is installed there).
  const installDir = app.isPackaged ? path.dirname(process.execPath) : app.getAppPath();
  const lock = path.join(resourcesPath, "locks", "ffmpeg.lock.json");

  const controller = new SetupController(
    (onProgress) =>
      provision(app.getVersion(), {
        platform,
        paths,
        resourcesPath,
        uv: resolveUv(resourcesPath, platform, process.env),
        runner: createSpawnRunner({ platform }),
        fs: realFs,
        preflight: () =>
          preflight(defaultPreflightDeps(plannedBytes(lock, platform), paths.appData)),
        obs: w.obsStatus ?? (() => NO_OBS),
        now: () => new Date(),
        progress: onProgress,
        isPolicyBlock: (input) => isPolicyBlock(input, platform) && askItPaths(paths, installDir, platform),
        log: (m) => console.warn(`[setup] ${m}`),
        beforeSwap: w.beforeSwap,
        resignTree: platform === "darwin" ? (dir) => resignTree(dir) : undefined,
      }),
    (state) => {
      try {
        w.onState?.(state);
      } catch (e) {
        console.warn(`[setup] state hook failed: ${String(e)}`);
      }
      try {
        const win = w.getWindow();
        if (!win || (win.webContents.isDestroyed?.() ?? false)) return;
        emitEvent(win.webContents, "setup.progress", state);
      } catch (e) {
        console.warn(`[setup] could not send progress: ${String(e)}`);
      }
    },
    STEPS.filter((s) => s !== "resign" || platform === "darwin"),
  );

  registerChannel("setup.status", z.undefined(), () => controller.status());
  // Long-running: the UI follows progress through the setup.progress event, so these resolve to the
  // state at the moment they were called and the final state arrives as an event.
  registerChannel("setup.start", z.undefined(), () => {
    controller.start().catch((e: unknown) => console.warn(`[setup] start failed: ${String(e)}`));
    return controller.status();
  });
  registerChannel("setup.retry", z.undefined(), () => {
    controller.retry().catch((e: unknown) => console.warn(`[setup] retry failed: ${String(e)}`));
    return controller.status();
  });
  // Main denies renderer permission requests, so copying goes through main.
  registerChannel("clipboard.writeText", z.string().max(10_000), (text) => {
    clipboard.writeText(text);
  });
  return controller;
}
