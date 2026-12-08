import { app, BrowserWindow, ipcMain, net, protocol, session, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { installIpc, registerChannel } from "./ipc/handlers";
import { registerSetup } from "./setup/register";

const APP_SCHEME = "app";
const APP_ORIGIN = `${APP_SCHEME}://app`; // used for the initial load URL
const RENDERER_DIR = path.join(__dirname, "..", "renderer");
// Dev server is honoured only in unpackaged runs.
const DEV_URL = !app.isPackaged ? process.env.JUMUAH_DEV_URL : undefined;
let mainWindow: BrowserWindow | null = null;

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

registerChannel("app.version", z.undefined(), () => app.getVersion());
registerSetup({ getWindow: () => mainWindow });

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
  applySessionHardening();
  installIpc(ipcMain, isTrustedSender);
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
