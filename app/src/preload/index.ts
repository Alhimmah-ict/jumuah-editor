// Sandboxed preload: only electron's contextBridge/ipcRenderer are available, so keep this file self-contained.
import { contextBridge, ipcRenderer } from "electron";

const ALLOWED_EVENTS: readonly string[] = ["job.progress", "setup.progress", "obs.status"];

contextBridge.exposeInMainWorld("jumuah", {
  invoke: (channel: string, args: unknown): Promise<unknown> => ipcRenderer.invoke("jumuah:invoke", channel, args),
  on: (event: string, cb: (payload: unknown) => void): (() => void) => {
    if (!ALLOWED_EVENTS.includes(event)) throw new Error("event not allowed");
    const listener = (_e: unknown, name: string, payload: unknown) => {
      if (name === event) cb(payload);
    };
    ipcRenderer.on("jumuah:event", listener);
    return () => {
      ipcRenderer.removeListener("jumuah:event", listener);
    };
  },
});
