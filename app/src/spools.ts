import { dayOf, now, showWhen } from "./time";
import { api, type SaveItem } from "./api";
import type { Catalog, CatalogPrinter, ColorPattern, Companion, Enclosure, Feed, LabelRecord, LabelTarget, OwnedColor, Place, Reagent, ResolvedReagent, SpoolRecord, StashFilament, Storage, StoredRecord } from "./types";
import { slugify } from "./util";
import { defaultShelf } from "./sites";

/** Individual spools: what's on the shelf, what's loaded, what's used up. */

export type SpoolRec = StoredRecord<SpoolRecord>;

/** Today, as a day in your time zone (late evening still counts as today). */
export const today = () => dayOf();
export const isActive = (s: SpoolRecord) => !s.emptied;
export const sameColor = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Spools you have of a filament (and color), not used up, oldest first. */
export function activeSpools(spools: SpoolRec[], reagentId: string, color?: string): SpoolRec[] {
  return spools
    .filter((s) => s.record.reagent_id === reagentId && isActive(s.record) && (color === undefined || sameColor(s.record.color, color)))
    .sort((a, b) => (a.record.added ?? "").localeCompare(b.record.added ?? "") || a.record.id.localeCompare(b.record.id, undefined, { numeric: true }));
}

/** How many spools of a color you have: individual spools plus older untracked ones. */
export function colorCount(spools: SpoolRec[], reagentId: string, c: OwnedColor): number {
  return (c.spools || 0) + activeSpools(spools, reagentId, c.name).length;
}

export function filamentCount(spools: SpoolRec[], s: StashFilament): number {
  return s.colors.reduce((n, c) => n + colorCount(spools, s.reagent_id, c), 0);
}

export const PLACE_KINDS: { id: string; label: string }[] = [
  { id: "site", label: "Site or building" },
  { id: "room", label: "Room or area" },
  { id: "shelf", label: "Shelf or rack" },
  { id: "dry_box", label: "Dry box" },
  { id: "humidity_bin", label: "Humidity-controlled bin" },
  { id: "dryer", label: "Filament dryer" },
  { id: "vacuum_bag", label: "Vacuum bag" },
  { id: "cabinet", label: "Cabinet or drawer" },
  { id: "other", label: "Other" },
];
export const kindLabel = (k: string) => PLACE_KINDS.find((x) => x.id === k)?.label ?? k;

type Places = StoredRecord<Place>[];
type Companions = StoredRecord<Companion>[];

/** The places around a place, outermost first: ["Garage", "Shelf 2"]. */
export function placeParents(places: Places, id: string): Place[] {
  const out: Place[] = [];
  const seen = new Set([id]);
  let p = places.find((x) => x.record.id === id)?.record;
  while (p?.in && !seen.has(p.in)) {
    seen.add(p.in);
    const parent = places.find((x) => x.record.id === p!.in)?.record;
    if (!parent) break;
    out.unshift(parent);
    p = parent;
  }
  return out;
}

/** A place with what it's in: "Cereal box 3 (Garage › Shelf 2)", "Cereal box 3 (docked at A1 Combo, port)". */
export function placeName(places: Places, id: string, companions?: Companions): string {
  const p = places.find((x) => x.record.id === id)?.record;
  if (!p) return id;
  if (p.docked && companions) {
    const c = companions.find((x) => x.record.id === p.docked!.companion);
    const at = c ? slotLabel(c.record, p.docked.feed, p.docked.slot) : "";
    return `${p.name} (docked at ${c?.record.nickname ?? p.docked.companion}${at ? `, ${at}` : ""})`;
  }
  const up = placeParents(places, id).map((x) => x.name);
  return up.length ? `${p.name} (${up.join(" › ")})` : p.name;
}

/** Every place inside this one, at any depth. */
export function placesWithin(places: Places, id: string): Set<string> {
  const out = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of places) if (p.record.in && (p.record.in === id || out.has(p.record.in)) && !out.has(p.record.id)) { out.add(p.record.id); grew = true; }
  }
  return out;
}

/** Where a spool is, in words: "On the shelf", "In Dry box 1 (Garage)", "Loaded in Sparky, AMS Lite 2". */
export function whereIs(s: SpoolRecord, companions: Companions, places: Places): string {
  const l = s.location;
  if (!l) {
    const d = defaultShelf(places);
    return d ? `In ${placeName(places, d.id, companions)}` : "On the shelf";
  }
  if (l.place) return `In ${placeName(places, l.place, companions)}`;
  const c = companions.find((x) => x.record.id === l.companion);
  const name = c?.record.nickname ?? l.companion;
  const at = c ? slotLabel(c.record, l.feed, l.slot) : "";
  const box = l.box ? places.find((p) => p.record.id === l.box)?.record.name : undefined;
  const sits = c ? feedOf(c.record, l.feed).in : undefined;
  const on = sits ? places.find((p) => p.record.id === sits)?.record.name : undefined;
  return `Loaded in ${name}${at ? `, ${at}` : ""}${box ? ` (from ${box})` : on ? ` (on ${on})` : ""}`;
}

/** "Sealed · On the shelf", "Open · In Dry box 1 · dried 2026-11-30", "Used up 2026-12-01". */
export function spoolState(s: SpoolRecord, companions: Companions, places: Places = []): string {
  if (s.emptied) return `Used up ${s.emptied}`;
  const parts = [s.opened ? `Opened ${s.opened}` : "Sealed", whereIs(s, companions, places)];
  if (s.dried) parts.push(`dried ${s.dried_at ? showWhen(s.dried_at) : s.dried}`);
  return parts.join(" · ");
}

/** Whether a spool is in a dryer now (a place of kind dryer). */
export function inDryer(s: SpoolRecord, places: Places): boolean {
  const p = s.location?.place && places.find((x) => x.record.id === s.location!.place);
  return !!p && p.record.kind === "dryer";
}

/** Marks a spool dried now: the day, and the moment in UTC. */
export const driedNow = (): Partial<SpoolRecord> => ({ dried: today(), dried_at: now() });

/**
 * Whether Move offers "Mark dried" as a spool leaves where it is: on for a
 * dryer, off (but offered) for something that can dry, like an ACE 2 Pro or
 * an AMS 2 Pro, and not at all elsewhere.
 */
export function dryOffer(s: SpoolRecord, companions: Companions, places: Places): "on" | "off" | null {
  const l = s.location;
  if (l?.place) {
    const p = places.find((x) => x.record.id === l.place)?.record;
    if (!p) return null;
    if (p.kind === "dryer") return "on";
    return p.can_dry ? "off" : null;
  }
  if (l?.companion) {
    const c = companions.find((x) => x.record.id === l.companion);
    return c && canDry(feedOf(c.record, l.feed)) ? "off" : null;
  }
  return null;
}

/** A feed that can dry what's in it: set on the feed, else a unit known to (AMS 2 Pro, AMS HT, ACE Pro, ACE 2 Pro). */
export const canDry = (f: Feed) => f.can_dry ?? (f.kind === "unit" && unitStorage(f.name) === "drying");

/**
 * Taking a spool out of a dryer records that it was dried, unless `dried`
 * says otherwise (Move asks; true marks it dried from anywhere).
 */
function leaving(s: SpoolRecord, places: Places, dried?: boolean): Partial<SpoolRecord> {
  return (dried ?? inDryer(s, places)) ? driedNow() : {};
}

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

/** Total filament slots on a printer, over all its feeds. */
export const slotsOf = (c?: Companion) => feedsOf(c).reduce((n, f) => n + f.slots, 0);

/** "AMS Lite 2", "Side port", "slot 3" or "" for a printer with one slot. */
export function slotLabel(c: Companion, feed?: string, slot?: number): string {
  const fs = feedsOf(c);
  const f = feedOf(c, feed);
  const nozzle = headsOf(c) > 1 ? `nozzle ${headOfSlot(f, slot ?? 1)} ` : "";
  if (fs.length === 1) return f.slots > 1 ? `${nozzle}slot ${slot ?? 1}` : nozzle.trim();
  return `${nozzle}${f.slots > 1 ? `${f.name} ${slot ?? 1}` : f.name}`;
}

export const headsOf = (c?: Companion) => Math.max(1, c?.heads ?? 1);
/** The nozzle a feed belongs to; for a box that feeds several, its first slot's. */
export const headOf = (f: Feed) => f.slot_heads?.[0] ?? f.head ?? 1;
/** The nozzle one slot of a feed goes to. A box can send each slot to a different nozzle. */
export const headOfSlot = (f: Feed, slot: number) => f.slot_heads?.[slot - 1] ?? f.head ?? 1;
/** Every nozzle a feed reaches, lowest first. */
export const feedHeads = (f: Feed): number[] =>
  [...new Set(Array.from({ length: f.slots }, (_, i) => headOfSlot(f, i + 1)))].sort((a, b) => a - b);
/** A box whose slots go to more than one nozzle. */
export const sharedFeed = (f: Feed) => feedHeads(f).length > 1;
/** Slot-to-nozzle wiring: "1 to 1", "4 to 1" (a hub), or "2 to 1, 2 to 2". */
export function wiringLabel(f: Feed): string {
  const per = feedHeads(f).map((h) => [h, Array.from({ length: f.slots }, (_, i) => i + 1).filter((s) => headOfSlot(f, s) === h).length]);
  if (per.every(([, n]) => n === 1)) return "1 to 1";
  return per.map(([h, n]) => `${n} to nozzle ${h}`).join(", ");
}

/** Manual feeds switched in on a nozzle right now. */
function manualOn(c: Companion, head: number): Feed[] {
  const on = new Set(c.manual_in_use ?? []);
  return feedsOf(c).filter((f) => f.manual && feedHeads(f).includes(head) && on.has(f.id));
}

/** Whether one slot of a feed can feed right now: a manual feed in use on its nozzle pauses it. */
export function slotActive(c: Companion, f: Feed, slot: number): boolean {
  if (f.manual) return (c.manual_in_use ?? []).includes(f.id);
  return manualOn(c, headOfSlot(f, slot)).length === 0;
}

/**
 * Whether a feed is feeding right now. A manual feed is when switched in;
 * the other feeds on its nozzle pause until it's switched back. A box that
 * feeds several nozzles keeps feeding the ones that aren't switched over.
 */
export function feedActive(c: Companion, f: Feed): boolean {
  if (f.manual) return (c.manual_in_use ?? []).includes(f.id);
  return Array.from({ length: f.slots }, (_, i) => i + 1).some((s) => slotActive(c, f, s));
}

/** Why a feed is paused, e.g. "Paused: Top TPU mount is in use". */
export function pausedBy(c: Companion, f: Feed): string | null {
  if (f.manual) return null;
  const paused = feedHeads(f).filter((h) => manualOn(c, h).length > 0);
  if (!paused.length) return null;
  const by = [...new Set(paused.flatMap((h) => manualOn(c, h).map((m) => m.name)))].join(", ");
  if (paused.length === feedHeads(f).length) return `Paused: ${by} in use`;
  return `Slots to nozzle ${paused.join(" and ")} paused: ${by} in use`;
}

/** Switches a manual feed in (others on the same nozzle switch out) or back out. */
export async function switchManual(c: StoredRecord<Companion>, feed: Feed, on: boolean): Promise<void> {
  const fs = feedsOf(c.record);
  const mine = feedHeads(feed);
  const sameHead = new Set(fs.filter((f) => f.manual && feedHeads(f).some((h) => mine.includes(h))).map((f) => f.id));
  const rest = (c.record.manual_in_use ?? []).filter((id) => !sameHead.has(id));
  const record: Companion = { ...c.record, feeds: fs, manual_in_use: on ? [...rest, feed.id] : rest };
  await api.saveRecord("companion", record, c.path, c.version);
}

/** Every slot on a printer, for "Load into" menus. */
export function feedSlots(c: Companion): { feed: Feed; slot: number; key: string }[] {
  return feedsOf(c).flatMap((f) => Array.from({ length: f.slots }, (_, i) => ({ feed: f, slot: i + 1, key: `slot:${c.id}#${f.id}#${i + 1}` })));
}

/** Whether a spool's location is this printer, feed and slot. */
export function isAt(s: SpoolRecord, c: Companion, feed: string, slot: number): boolean {
  const l = s.location;
  return !!l && l.companion === c.id && feedOf(c, l.feed).id === feed && (l.slot ?? 1) === slot;
}

/** Spool number shown to people: the trailing number of its id. */
export const spoolNo = (s: SpoolRecord) => s.id.match(/-(\d+)$/)?.[1] ?? "";

/** Spool size and empty-spool weight the catalog lists for a color, if any. */
export function packageFor(r: ResolvedReagent | undefined, color: string) {
  const c = r?.reagent.colors?.find((x) => sameColor(x.name, color));
  const pkgs = c?.packages ?? [];
  return pkgs.find((p) => p.weight_g === 1000) ?? pkgs[0];
}

/**
 * Adds `n` new spools of a color. Ids are "<filament>-<color>-<number>". If
 * another computer took a number first, the save is refused and the next
 * number is tried, so nothing is overwritten.
 */
export async function addSpools(
  spools: SpoolRec[],
  reagent: ResolvedReagent | undefined,
  reagentId: string,
  color: { name: string },
  n: number,
  extra: Partial<SpoolRecord> = {},
): Promise<void> {
  const base = `${reagentId}-${slugify(color.name) || "color"}`;
  const taken = new Set(spools.map((s) => s.record.id));
  const pkg = packageFor(reagent, color.name);
  let next = 1;
  const make = (): SpoolRecord => {
    while (taken.has(`${base}-${next}`)) next++;
    const id = `${base}-${next}`;
    taken.add(id);
    return {
      id,
      reagent_id: reagentId,
      color: color.name,
      weight_g: pkg?.weight_g ?? 1000,
      ...(pkg?.spool_weight_g ? { spool_weight_g: pkg.spool_weight_g } : {}),
      ...(pkg?.gtin ? { gtin: pkg.gtin } : {}),
      added: today(),
      ...extra,
    };
  };
  // All of them in one trip; any whose number was taken meanwhile tries the next ones.
  let todo = n;
  for (let tries = 0; todo > 0; tries++) {
    const out = await api.saveRecords(Array.from({ length: todo }, () => ({ kind: "spool" as const, record: make() })));
    const bad = out.filter((o): o is { error: string } => "error" in o);
    if (bad.some((b) => !/exist/i.test(b.error)) || (bad.length && tries >= 5)) throw new Error(bad.find((b) => !/exist/i.test(b.error))?.error ?? bad[0].error);
    todo = bad.length;
  }
}

/** A spool record with a change applied, ready to save (alone or in a batch). */
export function patched(s: SpoolRec, patch: Partial<SpoolRecord>, drop: (keyof SpoolRecord)[] = []): SaveItem {
  const record = { ...s.record, ...patch };
  for (const k of drop) delete record[k];
  return { kind: "spool", record, path: s.path, version: s.version };
}

export async function updateSpool(s: SpoolRec, patch: Partial<SpoolRecord>, drop: (keyof SpoolRecord)[] = []): Promise<void> {
  const i = patched(s, patch, drop);
  await api.saveRecord(i.kind, i.record, i.path, i.version);
}

/**
 * Saves many changes in one trip (fast on a phone through the Hub). Each
 * saves on its own; if any didn't, this throws after the rest are saved.
 */
export async function saveAll(items: SaveItem[]): Promise<void> {
  const out = await api.saveRecords(items);
  const bad = out.filter((o): o is { error: string } => "error" in o);
  if (bad.length) throw new Error(`${bad.length} of ${items.length} didn't save: ${bad[0].error.replace(/^Error: /, "")}`);
}

/** Loads a spool into a printer slot. Whatever was in that slot goes back to the shelf. */
export async function loadSpool(spools: SpoolRec[], places: Places, s: SpoolRec, companion: Companion, feed: string, slot: number, dried?: boolean, box?: string): Promise<void> {
  for (const other of spools) {
    if (other.record.id !== s.record.id && !other.record.emptied && isAt(other.record, companion, feed, slot)) {
      // Whatever was there goes back: into its box if it came from a docked one, else the shelf.
      const back = other.record.location?.box;
      if (back && places.some((p) => p.record.id === back)) await updateSpool(other, { location: { place: back }, moved: today() });
      else await updateSpool(other, { moved: today() }, ["location"]);
    }
  }
  const location = { companion: companion.id, feed, slot, ...(box ? { box } : {}) };
  await updateSpool(s, { ...leaving(s.record, places, dried), location, moved: today(), opened: s.record.opened ?? today() });
}

/** Puts a spool in one of your places, or back on the shelf (`place` null). */
export const storeSpool = async (places: Places, s: SpoolRec, place: string | null, dried?: boolean): Promise<void> => {
  const i = stored(places, s, place, dried);
  await api.saveRecord(i.kind, i.record, i.path, i.version);
};

/** The change `storeSpool` saves, for saving several at once. */
export const stored = (places: Places, s: SpoolRec, place: string | null, dried?: boolean): SaveItem =>
  place
    ? patched(s, { ...leaving(s.record, places, dried), location: { place }, moved: today() })
    : patched(s, { ...leaving(s.record, places, dried), moved: today() }, ["location"]);

/** Takes a spool out of a printer: back into the box it came from (a docked box), else the shelf. */
export const unloadSpool = (s: SpoolRec) =>
  s.record.location?.box ? updateSpool(s, { location: { place: s.record.location.box }, moved: today() }) : updateSpool(s, { moved: today() }, ["location"]);

/** Marks a spool used up, with an optional closing note added to its notes. */
export const useUpSpool = (s: SpoolRec, note?: string) =>
  updateSpool(
    s,
    {
      emptied: today(),
      remaining_g: 0,
      opened: s.record.opened ?? today(),
      ...(note?.trim() ? { notes: [s.record.notes?.trim(), `${today()}, used up: ${note.trim()}`].filter(Boolean).join("\n") } : {}),
    },
    ["location"],
  );

/**
 * Turns a filament's older spool counts into individual spools and writes 0
 * in their place. Only runs when you act on that filament, on one computer.
 */
export async function trackUntracked(
  spools: SpoolRec[],
  stash: StoredRecord<StashFilament>,
  reagent: ResolvedReagent | undefined,
): Promise<void> {
  const colors = stash.record.colors;
  if (!colors.some((c) => c.spools > 0)) return;
  for (const c of colors) {
    if (c.spools > 0) await addSpools(spools, reagent, stash.record.reagent_id, c, c.spools);
  }
  const record = { ...stash.record, colors: colors.map((c) => ({ ...c, spools: 0 })) };
  await api.saveRecord("stash_filament", record, stash.path, stash.version);
}

/**
 * Brings the number of spools of a color to `target`: adds new spools, or
 * takes away the newest sealed ones first and marks the rest used up.
 */
export async function setColorCount(
  spools: SpoolRec[],
  reagent: ResolvedReagent | undefined,
  reagentId: string,
  color: string,
  target: number,
  fewer: "delete" | "used" = "delete",
): Promise<void> {
  const active = activeSpools(spools, reagentId, color);
  if (target > active.length) return addSpools(spools, reagent, reagentId, { name: color }, target - active.length);
  let extra = active.length - target;
  // Fewer spools: either they were added by mistake (deleted, as if never added) or
  // finished (used up, kept with their history); the caller asks which. Newest first,
  // and untouched ones (sealed, on the shelf) before ones with a history.
  const order = [...active].reverse().sort((a, b) => rank(a.record) - rank(b.record));
  for (const s of order) {
    if (extra-- <= 0) break;
    if (fewer === "delete") await deleteSpool(s);
    else await useUpSpool(s);
  }
}

/**
 * Deletes a spool as if it was never added (unlike Used up, which keeps a spool that
 * really existed). Its QR label goes back to blank with no memory of it, and the
 * link record of any NFC chip on it is removed.
 */
export async function deleteSpool(s: SpoolRec): Promise<void> {
  const labels = (await api.listRecords<LabelRecord>("label")).records;
  const mine = (t?: LabelTarget) => t?.kind === "spool" && t.id === s.record.id;
  for (const l of labels) {
    const on = mine(l.record.target);
    const wasHere = l.record.was?.some((w) => mine(w.target));
    if (!on && !wasHere) continue;
    if (on && l.record.aliases?.some((a) => /^nfc:/i.test(a))) {
      await api.deleteRecord(l.path, l.version);
      continue;
    }
    const record: LabelRecord = { ...l.record, was: (l.record.was ?? []).filter((w) => !mine(w.target)) };
    if (on) delete record.target;
    if (!record.was?.length) delete record.was;
    await api.saveRecord("label", record, l.path, l.version);
  }
  await api.deleteRecord(s.path, s.version);
}
const rank = (s: SpoolRecord) => (s.location ? 2 : s.opened ? 1 : 0);

/** Renames a color on every spool that has it. */
export async function renameColor(spools: SpoolRec[], reagentId: string, from: string, to: string): Promise<void> {
  for (const s of spools) {
    if (s.record.reagent_id === reagentId && sameColor(s.record.color, from)) await updateSpool(s, { color: to });
  }
}

/** A spool's color hex: its own, else the one on its filament's color in the Stash. */
export function spoolHex(stash: StoredRecord<StashFilament>[], s: SpoolRecord): string | undefined {
  if (s.hex) return s.hex;
  const f = stash.find((x) => x.record.reagent_id === s.reagent_id);
  return f?.record.colors.find((c) => sameColor(c.name, s.color))?.hex;
}

/** A spool's color for drawing it: its hex, and every color of a multicolor filament. */
export function spoolColor(stash: StoredRecord<StashFilament>[], s: SpoolRecord): { name: string; hex?: string; hexes?: string[]; pattern?: ColorPattern } {
  const f = stash.find((x) => x.record.reagent_id === s.reagent_id);
  const c = f?.record.colors.find((x) => sameColor(x.name, s.color));
  return { name: s.color, hex: s.hex ?? c?.hex, ...(c?.hexes ? { hexes: c.hexes } : {}), ...(c?.pattern ? { pattern: c.pattern } : {}) };
}

// ---- moisture awareness --------------------------------------------------

export const STORAGE: { id: Storage; label: string }[] = [
  { id: "open", label: "Open air" },
  { id: "enclosed", label: "Enclosed, no desiccant" },
  { id: "desiccant", label: "Enclosed with desiccant" },
  { id: "drying", label: "Active drying or humidity control" },
];
export const storageLabel = (s: Storage) => STORAGE.find((x) => x.id === s)?.label ?? s;

const KIND_STORAGE: Record<string, Storage> = {
  site: "open", room: "open", shelf: "open", dry_box: "desiccant", humidity_bin: "drying", dryer: "drying", vacuum_bag: "desiccant", cabinet: "enclosed", other: "open",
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

const daysSince = (d: string) => Math.floor((Date.now() - new Date(d + "T00:00:00").getTime()) / 86400000);

/** Where a spool is, as a storage level: shelf = open air. */
export function spoolStorage(s: SpoolRecord, companions: Companions, places: Places): Storage {
  const l = s.location;
  if (l?.place) {
    const p = places.find((x) => x.record.id === l.place);
    return p ? placeStorage(p.record) : "open";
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
export function exposure(s: SpoolRecord, r: Reagent | undefined, companions: Companions, places: Places): string | null {
  if (s.emptied || !s.opened) return null;
  const st = spoolStorage(s, companions, places);
  if (st === "desiccant" || st === "drying") return null;
  const since = [s.opened, s.moved, s.dried].filter(Boolean).sort().pop()!;
  const days = daysSince(since);
  const limit = openAirDays(r) * (st === "enclosed" ? 3 : 1);
  if (days <= limit) return null;
  const where = st === "enclosed" ? "in a closed box without desiccant" : "in open air";
  return `${days} days ${where}. ${r?.family ?? "This filament"} is usually fine for about ${limit}. Consider drying it.`;
}

/** How many spools are in a place, and whether one more fits. */
export function placeUse(spools: SpoolRec[], p: Place): { used: number; full: boolean } {
  const used = spools.filter((s) => s.record.location?.place === p.id && !s.record.emptied).length;
  return { used, full: p.slots !== undefined && p.slots > 0 && used >= p.slots };
}

// ---- enclosures ----------------------------------------------------------

export const ENCLOSURES: { id: Enclosure; label: string }[] = [
  { id: "open", label: "Open frame" },
  { id: "enclosed", label: "Enclosed (passive, warmed by the bed)" },
  { id: "heated", label: "Enclosed with an active chamber heater" },
];
export const enclosureLabel = (e: Enclosure) => ENCLOSURES.find((x) => x.id === e)?.label ?? e;

/** What some common printers come with. Checked by hand; wins over what the slicer profiles suggest. */
const STOCK_ENCLOSURE: [RegExp, Enclosure][] = [
  [/bambu lab (x1e|h2d|h2s|h2c)/i, "heated"],
  [/bambu lab (x1|p1s|p2s)/i, "enclosed"],
  [/bambu lab (a1|p1p)/i, "open"],
  [/creality k2/i, "heated"],
  [/creality k1/i, "enclosed"],
  [/qidi (x-plus ?3|x-max ?3|q1 pro|plus ?4|x-plus ?4|q2)/i, "heated"],
  [/prusa (core one)/i, "enclosed"],
  [/prusa (mk3|mk4|mini|xl)/i, "open"],
  [/anycubic kobra s1 max/i, "heated"],
  [/anycubic kobra s1/i, "enclosed"],
  [/elegoo centauri/i, "enclosed"],
];
/**
 * What a printer comes with: the hand-checked list first, then hints from its slicer
 * profile. A bed slinger ("i3") is open; a frame printer whose profile can hold a
 * chamber temperature has a heater. Anything else is left for you to set.
 */
export function stockEnclosure(model?: string, cp?: CatalogPrinter): Enclosure | undefined {
  const known = STOCK_ENCLOSURE.find(([re]) => re.test(model ?? cp?.model ?? ""))?.[1];
  if (known) return known;
  if (!cp) return undefined;
  if (cp.structure === "i3") return "open";
  if (cp.chamber_control && cp.structure && cp.structure !== "i3") return "heated";
  return undefined;
}
export const catalogPrinterOf = (c: Companion, catalog?: Catalog | null) =>
  catalog?.printers.find((p) => p.id === c.catalog_id) ?? catalog?.printers.find((p) => p.model === c.model);
export const enclosureOf = (c: Companion, catalog?: Catalog | null): Enclosure | undefined =>
  c.enclosure ?? stockEnclosure(c.model, catalogPrinterOf(c, catalog));

const WANTS_ENCLOSURE = new Set(["ABS", "ASA", "PC", "PA", "PPA", "PPS", "PEEK", "PEI", "PEKK", "HIPS", "PPSU", "PSU"]);

/** A note when a filament that prints best enclosed is loaded on an open printer. */
export function enclosureNote(r: Reagent | undefined, c: Companion, catalog?: Catalog | null): string | null {
  if (!r) return null;
  const wants = r.needs_enclosure === true || WANTS_ENCLOSURE.has((r.family ?? "").toUpperCase());
  if (!wants) return null;
  const e = enclosureOf(c, catalog);
  if (e === "open") return `${r.family} usually prints best enclosed, and ${c.nickname} is open.`;
  if (e === "enclosed" && r.chamber_temp && r.chamber_temp >= 50) return `${r.name} likes a ${r.chamber_temp} °C chamber; ${c.nickname} has no chamber heater.`;
  return null;
}

/**
 * Filaments that have spools but no "you own this" record (a save that went
 * missing, or one removed from another device). Without it the spools are in
 * the library but nowhere in My Filaments, so the record is made again from
 * the spools themselves. Returns the records it saved.
 */
export async function repairOrphanSpools(stash: StoredRecord<StashFilament>[], spools: StoredRecord<SpoolRecord>[]): Promise<StashFilament[]> {
  const have = new Set(stash.map((s) => s.record.reagent_id));
  const byReagent = new Map<string, SpoolRecord[]>();
  for (const s of spools) {
    const r = s.record;
    if (!r.reagent_id || have.has(r.reagent_id) || !isActive(r)) continue;
    byReagent.set(r.reagent_id, [...(byReagent.get(r.reagent_id) ?? []), r]);
  }
  const made: StashFilament[] = [];
  for (const [id, list] of byReagent) {
    const colors: OwnedColor[] = [];
    for (const s of list) {
      const c = colors.find((x) => sameColor(x.name, s.color));
      if (c) {
        if (s.gtin && !c.gtins?.includes(s.gtin)) c.gtins = [...(c.gtins ?? []), s.gtin];
        continue;
      }
      colors.push({ name: s.color, ...(s.hex ? { hex: s.hex } : {}), spools: 0, ...(s.gtin ? { gtins: [s.gtin] } : {}) });
    }
    const record: StashFilament = { id, reagent_id: id, colors };
    try {
      await api.saveRecord("stash_filament", record);
      made.push(record);
    } catch {
      // Another device made it first: the next read picks theirs up.
    }
  }
  return made;
}
