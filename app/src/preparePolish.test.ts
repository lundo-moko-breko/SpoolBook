import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PRINTER_COUNT,
  formatLibraryFolderError,
  printerLogSummary,
  readLastPrinterCount,
  readShowMonitor,
  slicerOpenedToast,
  writeLastPrinterCount,
  writeShowMonitor,
  type KeyStore,
} from "./homeMonitor.pure.ts";

function memStore(): KeyStore {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => { m.set(k, v); },
  };
}

test("Home monitor preference defaults on and round-trips", () => {
  const store = memStore();
  assert.equal(readShowMonitor(store), true);
  assert.equal(readShowMonitor(null), true);

  writeShowMonitor(store, false);
  assert.equal(readShowMonitor(store), false);

  writeShowMonitor(store, true);
  assert.equal(readShowMonitor(store), true);
});

test("Home monitor last-known printer count defaults to 2 and clamps", () => {
  const store = memStore();
  assert.equal(readLastPrinterCount(store), DEFAULT_PRINTER_COUNT);

  writeLastPrinterCount(store, 0);
  assert.equal(readLastPrinterCount(store), 0);

  writeLastPrinterCount(store, 4);
  assert.equal(readLastPrinterCount(store), 4);

  writeLastPrinterCount(store, -3);
  assert.equal(readLastPrinterCount(store), 0);
});

test("slicerOpenedToast produces expected Orca handoff copy", () => {
  assert.equal(
    slicerOpenedToast("OrcaSlicer"),
    "Opened in OrcaSlicer. Save there and it comes back as a new revision.",
  );
  assert.equal(
    slicerOpenedToast("OrcaSlicer", ["1 generic filament used."]),
    "Opened in OrcaSlicer. Save there and it comes back as a new revision. Check: 1 generic filament used.",
  );
});

test("formatLibraryFolderError guides users picking a non-empty folder without library.json", () => {
  const msg = formatLibraryFolderError("Error: That folder is not empty and has no library.json", "/Users/ryan/Documents");
  assert.match(msg, /Documents/);
  assert.match(msg, /library\.json/);
  assert.match(msg, /SpoolBook_Library/);

  assert.equal(formatLibraryFolderError("Error: Permission denied", "/tmp/x"), "Permission denied");
});

test("printerLogSummary counts last 30 days and returns latest result", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const prints = [
    { companion: "p1", start: "2026-12-22T21:16:00Z", status: "completed", verdict: "good" },
    { companion: "p1", start: "2026-12-10T10:00:00Z", status: "cancelled" },
    { companion: "p1", start: "2026-10-01T10:00:00Z", status: "completed" }, // > 30 days ago
    { companion: "p2", start: "2026-12-22T09:00:00Z", status: "error" },
  ];

  assert.deepEqual(printerLogSummary(prints, "p1", now), { count30d: 2, lastResult: "good" });
  assert.deepEqual(printerLogSummary(prints, "p2", now), { count30d: 1, lastResult: "error" });
  assert.deepEqual(printerLogSummary(prints, "p3", now), { count30d: 0, lastResult: null });
});
