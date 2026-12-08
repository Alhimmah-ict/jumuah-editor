import { useState } from "react";
import { ObsSettings } from "./ObsSettings";

export function Library() {
  const [showObs, setShowObs] = useState(false);
  return (
    <main>
      <h1>Jumuah Editor</h1>
      <p>No Fridays yet</p>
      <button type="button" onClick={() => setShowObs((v) => !v)}>
        {showObs ? "Hide OBS settings" : "OBS settings"}
      </button>
      {showObs && <ObsSettings />}
    </main>
  );
}
