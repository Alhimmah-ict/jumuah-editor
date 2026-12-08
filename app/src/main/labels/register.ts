// IPC wiring for labels. No Electron import, so unit tests can use it directly.
import path from "node:path";
import { z } from "zod";
import { registerChannel } from "../ipc/handlers";

const Hex32 = z.string().regex(/^[0-9a-f]{32}$/);
const Seconds = z.number().finite().nonnegative().nullable();

export const LabelSaveSchema = z.object({
  projectId: Hex32,
  variant: z.enum(["standard", "guest_single_language", "dutch_first", "no_jalsa", "late_start"]),
  mode: z.enum(["blind", "prefilled"]).default("blind"),
  labeller: z.string().trim().min(1).max(80),
  events: z.object({
    open_first_word: Seconds,
    seated: Seconds,
    stand_start: Seconds,
    dua_last_word: Seconds,
  }),
});

export interface LabelsIpcDeps {
  call: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  /** `app.isPackaged`. Exporting to the repo is a development-only action. */
  isPackaged: boolean;
  /** Repository root (only meaningful when not packaged). */
  repoRoot: string;
}

/** Fixed destination: the renderer never supplies a path. */
export function exportDir(repoRoot: string): string {
  return path.join(repoRoot, "eval", "labels");
}

export function registerLabelsIpc(d: LabelsIpcDeps): void {
  registerChannel("labels.get", z.object({ projectId: Hex32 }), ({ projectId }) => d.call("labels.get", { project_id: projectId }));
  registerChannel("labels.save", LabelSaveSchema, ({ projectId, variant, mode, labeller, events }) =>
    d.call("labels.save", { project_id: projectId, variant, mode, labeller, events }),
  );
  registerChannel("labels.list", z.undefined(), () => d.call("labels.list"));
  registerChannel("labels.export", z.undefined(), () => {
    if (d.isPackaged) throw new Error("Exporting labels is only available in development builds.");
    return d.call("labels.export", { dest: exportDir(d.repoRoot) });
  });
}
