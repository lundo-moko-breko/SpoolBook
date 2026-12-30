import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isClosedRun, isUnsureStartError, savePrintStartIdempotent, startPrintButtonState, type SavePrintStore } from "./printRuns.pure.ts";
import type { PrintRecord } from "./prints.ts";
import type { RunFields } from "./printRuns.ts";
import type { StoredRecord } from "./types.ts";

function makeMemoryStore(): { store: SavePrintStore; map: Map<string, StoredRecord<PrintRecord>> } {
  const map = new Map<string, StoredRecord<PrintRecord>>();
  const store: SavePrintStore = {
    async list() {
      return Array.from(map.values());
    },
    async save(record, path, version) {
      const targetPath = path ?? `prints/${record.start.slice(0, 4)}/${record.id}.json`;
      const existing = map.get(targetPath);
      if (!path && existing) throw new Error(`already exists: ${targetPath}`);
      if (path && version && existing && existing.version !== version) {
        throw new Error(`version conflict: ${targetPath}`);
      }
      const next: StoredRecord<PrintRecord> = {
        path: targetPath,
        version: `v${(existing ? Number(existing.version.slice(1)) : 0) + 1}`,
        record: { ...record },
      };
      map.set(targetPath, next);
      return next;
    },
  };
  return { store, map };
}

describe("printRuns.pure one-print-is-one-print", () => {
  it("re-saving the same print id updates the single record instead of adding a second", async () => {
    const { store, map } = makeMemoryStore();
    const start = "2026-12-30T18:00:00.000Z";
    const id = "desk-a1-2026-12-30t18-00-00-000z";
    const plan = [{ index: 0, slot: 0, spool: "pla-1", planned_g: 42.5, planned_m: 14.1 }];

    const rec1: PrintRecord & RunFields = {
      id,
      companion: "desk-a1",
      status: "printing",
      start,
      file: "benchy.gcode.3mf",
      source: "spoolbook",
      plan,
      planned_g: 42.5,
      start_warning: "The printer didn't confirm: timed out",
    };
    await savePrintStartIdempotent(store, rec1, rec1.start_warning);
    assert.equal(map.size, 1);
    const first = Array.from(map.values())[0];
    assert.equal(first.record.id, id);
    assert.match(first.record.start_warning ?? "", /timed out/);

    const rec2: PrintRecord & RunFields = {
      id,
      companion: "desk-a1",
      status: "printing",
      start,
      file: "benchy.gcode.3mf",
      source: "spoolbook",
      plan,
      planned_g: 42.5,
    };
    await savePrintStartIdempotent(store, rec2, undefined);
    assert.equal(map.size, 1);
    const updated = Array.from(map.values())[0];
    assert.equal(updated.record.id, id);
    assert.equal(updated.record.start_warning, undefined);
    assert.equal(updated.version, "v2");
  });

  it("recognizes unsure start errors", () => {
    assert.equal(isUnsureStartError("The file is on the printer, but it didn't start"), true);
    assert.equal(isUnsureStartError("The printer didn't confirm the start"), true);
    assert.equal(isUnsureStartError("Request timed out"), true);
    assert.equal(isUnsureStartError("MQTT timeout waiting for ack"), true);
    assert.equal(isUnsureStartError("Couldn't connect to printer"), false);
    assert.equal(isUnsureStartError("This print is already being started."), false);
  });

  it("switches button to 'Send it again' after an unsure answer and disables it while printer is busy", () => {
    assert.deepEqual(
      startPrintButtonState({
        busy: false,
        hasFile: true,
        queueing: false,
        unsure: true,
        busyPrinter: false,
        blocked: false,
        warnings: 0,
      }),
      { label: "Send it again", disabled: false },
    );

    assert.deepEqual(
      startPrintButtonState({
        busy: false,
        hasFile: true,
        queueing: false,
        unsure: true,
        busyPrinter: true,
        blocked: false,
        warnings: 0,
      }),
      { label: "Send it again", disabled: true },
    );
  });

  it("sees a closed print as closed, so another try becomes a new print", () => {
    const run = { id: "a", companion: "p", status: "printing", start: "2026-12-30T10:00:00Z", source: "spoolbook", plan: [] } as unknown as PrintRecord;
    assert.equal(isClosedRun(run), false);
    assert.equal(isClosedRun({ ...run, status: "error", settled: true } as PrintRecord), true);
  });
});
