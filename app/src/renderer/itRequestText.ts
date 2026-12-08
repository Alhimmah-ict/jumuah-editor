/** Plain-text request the user can paste to IT. One folder per line. */
export function itRequestText(paths: string[]): string {
  return [
    "Hello IT,",
    "",
    "Jumuah Editor is blocked by our security policy (for example Microsoft Defender attack surface reduction).",
    "Please allow programs to run from these folders:",
    "",
    ...paths,
    "",
    "Thank you.",
  ].join("\n");
}
