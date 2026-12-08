/** Darwin kernel "23.1.0" -> macOS "14.0" (macOS major = darwin major - 9). */
export function darwinToMacOS(darwinRelease: string): string {
  const major = parseInt(darwinRelease.split(".")[0] ?? "", 10);
  if (!Number.isFinite(major)) return "0.0";
  return `${major - 9}.0`;
}

/** os.release() "10.0.19045" -> 19045. */
export function windowsBuild(release: string): number {
  const n = parseInt(release.split(".")[2] ?? "", 10);
  return Number.isFinite(n) ? n : 0;
}

/** Numeric compare of dotted versions: returns <0, 0, >0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((x) => parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
