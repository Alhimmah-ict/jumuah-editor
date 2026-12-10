import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleMediaRequest } from "../../src/main/media/protocol";

const P = "a".repeat(32);
const A = "b".repeat(32);
const M = "jmedia://media/";
const url = `${M}${P}/${A}`;
const DATA = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz");

let base: string;
let root: string;
let outside: string;
let file: string;

beforeAll(() => {
  base = mkdtempSync(path.join(tmpdir(), "jmedia-"));
  root = path.join(base, "lib root");
  outside = path.join(base, "outside");
  mkdirSync(path.join(root, "OBS Opnames"), { recursive: true });
  mkdirSync(outside);
  file = path.join(root, "OBS Opnames", "2026-12-05 13-01-22 é.mkv");
  writeFileSync(file, DATA);
  writeFileSync(path.join(outside, "secret.mp4"), "secret");
  symlinkSync(outside, path.join(root, "link"), "junction");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const req = (headers: Record<string, string> = {}, u = url, method = "GET") => ({ url: u, headers, method });
const ok = (p: string | null) => vi.fn(async () => p);
const text = async (r: Response) => Buffer.from(await r.arrayBuffer()).toString();

describe("handleMediaRequest", () => {
  it("serves file with spaces and non-ASCII inside root", async () => {
    const r = await handleMediaRequest(req(), ok(file), () => [root]);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("video/x-matroska");
    expect(r.headers.get("accept-ranges")).toBe("bytes");
    expect(r.headers.get("content-length")).toBe(String(DATA.length));
    expect(await text(r)).toBe(DATA.toString());
  });

  it("range -> 206 with exact bytes", async () => {
    const roots = () => [root];
    const r = await handleMediaRequest(req({ range: "bytes=2-5" }), ok(file), roots);
    expect(r.status).toBe(206);
    expect(r.headers.get("content-range")).toBe(`bytes 2-5/${DATA.length}`);
    expect(r.headers.get("content-length")).toBe("4");
    expect(await text(r)).toBe("2345");
    const open = await handleMediaRequest(req({ range: "bytes=30-" }), ok(file), roots);
    expect(open.headers.get("content-range")).toBe(`bytes 30-35/36`);
    expect(await text(open)).toBe("uvwxyz");
    const suffix = await handleMediaRequest(req({ range: "bytes=-4" }), ok(file), roots);
    expect(suffix.status).toBe(206);
    expect(await text(suffix)).toBe("wxyz");
    const one = await handleMediaRequest(req({ range: "BYTES=0-0" }), ok(file), roots);
    expect(one.status).toBe(206);
    expect(await text(one)).toBe("0");
    const clamp = await handleMediaRequest(req({ range: "bytes=34-999" }), ok(file), roots);
    expect(await text(clamp)).toBe("yz");
  });

  it("unsatisfiable or malformed range -> 416", async () => {
    for (const range of ["bytes=36-", "bytes=40-50", "bytes=5-2", "bytes=-0", "bytes=abc", "items=0-1"]) {
      const r = await handleMediaRequest(req({ range }), ok(file), () => [root]);
      expect(r.status, range).toBe(416);
      expect(r.headers.get("content-range")).toBe(`bytes */${DATA.length}`);
    }
  });

  it("multi-range -> 200 full content", async () => {
    const r = await handleMediaRequest(req({ range: "bytes=0-1,4-5" }), ok(file), () => [root]);
    expect(r.status).toBe(200);
    expect(await text(r)).toBe(DATA.toString());
  });

  it("HEAD has headers and no body; other methods 405", async () => {
    const h = await handleMediaRequest(req({}, url, "HEAD"), ok(file), () => [root]);
    expect(h.status).toBe(200);
    expect(h.headers.get("content-length")).toBe(String(DATA.length));
    expect(await text(h)).toBe("");
    const p = await handleMediaRequest(req({}, url, "POST"), ok(file), () => [root]);
    expect(p.status).toBe(405);
  });

  it("content types", async () => {
    for (const [ext, type] of [["mp4", "video/mp4"], ["mov", "video/quicktime"], ["wav", "audio/wav"], ["m4a", "audio/mp4"], ["bin", "application/octet-stream"]]) {
      const f = path.join(root, `t.${ext}`);
      writeFileSync(f, "x");
      const r = await handleMediaRequest(req(), ok(f), () => [root]);
      expect(r.headers.get("content-type")).toBe(type);
    }
  });

  it("symlink/junction escaping root -> 403", async () => {
    const r = await handleMediaRequest(req(), ok(path.join(root, "link", "secret.mp4")), () => [root]);
    expect(r.status).toBe(403);
  });

  it("file outside any root -> 403; root itself is not a file", async () => {
    expect((await handleMediaRequest(req(), ok(path.join(outside, "secret.mp4")), () => [root])).status).toBe(403);
    expect((await handleMediaRequest(req(), ok(file), () => [])).status).toBe(403);
    expect((await handleMediaRequest(req(), ok(root), () => [root])).status).toBe(403);
  });

  it("second root (OBS folder) is allowed", async () => {
    const r = await handleMediaRequest(req(), ok(path.join(outside, "secret.mp4")), () => [root, outside]);
    expect(r.status).toBe(200);
  });

  it("unknown id -> 404 (null or engine error); missing file -> 404", async () => {
    expect((await handleMediaRequest(req(), ok(null), () => [root])).status).toBe(404);
    const boom = vi.fn(async () => {
      throw new Error("unknown artifact");
    });
    expect((await handleMediaRequest(req(), boom, () => [root])).status).toBe(404);
    expect((await handleMediaRequest(req(), ok(path.join(root, "nope.mp4")), () => [root])).status).toBe(404);
  });

  it("all-digit project id resolves", async () => {
    const resolve = ok(file);
    const r = await handleMediaRequest(req({}, `${M}${"1".repeat(32)}/${A}`), resolve, () => [root]);
    expect(r.status).toBe(200);
    expect(resolve).toHaveBeenCalledWith("1".repeat(32), A);
  });

  it("malformed URLs are rejected before resolving", async () => {
    const bad = [
      `${M}${P}/../${A}`,
      `${M}${P}/%2e%2e`,
      `${M}${P}/%2E%2E/${A}`,
      `${M}${P}/${A}/extra`,
      `${M}${P}/${A}%5cx`,
      `${M}${P}/${A}` + String.fromCharCode(92) + "x",
      `${M}${P}/` + String.fromCharCode(92) + A,
      `${M}${P}` + String.fromCharCode(92) + A,
      `${M}${P}/${A}%00`,
      `${M}${P}/`,
      `${M}${P}`,
      `${M}/${A}`,
      `jmedia:///${P}/${A}`,
      `jmedia://${P}/${A}`,
      `jmedia://other/${P}/${A}`,
      `jmedia://media:80/${P}/${A}`,
      `jmedia://user@media/${P}/${A}`,
      `${M}${"A".repeat(32)}/${A}`,
      `${M}${P}/${"g".repeat(32)}`,
      `${M}${P}/${"b".repeat(31)}`,
      `jmedia:////server/share/x`,
      `http://media/${P}/${A}`,
    ];
    for (const u of bad) {
      const resolve = ok(file);
      const r = await handleMediaRequest(req({}, u), resolve, () => [root]);
      expect(r.status, u).toBe(400);
      expect(resolve, u).not.toHaveBeenCalled();
    }
  });
});

describe("settings", () => {
  it("defaults, atomic update, corrupt fallback", async () => {
    const { getSettings, updateSettings } = await import("../../src/main/settings");
    const dir = path.join(base, "appdata");
    const d = getSettings(dir);
    expect(d.obsFolders).toEqual([]);
    expect(d.obsConfigured).toBe(false);
    const u = updateSettings({ obsFolders: ["/obs/folder"], obsConfigured: true }, dir);
    expect(getSettings(dir)).toEqual(u);
    expect(u.libraryRoot).toBe(d.libraryRoot);
    expect(() => updateSettings({ obsConfigured: "yes" } as never, dir)).toThrow();
    writeFileSync(path.join(dir, "settings.json"), "{not json");
    expect(getSettings(dir)).toEqual(d);
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ obsFolders: 5 }));
    expect(getSettings(dir)).toEqual(d);
  });
});

describe("roots", () => {
  it("relative roots are ignored", async () => {
    // a true relative path to a real directory: resolving it against cwd would succeed, so only an explicit
    // "ignore relative roots" check yields 403. On Windows with temp and cwd on different drives path.relative
    // returns an absolute path; then no true relative path exists, so fall back to a fixed one.
    const real = path.relative(process.cwd(), root);
    const rel = path.isAbsolute(real) ? path.join("some", path.basename(root)) : real;
    expect((await handleMediaRequest(req(), ok(file), () => [rel])).status).toBe(403);
  });
  it.skipIf(process.platform !== "win32")("case-variant drive letter matches (win32)", async () => {
    const swapped = root[0] === root[0].toLowerCase() ? root[0].toUpperCase() + root.slice(1) : root[0].toLowerCase() + root.slice(1);
    expect((await handleMediaRequest(req(), ok(file), () => [swapped])).status).toBe(200);
  });
});
