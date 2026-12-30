import type { PrintRec, PrintRecord } from "./prints";
import type { RunFields, RunSlot } from "./printRuns";
import type { StoredRecord } from "./types";

/** True when a start error means the print command may already have reached the printer. */
export function isUnsureStartError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.startsWith("the file is on the printer") ||
    lower.includes("didn't confirm") ||
    lower.includes("timed out") ||
    lower.includes("timeout")
  );
}

/** True once a print's record is closed and its grams are off the spools: nothing may be written over it. */
export function isClosedRun(record: PrintRecord): boolean {
  return (record as PrintRecord & RunFields).settled === true;
}

/** Button label and disabled state for the StartPrint primary button. */
export function startPrintButtonState(opts: {
  busy: boolean;
  hasFile: boolean;
  queueing: boolean;
  unsure: boolean;
  busyPrinter: boolean;
  blocked: boolean;
  warnings: number;
}): { label: string; disabled: boolean } {
  const disabled = opts.busy || opts.blocked || (opts.unsure && opts.busyPrinter);
  if (opts.busy && opts.hasFile) {
    return { label: opts.queueing ? "Queueing…" : "Sending…", disabled };
  }
  if (opts.unsure) {
    return { label: "Send it again", disabled };
  }
  if (opts.queueing) {
    return { label: "Queue it", disabled };
  }
  return { label: opts.warnings ? "Start anyway" : "Start print", disabled };
}

export interface SavePrintStore {
  save: (record: PrintRecord & RunFields, path?: string, version?: string) => Promise<StoredRecord<PrintRecord>>;
  list: () => Promise<PrintRec[]>;
}

/**
 * Saves a print-start record; if a record with the same `id` already exists
 * (e.g. saved on an earlier unsure try), updates that record instead of adding a second.
 */
export async function savePrintStartIdempotent(
  store: SavePrintStore,
  rec: PrintRecord & RunFields,
  startWarning?: string,
): Promise<string> {
  try {
    await store.save(rec);
  } catch (err) {
    const existing = (await store.list()).find((p) => p.record.id === rec.id);
    if (!existing) throw err;
    const merged: PrintRecord & RunFields = {
      ...(existing.record as PrintRecord & RunFields),
      ...rec,
    };
    if (!startWarning) delete merged.start_warning;
    await store.save(merged, existing.path, existing.version);
  }
  return rec.id;
}

export type { RunSlot };
