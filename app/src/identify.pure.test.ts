import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findBarcode, gtinKey, identify, isAmazonCode, isPackSku, isWebLink, makerBoxMessage, makerFromWebLink, parseLabelText } from "./identify.pure.ts";
import type { PackRecord, ResolvedReagent, StashFilament } from "./types.ts";

function makeReagent(id: string, brand: string, name: string, material: string, colorNames: string | string[], gtins?: string[]): ResolvedReagent {
  const names = Array.isArray(colorNames) ? colorNames : [colorNames];
  return {
    id,
    reagent: {
      id,
      brand,
      name,
      family: material,
      material,
      colors: names.map((colorName) => ({
        name: colorName,
        hex: colorName.toLowerCase() === "white" ? "#f5f5f5" : "#111111",
        ...(gtins ? { gtins } : {}),
      })),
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

  it("reads Ryan's real one-spool label from the phone's text, with every degree sign", () => {
    for (const deg of ["º", "°", "˚", "", "℃"]) {
      const temp = deg === "℃" ? "190-230℃" : `190-230${deg}C`;
      const lines = ["ANYCUBIC", "AHPLCY-107", "PLA", "Diameter", "Net Weight", "1.75±0.02mm", "1 kg", "Printing Temp", "Length", temp, "330m", "Color", "Cyan"];
      const r = makeReagent("anycubic-pla", "Anycubic", "PLA", "PLA", ["Black", "Cyan"]);
      const res = identify({ loaded: { reagents: [r] }, stash: [], reagentById: new Map([[r.id, r]]), labels: [] }, [], lines);
      assert.equal(res.label.sku, "AHPLCY-107");
      assert.equal(res.label.color, "Cyan");
      assert.equal(res.label.weight_g, 1000);
      assert.deepEqual(res.label.temps, [190, 230], temp);
      assert.equal(res.isPack, undefined);
      assert.equal(res.candidates[0].r.id, "anycubic-pla");
      assert.equal(res.candidates[0].color, "Cyan");
    }
  });

  it("takes a two-color filament on one roll as one spool, and a counted box as a pack", () => {
    assert.equal(parseLabelText(["PLA Silk", "1 kg", "Color: Red/Blue"]).color, "Red/Blue");
    assert.deepEqual(parseLabelText(["PLA Silk", "1 kg x 2", "Color: Red/Blue"]).colors, ["Red", "Blue"]);
    assert.deepEqual(parseLabelText(["PETG", "Color: Black, White"]).colors, ["Black", "White"]);
  });

  it("parses a two-color box label in reading order and treats X00 as productCode, not serial", () => {
    const r = makeReagent("anycubic-petg", "Anycubic", "PETG", "PETG", ["Black", "White"]);
    const lines = [
      "ANYCUBIC PETG Fi...ck+White",
      "AHPE01-103-2",
      "ANYCUBIC",
      "PETG",
      "1.75±0.02mm",
      "1 kg x 2",
      "230-250℃",
      "320m",
      "Color: Black, White",
    ];
    const res = identify(
      { loaded: { reagents: [r] }, stash: [], reagentById: new Map([[r.id, r]]), labels: [] },
      ["X00AB12CD3", "AHPE01-103-2"],
      lines,
    );
    assert.equal(isAmazonCode("X00AB12CD3"), true);
    assert.equal(isPackSku("AHPE01-103-2"), true);
    assert.equal(res.label.sku, "AHPE01-103-2");
    assert.equal(res.label.material, "PETG");
    assert.equal(res.label.diameter, 1.75);
    assert.equal(res.label.weight_g, 1000);
    assert.equal(res.label.count, 2);
    assert.deepEqual(res.label.temps, [230, 250]);
    assert.deepEqual(res.label.colors, ["Black", "White"]);
    assert.equal(res.label.color, undefined);
    assert.equal(res.isPack, true);
    assert.ok(res.productCodes.includes("X00AB12CD3"));
    assert.ok(res.productCodes.includes("AHPE01-103-2"));
    assert.equal(res.serial, undefined);
  });

  it("parses the same two-color box label in shuffled column order", () => {
    const r = makeReagent("anycubic-petg", "Anycubic", "PETG", "PETG", ["Black", "White"]);
    const lines = [
      "Color:",
      "Black,",
      "White",
      "230-250℃",
      "320m",
      "1 kg x 2",
      "1.75±0.02mm",
      "PETG",
      "AHPE01-103-2",
      "ANYCUBIC",
    ];
    const res = identify(
      { loaded: { reagents: [r] }, stash: [], reagentById: new Map([[r.id, r]]), labels: [] },
      ["x00ab12cd3"],
      lines,
    );
    assert.equal(res.label.sku, "AHPE01-103-2");
    assert.equal(res.label.material, "PETG");
    assert.equal(res.label.diameter, 1.75);
    assert.equal(res.label.weight_g, 1000);
    assert.equal(res.label.count, 2);
    assert.deepEqual(res.label.temps, [230, 250]);
    assert.deepEqual(res.label.colors, ["Black", "White"]);
    assert.equal(res.isPack, true);
    assert.ok(res.productCodes.some((c) => c.toUpperCase() === "X00AB12CD3"));
    assert.equal(res.serial, undefined);
  });

  it("keeps single-color Anycubic sticker behavior unchanged", () => {
    const r = makeReagent("anycubic-pla", "Anycubic", "PLA", "PLA", ["Cyan"]);
    const lines = [
      "ANYCUBIC",
      "SKU : AHPLCY-107",
      "Color : Cyan",
      "S/N : A14 26010 3165",
      "PLA",
      "1kg",
      "1.75mm",
      "200-210°C",
    ];
    const res = identify(
      { loaded: { reagents: [r] }, stash: [], reagentById: new Map([[r.id, r]]), labels: [] },
      [],
      lines,
    );
    assert.equal(res.label.sku, "AHPLCY-107");
    assert.equal(res.label.color, "Cyan");
    assert.deepEqual(res.label.colors, ["Cyan"]);
    assert.equal(res.label.count, undefined);
    assert.equal(res.label.sn, "A14260103165");
    assert.deepEqual(res.label.temps, [200, 210]);
    assert.equal(res.isPack, undefined);
  });

  it("ignores non-SpoolBook web links and does not treat SpoolBook label links as web links", () => {
    assert.equal(isWebLink("https://example.com/filament-guide"), true);
    assert.equal(isWebLink("http://example.org/help"), true);
    assert.equal(isWebLink("https://spoolbook.local/L/K7Q2MX"), false);

    const r = makeReagent("sunlu-pla", "Sunlu", "PLA", "PLA", ["Black"]);
    const res = identify(
      { loaded: { reagents: [r] }, stash: [], reagentById: new Map([[r.id, r]]), labels: [] },
      ["https://example.com/filament-guide"],
      ["Sunlu", "PLA", "Color: Black"],
    );
    assert.deepEqual(res.productCodes, []);
    assert.equal(res.serial, undefined);
  });

  it("recognizes multi-roll count formats", () => {
    for (const line of ["1 kg x 2", "2 x 1kg", "1kg*2", "2-Pack", "2 pack", "2 rolls", "2 spools"]) {
      const parsed = parseLabelText([line]);
      assert.equal(parsed.count, 2, `expected count=2 for "${line}"`);
    }
  });

  it("finds a saved multi-roll pack by either of its codes and never puts pack codes on one color", () => {
    const pack: PackRecord = {
      id: "anycubic-petg-black-white-2-pack",
      name: "Anycubic PETG Black / White 2-pack",
      codes: ["X00AB12CD3", "AHPE01-103-2"],
      items: [
        { reagent_id: "anycubic-petg", color: "Black", count: 1, weight_g: 1000 },
        { reagent_id: "anycubic-petg", color: "White", count: 1, weight_g: 1000 },
      ],
    };
    const lookup = (code: string) =>
      [pack].find((p) => p.codes.some((c) => gtinKey(c) === gtinKey(code)));

    assert.equal(lookup("X00AB12CD3")?.id, pack.id);
    assert.equal(lookup("x00ab12cd3")?.id, pack.id);
    assert.equal(lookup("AHPE01-103-2")?.id, pack.id);
    assert.equal(lookup("ahpe01-103-2")?.id, pack.id);

    // Ensure no single-color stash record receives the pack's codes.
    const r = makeReagent("anycubic-petg", "Anycubic", "PETG", "PETG", ["Black", "White"]);
    const stash = [{ record: { id: "anycubic-petg", reagent_id: "anycubic-petg", colors: [{ name: "Black", spools: 1 }, { name: "White", spools: 1 }] } }];
    assert.equal(findBarcode({ loaded: { reagents: [r] }, stash, reagentById: new Map([[r.id, r]]) }, "X00AB12CD3"), null);
    assert.equal(findBarcode({ loaded: { reagents: [r] }, stash, reagentById: new Map([[r.id, r]]) }, "AHPE01-103-2"), null);
  });

  it("recognizes Sunlu box QR hosts exactly and ignores lookalikes, nested links, and SpoolBook labels", () => {
    const scheme = "https://";
    const http = "http://";
    const sunluShort = "3dsunlu.com";
    const sunluWww = "www.sunlu.com";
    const evil = "evil.example";

    assert.equal(makerFromWebLink(`${scheme}${sunluShort}/`), "Sunlu");
    assert.equal(makerFromWebLink(`${http}${sunluShort}/`), "Sunlu");
    assert.equal(makerFromWebLink(`${scheme}${sunluWww}/`), "Sunlu");
    assert.equal(makerFromWebLink(`${http}${sunluWww}/pages/filament-guide`), "Sunlu");
    assert.equal(makerFromWebLink(`${scheme}sunlu.com/`), "Sunlu");
    assert.equal(makerFromWebLink(`${scheme}${sunluShort.toUpperCase()}:443/`), "Sunlu");
    assert.equal(makerBoxMessage("Sunlu"), "This looks like a Sunlu box. Read the label to find the exact filament");

    // Lookalike / spoofed / nested links must not match.
    assert.equal(makerFromWebLink(`${scheme}${sunluShort}.${evil}/`), null);
    assert.equal(makerFromWebLink(`${scheme}${evil}/?next=${scheme}${sunluShort}/`), null);
    assert.equal(makerFromWebLink(`${scheme}${sunluShort}@${evil}/`), null);
    assert.equal(makerFromWebLink(`${scheme}sub.${sunluShort}/`), null);
    assert.equal(makerFromWebLink(`${scheme}example.com/filament-guide`), null);

    // SpoolBook label links remain label links, not maker box QR links.
    assert.equal(makerFromWebLink(`${scheme}${sunluShort}/L/K7Q2MX`), null);
    assert.equal(isWebLink(`${scheme}${sunluShort}/L/K7Q2MX`), false);
  });

  it("uses maker box QR brand as a clue for identify() without teaching the URL", () => {
    const sunlu = makeReagent("sunlu-petg", "Sunlu", "PETG", "PETG", ["Black"]);
    const other = makeReagent("other-petg", "OtherBrand", "PETG", "PETG", ["Black"]);
    const boxQr = "https://" + "3dsunlu.com" + "/";
    const res = identify(
      { loaded: { reagents: [sunlu, other] }, stash: [], reagentById: new Map([[sunlu.id, sunlu], [other.id, other]]), labels: [] },
      [boxQr],
      ["PETG", "Color: Black"],
    );
    assert.ok(res.candidates.length >= 1);
    assert.equal(res.candidates[0].r.id, "sunlu-petg");
    assert.equal(res.candidates[0].color, "Black");
    assert.ok(res.candidates[0].why.some((w) => w.includes("Sunlu")));
    assert.equal(res.productCodes.length, 0);
    assert.equal(res.serial, undefined);
  });

  it("reads both colors on multi-roll labels for Black+White, Black/White, and colors on two lines", () => {
    assert.deepEqual(
      parseLabelText(["ANYCUBIC", "PETG", "1 kg x 2", "Color: Black+White"]).colors,
      ["Black", "White"],
    );
    assert.deepEqual(
      parseLabelText(["ANYCUBIC", "PETG", "1 kg x 2", "Color: Black/White"]).colors,
      ["Black", "White"],
    );
    assert.deepEqual(
      parseLabelText(["ANYCUBIC", "PETG", "1 kg x 2", "Color: Black", "White"]).colors,
      ["Black", "White"],
    );
    assert.deepEqual(
      parseLabelText(["ANYCUBIC", "PETG", "1 kg x 2", "Color", "Black", "White"]).colors,
      ["Black", "White"],
    );
    assert.deepEqual(
      parseLabelText(["ANYCUBIC", "PETG", "AHPE01-103-2", "Color: Black", "+ White"]).colors,
      ["Black", "White"],
    );
    // When only one color is present on a multi-roll label, never grab non-color lines as a second color.
    const singleOnPack = parseLabelText(["ANYCUBIC", "PETG", "1 kg x 2", "Color: Black", "Made in China"]);
    assert.equal(singleOnPack.color, "Black");
    assert.deepEqual(singleOnPack.colors, ["Black"]);
    assert.equal(singleOnPack.count, 2);
  });

  it("recognizes a pack SKU scanned directly as a barcode without label lines", () => {
    const r = makeReagent("anycubic-petg", "Anycubic", "PETG", "PETG", ["Black", "White"]);
    const res = identify(
      { loaded: { reagents: [r] }, stash: [], reagentById: new Map([[r.id, r]]), labels: [] },
      ["AHPE01-103-2"],
      [],
    );
    assert.equal(res.isPack, true);
    assert.equal(res.label.sku, "AHPE01-103-2");
    assert.ok(res.productCodes.includes("AHPE01-103-2"));
    assert.equal(res.serial, undefined);
  });
});

it("a loose line under the color on a multi-roll label only counts when it reads like a color", () => {
  const pack = ["PETG", "SKU: AHPE01-103-2", "1kg x 2", "Color: Black"];
  for (const line of ["High Toughness", "Shenzhen Technology Co., Ltd", "Keep dry", "Eco friendly", "Recycle"]) {
    assert.deepEqual(parseLabelText([...pack, line]).colors, ["Black"], line);
  }
  for (const line of ["White", "Silk Gold"]) {
    assert.deepEqual(parseLabelText([...pack, line]).colors, ["Black", line], line);
  }
});
