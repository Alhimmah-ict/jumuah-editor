import { StringDecoder } from "node:string_decoder";
import type { Readable, Writable } from "node:stream";

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

export class EngineExited extends Error {
  constructor(message = "engine exited") {
    super(message);
    this.name = "EngineExited";
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };
export type NotificationHandler = (method: string, params: unknown) => void;

export interface RpcClientOptions {
  /** Longest accepted line in UTF-16 units; default 64 MB. A longer line closes the client. */
  maxLineLength?: number;
  /** Receives stdout lines that are not JSON (not protocol frames). */
  onNonJson?: (line: string) => void;
  /** Called after the client closed itself because the stream is unusable (oversize line). The owner must kill the engine. */
  onFatal?: (err: Error) => void;
}

/** JSON-RPC 2.0 client over line-delimited UTF-8 JSON (one object per line). */
export class RpcClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly handlers = new Set<NotificationHandler>();
  private closed = false;

  private readonly onNonJson?: (line: string) => void;
  private readonly onFatal?: (err: Error) => void;

  constructor(
    private readonly stdin: Writable,
    stdout: Readable,
    opts: RpcClientOptions = {},
  ) {
    const maxLine = opts.maxLineLength ?? 64 * 1024 * 1024;
    this.onNonJson = opts.onNonJson;
    this.onFatal = opts.onFatal;
    const decoder = new StringDecoder("utf8");
    let buf = "";
    stdout.on("data", (chunk: Buffer | string) => {
      if (this.closed) return;
      buf += typeof chunk === "string" ? chunk : decoder.write(chunk);
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) this.onLine(line);
      }
      if (buf.length > maxLine) {
        buf = "";
        const err = new EngineExited("engine line exceeded maximum length");
        this.close(err);
        this.onFatal?.(err);
      }
    });
    stdout.on("close", () => this.close(new EngineExited("engine stdout closed")));
    stdin.on("error", () => this.close(new EngineExited("engine stdin closed")));
  }

  /** Reject every pending call and refuse new ones. Idempotent. */
  close(err: Error = new EngineExited()): void {
    this.closed = true;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private onLine(line: string): void {
    type Frame = { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.onNonJson?.(line);
      return; // not a protocol frame
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      this.onNonJson?.(line); // valid JSON but not a frame (null, 123, "x", [])
      return;
    }
    const msg = parsed as Frame;
    if (typeof msg.method === "string" && msg.id === undefined) {
      for (const h of this.handlers) {
        try {
          h(msg.method, msg.params);
        } catch {
          // a faulty subscriber must not break the stream
        }
      }
      return;
    }
    if (typeof msg.id !== "number") return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.error !== undefined && msg.error !== null) {
      const e = (typeof msg.error === "object" ? msg.error : {}) as { code?: unknown; message?: unknown; data?: unknown };
      p.reject(new RpcError(String(e.message ?? "rpc error"), typeof e.code === "number" ? e.code : -32000, e.data));
    }
    else p.resolve(msg.result);
  }

  private write(obj: object): void {
    this.stdin.write(JSON.stringify(obj) + "\n");
  }

  /** Secrets are sent as `params._secrets` over stdin only. */
  call<T = unknown>(method: string, params?: Record<string, unknown>, secrets?: Record<string, string>): Promise<T> {
    if (this.closed) return Promise.reject(new EngineExited());
    const id = this.nextId++;
    const full = secrets ? { ...(params ?? {}), _secrets: secrets } : params;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      try {
        this.write({ jsonrpc: "2.0", id, method, ...(full ? { params: full } : {}) });
      } catch (e) {
        this.pending.delete(id);
        reject(e as Error);
      }
    });
  }

  /** Fire-and-forget request (no id). */
  notify(method: string, params?: Record<string, unknown>): void {
    if (this.closed) return;
    this.write({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
  }

  onNotification(cb: NotificationHandler): () => void {
    this.handlers.add(cb);
    return () => this.handlers.delete(cb);
  }
}
