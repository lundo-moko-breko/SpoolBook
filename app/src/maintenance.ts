import { api } from "./api";
import { buildMaintenanceDoneJournal, snoozeUntilIso } from "./maintenance.pure";
import type { JournalEntry, Maintenance, MaintenanceEvery, MaintenanceSource, StoredRecord } from "./types";
import { slugify } from "./util";

export * from "./maintenance.pure";
export * from "./maintenance-templates";

export type MaintenanceRec = StoredRecord<Maintenance>;

function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 6);
  const stamp = Date.now().toString(36).slice(-4);
  return slugify(`${prefix}-${stamp}${rand}`).slice(0, 64);
}

/** Creates and saves a new maintenance schedule record (`maintenance/<id>.json`). */
export async function createMaintenance(input: {
  companion: string;
  feed?: string;
  unit_id?: string;
  task: string;
  every: MaintenanceEvery;
  source: MaintenanceSource;
  template?: string | null;
  notes?: string | null;
}): Promise<MaintenanceRec> {
  const now = new Date().toISOString();
  const record: Maintenance = {
    id: makeId(`${input.companion}-${input.template || input.task}`),
    schema: 1,
    companion: input.companion,
    ...(input.feed ? { feed: input.feed } : {}),
    ...(input.unit_id ? { unit_id: input.unit_id } : {}),
    task: input.task.trim(),
    every: {
      ...(input.every.hours && input.every.hours > 0 ? { hours: input.every.hours } : {}),
      ...(input.every.days && input.every.days > 0 ? { days: input.every.days } : {}),
      ...(input.every.prints && input.every.prints > 0 ? { prints: input.every.prints } : {}),
    },
    created_at: now,
    paused: false,
    source: input.source,
    ...(input.template ? { template: input.template } : {}),
    ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
  };
  return api.saveRecord("maintenance", record);
}

/** Updates an existing maintenance schedule record. */
export async function updateMaintenance(
  rec: MaintenanceRec,
  patch: Partial<Pick<Maintenance, "task" | "every" | "notes" | "paused" | "snooze_until" | "last_done">>,
): Promise<MaintenanceRec> {
  const next: Maintenance = { ...rec.record, ...patch };
  if (next.snooze_until === null || next.snooze_until === undefined || next.snooze_until === "") {
    delete next.snooze_until;
  }
  if (next.notes === null || next.notes === undefined || next.notes === "") {
    delete next.notes;
  }
  return api.saveRecord("maintenance", next, rec.path, rec.version);
}

/**
 * Marks a maintenance task done: records `last_done`, clears any snooze, and
 * writes a corresponding `JournalEntry` for the printer.
 */
export async function markMaintenanceDone(
  rec: MaintenanceRec,
  by: string,
  note?: string,
): Promise<{ maintenance: MaintenanceRec; journal: StoredRecord<JournalEntry> }> {
  const nowIso = new Date().toISOString();
  const next: Maintenance = {
    ...rec.record,
    last_done: { at: nowIso, by: by || "this device" },
  };
  delete next.snooze_until;
  const maintenance = await api.saveRecord("maintenance", next, rec.path, rec.version);
  const journalEntry = buildMaintenanceDoneJournal(
    rec.record,
    note,
    nowIso,
    makeId(`maint-${rec.record.companion}`),
  );
  const journal = await api.saveRecord("journal", journalEntry);
  return { maintenance, journal };
}

/** Snoozes a maintenance schedule for `days` (1, 7, or 30). */
export async function snoozeMaintenance(rec: MaintenanceRec, days: number): Promise<MaintenanceRec> {
  return updateMaintenance(rec, { snooze_until: snoozeUntilIso(days) });
}

/** Toggles a maintenance schedule between active and paused. */
export async function toggleMaintenancePaused(rec: MaintenanceRec): Promise<MaintenanceRec> {
  return updateMaintenance(rec, { paused: !rec.record.paused });
}

/** Deletes a maintenance schedule record. */
export async function deleteMaintenance(rec: MaintenanceRec): Promise<void> {
  await api.deleteRecord(rec.path, rec.version);
}
