// IPC wiring for OBS and project import. Imports Electron: unit tests must not import this module.
import { stat } from "node:fs/promises";
import { dialog, type BrowserWindow } from "electron";
import { z } from "zod";
import { registerChannel } from "../ipc/handlers";
import { FridayDateSchema, ObsConnectSchema, localDate, type ObsWatch } from "./watch";

export interface ObsIpcDeps {
  watch: ObsWatch;
  call: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  getWindow: () => BrowserWindow | null;
}

const MEDIA_EXTENSIONS = ["mp4", "mkv", "mov", "m4a", "wav", "mp3", "webm", "flv", "ts", "aac"];

export function registerObsIpc(d: ObsIpcDeps): void {
  registerChannel("obs.connect", ObsConnectSchema, (input) => d.watch.connect(input));
  registerChannel("obs.status", z.undefined(), () => d.watch.getStatus());
  registerChannel("projects.list", z.undefined(), () => d.call("projects.list"));
  registerChannel("projects.import", z.object({ path: z.string().min(1), fridayDate: FridayDateSchema }), ({ path, fridayDate }) =>
    d.watch.importUnderRoots(path, fridayDate),
  );
  // The chosen path never reaches the renderer: main imports it itself, dating it by the file's local mtime.
  registerChannel("dialog.pickRecording", z.undefined(), async () => {
    const win = d.getWindow();
    const options = {
      title: "Choose a recording",
      properties: ["openFile" as const],
      filters: [
        { name: "Video and audio", extensions: MEDIA_EXTENSIONS },
        { name: "All files", extensions: ["*"] },
      ],
    };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const file = r.filePaths[0];
    if (r.canceled || !file) return { canceled: true as const };
    const date = localDate((await stat(file)).mtime);
    const out = await d.watch.importFile(file, date);
    return { canceled: false as const, fridayDate: date, result: out.imported ? out.result : null };
  });
}
