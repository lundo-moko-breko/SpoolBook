// Pure decision helpers for two-sided spool NFC tags.
// Zero DOM, Vite, or API imports so both UI components and `node --test` can use it directly.

import type { LabelRecord, SpoolRecord, SpoolRune } from "./types.ts";

export type RuneWriteMode = "add" | "replace";

export interface TagFacts {
  sku?: string;
  material?: string;
  brand?: string;
  hex?: string;
  /** Short readable description of what the tag says, for confirmation prompts. */
  summary?: string;
}

export type SecondChipCheck =
  | { kind: "ok" }
  | { kind: "same_tag"; message: string }
  | { kind: "other_spool"; ownerSpoolId: string; ownerName?: string; message: string }
  | { kind: "diff_facts"; reason: string; message: string };

export interface SpoolTagItem {
  uid: string;
  last4: string;
  kind: "written" | "linked";
  format?: string;
  chip?: string;
  written?: string;
  labelId?: string;
}

export interface RankedSpoolCandidate<T extends { record: SpoolRecord } = { record: SpoolRecord }> {
  item: T;
  chipCount: number;
}

/** Uppercase UID with surrounding whitespace removed. */
export function normalizeUid(uid: string): string {
  return uid.trim().toUpperCase();
}

/** Last 4 characters of a chip serial number (stripping colons/spaces). */
export function chipLast4(uid: string): string {
  const clean = uid.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  return clean.length > 4 ? clean.slice(-4) : clean;
}

/** Finds the label record linked to a chip's `nfc:<uid>` alias, if any. */
export function findChipLabel<T extends { record: LabelRecord }>(labels: T[], uid: string): T | undefined {
  const target = `nfc:${uid.trim().toLowerCase()}`;
  return labels.find((l) => l.record.aliases?.some((a) => a.toLowerCase() === target));
}

function normFact(v?: string): string {
  return (v ?? "").trim().toLowerCase();
}

function formatFactPhrase(facts?: TagFacts): string {
  if (!facts) return "something different";
  if (facts.summary) return facts.summary;
  const parts = [facts.brand, facts.material, facts.sku ? `SKU ${facts.sku}` : ""].filter(Boolean);
  return parts.length ? parts.join(" ") : "something different";
}

/**
 * Checks whether a second tapped chip can be added to the same spool as the first.
 * Never joins tags automatically when facts disagree or the chip belongs elsewhere.
 */
export function checkSecondChip(input: {
  firstUids: string[];
  newUid: string;
  firstFacts?: TagFacts;
  newFacts?: TagFacts;
  ownerSpoolId?: string;
  ownerName?: string;
  currentSpoolId?: string;
}): SecondChipCheck {
  const uid = normalizeUid(input.newUid);
  if (input.firstUids.some((u) => normalizeUid(u) === uid)) {
    return {
      kind: "same_tag",
      message: "That's the same tag. Turn the spool over.",
    };
  }
  if (input.ownerSpoolId && input.ownerSpoolId !== input.currentSpoolId) {
    const who = input.ownerName ? input.ownerName : `spool ${input.ownerSpoolId}`;
    return {
      kind: "other_spool",
      ownerSpoolId: input.ownerSpoolId,
      ownerName: input.ownerName,
      message: `That tag is already on ${who}.`,
    };
  }
  const f1 = input.firstFacts;
  const f2 = input.newFacts;
  if (f1 && f2) {
    const sku1 = normFact(f1.sku);
    const sku2 = normFact(f2.sku);
    if (sku1 && sku2 && sku1 !== sku2) {
      return {
        kind: "diff_facts",
        reason: "sku",
        message: `This tag says ${formatFactPhrase(f2)}. Is it the same spool?`,
      };
    }
    const mat1 = normFact(f1.material);
    const mat2 = normFact(f2.material);
    if (mat1 && mat2 && mat1 !== mat2) {
      return {
        kind: "diff_facts",
        reason: "material",
        message: `This tag says ${formatFactPhrase(f2)}. Is it the same spool?`,
      };
    }
    const hex1 = normFact(f1.hex).replace("#", "").slice(0, 6);
    const hex2 = normFact(f2.hex).replace("#", "").slice(0, 6);
    if (!(sku1 && sku2) && hex1 && hex2 && hex1 !== hex2) {
      return {
        kind: "diff_facts",
        reason: "color",
        message: `This tag says ${formatFactPhrase(f2)} in another color. Is it the same spool?`,
      };
    }
  }
  return { kind: "ok" };
}

/** True when a chip's label now points at something else: the chip was moved there. */
export function movedAway(spoolId: string, labels: Array<{ record: LabelRecord }>, uid: string): boolean {
  const t = findChipLabel(labels, uid)?.record.target;
  return !!t && !(t.kind === "spool" && t.id === spoolId);
}

/**
 * How a write counts: rewriting a tag the spool already has never touches its
 * other one, a first tag needs no question, and a further tag needs the user's choice (null).
 */
export function writeModeFor(existing: SpoolRune[] | undefined, uid: string): RuneWriteMode | null {
  const live = liveRunes(existing);
  if (!live.length || live.some((r) => normalizeUid(r.uid) === normalizeUid(uid))) return "add";
  return null;
}

/** Unique live chip UIDs attached to a spool (from live written runes and `nfc:` labels). */
export function liveChipUids(spool: SpoolRecord, labels: Array<{ record: LabelRecord }>): string[] {
  const seen = new Set<string>();
  for (const r of spool.runes ?? []) {
    if (!r.removed && r.uid && !movedAway(spool.id, labels, r.uid)) seen.add(normalizeUid(r.uid));
  }
  for (const l of labels) {
    if (l.record.target?.kind === "spool" && l.record.target.id === spool.id) {
      for (const a of l.record.aliases ?? []) {
        if (/^nfc:/i.test(a)) seen.add(normalizeUid(a.slice(4)));
      }
    }
  }
  return [...seen];
}

/**
 * Lists all live tags on a spool for the spool page:
 * written runes (with format and date) first, then other linked tags (a maker's own, or one linked by hand).
 */
export function listSpoolTags(
  spool: SpoolRecord,
  labels: Array<{ record: LabelRecord }>,
): SpoolTagItem[] {
  const items: SpoolTagItem[] = [];
  const writtenUids = new Set<string>();

  for (const r of spool.runes ?? []) {
    if (r.removed || !r.uid || movedAway(spool.id, labels, r.uid)) continue;
    const uid = normalizeUid(r.uid);
    writtenUids.add(uid);
    const label = findChipLabel(labels, r.uid);
    items.push({
      uid,
      last4: chipLast4(uid),
      kind: "written",
      format: r.format,
      chip: r.chip,
      written: r.written,
      labelId: label?.record.id,
    });
  }

  for (const l of labels) {
    if (l.record.target?.kind !== "spool" || l.record.target.id !== spool.id) continue;
    for (const a of l.record.aliases ?? []) {
      if (!/^nfc:/i.test(a)) continue;
      const uid = normalizeUid(a.slice(4));
      if (writtenUids.has(uid) || items.some((x) => x.uid === uid)) continue;
      items.push({
        uid,
        last4: chipLast4(uid),
        kind: "linked",
        labelId: l.record.id,
      });
    }
  }

  return items;
}

/**
 * Ranks active spools of the same filament and color for linking an unlinked
 * maker's tag as the other side: spools with 1 chip linked first, then 0 chips.
 */
export function rankSpoolsForTag<T extends { record: SpoolRecord }>(
  spools: T[],
  labels: Array<{ record: LabelRecord }>,
  reagentId: string,
  color: string,
): RankedSpoolCandidate<T>[] {
  const wantColor = color.trim().toLowerCase();
  const matching = spools.filter(
    (s) =>
      !s.record.emptied &&
      s.record.reagent_id === reagentId &&
      s.record.color.trim().toLowerCase() === wantColor,
  );
  const scored = matching.map((item) => ({
    item,
    chipCount: liveChipUids(item.record, labels).length,
  }));
  const priority = (n: number) => (n === 1 ? 0 : n === 0 ? 1 : 2);
  scored.sort((a, b) => {
    const p = priority(a.chipCount) - priority(b.chipCount);
    if (p !== 0) return p;
    return a.item.record.id.localeCompare(b.item.record.id);
  });
  return scored;
}

/** Live written tags on a spool (those without a `removed` timestamp). */
export function liveRunes(runes: SpoolRune[] | undefined): SpoolRune[] {
  return (runes ?? []).filter((r) => !r.removed);
}

/**
 * Computes the next `runes` array when writing a sticker:
 * - "add": keeps existing live written tags (for the other side).
 * - "replace": marks other live written tags as removed.
 */
export function decideRuneWrite(
  existingRunes: SpoolRune[] | undefined,
  newRune: { uid: string; format: string; chip?: string; written: string },
  mode: RuneWriteMode,
): SpoolRune[] {
  const newUid = normalizeUid(newRune.uid);
  const prior = (existingRunes ?? [])
    .filter((x) => normalizeUid(x.uid) !== newUid)
    .map((x) => (mode === "replace" && !x.removed ? { ...x, removed: newRune.written } : x));
  const entry: SpoolRune = {
    uid: newRune.uid,
    format: newRune.format,
    ...(newRune.chip ? { chip: newRune.chip } : {}),
    written: newRune.written,
  };
  return [...prior, entry];
}

/**
 * Marks one live rune as removed (by `uid` when given, otherwise the first live rune).
 * Leaves all other runes untouched.
 */
export function retireOneRune(
  existingRunes: SpoolRune[] | undefined,
  uid: string | undefined,
  now: string,
): { runes: SpoolRune[]; retiredUid?: string } {
  const list = existingRunes ?? [];
  const want = uid ? normalizeUid(uid) : undefined;
  const target = list.find((x) => !x.removed && (want ? normalizeUid(x.uid) === want : true));
  if (!target) return { runes: list };
  return {
    runes: list.map((x) => (x === target ? { ...x, removed: now } : x)),
    retiredUid: target.uid,
  };
}
