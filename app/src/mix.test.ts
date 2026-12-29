import test from "node:test";
import assert from "node:assert/strict";
import { blend, mixSupport, mixTwo, placeMixes, usedWithMixes } from "./mixing/mix.ts";

test("mixes colors as OrcaSlicer's own code does", () => {
  // Expected values printed by OrcaSlicer's FilamentMixerModel.hpp.
  assert.deepEqual(mixTwo([0, 33, 133], [252, 211, 0], 0.5), [47, 141, 56]);
  assert.deepEqual(mixTwo([0, 134, 214], [236, 0, 140], 0.3), [75, 67, 184]);
  assert.deepEqual(mixTwo([255, 255, 255], [0, 0, 0], 0.5), [99, 126, 159]);
  assert.deepEqual(mixTwo([0x12, 0xaa, 0x40], [0xf0, 0x10, 0x10], 0.65), [172, 54, 33]);
  assert.equal(blend(["#FFFF00", "#0086D6"], [0.67, 0.33]), "#79EB2C");
  assert.equal(blend(["#FFFF00"], [1]), "#FFFF00");
});

const info = {
  filaments: ["a", "b", "c", "mix", "mix"],
  used: [false, true, false, true, false],
  mixes: [
    { number: 4, components: [1, 3], shares: [0.7, 0.3], gradient: true },
    { number: 5, components: [1, 2], shares: [0.5, 0.5], gradient: false },
  ],
};
const colors = ["#FFFFFF", "#0086D6", "#EC008C", "#FFFF00"];

test("a used mix follows its filaments and goes after the slots", () => {
  assert.deepEqual(usedWithMixes(info), [true, true, true, true, false]);
  const r = placeMixes(info, [4, 2, 1, 3, 3], colors, true);
  assert.deepEqual(r.remap, [4, 2, 1, 5, 3]);
  assert.deepEqual(r.placed.map((p) => [p.from, p.number, p.components, p.gradient]), [[4, 5, [4, 1], true]]);
  assert.equal(r.placed[0].color, blend(["#FFFF00", "#FFFFFF"], [0.7, 0.3]));
});

test("a mix that can't stay one becomes a single filament", () => {
  const same = placeMixes(info, [2, 1, 2, 3, 3], colors, true);
  assert.deepEqual([same.remap[3], same.single, same.placed], [2, [4], []]);
  const old = placeMixes(info, [4, 2, 1, 3, 3], colors, false);
  assert.deepEqual([old.remap[3], old.left], [3, [4]]);
  // More slots than a painted face can name.
  assert.deepEqual(placeMixes(info, [4, 2, 1, 3, 3], Array(17).fill("#FFFFFF"), true).left, [4]);
});

test("knows which slicers can mix", () => {
  const v = (id: string, version: string | null) => mixSupport({ id, version });
  assert.deepEqual([v("orcaslicer", "2.5.4"), v("orcaslicer", "2.4.2"), v("orcaslicer", null)], ["yes", "no", "unknown"]);
  assert.deepEqual([v("bambu-studio", "02.08.04.61"), v("bambu-studio", "02.05.02.51"), v("anycubic-slicer-next", "2.0.0.7")], ["yes", "no", "no"]);
});
