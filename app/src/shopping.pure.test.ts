import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildInventoryRows,
  buildSuggestions,
  checkDoIHave,
  countByColorFamily,
  executeBoughtFlow,
  filterAndSortInventory,
  isOnShoppingList,
  mergeShoppingItems,
  planBoughtSpools,
  type ShoppingData,
  isChangedError,
  missingBoughtIds,
  nextSpoolNo,
  spoolIdsForItem,
} from "./shopping.pure.ts";
import type { ResolvedReagent, ShoppingItem, SpoolRecord, StashFilament, StoredRecord } from "./types.ts";

function makeReagent(
  id: string,
  brand: string,
  name: string,
  material: string,
  colors: { name: string; hex?: string; hexes?: string[]; packages?: { weight_g: number; spool_weight_g?: number }[] }[] = [],
): ResolvedReagent {
  return {
    id,
    reagent: {
      id,
      brand,
      name,
      family: material,
      material,
      colors,
    },
    hits: [],
    field_layers: {},
  };
}

function baseData(overrides: Partial<ShoppingData> = {}): ShoppingData {
  return {
    reagents: [
      makeReagent("r-pla-black", "PineSpool", "Matte PLA", "PLA", [
        { name: "Matte Charcoal", hex: "#222222", packages: [{ weight_g: 1000, spool_weight_g: 210 }] },
      ]),
      makeReagent("r-petg-black", "Glassbrook", "High-Flow PETG", "PETG", [
        { name: "Midnight Black", hex: "#111111", packages: [{ weight_g: 1000, spool_weight_g: 220 }] },
      ]),
      makeReagent("r-tpu-clear", "BendCraft", "TPU 95A", "TPU", [
        { name: "Clear Natural", hex: "#d9e2ec", packages: [{ weight_g: 500, spool_weight_g: 180 }] },
      ]),
      makeReagent("r-multi", "LoomSilk", "Dual Silk PLA", "PLA", [
        { name: "Mystery Blend", hexes: ["#000000", "#ffffff"] },
      ]),
    ],
    stash: [],
    spools: [],
    prints: [],
    items: [],
    ...overrides,
  };
}

describe("shopping.pure (Part E1 + r2 fixes)", () => {
  it("excludes emptied spools and sorts low/out first", () => {
    const stash: StashFilament[] = [
      {
        id: "st-1",
        reagent_id: "r-pla-black",
        colors: [{ name: "Matte Charcoal", spools: 0, keep_stocked: { min_spools: 2 } }],
      },
    ];
    const spools: SpoolRecord[] = [
      { id: "sp-1", reagent_id: "r-pla-black", color: "Matte Charcoal", weight_g: 1000, remaining_g: 1000 },
      { id: "sp-2", reagent_id: "r-pla-black", color: "Matte Charcoal", weight_g: 1000, remaining_g: 0, emptied: "2026-12-01" },
      { id: "sp-3", reagent_id: "r-petg-black", color: "Midnight Black", weight_g: 1000, remaining_g: 1000 },
    ];
    const rows = filterAndSortInventory(buildInventoryRows(baseData({ stash, spools })), "low", "");
    assert.equal(rows.length, 2);
    assert.equal(rows[0].reagentId, "r-pla-black");
    assert.equal(rows[0].unopened, 1);
    assert.equal(rows[0].status, "low");
    assert.equal(rows[1].reagentId, "r-petg-black");
    assert.equal(rows[1].status, "ok");
  });

  it("uses filament color.hexes in countByColorFamily and checkDoIHave", () => {
    const data = baseData({
      spools: [
        { id: "sp-m1", reagent_id: "r-multi", color: "Mystery Blend", weight_g: 1000, remaining_g: 1000 },
      ],
    });
    const counts = countByColorFamily(data.spools, undefined, data.stash, data.reagents);
    assert.equal(counts.uniqueTotal, 1);
    assert.equal(counts.byFamily.Black, 1);
    assert.equal(counts.byFamily.White, 1);

    const check = checkDoIHave(data, { colorFamily: "Black", material: "PLA" });
    assert.equal(check.exactUnopened, 1);
    assert.equal(check.sameColorTotal, 1);
  });

  it("checkDoIHave checks exact filament match, zero-spool minimum, and 'No minimum set.'", () => {
    const stash: StashFilament[] = [
      {
        id: "st-petg",
        reagent_id: "r-petg-black",
        colors: [{ name: "Midnight Black", spools: 0, keep_stocked: { min_spools: 1 } }],
      },
    ];
    const data = baseData({
      stash,
      spools: [
        { id: "sp-p1", reagent_id: "r-pla-black", color: "Matte Charcoal", weight_g: 1000, remaining_g: 1000 },
      ],
    });

    // Matched filament with 0 spools left and min_spools: 1
    const zeroMin = checkDoIHave(data, { reagentId: "r-petg-black", reagentColor: "Midnight Black" });
    assert.match(zeroMin.exactLine, /Glassbrook High-Flow PETG \(Midnight Black\): 0 unopened, 0 open \(0 g\)\./);
    assert.equal(zeroMin.verdict, "None on hand — below your minimum.");

    // Unconfigured minimum says "No minimum set." instead of "enough"
    const noMin = checkDoIHave(data, { reagentId: "r-pla-black", reagentColor: "Matte Charcoal" });
    assert.equal(noMin.verdict, "No minimum set.");
  });

  it("buildSuggestions uses the filament's own spool size and doesn't duplicate days-left", () => {
    const stash: StashFilament[] = [
      {
        id: "st-tpu",
        reagent_id: "r-tpu-clear",
        colors: [{ name: "Clear Natural", spools: 0, keep_stocked: { min_g: 900 } }],
      },
    ];
    const suggestions = buildSuggestions(baseData({ stash }));
    assert.equal(suggestions.length, 1);
    assert.equal(suggestions[0].spoolWeightG, 500);
    assert.equal(suggestions[0].suggestedQty, 2); // ceil(900 / 500) = 2
    assert.equal(suggestions[0].daysLeftLabel, "not enough prints yet to tell");
    assert.ok(!suggestions[0].reason.includes("days left"));
  });

  it("isOnShoppingList detects open matching items and ignores ticked/deleted ones", () => {
    const items: StoredRecord<ShoppingItem>[] = [
      {
        path: "shopping/a.json",
        version: "v1",
        record: { id: "a", name: "Matte PLA", reagent_id: "r-pla-black", color: "Matte Charcoal", qty: 1 },
      },
      {
        path: "shopping/b.json",
        version: "v1",
        record: { id: "b", name: "PETG", reagent_id: "r-petg-black", color: "Midnight Black", qty: 1, ticked: true },
      },
    ];
    assert.equal(isOnShoppingList(items, "r-pla-black", "Matte Charcoal"), true);
    assert.equal(isOnShoppingList(items, "r-petg-black", "Midnight Black"), false);
  });

  it("mergeShoppingItems keeps deleted_at, newest tick, and preserves bought_at/bought_spools/bought_place", () => {
    const olderWithBought: ShoppingItem = {
      id: "it-1",
      name: "TPU",
      qty: 1,
      ticked: true,
      ticked_at: "2026-12-20T10:00:00Z",
      bought_at: "2026-12-20T10:01:00Z",
      bought_spools: ["it-1-sp-1"],
      bought_place: "drybox-a",
    };
    const newerWithoutBought: ShoppingItem = {
      id: "it-1",
      name: "TPU",
      qty: 1,
      ticked: false,
      ticked_at: "2026-12-21T10:00:00Z",
    };
    const merged = mergeShoppingItems(olderWithBought, newerWithoutBought);
    assert.equal(merged.ticked, false);
    assert.equal(merged.bought_at, "2026-12-20T10:01:00Z");
    assert.deepEqual(merged.bought_spools, ["it-1-sp-1"]);
    assert.equal(merged.bought_place, "drybox-a");
  });

  it("planBoughtSpools refuses missing/unknown filament and uses catalog size + place", () => {
    const data = baseData();
    const handItem: ShoppingItem = { id: "hand-1", name: "Pretty Teal thing", qty: 1 };
    assert.throws(() =>
      planBoughtSpools(handItem, {
        reagents: data.reagents,
        qty: 1,
        existingSpoolIds: [],
      }),
    );
    assert.throws(() =>
      planBoughtSpools(handItem, {
        reagents: data.reagents,
        reagentId: "does-not-exist",
        qty: 1,
        existingSpoolIds: [],
      }),
    );

    const tpuItem: ShoppingItem = {
      id: "tpu-item",
      name: "BendCraft TPU 95A",
      reagent_id: "r-tpu-clear",
      color: "Clear Natural",
      qty: 2,
    };
    const plan = planBoughtSpools(tpuItem, {
      reagents: data.reagents,
      qty: 2,
      store: "Micro Center",
      placeId: "drybox-a",
      existingSpoolIds: [],
      nowIso: "2026-12-24T12:00:00Z",
    });
    assert.deepEqual(plan.plannedIds, ["tpu-item-sp-1", "tpu-item-sp-2"]);
    assert.equal(plan.spools[0].weight_g, 500);
    assert.equal(plan.spools[0].spool_weight_g, 180);
    assert.equal(plan.spools[0].store, "Micro Center");
    assert.deepEqual(plan.spools[0].location, { place: "drybox-a" });
    assert.deepEqual(plan.updatedItem.bought_spools, ["tpu-item-sp-1", "tpu-item-sp-2"]);
  });

  it("executeBoughtFlow: item save fails -> 0 spools created", async () => {
    const data = baseData();
    const item: ShoppingItem = { id: "buy-fail", name: "TPU", reagent_id: "r-tpu-clear", qty: 2 };
    const plan = planBoughtSpools(item, { reagents: data.reagents, qty: 2, existingSpoolIds: [] });
    const created: string[] = [];
    const outcome = await executeBoughtFlow(plan, true, {
      saveItem: async () => {
        throw new Error("shopping/x.json changed since it was read (edited on another computer?). Reload and try again.");
      },
      saveSpool: async (sp) => {
        created.push(sp.id);
        return { path: `spools/${sp.id}.json`, version: "v1", record: sp };
      },
    });
    assert.equal(outcome.status, "conflict");
    assert.equal(created.length, 0);
  });

  it("executeBoughtFlow: 3rd of 5 spools fails -> retry creates only missing spools", async () => {
    const data = baseData();
    const item: ShoppingItem = { id: "buy-5", name: "TPU", reagent_id: "r-tpu-clear", qty: 5 };
    const plan = planBoughtSpools(item, { reagents: data.reagents, qty: 5, existingSpoolIds: [] });
    const savedOnServer = new Set<string>();
    let calls = 0;

    const first = await executeBoughtFlow(plan, true, {
      saveItem: async (it) => ({ path: "shopping/buy-5.json", version: "v2", record: it }),
      saveSpool: async (sp) => {
        calls += 1;
        if (calls === 3) throw new Error("disk busy");
        savedOnServer.add(sp.id);
        return { path: `spools/${sp.id}.json`, version: "v1", record: sp };
      },
    });
    assert.equal(first.status, "partial");
    assert.equal(first.createdSpools.length, 4);
    assert.deepEqual(first.failedIds, ["buy-5-sp-3"]);

    // Retry ("Finish adding") sees the 4 saved spools and only creates the 1 missing ID.
    const retryPlan = planBoughtSpools(first.savedItem!.record, {
      reagents: data.reagents,
      qty: 5,
      existingSpoolIds: [...savedOnServer],
    });
    assert.deepEqual(retryPlan.missingIds, ["buy-5-sp-3"]);
    const second = await executeBoughtFlow(retryPlan, false, {
      saveItem: async () => {
        throw new Error("should not re-save item");
      },
      saveSpool: async (sp) => {
        savedOnServer.add(sp.id);
        return { path: `spools/${sp.id}.json`, version: "v1", record: sp };
      },
    });
    assert.equal(second.status, "done");
    assert.equal(second.createdSpools.length, 1);
    assert.equal(savedOnServer.size, 5);
  });

  it("executeBoughtFlow: two devices racing -> second gets conflict and adds 0 spools", async () => {
    const data = baseData();
    const item: ShoppingItem = { id: "race-1", name: "TPU", reagent_id: "r-tpu-clear", qty: 2 };
    let version = "v1";
    const spoolsCreated: string[] = [];

    const saveItemWithVersion = (expected: string) => async (it: ShoppingItem) => {
      if (expected !== version) throw new Error("shopping/race-1.json changed since it was read (edited on another computer?). Reload and try again.");
      version = "v2";
      return { path: "shopping/race-1.json", version, record: it };
    };
    const saveSpool = async (sp: SpoolRecord) => {
      spoolsCreated.push(sp.id);
      return { path: `spools/${sp.id}.json`, version: "v1", record: sp };
    };

    const planA = planBoughtSpools(item, { reagents: data.reagents, qty: 2, existingSpoolIds: [] });
    const planB = planBoughtSpools(item, { reagents: data.reagents, qty: 2, existingSpoolIds: [] });

    const outA = await executeBoughtFlow(planA, true, { saveItem: saveItemWithVersion("v1"), saveSpool });
    const outB = await executeBoughtFlow(planB, true, { saveItem: saveItemWithVersion("v1"), saveSpool });

    assert.equal(outA.status, "done");
    assert.equal(outB.status, "conflict");
    assert.deepEqual(spoolsCreated, ["race-1-sp-1", "race-1-sp-2"]);
  });

  it("recognizes the library's own words for a changed record", () => {
    assert.equal(isChangedError("shopping/a.json changed since it was read (edited on another computer?). Reload and try again."), true);
    assert.equal(isChangedError("shopping/a.json already exists"), false);
    assert.equal(isChangedError("Can't reach the Hub"), false);
  });

  it("new spools continue the numbers of their own color", () => {
    const on = [
      { id: "tpu-clear-2", reagent_id: "r", color: "Clear" },
      { id: "milk-abc123-sp-7", reagent_id: "r", color: "clear" },
      { id: "tpu-red-9", reagent_id: "r", color: "Red" },
    ];
    assert.equal(nextSpoolNo(on, "r", "Clear"), 8);
    assert.equal(nextSpoolNo(on, "r", "Blue"), 1);
    assert.deepEqual(spoolIdsForItem("it", 2, 8), ["it-sp-8", "it-sp-9"]);
  });

  it("a spool saved by an earlier try isn't a failure, and one deleted later isn't missing", async () => {
    const data = baseData();
    const item: ShoppingItem = { id: "again", name: "TPU", reagent_id: "r-tpu-clear", qty: 2 };
    const plan = planBoughtSpools(item, { reagents: data.reagents, qty: 2, existingSpoolIds: [] });
    const out = await executeBoughtFlow(plan, false, {
      saveItem: async (it) => ({ path: "shopping/again.json", version: "v", record: it }),
      saveSpool: async (sp) => {
        if (sp.id === "again-sp-1") throw new Error("stash/spools/again-sp-1.json already exists");
        return { path: `stash/spools/${sp.id}.json`, version: "v", record: sp };
      },
    });
    assert.equal(out.status, "done");
    assert.deepEqual(missingBoughtIds(plan.updatedItem, new Set(["again-sp-1"])), ["again-sp-2"]);
    assert.deepEqual(missingBoughtIds({ ...plan.updatedItem, bought_done: true }, new Set()), []);
  });
});
