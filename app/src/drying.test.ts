import { test } from "node:test";
import assert from "node:assert/strict";
import { CARE_LIST, spoolMayWarp, typicalDrying } from "./drying.ts";

test("a filament without drying figures shows the usual ones for its material, and says so", () => {
  assert.equal(typicalDrying({ family: "PLA" }), "45–50 °C, 4–6 h (typical for PLA)");
  assert.equal(typicalDrying({ family: "PETG", material: "PETG-CF" }), "60–65 °C, 4–8 h (typical for PETG-CF / GF)");
  assert.equal(typicalDrying({ family: "Wax" }), undefined);
  assert.equal(typicalDrying(undefined), undefined);
  assert.equal(typicalDrying({ family: "PCL" }), undefined);
  assert.match(typicalDrying({ family: "PC" })!, /^80–100 °C/);
});

test("every pick is inside its usual range and safe for the spool of filament", () => {
  for (const c of CARE_LIST) {
    assert.ok(c.temp <= c.max_safe, c.label);
    if (!c.range) continue;
    assert.ok(c.temp >= c.range.temp[0] && c.temp <= c.range.temp[1], c.label);
    assert.ok(c.hours >= c.range.hours[0] && c.hours <= c.range.hours[1], c.label);
    assert.ok(c.range.temp[1] <= c.max_safe, c.label);
  }
});

test("warns about plastic spools only above 70 °C", () => {
  assert.equal(spoolMayWarp({ family: "PLA" }), false);
  assert.equal(spoolMayWarp({ family: "PC" }), true);
  assert.equal(spoolMayWarp({ family: "PC", drying: { temp: 65 } }), false);
  assert.equal(spoolMayWarp({ family: "PA", drying: { temp: 65, range: [65, 80] } }), true);
});
