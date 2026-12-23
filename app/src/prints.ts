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
  /** Grams you say it used (0 = none), which wins over what the printer reported. */
  used_g_you?: number;
  /** Your call on how it came out; kept apart from what the printer reported. */
  verdict?: Verdict;
  /** Quick reasons, as "<cause>:<words>", e.g. "model:Wrong orientation". */
  reasons?: string[];
  note?: string;
  /** A reason that needs fixing in the model or slicer settings before printing it again. */
  fix_needed?: boolean;
  /** When you marked that fixed, UTC. */
  fixed?: string;
  /** Where it came from: the printer's history, typed in, or started from SpoolBook. */
  source?: "printer" | "manual" | "spoolbook";
  /** The printer's own job id. */
  job?: string;
  /** Non-fatal start warning (e.g. confirmation timeout after sending print command). */
  start_warning?: string;
  /** Reason a requested SpoolBook timelapse was skipped (e.g. camera watching off). */
  timelapse_skipped?: string;
  /** True when the end time was estimated after closing a print late (app was off). */
  end_estimated?: boolean;
  /** Last UTC timestamp when this print was observed printing. */
  last_seen_printing?: string;
  [k: string]: unknown;
}

export type PrintRec = StoredRecord<PrintRecord>;

/** Grams a print used: yours if you set it, else the printer's. */
export const gramsOf = (r: PrintRecord) => r.used_g_you ?? r.used_g ?? 0;

/** A job that stopped before any filament came out. */
export const failedBeforePrinting = (r: PrintRecord) =>
  r.used_g_you === 0 || ((r.status === "error" || r.status === "cancelled") && !r.used_g && !r.used_mm && r.used_g_you === undefined);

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
  await updatePrint(p, { verdict });
}

/** Changes a print record; an undefined value removes that field. */
export async function updatePrint(p: PrintRec, patch: Partial<PrintRecord>): Promise<void> {
  const next: PrintRecord = { ...p.record, ...patch };
  for (const k of Object.keys(patch)) if (next[k] === undefined || next[k] === "" || (Array.isArray(next[k]) && !(next[k] as unknown[]).length)) delete next[k];
  await api.saveRecord("print", next, p.path, p.version);
}

// ---- quick reasons ----------------------------------------------------------

export interface ReasonGroup {
  id: string;
  label: string;
  /** Reasons here mean the model or its slicer settings need fixing before the next print. */
  fix?: boolean;
  items: string[];
}

/** The starting list (spec §6f); each library can edit it (settings/prints.json "reasons"). */
export const DEFAULT_REASONS: ReasonGroup[] = [
  { id: "printer", label: "Printer", items: ["Adhesion or warping", "Clog or under-extrusion", "Layer shift", "Stringing", "Feeder or ACE trouble", "Stopped (power or network)"] },
  { id: "material", label: "Material", items: ["Wet filament", "Wrong filament or color", "Ran out", "Bad batch"] },
  { id: "slicer", label: "Slicer settings", fix: true, items: ["Supports failed", "Supports hard to remove", "Wrong profile or temperatures", "Surface or seams"] },
  { id: "model", label: "Model and setup", fix: true, items: ["Wrong orientation", "Model errors", "Scale or fit wrong", "Needs redesign"] },
  { id: "process", label: "Me and process", items: ["Wrong file or plate", "Design changed", "Removed too early"] },
];

export interface PrintSettings {
  id: "prints";
  reasons?: ReasonGroup[];
  [k: string]: unknown;
}

export async function loadPrintSettings(): Promise<StoredRecord<PrintSettings> | undefined> {
  const { records } = await api.listRecords<PrintSettings>("setting");
  return records.find((r) => r.record.id === "prints");
}

export const reasonGroups = (s?: StoredRecord<PrintSettings>): ReasonGroup[] => (s?.record.reasons?.length ? s.record.reasons : DEFAULT_REASONS);

export async function saveReasons(groups: ReasonGroup[]): Promise<void> {
  const s = await loadPrintSettings();
  const rec: PrintSettings = { ...(s?.record ?? {}), id: "prints", reasons: groups };
  await api.saveRecord("setting", rec, s?.path, s?.version);
}

export const reasonKey = (group: string, words: string) => `${group}:${words}`;
export const reasonWords = (key: string) => key.slice(key.indexOf(":") + 1);
export const reasonGroup = (key: string) => key.slice(0, key.indexOf(":"));

/** Does this set of reasons need a fix (any reason in a fix group)? */
export const needsFix = (reasons: string[], groups: ReasonGroup[]) => reasons.some((r) => groups.find((g) => g.id === reasonGroup(r))?.fix);

/** Still waiting on a fix. */
export const openFix = (p: PrintRecord) => !!p.fix_needed && !p.fixed;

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
