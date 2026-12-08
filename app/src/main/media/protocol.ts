// jmedia://media/<projectId>/<artifactId> (IDs in the path: an all-digit host would be canonicalised to IPv4): serves library media by opaque IDs with Range support.
// This module must stay importable without Electron (unit tests); Electron is loaded lazily.
import { open, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

export const MEDIA_SCHEME = "jmedia";
/** No bypassCSP: the renderer CSP must allow `media-src jmedia:`. */
export const MEDIA_SCHEME_PRIVILEGES = { standard: true, secure: true, stream: true, supportFetchAPI: true } as const;

export type ResolveFn = (projectId: string, artifactId: string) => Promise<string | null>;
export interface MediaRequest {
  url: string;
  headers: Record<string, string> | { get(name: string): string | null };
  method?: string;
}

const ID = /^[0-9a-f]{32}$/;
const TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mkv": "video/x-matroska",
  ".mov": "video/quicktime",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
};

const text = (status: number, body: string, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers });

function header(req: MediaRequest, name: string): string | null {
  const h = req.headers;
  if (typeof (h as { get?: unknown }).get === "function") return (h as { get(n: string): string | null }).get(name);
  for (const [k, v] of Object.entries(h as Record<string, string>)) if (k.toLowerCase() === name) return v;
  return null;
}

/** Strict parse of the raw URL string (never the normalised one, which would hide `..`). */
function parseIds(raw: string): { projectId: string; artifactId: string } | null {
  if (/\.\.|%2e|%5c|%00|\\|\0/i.test(raw)) return null;
  const m = /^jmedia:\/\/media\/([^/?#]*)\/([^/?#]*)$/.exec(raw);
  if (!m || !ID.test(m[1]) || !ID.test(m[2])) return null;
  return { projectId: m[1], artifactId: m[2] };
}

type Range = { start: number; end: number } | "full" | "unsatisfiable";

/** Multi-range requests are answered with the full content (200); the player copes with that. */
function parseRange(value: string | null, size: number): Range {
  if (value === null) return "full";
  const m = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!m) return /^bytes=[\d\s,-]*,[\d\s,-]*$/i.test(value.trim()) ? "full" : "unsatisfiable";
  const [, a, b] = m;
  if (a === "" && b === "") return "unsatisfiable";
  let start: number;
  let end: number;
  if (a === "") {
    const n = Number(b);
    if (n === 0) return "unsatisfiable";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(a);
    end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  }
  if (!Number.isSafeInteger(start) || start >= size || start > end) return "unsatisfiable";
  return { start, end };
}

/** `file` must already be realpath'ed; roots are realpath'ed here. Shared with the OBS import guard. */
export async function insideRoots(file: string, roots: string[]): Promise<boolean> {
  const ci = process.platform === "win32";
  const norm = (x: string) => (ci ? x.toLowerCase() : x);
  for (const r of roots) {
    if (!path.isAbsolute(r)) continue;
    let root: string;
    try {
      root = await realpath(r);
    } catch {
      continue;
    }
    if (norm(file).startsWith(norm(root.endsWith(path.sep) ? root : root + path.sep))) return true;
  }
  return false;
}

export async function handleMediaRequest(req: MediaRequest, resolve: ResolveFn, roots: () => string[]): Promise<Response> {
  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return text(405, "Method not allowed", { Allow: "GET, HEAD" });
  const ids = parseIds(req.url);
  if (!ids) return text(400, "Bad request");

  let resolved: string | null;
  try {
    resolved = await resolve(ids.projectId, ids.artifactId);
  } catch {
    return text(404, "Not found");
  }
  if (!resolved) return text(404, "Not found");

  let file: string;
  try {
    file = await realpath(resolved);
  } catch {
    return text(404, "Not found");
  }
  if (!(await insideRoots(file, roots()))) return text(403, "Forbidden");
  // Open first, then fstat the descriptor: what we measure and stream is what we opened.
  let handle: FileHandle;
  try {
    handle = await open(file, "r");
  } catch {
    return text(404, "Not found");
  }
  let size: number;
  try {
    const st = await handle.stat();
    if (!st.isFile()) {
      await handle.close();
      return text(403, "Forbidden");
    }
    size = st.size;
  } catch {
    await handle.close().catch(() => undefined);
    return text(404, "Not found");
  }

  const base = {
    "Content-Type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
  };
  const range = parseRange(header(req, "range"), size);
  if (range === "unsatisfiable") {
    await handle.close().catch(() => undefined);
    return text(416, "", { ...base, "Content-Range": `bytes */${size}` });
  }

  const [start, end] = range === "full" ? [0, size - 1] : [range.start, range.end];
  const length = size === 0 ? 0 : end - start + 1;
  const headers: Record<string, string> = { ...base, "Content-Length": String(length) };
  if (range !== "full") headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  const status = range === "full" ? 200 : 206;
  if (method === "HEAD" || length === 0) {
    await handle.close().catch(() => undefined);
    return new Response(null, { status, headers });
  }
  // autoClose: the handle is closed on end, error or cancel (toWeb cancel destroys the stream).
  const body = Readable.toWeb(handle.createReadStream({ start, end })) as unknown as ReadableStream;
  return new Response(body, { status, headers });
}

export async function registerMediaProtocol(resolve: ResolveFn, roots: () => string[]): Promise<void> {
  const { protocol } = await import("electron");
  protocol.handle(MEDIA_SCHEME, (request) =>
    handleMediaRequest({ url: request.url, headers: request.headers, method: request.method }, resolve, roots),
  );
}
