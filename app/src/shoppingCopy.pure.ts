// Pure logic for the offline Shopping copy & change queue (Part E2).
// No React/DOM/Vite/api imports so `node --test` can execute directly.

import {
  buildSuggestions,
  isChangedError,
  type ShoppingColorHelpers,
  type ShoppingData,
  type ShoppingSuggestion,
} from "./shopping.pure.ts";
import type {
  ResolvedReagent,
  ShoppingItem,
  SpoolRecord,
  StashFilament,
  StoredRecord,
} from "./types.ts";

export const SHOPPING_COPY_VERSION = 1;

/** Allow-listed color package (size only — no prices or URLs). */
export interface ShoppingCopyPackage {
  weight_g: number;
}

/** Allow-listed filament color (names, swatches, barcodes/SKUs, and packages only). */
export interface ShoppingCopyReagentColor {
  name: string;
  hex?: string;
  hexes?: string[];
  gtins?: string[];
  skus?: string[];
  packages?: ShoppingCopyPackage[];
}

/** Allow-listed filament record (only owned or on-list filaments). */
export interface ShoppingCopyReagent {
  id: string;
  brand: string;
  name: string;
  family: string;
  material?: string;
  colors: ShoppingCopyReagentColor[];
}

/** Allow-listed stash color (no price, notes, or store). */
export interface ShoppingCopyStashColor {
  name: string;
  hex?: string;
  hexes?: string[];
  gtins?: string[];
  spools: number;
  keep_stocked?: { min_spools?: number; min_g?: number };
}

/** Allow-listed stash record (no price, notes, buy_again, or store). */
export interface ShoppingCopyStash {
  id: string;
  reagent_id: string;
  colors: ShoppingCopyStashColor[];
}

/** Allow-listed active spool (no price, store, notes, moves, or purchased date). */
export interface ShoppingCopySpool {
  id: string;
  reagent_id: string;
  color: string;
  hex?: string;
  weight_g: number;
  remaining_g?: number;
  opened?: string;
  place_id?: string;
}

/** Allow-listed place (names and hierarchy only — no addresses or people). */
export interface ShoppingCopyPlace {
  id: string;
  name: string;
  kind?: string;
  in?: string;
  default?: boolean;
}

/** Allow-listed shopping list item (no price, note, store, store_url, or updated_by). */
export interface ShoppingCopyItem {
  id: string;
  schema: number;
  reagent_id?: string;
  brand?: string;
  material?: string;
  name: string;
  color?: string;
  hex?: string;
  qty: number;
  ticked?: boolean;
  ticked_at?: string;
  bought_at?: string;
  bought_done?: boolean;
  bought_spools?: string[];
  added_at?: string;
  updated_at?: string;
  deleted_at?: string;
}

/** Allow-listed finished suggestion (no price, storeUrl, or buyAgain). */
export interface ShoppingCopySuggestion {
  key: string;
  stashId: string;
  reagentId: string;
  brand: string;
  name: string;
  label: string;
  material: string;
  color?: string;
  hex?: string;
  unopenedSpools: number;
  remainingG: number;
  spoolWeightG: number;
  daysLeft: number | null;
  daysLeftLabel: string;
  suggestedQty: number;
  reason: string;
  status: "out" | "low" | "ok";
}

/** The complete offline copy stored encrypted per paired server on the phone. */
export interface ShoppingCopy {
  version: number;
  savedAt: string;
  reagents: ShoppingCopyReagent[];
  stash: ShoppingCopyStash[];
  spools: ShoppingCopySpool[];
  places: ShoppingCopyPlace[];
  items: ShoppingCopyItem[];
  suggestions: ShoppingCopySuggestion[];
  /** Light or dark mode and theme, so the offline page looks the same. Check with `cleanAppearance`. */
  appearance?: unknown;
}

export type ShoppingCopyReadResult =
  | { ok: true; copy: ShoppingCopy; data: ShoppingData }
  | { ok: false; reason: "broken" | "newer_version" | "invalid"; message: string };

/** Minimal place input accepted by `buildShoppingCopy`. */
export interface ShoppingPlaceInput {
  id: string;
  name: string;
  kind?: string;
  in?: string;
  default?: boolean;
}

/** Safe string copy (only if string and non-empty). */
function optStr(v: unknown): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

function optNum(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function optStrArr(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === "string" && x.length > 0);
  return out.length > 0 ? out : undefined;
}

/**
 * Builds an allow-listed offline Shopping copy from connected `ShoppingData`.
 * Never copies whole records and deletes fields: every field is explicitly selected.
 * Never includes prices, notes, printers, print history, keys, tokens, addresses, or people's names.
 */
export function buildShoppingCopy(
  data: ShoppingData,
  nowMs = Date.now(),
  helpers?: ShoppingColorHelpers,
  places: ShoppingPlaceInput[] = [],
): ShoppingCopy {
  const activeSpools = data.spools.filter((s) => !s.emptied);
  const openItems = data.items
    .map((r) => r.record)
    .filter((it) => !it.deleted_at);

  // Only include filaments the user owns (stash or active spool) or has on the list.
  const keepReagentIds = new Set<string>();
  for (const st of data.stash) keepReagentIds.add(st.reagent_id);
  for (const sp of activeSpools) keepReagentIds.add(sp.reagent_id);
  for (const it of openItems) {
    if (it.reagent_id) keepReagentIds.add(it.reagent_id);
  }

  const reagents: ShoppingCopyReagent[] = [];
  for (const resolved of data.reagents) {
    if (!keepReagentIds.has(resolved.id)) continue;
    const r = resolved.reagent;
    const colors: ShoppingCopyReagentColor[] = (r.colors ?? []).map((c) => {
      const pkgs: ShoppingCopyPackage[] | undefined = Array.isArray(c.packages)
        ? c.packages
            .map((p) => optNum(p.weight_g))
            .filter((w): w is number => w !== undefined && w > 0)
            .map((weight_g) => ({ weight_g }))
        : undefined;
      const rec = c as unknown as Record<string, unknown>;
      const hex = optStr(c.hex);
      const hexes = optStrArr(c.hexes);
      const gtins = optStrArr(rec.gtins);
      const skus = optStrArr(rec.skus ?? (typeof rec.sku === "string" ? [rec.sku] : undefined));
      return {
        name: String(c.name ?? ""),
        ...(hex ? { hex } : {}),
        ...(hexes ? { hexes } : {}),
        ...(gtins ? { gtins } : {}),
        ...(skus ? { skus } : {}),
        ...(pkgs && pkgs.length > 0 ? { packages: pkgs } : {}),
      };
    });
    const material = optStr(r.material);
    reagents.push({
      id: resolved.id,
      brand: String(r.brand ?? ""),
      name: String(r.name ?? ""),
      family: String(r.family ?? material ?? ""),
      ...(material ? { material } : {}),
      colors,
    });
  }

  const stash: ShoppingCopyStash[] = data.stash.map((st) => ({
    id: st.id,
    reagent_id: st.reagent_id,
    colors: (st.colors ?? []).map((c) => {
      const hex = optStr(c.hex);
      const hexes = optStrArr(c.hexes);
      const gtins = optStrArr(c.gtins);
      const minSpools = optNum(c.keep_stocked?.min_spools);
      const minG = optNum(c.keep_stocked?.min_g);
      const hasKs = minSpools !== undefined || minG !== undefined;
      return {
        name: String(c.name ?? ""),
        ...(hex ? { hex } : {}),
        ...(hexes ? { hexes } : {}),
        ...(gtins ? { gtins } : {}),
        spools: optNum(c.spools) ?? 0,
        ...(hasKs
          ? {
              keep_stocked: {
                ...(minSpools !== undefined ? { min_spools: minSpools } : {}),
                ...(minG !== undefined ? { min_g: minG } : {}),
              },
            }
          : {}),
      };
    }),
  }));

  const spools: ShoppingCopySpool[] = activeSpools.map((sp) => {
    const hex = optStr(sp.hex);
    const remainingG = optNum(sp.remaining_g);
    const opened = optStr(sp.opened);
    const placeId = optStr(sp.location?.place);
    return {
      id: sp.id,
      reagent_id: sp.reagent_id,
      color: sp.color,
      ...(hex ? { hex } : {}),
      weight_g: optNum(sp.weight_g) ?? 1000,
      ...(remainingG !== undefined ? { remaining_g: remainingG } : {}),
      ...(opened ? { opened } : {}),
      ...(placeId ? { place_id: placeId } : {}),
    };
  });

  const allowPlaces: ShoppingCopyPlace[] = places.map((p) => {
    const kind = optStr(p.kind);
    const parent = optStr(p.in);
    return {
      id: p.id,
      name: p.name,
      ...(kind ? { kind } : {}),
      ...(parent ? { in: parent } : {}),
      ...(p.default === true ? { default: true } : {}),
    };
  });

  const items: ShoppingCopyItem[] = openItems.map((it) => {
    const reagentId = optStr(it.reagent_id);
    const brand = optStr(it.brand);
    const material = optStr(it.material);
    const color = optStr(it.color);
    const hex = optStr(it.hex);
    const tickedAt = optStr(it.ticked_at);
    const boughtAt = optStr(it.bought_at);
    const boughtSpools = optStrArr(it.bought_spools);
    const addedAt = optStr(it.added_at);
    const updatedAt = optStr(it.updated_at);
    const deletedAt = optStr(it.deleted_at);
    return {
      id: it.id,
      schema: 1,
      ...(reagentId ? { reagent_id: reagentId } : {}),
      ...(brand ? { brand } : {}),
      ...(material ? { material } : {}),
      name: it.name,
      ...(color ? { color } : {}),
      ...(hex ? { hex } : {}),
      qty: Math.max(1, Math.round(optNum(it.qty) ?? 1)),
      ...(typeof it.ticked === "boolean" ? { ticked: it.ticked } : {}),
      ...(tickedAt ? { ticked_at: tickedAt } : {}),
      ...(boughtAt ? { bought_at: boughtAt } : {}),
      ...(it.bought_done === true ? { bought_done: true } : {}),
      ...(boughtSpools ? { bought_spools: boughtSpools } : {}),
      ...(addedAt ? { added_at: addedAt } : {}),
      ...(updatedAt ? { updated_at: updatedAt } : {}),
      ...(deletedAt ? { deleted_at: deletedAt } : {}),
    };
  });

  // Compute finished suggestions now (prints stay out of the copy).
  const rawSuggestions: ShoppingSuggestion[] = buildSuggestions(data, nowMs, helpers);
  const suggestions: ShoppingCopySuggestion[] = rawSuggestions.map((s) => ({
    key: s.key,
    stashId: s.stashId,
    reagentId: s.reagentId,
    brand: s.brand,
    name: s.name,
    label: s.label,
    material: s.material,
    ...(s.color ? { color: s.color } : {}),
    ...(s.hex ? { hex: s.hex } : {}),
    unopenedSpools: s.unopenedSpools,
    remainingG: s.remainingG,
    spoolWeightG: s.spoolWeightG,
    daysLeft: s.daysLeft,
    daysLeftLabel: s.daysLeftLabel,
    suggestedQty: s.suggestedQty,
    reason: s.reason,
    status: s.status,
  }));

  return {
    version: SHOPPING_COPY_VERSION,
    savedAt: new Date(nowMs).toISOString(),
    reagents,
    stash,
    spools,
    places: allowPlaces,
    items,
    suggestions,
  };
}

/**
 * Safely reads a serialized offline copy into `ShoppingData`.
 * Never crashes and never turns a bad/newer copy into an empty shelf.
 */
export function readShoppingCopy(json: string): ShoppingCopyReadResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, reason: "broken", message: "Connect once to refresh." };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "invalid", message: "Connect once to refresh." };
  }
  const obj = parsed as Record<string, unknown>;
  const version = obj.version;
  if (typeof version !== "number" || !Number.isFinite(version)) {
    return { ok: false, reason: "invalid", message: "Connect once to refresh." };
  }
  if (version > SHOPPING_COPY_VERSION) {
    return { ok: false, reason: "newer_version", message: "Connect once to refresh." };
  }
  if (
    typeof obj.savedAt !== "string" ||
    !Array.isArray(obj.reagents) ||
    !Array.isArray(obj.stash) ||
    !Array.isArray(obj.spools) ||
    !Array.isArray(obj.items)
  ) {
    return { ok: false, reason: "invalid", message: "Connect once to refresh." };
  }

  const isObj = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  const isStr = (v: unknown): v is string => typeof v === "string";
  const isFin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

  const validReagents = obj.reagents.every((r) =>
    isObj(r) &&
    isStr(r.id) &&
    isStr(r.brand) &&
    isStr(r.name) &&
    Array.isArray(r.colors) &&
    r.colors.every((c) => isObj(c) && isStr(c.name))
  );
  const validStash = obj.stash.every((st) =>
    isObj(st) &&
    isStr(st.id) &&
    isStr(st.reagent_id) &&
    Array.isArray(st.colors) &&
    st.colors.every((c) => isObj(c) && isStr(c.name) && isFin(c.spools))
  );
  const validSpools = obj.spools.every((sp) =>
    isObj(sp) &&
    isStr(sp.id) &&
    isStr(sp.reagent_id) &&
    isStr(sp.color) &&
    isFin(sp.weight_g)
  );
  const validItems = obj.items.every((it) =>
    isObj(it) &&
    isStr(it.id) &&
    isStr(it.name) &&
    isFin(it.qty)
  );
  const validPlaces = !Array.isArray(obj.places) || obj.places.every((pl) =>
    isObj(pl) && isStr(pl.id) && isStr(pl.name)
  );
  const validSuggestions = !Array.isArray(obj.suggestions) || obj.suggestions.every((sg) =>
    isObj(sg) && isStr(sg.key) && isStr(sg.reagentId) && isStr(sg.name)
  );

  if (!validReagents || !validStash || !validSpools || !validItems || !validPlaces || !validSuggestions) {
    return { ok: false, reason: "invalid", message: "Connect once to refresh." };
  }

  const copy: ShoppingCopy = {
    version,
    savedAt: obj.savedAt,
    reagents: obj.reagents as ShoppingCopyReagent[],
    stash: obj.stash as ShoppingCopyStash[],
    spools: obj.spools as ShoppingCopySpool[],
    places: Array.isArray(obj.places) ? (obj.places as ShoppingCopyPlace[]) : [],
    items: obj.items as ShoppingCopyItem[],
    suggestions: Array.isArray(obj.suggestions) ? (obj.suggestions as ShoppingCopySuggestion[]) : [],
    ...(obj.appearance ? { appearance: obj.appearance } : {}),
  };

  const reagents: ResolvedReagent[] = copy.reagents.map((r) => ({
    id: r.id,
    reagent: {
      id: r.id,
      brand: r.brand,
      name: r.name,
      family: r.family,
      material: r.material,
      colors: r.colors.map((c) => ({
        name: c.name,
        hex: c.hex,
        hexes: c.hexes,
        ...(c.gtins ? { gtins: c.gtins } : {}),
        ...(c.skus ? { skus: c.skus } : {}),
        packages: c.packages?.map((p) => ({ weight_g: p.weight_g })),
      })),
    },
    hits: [],
    field_layers: {},
  }));

  const stash: StashFilament[] = copy.stash.map((st) => ({
    id: st.id,
    reagent_id: st.reagent_id,
    colors: st.colors.map((c) => ({
      name: c.name,
      hex: c.hex,
      hexes: c.hexes,
      gtins: c.gtins,
      spools: c.spools,
      keep_stocked: c.keep_stocked,
    })),
  }));

  const spools: SpoolRecord[] = copy.spools.map((sp) => ({
    id: sp.id,
    reagent_id: sp.reagent_id,
    color: sp.color,
    hex: sp.hex,
    weight_g: sp.weight_g,
    remaining_g: sp.remaining_g,
    opened: sp.opened,
    ...(sp.place_id ? { location: { place: sp.place_id } } : {}),
  }));

  const items: StoredRecord<ShoppingItem>[] = copy.items.map((it) => ({
    path: `shopping/${it.id}.json`,
    version: "offline",
    record: { ...it },
  }));

  return {
    ok: true,
    copy,
    data: {
      reagents,
      stash,
      spools,
      prints: [],
      items,
      savedAt: copy.savedAt,
    },
  };
}

/** Formats the age banner for the offline Shopping screen. */
export function formatCopyAge(savedAt: string, nowMs = Date.now()): { label: string; isStale: boolean } {
  const savedMs = Date.parse(savedAt);
  if (!Number.isFinite(savedMs)) {
    return { label: "Offline copy — Connect once to refresh.", isStale: true };
  }
  const ageDays = (nowMs - savedMs) / 86_400_000;
  const savedDate = new Date(savedMs);
  const nowDate = new Date(nowMs);
  const hh = String(savedDate.getHours()).padStart(2, "0");
  const mm = String(savedDate.getMinutes()).padStart(2, "0");
  const sameDay =
    savedDate.getFullYear() === nowDate.getFullYear() &&
    savedDate.getMonth() === nowDate.getMonth() &&
    savedDate.getDate() === nowDate.getDate();

  if (ageDays > 7) {
    const days = Math.floor(ageDays);
    return {
      label: `Offline copy is ${days} days old — connect when you can to refresh.`,
      isStale: true,
    };
  }
  if (sameDay) {
    return { label: `Offline copy from today ${hh}:${mm}`, isStale: false };
  }
  const mon = savedDate.toLocaleString(undefined, { month: "short", day: "numeric" });
  return { label: `Offline copy from ${mon} ${hh}:${mm}`, isStale: false };
}

// ---------------------------------------------------------------------------
// Offline change queue (Part E2 §2)
// ---------------------------------------------------------------------------

export type ShoppingOfflineChangeKind = "tick" | "add" | "qty" | "remove";

/** One field-level offline edit. Never stores a full item (so prices/notes on the server survive). */
export interface ShoppingOfflineChange {
  entry_id: string;
  item_id: string;
  /** ISO timestamp of when the user made the change (not when it was sent). */
  at: string;
  kind: ShoppingOfflineChangeKind;
  patch: {
    ticked?: boolean;
    ticked_at?: string;
    qty?: number;
    /** The amount the phone showed before this change. */
    was_qty?: number;
    deleted_at?: string;
    reagent_id?: string;
    brand?: string;
    material?: string;
    name?: string;
    color?: string;
    hex?: string;
    added_at?: string;
  };
}

/** Returns the later of two ISO timestamps (never moves `updated_at` backwards). */
function maxIsoTime(a: string | undefined, b: string): string {
  if (!a) return b;
  const am = Date.parse(a);
  const bm = Date.parse(b);
  if (Number.isFinite(am) && Number.isFinite(bm)) {
    return am >= bm ? a : b;
  }
  return a >= b ? a : b;
}

export type OfflineApplyOutcome =
  | { kind: "save"; item: ShoppingItem }
  | { kind: "noop" }
  | { kind: "missing"; reason: string }
  | { kind: "conflict"; reason: string };

/**
 * Detailed outcome for applying one field-level offline change to the current server item.
 * - Preserves `price`, `note`, `store`, `store_url`, `buy_again`, `bought_*`.
 * - Never moves `updated_at` backwards.
 * - Missing items for tick/qty return `missing` (never silently confirmed).
 * - Older qty conflicting with a newer desk qty returns `conflict` (never silently overwrites).
 */
export function applyOfflineChangeDetailed(
  existing: ShoppingItem | undefined,
  entry: ShoppingOfflineChange,
): OfflineApplyOutcome {
  if (entry.kind === "add") {
    if (existing) return { kind: "noop" };
    const name = (entry.patch.name || "").trim();
    if (!name) return { kind: "noop" };
    return {
      kind: "save",
      item: {
        id: entry.item_id,
        schema: 1,
        ...(entry.patch.reagent_id ? { reagent_id: entry.patch.reagent_id } : {}),
        ...(entry.patch.brand ? { brand: entry.patch.brand } : {}),
        ...(entry.patch.material ? { material: entry.patch.material } : {}),
        name,
        ...(entry.patch.color ? { color: entry.patch.color } : {}),
        ...(entry.patch.hex ? { hex: entry.patch.hex } : {}),
        qty: Math.max(1, Math.min(100, Math.round(entry.patch.qty ?? 1))),
        ticked: entry.patch.ticked ?? false,
        ...(entry.patch.ticked_at ? { ticked_at: entry.patch.ticked_at } : {}),
        added_at: entry.patch.added_at || entry.at,
        updated_at: entry.at,
      },
    };
  }

  if (!existing) {
    if (entry.kind === "remove") return { kind: "noop" };
    return { kind: "missing", reason: "No longer on the list." };
  }

  if (entry.kind === "remove") {
    const delAt = entry.patch.deleted_at || entry.at;
    if (existing.deleted_at && existing.deleted_at >= delAt) {
      return { kind: "noop" };
    }
    return {
      kind: "save",
      item: {
        ...existing,
        deleted_at: delAt,
        updated_at: maxIsoTime(existing.updated_at, entry.at),
      },
    };
  }

  // Removed items stay removed.
  if (existing.deleted_at) {
    return { kind: "missing", reason: "No longer on the list." };
  }

  if (entry.kind === "tick") {
    if (existing.bought_at) return { kind: "noop" };
    const entryAt = entry.patch.ticked_at || entry.at;
    const serverTickAt = existing.ticked_at || "";
    if (serverTickAt && serverTickAt > entryAt) {
      return { kind: "noop" };
    }
    const nextTicked = Boolean(entry.patch.ticked);
    if (existing.ticked === nextTicked && serverTickAt === entryAt) {
      return { kind: "noop" };
    }
    return {
      kind: "save",
      item: {
        ...existing,
        ticked: nextTicked,
        ticked_at: entryAt,
        updated_at: maxIsoTime(existing.updated_at, entry.at),
      },
    };
  }

  if (entry.kind === "qty") {
    const nextQty = Math.max(1, Math.min(100, Math.round(entry.patch.qty ?? existing.qty)));
    if (existing.qty === nextQty) return { kind: "noop" };
    if (existing.updated_at) {
      const serverMs = Date.parse(existing.updated_at);
      const entryMs = Date.parse(entry.at);
      const serverIsNewer =
        Number.isFinite(serverMs) && Number.isFinite(entryMs)
          ? serverMs > entryMs
          : existing.updated_at > entry.at;
      // Newer only counts when the amount itself changed there, not a note or a price.
      if (serverIsNewer && existing.qty !== entry.patch.was_qty) {
        return {
          kind: "conflict",
          reason: `Changed to ${existing.qty} on your computer after this offline change (${nextQty}).`,
        };
      }
    }
    return {
      kind: "save",
      item: {
        ...existing,
        qty: nextQty,
        updated_at: maxIsoTime(existing.updated_at, entry.at),
      },
    };
  }

  return { kind: "noop" };
}

/**
 * Applies one field-level offline change to the current server item (or `undefined` if it doesn't exist yet).
 * Returns `null` when there is nothing to save (no-op, missing, or newer-desk conflict).
 */
export function applyOfflineChangeToItem(
  existing: ShoppingItem | undefined,
  entry: ShoppingOfflineChange,
): ShoppingItem | null {
  const out = applyOfflineChangeDetailed(existing, entry);
  return out.kind === "save" ? out.item : null;
}

/** Overlays queued offline entries onto the offline copy's item list for immediate UI display. */
export function applyOfflineQueueToCopyData(
  items: StoredRecord<ShoppingItem>[],
  queue: ShoppingOfflineChange[],
): StoredRecord<ShoppingItem>[] {
  const byId = new Map<string, StoredRecord<ShoppingItem>>();
  for (const r of items) byId.set(r.record.id, r);
  const seenEntries = new Set<string>();
  const ordered = [...queue].sort((a, b) => a.at.localeCompare(b.at));

  for (const entry of ordered) {
    if (seenEntries.has(entry.entry_id)) continue;
    seenEntries.add(entry.entry_id);
    const cur = byId.get(entry.item_id);
    const next = applyOfflineChangeToItem(cur?.record, entry);
    if (!next) continue;
    byId.set(entry.item_id, {
      path: cur?.path ?? `shopping/${entry.item_id}.json`,
      version: cur?.version ?? "offline",
      record: next,
    });
  }
  return [...byId.values()];
}

export interface OfflineSyncResult {
  appliedIds: string[];
  confirmedIds: string[];
  failed: { entry: ShoppingOfflineChange; reason: string }[];
}

type ShoppingRow = StoredRecord<ShoppingItem>;

/** Works out one item's waiting changes together, against the item as it is now. */
function planItemChanges(existing: ShoppingItem | undefined, entries: ShoppingOfflineChange[]) {
  const failed: { entry: ShoppingOfflineChange; reason: string }[] = [];
  const done: ShoppingOfflineChange[] = [];
  const applied: string[] = [];
  const qtys = entries.filter((e) => e.kind === "qty");
  const lastQty = qtys.at(-1);
  const lastRemove = entries.filter((e) => e.kind === "remove").at(-1);
  let work = existing;
  for (const entry of entries) {
    // Only the last amount counts, compared with what the phone showed before the first change.
    if (entry.kind === "qty" && entry !== lastQty) {
      done.push(entry);
      continue;
    }
    // Removed further on: what happened to it before no longer matters.
    if (lastRemove && work?.deleted_at && (entry.kind === "tick" || entry.kind === "qty")) {
      done.push(entry);
      continue;
    }
    const use = entry === lastQty ? { ...entry, patch: { ...entry.patch, was_qty: qtys[0].patch.was_qty } } : entry;
    // `updated_at` stays the library's own until the save, so our changes never look like someone else's.
    const base = work && existing ? { ...work, updated_at: existing.updated_at } : work;
    const out = applyOfflineChangeDetailed(base, use);
    if (out.kind === "missing" || out.kind === "conflict") {
      failed.push({ entry, reason: out.reason });
      continue;
    }
    if (out.kind === "save") {
      work = out.item;
      applied.push(entry.entry_id);
    }
    done.push(entry);
  }
  // Added and removed again before it ever reached the library: nothing to save.
  const save = applied.length > 0 && !(!existing && work?.deleted_at) ? work : undefined;
  return { save, applied, done, failed };
}

/**
 * Applies waiting offline entries to the live items, with one save per item.
 * The library stamps its own `updated_at` on every save, so saving entry by entry would
 * make the second change to an item look older than the first.
 * - If the item changed meanwhile: read again, work it out afresh, try once more.
 * - An entry is confirmed only after the save worked, or when there was nothing left to do.
 * - Anything else stays on the phone, with a plain reason.
 */
export async function syncOfflineQueue(
  queue: ShoppingOfflineChange[],
  deps: {
    listItems: () => Promise<ShoppingRow[]>;
    saveItem: (item: ShoppingItem, existing?: ShoppingRow) => Promise<ShoppingRow>;
    confirmEntry: (entryId: string) => Promise<void>;
  },
): Promise<OfflineSyncResult> {
  const appliedIds: string[] = [];
  const confirmedIds: string[] = [];
  const failed: { entry: ShoppingOfflineChange; reason: string }[] = [];

  const groups = new Map<string, ShoppingOfflineChange[]>();
  const seen = new Set<string>();
  for (const entry of [...queue].sort((a, b) => a.at.localeCompare(b.at))) {
    if (seen.has(entry.entry_id)) continue;
    seen.add(entry.entry_id);
    groups.set(entry.item_id, [...(groups.get(entry.item_id) ?? []), entry]);
  }

  let cache = await deps.listItems();
  for (const [itemId, entries] of groups) {
    const find = () => cache.find((r) => r.record.id === itemId);
    let existing = find();
    let plan = planItemChanges(existing?.record, entries);
    try {
      if (plan.save) {
        try {
          await deps.saveItem(plan.save, existing);
        } catch (err) {
          if (!isChangedError(err) && !/already exists/i.test(String(err))) throw err;
          cache = await deps.listItems();
          existing = find();
          plan = planItemChanges(existing?.record, entries);
          if (plan.save) await deps.saveItem(plan.save, existing);
        }
      }
    } catch (err) {
      for (const entry of entries) failed.push({ entry, reason: String(err) });
      continue;
    }
    for (const entry of plan.done) {
      await deps.confirmEntry(entry.entry_id);
      confirmedIds.push(entry.entry_id);
    }
    appliedIds.push(...plan.applied);
    failed.push(...plan.failed);
  }

  return { appliedIds, confirmedIds, failed };
}
