import { useEffect, useRef, useState } from "react";

export const EVENT_KEYS = ["open_first_word", "seated", "stand_start", "dua_last_word"] as const;
export type EventKey = (typeof EVENT_KEYS)[number];
export type LabelEvents = Record<EventKey, number | null>;

const EVENT_NAMES: Record<EventKey, string> = {
  open_first_word: "First word of opening",
  seated: "Imam seated",
  stand_start: "Starts standing",
  dua_last_word: "Last word of du'a",
};

const VARIANTS = [
  ["standard", "Standard"],
  ["guest_single_language", "Guest, single language"],
  ["dutch_first", "Dutch first"],
  ["no_jalsa", "No jalsa"],
  ["late_start", "Late start"],
] as const;

const NUDGES = [-1, -0.5, -0.1, 0.1, 0.5, 1] as const;
const EMPTY: LabelEvents = { open_first_word: null, seated: null, stand_start: null, dua_last_word: null };

interface ProjectLite {
  project_id: string;
  friday_date: string;
  artifacts: { artifact_id: string; kind: string }[];
}
interface LabelGet {
  friday: string;
  split: "heldout" | "dev";
  label: { variant: string; mode: string; labeller: string; events: LabelEvents } | null;
  proposal: unknown;
}

const fmt = (v: number | null) => (v === null ? "not set" : `${v.toFixed(2)} s`);
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sign = (n: number) => (n > 0 ? `+${n}` : `${n}`);

export function Label({ projectId, onBack }: { projectId: string; onBack?: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [friday, setFriday] = useState("");
  const [split, setSplit] = useState<"heldout" | "dev" | null>(null);
  const [proposal, setProposal] = useState<unknown>(null);
  const [events, setEvents] = useState<LabelEvents>(EMPTY);
  const [variant, setVariant] = useState("standard");
  const [labeller, setLabeller] = useState("owner");
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const projects = (await window.jumuah.invoke("projects.list", undefined)) as ProjectLite[];
        const proj = projects.find((p) => p.project_id === projectId);
        const source = proj?.artifacts.find((a) => a.kind === "source");
        if (!proj || !source) throw new Error("This Friday has no source recording.");
        const [url, got] = await Promise.all([
          window.jumuah.invoke("media.url", { projectId, artifactId: source.artifact_id }) as Promise<string>,
          window.jumuah.invoke("labels.get", { projectId }) as Promise<LabelGet>,
        ]);
        if (!alive) return;
        setSrc(url);
        setFriday(got.friday);
        setSplit(got.split);
        // Heldout is blind: whatever the engine sent, a proposal is never kept or shown.
        setProposal(got.split === "heldout" ? null : got.proposal);
        if (got.label) {
          setEvents({ ...EMPTY, ...got.label.events });
          setVariant(got.label.variant);
          setLabeller(got.label.labeller);
        }
      } catch (e) {
        if (alive) setProblem(errText(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [projectId]);

  const setEvent = (k: EventKey, v: number) => {
    setEvents((cur) => ({ ...cur, [k]: v }));
    setSaved(false);
  };
  const mark = (k: EventKey) => setEvent(k, Math.round((video.current?.currentTime ?? 0) * 1000) / 1000);
  const nudge = (k: EventKey, by: number) => {
    const next = Math.max(0, Math.round(((events[k] ?? video.current?.currentTime ?? 0) + by) * 1000) / 1000);
    setEvent(k, next);
    if (video.current) video.current.currentTime = next;
  };

  const save = async () => {
    setProblem(null);
    setSaved(false);
    try {
      await window.jumuah.invoke("labels.save", {
        projectId,
        variant,
        mode: split === "heldout" ? "blind" : proposal ? "prefilled" : "blind",
        labeller,
        events,
      });
      setSaved(true);
    } catch (e) {
      setProblem(errText(e));
    }
  };

  return (
    <main className="label-view">
      {onBack && (
        <button type="button" onClick={onBack}>
          Back to Library
        </button>
      )}
      <h1>Label Friday {friday}</h1>
      {split === "heldout" && <p>This Friday is held out for testing. It is labelled blind: no proposal is shown.</p>}
      {split === "dev" && proposal !== null && proposal !== undefined && (
        <section aria-label="Proposal">
          <h2>Proposal</h2>
          <pre>{JSON.stringify(proposal)}</pre>
        </section>
      )}
      {src && <video ref={video} className="label-video" src={src} controls preload="metadata" aria-label="Source recording" />}
      <ul className="label-events">
        {EVENT_KEYS.map((k) => (
          <li key={k}>
            <button type="button" onClick={() => mark(k)}>
              {EVENT_NAMES[k]}
            </button>{" "}
            <span aria-label={`${EVENT_NAMES[k]} time`}>{fmt(events[k])}</span>{" "}
            {NUDGES.map((n) => (
              <button key={n} type="button" aria-label={`${EVENT_NAMES[k]} ${sign(n)} s`} onClick={() => nudge(k, n)}>
                {sign(n)}
              </button>
            ))}
          </li>
        ))}
      </ul>
      <label>
        Variant{" "}
        <select value={variant} onChange={(e) => setVariant(e.target.value)}>
          {VARIANTS.map(([v, name]) => (
            <option key={v} value={v}>
              {name}
            </option>
          ))}
        </select>
      </label>{" "}
      <label>
        Labeller <input value={labeller} onChange={(e) => setLabeller(e.target.value)} />
      </label>{" "}
      <button type="button" onClick={() => void save()}>
        Save
      </button>
      {saved && <p role="status">Saved.</p>}
      {problem && <p role="alert">{problem}</p>}
    </main>
  );
}
