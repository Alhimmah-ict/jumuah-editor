import { useEffect, useState } from "react";
import { Label } from "./Label";
import { ObsSettings } from "./ObsSettings";

interface ProjectRow {
  project_id: string;
  friday_date: string;
}

export function Library() {
  const [showObs, setShowObs] = useState(false);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [labelling, setLabelling] = useState<string | null>(null);

  useEffect(() => {
    // The engine may not be running yet (first run); an empty list is the right fallback.
    void (window.jumuah.invoke("projects.list", undefined) as Promise<ProjectRow[]>)
      .then((p) => setProjects(Array.isArray(p) ? p : []))
      .catch(() => setProjects([]));
  }, []);

  if (labelling) return <Label projectId={labelling} onBack={() => setLabelling(null)} />;

  return (
    <main>
      <h1>Jumuah Editor</h1>
      {projects.length === 0 ? (
        <p>No Fridays yet</p>
      ) : (
        <ul className="library-list">
          {[...projects]
            .sort((a, b) => b.friday_date.localeCompare(a.friday_date))
            .map((p) => (
              <li key={p.project_id}>
                {p.friday_date}{" "}
                <button type="button" onClick={() => setLabelling(p.project_id)}>
                  Label {p.friday_date}
                </button>
              </li>
            ))}
        </ul>
      )}
      <button type="button" onClick={() => setShowObs((v) => !v)}>
        {showObs ? "Hide OBS settings" : "OBS settings"}
      </button>
      {showObs && <ObsSettings />}
    </main>
  );
}
