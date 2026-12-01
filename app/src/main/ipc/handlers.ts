import type { IpcMain, IpcMainInvokeEvent } from "electron";
import type { z } from "zod";

export const INVOKE_CHANNEL = "jumuah:invoke";
export const EVENT_CHANNEL = "jumuah:event";
/** Events main may forward to the renderer. Keep in sync with src/preload/index.ts. */
export const ALLOWED_EVENTS = ["job.progress", "setup.progress", "obs.status"] as const;
export type AllowedEvent = (typeof ALLOWED_EVENTS)[number];

interface Entry {
  schema: z.ZodType;
  handler: (args: never) => unknown;
}

const registry = new Map<string, Entry>();

/** Each feature registers its own channels; anything not registered is rejected. */
export function registerChannel<S extends z.ZodType>(
  name: string,
  schema: S,
  handler: (args: z.output<S>) => unknown,
): void {
  if (registry.has(name)) throw new Error(`channel already registered: ${name}`);
  registry.set(name, { schema, handler: handler as (args: never) => unknown });
}

export async function dispatch(channel: unknown, args: unknown): Promise<unknown> {
  const entry = typeof channel === "string" ? registry.get(channel) : undefined;
  if (!entry) throw new Error("channel not allowed");
  const parsed = entry.schema.parse(args);
  return entry.handler(parsed as never);
}

export function installIpc(ipcMain: IpcMain, isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  ipcMain.handle(INVOKE_CHANNEL, (event, channel: unknown, args: unknown) => {
    if (!isTrustedSender(event)) throw new Error("channel not allowed");
    return dispatch(channel, args);
  });
}

export function resetChannelsForTests(): void {
  registry.clear();
}

/** Forward a main-process event to a window; only allow-listed events leave main. */
export function emitEvent(target: { send(channel: string, ...args: unknown[]): void }, event: AllowedEvent, payload: unknown): void {
  if (!(ALLOWED_EVENTS as readonly string[]).includes(event)) throw new Error("event not allowed");
  target.send(EVENT_CHANNEL, event, payload);
}
