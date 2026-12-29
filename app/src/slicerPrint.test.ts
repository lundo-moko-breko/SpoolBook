import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  autoMapFilaments,
  evaluateSlicerPrint,
  nextPrintButtonLabel,
  nextQueuedStep,
  queueStatusLabel,
  sentJobToShow,
  timelapseCheckboxState,
} from "./slicerPrint.ts";
import type { Companion, Live, LiveSlot, PrinterWatchInfo, QueuedJob } from "./types.ts";

const basePrinter: Companion = {
  id: "bambu-a1",
  nickname: "A1 Mini",
  brand: "Bambu Lab",
  model: "A1 Mini",
  installed: { nozzles: ["0.4"] },
};

const loadedSlots: LiveSlot[] = [
  { index: 0, unit: "AMS Lite", status: "loaded", material: "PLA", color: "#000000" },
  { index: 1, unit: "AMS Lite", status: "loaded", material: "PLA", color: "#FFFFFF" },
  { index: 2, unit: "AMS Lite", status: "empty" },
  { index: 3, unit: "AMS Lite", status: "loaded", material: "PETG", color: "#FF0000" },
];

function makeLive(overrides: Partial<Live> = {}): Live {
  return {
    online: true,
    state: "idle",
    control: "bambu",
    camera: true,
    thumbnail: false,
    temps: [],
    slots: loadedSlots,
    ...overrides,
  };
}

function makeJob(overrides: Partial<QueuedJob> = {}): QueuedJob {
  return {
    job: "job-1",
    name: "benchy.gcode.3mf",
    print: true,
    from: "OrcaSlicer",
    file: {
      name: "benchy.gcode.3mf",
      size: 1024,
      kind: "gcode.3mf",
      printer: "Bambu Lab A1 Mini",
      nozzle: 0.4,
      filaments: [{ index: 0, material: "PLA", color: "#050505", grams: 12 }],
    },
    ...overrides,
  };
}

describe("timelapseCheckboxState", () => {
  const onInfo: PrinterWatchInfo = {
    watching_on: true,
    printer_watch_on: true,
    timelapse_default: true,
    has_camera: true,
    has_light: true,
  };

  it("enables checkbox with no hint when watching is on and printer has camera", () => {
    const st = timelapseCheckboxState(true, onInfo, false);
    assert.equal(st.enabled, true);
    assert.equal(st.hint, undefined);
  });

  it("keeps checkbox selectable with accurate hint when camera watching is off", () => {
    const st = timelapseCheckboxState(true, { ...onInfo, watching_on: false, printer_watch_on: false }, false);
    assert.equal(st.enabled, true);
    assert.equal(st.hint, "Camera watching is off: SpoolBook won't record");
  });

  it("keeps checkbox selectable with accurate hint when per-printer watching is off", () => {
    const st = timelapseCheckboxState(true, { ...onInfo, watching_on: true, printer_watch_on: false }, false);
    assert.equal(st.enabled, true);
    assert.equal(st.hint, "Camera watching is off for this printer: SpoolBook won't record");
  });

  it("keeps checkbox selectable with accurate hint when slicer check fails", () => {
    const st = timelapseCheckboxState(true, null, true);
    assert.equal(st.enabled, true);
    assert.equal(st.hint, "Couldn't check from the slicer");
  });

  it("disables checkbox with accurate hint when printer has no camera", () => {
    const st = timelapseCheckboxState(false, { ...onInfo, has_camera: false, online: true }, false);
    assert.equal(st.enabled, false);
    assert.equal(st.hint, "This printer has no camera");
  });

  it("reports missing access code instead of no camera on desktop and Hub", () => {
    const desktop = timelapseCheckboxState(
      false,
      { ...onInfo, has_camera: false, online: false, needs: "needs_access_code" },
      false,
      { nickname: "Desk A1", inHub: false },
    );
    assert.equal(desktop.enabled, false);
    assert.equal(desktop.hint, "Desk A1 needs its access code on this computer");

    const hub = timelapseCheckboxState(
      false,
      { ...onInfo, has_camera: false, online: false, needs: "needs_access_code" },
      false,
      { nickname: "Desk A1", inHub: true },
    );
    assert.equal(hub.enabled, false);
    assert.equal(hub.hint, "Desk A1 needs its access code on the Hub's computer");
  });

  it("reports Not connected instead of no camera when printer is offline", () => {
    const st = timelapseCheckboxState(
      false,
      { ...onInfo, has_camera: false, online: false },
      false,
      { online: false, nickname: "Desk A1" },
    );
    assert.equal(st.enabled, false);
    assert.equal(st.hint, "Not connected");
  });
});

describe("evaluateSlicerPrint", () => {
  it("opens sheet with Start print focused for print=true + idle + exact mapping in default ask mode", () => {
    const res = evaluateSlicerPrint({
      job: makeJob(),
      live: makeLive(),
      printer: basePrinter,
      mode: "ask",
    });
    assert.equal(res.action, "open_sheet");
    assert.equal(res.focusStart, true);
    assert.equal(res.reason, undefined);
    assert.deepEqual(res.map, { 0: 0 });
  });

  it("auto-starts for print=true + idle + exact mapping in auto mode", () => {
    const res = evaluateSlicerPrint({
      job: makeJob(),
      live: makeLive(),
      printer: basePrinter,
      mode: "auto",
    });
    assert.equal(res.action, "auto_start");
    assert.deepEqual(res.map, { 0: 0 });
  });

  it("auto-starts after complete when camera plate_watch says clear", () => {
    const res = evaluateSlicerPrint({
      job: makeJob(),
      live: makeLive({
        state: "complete",
        plate_watch: {
          state: "clear",
          ended_at: "2026-12-23T09:55:00Z",
          checked_at: "2026-12-23T10:00:00Z",
          cleared_at: "2026-12-23T10:00:00Z",
          finished_picture: null,
        },
      }),
      printer: basePrinter,
      mode: "auto",
    });
    assert.equal(res.action, "auto_start");
  });

  it("never auto-starts on a print that is over only because time passed", () => {
    const start = (cleared: boolean) =>
      evaluateSlicerPrint({ job: makeJob(), live: makeLive({ ended: { state: "complete", at: "2026-12-23T09:00:00Z", over: true, cleared } }), printer: basePrinter, mode: "auto" });
    assert.equal(start(false).action, "open_sheet");
    assert.equal(start(false).reason, "The plate may not be clear");
    assert.equal(start(true).action, "auto_start");
  });

  it("opens sheet with reason when plate may not be clear", () => {
    const res = evaluateSlicerPrint({
      job: makeJob(),
      live: makeLive({ state: "complete" }),
      printer: basePrinter,
      mode: "auto",
    });
    assert.equal(res.action, "open_sheet");
    assert.equal(res.focusStart, false);
    assert.equal(res.reason, "The plate may not be clear");
  });

  it("opens sheet with reason when required slot is empty", () => {
    const res = evaluateSlicerPrint({
      job: makeJob({
        file: {
          name: "multi.gcode.3mf",
          size: 2048,
          kind: "gcode.3mf",
          printer: "Bambu Lab A1 Mini",
          nozzle: 0.4,
          filaments: [{ index: 2, material: "ABS", color: "#00FF00" }],
        },
      }),
      live: makeLive(),
      printer: basePrinter,
      mode: "auto",
    });
    assert.equal(res.action, "open_sheet");
    assert.equal(res.focusStart, false);
    assert.equal(res.reason, "Slot 3 is empty");
  });

  it("opens sheet with reason when mapping is ambiguous", () => {
    const dupSlots: LiveSlot[] = [
      { index: 0, unit: "AMS Lite", status: "empty" },
      { index: 1, unit: "AMS Lite", status: "loaded", material: "PLA", color: "#000000" },
      { index: 2, unit: "AMS Lite", status: "loaded", material: "PLA", color: "#101010" },
    ];
    const res = evaluateSlicerPrint({
      job: makeJob(),
      live: makeLive({ slots: dupSlots }),
      printer: basePrinter,
      mode: "auto",
    });
    assert.equal(res.action, "open_sheet");
    assert.equal(res.focusStart, false);
    assert.match(res.reason ?? "", /More than one slot matches/);
  });

  it("opens sheet without focusStart for Upload-only (print=false)", () => {
    const res = evaluateSlicerPrint({
      job: makeJob({ print: false }),
      live: makeLive(),
      printer: basePrinter,
      mode: "auto",
    });
    assert.equal(res.action, "open_sheet");
    assert.equal(res.focusStart, false);
    assert.equal(res.reason, undefined);
  });
});

describe("sentJobToShow", () => {
  const a = makeJob({ job: "a" });
  const b = makeJob({ job: "b" });

  it("shows a file that was already waiting when the page opened, once", () => {
    assert.deepEqual(sentJobToShow([a, b], null, new Set(["a"])), { job: b, justOpened: true });
    assert.equal(sentJobToShow([a, b], null, new Set(["a", "b"])), undefined);
  });

  it("shows a file that arrives while the page is open, and only then", () => {
    assert.deepEqual(sentJobToShow([a, b], new Set(["a"]), new Set()), { job: b, justOpened: false });
    assert.equal(sentJobToShow([a, b], new Set(["a", "b"]), new Set()), undefined);
  });

  it("leaves a file alone once its card was filled in", () => {
    const done = makeJob({ job: "c", choices: {} as unknown as QueuedJob["choices"] });
    assert.equal(sentJobToShow([done], null, new Set()), undefined);
  });
});

describe("queueStatusLabel and nextPrintButtonLabel", () => {
  const choices = (slot: number): QueuedJob["choices"] => ({
    name: "Set up",
    plan: [],
    args: { map: [{ paint_index: 0, slot, paint_color: "#000000", slot_color: "#000000", material: "PLA" }] },
  } as unknown as QueuedJob["choices"]);

  it("shows the card for a print nobody set up, even when every filament matches", () => {
    assert.equal(autoMapFilaments(makeJob().file.filaments, loadedSlots).exact, true);
    assert.equal(queueStatusLabel(makeJob(), loadedSlots), "not set up");
    assert.deepEqual(nextQueuedStep(makeJob(), makeLive({ slots: loadedSlots }), basePrinter), {
      action: "open_sheet",
      focusStart: true,
      reason: undefined,
    });
  });

  it("starts a print whose card was filled in, unless its slot is empty now", () => {
    const live = makeLive({ slots: loadedSlots });
    const ready = makeJob({ choices: choices(loadedSlots[0].index) });
    assert.equal(queueStatusLabel(ready, loadedSlots), "ready");
    assert.deepEqual(nextQueuedStep(ready, live, basePrinter), { action: "start" });
    const gone = makeJob({ choices: choices(9) });
    assert.equal(queueStatusLabel(gone, loadedSlots), "needs slots");
    assert.deepEqual(nextQueuedStep(gone, live, basePrinter), { action: "open_sheet", focusStart: false, reason: "Slot 10 is empty" });
  });

  it("gives the reason when automatic mapping is incomplete", () => {
    const job = makeJob({
      file: {
        name: "tpu.gcode.3mf",
        size: 100,
        kind: "gcode.3mf",
        filaments: [{ index: 2, material: "TPU", color: "#00FF00" }],
      },
    });
    const step = nextQueuedStep(job, makeLive({ slots: loadedSlots }), basePrinter);
    assert.ok(step.action === "open_sheet" && !step.focusStart && step.reason);
  });

  it("uses Start next when plate_watch confirms plate is clear after complete", () => {
    assert.equal(
      nextPrintButtonLabel({ queueBusy: false, state: "complete", plateWatchState: "clear", hasReadyNext: true }),
      "Start next",
    );
    assert.equal(
      nextPrintButtonLabel({ queueBusy: false, state: "complete", plateWatchState: "objects", hasReadyNext: true }),
      "Plate cleared, start next",
    );
    assert.equal(
      nextPrintButtonLabel({ queueBusy: false, state: "complete", hasReadyNext: true }),
      "Plate cleared, start next",
    );
    assert.equal(
      nextPrintButtonLabel({ queueBusy: false, state: "complete", hasReadyNext: false }),
      "Plate cleared, set up next…",
    );
  });
});
