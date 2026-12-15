/**
 * Does a sliced file fit this printer? The same rules as the computer's own
 * check before any print starts (spoolbook-slicers `fits_printer`): the
 * printer model's words must appear in the file's printer name, not followed
 * by a size word that makes it another printer ("A1" vs "A1 mini").
 */
import type { Companion, SlicedFile } from "./types";

const SIZE_WORDS = ["mini", "max", "plus", "pro", "ultra", "lite", "se", "neo"];
const BRANDISH = ["lab", "bbl", "ac", "anycubic", "bambu"];

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9.]+/)
    .map((w) => w.replace(/^\.+|\.+$/g, ""))
    .filter(Boolean);

export function fitsPrinter(filePrinter: string, brand: string, model: string): boolean {
  const b = words(brand);
  let m = words(model);
  if (m.length > b.length && b.every((w, i) => m[i] === w)) m = m.slice(b.length);
  if (!m.length) return false;
  const f = words(filePrinter);
  for (let i = 0; i + m.length <= f.length; i++) {
    if (!m.every((w, k) => f[i + k] === w)) continue;
    const next = f[i + m.length];
    if (next && SIZE_WORDS.includes(next)) continue;
    const prev = f[i - 1];
    if (i > 0 && /^[a-z]+$/.test(prev) && !b.includes(prev) && !BRANDISH.includes(prev)) continue;
    return true;
  }
  return false;
}

/** The nozzle a printer has on now, from its installed gear. */
export function installedNozzle(c: Companion): number | undefined {
  const id = c.installed?.nozzles?.[0];
  return c.gear?.find((g) => g.id === id)?.size;
}

export type Fit = { ok: true } | { ok: false; kind: "printer" | "nozzle" | "unknown"; text: string };

/** Whether a sliced file can go to this printer, and why not. */
export function fitOf(file: Pick<SlicedFile, "printer" | "nozzle">, c: Companion): Fit {
  const p = file.printer?.trim();
  if (!p) return { ok: false, kind: "unknown", text: `This file doesn't say which printer it was sliced for. Check it was sliced for ${c.nickname} (${c.brand} ${c.model}).` };
  if (!fitsPrinter(p, c.brand, c.model)) return { ok: false, kind: "printer", text: `This file was sliced for ${p}, and ${c.nickname} is a ${c.brand} ${c.model}. Slice it for ${c.nickname} first.` };
  const have = installedNozzle(c);
  if (file.nozzle && have && Math.abs(file.nozzle - have) > 0.01) return { ok: false, kind: "nozzle", text: `This file was sliced for a ${file.nozzle} mm nozzle, and ${c.nickname} has a ${have} mm nozzle on.` };
  return { ok: true };
}
