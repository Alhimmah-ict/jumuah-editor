// Production wiring for jmedia://. Imports Electron indirectly; unit tests must not import this module.
import { z } from "zod";
import { registerChannel } from "../ipc/handlers";
import { getSettings } from "../settings";
import { MEDIA_SCHEME, registerMediaProtocol } from "./protocol";

const Hex32 = z.string().regex(/^[0-9a-f]{32}$/);

export type EngineCall = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export function mediaRoots(): string[] {
  const s = getSettings();
  return [s.libraryRoot, ...s.obsFolders];
}

export function registerMediaIpc(): void {
  registerChannel("media.url", z.object({ projectId: Hex32, artifactId: Hex32 }), ({ projectId, artifactId }) =>
    `${MEDIA_SCHEME}://${projectId}/${artifactId}`,
  );
}

/** `call` is the engine RPC (supervisor.client.call). Any engine error maps to 404 in the handler. */
export function registerMedia(call: EngineCall): Promise<void> {
  return registerMediaProtocol(async (projectId, artifactId) => {
    const r = (await call("artifacts.resolve", { project_id: projectId, artifact_id: artifactId })) as { path?: unknown };
    return typeof r?.path === "string" ? r.path : null;
  }, mediaRoots);
}
