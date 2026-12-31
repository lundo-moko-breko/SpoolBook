import type { Reagent } from "./types";

/** One filament and color to try, however many spools of it there are. */
export interface SpoolColorChoice {
  key: string;
  label: string;
  hex: string;
  family: string;
}

/** Brand, material and name, each only once: "Anycubic PLA Basic", "Polymaker PLA Silk". */
export function filamentLabel(r: Pick<Reagent, "brand" | "name" | "family"> | undefined, fallback: string): string {
  if (!r) return fallback;
  const words = (s: string) => s.toLowerCase().split(/[^a-z0-9+]+/).filter(Boolean);
  let name = r.name.trim();
  if (r.brand && name.toLowerCase().startsWith(`${r.brand.toLowerCase()} `)) name = name.slice(r.brand.length).trim();
  if (r.family && !words(name).includes(r.family.toLowerCase())) name = `${r.family} ${name}`;
  return [r.brand, name].filter(Boolean).join(" ").trim() || fallback;
}

/** The colors your spools have, each filament and color once, in order of name. */
export function spoolColorChoices(
  spools: { reagent_id: string; color?: string; hex: string; extraColors: number }[],
  reagents: ReadonlyMap<string, Pick<Reagent, "brand" | "name" | "family">>,
): SpoolColorChoice[] {
  const out = new Map<string, SpoolColorChoice>();
  for (const s of spools) {
    const r = reagents.get(s.reagent_id);
    // A spool without a color name goes by the color itself.
    let label = `${filamentLabel(r, s.reagent_id)}, ${s.color?.trim() || s.hex}`;
    if (s.extraColors > 0) label += ` (+${s.extraColors} more ${s.extraColors === 1 ? "color" : "colors"})`;
    const key = label.toLowerCase();
    if (!out.has(key)) out.set(key, { key, label, hex: s.hex, family: (r?.family ?? "").toUpperCase() });
  }
  return [...out.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** The same choices, with a material's own first. */
export function sameMaterialFirst(choices: readonly SpoolColorChoice[], kind: string | null): SpoolColorChoice[] {
  const k = (kind ?? "").toUpperCase();
  return [...choices.filter((c) => c.family === k), ...choices.filter((c) => c.family !== k)];
}
