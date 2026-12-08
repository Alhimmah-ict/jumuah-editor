import type { BlockReason } from "../guard/schedule";
import { STEPS, type ProvisionResult, type StepName } from "./provision";

/** Pure state holder for first-run setup. Electron wiring lives in register.ts. */

export type StepState = "pending" | "active" | "done" | "failed";
export type SetupPhase = "idle" | "running" | "ready" | "deferred" | "needs_it" | "error";

export interface SetupState {
  phase: SetupPhase;
  steps: Array<{ name: StepName; state: StepState }>;
  /** Plain-English explanation for deferred / needs_it / error. */
  message?: string;
  reason?: Exclude<BlockReason, null>;
  paths?: string[];
  /** Technical detail of the underlying error (needs_it), shown as text. */
  detail?: string;
}

export interface Progress {
  step: StepName;
  index: number;
  total: number;
}

export type RunProvision = (onProgress: (p: Progress) => void) => Promise<ProvisionResult>;

const DEFERRED_TEXT: Record<Exclude<BlockReason, null>, string> = {
  obs_active: "OBS is streaming or recording, so setup was paused. It will continue when you press Retry after OBS has stopped.",
  obs_unknown: "Jumuah Editor cannot tell whether OBS is streaming, so setup was paused to be safe. Press Retry once OBS is reachable.",
  friday_window: "Setup is paused during the Friday broadcast window (11:00 to 16:00, Amsterdam time). Press Retry after 16:00.",
};

export function describeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const text = raw.trim() || "Unknown error";
  return `Setup could not finish. ${text}`;
}


export class SetupController {
  private state: SetupState;
  private running: Promise<SetupState> | null = null;

  constructor(
    private readonly run: RunProvision,
    private readonly emit: (s: SetupState) => void,
    private readonly stepNames: readonly StepName[] = STEPS,
  ) {
    this.state = { phase: "idle", steps: this.fresh() };
  }

  private fresh(): SetupState["steps"] {
    return this.stepNames.map((name) => ({ name, state: "pending" }));
  }

  status(): SetupState {
    return this.state;
  }

  /** Start (or resume) setup. A second call while running returns the same run. */
  start(): Promise<SetupState> {
    if (this.state.phase === "ready") return Promise.resolve(this.state);
    this.running ??= this.execute().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Same as start; separate name so the UI intent is explicit. Does nothing once ready. */
  retry(): Promise<SetupState> {
    if (this.state.phase === "ready") return Promise.resolve(this.state);
    return this.start();
  }

  private set(next: SetupState): void {
    this.state = next;
    this.emit(next);
  }

  private async execute(): Promise<SetupState> {
    this.set({ phase: "running", steps: this.fresh() });
    let active: StepName | null = null;
    const onProgress = (p: Progress): void => {
      active = p.step;
      const at = this.state.steps.findIndex((s) => s.name === p.step);
      this.set({
        phase: "running",
        steps: this.state.steps.map((s, i) => ({
          name: s.name,
          state: i < at ? "done" : i === at ? "active" : "pending",
        })),
      });
    };
    try {
      const r = await this.run(onProgress);
      if (r.state === "ready") {
        this.set({ phase: "ready", steps: this.state.steps.map((s) => ({ name: s.name, state: "done" })) });
      } else if (r.state === "deferred") {
        this.set({ phase: "deferred", steps: this.relabel(active, "pending"), reason: r.reason, message: DEFERRED_TEXT[r.reason] });
      } else {
        this.set({
          phase: "needs_it",
          steps: this.relabel(active, "failed"),
          paths: r.paths,
          detail: r.detail,
          message: `Your computer's security policy blocked setup. Ask your IT administrator to allow Jumuah Editor to run files in: ${r.paths.join(", ")}`,
        });
      }
    } catch (e) {
      this.set({ phase: "error", steps: this.relabel(active, "failed"), message: describeError(e) });
    }
    return this.state;
  }

  /** Keep finished steps; mark the step that was active with `as`. */
  private relabel(active: StepName | null, as: StepState): SetupState["steps"] {
    return this.state.steps.map((s) => (s.name === active && s.state === "active" ? { name: s.name, state: as } : s));
  }
}
