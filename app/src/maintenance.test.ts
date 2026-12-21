import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMaintenanceDoneJournal,
  dueState,
  planMaintenanceNotices,
  printerDueSummary,
  scheduleDueState,
  snoozeUntilIso,
  sortMaintenanceRows,
  usageSince,
} from "./maintenance.pure.ts";
import type { Companion, Maintenance, StoredRecord } from "./types.ts";
import type { PrintRecord } from "./prints.ts";

const NOW_ISO = "2026-12-21T12:00:00Z";
const NOW_MS = Date.parse(NOW_ISO);

function makePrint(overrides: Partial<PrintRecord>): PrintRecord {
  return {
    id: "p1",
    companion: "printer-1",
    status: "completed",
    start: "2026-12-10T10:00:00Z",
    file: "benchy.gcode",
    print_s: 3600,
    ...overrides,
  };
}

function makeSchedule(overrides: Partial<Maintenance> = {}): Maintenance {
  return {
    id: "m1",
    schema: 1,
    companion: "printer-1",
    task: "Lubricate Z lead screws",
    every: { hours: 200, days: 90 },
    created_at: "2026-09-01T00:00:00Z",
    source: "recommended",
    paused: false,
    ...overrides,
  };
}

function rec<T>(record: T, path = "maintenance/m1.json"): StoredRecord<T> {
  return { path, version: "1", record };
}

test("usageSince counts only matching companion prints after sinceIso with counted statuses", () => {
  const prints: PrintRecord[] = [
    makePrint({ id: "p-before", start: "2026-11-30T23:59:59Z", print_s: 7200 }),
    makePrint({ id: "p-other", companion: "printer-2", start: "2026-12-05T10:00:00Z", print_s: 7200 }),
    makePrint({ id: "p-printing", status: "printing", start: "2026-12-21T11:00:00Z", print_s: 3600 }),
    makePrint({ id: "p-unknown", status: "unknown", start: "2026-12-12T10:00:00Z", print_s: 3600 }),
    makePrint({ id: "p-ok", status: "completed", start: "2026-12-01T00:00:00Z", print_s: 5400 }),
    makePrint({ id: "p-cancel", status: "cancelled", start: "2026-12-05T10:00:00Z", print_s: 1800 }),
    makePrint({ id: "p-err", status: "error", start: "2026-12-15T10:00:00Z", print_s: 3600 }),
  ];

  const usage = usageSince(prints, "printer-1", "2026-12-01T00:00:00Z", NOW_MS);
  assert.equal(usage.prints, 3);
  assert.equal(usage.hours, 3); // (5400 + 1800 + 3600) / 3600
  assert.ok(Math.abs(usage.days - 20.5) < 0.01);
});

test("dueState applies ok / soon / due / overdue thresholds and picks nearest limit", () => {
  const s = makeSchedule({ every: { hours: 100, days: 90, prints: 50 } });

  assert.equal(dueState(s, { hours: 50, days: 30, prints: 10 }, NOW_MS).status, "ok");

  const soon = dueState(s, { hours: 85, days: 30, prints: 10 }, NOW_MS);
  assert.equal(soon.status, "soon");
  assert.equal(soon.metric, "hours");
  assert.equal(soon.reason, "85 / 100 print hours");

  const due = dueState(s, { hours: 60, days: 91, prints: 10 }, NOW_MS);
  assert.equal(due.status, "due");
  assert.equal(due.metric, "days");
  assert.equal(due.reason, "91 / 90 days");

  const overdue = dueState(s, { hours: 50, days: 20, prints: 60 }, NOW_MS);
  assert.equal(overdue.status, "overdue");
  assert.equal(overdue.metric, "prints");
  assert.equal(overdue.reason, "60 / 50 prints");
});

test("dueState returns ok when paused or snoozed into the future", () => {
  const paused = makeSchedule({ paused: true });
  const ps = dueState(paused, { hours: 500, days: 200, prints: 200 }, NOW_MS);
  assert.equal(ps.status, "ok");
  assert.equal(ps.paused, true);

  const snoozed = makeSchedule({ snooze_until: snoozeUntilIso(7, NOW_MS) });
  const ss = dueState(snoozed, { hours: 250, days: 120, prints: 100 }, NOW_MS);
  assert.equal(ss.status, "ok");
  assert.ok(ss.snoozedUntil);

  const expiredSnooze = makeSchedule({ snooze_until: "2026-12-20T00:00:00Z" });
  const es = dueState(expiredSnooze, { hours: 250, days: 10, prints: 10 }, NOW_MS);
  assert.equal(es.status, "overdue");
});

test("scheduleDueState falls back to created_at when last_done is absent and resets after last_done", () => {
  const prints = [makePrint({ start: "2026-10-15T10:00:00Z", print_s: 210 * 3600 })];
  const s = makeSchedule({ created_at: "2026-09-01T00:00:00Z", every: { hours: 200 } });
  assert.equal(scheduleDueState(s, prints, NOW_MS).status, "due");

  const done = makeSchedule({
    created_at: "2026-09-01T00:00:00Z",
    every: { hours: 200 },
    last_done: { at: "2026-12-20T00:00:00Z", by: "Mac" },
  });
  assert.equal(scheduleDueState(done, prints, NOW_MS).status, "ok");
});

test("buildMaintenanceDoneJournal formats task and optional note with companion link", () => {
  const s = makeSchedule({ task: "Clean nozzle" });
  const plain = buildMaintenanceDoneJournal(s, "", NOW_ISO, "j1");
  assert.equal(plain.issue, "other");
  assert.equal(plain.severity, 1);
  assert.equal(plain.text, "Maintenance done: Clean nozzle");
  assert.deepEqual(plain.links, { companion: "printer-1" });

  const noted = buildMaintenanceDoneJournal(s, "Swapped silicone sock", NOW_ISO, "j2");
  assert.equal(noted.text, "Maintenance done: Clean nozzle — Swapped silicone sock");
});

test("planMaintenanceNotices raises info for due, warning for overdue, and omits ok/soon/snoozed/paused", () => {
  const companions: StoredRecord<Companion>[] = [
    rec({ id: "printer-1", nickname: "Lil Panda", brand: "Anycubic", model: "Kobra S1 Max" }, "companions/printer-1.json"),
  ];
  const schedules: StoredRecord<Maintenance>[] = [
    rec(makeSchedule({ id: "m-due", task: "Clean nozzle", every: { days: 30 }, created_at: "2026-11-20T00:00:00Z" }), "maintenance/m-due.json"),
    rec(makeSchedule({ id: "m-over", task: "Lubricate Z", every: { days: 30 }, created_at: "2026-10-01T00:00:00Z" }), "maintenance/m-over.json"),
    rec(makeSchedule({ id: "m-soon", task: "Check belts", every: { days: 30 }, created_at: "2026-11-25T00:00:00Z" }), "maintenance/m-soon.json"),
    rec(makeSchedule({ id: "m-snooze", task: "Wipe plate", every: { days: 10 }, created_at: "2026-10-01T00:00:00Z", snooze_until: snoozeUntilIso(7, NOW_MS) }), "maintenance/m-snooze.json"),
    rec(makeSchedule({ id: "m-paused", task: "Clean filter", every: { days: 10 }, created_at: "2026-10-01T00:00:00Z", paused: true }), "maintenance/m-paused.json"),
  ];

  const notices = planMaintenanceNotices(schedules, [], companions, NOW_MS);
  assert.equal(notices.length, 2);

  const dueN = notices.find((n) => n.id === "maint-m-due")!;
  assert.equal(dueN.kind, "maintenance_due");
  assert.equal(dueN.mode, "condition");
  assert.equal(dueN.level, "info");
  assert.equal(dueN.about?.printer, "printer-1");
  assert.equal(dueN.link?.page, "my-printers");
  assert.equal(dueN.link?.focus, "printer-1");

  const overN = notices.find((n) => n.id === "maint-m-over")!;
  assert.equal(overN.level, "warning");

  const summary = printerDueSummary("printer-1", schedules, [], NOW_MS);
  assert.equal(summary.due, 1);
  assert.equal(summary.overdue, 1);
  assert.equal(summary.total, 2);
  assert.equal(summary.topStatus, "overdue");

  const sorted = sortMaintenanceRows(schedules, [], NOW_MS);
  assert.deepEqual(
    sorted.map((r) => r.rec.record.id),
    ["m-over", "m-due", "m-soon", "m-snooze", "m-paused"],
  );
});
