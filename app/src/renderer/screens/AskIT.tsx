import { useState } from "react";
import { itRequestText } from "../itRequestText";

/** Shown when Windows security policy blocked setup. All values render as text, never HTML. */
export function AskIT({ paths, onRetry, retryDisabled = false }: { paths: string[]; onRetry: () => void; retryDisabled?: boolean }) {
  const [copied, setCopied] = useState<"idle" | "ok" | "failed">("idle");

  const copy = () => {
    window.jumuah.invoke("clipboard.writeText", itRequestText(paths)).then(
      () => setCopied("ok"),
      () => setCopied("failed"),
    );
  };

  return (
    <section aria-label="Ask IT">
      <h3>Your IT administrator needs to allow Jumuah Editor</h3>
      <p>
        Your computer&apos;s security policy blocked a program that Jumuah Editor needs. Ask IT to allow programs to run
        from these folders, then press Retry.
      </p>
      <ul>
        {paths.map((p) => (
          <li key={p}>
            <code>{p}</code>
          </li>
        ))}
      </ul>
      <button type="button" onClick={copy}>
        Copy for IT
      </button>{" "}
      <button type="button" disabled={retryDisabled} onClick={onRetry}>
        Retry
      </button>
      {copied === "ok" && <p role="status">Copied. Paste it into a message to your IT administrator.</p>}
      {copied === "failed" && <p role="alert">Could not copy. Select the folders above and copy them by hand.</p>}
    </section>
  );
}
