import assert from "node:assert/strict";
import test from "node:test";
import { blend } from "./mixing/mix.ts";
import { normalizeShares, previewColors } from "./mixing/preview.ts";
import type { ProjectViewFilament } from "./types.ts";

function sampleFilaments(): ProjectViewFilament[] {
  return [
    { index: 1, color: "#00AE42", kind: "PLA", name: "Green", filaments: [1] },
    { index: 2, color: "#FFFFFF", kind: "PLA", name: "White", filaments: [2] },
    { index: 3, color: "#0000FF", kind: "PLA", name: "Blue", filaments: [3] },
    // Intentionally give the mix a file color different from blend() to prove untouched mixes keep file hex.
    { index: 4, color: "#123456", kind: "PLA", name: null, filaments: [1, 2], shares: [0.6, 0.4] },
    { index: 5, color: "#ABCDEF", kind: "PLA", name: null, filaments: [1, 3], shares: [0.5, 0.5], gradient: true },
  ];
}

test("previewColors keeps exact file colors when nothing changes", () => {
  const view = { filaments: sampleFilaments() };
  const res = previewColors(view, {});
  assert.equal(res.colors.get(1), "#00AE42");
  assert.equal(res.colors.get(2), "#FFFFFF");
  assert.equal(res.colors.get(3), "#0000FF");
  assert.equal(res.colors.get(4), "#123456");
  assert.equal(res.colors.get(5), "#ABCDEF");
  assert.equal(res.reblended.size, 0);
  assert.ok(res.gradients.has(5));
  assert.match(res.notes.get(5) ?? "", /gradient/i);
});

test("changing a base filament re-blends only mixes that use it", () => {
  const view = { filaments: sampleFilaments() };
  const res = previewColors(view, { colors: { 2: "#000000" } });
  assert.equal(res.colors.get(2), "#000000");
  assert.equal(res.colors.get(4), blend(["#00AE42", "#000000"], [0.6, 0.4]));
  assert.ok(res.reblended.has(4));
  // Mix 5 only uses 1 and 3, so it stays untouched.
  assert.equal(res.colors.get(5), "#ABCDEF");
  assert.ok(!res.reblended.has(5));
});

test("changing mix shares normalizes shares that do not add up to 1", () => {
  const view = { filaments: sampleFilaments() };
  const res = previewColors(view, { mixes: { 4: { shares: [3, 1] } } });
  assert.equal(res.colors.get(4), blend(["#00AE42", "#FFFFFF"], [0.75, 0.25]));
  assert.ok(res.reblended.has(4));
  assert.match(res.notes.get(4) ?? "", /100%/);
});

test("mix referencing a missing filament keeps file color and notes it", () => {
  const view = {
    filaments: [
      { index: 1, color: "#FF0000", kind: "PLA", name: "Red", filaments: [1] },
      { index: 2, color: "#777777", kind: "PLA", name: null, filaments: [1, 99], shares: [0.5, 0.5] },
    ],
  };
  const res = previewColors(view, { colors: { 1: "#00FF00" } });
  assert.equal(res.colors.get(2), "#777777");
  assert.ok(!res.reblended.has(2));
  assert.match(res.notes.get(2) ?? "", /99/);
});

test("gradient mix uses equal middle blend when a component changes", () => {
  const view = { filaments: sampleFilaments() };
  const res = previewColors(view, { colors: { 3: "#FF0000" } });
  assert.equal(res.colors.get(5), blend(["#00AE42", "#FF0000"], [0.5, 0.5]));
  assert.ok(res.gradients.has(5));
  assert.ok(res.reblended.has(5));
});

test("normalizeShares falls back to equal shares on invalid input", () => {
  assert.deepEqual(normalizeShares([0, 0], 2), { shares: [0.5, 0.5], adjusted: true });
  assert.deepEqual(normalizeShares(undefined, 3), { shares: [1 / 3, 1 / 3, 1 / 3], adjusted: true });
  assert.deepEqual(normalizeShares([0.7, 0.3], 2), { shares: [0.7, 0.3], adjusted: false });
});

import { buildMeshColorBuckets } from "./projectView.ts";
import { comparisonVariants, detectCmykSlots } from "./mixing/preview.ts";
import type { ProjectView } from "./types.ts";

test("detectCmykSlots matches by Lab color distance and flags both black and white", () => {
  const cmybw: Pick<ProjectView, "filaments"> = {
    filaments: [
      { index: 1, color: "#00AEEF", kind: "PLA", name: "Slot A", filaments: [1] },
      { index: 2, color: "#EC008C", kind: "PLA", name: "Slot B", filaments: [2] },
      { index: 3, color: "#FFF200", kind: "PLA", name: "Slot C", filaments: [3] },
      { index: 4, color: "#111111", kind: "PLA", name: "Slot D", filaments: [4] },
      { index: 5, color: "#FFFFFF", kind: "PLA", name: "Slot E", filaments: [5] },
    ],
  };
  const found = detectCmykSlots(cmybw);
  assert.ok(found);
  assert.equal(found.cyan, 1);
  assert.equal(found.magenta, 2);
  assert.equal(found.yellow, 3);
  assert.equal(found.hasBlack, true);
  assert.equal(found.hasWhite, true);
  assert.equal(found.needsChoice, true);

  const vars = comparisonVariants(cmybw, 5);
  assert.deepEqual(vars.map((v) => v.label), ["As in the file", "White", "Black", "Gray"]);
  assert.equal(vars[1].result.colors.get(5), "#FFFFFF");
  assert.equal(vars[2].result.colors.get(5), "#1A1A1A");
  assert.equal(vars[3].result.colors.get(5), "#808080");
});

test("detectCmykSlots returns null when fewer than four base filaments or missing CMY", () => {
  assert.equal(
    detectCmykSlots({
      filaments: [
        { index: 1, color: "#FF0000", kind: "PLA", name: "Red", filaments: [1] },
        { index: 2, color: "#00FF00", kind: "PLA", name: "Green", filaments: [2] },
        { index: 3, color: "#0000FF", kind: "PLA", name: "Blue", filaments: [3] },
        { index: 4, color: "#FFFFFF", kind: "PLA", name: "White", filaments: [4] },
      ],
    }),
    null,
  );
});

test("buildMeshColorBuckets separates distinct filament numbers even when hex colors match", () => {
  const view: ProjectView = {
    bed: { width: 200, depth: 200, origin: [0, 0], shape: [] },
    plates: [{ index: 1, name: null, offset: [0, 0] }],
    objects: [],
    filaments: [
      { index: 1, color: "#FFFFFF", kind: "PLA", name: "White A", filaments: [1] },
      { index: 2, color: "#FFFFFF", kind: "PLA", name: "White B", filaments: [2] },
    ],
    slicer: "orcaslicer",
    thinned: false,
  };
  const floats = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0]);
  const buckets = buildMeshColorBuckets(floats, "#FFFFFF", new Uint8Array([1, 2]), view, 1);
  assert.equal(buckets.length, 2);
  assert.deepEqual(buckets.map((b) => b.filament).sort((a, b) => a - b), [1, 2]);
});
