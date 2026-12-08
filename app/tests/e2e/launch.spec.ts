import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import path from "node:path";

let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  app = await electron.launch({
    args: [path.join(__dirname, "../../dist/main/main.js")],
    env: Object.fromEntries(Object.entries(process.env).filter(([k, v]) => k !== "JUMUAH_DEV_URL" && v !== undefined)) as Record<string, string>,
  });
  page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
  await app?.close();
});

test("title is Jumuah Editor", async () => {
  await expect(page).toHaveTitle("Jumuah Editor");
  await expect(page.getByText("No Fridays yet")).toBeVisible();
});

test("web preferences are hardened", async () => {
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents as unknown as { getLastWebPreferences(): Record<string, unknown> };
    const p = wc.getLastWebPreferences();
    return { contextIsolation: p.contextIsolation, sandbox: p.sandbox, nodeIntegration: p.nodeIntegration };
  });
  expect(prefs.contextIsolation).toBe(true);
  expect(prefs.sandbox).toBe(true);
  expect(!prefs.nodeIntegration).toBe(true);
  expect(await page.evaluate(() => typeof require + typeof process)).toBe("undefinedundefined");
});

test("preload API is allow-listed", async () => {
  expect(await page.evaluate(() => window.jumuah.invoke("app.version", undefined))).toMatch(/^\d+\.\d+\.\d+/);
  expect(await page.evaluate(() => window.jumuah.invoke("fs.readFile", "x").then(() => "ok", (e: Error) => String(e.message)))).toContain(
    "channel not allowed",
  );
  expect(await page.evaluate(() => { try { window.jumuah.on("evil" as never, () => {}); return "ok"; } catch { return "threw"; } })).toBe("threw");
});

test("window.open is denied", async () => {
  const result = await page.evaluate(() => window.open("https://example.com") === null);
  expect(result).toBe(true);
  expect(app.windows()).toHaveLength(1);
});

test("external navigation is prevented", async () => {
  const before = page.url();
  await page.evaluate(() => {
    location.href = "https://example.com/";
  });
  await page.waitForTimeout(1000);
  expect(page.url()).toBe(before);
});

test("CSP header and meta are present", async () => {
  const csp = await page.evaluate(async () => (await fetch(location.href)).headers.get("content-security-policy"));
  expect(csp).toContain("default-src 'self'");
  expect(csp).not.toContain("unsafe-eval");
  expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
  const meta = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  expect(meta).toContain("default-src 'self'");
});

test("app:// handler rejects traversal and foreign paths", async () => {
  const urls = [
    "app://app/../package.json",
    "app://app/%2e%2e%2fpackage.json",
    "app://app/%2e%2e/package.json",
    "app://app/C:/Windows/win.ini",
    "app://app/%5c..%5cpackage.json",
    "app://app/..%5cpackage.json",
    "app://app/%zz",
    "app://evil/index.html",
  ];
  for (const u of urls) {
    const out = await page.evaluate(async (url) => {
      try {
        const r = await fetch(url);
        return { status: r.status, body: (await r.text()).slice(0, 200) };
      } catch (e) {
        return { status: -1, body: String(e) };
      }
    }, u);
    expect(out.status, u).not.toBe(200);
    expect(out.body, u).not.toContain('"jumuah-editor-app"');
  }
});

test("jmedia scheme is registered and CSP allows media-src jmedia:", async () => {
  const csp = await page.evaluate(async () => (await fetch(location.href)).headers.get("content-security-policy"));
  expect(csp).toContain("media-src jmedia:");
  const meta = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  expect(meta).toContain("media-src jmedia:");
  // Fetched from main (the renderer's connect-src is 'self' only): a registered handler answers 404 for unknown IDs.
  // Not all digits: Chromium canonicalises an all-numeric host of a standard scheme into an IPv4 address.
  const zeros = "0".repeat(31) + "a";
  const status = await app.evaluate(async ({ net }, u) => (await net.fetch(u)).status, `jmedia://${zeros}/${zeros}`);
  expect(status).toBe(404);
});
