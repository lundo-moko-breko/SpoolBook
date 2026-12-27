import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyAllSameColor,
  canApplyAllSameColor,
  canConfirmPack,
  draftRowsFromLabel,
  missingColorCount,
  packCodesLabel,
  packDraftTotal,
  stepPackRowCount,
} from "./packDraft.pure.ts";

const hexMap: Record<string, string> = {
  Black: "#111111",
  White: "#f5f5f5",
  Red: "#cc2222",
};
const findHex = (name: string) => hexMap[name];

describe("packDraft.pure (multi-roll box initial guess and controls)", () => {
  it("splits 1 read color + count >= 2 into 1x read color and unread remainder instead of guessing 2x", () => {
    const rows = draftRowsFromLabel({ color: "Black", colors: ["Black"], count: 2, weight_g: 1000 }, findHex);
    assert.deepEqual(rows, [
      { color: "Black", count: 1, hex: "#111111", weight_g: 1000 },
      { color: "", count: 1, weight_g: 1000 },
    ]);
    assert.equal(packDraftTotal(rows), 2);
    assert.equal(missingColorCount(rows), 1);
    assert.equal(canApplyAllSameColor(rows), true);
    assert.equal(canConfirmPack(true, rows), false);
  });

  it("handles 1 read color on a 4-pack as 1x read color + 3x unread", () => {
    const rows = draftRowsFromLabel({ color: "Black", colors: ["Black"], count: 4, weight_g: 1000 }, findHex);
    assert.deepEqual(rows, [
      { color: "Black", count: 1, hex: "#111111", weight_g: 1000 },
      { color: "", count: 3, weight_g: 1000 },
    ]);
    assert.equal(canApplyAllSameColor(rows), true);
    assert.equal(canConfirmPack(true, rows), false);

    const same = applyAllSameColor(rows);
    assert.deepEqual(same, [{ color: "Black", count: 4, hex: "#111111", weight_g: 1000 }]);
    assert.equal(canApplyAllSameColor(same), false);
    assert.equal(canConfirmPack(true, same), true);
  });

  it("never guesses a placeholder color when no color was read", () => {
    const rows = draftRowsFromLabel({ count: 2, weight_g: 1000 }, findHex);
    assert.deepEqual(rows, [{ color: "", count: 2, weight_g: 1000 }]);
    assert.equal(canApplyAllSameColor(rows), false);
    assert.equal(canConfirmPack(true, rows), false);
  });

  it("enables confirm immediately when all colors on a 2-pack were read", () => {
    const rows = draftRowsFromLabel({ colors: ["Black", "White"], count: 2, weight_g: 1000 }, findHex);
    assert.deepEqual(rows, [
      { color: "Black", count: 1, hex: "#111111", weight_g: 1000 },
      { color: "White", count: 1, hex: "#f5f5f5", weight_g: 1000 },
    ]);
    assert.equal(canApplyAllSameColor(rows), false);
    assert.equal(canConfirmPack(true, rows), true);
    assert.equal(canConfirmPack(false, rows), false);
  });

  it("leaves extra rolls unread when count exceeds the number of read colors", () => {
    const rows = draftRowsFromLabel({ colors: ["Black", "White"], count: 4, weight_g: 1000 }, findHex);
    assert.deepEqual(rows, [
      { color: "Black", count: 1, hex: "#111111", weight_g: 1000 },
      { color: "White", count: 1, hex: "#f5f5f5", weight_g: 1000 },
      { color: "", count: 2, weight_g: 1000 },
    ]);
    assert.equal(canApplyAllSameColor(rows), false);
    assert.equal(canConfirmPack(true, rows), false);
  });

  it("blocks confirm when any row has an empty or whitespace color", () => {
    assert.equal(
      canConfirmPack(true, [
        { color: "Black", count: 1 },
        { color: "   ", count: 1 },
      ]),
      false,
    );
    assert.equal(
      canConfirmPack(true, [
        { color: "Black", count: 1 },
        { color: "White", count: 1 },
      ]),
      true,
    );
  });

  it("steps row counts between 1 and 20", () => {
    const rows = [{ color: "Black", count: 1 }];
    assert.equal(stepPackRowCount(rows, 0, -1)[0].count, 1);
    assert.equal(stepPackRowCount(rows, 0, 1)[0].count, 2);
    assert.equal(stepPackRowCount([{ color: "Black", count: 20 }], 0, 1)[0].count, 20);
  });

  it("formats short pack code labels", () => {
    assert.equal(packCodesLabel([]), "");
    assert.equal(packCodesLabel(["AHPE01-103-2"]), "Pack code: AHPE01-103-2");
    assert.equal(packCodesLabel(["X00AB12CD3", "AHPE01-103-2"]), "Pack codes: X00AB12CD3, AHPE01-103-2");
  });
});
