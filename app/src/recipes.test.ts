import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { enchantValues, labelOf, RECIPE_GROUPS, SETTING_LABELS, STARTER_RECIPES } from "./recipes.pure.ts";

describe("starter enchantments", () => {
  it("includes Bed adhesion group with all five bed-adhesion enchantments", () => {
    assert.ok(RECIPE_GROUPS.includes("Bed adhesion"));
    const ids = STARTER_RECIPES.filter((r) => r.group === "Bed adhesion").map((r) => r.id);
    assert.deepEqual(ids, ["brim", "mouse-ears", "wide-brim", "skirt-only", "raft"]);
  });

  it("keeps First-layer adhesion as speed-only without brim settings", () => {
    const adhesion = STARTER_RECIPES.find((r) => r.id === "adhesion");
    assert.ok(adhesion);
    assert.equal(adhesion.group, "Common troubles");
    assert.deepEqual(adhesion.values, { initial_layer_speed: "*0.7" });
    assert.match(adhesion.about ?? "", /Bed adhesion/);
  });

  it("applies wider brim material overrides for ABS and ASA", () => {
    const wide = STARTER_RECIPES.find((r) => r.id === "wide-brim");
    assert.ok(wide);
    assert.equal(enchantValues(wide).brim_width, "8");
    assert.equal(enchantValues(wide, "PLA").brim_width, "8");
    assert.equal(enchantValues(wide, "ABS").brim_width, "10");
    assert.equal(enchantValues(wide, "ASA").brim_width, "10");
  });

  it("defines Fuzzy skin, Lightweight infill, Draft shield, and One object at a time in expected groups", () => {
    const byId = new Map(STARTER_RECIPES.map((r) => [r.id, r]));
    assert.equal(byId.get("fuzzy-skin")?.group, "Surfaces and accuracy");
    assert.equal(byId.get("fuzzy-skin")?.values.fuzzy_skin, "external");
    assert.equal(byId.get("fuzzy-skin")?.values.fuzzy_skin_thickness, "0.2");
    assert.equal(byId.get("fuzzy-skin")?.values.fuzzy_skin_point_distance, "0.6");

    assert.equal(byId.get("lightweight-infill")?.group, "Strength and speed");
    assert.equal(byId.get("lightweight-infill")?.values.sparse_infill_density, "8%");
    assert.equal(byId.get("lightweight-infill")?.values.sparse_infill_pattern, "gyroid");
    assert.equal(byId.get("lightweight-infill")?.values.wall_loops, "2");

    assert.equal(byId.get("draft-shield")?.group, "Common troubles");
    assert.equal(byId.get("draft-shield")?.values.draft_shield, "enabled");

    assert.equal(byId.get("by-object")?.group, "Strength and speed");
    assert.equal(byId.get("by-object")?.values.print_sequence, "by object");
  });

  it("applies Bambu Studio override for mouse-ears and leaves Orca unchanged", () => {
    const ears = STARTER_RECIPES.find((r) => r.id === "mouse-ears");
    assert.ok(ears);
    assert.deepEqual(enchantValues(ears, undefined, undefined, "bambu-studio"), {
      brim_type: "brim_ears",
      brim_width: "5",
    });
    assert.deepEqual(enchantValues(ears, undefined, undefined, "orcaslicer"), {
      brim_type: "brim_ears",
      brim_width: "5",
      brim_ears_max_angle: "125",
      brim_ears_detection_length: "1",
    });
    assert.deepEqual(enchantValues(ears), {
      brim_type: "brim_ears",
      brim_width: "5",
      brim_ears_max_angle: "125",
      brim_ears_detection_length: "1",
    });
  });

  it("resolves enchantValues precedence: values -> materials -> slicers -> tuned", () => {
    const sample = {
      id: "sample",
      name: "Sample",
      group: "Bed adhesion",
      values: { a: "1", b: "2", c: "3", d: "4" },
      materials: { PETG: { b: "20", c: "30" } },
      slicers: { "bambu-studio": { b: "200", c: null, d: null } },
      tuned: { "printer-1": { b: "2000", d: "4000" } },
    };
    assert.deepEqual(enchantValues(sample, "PETG", "printer-1", "bambu-studio"), {
      a: "1",
      b: "2000",
      d: "4000",
    });
    assert.deepEqual(enchantValues(sample, "PETG", undefined, "bambu-studio"), {
      a: "1",
      b: "200",
    });
  });

  it("has setting labels for every key used by starter enchantments", () => {
    for (const rec of STARTER_RECIPES) {
      for (const k of Object.keys(rec.values)) {
        assert.ok(SETTING_LABELS[k], `missing SETTING_LABELS entry for ${k} (in ${rec.id})`);
        assert.equal(labelOf(k), SETTING_LABELS[k]);
      }
      for (const overrides of Object.values(rec.materials ?? {})) {
        for (const k of Object.keys(overrides)) {
          assert.ok(SETTING_LABELS[k], `missing SETTING_LABELS entry for ${k} (in ${rec.id} material override)`);
        }
      }
      for (const overrides of Object.values(rec.slicers ?? {})) {
        for (const k of Object.keys(overrides)) {
          assert.ok(SETTING_LABELS[k], `missing SETTING_LABELS entry for ${k} (in ${rec.id} slicer override)`);
        }
      }
    }
  });
});
