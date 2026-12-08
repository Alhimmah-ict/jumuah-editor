export type ObsStatus = {
  configured: boolean;
  connected: boolean;
  streaming: boolean;
  recording: boolean;
};

export type BlockReason = null | "obs_active" | "obs_unknown" | "friday_window";

const FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Amsterdam",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Friday 11:00 (inclusive) to 16:00 (exclusive), Europe/Amsterdam. */
function inFridayWindow(now: Date): boolean {
  const parts = FMT.formatToParts(now);
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "";
  if (get("weekday") !== "Fri") return false;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  return minutes >= 11 * 60 && minutes < 16 * 60;
}

export function blockReason(now: Date, obs: ObsStatus): BlockReason {
  if (obs.connected && (obs.streaming || obs.recording)) return "obs_active";
  if (obs.configured && !obs.connected) return "obs_unknown";
  if (inFridayWindow(now)) return "friday_window";
  return null;
}
