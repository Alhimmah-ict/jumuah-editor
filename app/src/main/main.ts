import { app, BrowserWindow, ipcMain, net, protocol, session, type IpcMainInvokeEvent } from "electron";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { EngineLifecycle, syncWhenSettled, type EngineLike } from "./engine/lifecycle";
import { EngineSupervisor } from "./engine/supervisor";
import { emitEvent, installIpc, registerChannel, type AllowedEvent } from "./ipc/handlers";
import { registerLabelsIpc } from "./labels/register";
import { MEDIA_SCHEME, MEDIA_SCHEME_PRIVILEGES } from "./media/protocol";
import { registerMedia, registerMediaIpc } from "./media/register";
import { registerObsIpc } from "./obs/register";
import { ObsWatch } from "./obs/watch";
import { appPaths, type Platform } from "./paths";
import { getSecret, setSecret } from "./secrets";
import { getSettings, updateSettings } from "./settings";
import { registerSetup } from "./setup/register";

const APP_SCHEME = "app";
const APP_ORIGIN = `${APP_SCHEME}://app`; // used for the initial load URL
const RENDERER_DIR = path.join(__dirname, "..", "renderer");
// Dev server is honoured only in unpackaged runs.
const DEV_URL = !app.isPackaged ? process.env.JUMUAH_DEV_URL : undefined;
let mainWindow: BrowserWindow | null = null;

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src jmedia:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: MEDIA_SCHEME, privileges: { ...MEDIA_SCHEME_PRIVILEGES } },
]);

function sendEvent(event: AllowedEvent, payload: unknown): void {
  const wc = mainWindow?.webContents;
  if (!wc || wc.isDestroyed()) return;
  try {
    emitEvent(wc, event, payload);
  } catch (e) {
    console.warn(`[main] could not send ${event}: ${String(e)}`);
  }
}

const platform = process.platform as Platform;
const paths = appPaths(platform, process.env, homedir());
const resourcesPath = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), "..");

const obsWatch: ObsWatch = new ObsWatch({
  call: (m, p, s) => lifecycle.call(m, p, s),
  getSettings: () => getSettings(),
  updateSettings: (patch) => updateSettings(patch),
  getSecret,
  setSecret,
  emit: (s) => sendEvent("obs.status", s),
  log: (m) => console.warn(`[obs] ${m}`),
});

const lifecycle: EngineLifecycle = new EngineLifecycle({
  readCurrent: async () => {
    try {
      const j = JSON.parse(await readFile(path.join(paths.engineRoot, "current.json"), "utf8")) as { path?: unknown; python?: unknown };
      return typeof j.path === "string" && typeof j.python === "string" ? { path: j.path, python: j.python } : null;
    } catch {
      return null;
    }
  },
  createSupervisor: (opts) => new EngineSupervisor(opts) as unknown as EngineLike,
  appData: paths.appData,
  engineSrcDir: path.join(resourcesPath, "engine", "src"),
  getLibraryRoot: () => getSettings().libraryRoot,
  onNotification: (method, params) => {
    if (method === "job.progress") sendEvent("job.progress", params);
    else if (method.startsWith("obs.")) obsWatch.handleNotification(method, params);
  },
  onStarted: () => void obsWatch.pollNow(),
  log: (m) => console.warn(`[engine] ${m}`),
});

registerChannel("app.version", z.undefined(), () => app.getVersion());
registerSetup({
  getWindow: () => mainWindow,
  obsStatus: () => obsWatch.getStatus(),
  beforeSwap: () => lifecycle.beforeSwap(),
  // Once setup has settled, make sure the engine runs (restarts it after an aborted swap).
  onState: syncWhenSettled(lifecycle, (m) => console.warn(`[engine] ${m}`)),
});
registerMediaIpc();
registerLabelsIpc({ call: (m, p) => lifecycle.call(m, p), isPackaged: app.isPackaged, repoRoot: resourcesPath });
registerObsIpc({ watch: obsWatch, call: (m, p) => lifecycle.call(m, p), getWindow: () => mainWindow });

function isOwnOrigin(url: string): boolean {
  try {
    const u = new URL(url);
    // Custom schemes report origin "null", so compare scheme and host explicitly.
    if (u.protocol === `${APP_SCHEME}:` && u.host === "app") return true;
    return DEV_URL !== undefined && u.origin === new URL(DEV_URL).origin;
  } catch {
    return false;
  }
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  if (!mainWindow || !frame) return false;
  const top = mainWindow.webContents.mainFrame;
  const isTop = frame.processId === top.processId && frame.routingId === top.routingId;
  return isTop && isOwnOrigin(frame.url);
}

function serveRenderer(): void {
  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== "app") return new Response("Forbidden", { status: 403 });
    let decoded: string;
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    if (decoded.includes("\\") || decoded.includes("\0")) return new Response("Forbidden", { status: 403 });
    const rel = decoded.replace(/^\/+/, "") || "index.html";
    const file = path.resolve(RENDERER_DIR, rel);
    if (!file.startsWith(RENDERER_DIR + path.sep)) return new Response("Forbidden", { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

function applySessionHardening(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  if (DEV_URL) return; // the dev server's meta CSP is relaxed for HMR; never used in built apps
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders: Record<string, string[]> = {};
    for (const [name, value] of Object.entries(details.responseHeaders ?? {})) {
      if (name.toLowerCase() !== "content-security-policy") responseHeaders[name] = value;
    }
    responseHeaders["Content-Security-Policy"] = [CSP];
    callback({ responseHeaders });
  });
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1100,
    height: 760,
    title: "Jumuah Editor",
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  mainWindow = win;
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const guard = (event: { url: string; preventDefault(): void }) => {
    if (!isOwnOrigin(event.url)) event.preventDefault();
  };
  win.webContents.on("will-navigate", guard);
  win.webContents.on("will-frame-navigate", guard);
  win.webContents.on("will-redirect", guard);
  void win.loadURL(DEV_URL ?? `${APP_ORIGIN}/index.html`);
}

void app.whenReady().then(() => {
  serveRenderer();
  void registerMedia((m, p) => lifecycle.call(m, p));
  applySessionHardening();
  installIpc(ipcMain, isTrustedSender);
  createWindow();
  // An already provisioned engine starts right away; first-run setup starts it when it finishes.
  void lifecycle
    .sync()
    .catch((e: unknown) => console.warn(`[engine] start failed: ${String(e)}`))
    .finally(() => {
      if (!quitting) void obsWatch.start();
    });
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

let quitting = false;
app.on("before-quit", (event) => {
  if (quitting) return; // second pass, after the engine has stopped
  quitting = true;
  event.preventDefault();
  obsWatch.stop();
  // stop() also turns any queued or later sync() into a no-op, so no engine can start after this point.
  void lifecycle
    .stop()
    .catch((e: unknown) => console.warn(`[engine] stop failed: ${String(e)}`))
    .finally(() => app.quit());
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
