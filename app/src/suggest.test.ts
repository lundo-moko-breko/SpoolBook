import test from "node:test";
import assert from "node:assert/strict";
import { deltaE2000, hexToLab } from "./mixing/lab.ts";
import { blend } from "./mixing/mix.ts";
import {
  CLEAR_DISTANCE,
  FAR_DISTANCE,
  closestMix,
  eligibleSlots,
  hasMixableSlots,
  suggestMixes,
  type LoadedSlot,
} from "./mixing/suggest.ts";

test("hexToLab matches standard D65 CIE L*a*b* reference values", () => {
  const approx = (a: readonly [number, number, number], b: readonly [number, number, number], tol = 0.05) => {
    assert.ok(Math.abs(a[0] - b[0]) < tol, `L*: got ${a[0]}, want ${b[0]}`);
    assert.ok(Math.abs(a[1] - b[1]) < tol, `a*: got ${a[1]}, want ${b[1]}`);
    assert.ok(Math.abs(a[2] - b[2]) < tol, `b*: got ${a[2]}, want ${b[2]}`);
  };
  approx(hexToLab("#000000"), [0, 0, 0]);
  approx(hexToLab("#FFFFFF"), [100, 0, 0]);
  approx(hexToLab("#FF0000"), [53.23, 80.11, 67.22]);
  approx(hexToLab("#00FF00"), [87.74, -86.18, 83.18]);
  approx(hexToLab("#0000FF"), [32.30, 79.20, -107.86]);
});

test("deltaE2000 matches Sharma, Wu & Dalal (2005) Table 1 test pairs", () => {
  assert.equal(deltaE2000([50, 0, 0], [50, 0, 0]), 0);
  const cases: readonly [readonly [number, number, number], readonly [number, number, number], number, number][] = [
    [[50.0, 2.6772, -79.7751], [50.0, 0.0, -82.7485], 2.0425, 1],
    [[50.0, 3.1571, -77.2803], [50.0, 0.0, -82.7485], 2.8615, 2],
    // Pairs 9-16: hue wrap-around and mean hue boundary cases
    [[50.0, 2.49, -0.001], [50.0, -2.49, 0.0009], 7.1792, 9],
    [[50.0, 2.49, -0.001], [50.0, -2.49, 0.001], 7.1792, 10],
    [[50.0, 2.49, -0.001], [50.0, -2.49, 0.0011], 7.2195, 11],
    [[50.0, 2.49, -0.001], [50.0, -2.49, 0.0012], 7.2195, 12],
    [[50.0, -0.001, 2.49], [50.0, 0.0009, -2.49], 4.8045, 13],
    [[50.0, -0.001, 2.49], [50.0, 0.001, -2.49], 4.8045, 14],
    [[50.0, -0.001, 2.49], [50.0, 0.0011, -2.49], 4.7461, 15],
    [[50.0, 2.5, 0.0], [50.0, 0.0, -2.5], 4.3065, 16],
    [[50.0, 2.5, 0.0], [73.0, 25.0, -18.0], 27.1492, 17],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644, 25],
  ];
  for (const [a, b, expected, pair] of cases) {
    const got = deltaE2000(a, b);
    assert.ok(Math.abs(got - expected) < 0.001, `Pair ${pair}: got ${got}, want ${expected}`);
  }
});

test("filters out missing hex, multicolor, duplicate colors, and incompatible materials", () => {
  const slots: LoadedSlot[] = [
    { slot: 4, name: "Sunset Rainbow", material: "PLA", hex: "#E05533", colorName: "Sunset Rainbow" },
    { slot: 2, name: "Cobalt PLA Matte", material: "PLA Matte", hex: "#0055CC" },
    { slot: 3, name: "Cobalt Duplicate", material: "PLA+", hex: "#0055cc" },
    { slot: 5, name: "Mystery Spool", material: "PLA", hex: "" },
    { slot: 6, name: "Dual Silk", material: "PLA", hex: "#AA00BB", hexes: ["#AA00BB", "#00CCAA"] },
    { slot: 1, name: "Marigold PETG", material: "PETG", hex: "#F2B705" },
    { slot: 7, name: "Crimson PLA", material: "PLA Basic", hex: "#C82829" },
  ];

  const eligible = eligibleSlots(slots);
  // Sorted by slot number: slot 1 (PETG), slot 2 (PLA), slot 7 (PLA).
  assert.deepEqual(
    eligible.map((s) => [s.slot, s.material, s.hex]),
    [
      [1, "PETG", "#F2B705"],
      [2, "PLA", "#0055CC"],
      [7, "PLA", "#C82829"],
    ],
  );

  // Only PLA has 2 eligible slots (2 and 7); PETG (slot 1) is never mixed with PLA.
  const mixes = suggestMixes(slots);
  assert.ok(mixes.length >= 1);
  for (const m of mixes) {
    assert.equal(m.material, "PLA");
    assert.deepEqual(m.slots.map((s) => s.slot), [2, 7]);
  }
});

test("different materials only or one slot produces no mixes", () => {
  const diffMats: LoadedSlot[] = [
    { slot: 1, name: "Red PLA", material: "PLA", hex: "#D62728" },
    { slot: 2, name: "Blue PETG", material: "PETG", hex: "#1F77B4" },
    { slot: 3, name: "Yellow ABS", material: "ABS", hex: "#FFD700" },
  ];
  assert.equal(hasMixableSlots(diffMats), false);
  assert.deepEqual(suggestMixes(diffMats), []);

  const oneSlot: LoadedSlot[] = [{ slot: 1, name: "Red PLA", material: "PLA", hex: "#D62728" }];
  assert.equal(hasMixableSlots(oneSlot), false);
  assert.deepEqual(suggestMixes(oneSlot), []);

  const dupOnly: LoadedSlot[] = [
    { slot: 1, name: "Red A", material: "PLA", hex: "#D62728" },
    { slot: 2, name: "Red B", material: "PLA+", hex: "#d62728" },
  ];
  assert.equal(hasMixableSlots(dupOnly), false);
  assert.deepEqual(suggestMixes(dupOnly), []);
});

test("refuses incompatible material variants and mixes only finish/marketing folds", () => {
  const incompatiblePairs: readonly [string, string][] = [
    ["PLA", "PLA-CF"],
    ["PLA", "PLA-AERO"],
    ["PETG", "PETG-GF"],
    ["PA6", "PA12"],
  ];
  for (const [a, b] of incompatiblePairs) {
    const slots: LoadedSlot[] = [
      { slot: 1, name: `Red ${a}`, material: a, hex: "#CC2222" },
      { slot: 2, name: `Blue ${b}`, material: b, hex: "#1155CC" },
    ];
    assert.equal(hasMixableSlots(slots), false, `${a} + ${b} should not mix`);
    assert.deepEqual(suggestMixes(slots), [], `${a} + ${b} should produce no mixes`);
  }

  const compatiblePairs: readonly [string, string][] = [
    ["PLA", "PLA Matte"],
    ["PLA", "PLA+"],
    ["PLA Basic", "PLA Silk"],
  ];
  for (const [a, b] of compatiblePairs) {
    const slots: LoadedSlot[] = [
      { slot: 1, name: `Red ${a}`, material: a, hex: "#CC2222" },
      { slot: 2, name: `Blue ${b}`, material: b, hex: "#1155CC" },
    ];
    assert.equal(hasMixableSlots(slots), true, `${a} + ${b} should mix`);
    assert.ok(suggestMixes(slots).length >= 1, `${a} + ${b} should produce mixes`);
  }
});

test("excludes support filaments by tag or by name when untagged", () => {
  const base: LoadedSlot = { slot: 1, name: "White PLA", material: "PLA", hex: "#F5F5F5" };

  // Excluded by "support" trait tag even without "support" in the name.
  const byTag: LoadedSlot[] = [
    base,
    { slot: 2, name: "Breakaway Interface", material: "PLA", hex: "#2244CC", traits: ["support"] },
  ];
  assert.equal(hasMixableSlots(byTag), false);
  assert.equal(eligibleSlots(byTag).length, 1);

  // Excluded by explicit support flag (support_role / soluble).
  const byFlag: LoadedSlot[] = [
    base,
    { slot: 2, name: "Natural", material: "PLA", hex: "#E8DEC8", support: true },
  ];
  assert.equal(hasMixableSlots(byFlag), false);
  assert.equal(eligibleSlots(byFlag).length, 1);

  // Excluded by name when no tags are present (e.g. "Support for PLA").
  const byName: LoadedSlot[] = [
    base,
    { slot: 2, name: "Support for PLA", material: "PLA", hex: "#D8E8D8" },
  ];
  assert.equal(hasMixableSlots(byName), false);
  assert.equal(eligibleSlots(byName).length, 1);

  // Excluded by filamentName when color name is plain and no tags are present.
  const byFilamentName: LoadedSlot[] = [
    base,
    { slot: 2, name: "White", material: "PLA", hex: "#2244CC", filamentName: "Support for PLA" },
  ];
  assert.equal(hasMixableSlots(byFilamentName), false);
  assert.equal(eligibleSlots(byFilamentName).length, 1);
});

test("shares are in 5% steps, >= 20%, sum to 100%, use blend() in slot order, and are deterministic", () => {
  const slots: LoadedSlot[] = [
    { slot: 4, name: "Snow PLA", material: "PLA", hex: "#F7F7F5" },
    { slot: 1, name: "Cyan PLA", material: "PLA", hex: "#0086D6" },
    { slot: 3, name: "Lemon PLA", material: "PLA", hex: "#F5D000" },
    { slot: 2, name: "Berry PLA", material: "PLA", hex: "#EC008C" },
  ];

  const first = suggestMixes(slots, 8);
  const second = suggestMixes([...slots].reverse(), 8);
  assert.equal(first.length, 8);
  assert.deepEqual(
    first.map((m) => ({ slots: m.slots.map((s) => s.slot), shares: m.shares, color: m.color })),
    second.map((m) => ({ slots: m.slots.map((s) => s.slot), shares: m.shares, color: m.color })),
  );

  const loadedLabs = eligibleSlots(slots).map((s) => s.lab);
  let sawThree = false;
  for (let i = 0; i < first.length; i++) {
    const m = first[i];
    assert.ok(m.slots.length === 2 || m.slots.length === 3);
    if (m.slots.length === 3) sawThree = true;
    // Two-filament mixes come before any three-filament mix.
    if (sawThree) assert.equal(m.slots.length, 3);
    // Ascending slot order.
    for (let k = 1; k < m.slots.length; k++) {
      assert.ok(m.slots[k].slot > m.slots[k - 1].slot);
    }
    // Shares in 5% steps, >= 20%, sum to 100%.
    const pctSum = m.shares.reduce((acc, s) => {
      const pct = Math.round(s * 100);
      assert.ok(Math.abs(s * 100 - pct) < 1e-6);
      assert.ok(pct >= 20);
      assert.equal(pct % 5, 0);
      return acc + pct;
    }, 0);
    assert.equal(pctSum, 100);
    // Exact blend() match in slot order.
    assert.equal(
      m.color,
      blend(
        m.slots.map((s) => s.hex),
        m.shares,
      ),
    );
    // Clearly distinct from every loaded color and every earlier suggested mix.
    for (const ref of loadedLabs) {
      assert.ok(deltaE2000(m.lab, ref) >= CLEAR_DISTANCE);
    }
    for (let j = 0; j < i; j++) {
      assert.ok(deltaE2000(m.lab, first[j].lab) >= CLEAR_DISTANCE);
    }
  }
});

test("closestMix notes when a loaded filament is already closer and when the target is far off", () => {
  const redWhite: LoadedSlot[] = [
    { slot: 1, name: "Brick Red", material: "PLA", hex: "#CC2222" },
    { slot: 2, name: "Chalk White", material: "PLA", hex: "#F5F5F5" },
  ];

  // Target is a loaded color -> loadedCloser is set.
  const exact = closestMix(redWhite, "#CC2222");
  assert.ok(exact.loadedCloser);
  assert.equal(exact.loadedCloser.slot.slot, 1);
  assert.ok(exact.loadedCloser.distance < 0.01);
  assert.equal(exact.farOff, false);

  // Target is green (unreachable from red + white) -> farOff is true.
  const unreachable = closestMix(redWhite, "#00B84C");
  assert.ok(unreachable.mix);
  assert.equal(unreachable.farOff, true);
  assert.ok(unreachable.distance > FAR_DISTANCE);

  // Target is a reachable pink between red and white -> mix beats loaded slots and is not farOff.
  const pinkTarget = blend(["#CC2222", "#F5F5F5"], [0.45, 0.55]);
  const reachable = closestMix(redWhite, pinkTarget);
  assert.ok(reachable.mix);
  assert.equal(reachable.loadedCloser, null);
  assert.equal(reachable.farOff, false);
  assert.ok(reachable.distance < 1.0);
});

test("16 slots of one material completes well under 0.5 s", () => {
  const palette = [
    "#E6194B", "#3CB44B", "#FFE119", "#4363D8",
    "#F58231", "#911EB4", "#42D4F4", "#F032E6",
    "#BFEF45", "#FABED4", "#469990", "#DCBEFF",
    "#9A6324", "#FFFAC8", "#800000", "#FFFFFF",
  ];
  const slots: LoadedSlot[] = palette.map((hex, i) => ({
    slot: i + 1,
    name: `Sample Color ${i + 1}`,
    material: "PLA",
    hex,
  }));

  const t0 = performance.now();
  const mixes = suggestMixes(slots, 8);
  const t1 = performance.now();
  const best = closestMix(slots, "#5B8E7D");
  const t2 = performance.now();

  assert.equal(mixes.length, 8);
  assert.ok(best.mix);
  assert.ok(t1 - t0 < 500, `suggestMixes took ${(t1 - t0).toFixed(1)}ms`);
  assert.ok(t2 - t1 < 500, `closestMix took ${(t2 - t1).toFixed(1)}ms`);
  assert.ok(t2 - t0 < 500, `combined 16-slot run took ${(t2 - t0).toFixed(1)}ms`);
});
