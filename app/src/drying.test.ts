import { test } from "node:test";
import assert from "node:assert/strict";
import { typicalDrying } from "./drying.ts";

test("a filament without drying figures shows the usual ones for its material, and says so", () => {
  assert.equal(typicalDrying({ family: "PLA" }), "About 50 °C, 6 h (typical for PLA)");
  assert.equal(typicalDrying({ family: "PETG", material: "PETG-CF" }), "About 65 °C, 8 h (typical for PETG-CF / GF)");
  assert.equal(typicalDrying({ family: "Wax" }), undefined);
  assert.equal(typicalDrying(undefined), undefined);
  assert.equal(typicalDrying({ family: "PCL" }), undefined);
  assert.match(typicalDrying({ family: "PC" })!, /^About 70 °C/);
});
