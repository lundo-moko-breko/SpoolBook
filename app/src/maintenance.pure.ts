// Pure maintenance reminder calculations (no DOM/Vite imports so `node --test` can run directly).
import type { Companion, JournalEntry, Maintenance, MaintenanceEvery, Notice, StoredRecord } from "./types.ts";
import type { PrintRecord } from "./prints.ts";

export type DueStatus = "ok" | "soon" | "due" | "overdue";
export type DueMetric = "hours" | "days" | "prints";

export interface UsageSince {
  hours: number;
  prints: number;
  days: number;
}

export interface DueState {
  status: DueStatus;
  /** Highest ratio (current / limit) across configured intervals; 0 when paused. */
  fraction: number;
  /** Human-readable progress toward the nearest limit, e.g. "142 / 200 print hours". */
  reason: string;
  metric: DueMetric | null;
  current: number;
  limit: number;
  paused?: boolean;
  snoozedUntil?: string;
}

export const SOON_FRACTION = 0.85;
export const DUE_FRACTION = 1.0;
export const OVERDUE_FRACTION = 1.2;

const COUNTED_PRINT_STATUSES = new Set(["completed", "cancelled", "error"]);
const DAY_MS = 86_400_000;

/**
 * Counts print hours, finished/attempted print count, and elapsed days for `companionId`
 * since `sinceIso` (inclusive on `start >= sinceIso`).
 */
export function usageSince(
  prints: PrintRecord[],
  companionId: string,
  sinceIso: string,
  nowMs = Date.now(),
): UsageSince {
  const sinceMs = Date.parse(sinceIso);
  let totalSec = 0;
  let count = 0;
  for (const p of prints) {
    if (p.companion !== companionId) continue;
    if (!COUNTED_PRINT_STATUSES.has(p.status)) continue;
    const startMs = Date.parse(p.start);
    if (Number.isFinite(sinceMs) && Number.isFinite(startMs)) {
      if (startMs < sinceMs) continue;
    } else if (p.start < sinceIso) {
      continue;
    }
    count += 1;
    if (typeof p.print_s === "number" && Number.isFinite(p.print_s) && p.print_s > 0) {
      totalSec += p.print_s;
    }
  }
  const days = Number.isFinite(sinceMs) ? Math.max(0, (nowMs - sinceMs) / DAY_MS) : 0;
  return {
    hours: totalSec / 3600,
    prints: count,
    days,
  };
}

function fmtNum(n: number): string {
  if (n >= 10 || Math.abs(n - Math.round(n)) < 0.05) return String(Math.round(n));
  return n.toFixed(1);
}

export function formatProgress(metric: DueMetric, current: number, limit: number): string {
  if (metric === "hours") return `${fmtNum(current)} / ${fmtNum(limit)} print hours`;
  if (metric === "days") return `${Math.floor(current)} / ${fmtNum(limit)} days`;
  return `${Math.round(current)} / ${fmtNum(limit)} prints`;
}

/**
 * Computes a maintenance schedule's due state against usage since its last completion
 * (or creation). Nearest (highest fraction) limit wins. Snoozed or paused schedules
 * report `status: "ok"`.
 */
export function dueState(schedule: Maintenance, usage: UsageSince, nowMs = Date.now()): DueState {
  if (schedule.paused) {
    return {
      status: "ok",
      fraction: 0,
      reason: "Paused",
      metric: null,
      current: 0,
      limit: 0,
      paused: true,
    };
  }

  const candidates: { metric: DueMetric; current: number; limit: number; fraction: number }[] = [];
  const every = schedule.every ?? {};
  if (typeof every.hours === "number" && every.hours > 0) {
    candidates.push({ metric: "hours", current: usage.hours, limit: every.hours, fraction: usage.hours / every.hours });
  }
  if (typeof every.days === "number" && every.days > 0) {
    candidates.push({ metric: "days", current: usage.days, limit: every.days, fraction: usage.days / every.days });
  }
  if (typeof every.prints === "number" && every.prints > 0) {
    candidates.push({ metric: "prints", current: usage.prints, limit: every.prints, fraction: usage.prints / every.prints });
  }

  if (candidates.length === 0) {
    return { status: "ok", fraction: 0, reason: "No interval set", metric: null, current: 0, limit: 0 };
  }

  candidates.sort((a, b) => b.fraction - a.fraction);
  const top = candidates[0];
  const reason = formatProgress(top.metric, top.current, top.limit);

  const snoozeMs = schedule.snooze_until ? Date.parse(schedule.snooze_until) : NaN;
  if (schedule.snooze_until && Number.isFinite(snoozeMs) && snoozeMs > nowMs) {
    return {
      status: "ok",
      fraction: top.fraction,
      reason,
      metric: top.metric,
      current: top.current,
      limit: top.limit,
      snoozedUntil: schedule.snooze_until,
    };
  }

  let status: DueStatus = "ok";
  if (top.fraction >= OVERDUE_FRACTION) status = "overdue";
  else if (top.fraction >= DUE_FRACTION) status = "due";
  else if (top.fraction >= SOON_FRACTION) status = "soon";

  return {
    status,
    fraction: top.fraction,
    reason,
    metric: top.metric,
    current: top.current,
    limit: top.limit,
  };
}

/** Convenience helper: computes usage since `last_done.at` (or `created_at`) and evaluates `dueState`. */
export function scheduleDueState(schedule: Maintenance, prints: PrintRecord[], nowMs = Date.now()): DueState {
  const since = schedule.last_done?.at || schedule.created_at;
  const usage = usageSince(prints, schedule.companion, since, nowMs);
  return dueState(schedule, usage, nowMs);
}

/** Human-readable interval summary, e.g. "Every 200 h or 90 days". */
export function formatInterval(every: MaintenanceEvery): string {
  const parts: string[] = [];
  if (every.hours && every.hours > 0) parts.push(`${every.hours} h`);
  if (every.days && every.days > 0) parts.push(`${every.days} days`);
  if (every.prints && every.prints > 0) parts.push(`${every.prints} prints`);
  return parts.length ? `Every ${parts.join(" or ")}` : "No interval";
}

/** Computes a future RFC3339 timestamp `days` from `nowMs`. */
export function snoozeUntilIso(days: number, nowMs = Date.now()): string {
  return new Date(nowMs + Math.max(1, days) * DAY_MS).toISOString();
}

/** Builds the JournalEntry written when a maintenance task is marked done. */
export function buildMaintenanceDoneJournal(
  schedule: Maintenance,
  note: string | undefined,
  nowIso: string,
  id: string,
): JournalEntry {
  const trimmed = note?.trim();
  const text = trimmed
    ? `Maintenance done: ${schedule.task} — ${trimmed}`
    : `Maintenance done: ${schedule.task}`;
  return {
    id,
    at: nowIso,
    issue: "other",
    severity: 1,
    text,
    links: { companion: schedule.companion },
  };
}

const STATUS_RANK: Record<DueStatus, number> = {
  overdue: 0,
  due: 1,
  soon: 2,
  ok: 3,
};

export interface MaintenanceRow {
  rec: StoredRecord<Maintenance>;
  state: DueState;
}

/** Sorts schedules: overdue → due → soon → active ok → snoozed → paused. */
export function sortMaintenanceRows(
  schedules: StoredRecord<Maintenance>[],
  prints: PrintRecord[],
  nowMs = Date.now(),
): MaintenanceRow[] {
  const rows: MaintenanceRow[] = schedules.map((rec) => ({
    rec,
    state: scheduleDueState(rec.record, prints, nowMs),
  }));
  const groupRank = (r: MaintenanceRow) => {
    if (r.state.paused) return 5;
    if (r.state.snoozedUntil) return 4;
    return STATUS_RANK[r.state.status];
  };
  return rows.sort(
    (a, b) =>
      groupRank(a) - groupRank(b) ||
      b.state.fraction - a.state.fraction ||
      a.rec.record.task.localeCompare(b.rec.record.task),
  );
}

/** Counts due and overdue schedules for one printer (used by Monitor reminder chips). */
export function printerDueSummary(
  companionId: string,
  schedules: StoredRecord<Maintenance>[],
  prints: PrintRecord[],
  nowMs = Date.now(),
): { due: number; overdue: number; total: number; topStatus: DueStatus } {
  let due = 0;
  let overdue = 0;
  let soon = 0;
  for (const s of schedules) {
    if (s.record.companion !== companionId) continue;
    const st = scheduleDueState(s.record, prints, nowMs).status;
    if (st === "overdue") overdue += 1;
    else if (st === "due") due += 1;
    else if (st === "soon") soon += 1;
  }
  const topStatus: DueStatus = overdue > 0 ? "overdue" : due > 0 ? "due" : soon > 0 ? "soon" : "ok";
  return { due, overdue, total: due + overdue, topStatus };
}

export const maintenanceNoticeId = (scheduleId: string) => `maint-${scheduleId}`;

/**
 * Produces the desired `maintenance_due` condition notices for all schedules
 * currently `due` (`level: "info"`) or `overdue` (`level: "warning"`).
 */
export function planMaintenanceNotices(
  schedules: StoredRecord<Maintenance>[],
  prints: PrintRecord[],
  companions: StoredRecord<Companion>[],
  nowMs = Date.now(),
): Notice[] {
  const iso = new Date(nowMs).toISOString();
  const nick = (id: string) => companions.find((c) => c.record.id === id)?.record.nickname ?? id;
  const out: Notice[] = [];
  for (const rec of schedules) {
    const s = rec.record;
    const st = scheduleDueState(s, prints, nowMs);
    if (st.status !== "due" && st.status !== "overdue") continue;
    const printerName = nick(s.companion);
    out.push({
      id: maintenanceNoticeId(s.id),
      kind: "maintenance_due",
      level: st.status === "overdue" ? "warning" : "info",
      mode: "condition",
      title: `${printerName}: ${s.task} ${st.status === "overdue" ? "overdue" : "due"}`,
      text: `${st.reason}. Recommended maintenance reminder — does not pause printing.`,
      at: iso,
      link: { page: "my-printers", focus: s.companion, label: "Open maintenance" },
      about: { printer: s.companion },
    });
  }
  return out;
}
