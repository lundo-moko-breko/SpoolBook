import type { Companion } from "./types";

/**
 * The slicer's printer preset for one of your printers: the one naming its
 * model ("Anycubic Kobra S1 Max 0.4 nozzle" for a Kobra S1 Max Combo), for
 * its nozzle, else 0.4. Words like "Combo" that slicers leave out are ignored.
 */
export function guessPrinter(names: string[], c: Pick<Companion, "brand" | "model">, nozzle = 0.4): string {
  const words = (s: string) => s.toLowerCase().replace(/\b(combo|kit|bundle|edition)\b/g, " ").split(/[^a-z0-9.+]+/).filter(Boolean);
  const model = words(c.model).filter((w) => !words(c.brand ?? "").includes(w));
  if (!model.length) return "";
  const head = (n: string) => words(n.replace(/\s+[\d.]+\s*nozzle.*$/i, ""));
  // Every model word in the name, and no extra model words ("S1" must not match "S1 Max").
  const scored = names
    .map((n) => { const h = head(n).filter((w) => !words(c.brand ?? "").includes(w)); return { n, ok: model.every((w) => h.includes(w)), extra: h.filter((w) => !model.includes(w)).length }; })
    .filter((x) => x.ok)
    .sort((a, b) => a.extra - b.extra);
  const best = scored.filter((x) => x.extra === scored[0]?.extra).map((x) => x.n);
  return best.find((n) => n.includes(`${nozzle} nozzle`)) ?? best.find((n) => n.includes("0.4")) ?? best[0] ?? "";
}
