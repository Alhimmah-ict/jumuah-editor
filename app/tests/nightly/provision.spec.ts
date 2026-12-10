import { _electron as electron, expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/*
 * Nightly tier 2: first-run setup of the PACKAGED app, the way a user does it (click "Start setup").
 * The CI workflow rewrites the unpacked app's locks/ffmpeg.lock.json to a local fake mirror beforehand.
 * Required env: JUMUAH_PACKED_BIN (the unpacked app binary).
 */

function engineRoot(): string {
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA || path.join(homedir(), "AppData", "Local"), "Jumuah Editor", "engine");
  }
  if (process.platform === "darwin") return path.join(homedir(), "Library", "Application Support", "Jumuah Editor", "engine");
  return path.join(homedir(), ".local", "share", "jumuah-editor", "engine");
}

test("first-run setup of the packaged app completes against the fake mirror", async () => {
  const bin = process.env.JUMUAH_PACKED_BIN;
  if (!bin) throw new Error("JUMUAH_PACKED_BIN is not set");
  const root = engineRoot();
  const currentFile = path.join(root, "current.json");
  expect(existsSync(currentFile), "engine root must start clean").toBe(false);

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => k !== "JUMUAH_DEV_URL" && v !== undefined),
  ) as Record<string, string>;
  const app = await electron.launch({ executablePath: bin, env });
  const log: string[] = [];
  app.process().stdout?.on("data", (d: Buffer) => log.push(String(d)));
  app.process().stderr?.on("data", (d: Buffer) => log.push(String(d)));
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await page.getByRole("button", { name: "Start setup" }).click();

    // Poll the real outputs. Fail fast on a state the nightly cannot recover from.
    const deadline = Date.now() + 20 * 60_000;
    let last = "";
    while (Date.now() < deadline && !existsSync(currentFile)) {
      const status = (await page.getByRole("region", { name: "Setup" }).innerText()).replace(/\s+/g, " ");
      if (status !== last) {
        last = status;
        console.log(`[setup ui] ${status}`);
      }
      if (/Retry/.test(status) && !/\[\.\.\.\]/.test(status)) {
        throw new Error(`setup stopped before finishing (deferred or failed): ${status}\n${log.join("").slice(-4000)}`);
      }
      await page.waitForTimeout(3000);
    }
    expect(existsSync(currentFile), `current.json was not written\n${log.join("").slice(-4000)}`).toBe(true);

    const cur = JSON.parse(readFileSync(currentFile, "utf8")) as { version: string; path: string; backend: string };
    console.log(`current.json: ${JSON.stringify(cur)}`);
    expect(existsSync(path.join(cur.path, "selftest.ok")), "selftest.ok").toBe(true);
    expect(existsSync(path.join(path.dirname(root), "ffmpeg", "paths.json")), "ffmpeg paths.json").toBe(true);
    await expect(page.getByText("Setup is complete.")).toBeVisible({ timeout: 60_000 });
  } finally {
    await app.close().catch(() => undefined);
  }
});
