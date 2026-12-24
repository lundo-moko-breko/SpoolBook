import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import {
  applyOfflineChangeToItem,
  applyOfflineQueueToCopyData,
  buildShoppingCopy,
  formatCopyAge,
  readShoppingCopy,
  SHOPPING_COPY_VERSION,
  syncOfflineQueue,
  type ShoppingOfflineChange,
} from "./shoppingCopy.pure.ts";
import type { ShoppingData } from "./shopping.pure.ts";
import type { ResolvedReagent, ShoppingItem, SpoolRecord, StashFilament, StoredRecord } from "./types.ts";

function makeReagent(id: string, brand: string, name: string, material: string): ResolvedReagent {
  return {
    id,
    reagent: {
      id,
      brand,
      name,
      family: material,
      material,
      // Poisoned extra fields that must NEVER appear in the offline copy:
      notes: "SECRET_REAGENT_NOTE",
      url: "https://example.invalid/secret",
      colors: [
        {
          name: "Matte Charcoal",
          hex: "#2C3036",
          packages: [{ weight_g: 1000, spool_weight_g: 210 }],
          gtins: ["0123456789012"],
          skus: ["PS-MC-01"],
        } as unknown as NonNullable<ResolvedReagent["reagent"]["colors"]>[number],
      ],
    } as ResolvedReagent["reagent"],
    hits: [],
    field_layers: {},
  };
}

function makeSampleData(): ShoppingData {
  const stash: StashFilament[] = [
    {
      id: "r-owned",
      reagent_id: "r-owned",
      price: 22.99,
      notes: "SECRET_STASH_NOTE",
      buy_again: "yes",
      colors: [
        {
          name: "Matte Charcoal",
          hex: "#2C3036",
          spools: 0,
          gtins: ["0123456789012"],
          keep_stocked: { min_spools: 2 },
        },
      ],
    } as StashFilament,
  ];
  const spools: SpoolRecord[] = [
    {
      id: "r-owned-matte-charcoal-1",
      reagent_id: "r-owned",
      color: "Matte Charcoal",
      hex: "#2C3036",
      weight_g: 1000,
      remaining_g: 750,
      opened: "2026-12-01",
      price: 19.5,
      store: "SECRET_STORE_NAME",
      notes: "SECRET_SPOOL_NOTE",
      location: { place: "shelf-wall" },
      moves: [{ at: "2026-12-01", to: "shelf-wall" }],
    },
    {
      id: "r-owned-matte-charcoal-empty",
      reagent_id: "r-owned",
      color: "Matte Charcoal",
      weight_g: 1000,
      remaining_g: 0,
      emptied: "2026-12-10",
    },
  ];
  const items: StoredRecord<ShoppingItem>[] = [
    {
      path: "shopping/item-1.json",
      version: "v1",
      record: {
        id: "item-1",
        schema: 1,
        reagent_id: "r-owned",
        brand: "PineSpool",
        material: "PLA",
        name: "PineSpool Matte PLA",
        color: "Matte Charcoal",
        hex: "#2C3036",
        qty: 2,
        price: 24.99,
        note: "SECRET_ITEM_NOTE",
        store: "SECRET_ITEM_STORE",
        store_url: "https://example.invalid/buy",
        updated_by: "SECRET_PERSON_NAME",
        address: "123 SECRET_STREET",
        token: "SECRET_TOKEN_XYZ",
        key: "SECRET_API_KEY",
      } as ShoppingItem,
    },
  ];
  return {
    reagents: [
      makeReagent("r-owned", "PineSpool", "Matte PLA", "PLA"),
      makeReagent("r-not-owned", "OtherBrand", "Unowned PETG", "PETG"),
    ],
    stash,
    spools,
    prints: [
      {
        id: "p1",
        start: "2026-12-20T10:00:00Z",
        title: "SECRET_PRINT_HISTORY",
        printer: "SECRET_PRINTER_NAME",
        filament: [{ reagent_id: "r-owned", color: "Matte Charcoal", g: 120 }],
      } as unknown as ShoppingData["prints"][number],
    ],
    items,
  };
}

describe("shoppingCopy.pure (Part E2)", () => {
  it("allow-lists fields and excludes prices, notes, printers, print history, keys, tokens, addresses, and people", () => {
    const data = makeSampleData();
    const copy = buildShoppingCopy(data, Date.parse("2026-12-24T14:20:00Z"), undefined, [
      { id: "shelf-wall", name: "Wall Shelf", kind: "shelf", default: true, address: "123 SECRET_PLACE_ADDR" } as never,
    ]);
    const json = JSON.stringify(copy);

    // Must contain only owned/on-list reagent, active spool, place name, and finished suggestion.
    assert.equal(copy.version, SHOPPING_COPY_VERSION);
    assert.equal(copy.reagents.length, 1);
    assert.equal(copy.reagents[0].id, "r-owned");
    assert.equal(copy.spools.length, 1);
    assert.equal(copy.places[0].name, "Wall Shelf");
    assert.equal(copy.suggestions.length, 1);

    // None of the forbidden secrets or fields may appear anywhere in the JSON.
    for (const forbidden of [
      "SECRET_REAGENT_NOTE",
      "SECRET_STASH_NOTE",
      "SECRET_SPOOL_NOTE",
      "SECRET_STORE_NAME",
      "SECRET_ITEM_NOTE",
      "SECRET_ITEM_STORE",
      "SECRET_PERSON_NAME",
      "SECRET_STREET",
      "SECRET_PLACE_ADDR",
      "SECRET_TOKEN_XYZ",
      "SECRET_API_KEY",
      "SECRET_PRINT_HISTORY",
      "SECRET_PRINTER_NAME",
      "22.99",
      "19.5",
      "24.99",
      "example.invalid",
      "\"price\"",
      "\"note\"",
      "\"notes\"",
      "\"prints\"",
      "\"printers\"",
      "\"updated_by\"",
      "\"moves\"",
      "\"store\"",
      "\"token\"",
      "\"address\"",
    ]) {
      assert.ok(!json.includes(forbidden), `Offline copy leaked forbidden text: ${forbidden}`);
    }
  });

  it("round-trips through JSON and rejects broken or newer versions cleanly", () => {
    const copy = buildShoppingCopy(makeSampleData(), Date.parse("2026-12-24T14:20:00Z"));
    const read = readShoppingCopy(JSON.stringify(copy));
    assert.equal(read.ok, true);
    if (read.ok) {
      assert.equal(read.data.reagents.length, 1);
      assert.equal(read.data.spools.length, 1);
      assert.equal(read.data.items.length, 1);
      assert.equal(read.data.prints.length, 0);
    }

    const broken = readShoppingCopy("{not valid json");
    assert.equal(broken.ok, false);
    if (!broken.ok) assert.equal(broken.message, "Connect once to refresh.");

    const newer = readShoppingCopy(JSON.stringify({ ...copy, version: SHOPPING_COPY_VERSION + 1 }));
    assert.equal(newer.ok, false);
    if (!newer.ok) {
      assert.equal(newer.reason, "newer_version");
      assert.equal(newer.message, "Connect once to refresh.");
    }
  });

  it("formats copy age banner and flags copies older than 7 days", () => {
    const now = Date.parse("2026-12-24T15:00:00Z");
    const today = formatCopyAge("2026-12-24T14:20:00Z", now);
    assert.equal(today.isStale, false);
    assert.match(today.label, /^Offline copy from today /);

    const old = formatCopyAge("2026-12-10T14:20:00Z", now);
    assert.equal(old.isStale, true);
    assert.match(old.label, /14 days old/);
  });

  it("preserves server price and note across offline tick, qty, and remove", () => {
    const serverItem: ShoppingItem = {
      id: "i1",
      schema: 1,
      name: "PineSpool Matte PLA",
      qty: 1,
      price: 21.5,
      note: "Keep this note",
      store: "Local Shop",
      ticked: false,
      ticked_at: "2026-12-24T10:00:00Z",
    };

    const ticked = applyOfflineChangeToItem(serverItem, {
      entry_id: "e1",
      item_id: "i1",
      at: "2026-12-24T11:00:00Z",
      kind: "tick",
      patch: { ticked: true, ticked_at: "2026-12-24T11:00:00Z" },
    });
    assert.equal(ticked?.ticked, true);
    assert.equal(ticked?.price, 21.5);
    assert.equal(ticked?.note, "Keep this note");
    assert.equal(ticked?.store, "Local Shop");

    const qtyChanged = applyOfflineChangeToItem(ticked!, {
      entry_id: "e2",
      item_id: "i1",
      at: "2026-12-24T11:05:00Z",
      kind: "qty",
      patch: { qty: 3 },
    });
    assert.equal(qtyChanged?.qty, 3);
    assert.equal(qtyChanged?.price, 21.5);
    assert.equal(qtyChanged?.note, "Keep this note");

    const removed = applyOfflineChangeToItem(qtyChanged!, {
      entry_id: "e3",
      item_id: "i1",
      at: "2026-12-24T11:10:00Z",
      kind: "remove",
      patch: { deleted_at: "2026-12-24T11:10:00Z" },
    });
    assert.equal(removed?.deleted_at, "2026-12-24T11:10:00Z");

    // Removed stays removed even if an older or newer tick arrives.
    const afterRemove = applyOfflineChangeToItem(removed!, {
      entry_id: "e4",
      item_id: "i1",
      at: "2026-12-24T12:00:00Z",
      kind: "tick",
      patch: { ticked: false, ticked_at: "2026-12-24T12:00:00Z" },
    });
    assert.equal(afterRemove, null);
  });

  it("handles tick conflicts both ways by change time (not send time) and applies each entry once", () => {
    const serverNewer: ShoppingItem = {
      id: "i1",
      name: "PLA",
      qty: 1,
      ticked: true,
      ticked_at: "2026-12-24T12:00:00Z",
    };
    const olderOffline: ShoppingOfflineChange = {
      entry_id: "e-old",
      item_id: "i1",
      at: "2026-12-24T11:00:00Z",
      kind: "tick",
      patch: { ticked: false, ticked_at: "2026-12-24T11:00:00Z" },
    };
    assert.equal(applyOfflineChangeToItem(serverNewer, olderOffline), null);

    const newerOffline: ShoppingOfflineChange = {
      entry_id: "e-new",
      item_id: "i1",
      at: "2026-12-24T13:00:00Z",
      kind: "tick",
      patch: { ticked: false, ticked_at: "2026-12-24T13:00:00Z" },
    };
    const applied = applyOfflineChangeToItem(serverNewer, newerOffline);
    assert.equal(applied?.ticked, false);

    // Same entry applied twice via queue overlay changes nothing.
    const list: StoredRecord<ShoppingItem>[] = [
      { path: "shopping/i1.json", version: "v1", record: serverNewer },
    ];
    const once = applyOfflineQueueToCopyData(list, [newerOffline]);
    const twice = applyOfflineQueueToCopyData(list, [newerOffline, newerOffline]);
    assert.deepEqual(once, twice);
  });

  it("syncOfflineQueue retries on the library's REAL conflict error text and keeps failed entries", async () => {
    let serverRecord: StoredRecord<ShoppingItem> = {
      path: "shopping/i1.json",
      version: "v1",
      record: {
        id: "i1",
        schema: 1,
        name: "PineSpool Matte PLA",
        qty: 1,
        price: 22,
        note: "Must survive",
        ticked: false,
        ticked_at: "2026-12-24T10:00:00Z",
      },
    };
    let attempt = 0;
    const confirmed: string[] = [];

    const queue: ShoppingOfflineChange[] = [
      {
        entry_id: "e-conflict",
        item_id: "i1",
        at: "2026-12-24T11:00:00Z",
        kind: "tick",
        patch: { ticked: true, ticked_at: "2026-12-24T11:00:00Z" },
      },
      {
        entry_id: "e-fail",
        item_id: "i2",
        at: "2026-12-24T11:05:00Z",
        kind: "add",
        patch: { name: "New Spool", qty: 1 },
      },
    ];

    const res = await syncOfflineQueue(queue, {
      listItems: async () => [serverRecord],
      saveItem: async (item) => {
        if (item.id === "i1") {
          attempt += 1;
          if (attempt === 1) {
            // Exact message from crates/spoolbook-core/src/error.rs:21
            throw new Error("shopping/i1.json changed since it was read (edited on another computer?). Reload and try again.");
          }
          serverRecord = { path: "shopping/i1.json", version: "v2", record: item };
          return serverRecord;
        }
        throw new Error("Can't reach the Hub");
      },
      confirmEntry: async (id) => {
        confirmed.push(id);
      },
    });

    assert.equal(attempt, 2);
    assert.deepEqual(confirmed, ["e-conflict"]);
    assert.equal(serverRecord.record.ticked, true);
    assert.equal(serverRecord.record.price, 22);
    assert.equal(serverRecord.record.note, "Must survive");
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].entry.entry_id, "e-fail");
    assert.match(res.failed[0].reason, /Can't reach the Hub/);
  });

  it("measures copy size for 50, 500, and 5,000 spools", () => {
    for (const count of [50, 500, 5000]) {
      const base = makeSampleData();
      const spools: SpoolRecord[] = Array.from({ length: count }, (_, i) => ({
        id: `r-owned-matte-charcoal-${i + 1}`,
        reagent_id: "r-owned",
        color: "Matte Charcoal",
        hex: "#2C3036",
        weight_g: 1000,
        remaining_g: (i % 10) * 100,
        location: { place: "shelf-wall" },
      }));
      const copy = buildShoppingCopy({ ...base, spools }, Date.parse("2026-12-24T14:20:00Z"), undefined, [
        { id: "shelf-wall", name: "Wall Shelf", kind: "shelf" },
      ]);
      const raw = Buffer.byteLength(JSON.stringify(copy), "utf8");
      const gz = gzipSync(JSON.stringify(copy)).byteLength;
      assert.ok(raw > 0 && gz > 0);
      console.log(`[copy-size] ${count} spools: raw=${raw} B, gzip=${gz} B`);
    }
  });
});
