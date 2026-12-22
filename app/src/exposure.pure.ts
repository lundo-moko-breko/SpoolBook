// Pure moisture awareness & exposure calculation (zero DOM/API imports so `node --test` can execute directly).

import type { Companion, Feed, Place, Reagent, SpoolRecord, Storage, StoredRecord } from "./types.ts";

type Places = StoredRecord<Place>[];
type Companions = StoredRecord<Companion>[];

export const FEED_KINDS: { id: string; label: string; storage: Storage; slots: number }[] = [
  { id: "unit", label: "Multi-material unit", storage: "desiccant", slots: 4 },
  { id: "holder", label: "Spool holder", storage: "open", slots: 1 },
  { id: "port", label: "Side port or hub", storage: "open", slots: 1 },
  { id: "direct", label: "Direct to the head", storage: "open", slots: 1 },
  { id: "other", label: "Other", storage: "open", slots: 1 },
];

/**
 * A printer's filament feeds. Printers saved before feeds existed get one,
 * made from their unit (or a spool holder), with id "main".
 */
export function feedsOf(c?: Companion): Feed[] {
  if (!c) return [{ id: "main", name: "Spool holder", kind: "holder", slots: 1 }];
  if (c.feeds?.length) return c.feeds;
  const slots = c.slots && c.slots > 0 ? c.slots : c.unit ? 4 : 1;
  return [{ id: "main", name: c.unit ?? "Spool holder", kind: c.unit ? "unit" : "holder", slots, ...(c.feed_storage ? { storage: c.feed_storage } : {}) }];
}

/** The feed a location means; no feed id means the first one. */
export const feedOf = (c: Companion | undefined, id?: string): Feed => {
  const fs = feedsOf(c);
  return fs.find((f) => f.id === id) ?? fs[0];
};

export const STORAGE: { id: Storage; label: string }[] = [
  { id: "open", label: "Open air" },
  { id: "enclosed", label: "Enclosed, no desiccant" },
  { id: "desiccant", label: "Enclosed with desiccant" },
  { id: "drying", label: "Active drying or humidity control" },
];
export const storageLabel = (s: Storage) => STORAGE.find((x) => x.id === s)?.label ?? s;

const KIND_STORAGE: Record<string, Storage> = {
  site: "open", room: "open", shelf: "open", dry_box: "desiccant", feeder_box: "desiccant", humidity_bin: "drying", dryer: "drying", vacuum_bag: "desiccant", cabinet: "enclosed", other: "open",
};
export const placeStorage = (p: Place): Storage => p.storage ?? KIND_STORAGE[p.kind] ?? "open";

/** What each multi-material unit usually is out of the box. Add-on enclosures are set on the printer. */
const UNIT_STORAGE: [RegExp, Storage][] = [
  [/ams lite/i, "open"],
  [/ams 2|ams ht|ace pro|ace 2/i, "drying"],
  [/\bams\b|cfs/i, "desiccant"],
];
export function unitStorage(unit?: string): Storage {
  if (!unit) return "open";
  return UNIT_STORAGE.find(([re]) => re.test(unit))?.[1] ?? "open";
}

/** How a feed keeps moisture out: its own setting, else the usual for its kind. */
export function feedStorage(f: Feed): Storage {
  if (f.storage) return f.storage;
  if (f.kind === "unit") return unitStorage(f.name);
  return FEED_KINDS.find((k) => k.id === f.kind)?.storage ?? "open";
}

/**
 * Rough days an opened spool stays fine in open air, by material. Guidance
 * only: a filament can set its own `open_air_days`.
 */
const OPEN_AIR_DAYS: Record<string, number> = {
  PLA: 30, PETG: 14, PCTG: 14, PET: 14, CPE: 14, ABS: 21, ASA: 21, HIPS: 21, PP: 60, TPU: 7, PEBA: 3,
  PC: 3, PA: 1, PPA: 1, PVA: 1, BVOH: 1, PVB: 7, PEEK: 3, PEI: 3, PEKK: 3, PPS: 7,
};
export function openAirDays(r?: Reagent): number {
  if (r?.open_air_days && r.open_air_days > 0) return r.open_air_days;
  return OPEN_AIR_DAYS[(r?.family ?? "").toUpperCase()] ?? 14;
}

const daysSince = (d: string, now = Date.now()) => Math.floor((now - new Date(d + "T00:00:00").getTime()) / 86400000);

/** Where a spool is, as a storage level: shelf = open air. */
export function spoolStorage(s: SpoolRecord, companions: Companions, places: Places): Storage {
  const l = s.location;
  if (l?.box) {
    const b = places.find((x) => x.record.id === l.box)?.record;
    if (b) {
      if (b.docked && b.feed_port === "none") return "open";
      return placeStorage(b);
    }
  }
  if (l?.place) {
    const p = places.find((x) => x.record.id === l.place)?.record;
    if (!p) return "open";
    if (p.docked && p.feed_port === "none") return "open";
    return placeStorage(p);
  }
  if (l?.companion) {
    const c = companions.find((x) => x.record.id === l.companion);
    return c ? feedStorage(feedOf(c.record, l.feed)) : "open";
  }
  return "open";
}

/**
 * A note when an opened spool has sat in open air (or a closed box without
 * desiccant, which buys about 3 times as long) past its material's usual
 * limit. Only for awareness: nothing is blocked.
 */
export function exposure(s: SpoolRecord, r: Reagent | undefined, companions: Companions, places: Places, now = Date.now()): string | null {
  if (s.emptied || !s.opened) return null;
  const st = spoolStorage(s, companions, places);
  if (st === "desiccant" || st === "drying") return null;
  const since = [s.opened, s.moved, s.dried].filter(Boolean).sort().pop()!;
  const days = daysSince(since, now);
  const limit = openAirDays(r) * (st === "enclosed" ? 3 : 1);
  if (days <= limit) return null;
  const where = st === "enclosed" ? "in a closed box without desiccant" : "in open air";
  return `${days} days ${where}. ${r?.family ?? "This filament"} is usually fine for about ${limit}. Consider drying it.`;
}
