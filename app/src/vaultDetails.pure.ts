export const GENRE_DEFAULTS = [
  "Sci-fi",
  "Fantasy",
  "Historical",
  "Horror",
  "Modern",
] as const;

export const SCALE_DEFAULTS = [
  "28 mm",
  "32 mm",
  "54 mm",
  "75 mm",
  "1:72",
  "1:48",
  "1:35",
  "1:24",
  "1:12",
] as const;

export const KIND_DEFAULTS = [
  "Display piece",
  "Game piece",
  "Working part",
  "Toy",
  "Kit",
] as const;

/** Sorted, trimmed, deduplicated non-empty values from a list of optional strings. */
export function distinctValues(values: (string | undefined | null)[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of values) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) seen.set(key, trimmed);
  }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
}

/** Vault's existing distinct values first, followed by defaults not already present (case-insensitive). */
export function suggestValues(
  existing: (string | undefined | null)[],
  defaults: readonly string[],
): string[] {
  const fromVault = distinctValues(existing);
  const seen = new Set(fromVault.map((v) => v.toLowerCase()));
  const out = [...fromVault];
  for (const d of defaults) {
    if (!seen.has(d.toLowerCase())) {
      seen.add(d.toLowerCase());
      out.push(d);
    }
  }
  return out;
}
