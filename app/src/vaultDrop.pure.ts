import type { VaultInspect } from "./types";

export interface SkippedDrop {
  path: string;
  name: string;
  reason: string;
}

export interface ReadyDrop {
  path: string;
  name: string;
  look: VaultInspect;
  title: string;
}

/** Last path segment for display, handling both `/` and `\`. */
export function basenameOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** Removes blanks and duplicate paths while keeping the first occurrence order. */
export function dedupePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    const p = raw.trim();
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/** Formats a clear summary of files that could not be used. */
export function formatSkippedDrops(skipped: readonly SkippedDrop[]): string {
  if (!skipped.length) return "";
  const heading =
    skipped.length === 1
      ? "1 item couldn't be used:"
      : `${skipped.length} items couldn't be used:`;
  const lines = skipped.map((s) => `${s.name} — ${s.reason}`);
  return `${heading} ${lines.join("; ")}`;
}

/** Button label for adding one or more models in a batch. */
export function batchAddLabel(count: number): string {
  return count === 1 ? "Add to the Vault" : `Add ${count} models to the Vault`;
}
