import { app, BrowserWindow, ipcMain, net, protocol, session } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { installIpc, registerChannel } from "./ipc/handlers";

const APP_SCHEME = "app";
const RENDERER_DIR = path.join(__dirname, "..", "renderer");
const DEV_URL = process.env.JUMUAH_DEV_URL;

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

registerChannel("app.version", z.undefined(), () => app.getVersion());

function isOwnOrigin(url: string): boolean {
  if (DEV_URL && url.startsWith(DEV_URL)) return true;
  try {
    return new URL(url).protocol === `${APP_SCHEME}:`;
  } catch {
    return false;
  }
}

function serveRenderer(): void {
  protocol.handle(APP_SCHEME, async (request) => {
    const { pathname } = new URL(request.url);
    const rel = decodeURIComponent(pathname).replace(/^\/+/, "") || "index.html";
    const file = path.resolve(RENDERER_DIR, rel);
    if (path.relative(RENDERER_DIR, file).startsWith("..")) return new Response("Forbidden", { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

function applyCsp(): void {
  if (DEV_URL) return; // the dev server's meta CSP is relaxed for HMR; never used in built apps
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, "Content-Security-Policy": [CSP] } });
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
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, url) => {
    if (!isOwnOrigin(url)) event.preventDefault();
  });
  void win.loadURL(DEV_URL ?? `${APP_SCHEME}://app/index.html`);
}

void app.whenReady().then(() => {
  serveRenderer();
  applyCsp();
  installIpc(ipcMain);
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
