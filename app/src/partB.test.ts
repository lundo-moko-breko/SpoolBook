import assert from "node:assert/strict";
import test from "node:test";
import {
  THUMB_SIZES,
  clampThumbSize,
  collectArtifactStems,
  computeSingleRowCapacity,
  groupMediaByModel,
  mediaStatusLabel,
  normalizeFileStem,
  printMatchesArtifact,
  readThumbSize,
  sortPrintPictures,
  sortReadyToPrint,
  visibleReadyToPrint,
  writeThumbSize,
} from "./partB.pure.ts";

test("normalizeFileStem strips folders and stacked 3D print extensions", () => {
  assert.equal(normalizeFileStem("/models/Bench_v2.gcode.3mf"), "bench v2");
  assert.equal(normalizeFileStem("C:\\Slices\\dragon-head.bgcode"), "dragon head");
  assert.equal(normalizeFileStem("gear_12t.stl"), "gear 12t");
  assert.equal(normalizeFileStem(""), "");
});

test("printMatchesArtifact matches by model_id, linkedPrintIds, or filename", () => {
  const artifact = {
    id: "art-1",
    title: "Cool Benchy",
    folder: "benchy",
    source: { original_name: "benchy_v2.3mf" },
    files: [{ path: "plates/plate_1.stl" }],
  };
  const stems = collectArtifactStems(artifact);
  const linked = new Set(["p-linked"]);

  assert.equal(printMatchesArtifact({ id: "p1", model_id: "art-1" }, artifact, linked, stems), true);
  assert.equal(printMatchesArtifact({ id: "p-linked", job: { name: "unrelated.gcode" } }, artifact, linked, stems), true);
  assert.equal(printMatchesArtifact({ id: "p2", job: { name: "benchy_v2.gcode.3mf" } }, artifact, linked, stems), true);
  assert.equal(printMatchesArtifact({ id: "p3", job: { name: "plate_1.bgcode" } }, artifact, linked, stems), true);
  assert.equal(printMatchesArtifact({ id: "p4", job: { name: "completely_different.3mf" } }, artifact, linked, stems), false);
});

test("groupMediaByModel groups by model_id, then filename, then Other (last)", () => {
  const items = [
    { id: "1", model_id: "m1", taken_at: "2026-12-20T10:00:00Z" },
    { id: "2", model_id: "m1", taken_at: "2026-12-22T10:00:00Z" },
    { id: "3", job_name: "vase_mode.gcode.3mf", taken_at: "2026-12-21T10:00:00Z" },
    { id: "4", job_name: "vase-mode.3mf", taken_at: "2026-12-21T12:00:00Z" },
    { id: "5", taken_at: "2026-12-23T10:00:00Z" },
  ];
  const groups = groupMediaByModel(items, { m1: "Dragon Bust" });
  assert.equal(groups.length, 3);
  assert.equal(groups[0].kind, "model");
  assert.equal(groups[0].title, "Dragon Bust");
  assert.equal(groups[0].newest.id, "2");
  assert.equal(groups[0].count, 2);

  assert.equal(groups[1].kind, "file");
  assert.equal(groups[1].newest.id, "4");
  assert.equal(groups[1].count, 2);

  // "Other" always sorts last even if it has a newer timestamp
  assert.equal(groups[2].kind, "other");
  assert.equal(groups[2].title, "Other");
  assert.equal(groups[2].count, 1);
});

test("sortPrintPictures places favourites first then newest first", () => {
  const sorted = sortPrintPictures([
    { id: "old", favorite: false, taken_at: "2026-12-01T00:00:00Z" },
    { id: "new", favorite: false, taken_at: "2026-12-20T00:00:00Z" },
    { id: "fav-old", favorite: true, taken_at: "2026-12-02T00:00:00Z" },
    { id: "fav-new", favorite: true, taken_at: "2026-12-15T00:00:00Z" },
  ]);
  assert.deepEqual(
    sorted.map((x) => x.id),
    ["fav-new", "fav-old", "new", "old"],
  );
});

test("computeSingleRowCapacity returns 2 on phone and scales down with larger thumbnails", () => {
  assert.equal(computeSingleRowCapacity(360, 180, 10, true), 2);
  assert.equal(computeSingleRowCapacity(800, 180, 10, false), 4);
  assert.equal(computeSingleRowCapacity(800, 280, 10, false), 2);
  assert.equal(computeSingleRowCapacity(150, 280, 10, false), 1);
});

test("sortReadyToPrint puts just-sliced & current before Older revision and caps to 3", () => {
  const files = [
    { path: "old-newest.3mf", stale: true, modified: 500 },
    { path: "cur-1.3mf", stale: false, modified: 100 },
    { path: "cur-2.3mf", stale: false, modified: 200 },
    { path: "cur-3.3mf", stale: false, modified: 300 },
    { path: "fresh.3mf", stale: false, modified: 50, justSliced: true },
  ];
  const sorted = sortReadyToPrint(files);
  assert.deepEqual(
    sorted.map((f) => f.path),
    ["fresh.3mf", "cur-3.3mf", "cur-2.3mf", "cur-1.3mf", "old-newest.3mf"],
  );
  const collapsed = visibleReadyToPrint(files, false, 3);
  assert.deepEqual(
    collapsed.visible.map((f) => f.path),
    ["fresh.3mf", "cur-3.3mf", "cur-2.3mf"],
  );
  assert.equal(collapsed.hidden.length, 2);
  const expanded = visibleReadyToPrint(files, true, 3);
  assert.equal(expanded.visible.length, 5);
  assert.equal(expanded.hidden.length, 0);
});

test("thumb size storage clamps and persists", () => {
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };
  assert.equal(readThumbSize(THUMB_SIZES.media, storage), THUMB_SIZES.media.defaultSize);
  assert.equal(writeThumbSize(THUMB_SIZES.media, 999, storage), THUMB_SIZES.media.max);
  assert.equal(readThumbSize(THUMB_SIZES.media, storage), THUMB_SIZES.media.max);
  assert.equal(clampThumbSize(10, THUMB_SIZES.vaultList), THUMB_SIZES.vaultList.min);
});

test("mediaStatusLabel maps stopped and recording cleanly", () => {
  assert.equal(mediaStatusLabel("stopped"), "Stopped early");
  assert.equal(mediaStatusLabel("recording"), "Recording");
  assert.equal(mediaStatusLabel("completed"), "Finished");
});
