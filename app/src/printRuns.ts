// Prints started from SpoolBook, and taking their filament off the spools.
//
// Starting a print saves a print record with the plan: which slot (and so which
// spool) feeds each of the file's filaments, and the grams the slicer worked
// out for each. When the printer reports the print over, the computer that
// keeps the library (runs.rs, also without a window) takes the grams off those spools: all of them for a
// finished print, the share it got through for a stopped or failed one, and
// nothing when it stopped before any filament came out. Each spool keeps a
// note of what each print took, so a correction later moves the right grams.

import { api } from "./api";
import type { SpoolRecord, StoredRecord } from "./types";
import { loadPrints, type PrintRec, type PrintRecord } from "./prints";
import { isClosedRun, isUnsureStartError, savePrintStartIdempotent, startPrintButtonState } from "./printRuns.pure";
export { isClosedRun, isUnsureStartError, startPrintButtonState };
import { slugify } from "./util";

/** One of the file's filaments and where it came from. */
export interface RunSlot {
  /** The file's filament, from 0. */
  index: number;
  /** The printer slot that fed it, from 0. */
  slot: number;
  /** The SpoolBook spool in that slot when the print started. */
  spool?: string;
  material?: string;
  color?: string;
  /** What the slicer planned. */
  planned_g?: number;
  planned_m?: number;
  /** What was taken off the spool when the print ended. */
  used_g?: number;
}

/** What a print started from SpoolBook keeps besides the usual print record. */
export interface RunFields {
  source: "spoolbook";
  plan: RunSlot[];
  planned_g?: number;
  /** How far it got, 0 to 1, as last seen. */
  progress?: number;
  /** Seen printing at least once (the printer took the job). */
  seen_printing?: boolean;
  /** The filament has been taken off the spools. */
  settled?: boolean;
  /** Non-fatal start warning (e.g. confirmation timeout after sending print command). */
  start_warning?: string;
}

/** What a spool keeps about each print that took filament from it. */
export interface SpoolUse {
  print: string;
  g: number;
  at: string;
}

export const isRun = (r: PrintRecord): r is PrintRecord & RunFields => r.source === "spoolbook" && Array.isArray((r as { plan?: unknown }).plan);

/** Builds a deterministic Print record id before starting so timelapse requests can link to it. */
export function makePrintId(companion: string, startIso = new Date().toISOString()): string {
  return slugify(`${companion}-${startIso.replace(/[:.]/g, "-")}`);
}

/** Saves the record of a print just started. Re-saving with the same id updates that record instead of adding a second. */
export async function recordStart(
  companion: string,
  file: string,
  plan: RunSlot[],
  planned_g?: number,
  start_warning?: string,
  opts?: { id?: string; start?: string; timelapse_skipped?: string },
): Promise<string> {
  const start = opts?.start ?? new Date().toISOString();
  const id = opts?.id ?? makePrintId(companion, start);
  const rec: PrintRecord & RunFields = {
    id,
    companion,
    status: "printing",
    start,
    file,
    source: "spoolbook",
    plan,
    ...(planned_g ? { planned_g: Math.round(planned_g * 10) / 10 } : {}),
    ...(start_warning ? { start_warning } : {}),
    ...(opts?.timelapse_skipped ? { timelapse_skipped: opts.timelapse_skipped } : {}),
  };
  return savePrintStartIdempotent(
    {
      save: (r, path, version) => api.saveRecord("print", r, path, version),
      list: loadPrints,
    },
    rec,
    start_warning,
  );
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Takes `g` grams off a spool (or puts them back when negative), noting it under the print. */
async function takeFrom(s: StoredRecord<SpoolRecord>, print: string, g: number): Promise<void> {
  const r = s.record;
  const start = r.remaining_g ?? r.weight_g;
  const uses = ((r.used_in as SpoolUse[] | undefined) ?? []).filter((u) => u.print !== print);
  const before = ((r.used_in as SpoolUse[] | undefined) ?? []).find((u) => u.print === print)?.g ?? 0;
  const next: SpoolRecord = { ...r, used_in: [...uses, ...(before + g > 0 ? [{ print, g: round1(before + g), at: new Date().toISOString() }] : [])] };
  if (start !== undefined) next.remaining_g = Math.max(0, round1(start - g));
  if (!r.opened && g > 0) next.opened = new Date().toISOString().slice(0, 10);
  await api.saveRecord("spool", next, s.path, s.version);
}

/**
 * Grams you set on a settled print (Prints › a print): the spools follow, each
 * in proportion to what it gave. 0 puts everything back.
 */
export async function regram(p: PrintRec, grams: number | undefined, spools: StoredRecord<SpoolRecord>[]): Promise<void> {
  const r = p.record;
  if (!isRun(r) || !r.settled) return;
  const was = r.plan.reduce((t, s) => t + (s.used_g ?? 0), 0);
  const target = grams ?? r.plan.reduce((t, s) => t + (s.planned_g ?? 0) * (r.progress ?? 1), 0);
  const plan = r.plan.map((s) => {
    const weight = was > 0 ? (s.used_g ?? 0) / was : (s.planned_g ?? 0) / Math.max(1e-9, r.plan.reduce((t, x) => t + (x.planned_g ?? 0), 0));
    return { ...s, used_g: round1(target * weight) };
  });
  for (let i = 0; i < plan.length; i++) {
    const s = plan[i];
    const diff = round1((s.used_g ?? 0) - (r.plan[i].used_g ?? 0));
    const sp = s.spool ? spools.find((x) => x.record.id === s.spool) : undefined;
    if (sp && diff) await takeFrom(sp, r.id, diff).catch(() => {});
  }
  const fresh = (await loadPrints()).find((x) => x.record.id === r.id) ?? p;
  await api.saveRecord("print", { ...fresh.record, plan } as PrintRecord, fresh.path, fresh.version);
}
