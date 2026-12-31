import { test } from "node:test";
import assert from "node:assert/strict";
import { filamentLabel, sameMaterialFirst, spoolColorChoices } from "./spoolColors.pure.ts";

const reagents = new Map([
  ["a-petg", { brand: "Maple", name: "PETG", family: "PETG" }],
  ["b-petg", { brand: "Birch", name: "PETG", family: "PETG" }],
  ["a-basic", { brand: "Maple", name: "PLA Basic", family: "PLA" }],
]);
const spool = (reagent_id: string, color: string, hex: string, extraColors = 0) => ({ reagent_id, color, hex, extraColors });

test("each filament and color is offered once, however many spools there are", () => {
  const got = spoolColorChoices(
    [spool("a-petg", "White", "#FFFFFF"), spool("a-petg", "white ", "#FEFEFE"), spool("a-petg", "Black", "#000000"), spool("b-petg", "White", "#FAFAFA"), spool("a-basic", "White", "#FFFFFF")],
    reagents,
  );
  assert.deepEqual(got.map((c) => c.label), ["Birch PETG, White", "Maple PETG, Black", "Maple PETG, White", "Maple PLA Basic, White"]);
  assert.equal(got[2].hex, "#FFFFFF");
  assert.deepEqual(sameMaterialFirst(got, "pla").map((c) => c.label)[0], "Maple PLA Basic, White");
  assert.equal(sameMaterialFirst(got, null).length, 4);
});

test("names say brand and material once, and unnamed colors stay apart", () => {
  assert.equal(filamentLabel({ brand: "Maple", name: "Maple Silk", family: "PLA" }, "x"), "Maple PLA Silk");
  assert.equal(filamentLabel({ brand: "Maple", name: "High Speed Matte PETG", family: "PETG" }, "x"), "Maple High Speed Matte PETG");
  assert.equal(filamentLabel({ brand: "Maple", name: "Silk", family: "PLA" }, "x"), "Maple PLA Silk");
  assert.equal(filamentLabel(undefined, "my-own"), "my-own");
  const got = spoolColorChoices([spool("a-petg", "", "#111111"), spool("a-petg", "", "#222222"), spool("a-petg", "Fade", "#333333", 2)], reagents);
  assert.deepEqual(got.map((c) => c.label), ["Maple PETG, #111111", "Maple PETG, #222222", "Maple PETG, Fade (+2 more colors)"]);
});
