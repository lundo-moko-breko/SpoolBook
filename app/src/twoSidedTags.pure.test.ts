import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkSecondChip,
  chipLast4,
  decideRuneWrite,
  findChipLabel,
  listSpoolTags,
  liveChipUids,
  rankSpoolsForTag,
  retireOneRune,
  writeModeFor,
} from "./twoSidedTags.pure.ts";
import type { LabelRecord, SpoolRecord } from "./types.ts";

const makeSpool = (overrides: Partial<SpoolRecord> & { id: string }): { record: SpoolRecord } => ({
  record: {
    reagent_id: "anycubic:pla",
    color: "Black",
    ...overrides,
  },
});

const makeLabel = (id: string, targetSpoolId: string | undefined, uid: string): { record: LabelRecord } => ({
  record: {
    id,
    ...(targetSpoolId ? { target: { kind: "spool", id: targetSpoolId } } : {}),
    aliases: [`nfc:${uid}`],
  },
});

test("chipLast4 formats last 4 alphanumeric characters in uppercase", () => {
  assert.equal(chipLast4("04:aa:bb:cc:dd:ee:01"), "EE01");
  assert.equal(chipLast4("04aabbccddee01"), "EE01");
  assert.equal(chipLast4("ab12"), "AB12");
  assert.equal(chipLast4("a1"), "A1");
});

test("two linked chips both find the spool; removing one leaves the other; moving one leaves the first spool's other chip alone", () => {
  const s1 = makeSpool({ id: "spool-1" });
  const s2 = makeSpool({ id: "spool-2" });
  let labels = [
    makeLabel("L00001", "spool-1", "04AA0000000001"),
    makeLabel("L00002", "spool-1", "04AA0000000002"),
  ];

  // Either chip finds spool-1.
  assert.equal(findChipLabel(labels, "04aa0000000001")?.record.target?.id, "spool-1");
  assert.equal(findChipLabel(labels, "04AA0000000002")?.record.target?.id, "spool-1");
  assert.deepEqual(liveChipUids(s1.record, labels), ["04AA0000000001", "04AA0000000002"]);

  // Removing chip 1 leaves chip 2 linked.
  labels = labels.map((l) => (l.record.id === "L00001" ? { record: { ...l.record, target: undefined } } : l));
  assert.equal(findChipLabel(labels, "04AA0000000001")?.record.target, undefined);
  assert.equal(findChipLabel(labels, "04AA0000000002")?.record.target?.id, "spool-1");
  assert.deepEqual(liveChipUids(s1.record, labels), ["04AA0000000002"]);

  // Restore both on spool-1, then move chip 1 to spool-2.
  labels = [
    makeLabel("L00001", "spool-2", "04AA0000000001"),
    makeLabel("L00002", "spool-1", "04AA0000000002"),
  ];
  assert.equal(findChipLabel(labels, "04AA0000000001")?.record.target?.id, "spool-2");
  assert.equal(findChipLabel(labels, "04AA0000000002")?.record.target?.id, "spool-1");
  assert.deepEqual(liveChipUids(s1.record, labels), ["04AA0000000002"]);
  assert.deepEqual(liveChipUids(s2.record, labels), ["04AA0000000001"]);
});

test("checkSecondChip rejects same tag twice", () => {
  const res = checkSecondChip({
    firstUids: ["04AABBCCDDEE01"],
    newUid: "04aabbccddee01",
  });
  assert.equal(res.kind, "same_tag");
  if (res.kind === "same_tag") {
    assert.equal(res.message, "That's the same tag. Turn the spool over.");
  }
});

test("checkSecondChip rejects a tag already on another spool and names it", () => {
  const res = checkSecondChip({
    firstUids: ["04AABBCCDDEE01"],
    newUid: "04AABBCCDDEE02",
    ownerSpoolId: "spool-7",
    ownerName: "Anycubic PLA Black #7",
    currentSpoolId: "spool-3",
  });
  assert.equal(res.kind, "other_spool");
  if (res.kind === "other_spool") {
    assert.match(res.message, /Anycubic PLA Black #7/);
    assert.equal(res.ownerSpoolId, "spool-7");
  }
});

test("checkSecondChip asks before linking when SKU or material differs", () => {
  const skuDiff = checkSecondChip({
    firstUids: ["04AABBCCDDEE01"],
    newUid: "04AABBCCDDEE02",
    firstFacts: { brand: "Anycubic", material: "PLA", sku: "AHPL-001" },
    newFacts: { brand: "Anycubic", material: "PLA", sku: "AHPL-999", summary: "Anycubic PLA SKU AHPL-999" },
  });
  assert.equal(skuDiff.kind, "diff_facts");
  if (skuDiff.kind === "diff_facts") {
    assert.equal(skuDiff.reason, "sku");
    assert.match(skuDiff.message, /This tag says Anycubic PLA SKU AHPL-999\. Is it the same spool\?/);
  }

  const matDiff = checkSecondChip({
    firstUids: ["04AABBCCDDEE01"],
    newUid: "04AABBCCDDEE02",
    firstFacts: { brand: "Anycubic", material: "PLA" },
    newFacts: { brand: "Anycubic", material: "PETG" },
  });
  assert.equal(matDiff.kind, "diff_facts");
  if (matDiff.kind === "diff_facts") {
    assert.equal(matDiff.reason, "material");
    assert.match(matDiff.message, /Is it the same spool\?/);
  }

  const same = checkSecondChip({
    firstUids: ["04AABBCCDDEE01"],
    newUid: "04AABBCCDDEE02",
    firstFacts: { brand: "Anycubic", material: "PLA", sku: "AHPL-001" },
    newFacts: { brand: "Anycubic", material: "PLA", sku: "ahpl-001" },
  });
  assert.equal(same.kind, "ok");
});

test("two spools of the same filament: rankSpoolsForTag orders 1-chip first, then 0-chip, and skips emptied spools", () => {
  const noChip = makeSpool({ id: "spool-1" });
  const oneChip = makeSpool({ id: "spool-2" });
  const emptied = makeSpool({ id: "spool-3", emptied: "2026-12-01" });
  const otherColor = makeSpool({ id: "spool-4", color: "White" });
  const labels = [makeLabel("L00002", "spool-2", "04AA0000000002")];

  const ranked = rankSpoolsForTag([noChip, oneChip, emptied, otherColor], labels, "anycubic:pla", "black");
  assert.deepEqual(
    ranked.map((x) => ({ id: x.item.record.id, chipCount: x.chipCount })),
    [
      { id: "spool-2", chipCount: 1 },
      { id: "spool-1", chipCount: 0 },
    ],
  );
});

test("write two stickers with Add keeps both live; with Replace marks the first removed", () => {
  const initial = [
    { uid: "04AA0000000001", format: "openspool", chip: "NTAG215", written: "2026-12-20T00:00:00.000Z" },
  ];

  const added = decideRuneWrite(
    initial,
    { uid: "04AA0000000002", format: "openspool", chip: "NTAG215", written: "2026-12-25T00:00:00.000Z" },
    "add",
  );
  assert.equal(added.length, 2);
  assert.equal(added.filter((r) => !r.removed).length, 2);

  const replaced = decideRuneWrite(
    initial,
    { uid: "04AA0000000002", format: "openspool", chip: "NTAG215", written: "2026-12-25T00:00:00.000Z" },
    "replace",
  );
  assert.equal(replaced.length, 2);
  assert.equal(replaced[0].uid, "04AA0000000001");
  assert.equal(replaced[0].removed, "2026-12-25T00:00:00.000Z");
  assert.equal(replaced[1].uid, "04AA0000000002");
  assert.equal(replaced[1].removed, undefined);
});

test("retireOneRune removes only the chosen tag and leaves the other live", () => {
  const both = [
    { uid: "04AA0000000001", format: "openspool", chip: "NTAG215", written: "2026-12-20T00:00:00.000Z" },
    { uid: "04AA0000000002", format: "openspool", chip: "NTAG215", written: "2026-12-21T00:00:00.000Z" },
  ];
  const { runes, retiredUid } = retireOneRune(both, "04aa0000000001", "2026-12-25T12:00:00.000Z");
  assert.equal(retiredUid, "04AA0000000001");
  assert.equal(runes[0].removed, "2026-12-25T12:00:00.000Z");
  assert.equal(runes[1].removed, undefined);
});

test("older spool record with one rune reads and saves unchanged; listSpoolTags includes written and linked tags without duplicates", () => {
  const legacySpool = makeSpool({
    id: "spool-legacy",
    runes: [{ uid: "04BB0000001234", format: "ace", chip: "NTAG213", written: "2026-10-01T10:00:00.000Z" }],
  });
  const labels = [
    makeLabel("L00010", "spool-legacy", "04BB0000001234"),
    makeLabel("L00011", "spool-legacy", "04CC0000005678"),
  ];

  // Rewriting listSpoolTags does not mutate the spool record.
  const before = JSON.stringify(legacySpool.record);
  const tags = listSpoolTags(legacySpool.record, labels);
  assert.equal(JSON.stringify(legacySpool.record), before);

  assert.equal(tags.length, 2);
  assert.deepEqual(
    tags.map((t) => ({ kind: t.kind, last4: t.last4, format: t.format })),
    [
      { kind: "written", last4: "1234", format: "ace" },
      { kind: "linked", last4: "5678", format: undefined },
    ],
  );
});

test("a written tag that moved to another spool no longer counts for the first", () => {
  const first = makeSpool({
    id: "spool-1",
    runes: [
      { uid: "04AA0000000001", format: "openspool", written: "2026-12-20T00:00:00.000Z" },
      { uid: "04AA0000000002", format: "openspool", written: "2026-12-20T00:00:00.000Z" },
    ],
  });
  const labels = [makeLabel("L1", "spool-1", "04AA0000000001"), makeLabel("L2", "spool-2", "04AA0000000002")];
  assert.deepEqual(listSpoolTags(first.record, labels).map((t) => t.last4), ["0001"]);
  assert.deepEqual(liveChipUids(first.record, labels), ["04AA0000000001"]);
});

test("writing asks only when the spool gets a further tag", () => {
  const both = [
    { uid: "04AA0000000001", format: "openspool", written: "2026-12-20T00:00:00.000Z" },
    { uid: "04AA0000000002", format: "openspool", written: "2026-12-21T00:00:00.000Z" },
  ];
  assert.equal(writeModeFor(undefined, "04AA0000000001"), "add");
  assert.equal(writeModeFor(both, "04aa0000000001"), "add");
  assert.equal(writeModeFor(both, "04AA0000000003"), null);
  // Rewriting one side leaves the other live.
  const after = decideRuneWrite(both, { uid: "04AA0000000001", format: "ace", written: "2026-12-25T00:00:00.000Z" }, "add");
  assert.equal(after.filter((r) => !r.removed).length, 2);
});

test("another color asks too, when no SKU settles it", () => {
  const base = { firstUids: ["A1"], newUid: "B2" };
  const facts = (hex: string, sku?: string) => ({ material: "PLA", brand: "Acme", hex, sku });
  assert.equal(checkSecondChip({ ...base, firstFacts: facts("#FF0000"), newFacts: facts("#0000FF") }).kind, "diff_facts");
  assert.equal(checkSecondChip({ ...base, firstFacts: facts("#FF0000"), newFacts: facts("ff0000ff") }).kind, "ok");
  assert.equal(checkSecondChip({ ...base, firstFacts: facts("#FF0000", "S1"), newFacts: facts("#FE0000", "S1") }).kind, "ok");
});
