import test from "node:test";
import assert from "node:assert/strict";
import { deltaE2000, hexToLab } from "./mixing/lab.ts";
import { blend, mixRoom, mixSupport, mixTwo, placeMixes, usedWithMixes } from "./mixing/mix.ts";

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
  const r = placeMixes(info, [4, 2, 1, 3, 3], colors, true, 28);
  assert.deepEqual(r.remap, [4, 2, 1, 5, 3]);
  assert.deepEqual(r.placed.map((p) => [p.from, p.number, p.components, p.gradient]), [[4, 5, [4, 1], true]]);
  assert.equal(r.placed[0].color, blend(["#FFFF00", "#FFFFFF"], [0.7, 0.3]));
});

test("a mix that can't stay one becomes a single filament", () => {
  const same = placeMixes(info, [2, 1, 2, 3, 3], colors, true, 28);
  assert.deepEqual([same.remap[3], same.single, same.placed], [2, [4], []]);
  const old = placeMixes(info, [4, 2, 1, 3, 3], colors, false, 28);
  assert.deepEqual([old.remap[3], old.left], [3, [4]]);
});

test("too many mixes for the slicer share the closest color", () => {
  // Like a real 68-filament project: 5 filaments and every mix of two in 5% steps, all used.
  const slots = ["#0090DA", "#E24585", "#FCE300", "#000000", "#FFFFFF"];
  const mixes = [];
  for (let a = 1; a < 5; a++) for (let b = a + 1; b <= 5; b++) for (const s of [0.2, 0.35, 0.5, 0.55, 0.65, 0.8]) mixes.push({ number: 6 + mixes.length, components: [a, b], shares: [s, 1 - s], gradient: mixes.length === 7 });
  const n = 5 + mixes.length;
  const big = { filaments: Array(n).fill("x"), used: Array(n).fill(true), mixes };
  const to = [1, 2, 3, 4, 5, ...Array(mixes.length).fill(1)];
  const orca = placeMixes(big, to, slots, true, mixRoom({ id: "orcaslicer", version: "2.5.5" }, 5));
  assert.equal(orca.placed.length, 27);
  assert.equal(orca.merged.length, mixes.length - 27);
  assert.ok(orca.remap.every((x) => x >= 1 && x <= 32), "nothing above 32 reaches OrcaSlicer");
  assert.deepEqual(orca.placed.map((p) => p.number), Array.from({ length: 27 }, (_, i) => 6 + i));
  assert.ok(orca.placed.some((p) => p.from === 13), "the one that fades with height stays");
  // Each one that gave way prints in the closest color there is.
  const now = [...slots, ...orca.placed.map((p) => p.color)];
  const fades = new Set(orca.placed.filter((p) => p.gradient).map((p) => p.number));
  for (const m of orca.merged) {
    const mix = mixes[m.from - 6];
    const lab = hexToLab(blend(mix.components.map((c) => slots[c - 1]), mix.shares));
    const near = Math.min(...now.filter((_, i) => !fades.has(i + 1)).map((c) => deltaE2000(lab, hexToLab(c))));
    assert.ok(Math.abs(deltaE2000(lab, hexToLab(m.color)) - near) < 1e-9);
    assert.equal(now[m.number - 1], m.color);
    assert.equal(orca.remap[m.from - 1], m.number);
  }
  const bambu = placeMixes(big, to, slots, true, mixRoom({ id: "bambu-studio", version: "02.09.02.62" }, 5));
  assert.deepEqual([bambu.placed.length, bambu.merged, Math.max(...bambu.remap)], [60, [], 65]);
  assert.equal(placeMixes(big, to, slots, true, 0).placed.length, 0);
});

test("mixes that come out the same share one number", () => {
  // Filaments 1 and 2 share slot 1, so 1+3, 3+2 and 1+2+3 are all the same mix.
  const info = {
    filaments: Array(8).fill("x"),
    used: Array(8).fill(true),
    mixes: [
      { number: 4, components: [1, 3], shares: [0.3, 0.7], gradient: false },
      { number: 5, components: [3, 2], shares: [0.7, 0.3], gradient: false },
      { number: 6, components: [1, 2, 3], shares: [0.1, 0.2, 0.7], gradient: false },
      { number: 7, components: [1, 3], shares: [0.3, 0.7], gradient: true },
      { number: 8, components: [1, 3], shares: [0.5, 0.5], gradient: false },
    ],
  };
  const r = placeMixes(info, [1, 1, 2, 1, 1, 1, 1, 1], ["#0090DA", "#FCE300"], true, 28);
  assert.deepEqual(r.remap, [1, 1, 2, 3, 3, 3, 4, 5]);
  assert.deepEqual(r.same, [{ from: 5, into: 4 }, { from: 6, into: 4 }]);
  assert.deepEqual(r.merged, []);
});

test("knows how many filaments each slicer reads", () => {
  assert.equal(mixRoom({ id: "orcaslicer", version: "2.5.5" }, 4), 28);
  assert.equal(mixRoom({ id: "bambu-studio", version: "02.08.04.61" }, 4), 28);
  assert.equal(mixRoom({ id: "bambu-studio", version: null }, 4), 28);
  assert.equal(mixRoom({ id: "bambu-studio", version: "02.09.02.62" }, 4), 64);
  assert.equal(mixRoom(undefined, 40), 0);
});

test("knows which slicers can mix", () => {
  const v = (id: string, version: string | null) => mixSupport({ id, version });
  assert.deepEqual([v("orcaslicer", "2.5.4"), v("orcaslicer", "2.4.2"), v("orcaslicer", null)], ["yes", "no", "unknown"]);
  assert.deepEqual([v("bambu-studio", "02.08.04.61"), v("bambu-studio", "02.05.02.51"), v("anycubic-slicer-next", "2.0.0.7")], ["yes", "no", "no"]);
});
