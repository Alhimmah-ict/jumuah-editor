import { useCallback, useEffect, useState } from "react";
import { AskIT } from "./AskIT";
import type { SetupState, StepState } from "../../main/setup/controller";

const LABELS: Record<string, string> = {
  preflight: "Checking your computer",
  python: "Installing Python",
  hwprobe: "Detecting your hardware",
  deps: "Installing components",
  ffmpeg: "Downloading video tools",
  resign: "Securing downloaded tools (Mac)",
  selftest: "Testing the engine",
  flip: "Finishing up",
};
const MARK: Record<StepState, string> = { pending: "[ ]", active: "[...]", done: "[done]", failed: "[failed]" };

const IDLE: SetupState = { phase: "idle", steps: [] };

export function Setup() {
  const [state, setState] = useState<SetupState>(IDLE);

  useEffect(() => {
    const off = window.jumuah.on("setup.progress", (p) => setState(p as SetupState));
    void window.jumuah.invoke("setup.status", undefined).then((s) => setState(s as SetupState));
    return off;
  }, []);

  const act = useCallback((channel: "setup.start" | "setup.retry") => {
    void window.jumuah.invoke(channel, undefined).then((s) => setState(s as SetupState));
  }, []);

  const running = state.phase === "running";
  const problem = state.phase === "error" || state.phase === "needs_it";

  return (
    <section aria-label="Setup">
      <h2>Setup</h2>
      {state.phase === "ready" && <p>Setup is complete.</p>}
      {state.phase === "idle" && <p>Jumuah Editor needs to download its tools before first use.</p>}
      {state.steps.length > 0 && (
        <ol>
          {state.steps.map((s) => (
            <li key={s.name} data-state={s.state}>
              {MARK[s.state]} {LABELS[s.name] ?? s.name}
            </li>
          ))}
        </ol>
      )}
      {state.message && <p role={problem ? "alert" : "status"}>{state.message}</p>}
      {state.phase === "needs_it" && state.paths && (
        <AskIT paths={state.paths} detail={state.detail} retryDisabled={running} onRetry={() => act("setup.retry")} />
      )}
      {(state.phase === "idle" || state.phase === "deferred" || state.phase === "error") && (
        <button type="button" disabled={running} onClick={() => act(state.phase === "idle" ? "setup.start" : "setup.retry")}>
          {state.phase === "idle" ? "Start setup" : "Retry"}
        </button>
      )}
      <p>Deferred: OBS is live / Friday window. Setup and updates wait while OBS is streaming or recording, and on Fridays from 11:00 to 16:00 (Amsterdam time).</p>
    </section>
  );
}
