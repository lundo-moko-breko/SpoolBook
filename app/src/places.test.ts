import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import { harmedBy, materialMaxDryC, materialStorageRhMax } from "./drying.ts";
import {
  appendMove,
  applyUnitToFeed,
  applyUnitToPlace,
  capabilities,
  conditionsFor,
  effectiveFeedStorage,
  effectivePlaceStorage,
  formatConditionsLine,
  isContainer,
  isOnOrder,
  placeCapabilities,
  rhWarningFor,
  searchStorageUnits,
  spoolFeedWarnings,
} from "./places.pure.ts";
import type { Companion, Feed, Place, Reagent, SpoolRecord, StorageUnit, Ticket } from "./types.ts";

const storageUnitsJson = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../lore/core/added/storage-units.json"), "utf8"),
);
const CATALOG_UNITS: StorageUnit[] = storageUnitsJson.units;

const NOW = Date.parse("2026-12-22T12:00:00Z");

const room: Place = {
  id: "workshop",
  name: "Workshop",
  kind: "room",
  sensor: { source: "ble", id: "ble-room", name: "Workshop Govee" },
};

const shelf: Place = {
  id: "shelf-1",
  name: "Wire shelf",
  kind: "shelf",
  in: "workshop",
};

const dryBoxWithSensor: Place = {
  id: "dry-box-3",
  name: "Dry box 3",
  kind: "dry_box",
  in: "shelf-1",
  feed_port: "ptfe",
  sensor: { source: "ble", id: "ble-box-3", name: "Box 3 Govee" },
};

const dryBoxNoSensor: Place = {
  id: "dry-box-plain",
  name: "Cereal box 1",
  kind: "dry_box",
  in: "shelf-1",
  desiccant: { changed: "2026-12-20T12:00:00Z", every_days: 30 },
};

const vacuumBag: Place = {
  id: "vac-1",
  name: "Vacuum bag A",
  kind: "vacuum_bag",
  in: "dry-box-3",
};

const sensors = {
  "ble-room": { c: 22, rh: 46, at: "2026-12-22T11:55:00Z" },
  "ble-box-3": { c: 21, rh: 18, at: "2026-12-22T11:58:00Z" },
  "ble-s4": { c: 55, rh: 14, at: "2026-12-22T11:59:00Z" },
};

const spool = (location?: SpoolRecord["location"], extra: Partial<SpoolRecord> = {}): SpoolRecord => ({
  id: "sp-1",
  reagent_id: "petg-1",
  color: "Black",
  location,
  ...extra,
});

describe("containers & move history", () => {
  it("derives isContainer from kind without a new record type", () => {
    for (const k of ["dry_box", "feeder_box", "humidity_bin", "dryer", "vacuum_bag"]) {
      assert.equal(isContainer(k), true);
    }
    for (const k of ["site", "room", "shelf", "cabinet", "other"]) {
      assert.equal(isContainer(k), false);
    }
  });

  it("caps move history at 50 entries", () => {
    let moves = undefined as ReturnType<typeof appendMove> | undefined;
    for (let i = 0; i < 60; i++) {
      moves = appendMove(moves, { at: `2026-12-22T12:${String(i).padStart(2, "0")}:00Z`, to: `p-${i}` });
    }
    assert.equal(moves!.length, 50);
    assert.equal(moves![0].to, "p-10");
    assert.equal(moves![49].to, "p-59");
  });
});

describe("conditionsFor", () => {
  it("open spool in room inherits the room sensor", () => {
    const c = conditionsFor(spool({ place: "shelf-1" }), {
      places: [room, shelf],
      sensors,
      now: NOW,
    });
    assert.equal(c.source, "room");
    assert.equal(c.from_place_id, "workshop");
    assert.equal(c.rh, 46);
    assert.equal(c.c, 22);
  });

  it("sealed box with sensor inside a room with sensor uses the box's own sensor", () => {
    const c = conditionsFor(spool({ place: "dry-box-3" }), {
      places: [room, shelf, dryBoxWithSensor],
      sensors,
      now: NOW,
    });
    assert.equal(c.source, "sensor");
    assert.equal(c.from_place_id, "dry-box-3");
    assert.equal(c.rh, 18);
    assert.equal(c.c, 21);
    assert.equal(
      formatConditionsLine(c, NOW),
      "Conditions: 18 %RH, 21 °C, from Dry box 3's sensor (2 min ago)",
    );
  });

  it("sealed box with no sensor returns an estimate (never the room's sensor)", () => {
    const c = conditionsFor(spool({ place: "dry-box-plain" }), {
      places: [room, shelf, dryBoxNoSensor],
      sensors,
      now: NOW,
    });
    assert.equal(c.source, "estimate");
    assert.equal(c.from_place_id, "dry-box-plain");
    assert.equal(c.no_sensor, true);
    assert.ok(c.rh != null && c.rh < 30);
    assert.match(formatConditionsLine(c, NOW), /no sensor/);
  });

  it("docked box with feed_port: 'ptfe' stays sealed; 'none' counts as open and uses room", () => {
    const printer: Companion = {
      id: "kobra",
      nickname: "Kobra",
      brand: "Anycubic",
      model: "Kobra S1",
      in: "workshop",
      feeds: [{ id: "ext", name: "Spool holder", kind: "holder", slots: 1 }],
    };
    const dockedPtfe: Place = {
      ...dryBoxWithSensor,
      id: "box-ptfe",
      docked: { companion: "kobra", feed: "ext", slot: 1 },
      feed_port: "ptfe",
    };
    const dockedOpen: Place = {
      ...dryBoxWithSensor,
      id: "box-open",
      in: undefined,
      docked: { companion: "kobra", feed: "ext", slot: 1 },
      feed_port: "none",
    };

    const cPtfe = conditionsFor(spool({ companion: "kobra", feed: "ext", slot: 1, box: "box-ptfe" }), {
      places: [room, shelf, dockedPtfe],
      companions: [printer],
      sensors,
      now: NOW,
    });
    assert.equal(cPtfe.source, "sensor");
    assert.equal(cPtfe.from_place_id, "box-ptfe");
    assert.equal(cPtfe.rh, 18);

    const cOpen = conditionsFor(spool({ companion: "kobra", feed: "ext", slot: 1, box: "box-open" }), {
      places: [room, dockedOpen],
      companions: [printer],
      sensors,
      now: NOW,
    });
    assert.equal(cOpen.source, "room");
    assert.equal(cOpen.from_place_id, "workshop");
    assert.equal(cOpen.rh, 46);
  });

  it("spool on a printer's spool holder uses the printer's room sensor", () => {
    const printer: Companion = {
      id: "a1",
      nickname: "A1",
      brand: "Bambu Lab",
      model: "A1",
      in: "workshop",
      feeds: [{ id: "holder", name: "Spool holder", kind: "holder", slots: 1 }],
    };
    const c = conditionsFor(spool({ companion: "a1", feed: "holder", slot: 1 }), {
      places: [room],
      companions: [printer],
      sensors,
      now: NOW,
    });
    assert.equal(c.source, "room");
    assert.equal(c.from_place_id, "workshop");
    assert.equal(c.rh, 46);
  });

  it("nested containers: vacuum bag inside a dry box stops at the vacuum bag", () => {
    const c = conditionsFor(spool({ place: "vac-1" }), {
      places: [room, shelf, dryBoxWithSensor, vacuumBag],
      sensors,
      now: NOW,
    });
    assert.equal(c.source, "estimate");
    assert.equal(c.from_place_id, "vac-1");
    assert.equal(c.no_sensor, true);
  });

  it("dryer docked to an unheated feed unit's slot (Sunlu S4 -> Flashforge IFS)", () => {
    const ad5x: Companion = {
      id: "ad5x",
      nickname: "AD5X",
      brand: "Flashforge",
      model: "AD5X",
      in: "workshop",
      feeds: [{ id: "ifs", name: "Flashforge IFS", kind: "unit", slots: 4, storage: "open" }],
    };
    const s4: Place = {
      id: "sunlu-s4-1",
      name: "SUNLU FilaDryer S4",
      kind: "dryer",
      feed_port: "ptfe",
      docked: { companion: "ad5x", feed: "ifs", slot: 2 },
      sensor: { source: "ble", id: "ble-s4", name: "S4 sensor" },
    };
    const c = conditionsFor(spool({ companion: "ad5x", feed: "ifs", slot: 2 }), {
      places: [room, s4],
      companions: [ad5x],
      sensors,
      now: NOW,
    });
    assert.equal(c.source, "sensor");
    assert.equal(c.from_place_id, "sunlu-s4-1");
    assert.equal(c.rh, 14);
    assert.equal(c.c, 55);
  });

  it("open multi-material units (Prusa MMU3 / Co Print KCM) inherit room conditions", () => {
    const prusa: Companion = {
      id: "mk4s",
      nickname: "MK4S",
      brand: "Prusa",
      model: "MK4S",
      in: "workshop",
      feeds: [{ id: "mmu3", name: "Prusa MMU3", kind: "unit", slots: 5, storage: "open" }],
    };
    const c = conditionsFor(spool({ companion: "mk4s", feed: "mmu3", slot: 3 }), {
      places: [room],
      companions: [prusa],
      sensors,
      now: NOW,
    });
    assert.equal(c.source, "room");
    assert.equal(c.from_place_id, "workshop");
    assert.equal(c.rh, 46);
  });

  it("disabled drying degrades effective storage from drying to desiccant/enclosed", () => {
    const kobra: Companion = {
      id: "kobra",
      nickname: "Kobra S1",
      brand: "Anycubic",
      model: "Kobra S1",
      in: "workshop",
      feeds: [
        {
          id: "ace1",
          name: "ACE Pro",
          kind: "unit",
          slots: 4,
          storage: "drying",
          can_dry: true,
          unit: { id: "ace-unit-1", model: "Anycubic ACE Pro", catalog_id: "anycubic-ace-pro" },
        },
      ],
    };
    const brokenDryerTicket: Ticket = {
      id: "t-ace-heater",
      schema: 1,
      title: "ACE dryer heater",
      status: "open",
      kind: "break_fix",
      companion: "kobra",
      feed: "ace1",
      unit_id: "ace-unit-1",
      disables: ["dry"],
      down: false,
      opened_at: "2026-12-22T10:00:00Z",
      activity: [],
    };

    assert.equal(effectiveFeedStorage(kobra, kobra.feeds![0], { tickets: [brokenDryerTicket] }), "desiccant");
    const cond = conditionsFor(spool({ companion: "kobra", feed: "ace1", slot: 1 }), {
      places: [room],
      companions: [kobra],
      tickets: [brokenDryerTicket],
      now: NOW,
    });
    assert.equal(cond.storage, "desiccant");
    assert.match(cond.drying_disabled ?? "", /ACE dryer heater/);

    const dryerPlace: Place = {
      id: "sh01-1",
      name: "Sovol SH01",
      kind: "dryer",
      storage: "drying",
      in: "workshop",
    };
    const placeTicket: Ticket = {
      id: "t-sh01",
      schema: 1,
      title: "SH01 fan dead",
      status: "open",
      kind: "break_fix",
      companion: "",
      place: "sh01-1",
      disables: ["dry"],
      down: false,
      opened_at: "2026-12-22T09:00:00Z",
      activity: [],
    };
    assert.equal(effectivePlaceStorage(dryerPlace, { tickets: [placeTicket] }), "enclosed");
  });
});

describe("capabilities & partial faults", () => {
  const aceFeed: Feed = {
    id: "ace-1",
    name: "Anycubic ACE Pro",
    kind: "unit",
    slots: 4,
    storage: "drying",
    can_dry: true,
    max_dry_c: 55,
    unit: { id: "unit-ace-42", model: "Anycubic ACE Pro", catalog_id: "anycubic-ace-pro" },
  };
  const printerA: Companion = {
    id: "kobra-a",
    nickname: "Kobra A",
    brand: "Anycubic",
    model: "Kobra S1",
    feeds: [aceFeed],
  };
  const printerB: Companion = {
    id: "kobra-b",
    nickname: "Kobra B",
    brand: "Anycubic",
    model: "Kobra S1 Max",
    feeds: [{ ...aceFeed, id: "ace-moved" }],
  };
  const openTicket: Ticket = {
    id: "t-heater",
    schema: 1,
    title: "ACE dryer heater",
    status: "open",
    kind: "break_fix",
    companion: "kobra-a",
    feed: "ace-1",
    unit_id: "unit-ace-42",
    disables: ["dry"],
    down: false,
    opened_at: "2026-12-22T08:00:00Z",
    activity: [],
  };

  it("open disables:['dry'] ticket blocks drying while keeping feeding enabled", () => {
    const caps = capabilities(printerA, aceFeed, { tickets: [openTicket], storageUnits: CATALOG_UNITS });
    assert.equal(caps.can_dry, false);
    assert.equal(caps.can_feed, true);
    assert.match(caps.disabled.dry.reason, /ACE dryer heater/);
    assert.match(caps.disabled.dry.reason, /22 Dec/);

    const resolved: Ticket = { ...openTicket, status: "resolved" };
    const capsAfter = capabilities(printerA, aceFeed, { tickets: [resolved], storageUnits: CATALOG_UNITS });
    assert.equal(capsAfter.can_dry, true);
    assert.equal(capsAfter.can_feed, true);
  });

  it("moving a feed unit to another printer carries its open ticket via unit.id", () => {
    const capsB = capabilities(printerB, printerB.feeds![0], {
      tickets: [openTicket],
      storageUnits: CATALOG_UNITS,
    });
    assert.equal(capsB.can_dry, false);
    assert.equal(capsB.can_feed, true);
    assert.equal(capsB.disabled.dry.ticket_id, "t-heater");
  });

  it("ticket on a dryer place disables that place's drying", () => {
    const dryer: Place = { id: "s4", name: "SUNLU S4", kind: "dryer", catalog_id: "sunlu-s4" };
    const t: Ticket = {
      id: "t-s4",
      schema: 1,
      title: "S4 PTC fault",
      status: "open",
      kind: "break_fix",
      companion: "",
      place: "s4",
      disables: ["dry"],
      down: false,
      opened_at: "2026-12-22T08:00:00Z",
      activity: [],
    };
    const caps = placeCapabilities(dryer, { tickets: [t], storageUnits: CATALOG_UNITS });
    assert.equal(caps.can_dry, false);
    assert.equal(caps.can_dry_for({ id: "pla", brand: "X", name: "PLA", family: "PLA", drying: { temp: 45 } }).status, "disabled");
  });
});

describe("unit catalog, drying temp, and spool limits", () => {
  it("ranks alias queries like 'ACE2' and 'ace 2 pro'", () => {
    const r1 = searchStorageUnits(CATALOG_UNITS, "ACE2");
    assert.ok(r1.length > 0);
    assert.equal(r1[0].id, "anycubic-ace-2-pro");

    const r2 = searchStorageUnits(CATALOG_UNITS, "ace 2 pro");
    assert.ok(r2.length > 0);
    assert.equal(r2[0].id, "anycubic-ace-2-pro");
  });

  it("checks can_dry_for against unit max temp (Sovol SH01 50 °C vs PETG 65 °C and PLA 45 °C)", () => {
    const sh01Place: Place = {
      id: "sh01",
      name: "Sovol SH01",
      kind: "dryer",
      ...applyUnitToPlace(CATALOG_UNITS.find((u) => u.id === "sovol-sh01")!),
    };
    const caps = placeCapabilities(sh01Place, { storageUnits: CATALOG_UNITS });
    assert.equal(caps.max_dry_c, 50);

    const petg: Reagent = { id: "petg", brand: "SUNLU", name: "PETG", family: "PETG", drying: { temp: 65, hours: 6 } };
    const pla: Reagent = { id: "pla", brand: "SUNLU", name: "PLA", family: "PLA", drying: { temp: 45, hours: 4 } };
    const mystery: Reagent = { id: "mystery", brand: "X", name: "Mystery", family: "Other" };

    const resPetg = caps.can_dry_for(petg);
    assert.equal(resPetg.status, "too_cool");
    assert.match(resPetg.reason ?? "", /50 °C/);
    assert.match(resPetg.reason ?? "", /65 °C/);
    assert.match(resPetg.reason ?? "", /still store and feed/);

    assert.equal(caps.can_dry_for(pla).status, "ok");
    assert.equal(caps.can_dry_for(mystery).status, "unknown");
  });

  it("picking a catalog unit fills feed fields and triggers spool_kind / max_spool_kg warnings", () => {
    const qidiUnit = CATALOG_UNITS.find((u) => u.id === "qidi-box")!;
    const qidiFeed = { id: "q1", ...applyUnitToFeed(qidiUnit) } as Feed;
    assert.equal(qidiFeed.slots, 4);
    assert.equal(qidiFeed.can_dry, true);
    assert.equal(qidiFeed.max_dry_c, 65);
    assert.ok(qidiFeed.unit?.id);

    const cardboardWarnings = spoolFeedWarnings({ spool_kind: "cardboard", weight_g: 1000 }, qidiFeed, CATALOG_UNITS);
    assert.equal(cardboardWarnings.length, 1);
    assert.match(cardboardWarnings[0], /cardboard/i);

    const mxUnit = CATALOG_UNITS.find((u) => u.id === "infimech-mx-pro-feeder")!;
    const mxFeed = { id: "mx1", ...applyUnitToFeed(mxUnit) } as Feed;
    assert.equal(mxFeed.slots, 8);
    assert.equal(mxFeed.can_dry, false);
    const heavyWarnings = spoolFeedWarnings({ spool_kind: "plastic", weight_g: 2000 }, mxFeed, CATALOG_UNITS);
    assert.equal(heavyWarnings.length, 1);
    assert.match(heavyWarnings[0], /1 kg/);
  });

  it("identifies on_order printers", () => {
    assert.equal(isOnOrder({ status: "on_order" }), true);
    assert.equal(isOnOrder({ status: "active" }), false);
    assert.equal(isOnOrder({}), false);
  });

  it("heated_slots limits can_dry_for to heated slots only", () => {
    const ams3hUnit = CATALOG_UNITS.find((u) => u.id === "bambu-ams-3h")!;
    assert.deepEqual(ams3hUnit.heated_slots, [1, 2]);
    const ams3hFeed = { id: "ams3h", ...applyUnitToFeed(ams3hUnit) } as Feed;
    const h3c: Companion = { id: "h3c", nickname: "H3C", brand: "Bambu Lab", model: "H3C", feeds: [ams3hFeed] };
    const caps = capabilities(h3c, ams3hFeed, { storageUnits: CATALOG_UNITS });
    const pa: Reagent = { id: "pa", brand: "X", name: "PA6", family: "PA", drying: { temp: 80, hours: 8 } };

    assert.equal(caps.can_dry_for(pa, 1).status, "ok");
    assert.equal(caps.can_dry_for(pa, 2).status, "ok");
    const slot3 = caps.can_dry_for(pa, 3);
    assert.equal(slot3.status, "cannot_dry");
    assert.match(slot3.reason ?? "", /Slot 3/);
    assert.match(slot3.reason ?? "", /1, 2/);

    const ams3pAddon = CATALOG_UNITS.find((u) => u.id === "bambu-ams-3p-dryer-addon")!;
    assert.deepEqual(ams3pAddon.heated_slots, [2, 4]);
    assert.equal(ams3pAddon.upgrades, "bambu-ams-3p");
  });

  it("flags RH above material storage_rh_max in conditionsFor and rhWarningFor", () => {
    const pa: Reagent = { id: "pa-1", brand: "X", name: "PA6", family: "PA" };
    assert.equal(materialStorageRhMax(pa), 15);
    const customRh: Reagent = { id: "pa-custom", brand: "X", name: "PA-CF", family: "PA", storage_rh_max: 10 };
    assert.equal(materialStorageRhMax(customRh), 10);

    const dampBox: Place = {
      id: "damp-box",
      name: "Box 2",
      kind: "dry_box",
      sensor: { source: "ble", id: "ble-damp", name: "Box 2" },
    };
    const cond = conditionsFor(spool({ place: "damp-box" }), {
      places: [dampBox],
      sensors: { "ble-damp": { c: 22, rh: 32, at: "2026-12-22T11:55:00Z" } },
      reagent: pa,
      now: NOW,
    });
    assert.equal(cond.storage_rh_max, 15);
    assert.equal(cond.rh_warning, "PA wants under 15 % RH; Box 2 is at 32 %");
    assert.equal(rhWarningFor({ source: "sensor", rh: 12, from_name: "Dry box" }, pa), undefined);
  });

  it("warns in harmedBy when drying temp exceeds drying.max_c or family max", () => {
    const pla: Reagent = { id: "pla-1", brand: "X", name: "PLA", family: "PLA" };
    assert.equal(materialMaxDryC(pla), 55);
    const explicit: Reagent = { id: "tpu-soft", brand: "X", name: "TPU 85A", family: "TPU", drying: { max_c: 50 } };
    assert.equal(materialMaxDryC(explicit), 50);

    const warned = harmedBy(60, [
      { slot: 0, material: "PLA" },
      { slot: 1, material: "TPU", max_c: 50 },
      { slot: 2, material: "PETG" },
    ]);
    assert.equal(warned.length, 2);
    assert.equal(warned[0].slot, 0);
    assert.equal(warned[0].max, 55);
    assert.equal(warned[1].slot, 1);
    assert.equal(warned[1].max, 50);
  });

  it("warns on oversized spools via max_spool_mm", () => {
    const amsUnit = CATALOG_UNITS.find((u) => u.id === "bambu-ams")!;
    const amsFeed = { id: "ams1", ...applyUnitToFeed(amsUnit) } as Feed;
    const warnings = spoolFeedWarnings(
      { spool_dia_mm: 215, spool_width_mm: 72 },
      amsFeed,
      CATALOG_UNITS,
    );
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Ø 202 × 68 mm/);
    assert.match(warnings[0], /Ø 215 × 72 mm/);
  });

  it("includes Creality Dry Box 2.0 -> Space Pi SE and splits Space Pi V2 Plus", () => {
    const db2 = CATALOG_UNITS.find((u) => u.id === "creality-filament-dry-box-2-0")!;
    assert.equal(db2.status, "discontinued");
    assert.equal(db2.successor, "creality-space-pi-se");
    assert.ok(CATALOG_UNITS.some((u) => u.id === "creality-space-pi-se"));

    const spp = CATALOG_UNITS.find((u) => u.id === "creality-space-pi-plus")!;
    assert.equal(spp.aliases?.includes("Space Pi V2 Plus"), false);
    const v2p = CATALOG_UNITS.find((u) => u.id === "creality-space-pi-v2-plus")!;
    assert.equal(v2p.dry_temps_c && !Array.isArray(v2p.dry_temps_c) ? v2p.dry_temps_c.max : undefined, 75);
  });
});
