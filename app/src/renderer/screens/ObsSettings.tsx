import { useEffect, useState } from "react";
import type { ObsStatus } from "../../main/guard/schedule";
import type { ConnectResult } from "../../main/obs/watch";

function statusText(s: ObsStatus | null): string {
  if (!s || !s.configured) return "OBS is not set up yet.";
  if (!s.connected) return "OBS is set up but cannot be reached right now.";
  if (s.streaming) return "Connected. OBS is streaming.";
  if (s.recording) return "Connected. OBS is recording.";
  return "Connected. OBS is idle.";
}

export function ObsSettings() {
  const [host, setHost] = useState("localhost");
  const [port, setPort] = useState("4455");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<ObsStatus | null>(null);
  const [result, setResult] = useState<ConnectResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const off = window.jumuah.on("obs.status", (p) => setStatus(p as ObsStatus));
    void window.jumuah.invoke("obs.status", undefined).then((s) => setStatus(s as ObsStatus));
    return off;
  }, []);

  const test = async () => {
    setBusy(true);
    setProblem(null);
    setResult(null);
    try {
      const r = (await window.jumuah.invoke("obs.connect", { host: host.trim(), port: Number(port), password })) as ConnectResult;
      setResult(r);
      setStatus(r.status);
      setPassword("");
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const auto = result?.check?.auto_record_when_streaming;
  return (
    <section aria-label="OBS settings">
      <h2>OBS settings</h2>
      <p>{statusText(status)}</p>
      <label>
        Host <input value={host} onChange={(e) => setHost(e.target.value)} />
      </label>{" "}
      <label>
        Port <input value={port} inputMode="numeric" onChange={(e) => setPort(e.target.value)} />
      </label>{" "}
      <label>
        Password <input type="password" value={password} autoComplete="off" onChange={(e) => setPassword(e.target.value)} />
      </label>{" "}
      <button type="button" disabled={busy || password.length === 0} onClick={() => void test()}>
        Test connection
      </button>
      {problem && <p role="alert">{problem}</p>}
      {result?.error && <p role="alert">Could not connect to OBS: {result.error}</p>}
      {result && !result.error && auto === false && (
        <p role="alert">
          Warning: OBS is not set to record automatically when streaming starts. Turn on &quot;Automatically record when streaming&quot; in OBS under Settings, Advanced, Recording.
        </p>
      )}
      {result && !result.error && auto === null && (
        <p role="alert">
          Warning: Jumuah Editor could not tell whether OBS records automatically when streaming. Please check this in OBS under Settings, Advanced, Recording.
        </p>
      )}
      {result && !result.error && auto === true && <p>OBS records automatically when streaming.</p>}
    </section>
  );
}
