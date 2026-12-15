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

/** Bambu Lab's model codes and the printer each one is (Orca's machine `model_id`). */
const BAMBU_CODES: Record<string, string> = {
  N2S: "Bambu Lab A1",
  N1: "Bambu Lab A1 mini",
  N9: "Bambu Lab A2L",
  C11: "Bambu Lab P1P",
  C12: "Bambu Lab P1S",
  N7: "Bambu Lab P2S",
  "BL-P001": "Bambu Lab X1 Carbon",
  "BL-P002": "Bambu Lab X1",
  C13: "Bambu Lab X1E",
  N6: "Bambu Lab X2D",
  O1D: "Bambu Lab H2D",
  O1E: "Bambu Lab H2D Pro",
  O1S: "Bambu Lab H2S",
  O1C2: "Bambu Lab H2C",
};

/** The printer a file names, with a maker's model code made readable ("N2S" → "Bambu Lab A1"). */
export function printerName(p: string): string {
  return BAMBU_CODES[p.trim().toUpperCase()] ?? p;
}

/** "Bambu Lab" + "Bambu Lab A1" → "Bambu Lab A1", not the brand twice. */
export function printerKind(brand: string, model: string): string {
  const b = brand.trim();
  const m = b && model.toLowerCase().startsWith(b.toLowerCase()) ? model.slice(b.length).trim() : model;
  return `${b} ${m}`.trim();
}

export function fitsPrinter(filePrinter: string, brand: string, model: string): boolean {
  const b = words(brand);
  let m = words(model);
  if (m.length > b.length && b.every((w, i) => m[i] === w)) m = m.slice(b.length);
  if (!m.length) return false;
  const f = words(printerName(filePrinter));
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
  const kind = printerKind(c.brand, c.model);
  if (!p) return { ok: false, kind: "unknown", text: `This file doesn't say which printer it was sliced for. Check it was sliced for ${c.nickname} (${kind}).` };
  if (!fitsPrinter(p, c.brand, c.model)) return { ok: false, kind: "printer", text: `This file was sliced for ${printerName(p)}, and ${c.nickname} is a ${kind}. Slice it for ${c.nickname} first.` };
  const have = installedNozzle(c);
  if (file.nozzle && have && Math.abs(file.nozzle - have) > 0.01) return { ok: false, kind: "nozzle", text: `This file was sliced for a ${file.nozzle} mm nozzle, and ${c.nickname} has a ${have} mm nozzle on.` };
  return { ok: true };
}
