import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  activeElapsedMs,
  completionTimestampMs,
  computeDemoSnapshot,
  pauseDemoJob,
  resumeDemoJob,
  settleDemoSpool,
  stopDemoJob,
  type DemoPrintJob,
} from "./demoPrinter.pure.ts";
import { createDemoBackend } from "./backend.ts";

function makeJob(overrides: Partial<DemoPrintJob> = {}): DemoPrintJob {
  return {
    id: "maple",
    printId: "test-print-1",
    modelId: "cable-clip",
    file: "Desk_Cable_Clip.gcode",
    color: "#2E7D4F",
    material: "PLA",
    slotIndex: 0,
    spoolId: "sp-forest-1",
    startMs: 1_000_000,
    pauses: [],
    heatingMs: 15_000,
    durationMs: 120_000,
    totalLayers: 16,
    totalGrams: 20,
    nozzleTarget: 210,
    bedTarget: 60,
    ...overrides,
  };
}

test("demoPrinter: heating -> printing -> complete transitions", () => {
  const job = makeJob();

  // At t=0: heating
  const s0 = computeDemoSnapshot(job, job.startMs);
  assert.equal(s0.phase, "heating");
  assert.equal(s0.liveState, "printing");
  assert.equal(s0.progress, 0);
  assert.equal(s0.layer, 0);
  assert.equal(s0.usedG, 0);

  // Mid-heating (7.5s)
  const sHeat = computeDemoSnapshot(job, job.startMs + 7_500);
  assert.equal(sHeat.phase, "heating");
  assert.ok(sHeat.nozzleActual > 100 && sHeat.nozzleActual < 210);
  assert.equal(sHeat.remainingS, 113);

  // Halfway through printing: 15s heating + 52.5s printing = 67.5s
  const sMid = computeDemoSnapshot(job, job.startMs + 67_500);
  assert.equal(sMid.phase, "printing");
  assert.equal(sMid.liveState, "printing");
  assert.ok(Math.abs(sMid.progress - 0.5) < 0.001);
  assert.equal(sMid.usedG, 10);
  assert.equal(sMid.shareUsed, 0.5);
  assert.ok(sMid.layer >= 8 && sMid.layer <= 9);

  // Finished at 120s
  const sDone = computeDemoSnapshot(job, job.startMs + 120_000);
  assert.equal(sDone.phase, "complete");
  assert.equal(sDone.liveState, "complete");
  assert.equal(sDone.progress, 1);
  assert.equal(sDone.layer, 16);
  assert.equal(sDone.usedG, 20);
  assert.equal(sDone.shareUsed, 1);
  assert.equal(sDone.remainingS, 0);
  assert.equal(sDone.finishedAtMs, job.startMs + 120_000);
});

test("demoPrinter: pause and resume shift completion time without losing progress", () => {
  let job = makeJob();
  // Print until t=40s (15s heating + 25s printing), then pause for 30s
  const beforePause = computeDemoSnapshot(job, job.startMs + 40_000);
  job = pauseDemoJob(job, job.startMs + 40_000);

  const duringPause = computeDemoSnapshot(job, job.startMs + 60_000);
  assert.equal(duringPause.phase, "paused");
  assert.equal(duringPause.liveState, "paused");
  assert.equal(duringPause.progress, beforePause.progress);
  assert.equal(completionTimestampMs(job), Number.POSITIVE_INFINITY);

  // Resume at t=70s (30s pause)
  job = resumeDemoJob(job, job.startMs + 70_000);
  assert.equal(completionTimestampMs(job), job.startMs + 150_000);

  const rightAfterResume = computeDemoSnapshot(job, job.startMs + 70_000);
  assert.equal(rightAfterResume.phase, "printing");
  assert.equal(rightAfterResume.progress, beforePause.progress);

  // Not done at 120s wall time (only 90s active)
  const at120 = computeDemoSnapshot(job, job.startMs + 120_000);
  assert.equal(at120.phase, "printing");
  assert.equal(activeElapsedMs(job, job.startMs + 120_000), 90_000);

  // Complete at 150s wall time (120s active)
  const at150 = computeDemoSnapshot(job, job.startMs + 150_000);
  assert.equal(at150.phase, "complete");
  assert.equal(at150.finishedAtMs, job.startMs + 150_000);
});

test("demoPrinter: stop halfway freezes partial usage and cools down", () => {
  let job = makeJob();
  // Stop at 67.5s (50% of printing phase)
  job = stopDemoJob(job, job.startMs + 67_500);

  const atStop = computeDemoSnapshot(job, job.startMs + 67_500);
  assert.equal(atStop.phase, "cancelled");
  assert.equal(atStop.liveState, "cancelled");
  assert.ok(Math.abs(atStop.shareUsed - 0.5) < 0.001);
  assert.equal(atStop.usedG, 10);
  assert.equal(atStop.nozzleTarget, 0);

  // Time passes after stop: usage stays frozen and nozzle cools
  const later = computeDemoSnapshot(job, job.startMs + 127_500);
  assert.equal(later.phase, "cancelled");
  assert.equal(later.usedG, 10);
  assert.ok(later.nozzleActual < atStop.nozzleActual);
});

test("demoPrinter: background time gap jumps cleanly to complete", () => {
  const job = makeJob();
  // Jump straight from start to 3 minutes later (no intermediate ticks)
  const s = computeDemoSnapshot(job, job.startMs + 180_000);
  assert.equal(s.phase, "complete");
  assert.equal(s.progress, 1);
  assert.equal(s.layer, 16);
  assert.equal(s.usedG, 20);
  assert.equal(s.finishedAtMs, job.startMs + 120_000);
  // 60s of cooling after completion -> back to ambient 24C
  assert.equal(s.nozzleActual, 24);
});

test("settleDemoSpool: deducts once and never goes below zero", () => {
  const first = settleDemoSpool(500, 1000, 24.5, false);
  assert.deepEqual(first, { nextRemainingG: 475.5, deductedG: 24.5 });

  const duplicate = settleDemoSpool(475.5, 1000, 24.5, true);
  assert.deepEqual(duplicate, { nextRemainingG: 475.5, deductedG: 0 });

  const clamped = settleDemoSpool(10, 1000, 25, false);
  assert.deepEqual(clamped, { nextRemainingG: 0, deductedG: 10 });
});

test("demoBackend: completes print, deducts spool grams exactly once, logs print and picture", () => {
  let now = 2_000_000;
  const backend = createDemoBackend({ now: () => now });

  const spoolsBefore = backend.listRecords<{ id: string; remaining_g?: number }>("spool").records;
  const forestBefore = spoolsBefore.find((s) => s.record.id === "sp-forest-1")?.record.remaining_g;
  assert.equal(typeof forestBefore, "number");

  const printId = "demo-test-complete";
  backend.printerPrintStart({
    id: "maple",
    path: "cable-clip",
    map: [{ paint_index: 0, slot: 0, paint_color: "#2E7D4F", slot_color: "#2E7D4F", material: "PLA" }],
    print_id: printId,
  });

  // Jump past completion (120s + 5s)
  now += 125_000;

  // Poll multiple times to confirm idempotent settlement
  backend.printersLive();
  backend.printersLive();
  const spoolsAfter1 = backend.listRecords<{ id: string; remaining_g?: number }>("spool").records;
  const spoolsAfter2 = backend.listRecords<{ id: string; remaining_g?: number }>("spool").records;

  const forestAfter1 = spoolsAfter1.find((s) => s.record.id === "sp-forest-1")?.record.remaining_g;
  const forestAfter2 = spoolsAfter2.find((s) => s.record.id === "sp-forest-1")?.record.remaining_g;
  assert.equal(forestAfter1, forestAfter2);
  assert.equal(Math.round(((forestBefore as number) - (forestAfter1 as number)) * 10) / 10, 18.4);

  const prints = backend.listRecords<{ id: string; status: string; used_g?: number }>("print").records;
  const matches = prints.filter((p) => p.record.id === printId);
  assert.equal(matches.length, 1, "completed print should have exactly 1 row in print log");
  const rec = matches[0].record;
  assert.equal(rec.status, "completed");
  assert.equal(rec.used_g, 18.4);

  const pics = backend.mediaForPrint(printId);
  assert.equal(pics.length, 1);
  assert.equal(pics[0].status, "finished");
  assert.ok(
    pics[0].path?.includes(`/${new Date(now - 5_000).getUTCFullYear()}/`),
    "finished media path should use dynamic UTC year",
  );
});

test("demoBackend: stop halfway deducts partial share once and records cancelled", () => {
  let now = 3_000_000;
  const backend = createDemoBackend({ now: () => now });

  const spoolsBefore = backend.listRecords<{ id: string; remaining_g?: number }>("spool").records;
  const forestBefore = spoolsBefore.find((s) => s.record.id === "sp-forest-1")?.record.remaining_g as number;

  const printId = "demo-test-stop";
  backend.printerPrintStart({
    id: "maple",
    path: "cable-clip",
    map: [{ paint_index: 0, slot: 0, paint_color: "#2E7D4F", slot_color: "#2E7D4F", material: "PLA" }],
    print_id: printId,
  });

  // 15s heating + 52.5s printing = 50% of 18.4g = 9.2g
  now += 67_500;
  assert.equal(backend.printerJob("maple", "stop"), true);

  // Poll repeatedly and advance clock further
  now += 60_000;
  backend.printersLive();
  const spoolsAfter = backend.listRecords<{ id: string; remaining_g?: number }>("spool").records;
  const forestAfter = spoolsAfter.find((s) => s.record.id === "sp-forest-1")?.record.remaining_g as number;
  assert.equal(Math.round((forestBefore - forestAfter) * 10) / 10, 9.2);

  const prints = backend.listRecords<{ id: string; status: string; used_g?: number }>("print").records;
  const matches = prints.filter((p) => p.record.id === printId);
  assert.equal(matches.length, 1, "cancelled print should have exactly 1 row in print log");
  const rec = matches[0].record;
  assert.equal(rec.status, "cancelled");
  assert.equal(rec.used_g, 9.2);

  const pics = backend.mediaForPrint(printId);
  assert.equal(pics.length, 1);
  assert.equal(pics[0].status, "cancelled");
});

test("demoBackend: printerPrintInfo returns MapleWorks Loom 256 and nozzle 0.4", () => {
  const backend = createDemoBackend();
  const info = backend.printerPrintInfo("cable-clip");
  assert.equal(info.printer, "MapleWorks Loom 256");
  assert.equal(info.nozzle, 0.4);
});

test("demoBackend: every demo spool id ends with a number", () => {
  const backend = createDemoBackend();
  const spools = backend.listRecords<{ id: string }>("spool").records;
  assert.ok(spools.length > 0);
  for (const s of spools) {
    assert.match(s.record.id, /-\d+$/, `demo spool id "${s.record.id}" should end with -<number>`);
  }
});

test("demoBackend: snapshot media path uses dynamic UTC year", () => {
  const takenAt = Date.UTC(2031, 4, 10, 12, 0, 0);
  const backend = createDemoBackend({ now: () => takenAt });
  const pic = backend.mediaSnapshot("maple");
  assert.ok(pic.path?.includes("/2031/"), `expected /2031/ in snapshot path, got ${pic.path}`);
});

test("demoBackend: printerHistory excludes running prints", () => {
  const backend = createDemoBackend();
  const history = backend.printerHistory("birch");
  assert.ok(
    history.every((j) => j.status !== "printing" ),
    `expected no running prints in printerHistory, got ${JSON.stringify(history.map((j) => ({ file: j.file, status: j.status })))}`,
  );
  assert.equal(
    history.some((j) => j.file === "Ribbed_Herb_Planter_PETG.gcode"),
    false,
    "Birch's active print should not appear in Recent prints history",
  );
});

test("normal build isolation: app/dist contains zero demo strings", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const distDir = join(here, "..", "..", "dist");
  if (!existsSync(distDir)) {
    // Only assert when app/dist has been built.
    return;
  }
  const forbidden = [
    "SpoolBook Demo",
    "Maker Workshop",
    "Ribbed_Herb_Planter",
    "Nordic Filament",
    "pinespool-pla",
    "PineSpool",
    "MapleWorks",
    "demoPrinter",
    "Leave the demo",
  ];
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) out.push(...walk(full));
      else if (/\.(html|js|css)$/.test(entry)) out.push(full);
    }
    return out;
  };
  for (const file of walk(distDir)) {
    const text = readFileSync(file, "utf8");
    for (const needle of forbidden) {
      assert.equal(
        text.includes(needle),
        false,
        `normal build file ${file} must not contain demo string "${needle}"`,
      );
    }
  }
});

test("normal build isolation: app/dist has no demo printer images", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const printersDir = join(here, "..", "..", "dist", "printers");
  if (!existsSync(printersDir)) {
    return;
  }
  for (const name of readdirSync(printersDir)) {
    assert.equal(
      name.startsWith("demo-"),
      false,
      `normal build printers dir must not include demo image "${name}"`,
    );
  }
});

test("demo build sanitization: app/dist-demo contains zero personal paths or hostnames", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const distDemoDir = join(here, "..", "..", "dist-demo");
  if (!existsSync(distDemoDir)) {
    // Only assert when app/dist-demo has been built.
    return;
  }
  const forbidden = [
    "/Volumes/",
    "studio-mac",
  ];
  const userHomePathRe = /\/Users\/(?!you\b)[A-Za-z0-9._-]+/;
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) out.push(...walk(full));
      else if (/\.(html|js|css)$/.test(entry)) out.push(full);
    }
    return out;
  };
  for (const file of walk(distDemoDir)) {
    const text = readFileSync(file, "utf8");
    for (const needle of forbidden) {
      assert.equal(
        text.includes(needle),
        false,
        `demo build file ${file} must not contain preview string "${needle}"`,
      );
    }
    const homeMatch = text.match(userHomePathRe);
    assert.equal(
      homeMatch,
      null,
      `demo build file ${file} must not contain a real /Users/ path (found "${homeMatch?.[0]}")`,
    );
  }
});

test("demoBackend: nested locations, 12 spools, and 2 label sheets agree everywhere", () => {
  const backend = createDemoBackend();
  const places = backend.listRecords<{ id: string; in?: string; default?: boolean }>("place").records.map((r) => r.record);
  const spools = backend.listRecords<{ id: string; location?: { place?: string; companion?: string; slot?: number } }>("spool").records.map((r) => r.record);
  const filaments = backend.listRecords<{ id: string; reagent_id: string; colors: Array<{ name: string; spools: number }> }>("stash_filament").records.map((r) => r.record);
  const labels = backend.listRecords<{ id: string; target?: { kind: string; id: string } }>("label").records.map((r) => r.record);
  const settings = backend.listRecords<{ id: string; sheets?: Array<{ id: string; codes: string[] }> }>("setting").records.map((r) => r.record);

  assert.equal(places.length, 6);
  const placeIds = new Set(places.map((p) => p.id));
  for (const place of places) {
    if (place.in) assert.ok(placeIds.has(place.in), `missing parent ${place.in}`);
  }
  assert.equal(places.filter((p) => p.default).length, 1);

  assert.equal(spools.length, 12);
  const inPrinters = spools.filter((s) => !!s.location?.companion);
  const inPlaces = spools.filter((s) => !s.location?.companion && !!s.location?.place);
  assert.equal(inPrinters.length, 5);
  assert.equal(inPlaces.length, 7);
  for (const sp of inPlaces) {
    assert.ok(placeIds.has(sp.location!.place!), `spool ${sp.id} references unknown place ${sp.location?.place}`);
  }
  for (const fil of filaments) {
    assert.equal(fil.id, fil.reagent_id, "or the app doesn't see it as owned");
    for (const c of fil.colors) {
      assert.equal(c.spools, 0, `filament ${fil.id}/${c.name} should derive spool counts from spool records`);
    }
  }

  const labelSettings = settings.find((s) => s.id === "labels");
  assert.equal(labelSettings?.sheets?.length, 2);
  assert.equal(labels.length, 12);
  const spoolIds = new Set(spools.map((s) => s.id));
  const labelById = new Map(labels.map((l) => [l.id, l]));
  const sheet1 = labelSettings!.sheets!.find((s) => s.id === "s-demo-spools")!;
  const sheet2 = labelSettings!.sheets!.find((s) => s.id === "s-demo-places")!;
  const sheet1Labels = sheet1.codes.map((c) => labelById.get(c)!);
  const sheet2Labels = sheet2.codes.map((c) => labelById.get(c)!);
  assert.equal(sheet1Labels.filter((l) => l.target?.kind === "spool" && spoolIds.has(l.target.id)).length, 5);
  assert.equal(sheet1Labels.filter((l) => !l.target).length, 3);
  assert.equal(sheet2Labels.filter((l) => l.target?.kind === "place" && placeIds.has(l.target.id)).length, 4);
});
