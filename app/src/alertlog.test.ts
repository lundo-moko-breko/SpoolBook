import assert from "node:assert/strict";
import test from "node:test";
import {
  alertLogId,
  buildAlertLog,
  buildLogAndClearJournal,
  filterSafeRemovals,
  formatCompactUtc,
  groupAlertLogsByMonth,
  isAlreadyExistsError,
  planAlertLogs,
  retentionCutoffMs,
  selectExpiredAlertLogs,
  severityForNoticeLevel,
  type AlertLogRec,
} from "./alertlog.pure.ts";
import type { AlertLog, Notice, StoredRecord } from "./types.ts";

function noticeRec(overrides: Partial<Notice> = {}): StoredRecord<Notice> {
  const record: Notice = {
    id: "printer-error-h2d",
    kind: "printer_error",
    level: "critical",
    mode: "condition",
    title: "H2D stopped with an error",
    text: "AMS slot 2 filament runout",
    at: "2026-12-20T14:05:30Z",
    about: { printer: "bambu-h2d" },
    ...overrides,
  };
  return { path: `notices/${record.id}.json`, version: "v1", record };
}

function logRec(id: string, at: string): AlertLogRec {
  const record: AlertLog = {
    id,
    schema: 1,
    notice: "n",
    kind: "printer_error",
    level: "warning",
    title: `Alert ${id}`,
    at,
    how: "cleared",
  };
  return { path: `alert-log/${at.slice(0, 4)}/${id}.json`, version: "v1", record };
}

test("formatCompactUtc and alertLogId produce deterministic UTC ids", () => {
  assert.equal(formatCompactUtc("2026-12-20T14:05:30Z"), "20261220T140530");
  assert.equal(formatCompactUtc("2026-12-20T09:05:30-05:00"), "20261220T140530");
  assert.equal(
    alertLogId("printer-error-h2d", "2026-12-20T14:05:30Z"),
    "printer-error-h2d--20261220T140530",
  );
});

test("planAlertLogs archives cleared, logged, and un-cleared removals without duplicates", () => {
  const cleared = noticeRec({
    id: "print-done-1",
    kind: "print_done",
    level: "info",
    mode: "event",
    at: "2026-12-19T10:00:00Z",
    cleared_at: "2026-12-19T10:15:00Z",
    cleared_by: "dev-mac",
  });
  const logged = noticeRec({
    id: "printer-error-h2d",
    at: "2026-12-20T14:05:30Z",
    cleared_at: "2026-12-20T14:10:00Z",
    logged: "2026-12-20-ab12",
  });
  const alreadyArchived = noticeRec({
    id: "old-cleared",
    at: "2026-12-10T08:00:00Z",
    cleared_at: "2026-12-10T08:05:00Z",
  });
  const selfResolved = noticeRec({
    id: "spool-low-x1c",
    kind: "spool_low",
    level: "warning",
    at: "2026-12-20T12:00:00Z",
  });

  const existing = new Set<string>([alertLogId(alreadyArchived.record.id, alreadyArchived.record.at)]);
  const planned = planAlertLogs(
    [cleared, logged, alreadyArchived, selfResolved],
    [alreadyArchived, selfResolved],
    existing,
    "2026-12-21T00:00:00Z",
  );

  assert.equal(planned.length, 3);
  const byNotice = new Map(planned.map((p) => [p.notice, p]));

  assert.equal(byNotice.get("print-done-1")?.how, "cleared");
  assert.equal(byNotice.get("print-done-1")?.cleared_by, "dev-mac");

  assert.equal(byNotice.get("printer-error-h2d")?.how, "logged");
  assert.equal(byNotice.get("printer-error-h2d")?.journal, "2026-12-20-ab12");

  assert.equal(byNotice.get("spool-low-x1c")?.how, "resolved_itself");
  assert.equal(byNotice.get("spool-low-x1c")?.cleared_at, "2026-12-21T00:00:00Z");
});

test("filterSafeRemovals blocks removing any notice whose AlertLog is not confirmed", () => {
  const n1 = noticeRec({ id: "a", at: "2026-12-20T10:00:00Z" });
  const n2 = noticeRec({ id: "b", at: "2026-12-20T11:00:00Z" });
  const confirmed = new Set<string>([alertLogId("a", "2026-12-20T10:00:00Z")]);
  const safe = filterSafeRemovals([n1, n2], confirmed);
  assert.deepEqual(safe.map((n) => n.record.id), ["a"]);
});

test("retentionCutoffMs and selectExpiredAlertLogs respect 0=forever, cutoff, and 200 cap", () => {
  const nowMs = Date.parse("2026-12-21T00:00:00Z");
  assert.equal(retentionCutoffMs(0, nowMs), null);
  assert.equal(retentionCutoffMs(-1, nowMs), null);

  const logs: AlertLogRec[] = [];
  for (let i = 0; i < 210; i++) {
    const day = String((i % 28) + 1).padStart(2, "0");
    logs.push(logRec(`old-${i}`, `2025-01-${day}T00:00:${String(i % 60).padStart(2, "0")}Z`));
  }
  logs.push(logRec("recent-1", "2026-11-01T00:00:00Z"));

  assert.equal(selectExpiredAlertLogs(logs, 0, nowMs).length, 0);
  const expired = selectExpiredAlertLogs(logs, 12, nowMs);
  assert.equal(expired.length, 200);
  assert.ok(expired.every((l) => l.record.id.startsWith("old-")));
  assert.ok(expired[0].record.at <= expired[expired.length - 1].record.at);
});

test("buildLogAndClearJournal maps severity, printer link, and valid issue", () => {
  assert.equal(severityForNoticeLevel("critical"), 3);
  assert.equal(severityForNoticeLevel("warning"), 2);
  assert.equal(severityForNoticeLevel("info"), 1);
  assert.equal(severityForNoticeLevel(undefined), 1);

  const entry = buildLogAndClearJournal(noticeRec().record, "xy99");
  assert.equal(entry.id, "2026-12-20-xy99");
  assert.equal(entry.at, "2026-12-20T14:05:30Z");
  assert.equal(entry.issue, "other");
  assert.equal(entry.severity, 3);
  assert.equal(entry.links?.companion, "bambu-h2d");
  assert.equal(entry.text, "H2D stopped with an error — AMS slot 2 filament runout");

  assert.throws(() => buildLogAndClearJournal(noticeRec({ about: undefined }).record));
});

test("groupAlertLogsByMonth sorts newest first and groups by YYYY-MM", () => {
  const groups = groupAlertLogsByMonth([
    logRec("a", "2026-10-05T12:00:00Z"),
    logRec("b", "2026-12-20T12:00:00Z"),
    logRec("c", "2026-12-01T08:00:00Z"),
  ]);
  assert.deepEqual(groups.map((g) => g.key), ["2026-12", "2026-10"]);
  assert.deepEqual(groups[0].items.map((i) => i.record.id), ["b", "c"]);
});

test("buildAlertLog and isAlreadyExistsError handle optional fields and exists errors", () => {
  const log = buildAlertLog(noticeRec({ text: undefined, level: undefined }).record, "cleared");
  assert.equal(log.level, "info");
  assert.equal(log.text, undefined);
  assert.equal(isAlreadyExistsError(new Error("record already exists")), true);
  assert.equal(isAlreadyExistsError(new Error("disk full")), false);
});
