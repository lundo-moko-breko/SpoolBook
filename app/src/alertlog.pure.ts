// Pure planning, retention, grouping, and JournalEntry-building helpers for
// permanent alert history (B13 L3). Kept free of runtime/Tauri imports so they
// can be unit-tested directly with Node.

import type { AlertLog, AlertLogHow, JournalEntry, Notice, StoredRecord } from "./types";

export type AlertLogRec = StoredRecord<AlertLog>;

export const DEFAULT_ALERT_HISTORY_MONTHS = 12;
export const PRUNE_LIMIT_PER_PASS = 200;

export const ALERT_HISTORY_OPTIONS: { months: number; label: string }[] = [
  { months: 1, label: "1 month" },
  { months: 3, label: "3 months" },
  { months: 6, label: "6 months" },
  { months: 12, label: "12 months" },
  { months: 24, label: "24 months" },
  { months: 0, label: "Keep forever" },
];

export const ALERT_HOW_LABEL: Record<AlertLogHow, string> = {
  cleared: "Cleared",
  resolved_itself: "Resolved itself",
  logged: "Logged to Chronicle",
};

/** Formats an RFC3339 timestamp as compact UTC `yyyymmddThhmmss`. */
export function formatCompactUtc(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isFinite(ms)) {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
  }
  const digits = iso.replace(/[^0-9]/g, "");
  if (digits.length >= 14) return `${digits.slice(0, 8)}T${digits.slice(8, 14)}`;
  return "19700101T000000";
}

/** Deterministic id so the same notice occurrence always maps to the same file. */
export function alertLogId(noticeId: string, at: string): string {
  return `${noticeId}--${formatCompactUtc(at)}`;
}

/** Builds an AlertLog record from a Notice. */
export function buildAlertLog(notice: Notice, how: AlertLogHow, opts?: { clearedAt?: string }): AlertLog {
  const log: AlertLog = {
    id: alertLogId(notice.id, notice.at),
    schema: 1,
    notice: notice.id,
    kind: notice.kind,
    level: notice.level ?? "info",
    title: notice.title,
    at: notice.at,
    how,
  };
  if (notice.text) log.text = notice.text;
  const clearedAt = notice.cleared_at ?? opts?.clearedAt;
  if (clearedAt) log.cleared_at = clearedAt;
  if (notice.cleared_by) log.cleared_by = notice.cleared_by;
  if (notice.about && Object.values(notice.about).some(Boolean)) {
    log.about = { ...notice.about };
  }
  if (how === "logged" && notice.logged) {
    log.journal = notice.logged;
  }
  return log;
}

/**
 * Works out which notices need a new AlertLog written on this keeper pass:
 * - Any cleared notice without a log yet (`how: "cleared"`, or `"logged"` if `notice.logged` is set).
 * - Any notice being removed that was never cleared (`how: "resolved_itself"`).
 */
export function planAlertLogs(
  notices: StoredRecord<Notice>[],
  remove: StoredRecord<Notice>[],
  existingLogIds: ReadonlySet<string>,
  nowIso: string,
): AlertLog[] {
  const out: AlertLog[] = [];
  const planned = new Set<string>();

  for (const n of notices) {
    const r = n.record;
    if (!r.cleared_at) continue;
    const id = alertLogId(r.id, r.at);
    if (existingLogIds.has(id) || planned.has(id)) continue;
    planned.add(id);
    const how: AlertLogHow = r.logged ? "logged" : "cleared";
    out.push(buildAlertLog(r, how));
  }

  for (const n of remove) {
    const r = n.record;
    if (r.cleared_at) continue;
    const id = alertLogId(r.id, r.at);
    if (existingLogIds.has(id) || planned.has(id)) continue;
    planned.add(id);
    out.push(buildAlertLog(r, "resolved_itself", { clearedAt: nowIso }));
  }

  return out;
}

/**
 * Filters `plan.remove` to notices whose AlertLog is confirmed to exist.
 * Guarantees no notice is removed before its history record is safely written.
 */
export function filterSafeRemovals(remove: StoredRecord<Notice>[], loggedIds: ReadonlySet<string>): StoredRecord<Notice>[] {
  return remove.filter((n) => loggedIds.has(alertLogId(n.record.id, n.record.at)));
}

/** True when a save_record error means the AlertLog already exists (idempotent across computers). */
export function isAlreadyExistsError(err: unknown): boolean {
  return /already exists|exists/i.test(String(err));
}

/**
 * Returns the UTC epoch millisecond cutoff for alert history retention,
 * or `null` when `months <= 0` (keep forever).
 */
export function retentionCutoffMs(months: number, nowMs = Date.now()): number | null {
  if (!Number.isFinite(months) || months <= 0) return null;
  const d = new Date(nowMs);
  d.setUTCMonth(d.getUTCMonth() - Math.floor(months));
  return d.getTime();
}

/**
 * Selects expired AlertLog records older than the retention cutoff,
 * oldest first, capped at `limit` (default 200) per keeper pass.
 */
export function selectExpiredAlertLogs(
  logs: AlertLogRec[],
  months: number,
  nowMs = Date.now(),
  limit = PRUNE_LIMIT_PER_PASS,
): AlertLogRec[] {
  const cutoff = retentionCutoffMs(months, nowMs);
  if (cutoff === null || limit <= 0) return [];
  return logs
    .filter((l) => {
      const t = Date.parse(l.record.at);
      return Number.isFinite(t) && t < cutoff;
    })
    .sort((a, b) => a.record.at.localeCompare(b.record.at))
    .slice(0, limit);
}

/** Maps a notice level to JournalEntry severity (critical → 3, warning → 2, info → 1). */
export function severityForNoticeLevel(level?: Notice["level"]): 1 | 2 | 3 {
  if (level === "critical") return 3;
  if (level === "warning") return 2;
  return 1;
}

/**
 * Builds the Chronicle JournalEntry for "Log and Clear" on a printer/print notice.
 * Uses `issue: "other"` (required by spoolbook-core's JOURNAL_ISSUES validation)
 * and preserves the notice's title and text in `text`, with `links.companion` = printer.
 */
export function buildLogAndClearJournal(notice: Notice, idSuffix?: string): JournalEntry {
  const printer = notice.about?.printer;
  if (!printer) {
    throw new Error("Log and Clear only applies to notices about a printer.");
  }
  const rawDate = typeof notice.at === "string" && /^\d{4}-\d{2}-\d{2}/.test(notice.at)
    ? notice.at.slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  const rand = (idSuffix ?? Math.random().toString(36).slice(2, 6))
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 8) || "log1";
  const text = notice.text ? `${notice.title} — ${notice.text}` : notice.title;
  const links: JournalEntry["links"] = { companion: printer };
  if (notice.about?.spool) links.spool = notice.about.spool;
  return {
    id: `${rawDate}-${rand}`,
    at: notice.at,
    issue: "other",
    text,
    severity: severityForNoticeLevel(notice.level),
    links,
  };
}

/** Groups sorted (newest first) AlertLog records by YYYY-MM month key. */
export function groupAlertLogsByMonth(logs: AlertLogRec[]): { key: string; label: string; items: AlertLogRec[] }[] {
  const sorted = [...logs].sort((a, b) => b.record.at.localeCompare(a.record.at));
  const groups = new Map<string, AlertLogRec[]>();
  for (const item of sorted) {
    const key = /^\d{4}-\d{2}/.test(item.record.at) ? item.record.at.slice(0, 7) : "unknown";
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.entries()].map(([key, items]) => ({
    key,
    label: formatMonthHeading(key),
    items,
  }));
}

function formatMonthHeading(key: string): string {
  const m = key.match(/^(\d{4})-(\d{2})$/);
  if (!m) return "Earlier";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1));
  return d.toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
}
