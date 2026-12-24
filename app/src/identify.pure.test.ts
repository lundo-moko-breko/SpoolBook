import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findBarcode, gtinKey, identify, parseLabelText } from "./identify.pure.ts";
import type { ResolvedReagent, StashFilament } from "./types.ts";

function makeReagent(id: string, brand: string, name: string, material: string, colorName: string, gtins?: string[]): ResolvedReagent {
  return {
    id,
    reagent: {
      id,
      brand,
      name,
      family: material,
      material,
      colors: [
        {
          name: colorName,
          hex: "#111111",
          ...(gtins ? { gtins } : {}),
        },
      ],
    },
    hits: [],
    field_layers: {},
  };
}

describe("identify.pure (offline & live shared barcode/label matching)", () => {
  it("normalizes 12-digit UPC and 13-digit EAN via gtinKey", () => {
    assert.equal(gtinKey("012345678905"), gtinKey("0012345678905"));
    const r = makeReagent("r1", "Bambu Lab", "PLA Basic", "PLA", "Black", ["0012345678905"]);
    const source = {
      loaded: { reagents: [r] },
      stash: [],
      reagentById: new Map([[r.id, r]]),
    };
    const hit = findBarcode(source, "012345678905");
    assert.ok(hit);
    assert.equal(hit.r.id, "r1");
    assert.equal(hit.color, "Black");
  });

  it("matches taught codes stored in stash.colors[].gtins", () => {
    const r = makeReagent("r1", "Anycubic", "PLA+", "PLA", "Cyan");
    const stash: StashFilament[] = [
      {
        id: "st1",
        reagent_id: "r1",
        colors: [{ name: "Cyan", hex: "#00bcd4", spools: 1, gtins: ["AHPLCY-107"] }],
      },
    ];
    const source = {
      loaded: { reagents: [r] },
      stash: stash.map((record) => ({ record })),
      reagentById: new Map([[r.id, r]]),
    };
    const hit = findBarcode(source, "ahplcy-107");
    assert.ok(hit);
    assert.equal(hit.taught, true);
    assert.equal(hit.color, "Cyan");
  });

  it("does not falsely match PineSpool / PLA Silk / Black to PineSpool PLA", () => {
    const plain = makeReagent("r-plain", "PineSpool", "PLA", "PLA", "Black");
    const silk = makeReagent("r-silk", "PineSpool", "PLA Silk", "PLA", "Black");
    const lines = ["PineSpool", "PLA Silk", "Color: Black"];
    const label = parseLabelText(lines);
    assert.equal(label.color, "Black");

    const source = {
      loaded: { reagents: [plain, silk] },
      stash: [{ record: { id: "s1", reagent_id: "r-plain", colors: [{ name: "Black", spools: 1 }] } }],
      reagentById: new Map([
        [plain.id, plain],
        [silk.id, silk],
      ]),
      labels: [],
    };
    const res = identify(source, [], lines);
    assert.ok(res.candidates.length >= 1);
    assert.equal(res.candidates[0].r.id, "r-silk");
  });
});
