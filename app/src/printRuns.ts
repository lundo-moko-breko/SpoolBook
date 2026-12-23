// Prints started from SpoolBook, and taking their filament off the spools.
//
// Starting a print saves a print record with the plan: which slot (and so which
// spool) feeds each of the file's filaments, and the grams the slicer worked
// out for each. When the printer reports the print over, the computer that
// keeps the library takes the grams off those spools: all of them for a
// finished print, the share it got through for a stopped or failed one, and
// nothing when it stopped before any filament came out. Each spool keeps a
// note of what each print took, so a correction later moves the right grams.

import { api } from "./api";
import type { LiveEntry, SpoolRecord, StoredRecord } from "./types";
import { loadPrints, type PrintRec, type PrintRecord, type PrintStatus } from "./prints";
import { resolveEndTime, type ResolvedEndTime } from "./printRuns.pure";
import { slugify } from "./util";

export { resolveEndTime, type ResolvedEndTime } from "./printRuns.pure";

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

/** Saves the record of a print just started. */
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
  await api.saveRecord("print", rec);
  return id;
}

/** How a print ended, read from what the printer says now. Undefined: not over yet. */
export function endOf(r: PrintRecord & RunFields, e: LiveEntry, now = Date.now()): { status: PrintStatus; share: number } | undefined {
  const l = e.live;
  if (!l.online) return undefined;
  const progress = Math.max(r.progress ?? 0, l.progress ?? 0);
  const plannedM = r.plan.reduce((s, p) => s + (p.planned_m ?? 0), 0);
  const byLength = (mm?: number) => (mm && plannedM ? Math.min(1, mm / 1000 / plannedM) : undefined);
  if (l.state === "printing" || l.state === "paused") return undefined;
  // Until this print has been seen running, an ended state belongs to the job before it
  // (Bambu printers keep showing FINISH or FAILED until the next print begins).
  const ended = l.state === "complete" || l.state === "cancelled" || l.state === "error";
  if (ended && !r.seen_printing) return now - Date.parse(r.start) > 30 * 60_000 ? { status: "error", share: 0 } : undefined;
  if (l.state === "complete") return { status: "completed", share: 1 };
  if (l.state === "cancelled" || l.state === "error") {
    return { status: l.state === "error" ? "error" : "cancelled", share: byLength(l.used_mm) ?? progress };
  }
  // Idle: over if it was seen printing (the printer may already have cleared the job).
  if (r.seen_printing) {
    const last = l.last_job;
    if (last?.status === "completed") return { status: "completed", share: 1 };
    if (last && last.status) return { status: last.status === "cancelled" ? "cancelled" : "error", share: byLength(last.used_mm) ?? progress };
    return progress >= 0.99 ? { status: "completed", share: 1 } : { status: "cancelled", share: progress };
  }
  // Never started: after half an hour of idle, it stopped before printing.
  if (now - Date.parse(r.start) > 30 * 60_000) return { status: "error", share: 0 };
  return undefined;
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

/** Settles one print: status, grams per slot, and the spools. */
export async function settle(
  p: PrintRec,
  end: { status: PrintStatus; share: number },
  spools: StoredRecord<SpoolRecord>[],
  timing?: ResolvedEndTime,
): Promise<void> {
  const r = p.record as PrintRecord & RunFields;
  const share = Math.max(0, Math.min(1, end.share));
  const plan = r.plan.map((s) => ({ ...s, used_g: s.planned_g !== undefined ? round1(s.planned_g * share) : undefined }));
  // The print record first: if that fails (someone else settled it), the spools stay as they are.
  const total = plan.reduce((t, s) => t + (s.used_g ?? 0), 0);
  const next: PrintRecord & RunFields = {
    ...r,
    status: end.status,
    end: timing?.end ?? new Date().toISOString(),
    ...(timing?.end_estimated ? { end_estimated: true } : {}),
    plan,
    settled: true,
    progress: share,
    used_g: round1(total),
  };
  await api.saveRecord("print", next, p.path, p.version);
  for (const s of plan) {
    if (!s.spool || !s.used_g) continue;
    const sp = spools.find((x) => x.record.id === s.spool);
    if (sp) await takeFrom(sp, r.id, s.used_g).catch(() => {});
  }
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

/**
 * Looks at the open prints started from SpoolBook and settles the ones that are
 * over. Runs on the computer that keeps the library (not on phones). Answers
 * whether anything changed.
 */
export async function watchRuns(spools: StoredRecord<SpoolRecord>[]): Promise<boolean> {
  const open = (await loadPrints()).filter((p) => isRun(p.record) && !(p.record as RunFields).settled);
  if (!open.length) return false;
  const [live, watch] = await Promise.all([
    api.printersLive(),
    api.watchStatus().catch(() => null),
  ]);
  let changed = false;
  const nowMs = Date.now();
  for (const p of open) {
    const r = p.record as PrintRecord & RunFields;
    const e = live.find((x) => x.id === r.companion);
    if (!e) continue;
    const end = endOf(r, e, nowMs);
    if (end) {
      const ws = watch?.printers.find((x) => x.id === r.companion)?.state;
      const timing = resolveEndTime(r, e, ws, nowMs);
      await settle(p, end, spools, timing).catch(() => {});
      changed = true;
      continue;
    }
    const l = e.live;
    const printing = l.state === "printing" || l.state === "paused";
    const progress = l.progress ?? 0;
    const lastSeenMs = r.last_seen_printing ? Date.parse(r.last_seen_printing) : NaN;
    const seenStale = !Number.isFinite(lastSeenMs) || nowMs - lastSeenMs >= 60_000;
    if (printing && (!r.seen_printing || progress - (r.progress ?? 0) >= 0.05 || seenStale)) {
      await api
        .saveRecord(
          "print",
          {
            ...r,
            seen_printing: true,
            progress: Math.max(progress, r.progress ?? 0),
            last_seen_printing: new Date(nowMs).toISOString(),
          } as PrintRecord,
          p.path,
          p.version,
        )
        .catch(() => {});
    }
  }
  return changed;
}
