// Pure portable container, conditions, partial-fault capability, and unit-catalog helpers.
// Zero DOM/API imports so `node --test` can execute directly.

import { materialStorageRhMax } from "./drying.ts";
import { feedOf, feedStorage, placeStorage } from "./exposure.pure.ts";
import type {
  Companion,
  Desiccant,
  Feed,
  MoveRecord,
  Place,
  Reagent,
  SpoolKind,
  SpoolRecord,
  Storage,
  StorageUnit,
  Ticket,
} from "./types.ts";

/** Place kinds that represent portable containers (boxes, dryers, bags). */
export const CONTAINER_KINDS = new Set([
  "dry_box",
  "feeder_box",
  "humidity_bin",
  "dryer",
  "vacuum_bag",
]);

/** True when a place kind is a portable container (no new record type needed). */
export function isContainer(kind?: string): boolean {
  return !!kind && CONTAINER_KINDS.has(kind);
}

/** True when a printer is marked as on order (not yet physically present). */
export function isOnOrder(c?: Pick<Companion, "status"> | null): boolean {
  return c?.status === "on_order";
}

/** True when a printer is active (status unset or "active"). */
export function isActiveCompanion(c?: Pick<Companion, "status"> | null): boolean {
  return !c?.status || c.status === "active";
}

/** Appends a move entry and caps the history to the most recent `limit` (default 50). */
export function appendMove(
  moves: MoveRecord[] | undefined,
  move: MoveRecord,
  limit = 50,
): MoveRecord[] {
  const next = [...(moves ?? []), move];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

/** Formats a short human date like "22 Dec" from an ISO timestamp. */
function shortDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]}`;
}

/** Formats a relative age like "2 min ago", "just now", "3 h ago". */
export function formatAge(iso?: string, now = Date.now()): string | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (sec < 60) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hrs = Math.round(min / 60);
  if (hrs < 48) return `${hrs} h ago`;
  const days = Math.round(hrs / 24);
  return `${days} d ago`;
}

// ---- Unit catalog lookup & search ------------------------------------------

const norm = (s?: string) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const compact = (s?: string) => (s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Human-readable display name for a catalog StorageUnit. */
export function storageUnitLabel(u: StorageUnit): string {
  if (u.name) return u.name;
  if (u.maker && u.model) {
    if (u.model.toLowerCase().startsWith(u.maker.toLowerCase())) return u.model;
    if (u.maker.toLowerCase() === "generic") return u.model;
    return `${u.maker} ${u.model}`;
  }
  return u.model || u.maker || u.id;
}

export function storageUnitKind(u: StorageUnit): string {
  return u.type ?? u.kind ?? "dry_box";
}

export function storageUnitDryRange(u: StorageUnit): { max_dry_c?: number; dry_temps_c?: number[] } {
  if (Array.isArray(u.dry_temps_c) && u.dry_temps_c.length) {
    return {
      dry_temps_c: [...u.dry_temps_c],
      max_dry_c: u.max_dry_c ?? Math.max(...u.dry_temps_c),
    };
  }
  if (u.dry_temps_c && !Array.isArray(u.dry_temps_c)) {
    const maxC = u.max_dry_c ?? u.dry_temps_c.max;
    const minC = u.dry_temps_c.min;
    return {
      max_dry_c: maxC,
      ...(minC != null && maxC != null ? { dry_temps_c: [minC, maxC] } : {}),
    };
  }
  return { max_dry_c: u.max_dry_c };
}

export function storageUnitCanDry(u: StorageUnit): boolean {
  if (u.can_dry !== undefined) return u.can_dry;
  const kind = storageUnitKind(u);
  if (kind === "dryer" || kind === "inline_dryer" || kind === "drying_cabinet") return true;
  if (u.dry_temps_c != null || u.max_dry_c != null) return true;
  return false;
}

const OPEN_FEED_UNIT_IDS = new Set([
  "bambu-ams-lite",
  "prusa-mmu3",
  "flashforge-ifs",
  "coprint-chromaset",
]);

export function storageUnitStorage(u: StorageUnit): Storage {
  if (u.storage) return u.storage;
  if (storageUnitCanDry(u)) return "drying";
  if (OPEN_FEED_UNIT_IDS.has(u.id)) return "open";
  const kind = storageUnitKind(u);
  if (kind === "storage_rack") return "enclosed";
  return "desiccant";
}

export function storageUnitFeedPort(u: StorageUnit): "ptfe" | "none" | undefined {
  if (u.feed_port) return u.feed_port;
  if (u.feed_ports === "ptfe" || u.feed_ports === "spigot") return "ptfe";
  if (u.feed_ports === "none") return "none";
  return undefined;
}

export function findStorageUnit(
  units: StorageUnit[] | undefined,
  catalogId?: string,
  name?: string,
): StorageUnit | undefined {
  if (!units?.length) return undefined;
  if (catalogId) {
    const byId = units.find((u) => u.id === catalogId);
    if (byId) return byId;
  }
  if (!name) return undefined;
  const cn = compact(name);
  if (!cn) return undefined;
  return units.find(
    (u) =>
      compact(u.id) === cn ||
      compact(storageUnitLabel(u)) === cn ||
      compact(u.model) === cn ||
      (u.aliases ?? []).some((a) => compact(a) === cn),
  );
}

/**
 * Searches the storage-unit catalog by name, model, maker, id, and aliases.
 * Handles compact/spaced queries like "ACE2" or "ace 2 pro".
 */
export function searchStorageUnits(
  units: StorageUnit[] | undefined,
  query: string,
  kinds?: string[],
): StorageUnit[] {
  const pool = (units ?? []).filter((u) => !kinds?.length || kinds.includes(storageUnitKind(u)));
  const q = query.trim();
  if (!q) return pool;
  const nq = norm(q);
  const cq = compact(q);
  const tokens = nq.split(" ").filter(Boolean);

  const scored: { unit: StorageUnit; score: number }[] = [];
  for (const u of pool) {
    const label = storageUnitLabel(u);
    const fields = [u.id, label, u.model ?? "", u.maker ?? "", ...(u.aliases ?? [])].filter(Boolean);
    let best = 0;
    for (const f of fields) {
      const nf = norm(f);
      const cf = compact(f);
      if (cf === cq || nf === nq) best = Math.max(best, 100);
      else if (cf.startsWith(cq) || nf.startsWith(nq)) best = Math.max(best, 80);
      else if (cf.includes(cq) || nf.includes(nq)) best = Math.max(best, 60);
    }
    if (best === 0 && tokens.length > 0) {
      const haystack = norm(fields.join(" "));
      const compactHay = compact(fields.join(" "));
      if (tokens.every((tok) => haystack.includes(tok) || compactHay.includes(tok))) {
        best = 40;
      }
    }
    if (best > 0) scored.push({ unit: u, score: best });
  }
  scored.sort((a, b) => b.score - a.score || storageUnitLabel(a.unit).localeCompare(storageUnitLabel(b.unit)));
  return scored.map((s) => s.unit);
}

/** Generates a stable local unit id when creating or saving a powered feed unit. */
export function newUnitId(seed?: string): string {
  const base = (seed ?? "unit")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20) || "unit";
  const rand = Math.random().toString(36).slice(2, 6);
  return `${base}-${rand}`;
}

/** Builds Feed fields from a catalog StorageUnit. */
export function applyUnitToFeed(
  unit: StorageUnit,
  nowIso = new Date().toISOString(),
): Partial<Feed> {
  const label = storageUnitLabel(unit);
  const kind = storageUnitKind(unit);
  const canDry = storageUnitCanDry(unit);
  const storage = storageUnitStorage(unit);
  const { max_dry_c, dry_temps_c } = storageUnitDryRange(unit);
  return {
    name: label,
    kind: kind === "feed_unit" ? "unit" : kind === "add_on" ? "other" : "unit",
    slots: unit.slots ?? 4,
    storage,
    can_dry: canDry,
    ...(dry_temps_c?.length ? { dry_temps_c } : {}),
    ...(max_dry_c !== undefined ? { max_dry_c } : {}),
    ...(unit.heated_slots?.length ? { heated_slots: [...unit.heated_slots] } : {}),
    ...(unit.max_spool_kg !== undefined ? { max_spool_kg: unit.max_spool_kg } : {}),
    ...(unit.max_spool_mm ? { max_spool_mm: { ...unit.max_spool_mm } } : {}),
    ...(unit.refuses_spool_kinds?.length ? { refuses_spool_kinds: [...unit.refuses_spool_kinds] } : {}),
    unit: {
      id: newUnitId(unit.id),
      model: label,
      catalog_id: unit.id,
      added_at: nowIso,
      moves: [],
    },
  };
}

/** Maps a StorageUnit.type to the closest PlaceKind. */
function storageUnitToPlaceKind(kind: string): Place["kind"] {
  if (kind === "dryer" || kind === "inline_dryer" || kind === "drying_cabinet") return "dryer";
  if (kind === "dry_box") return "dry_box";
  if (kind === "feeder_box") return "feeder_box";
  if (kind === "dehumidifier_cabinet") return "humidity_bin";
  if (kind === "storage_rack") return "shelf";
  if (kind === "vacuum_bag") return "vacuum_bag";
  return "dry_box";
}

/** Builds Place fields from a catalog StorageUnit. */
export function applyUnitToPlace(unit: StorageUnit): Partial<Place> {
  const label = storageUnitLabel(unit);
  const canDry = storageUnitCanDry(unit);
  const storage = storageUnitStorage(unit);
  const feedPort = storageUnitFeedPort(unit);
  const { max_dry_c, dry_temps_c } = storageUnitDryRange(unit);
  return {
    name: label,
    kind: storageUnitToPlaceKind(storageUnitKind(unit)),
    ...(unit.slots !== undefined ? { slots: unit.slots } : {}),
    storage,
    can_dry: canDry,
    ...(feedPort ? { feed_port: feedPort } : {}),
    ...(dry_temps_c?.length ? { dry_temps_c } : {}),
    ...(max_dry_c !== undefined ? { max_dry_c } : {}),
    ...(unit.heated_slots?.length ? { heated_slots: [...unit.heated_slots] } : {}),
    ...(unit.max_spool_mm ? { max_spool_mm: { ...unit.max_spool_mm } } : {}),
    catalog_id: unit.id,
  };
}

/** Returns warnings if a spool's kind or weight conflicts with a feed unit's limits. */
export function spoolFeedWarnings(
  spool: Pick<SpoolRecord, "spool_kind" | "weight_g" | "spool_dia_mm" | "spool_width_mm">,
  feed: Feed,
  storageUnits?: StorageUnit[],
): string[] {
  const unit = findStorageUnit(storageUnits, feed.unit?.catalog_id, feed.unit?.model ?? feed.name);
  const refuses: SpoolKind[] = feed.refuses_spool_kinds ?? unit?.refuses_spool_kinds ?? [];
  const maxKg = feed.max_spool_kg ?? unit?.max_spool_kg;
  const maxMm = feed.max_spool_mm ?? unit?.max_spool_mm;
  const out: string[] = [];
  if (spool.spool_kind && refuses.includes(spool.spool_kind)) {
    out.push(`${feed.name} does not accept ${spool.spool_kind} spools.`);
  }
  if (maxKg != null && spool.weight_g != null && spool.weight_g > maxKg * 1000) {
    const kg = Math.round((spool.weight_g / 1000) * 10) / 10;
    out.push(`${feed.name} takes up to ${maxKg} kg spools (this spool is ${kg} kg).`);
  }
  if (maxMm) {
    const tooWide = spool.spool_width_mm != null && spool.spool_width_mm > maxMm.width;
    const tooTall = spool.spool_dia_mm != null && spool.spool_dia_mm > maxMm.dia;
    if (tooWide || tooTall) {
      const dims = [
        spool.spool_dia_mm != null ? `Ø ${spool.spool_dia_mm}` : null,
        spool.spool_width_mm != null ? `${spool.spool_width_mm}` : null,
      ].filter(Boolean).join(" × ");
      out.push(`${feed.name} fits spools up to Ø ${maxMm.dia} × ${maxMm.width} mm (this spool is ${dims} mm).`);
    }
  }
  return out;
}

// ---- Partial-fault capabilities & drying temperature checks ----------------

export interface CapabilityDisable {
  capability: string;
  ticket_id: string;
  title: string;
  opened_at: string;
  reason: string;
}

export interface DryForResult {
  status: "ok" | "too_cool" | "disabled" | "cannot_dry" | "unknown";
  reason?: string;
  max_c?: number;
  needed_c?: number;
}

export interface Capabilities {
  can_dry: boolean;
  can_feed: boolean;
  can_heat: boolean;
  can_camera: boolean;
  can_rfid: boolean;
  disabled: Record<string, CapabilityDisable>;
  disabled_list: CapabilityDisable[];
  max_dry_c?: number;
  dry_temps_c?: number[];
  heated_slots?: number[];
  unit_name: string;
  can_dry_for: (reagent?: Reagent, slot?: number) => DryForResult;
}

export interface CapabilitiesContext {
  tickets?: Ticket[];
  storageUnits?: StorageUnit[];
}

function formatDisableReason(cap: string, t: Ticket): string {
  const opened = shortDate(t.opened_at);
  const prefix =
    cap === "dry"
      ? "Dryer disabled"
      : cap === "feed"
        ? "Feeding disabled"
        : cap === "heat"
          ? "Heating disabled"
          : cap === "camera"
            ? "Camera disabled"
            : cap === "rfid"
              ? "RFID disabled"
              : `${cap} disabled`;
  return `${prefix}: ticket '${t.title}'${opened ? `, opened ${opened}` : ""}`;
}

/** Open tickets that apply to a specific companion + feed (follows `unit_id` across printers). */
export function ticketsForFeed(
  companion: Companion,
  feed: Feed,
  tickets: Ticket[] | undefined,
): Ticket[] {
  if (!tickets?.length) return [];
  const uid = feed.unit?.id;
  return tickets.filter((t) => {
    if (t.status !== "open") return false;
    if (uid && t.unit_id) return t.unit_id === uid;
    if (t.unit_id) return false; // belongs to a different physical unit
    if (t.place) return false;
    if (t.companion !== companion.id) return false;
    if (t.feed) return t.feed === feed.id;
    // Whole-printer ticket: applies if it disables capabilities or takes printer down.
    return !!(t.down || t.disables?.length);
  });
}

/** Open tickets that apply to a specific dryer/container place. */
export function ticketsForPlace(place: Place, tickets: Ticket[] | undefined): Ticket[] {
  if (!tickets?.length) return [];
  return tickets.filter((t) => t.status === "open" && t.place === place.id);
}

function resolveMaxDryC(
  dryTemps?: number[],
  maxDry?: number,
  catalogUnit?: StorageUnit,
): { max_dry_c?: number; dry_temps_c?: number[] } {
  const catRange = catalogUnit ? storageUnitDryRange(catalogUnit) : {};
  const temps = dryTemps?.length ? dryTemps : catRange.dry_temps_c;
  const maxC =
    maxDry ??
    (temps?.length ? Math.max(...temps) : undefined) ??
    catRange.max_dry_c;
  return { max_dry_c: maxC, dry_temps_c: temps };
}

function buildCapabilities(
  unitName: string,
  base: { can_dry: boolean; can_feed: boolean; can_heat: boolean; can_camera: boolean; can_rfid: boolean },
  matchingTickets: Ticket[],
  maxDryC?: number,
  dryTempsC?: number[],
  heatedSlots?: number[],
): Capabilities {
  const disabled: Record<string, CapabilityDisable> = {};
  for (const t of matchingTickets) {
    const caps = t.disables ?? [];
    for (const cap of caps) {
      if (!disabled[cap]) {
        disabled[cap] = {
          capability: cap,
          ticket_id: t.id,
          title: t.title,
          opened_at: t.opened_at,
          reason: formatDisableReason(cap, t),
        };
      }
    }
  }
  const can_dry = base.can_dry && !disabled.dry;
  const can_feed = base.can_feed && !disabled.feed;
  const can_heat = base.can_heat && !disabled.heat;
  const can_camera = base.can_camera && !disabled.camera;
  const can_rfid = base.can_rfid && !disabled.rfid;

  const can_dry_for = (reagent?: Reagent, slot?: number): DryForResult => {
    if (disabled.dry) {
      return { status: "disabled", reason: disabled.dry.reason, max_c: maxDryC };
    }
    if (!base.can_dry) {
      return { status: "cannot_dry", reason: `${unitName} doesn't have a built-in dryer.` };
    }
    if (heatedSlots?.length && slot != null && !heatedSlots.includes(slot)) {
      return {
        status: "cannot_dry",
        max_c: maxDryC,
        reason: `Slot ${slot} in ${unitName} isn't heated (heated slots: ${heatedSlots.join(", ")}).`,
      };
    }
    const needed = reagent?.drying?.temp;
    if (needed == null || !Number.isFinite(needed) || needed <= 0) {
      return {
        status: "unknown",
        max_c: maxDryC,
        reason: `Drying temperature for ${reagent?.name ?? "this filament"} isn't known.`,
      };
    }
    if (maxDryC != null && maxDryC < needed) {
      const mat = reagent?.family || reagent?.name || "this filament";
      return {
        status: "too_cool",
        max_c: maxDryC,
        needed_c: needed,
        reason: `${unitName} dries at ${maxDryC} °C at most; ${mat} needs ${needed} °C. It can still store and feed it.`,
      };
    }
    return { status: "ok", max_c: maxDryC, needed_c: needed };
  };

  return {
    can_dry,
    can_feed,
    can_heat,
    can_camera,
    can_rfid,
    disabled,
    disabled_list: Object.values(disabled),
    max_dry_c: maxDryC,
    dry_temps_c: dryTempsC,
    ...(heatedSlots?.length ? { heated_slots: [...heatedSlots] } : {}),
    unit_name: unitName,
    can_dry_for,
  };
}

/**
 * Computes effective capabilities for a printer + feed unit, subtracting open
 * tickets' `disables` (following `unit.id` when a unit moves between printers).
 */
export function capabilities(
  companion: Companion,
  feed?: Feed,
  ctx: CapabilitiesContext = {},
): Capabilities {
  const f = feed ?? feedOf(companion);
  const unit = findStorageUnit(ctx.storageUnits, f.unit?.catalog_id, f.unit?.model ?? f.name);
  const baseDry = f.can_dry ?? (unit ? storageUnitCanDry(unit) : undefined) ?? feedStorage(f) === "drying";
  const { max_dry_c, dry_temps_c } = resolveMaxDryC(f.dry_temps_c, f.max_dry_c, unit);
  const heatedSlots = f.heated_slots ?? unit?.heated_slots;
  const matching = ticketsForFeed(companion, f, ctx.tickets);
  return buildCapabilities(
    f.unit?.model ?? f.name,
    {
      can_dry: baseDry,
      can_feed: true,
      can_heat: companion.enclosure === "heated",
      can_camera: true,
      can_rfid: f.kind === "unit",
    },
    matching,
    max_dry_c,
    dry_temps_c,
    heatedSlots,
  );
}

/** Computes effective capabilities for a standalone dryer or container place. */
export function placeCapabilities(
  place: Place,
  ctx: CapabilitiesContext = {},
): Capabilities {
  const unit = findStorageUnit(ctx.storageUnits, place.catalog_id, place.name);
  const baseDry =
    place.kind === "dryer" ||
    place.can_dry === true ||
    (unit ? storageUnitCanDry(unit) : false) ||
    placeStorage(place) === "drying";
  const { max_dry_c, dry_temps_c } = resolveMaxDryC(place.dry_temps_c, place.max_dry_c, unit);
  const heatedSlots = place.heated_slots ?? unit?.heated_slots;
  const matching = ticketsForPlace(place, ctx.tickets);
  return buildCapabilities(
    place.name,
    {
      can_dry: baseDry,
      can_feed: place.kind === "feeder_box" || place.feed_port === "ptfe",
      can_heat: baseDry,
      can_camera: false,
      can_rfid: false,
    },
    matching,
    max_dry_c,
    dry_temps_c,
    heatedSlots,
  );
}

// ---- Effective storage (accounting for docked feed_port & disabled drying) -

export function effectivePlaceStorage(
  place: Place,
  ctx: CapabilitiesContext = {},
): Storage {
  if (place.docked && place.feed_port === "none") return "open";
  const base = placeStorage(place);
  if (base === "drying") {
    const caps = placeCapabilities(place, ctx);
    if (caps.disabled.dry) {
      const hasDesiccant =
        place.desiccant?.has === true ||
        (place.desiccant?.has !== false &&
          (place.kind === "dry_box" ||
            place.kind === "feeder_box" ||
            place.kind === "humidity_bin" ||
            !!place.desiccant?.changed));
      return hasDesiccant ? "desiccant" : "enclosed";
    }
  }
  return base;
}

export function effectiveFeedStorage(
  companion: Companion,
  feed: Feed,
  ctx: CapabilitiesContext = {},
): Storage {
  const base = feedStorage(feed);
  if (base === "drying") {
    const caps = capabilities(companion, feed, ctx);
    if (caps.disabled.dry) {
      return feed.desiccant?.has === false ? "enclosed" : "desiccant";
    }
  }
  return base;
}

// ---- Pure conditionsFor(spool | place) -------------------------------------

export interface SensorReadingPoint {
  c?: number;
  rh?: number;
  at?: string;
}

export interface ConditionsContext extends CapabilitiesContext {
  places: Place[];
  companions?: Companion[];
  /** Latest reading per sensor id (Homebridge, Familiar, or BLE). */
  sensors?: Record<string, SensorReadingPoint>;
  /** Live feeder telemetry keyed by `${companionId}:${feedId}` or `${companionId}:${unitNameLower}`. */
  liveFeeders?: Record<string, SensorReadingPoint>;
  /** Optional reagent to compare current RH against `storage_rh_max`. */
  reagent?: Reagent;
  now?: number;
}

export interface Conditions {
  c?: number;
  rh?: number;
  source: "sensor" | "estimate" | "room" | "unknown";
  from_place_id?: string;
  from_name?: string;
  at?: string;
  storage?: Storage;
  /** True when the deciding sealed place has no live sensor. */
  no_sensor?: boolean;
  /** Set when drying is currently disabled on the deciding container or feed unit. */
  drying_disabled?: string;
  /** Target maximum storage RH (%) for the checked reagent, when known. */
  storage_rh_max?: number;
  /** Warning when current RH exceeds the reagent's target storage RH. */
  rh_warning?: string;
}

/** Returns a warning when a condition's RH is above the material's target storage RH. */
export function rhWarningFor(cond: Conditions, reagent?: Pick<Reagent, "storage_rh_max" | "family" | "material" | "name">): string | undefined {
  if (!reagent || cond.rh == null) return undefined;
  const target = materialStorageRhMax(reagent);
  if (target == null || cond.rh <= target) return undefined;
  const mat = reagent.family || reagent.material || reagent.name || "This filament";
  const where = cond.from_name ? cond.from_name : "this spot";
  return `${mat} wants under ${target} % RH; ${where} is at ${Math.round(cond.rh)} %`;
}

function estimateFromDesiccant(
  storage: Storage,
  desiccant?: Desiccant,
  targetRh?: number,
  now = Date.now(),
): { rh?: number; at?: string } {
  const latest = desiccant?.readings?.length
    ? desiccant.readings[desiccant.readings.length - 1]
    : undefined;
  if (latest) return { rh: latest.pct, at: latest.at };
  if (targetRh != null) return { rh: targetRh };
  if (storage === "drying") return { rh: 15 };
  if (storage === "desiccant") {
    if (desiccant?.changed) {
      const days = Math.max(0, (now - new Date(desiccant.changed).getTime()) / 86400000);
      const cycle = desiccant.every_days ?? 30;
      const frac = Math.min(1, days / Math.max(1, cycle));
      // Fresh desiccant ~15% RH rising toward ~35% near recharge time.
      return { rh: Math.round(15 + frac * 20), at: desiccant.changed };
    }
    return { rh: 20 };
  }
  return {};
}

function isSpool(target: SpoolRecord | Place): target is SpoolRecord {
  return "reagent_id" in target;
}

function sensorForPlace(place: Place, ctx: ConditionsContext): SensorReadingPoint | undefined {
  if (!place.sensor?.id || !ctx.sensors) return undefined;
  const r = ctx.sensors[place.sensor.id];
  if (!r || (r.c == null && r.rh == null)) return undefined;
  return r;
}

function liveFeederReading(
  companion: Companion,
  feed: Feed,
  ctx: ConditionsContext,
): SensorReadingPoint | undefined {
  if (!ctx.liveFeeders) return undefined;
  const direct = ctx.liveFeeders[`${companion.id}:${feed.id}`];
  if (direct && (direct.c != null || direct.rh != null)) return direct;
  const byName = ctx.liveFeeders[`${companion.id}:${feed.name.toLowerCase()}`];
  if (byName && (byName.c != null || byName.rh != null)) return byName;
  return undefined;
}

function walkPlaces(
  startPlaceId: string | undefined,
  ctx: ConditionsContext,
  allowDockedFallback = true,
): Conditions {
  const byId = new Map(ctx.places.map((p) => [p.id, p]));
  const compById = new Map((ctx.companions ?? []).map((c) => [c.id, c]));
  const seen = new Set<string>();
  let curId = startPlaceId;
  let roomFallback: Conditions | undefined;

  while (curId && !seen.has(curId)) {
    seen.add(curId);
    const p = byId.get(curId);
    if (!p) break;

    const eff = effectivePlaceStorage(p, ctx);
    const reading = sensorForPlace(p, ctx);
    const caps = placeCapabilities(p, ctx);

    if (eff !== "open") {
      // First sealed place decides.
      if (reading) {
        return {
          c: reading.c,
          rh: reading.rh,
          source: "sensor",
          from_place_id: p.id,
          from_name: p.name,
          at: reading.at,
          storage: eff,
          ...(caps.disabled.dry ? { drying_disabled: caps.disabled.dry.reason } : {}),
        };
      }
      const est = estimateFromDesiccant(eff, p.desiccant, p.humidity_pct, ctx.now);
      return {
        rh: est.rh,
        source: "estimate",
        from_place_id: p.id,
        from_name: p.name,
        at: est.at,
        storage: eff,
        no_sensor: true,
        ...(caps.disabled.dry ? { drying_disabled: caps.disabled.dry.reason } : {}),
      };
    }

    // Open place: remember nearest sensor for room fallback (skip a docked container
    // with feed_port === "none" whose lid is cracked open — it inherits room conditions).
    const isDockedUnsealedContainer = isContainer(p.kind) && !!p.docked && p.feed_port === "none";
    if (!roomFallback && reading && !isDockedUnsealedContainer) {
      roomFallback = {
        c: reading.c,
        rh: reading.rh,
        source: "room",
        from_place_id: p.id,
        from_name: p.name,
        at: reading.at,
        storage: "open",
      };
    }

    if (p.in) {
      curId = p.in;
    } else if (allowDockedFallback && p.docked) {
      const comp = compById.get(p.docked.companion);
      const feed = comp ? feedOf(comp, p.docked.feed) : undefined;
      curId = feed?.in ?? comp?.in;
    } else {
      curId = undefined;
    }
  }

  return roomFallback ?? { source: "unknown" };
}

/**
 * Pure conditions resolver for a spool or a place.
 *
 * Walk-up rule:
 * 1. Walk up from the spool (docked box / slot / feed / place -> parents -> site) or place.
 * 2. The first sealed place (effective storage !== "open") decides:
 *    its own sensor (`source: "sensor"`) or a desiccant/manual estimate (`source: "estimate"`, `no_sensor: true`).
 * 3. If nothing along the chain is sealed, use the nearest place with a sensor (`source: "room"`).
 * 4. Otherwise return `source: "unknown"`.
 */
function withRhWarning(cond: Conditions, reagent?: Reagent): Conditions {
  if (!reagent) return cond;
  const target = materialStorageRhMax(reagent);
  const warning = rhWarningFor(cond, reagent);
  if (target == null && !warning) return cond;
  return {
    ...cond,
    ...(target != null ? { storage_rh_max: target } : {}),
    ...(warning ? { rh_warning: warning } : {}),
  };
}

export function conditionsFor(
  target: SpoolRecord | Place,
  ctx: ConditionsContext,
): Conditions {
  if (!isSpool(target)) {
    return withRhWarning(walkPlaces(target.id, ctx, true), ctx.reagent);
  }

  const loc = target.location;
  if (!loc) return { source: "unknown" };

  // 1. Spool loaded from a docked container (`location.box`).
  if (loc.box) {
    return withRhWarning(walkPlaces(loc.box, ctx, true), ctx.reagent);
  }

  // 2. Spool sitting in a place.
  if (loc.place) {
    return withRhWarning(walkPlaces(loc.place, ctx, true), ctx.reagent);
  }

  // 3. Spool loaded on a printer slot.
  if (loc.companion) {
    const comp = (ctx.companions ?? []).find((c) => c.id === loc.companion);
    if (!comp) return { source: "unknown" };
    const feed = feedOf(comp, loc.feed);

    // Check if a container/dryer place is docked to this exact printer feed/slot
    // (e.g. a Sunlu S4 feeding an unheated Flashforge IFS slot).
    const dockedBox = ctx.places.find(
      (p) =>
        p.docked?.companion === comp.id &&
        (!p.docked.feed || p.docked.feed === feed.id) &&
        (!p.docked.slot || !loc.slot || p.docked.slot === loc.slot),
    );
    if (dockedBox) {
      const effBox = effectivePlaceStorage(dockedBox, ctx);
      if (effBox !== "open") {
        return withRhWarning(walkPlaces(dockedBox.id, ctx, true), ctx.reagent);
      }
    }

    const effFeed = effectiveFeedStorage(comp, feed, ctx);
    if (effFeed !== "open") {
      const caps = capabilities(comp, feed, ctx);
      const live = liveFeederReading(comp, feed, ctx);
      const fromId = `${comp.id}:${feed.id}`;
      const fromName = `${comp.nickname} · ${feed.name}`;
      if (live) {
        return withRhWarning({
          c: live.c,
          rh: live.rh,
          source: "sensor",
          from_place_id: fromId,
          from_name: fromName,
          at: live.at,
          storage: effFeed,
          ...(caps.disabled.dry ? { drying_disabled: caps.disabled.dry.reason } : {}),
        }, ctx.reagent);
      }
      const est = estimateFromDesiccant(effFeed, feed.desiccant, undefined, ctx.now);
      return withRhWarning({
        rh: est.rh,
        source: "estimate",
        from_place_id: fromId,
        from_name: fromName,
        at: est.at,
        storage: effFeed,
        no_sensor: true,
        ...(caps.disabled.dry ? { drying_disabled: caps.disabled.dry.reason } : {}),
      }, ctx.reagent);
    }

    // Open feed (spool holder, AMS Lite, MMU3, Co Print): walk up from feed.in or companion.in.
    return withRhWarning(walkPlaces(feed.in ?? comp.in, ctx, false), ctx.reagent);
  }

  return { source: "unknown" };
}

/**
 * Formats the one-line conditions summary for spool detail & place views, e.g.:
 * "Conditions: 18 %RH, 21 °C, from Dry box 3's sensor (2 min ago)"
 */
export function formatConditionsLine(cond: Conditions, now = Date.now()): string {
  if (cond.source === "unknown") {
    return "Conditions: unknown (no sensor)";
  }
  const parts: string[] = [];
  if (cond.rh != null) {
    parts.push(`${cond.source === "estimate" ? "~" : ""}${Math.round(cond.rh)} %RH`);
  }
  if (cond.c != null) {
    parts.push(`${Math.round(cond.c * 10) / 10} °C`);
  }
  const metrics = parts.join(", ");
  const age = formatAge(cond.at, now);
  const ageSuffix = age ? ` (${age})` : "";

  if (cond.source === "sensor") {
    const who = cond.from_name ? `${cond.from_name}'s sensor` : "sensor";
    return `Conditions: ${metrics}, from ${who}${ageSuffix}`;
  }
  if (cond.source === "room") {
    const who = cond.from_name ? `${cond.from_name}'s sensor` : "room sensor";
    return `Conditions: ${metrics}, from ${who}${ageSuffix}`;
  }
  // estimate
  const where = cond.from_name ? ` in ${cond.from_name}` : "";
  if (metrics) {
    return `Conditions: ${metrics} (no sensor — estimate${where})`;
  }
  return `Conditions: sealed${where} (no sensor)`;
}
