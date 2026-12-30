import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FILAMENT_COLOR,
  bedCenter,
  buildMeshColorBuckets,
  colorEntryForIndex,
  colorForIndex,
  colorForObject,
  decodeBase64Bytes,
  decodeBase64Floats,
  filamentForObject,
  fitProjectView,
  isMixedColorEntry,
  isProject3mf,
  legendEntries,
  mixColorLabel,
  plateLabel,
  plateObjects,
  remapPaintColor,
  slicerLabel,
  transformToMatrix4Elements,
  usedFilamentIndices,
  usedFilamentsWithMixes,
} from "./projectView.ts";
import { placeMixes } from "./mixing/mix.ts";
import type { ProjectInfo, ProjectView } from "./types.ts";

const sampleView: ProjectView = {
  bed: {
    width: 256,
    depth: 256,
    origin: [0, 0],
    shape: [[0, 0], [256, 0], [256, 256], [0, 256]],
  },
  plates: [
    { index: 1, name: "Body", offset: [0, 0] },
    { index: 2, name: null, offset: [307.2, 0] },
  ],
  objects: [
    { id: "3D/3dmodel.model#1", name: "Base", plate: 1, filament: 1, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 10, 20, 0], triangles: 12 },
    { id: "3D/3dmodel.model#2/3", name: "Accent", plate: 1, filament: 2, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 30, 40, 0], triangles: 24 },
    { id: "3D/3dmodel.model#4", name: "Lid", plate: 2, filament: 2, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 50, 60, 0], triangles: 18 },
  ],
  filaments: [
    { index: 1, color: "#FF0000", kind: "PLA", name: "Bambu PLA Basic" },
    { index: 2, color: "#00FF00", kind: "PETG", name: "Generic PETG" },
  ],
  slicer: "bambu-studio",
  thinned: false,
};

test("isProject3mf distinguishes .3mf projects from .gcode.3mf and STL/OBJ", () => {
  assert.equal(isProject3mf("swing-bin.3mf"), true);
  assert.equal(isProject3mf("models/NESTED.3MF"), true);
  assert.equal(isProject3mf("sliced/swing-bin.gcode.3mf"), false);
  assert.equal(isProject3mf("part.stl"), false);
  assert.equal(isProject3mf("part.obj"), false);
});

test("transformToMatrix4Elements transposes 3MF 3x4 into Three.js Matrix4.set row-major order", () => {
  // 90 deg rotation around Z + translation (10, 20, 30)
  // x' = -y + 10, y' = x + 20, z' = z + 30
  const m = [0, 1, 0, -1, 0, 0, 0, 0, 1, 10, 20, 30];
  const e = transformToMatrix4Elements(m);
  assert.deepEqual(e, [
    0, -1, 0, 10,
    1, 0, 0, 20,
    0, 0, 1, 30,
    0, 0, 0, 1,
  ]);
  // Verify applying row-major matrix to point (2, 5, 7) gives (-5+10, 2+20, 7+30) = (5, 22, 37)
  const [x, y, z] = [2, 5, 7];
  const rx = e[0] * x + e[1] * y + e[2] * z + e[3];
  const ry = e[4] * x + e[5] * y + e[6] * z + e[7];
  const rz = e[8] * x + e[9] * y + e[10] * z + e[11];
  assert.deepEqual([rx, ry, rz], [5, 22, 37]);
});

test("plateObjects, filamentForObject, colorForObject, and usedFilamentIndices", () => {
  assert.equal(plateObjects(sampleView, 1).length, 2);
  assert.equal(plateObjects(sampleView, 2).length, 1);
  assert.equal(filamentForObject(sampleView, sampleView.objects[0])?.name, "Bambu PLA Basic");
  assert.equal(colorForObject(sampleView, sampleView.objects[1]), "#00FF00");
  assert.deepEqual([...usedFilamentIndices(sampleView, 1)], [1, 2]);
  assert.deepEqual([...usedFilamentIndices(sampleView, 2)], [2]);
});

test("bedCenter, slicerLabel, plateLabel, decodeBase64Floats, and decodeBase64Bytes", () => {
  assert.deepEqual(bedCenter(sampleView.bed), [128, 128]);
  assert.deepEqual(bedCenter({ width: 200, depth: 180, origin: [-100, -90], shape: [] }), [0, 0]);
  assert.equal(slicerLabel("bambu-studio"), "Bambu Studio");
  assert.equal(slicerLabel("orcaslicer"), "OrcaSlicer");
  assert.equal(slicerLabel(null), "Plain 3MF");
  assert.equal(plateLabel(sampleView.plates[0]), "Plate 1 · Body");
  assert.equal(plateLabel(sampleView.plates[1]), "Plate 2");

  const src = new Float32Array([1.5, -2.25, 3.0]);
  const b64 = Buffer.from(src.buffer).toString("base64");
  const out = decodeBase64Floats(b64);
  assert.equal(out.length, 3);
  assert.equal(out[0], 1.5);
  assert.equal(out[1], -2.25);
  assert.equal(out[2], 3.0);

  const rawColors = new Uint8Array([0, 1, 5, 22]);
  const decColors = decodeBase64Bytes(Buffer.from(rawColors).toString("base64"));
  assert.deepEqual([...decColors], [0, 1, 5, 22]);
});

test("fitProjectView centers each plate on the new bed and moves filaments to their slots", () => {
  const bed = { width: 350, depth: 320, origin: [-5, 0] as [number, number], shape: [] };
  const slots = [
    { color: "#111111", kind: "PLA", name: "Slot 1" },
    { color: "#222222", kind: "PLA", name: "Slot 2" },
    { color: "#333333", kind: "PETG", name: "Slot 3" },
  ];
  const fitted = fitProjectView(sampleView, { bed, remap: [3, 1], slots });
  // Bed middles: 128,128 before and 170,160 after.
  assert.deepEqual(fitted.objects.map((o) => o.transform.slice(9)), [[52, 52, 0], [72, 72, 0], [92, 92, 0]]);
  assert.deepEqual(fitted.objects.map((o) => o.filament), [3, 1, 1]);
  assert.equal(colorForObject(fitted, fitted.objects[0]), "#333333");
  assert.deepEqual(fitted.bed, bed);
  assert.equal(sampleView.objects[0].transform[9], 10);
});

test("fitProjectView keeps the project's own bed when the new one isn't known", () => {
  const fitted = fitProjectView(sampleView, { bed: null, remap: [1, 2], slots: sampleView.filaments });
  assert.deepEqual(fitted.bed, sampleView.bed);
  assert.deepEqual(fitted.objects, sampleView.objects);
});

test("painted colors count as used in the legend and remap like parts in fitProjectView", () => {
  const paintedView: ProjectView = {
    ...sampleView,
    objects: [
      { id: "m#1", name: "Painted Base", plate: 1, filament: 1, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], triangles: 8, painted_colors: [2] },
      { id: "m#2", name: "Plain Lid", plate: 2, filament: 1, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], triangles: 6 },
    ],
  };

  // Filament 2 is only painted on plate 1, yet counts as used on plate 1 and unused on plate 2.
  assert.deepEqual([...usedFilamentIndices(paintedView, 1)].sort((a, b) => a - b), [1, 2]);
  assert.deepEqual([...usedFilamentIndices(paintedView, 2)], [1]);
  assert.equal(legendEntries(paintedView, 1).find((e) => e.index === 2)?.used, true);
  assert.equal(legendEntries(paintedView, 2).find((e) => e.index === 2)?.used, false);

  // Remap [3, 1]: part filament 1 -> 3, painted color 2 -> 1.
  const fitted = fitProjectView(paintedView, {
    bed: null,
    remap: [3, 1],
    slots: [
      { color: "#AAAAAA", kind: "PLA", name: "Slot 1" },
      { color: "#BBBBBB", kind: "PLA", name: "Slot 2" },
      { color: "#CCCCCC", kind: "PLA", name: "Slot 3" },
    ],
  });
  assert.equal(fitted.objects[0].filament, 3);
  assert.deepEqual(fitted.objects[0].painted_colors, [1]);
  assert.equal(remapPaintColor(0, fitted.paintRemap), 0);
  assert.equal(remapPaintColor(2, fitted.paintRemap), 1);
  assert.equal(colorForIndex(fitted, remapPaintColor(2, fitted.paintRemap)), "#AAAAAA");
});

test("unknown painted color number draws in neutral gray and shows 'Unknown color <n>' in the legend", () => {
  const unknownView: ProjectView = {
    ...sampleView,
    objects: [
      { id: "m#1", name: "Mystery", plate: 1, filament: 1, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], triangles: 4, painted_colors: [9] },
    ],
  };

  // Never falls back to filament 1 (#FF0000).
  assert.equal(colorForIndex(unknownView, 9), DEFAULT_FILAMENT_COLOR);
  const entry = colorEntryForIndex(unknownView, 9);
  assert.equal(entry.color, DEFAULT_FILAMENT_COLOR);
  assert.equal(entry.name, "Unknown color 9");
  assert.equal(entry.unknown, true);

  // Appears in legend as used on plate 1.
  const legend = legendEntries(unknownView, 1);
  const unk = legend.find((e) => e.index === 9);
  assert.ok(unk);
  assert.equal(unk.color, DEFAULT_FILAMENT_COLOR);
  assert.equal(unk.label, "Unknown color 9");
  assert.equal(unk.used, true);
  assert.equal(unk.unknown, true);
});

test("mixed color entry shows 'Mix of 1 and 3' and keeps its blended color and components across fitProjectView", () => {
  const mixedView: ProjectView = {
    ...sampleView,
    filaments: [
      { index: 1, color: "#FF0000", kind: "PLA", name: "Red", filaments: [1] },
      { index: 2, color: "#00FF00", kind: "PLA", name: "Green", filaments: [2] },
      { index: 3, color: "#0000FF", kind: "PLA", name: "Blue", filaments: [3] },
      { index: 4, color: "#FFFF00", kind: "PLA", name: "Yellow", filaments: [4] },
      { index: 5, color: "#9A4C72", kind: "PLA", name: "Mixed PLA", filaments: [1, 3] },
    ],
    objects: [
      { id: "m#1", name: "Blended Part", plate: 1, filament: 1, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], triangles: 8, painted_colors: [3, 5] },
    ],
  };

  assert.equal(isMixedColorEntry(mixedView.filaments[4]), true);
  assert.equal(isMixedColorEntry(mixedView.filaments[0]), false);
  assert.equal(mixColorLabel([1, 3]), "Mix of 1 and 3");
  assert.equal(mixColorLabel([1, 2, 4]), "Mix of 1, 2, and 4");

  const legend = legendEntries(mixedView, 1);
  const mixEntry = legend.find((e) => e.index === 5);
  assert.ok(mixEntry);
  assert.equal(mixEntry.color, "#9A4C72");
  assert.equal(mixEntry.label, "Mix of 1 and 3");
  assert.equal(mixEntry.used, true);
  assert.equal(mixEntry.mixed, true);

  // Transmogrify preview: remap regular slots, keep mix's blended color and
  // component list untouched, and never remap mix slot 5 onto a regular slot.
  const fitted = fitProjectView(mixedView, {
    bed: null,
    remap: [4, 3, 2, 1, 1],
    slots: [
      { color: "#101010", kind: "PLA", name: "Printer 1" },
      { color: "#202020", kind: "PLA", name: "Printer 2" },
      { color: "#303030", kind: "PLA", name: "Printer 3" },
      { color: "#404040", kind: "PLA", name: "Printer 4" },
    ],
  });
  const fittedMix = fitted.filaments.find((f) => f.index === 5);
  assert.ok(fittedMix);
  assert.equal(fittedMix.color, "#9A4C72");
  assert.deepEqual(fittedMix.filaments, [1, 3]);
  assert.equal(remapPaintColor(5, fitted.paintRemap), 5);
  assert.equal(remapPaintColor(3, fitted.paintRemap), 2);
  assert.deepEqual(fitted.objects[0].painted_colors, [2, 5]);
  assert.equal(legendEntries(fitted, 1).find((e) => e.index === 5)?.label, "Mix of 1 and 3");
});

test("buildMeshColorBuckets never mutates cached Float32Array coordinates across transforms", () => {
  const original = [0, 0, 0, 10, 0, 0, 0, 10, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const cached = new Float32Array(original);

  // Unpainted path: returned coords must be a fresh copy.
  const plain = buildMeshColorBuckets(cached, "#FF0000", undefined, sampleView);
  assert.equal(plain.length, 1);
  assert.equal(plain[0].hex, "#FF0000");
  assert.notEqual(plain[0].coords.buffer, cached.buffer);
  plain[0].coords[0] = 999;
  assert.deepEqual([...cached], original);

  // Single painted color path: returned coords must also be a fresh copy.
  const single = buildMeshColorBuckets(cached, "#FF0000", new Uint8Array([2, 2]), sampleView);
  assert.equal(single.length, 1);
  assert.equal(single[0].hex, "#00FF00");
  assert.notEqual(single[0].coords.buffer, cached.buffer);
  single[0].coords[3] = -500;
  assert.deepEqual([...cached], original);

  // Multi-color path with paintRemap: separates buckets cleanly and never touches cached.
  const remappedView: ProjectView = { ...sampleView, paintRemap: [2, 1] };
  const multi = buildMeshColorBuckets(cached, "#123456", new Uint8Array([0, 1]), remappedView);
  assert.equal(multi.length, 2);
  assert.equal(multi[0].hex, "#123456");
  assert.deepEqual([...multi[0].coords], original.slice(0, 9));
  assert.equal(multi[1].hex, "#00FF00");
  assert.deepEqual([...multi[1].coords], original.slice(9, 18));
  multi[0].coords[1] = 123;
  multi[1].coords[1] = 456;
  assert.deepEqual([...cached], original);
});

test("fitProjectView with mixes uses placed mixes and remap for collapsed, merged, and non-mix slicers", () => {
  const baseView: ProjectView = {
    ...sampleView,
    filaments: [
      { index: 1, color: "#FF0000", kind: "PLA", name: "Red", filaments: [1] },
      { index: 2, color: "#00FF00", kind: "PLA", name: "Green", filaments: [2] },
      { index: 3, color: "#0000FF", kind: "PLA", name: "Blue", filaments: [3] },
      { index: 4, color: "#AA00AA", kind: "PLA", name: "Mix 4", filaments: [1, 3], shares: [0.7, 0.3], gradient: true },
      { index: 5, color: "#55AA55", kind: "PLA", name: "Mix 5", filaments: [1, 3], shares: [0.7, 0.3], gradient: false },
    ],
    objects: [
      { id: "m#1", name: "Part", plate: 1, filament: 4, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], triangles: 8, painted_colors: [3, 4, 5] },
    ],
  };
  const info: Pick<ProjectInfo, "mixes" | "used"> = {
    used: [true, true, true, true, true],
    mixes: [
      { number: 4, components: [1, 3], shares: [0.7, 0.3], gradient: true },
      { number: 5, components: [1, 3], shares: [0.7, 0.3], gradient: false },
    ],
  };
  const twoSlots = [
    { color: "#111111", kind: "PLA", name: "Slot 1" },
    { color: "#222222", kind: "PLA", name: "Slot 2" },
  ];

  // Case 1: mix collapses into a single filament (both 1 and 3 map to slot 1).
  const collapsed = placeMixes(info, [1, 2, 1, 1, 1], twoSlots.map((s) => s.color), true, 10);
  assert.deepEqual(collapsed.single, [4, 5]);
  assert.equal(collapsed.placed.length, 0);
  const fittedCollapsed = fitProjectView(baseView, {
    bed: null,
    remap: collapsed.remap,
    slots: twoSlots,
    mixes: collapsed.placed.map((p) => ({ color: p.color, kind: null, name: `Mix ${p.number}`, filaments: p.components, shares: p.shares, gradient: p.gradient })),
  });
  assert.equal(fittedCollapsed.filaments.length, 2, "old mixes are not appended when collapsed");
  assert.equal(fittedCollapsed.objects[0].filament, 1);
  assert.deepEqual(fittedCollapsed.objects[0].painted_colors, [1]);
  assert.equal(remapPaintColor(4, fittedCollapsed.paintRemap), 1);
  assert.equal(remapPaintColor(5, fittedCollapsed.paintRemap), 1);

  // Case 2: two mixes become one (identical non-gradient recipes share one placed mix).
  const dupInfo: Pick<ProjectInfo, "mixes" | "used"> = {
    used: [true, true, true, true, true],
    mixes: [
      { number: 4, components: [1, 3], shares: [0.5, 0.5], gradient: false },
      { number: 5, components: [3, 1], shares: [0.5, 0.5], gradient: false },
    ],
  };
  const merged = placeMixes(dupInfo, [2, 1, 1, 1, 1], twoSlots.map((s) => s.color), true, 10);
  assert.equal(merged.placed.length, 1);
  assert.deepEqual(merged.same, [{ from: 5, into: 4 }]);
  const fittedMerged = fitProjectView(baseView, {
    bed: null,
    remap: merged.remap,
    slots: twoSlots,
    mixes: merged.placed.map((p) => ({ color: p.color, kind: null, name: `Mix ${p.number}`, filaments: p.components, shares: p.shares, gradient: p.gradient })),
  });
  assert.equal(fittedMerged.filaments.length, 3);
  assert.deepEqual(fittedMerged.filaments[2].filaments, [2, 1]);
  assert.deepEqual(fittedMerged.filaments[2].shares, [0.5, 0.5]);
  assert.equal(fittedMerged.filaments[2].gradient, false);
  assert.equal(fittedMerged.filaments[2].color, merged.placed[0].color);
  assert.equal(fittedMerged.objects[0].filament, 3);
  assert.deepEqual(fittedMerged.objects[0].painted_colors, [1, 3]);
  assert.equal(remapPaintColor(4, fittedMerged.paintRemap), 3);
  assert.equal(remapPaintColor(5, fittedMerged.paintRemap), 3);

  // Case 3: slicer without mixes (keep = false) drops mixes and uses fallback slot numbers.
  const noMix = placeMixes(info, [2, 1, 1, 2, 1], twoSlots.map((s) => s.color), false, 0);
  assert.deepEqual(noMix.left, [4, 5]);
  assert.equal(noMix.placed.length, 0);
  const fittedNoMix = fitProjectView(baseView, {
    bed: null,
    remap: noMix.remap,
    slots: twoSlots,
    mixes: noMix.placed.map((p) => ({ color: p.color, kind: null, name: `Mix ${p.number}`, filaments: p.components, shares: p.shares, gradient: p.gradient })),
  });
  assert.equal(fittedNoMix.filaments.length, 2);
  assert.equal(fittedNoMix.objects[0].filament, 2);
  assert.deepEqual(fittedNoMix.objects[0].painted_colors, [1, 2]);
  assert.equal(remapPaintColor(4, fittedNoMix.paintRemap), 2);
  assert.equal(remapPaintColor(5, fittedNoMix.paintRemap), 1);
});

test("fitProjectView preview matches crates/spoolbook-slicers/src/mixed.rs for the same input", () => {
  // Same fixture as `mixed::tests::project()` + `a_mix_follows_its_filaments` and
  // `filaments_sharing_a_slot_share_the_mix` in crates/spoolbook-slicers/src/mixed.rs:
  // 3 base filaments + mix 4 ([1, 3], 0.7/0.3, gradient=true) + mix 5 ([1, 2, 3], 0.5/0.25/0.25, gradient=false).
  const srcView: ProjectView = {
    ...sampleView,
    filaments: [
      { index: 1, color: "#FF0000", kind: "PLA", name: "F1", filaments: [1] },
      { index: 2, color: "#00FF00", kind: "PLA", name: "F2", filaments: [2] },
      { index: 3, color: "#0000FF", kind: "PLA", name: "F3", filaments: [3] },
      { index: 4, color: "#AA0055", kind: "PLA", name: "M4", filaments: [1, 3], shares: [0.7, 0.3], gradient: true },
      { index: 5, color: "#555555", kind: "PLA", name: "M5", filaments: [1, 2, 3], shares: [0.5, 0.25, 0.25], gradient: false },
    ],
    objects: [
      { id: "m#1", name: "Body", plate: 1, filament: 4, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], triangles: 8, painted_colors: [1, 2, 3, 4, 5] },
    ],
  };
  const info: Pick<ProjectInfo, "mixes" | "used"> = {
    used: [true, true, true, true, true],
    mixes: [
      { number: 4, components: [1, 3], shares: [0.7, 0.3], gradient: true },
      { number: 5, components: [1, 2, 3], shares: [0.5, 0.25, 0.25], gradient: false },
    ],
  };

  // Scenario A (`a_mix_follows_its_filaments`): filaments 1, 2, 3 -> slots 4, 2, 1 of a 4-slot printer.
  const fourSlots = [
    { color: "#111111", kind: "PLA", name: "Slot 1" },
    { color: "#222222", kind: "PLA", name: "Slot 2" },
    { color: "#333333", kind: "PLA", name: "Slot 3" },
    { color: "#444444", kind: "PLA", name: "Slot 4" },
  ];
  const resA = placeMixes(info, [4, 2, 1, 1, 1], fourSlots.map((s) => s.color), true, 28);
  const viewA = fitProjectView(srcView, {
    bed: null,
    remap: resA.remap,
    slots: fourSlots,
    mixes: resA.placed.map((p) => ({ color: p.color, kind: null, name: `Mix ${p.number}`, filaments: p.components, shares: p.shares, gradient: p.gradient })),
  });
  // Rust mixed.rs writes: 4 real slots + mix at 5 ([4, 1], [0.7, 0.3], gradient=true) + mix at 6 ([4, 2, 1], [0.5, 0.25, 0.25], gradient=false)
  assert.deepEqual(viewA.paintRemap, [4, 2, 1, 5, 6]);
  assert.equal(viewA.filaments.length, 6);
  assert.deepEqual(viewA.filaments[4].index, 5);
  assert.deepEqual(viewA.filaments[4].filaments, [4, 1]);
  assert.deepEqual(viewA.filaments[4].shares, [0.7, 0.3]);
  assert.equal(viewA.filaments[4].gradient, true);
  assert.deepEqual(viewA.filaments[5].index, 6);
  assert.deepEqual(viewA.filaments[5].filaments, [4, 2, 1]);
  assert.deepEqual(viewA.filaments[5].shares, [0.5, 0.25, 0.25]);
  assert.equal(viewA.filaments[5].gradient, false);
  assert.equal(viewA.objects[0].filament, 5);
  assert.deepEqual(viewA.objects[0].painted_colors, [1, 2, 4, 5, 6]);

  // Scenario B (`filaments_sharing_a_slot_share_the_mix`): 1 and 3 both -> slot 1, 2 -> slot 2.
  const twoSlots = fourSlots.slice(0, 2);
  const resB = placeMixes(info, [1, 2, 1, 1, 1], twoSlots.map((s) => s.color), true, 30);
  const viewB = fitProjectView(srcView, {
    bed: null,
    remap: resB.remap,
    slots: twoSlots,
    mixes: resB.placed.map((p) => ({ color: p.color, kind: null, name: `Mix ${p.number}`, filaments: p.components, shares: p.shares, gradient: p.gradient })),
  });
  // Rust mixed.rs: mix 4 collapses to slot 1; mix 5 becomes slot 3 with components [1, 2] and shares [0.75, 0.25].
  assert.deepEqual(viewB.paintRemap, [1, 2, 1, 1, 3]);
  assert.equal(viewB.filaments.length, 3);
  assert.deepEqual(viewB.filaments[2].index, 3);
  assert.deepEqual(viewB.filaments[2].filaments, [1, 2]);
  assert.deepEqual(viewB.filaments[2].shares, [0.75, 0.25]);
  assert.equal(viewB.filaments[2].gradient, false);
  assert.equal(viewB.objects[0].filament, 1);
  assert.deepEqual(viewB.objects[0].painted_colors, [1, 2, 3]);
});

test("usedFilamentsWithMixes does not double-remap painted_colors when paintRemap swaps slots", () => {
  // Original part is filament 1, painted with filament 1 only -> after swap [2, 1],
  // both object filament and painted_colors are already 2, while paintRemap is [2, 1].
  const swappedView = fitProjectView(
    {
      ...sampleView,
      objects: [
        { id: "m#1", name: "SwapPart", plate: 1, filament: 1, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], triangles: 6, painted_colors: [1] },
      ],
    },
    {
      bed: null,
      remap: [2, 1],
      slots: [
        { color: "#111111", kind: "PLA", name: "Slot 1" },
        { color: "#222222", kind: "PLA", name: "Slot 2" },
      ],
      mixes: [],
    },
  );
  assert.deepEqual(swappedView.paintRemap, [2, 1]);
  assert.equal(swappedView.objects[0].filament, 2);
  assert.deepEqual(swappedView.objects[0].painted_colors, [2]);
  // If painted_colors were remapped a second time via [2, 1], 2 would turn back into 1.
  assert.deepEqual([...usedFilamentsWithMixes(swappedView, 1)], [2]);
});
