// Production wiring for jmedia://. Imports Electron indirectly; unit tests must not import this module.
import { z } from "zod";
import { registerChannel } from "../ipc/handlers";
import { mediaRootsCached } from "../settings";
import { MEDIA_SCHEME, registerMediaProtocol, type ResolveFn } from "./protocol";

const Hex32 = z.string().regex(/^[0-9a-f]{32}$/);

export type EngineCall = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export function registerMediaIpc(): void {
  registerChannel("media.url", z.object({ projectId: Hex32, artifactId: Hex32 }), ({ projectId, artifactId }) =>
    `${MEDIA_SCHEME}://media/${projectId}/${artifactId}`,
  );
}

/** Resolves opaque IDs through the engine (`artifacts.resolve`). Any engine error maps to 404 in the handler. */
export function artifactResolver(call: EngineCall): ResolveFn {
  return async (projectId, artifactId) => {
    const r = (await call("artifacts.resolve", { project_id: projectId, artifact_id: artifactId })) as { path?: unknown };
    return typeof r?.path === "string" ? r.path : null;
  };
}

/** `call` is the engine RPC (EngineLifecycle.call). */
export function registerMedia(call: EngineCall): Promise<void> {
  return registerMediaProtocol(artifactResolver(call), mediaRootsCached);
}
