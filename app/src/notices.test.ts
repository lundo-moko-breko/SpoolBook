import assert from "node:assert/strict";
import test from "node:test";
import {
  colorAlerts,
  filamentAlerts,
  NOTICE_KINDS,
  planExposedNotices,
  reconcileExposedNotices,
  spoolAlerts,
  type NoticeRec,
} from "./notices.pure.ts";
import type { Companion, Notice, Place, ResolvedReagent, SpoolRecord, StashFilament, StoredRecord } from "./types.ts";

const NOW = Date.parse("2026-12-21T12:00:00.000Z");

const wrap = <T,>(id: string, record: T): StoredRecord<T> => ({
  path: `${id}.json`,
  version: "1",
  record,
});

const petgReagent: ResolvedReagent = {
  id: "sunlu-petg",
  reagent: {
    id: "sunlu-petg",
    brand: "SUNLU",
    name: "PETG",
    family: "PETG",
  },
  hits: [],
  field_layers: {},
};

const plaReagent: ResolvedReagent = {
  id: "bambu-pla",
  reagent: {
    id: "bambu-pla",
    brand: "Bambu Lab",
    name: "PLA Basic",
    family: "PLA",
  },
  hits: [],
  field_layers: {},
};

const dryBox = wrap<Place>("dry-box", {
  id: "dry-box",
  name: "Dry Box A",
  kind: "dry_box",
});

const openShelf = wrap<Place>("shelf-1", {
  id: "shelf-1",
  name: "Open Shelf",
  kind: "shelf",
});

const stashList: StoredRecord<StashFilament>[] = [
  wrap("stash-petg", { id: "sunlu-petg", reagent_id: "sunlu-petg", colors: [{ name: "Orange", spools: 0 }] }),
  wrap("stash-pla", { id: "bambu-pla", reagent_id: "bambu-pla", colors: [{ name: "Jade White", spools: 0 }] }),
];

const companions: StoredRecord<Companion>[] = [];

const spoolName = (s: SpoolRecord) => {
  const r = [petgReagent, plaReagent].find((x) => x.id === s.reagent_id)?.reagent;
  const no = s.id.match(/-(\d+)$/)?.[1];
  return `${r ? `${r.brand} ${r.name}` : s.reagent_id} ${s.color}${no ? ` #${no}` : ""}`;
};

test("NOTICE_KINDS defines spool_exposed", () => {
  assert.equal(NOTICE_KINDS.spool_exposed.label, "Open too long");
  assert.equal(NOTICE_KINDS.spool_exposed.icon, "flask");
});

test("planExposedNotices raises condition notice for exposed spool and skips dry/unopened/fresh spools", () => {
  const exposedPetg = wrap<SpoolRecord>("sp-petg-1", {
    id: "sp-petg-1",
    reagent_id: "sunlu-petg",
    color: "Orange",
    opened: "2026-11-20", // 31 days in open air (> 14-day PETG limit)
    location: { place: "shelf-1" },
  });
  const dryPetg = wrap<SpoolRecord>("sp-petg-2", {
    id: "sp-petg-2",
    reagent_id: "sunlu-petg",
    color: "Black",
    opened: "2026-11-01",
    location: { place: "dry-box" },
  });
  const freshPla = wrap<SpoolRecord>("sp-pla-1", {
    id: "sp-pla-1",
    reagent_id: "bambu-pla",
    color: "Jade White",
    opened: "2026-12-10", // 11 days (< 30-day PLA limit)
    location: { place: "shelf-1" },
  });
  const unopenedPetg = wrap<SpoolRecord>("sp-petg-3", {
    id: "sp-petg-3",
    reagent_id: "sunlu-petg",
    color: "White",
    location: { place: "shelf-1" },
  });

  const planned = planExposedNotices(
    {
      spools: [exposedPetg, dryPetg, freshPla, unopenedPetg],
      stash: stashList,
      companions,
      places: [dryBox, openShelf],
      reagents: [petgReagent, plaReagent],
      spoolName,
    },
    NOW,
  );

  assert.equal(planned.length, 1);
  const n = planned[0];
  assert.equal(n.id, "exposed-sp-petg-1");
  assert.equal(n.kind, "spool_exposed");
  assert.equal(n.level, "info");
  assert.equal(n.mode, "condition");
  assert.deepEqual(n.about, { spool: "sp-petg-1" });
  assert.deepEqual(n.link, {
    page: "my-filaments",
    focus: "sunlu-petg#sp-petg-1",
    label: "Open the filament",
  });
  assert.match(n.title, /SUNLU PETG Orange #1/);
  assert.match(n.text ?? "", /31 days/);
});

test("reconcileExposedNotices clears notice when spool returns to dry storage or is used up", () => {
  const exposedSpool = wrap<SpoolRecord>("sp-petg-1", {
    id: "sp-petg-1",
    reagent_id: "sunlu-petg",
    color: "Orange",
    opened: "2026-11-20",
    location: { place: "shelf-1" },
  });

  const baseInputs = {
    stash: stashList,
    companions,
    places: [dryBox, openShelf],
    reagents: [petgReagent],
    spoolName,
  };

  // Step 1: raised
  const pass1 = reconcileExposedNotices([], { ...baseInputs, spools: [exposedSpool] }, NOW);
  assert.equal(pass1.raise.length, 1);
  assert.equal(pass1.remove.length, 0);

  const activeNotice: NoticeRec = wrap("notices/exposed-sp-petg-1", pass1.raise[0]);

  // Step 2: returned to dry storage -> auto-removed
  const driedSpool = wrap<SpoolRecord>("sp-petg-1", {
    ...exposedSpool.record,
    location: { place: "dry-box" },
  });
  const pass2 = reconcileExposedNotices([activeNotice], { ...baseInputs, spools: [driedSpool] }, NOW);
  assert.equal(pass2.raise.length, 0);
  assert.equal(pass2.remove.length, 1);
  assert.equal(pass2.remove[0].record.id, "exposed-sp-petg-1");

  // Step 3: marked used up -> also auto-removed
  const usedSpool = wrap<SpoolRecord>("sp-petg-1", {
    ...exposedSpool.record,
    emptied: "2026-12-21",
  });
  const pass3 = reconcileExposedNotices([activeNotice], { ...baseInputs, spools: [usedSpool] }, NOW);
  assert.equal(pass3.raise.length, 0);
  assert.equal(pass3.remove.length, 1);
  assert.equal(pass3.remove[0].record.id, "exposed-sp-petg-1");
});

test("spoolAlerts, filamentAlerts, and colorAlerts aggregate generic open notices", () => {
  const spools: StoredRecord<SpoolRecord>[] = [
    wrap("sp-petg-1", { id: "sp-petg-1", reagent_id: "sunlu-petg", color: "Orange" }),
    wrap("sp-petg-2", { id: "sp-petg-2", reagent_id: "sunlu-petg", color: "Black" }),
    wrap("sp-pla-1", { id: "sp-pla-1", reagent_id: "bambu-pla", color: "Jade White" }),
  ];

  const notices: NoticeRec[] = [
    wrap<Notice>("n1", {
      id: "exposed-sp-petg-1",
      kind: "spool_exposed",
      level: "info",
      mode: "condition",
      title: "Open too long",
      at: "2026-12-21T10:00:00Z",
      about: { spool: "sp-petg-1" },
    }),
    wrap<Notice>("n2", {
      id: "low-sp-petg-1",
      kind: "spool_low",
      level: "warning",
      mode: "condition",
      title: "Running low",
      at: "2026-12-21T11:00:00Z",
      about: { spool: "sp-petg-1" },
    }),
    wrap<Notice>("n3", {
      id: "exposed-sp-petg-2-cleared",
      kind: "spool_exposed",
      level: "info",
      mode: "condition",
      title: "Cleared alert",
      at: "2026-12-20T10:00:00Z",
      cleared_at: "2026-12-20T12:00:00Z",
      about: { spool: "sp-petg-2" },
    }),
  ];

  // Single spool with two open notices escalates to warning
  const s1 = spoolAlerts(notices, "sp-petg-1");
  assert.ok(s1);
  assert.equal(s1.count, 2);
  assert.equal(s1.level, "warning");
  assert.equal(s1.tooltip, "2 alerts: open too long, filament running low");

  // Cleared notice on sp-petg-2 is ignored
  assert.equal(spoolAlerts(notices, "sp-petg-2"), null);

  // Filament-level aggregation rolls up spools of sunlu-petg
  const filPetg = filamentAlerts(notices, spools, "sunlu-petg");
  assert.ok(filPetg);
  assert.equal(filPetg.count, 2);
  assert.equal(filPetg.level, "warning");

  // Filament with no open notices returns null
  assert.equal(filamentAlerts(notices, spools, "bambu-pla"), null);

  // Color-level aggregation matches Orange (case-insensitive) and skips Black
  const orange = colorAlerts(notices, spools, "sunlu-petg", "orange");
  assert.ok(orange);
  assert.equal(orange.count, 2);
  assert.equal(colorAlerts(notices, spools, "sunlu-petg", "Black"), null);
});
