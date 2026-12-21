// Permanent alert history (`alert-log/<yyyy>/<log id>.json`), retention pruning,
// and "Log and Clear" (B13 L3).

import { api } from "./api";
import { buildLogAndClearJournal } from "./alertlog.pure";
import type { JournalEntry, LoreSettings, Notice, StoredRecord } from "./types";

export * from "./alertlog.pure";

/**
 * Writes a Chronicle JournalEntry for the notice's printer, then clears the notice
 * with `logged: "<journal id>"` so the keeper writes an AlertLog with `how: "logged"`.
 * Uses two generic `saveRecord` calls, so it works from phones too.
 */
export async function logAndClearNotice(n: StoredRecord<Notice>, clearedBy?: string): Promise<JournalEntry> {
  const entry = buildLogAndClearJournal(n.record);
  await api.saveRecord("journal", entry);
  const updated: Notice = {
    ...n.record,
    cleared_at: new Date().toISOString(),
    ...(clearedBy ? { cleared_by: clearedBy } : {}),
    logged: entry.id,
  };
  await api.saveRecord("notice", updated, n.path, n.version);
  return entry;
}

/** Saves `alert_history_months` to `settings/lore.json`. */
export async function saveAlertHistoryMonths(
  months: number,
  existing?: StoredRecord<LoreSettings>,
): Promise<StoredRecord<LoreSettings>> {
  const record: LoreSettings = {
    ...(existing?.record ?? {}),
    id: "lore",
    alert_history_months: months,
  };
  return api.saveRecord("setting", record, existing?.path, existing?.version);
}
