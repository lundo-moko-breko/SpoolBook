import test from "node:test";
import assert from "node:assert/strict";
import {
  bedCenter,
  colorForObject,
  decodeBase64Floats,
  filamentForObject,
  fitProjectView,
  isProject3mf,
  plateLabel,
  plateObjects,
  slicerLabel,
  transformToMatrix4Elements,
  usedFilamentIndices,
} from "./projectView.ts";
import type { ProjectView } from "./types.ts";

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

test("bedCenter, slicerLabel, plateLabel, and decodeBase64Floats", () => {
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
