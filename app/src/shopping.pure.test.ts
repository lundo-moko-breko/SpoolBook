import assert from "node:assert/strict";
import test from "node:test";
import {
  buildInventoryRows,
  buildSuggestions,
  checkDoIHave,
  countByColorFamily,
  filterAndSortInventory,
  mergeShoppingItems,
  planBoughtSpools,
  type ShoppingData,
} from "./shopping.pure.ts";

function sampleData(): ShoppingData {
  const now = "2026-12-24T12:00:00Z";
  return {
    reagents: [
      {
        id: "sunlu-pla",
        reagent: { id: "sunlu-pla", brand: "SUNLU", name: "PLA+", family: "PLA" },
        hits: [],
        field_layers: {},
      },
      {
        id: "sunlu-petg",
        reagent: { id: "sunlu-petg", brand: "SUNLU", name: "PETG", family: "PETG" },
        hits: [],
        field_layers: {},
      },
      {
        id: "polymaker-asa",
        reagent: { id: "polymaker-asa", brand: "Polymaker", name: "PolyLite ASA", family: "ASA" },
        hits: [],
        field_layers: {},
      },
    ],
    stash: [
      {
        id: "sunlu-petg",
        reagent_id: "sunlu-petg",
        price: 16.99,
        buy_again: "yes",
        colors: [
          { name: "Black", hex: "#111111", spools: 0, keep_stocked: { min_spools: 2 } },
          { name: "White", hex: "#ffffff", spools: 0, keep_stocked: { min_spools: 1 } },
        ],
      },
      {
        id: "sunlu-pla",
        reagent_id: "sunlu-pla",
        colors: [{ name: "Black", hex: "#111111", spools: 0 }],
      },
    ],
    spools: [
      { id: "p-b-1", reagent_id: "sunlu-petg", color: "Black", hex: "#111111", weight_g: 1000, remaining_g: 1000 },
      { id: "p-b-2", reagent_id: "sunlu-petg", color: "Black", hex: "#111111", weight_g: 1000, remaining_g: 340, opened: "2026-12-01" },
      { id: "pla-b-1", reagent_id: "sunlu-pla", color: "Black", hex: "#111111", weight_g: 1000, remaining_g: 1000 },
      { id: "pla-g-1", reagent_id: "sunlu-pla", color: "Red/Black", hex: "#cc0000", weight_g: 1000, remaining_g: 500, opened: "2026-12-02" },
      { id: "asa-b-1", reagent_id: "polymaker-asa", color: "Black", hex: "#111111", weight_g: 1000, remaining_g: 800, opened: "2026-12-03" },
      // Emptied spool must be ignored in totals.
      { id: "p-w-old", reagent_id: "sunlu-petg", color: "White", hex: "#ffffff", weight_g: 1000, remaining_g: 0, emptied: "2026-12-10" },
    ],
    prints: [],
    items: [],
    savedAt: now,
  };
}

test("inventory excludes emptied spools and sorts low/out first", () => {
  const data = sampleData();
  const rows = buildInventoryRows(data, Date.parse("2026-12-24T12:00:00Z"));
  const sorted = filterAndSortInventory(rows, "low", "");

  const white = sorted.find((r) => r.reagentId === "sunlu-petg" && r.color === "White");
  assert.ok(white);
  assert.equal(white.totalSpools, 0);
  assert.equal(white.statusLabel, "Out");

  const petgBlack = sorted.find((r) => r.reagentId === "sunlu-petg" && r.color === "Black");
  assert.ok(petgBlack);
  assert.equal(petgBlack.unopened, 1);
  assert.equal(petgBlack.open, 1);
  assert.equal(petgBlack.remainingG, 1340);
  assert.equal(petgBlack.statusLabel, "Low");
  assert.equal(petgBlack.buyAgain, "yes");

  assert.equal(sorted[0].statusLabel, "Out");
});

test("multi-color spools show under each family but count once in total", () => {
  const data = sampleData();
  const counts = countByColorFamily(data.spools);
  // 5 active spools (emptied excluded)
  assert.equal(counts.uniqueTotal, 5);
  assert.ok(counts.byFamily.Black >= 4);
  assert.ok(counts.byFamily.Red >= 1);
});

test("do I have this answers in the four-line order", () => {
  const data = sampleData();
  const ansNoOther = checkDoIHave(data, { color: "Black", material: "PETG" }, Date.parse("2026-12-24T12:00:00Z"));
  assert.equal(ansNoOther.exactLine, "You have 1 unopened, 1 open (1340 g).");
  assert.match(ansNoOther.sameColorLine, /spools:.*PETG/);
  assert.equal(ansNoOther.sameMaterialLine, "No other PETG colors.");
  assert.match(ansNoOther.verdict, /minimum/i);

  data.spools.push({ id: "p-blue-1", reagent_id: "sunlu-petg", color: "Blue", hex: "#2d6cb5", weight_g: 1000, remaining_g: 1000 });
  const ansWithOther = checkDoIHave(data, { color: "Black", material: "PETG" }, Date.parse("2026-12-24T12:00:00Z"));
  assert.equal(ansWithOther.sameMaterialLine, "Other PETG colors: 1 Blue.");
});

test("suggestions reuse evaluateKeepStocked and say not enough prints yet to tell", () => {
  const data = sampleData();
  const suggestions = buildSuggestions(data, Date.parse("2026-12-24T12:00:00Z"));
  assert.equal(suggestions.length, 2);
  assert.equal(suggestions[0].color, "White");
  assert.equal(suggestions[0].status, "out");
  assert.equal(suggestions[0].daysLeftLabel, "not enough prints yet to tell");
  assert.equal(suggestions[0].suggestedQty, 1);
});

test("merge keeps removed items removed and newest tick wins", () => {
  const base = { id: "a", name: "PLA", qty: 1, ticked: false, updated_at: "2026-12-24T10:00:00Z" };
  const ticked = { id: "a", name: "PLA", qty: 1, ticked: true, ticked_at: "2026-12-24T11:00:00Z" };
  assert.equal(mergeShoppingItems(base, ticked).ticked, true);
  assert.equal(mergeShoppingItems(ticked, base).ticked, true);

  const removed = { id: "a", name: "PLA", qty: 1, deleted_at: "2026-12-24T12:00:00Z" };
  assert.ok(mergeShoppingItems(removed, ticked).deleted_at);
  assert.ok(mergeShoppingItems(ticked, removed).deleted_at);
});

test("planBoughtSpools is idempotent so pressing twice never adds twice", () => {
  const item = { id: "sunlu-petg-white", reagent_id: "sunlu-petg", name: "SUNLU PETG White", color: "White", qty: 2 };
  const first = planBoughtSpools(item, {
    qty: 2,
    price: 16.99,
    store: "Local Shop",
    existingSpoolIds: ["sunlu-petg-white-1"],
    nowIso: "2026-12-24T12:00:00Z",
    today: "2026-12-24",
  });
  assert.equal(first.alreadyBought, false);
  assert.equal(first.spools.length, 2);
  assert.equal(first.spools[0].id, "sunlu-petg-white-2");
  assert.equal(first.spools[1].id, "sunlu-petg-white-3");

  const second = planBoughtSpools(first.updatedItem, {
    qty: 2,
    existingSpoolIds: ["sunlu-petg-white-1", "sunlu-petg-white-2", "sunlu-petg-white-3"],
    nowIso: "2026-12-24T12:01:00Z",
  });
  assert.equal(second.alreadyBought, true);
  assert.equal(second.spools.length, 0);
});
