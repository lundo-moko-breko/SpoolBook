// Print log (spec §6f): one record per print attempt, `prints/<yyyy>/<id>.json`,
// filled from each printer's own history and then kept, so it outlives the
// printer's short memory and can carry your verdict.
import { api } from "./api";
import { placeParents } from "./spools";
import type { Companion, Place, PrinterJob, StoredRecord } from "./types";
import { slugify } from "./util";

export type PrintStatus = "completed" | "cancelled" | "error" | "printing" | "unknown";
export type Verdict = "good" | "usable" | "failed";

export interface PrintRecord {
  id: string;
  /** The printer (companion id). */
  companion: string;
  status: PrintStatus;
  /** UTC. */
  start: string;
  end?: string;
  file: string;
  /** Printing time, seconds (without heating and pauses where the printer says so). */
  print_s?: number;
  used_mm?: number;
  used_g?: number;
  /** Your call on how it came out; kept apart from what the printer reported. */
  verdict?: Verdict;
  reasons?: string[];
  note?: string;
  /** Where it came from: the printer's history, or typed in. */
  source?: "printer" | "manual";
  /** The printer's own job id. */
  job?: string;
  [k: string]: unknown;
}

export type PrintRec = StoredRecord<PrintRecord>;

/** A printer's word for how a job ended, in ours. */
export function statusOf(s: string): PrintStatus {
  const t = s.toLowerCase();
  if (/^(completed?|finish(ed)?|success)/.test(t)) return "completed";
  if (/cancel/.test(t)) return "cancelled";
  if (/error|fail|klippy|interrupt|shutdown/.test(t)) return "error";
  if (/progress|printing|running|paused/.test(t)) return "printing";
  return "unknown";
}

export const STATUS_LABEL: Record<PrintStatus, string> = {
  completed: "Finished",
  cancelled: "Cancelled",
  error: "Failed",
  printing: "Printing",
  unknown: "Unknown",
};

const iso = (s?: number) => (s ? new Date(s * 1000).toISOString().replace(/\.\d{3}Z$/, "Z") : undefined);

export async function loadPrints(): Promise<PrintRec[]> {
  const { records } = await api.listRecords<PrintRecord>("print").catch(() => ({ records: [] as PrintRec[] }));
  return records.sort((a, b) => b.record.start.localeCompare(a.record.start));
}

/**
 * Brings in each monitored printer's recent jobs. New ones become print
 * records; ones still printing last time are brought up to date. Your
 * verdicts and notes are never touched.
 */
export async function importHistory(companions: StoredRecord<Companion>[], have: PrintRec[], limit = 50): Promise<{ added: number; updated: number; failed: string[] }> {
  const byId = new Map(have.map((p) => [p.record.id, p]));
  let added = 0;
  let updated = 0;
  const failed: string[] = [];
  for (const { record: c } of companions.filter((x) => x.record.scrying)) {
    let jobs: PrinterJob[];
    try {
      jobs = await api.printerHistory(c.id, limit);
    } catch {
      failed.push(c.nickname);
      continue;
    }
    for (const j of jobs) {
      const start = iso(j.start);
      if (!start) continue;
      const id = slugify(`${c.id}-${j.id}`);
      const fresh: PrintRecord = {
        id,
        companion: c.id,
        job: j.id,
        status: statusOf(j.status),
        start,
        ...(iso(j.end) ? { end: iso(j.end) } : {}),
        file: j.file.split("/").pop() || j.file,
        ...(j.print_s ? { print_s: Math.round(j.print_s) } : {}),
        ...(j.used_mm ? { used_mm: Math.round(j.used_mm) } : {}),
        ...(j.used_g ? { used_g: Math.round(j.used_g * 10) / 10 } : {}),
        source: "printer",
      };
      const old = byId.get(id);
      if (!old) {
        await api.saveRecord("print", fresh);
        added++;
        continue;
      }
      const o = old.record;
      if (o.status === fresh.status && o.end === fresh.end && o.used_g === fresh.used_g && o.print_s === fresh.print_s) continue;
      const merged: PrintRecord = { ...o, ...fresh, verdict: o.verdict, reasons: o.reasons, note: o.note };
      await api.saveRecord("print", merged, old.path, old.version);
      updated++;
    }
  }
  return { added, updated, failed };
}

export async function setVerdict(p: PrintRec, verdict: Verdict | undefined): Promise<void> {
  const { verdict: _old, ...rest } = p.record;
  await api.saveRecord("print", verdict ? { ...rest, verdict } : rest, p.path, p.version);
}

/** The room a printer is in (or whatever place it sits in when no room is above it). */
export function roomOf(places: StoredRecord<Place>[], c?: Companion): Place | undefined {
  if (!c?.in) return undefined;
  const here = places.find((p) => p.record.id === c.in)?.record;
  if (!here) return undefined;
  return [here, ...placeParents(places, here.id).reverse()].find((p) => p.kind === "room") ?? here;
}

export function hours(s: number): string {
  if (s < 3600) return `${Math.round(s / 60)} min`;
  const h = s / 3600;
  return `${h < 10 ? h.toFixed(1) : Math.round(h)} h`;
}
