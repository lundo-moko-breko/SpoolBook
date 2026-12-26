// Drying and enclosure advice by material: what to dry it at, what heat harms
// it, target storage humidity, and whether to keep an enclosed printer shut or
// let it breathe.
//
// Generic values, in the middle of what filament makers publish in their data
// sheets (Bambu Lab, Polymaker, Prusament, eSUN, Anycubic) and Ryan's dryer
// sheet v4 (2026-12-22, compiled; confirm on maker page). A spool's own
// catalog entry wins where it has drying figures or storage_rh_max.

export interface MaterialCare {
  /** Shown in the picker. */
  label: string;
  /** Drying temperature, °C, and hours. */
  temp: number;
  hours: number;
  /** The usual range, from the standard drying chart (Ryan, 2026-12-26). `temp` and `hours` are one pick inside it. */
  range?: { temp: [number, number]; hours: [number, number] };
  /** Above this the spool softens, sticks to itself or warps (°C). */
  max_safe: number;
  /** Target maximum relative humidity for storage (%). */
  storage_rh_max?: number;
  /** Enclosed printers: "vent" = open the lid or door a bit, "closed" = keep it shut. */
  enclosure: "vent" | "closed" | "either";
  /** Chamber temperature worth warning about while it prints (°C). */
  max_chamber?: number;
}

const CARE: [RegExp, MaterialCare][] = [
  [/^(PPA|PPS|PET)[-\s]?(CF|GF)/, { label: "PPA / PPS / PET-CF", temp: 85, hours: 12, max_safe: 110, storage_rh_max: 15, enclosure: "closed" }],
  [/^(PETG|PCTG|PET)[-\s]?(CF|GF)/, { label: "PETG-CF / GF", temp: 65, hours: 8, range: { temp: [60, 65], hours: [4, 8] }, max_safe: 70, storage_rh_max: 15, enclosure: "vent", max_chamber: 45 }],
  [/^(PETG|PCTG|PET)/, { label: "PETG", temp: 60, hours: 6, range: { temp: [60, 65], hours: [4, 8] }, max_safe: 70, storage_rh_max: 25, enclosure: "vent", max_chamber: 45 }],
  [/^PLA[-\s]?(CF|GF)/, { label: "PLA-CF / GF", temp: 50, hours: 6, range: { temp: [45, 55], hours: [4, 8] }, max_safe: 55, storage_rh_max: 30, enclosure: "vent", max_chamber: 35 }],
  [/^PLA/, { label: "PLA", temp: 50, hours: 6, range: { temp: [45, 50], hours: [4, 6] }, max_safe: 55, storage_rh_max: 30, enclosure: "vent", max_chamber: 35 }],
  [/^(TPU|TPE|TPC)/, { label: "TPU", temp: 55, hours: 6, range: { temp: [50, 65], hours: [4, 8] }, max_safe: 65, storage_rh_max: 20, enclosure: "vent", max_chamber: 40 }],
  [/^(PVA|BVOH)/, { label: "PVA / BVOH", temp: 50, hours: 8, range: { temp: [45, 55], hours: [4, 10] }, max_safe: 55, storage_rh_max: 15, enclosure: "either", max_chamber: 45 }],
  [/^PVB/, { label: "PVB", temp: 55, hours: 6, max_safe: 60, storage_rh_max: 25, enclosure: "vent", max_chamber: 40 }],
  [/^HIPS/, { label: "HIPS", temp: 60, hours: 6, max_safe: 75, storage_rh_max: 25, enclosure: "closed" }],
  [/^ABS/, { label: "ABS", temp: 70, hours: 6, range: { temp: [65, 80], hours: [4, 8] }, max_safe: 85, storage_rh_max: 20, enclosure: "closed" }],
  [/^ASA/, { label: "ASA", temp: 70, hours: 6, range: { temp: [65, 80], hours: [4, 8] }, max_safe: 85, storage_rh_max: 20, enclosure: "closed" }],
  // Not PCL: it melts at about 60 °C.
  [/^PC(?!L)/, { label: "PC", temp: 80, hours: 8, range: { temp: [80, 100], hours: [6, 12] }, max_safe: 110, storage_rh_max: 15, enclosure: "closed" }],
  [/^(PA|PPA|NYLON)/, { label: "PA / Nylon", temp: 70, hours: 12, range: { temp: [70, 90], hours: [8, 12] }, max_safe: 90, storage_rh_max: 15, enclosure: "closed" }],
  [/^(PEEK|PEKK|PEI|ULTEM)/, { label: "PEEK / PEI", temp: 120, hours: 6, range: { temp: [120, 120], hours: [4, 6] }, max_safe: 150, storage_rh_max: 10, enclosure: "closed" }],
];

/** Everything in the picker, in a friendly order. */
export const CARE_LIST: MaterialCare[] = CARE.map(([, c]) => c);

export function careFor(material?: string): MaterialCare | undefined {
  const m = (material ?? "").toUpperCase().trim();
  return m ? CARE.find(([re]) => re.test(m))?.[1] : undefined;
}

/** What to show when a filament has no drying figures of its own: the usual ones for its material, and saying so. */
export function typicalDrying(reagent?: { family?: string; material?: string }): string | undefined {
  const c = careFor(reagent?.material ?? reagent?.family);
  if (!c) return undefined;
  const span = ([a, b]: [number, number]) => (a === b ? `${a}` : `${a}–${b}`);
  return c.range
    ? `${span(c.range.temp)} °C, ${span(c.range.hours)} h (typical for ${c.label})`
    : `About ${c.temp} °C, ${c.hours} h (typical for ${c.label})`;
}

/** Ordinary plastic spools can warp above this (°C). */
const PLASTIC_SPOOL_MAX = 70;

/** True when drying at a filament's own or usual figures can warp a plastic spool. */
export function spoolMayWarp(reagent?: { drying?: { temp?: number; range?: [number, number] }; family?: string; material?: string }): boolean {
  const own = reagent?.drying?.temp != null ? Math.max(reagent.drying.temp, reagent.drying.range?.[1] ?? 0) : undefined;
  const c = careFor(reagent?.material ?? reagent?.family);
  return (own ?? c?.range?.temp[1] ?? c?.temp ?? 0) > PLASTIC_SPOOL_MAX;
}

/** Target maximum storage RH (%) for a reagent, preferring explicit `storage_rh_max` over family defaults. */
export function materialStorageRhMax(reagent?: { storage_rh_max?: number; family?: string; material?: string }): number | undefined {
  if (reagent?.storage_rh_max != null && Number.isFinite(reagent.storage_rh_max)) {
    return reagent.storage_rh_max;
  }
  return careFor(reagent?.material ?? reagent?.family)?.storage_rh_max;
}

/** Spool-safe max drying temperature (°C) for a reagent, preferring explicit `drying.max_c` over family defaults. */
export function materialMaxDryC(reagent?: { drying?: { max_c?: number }; family?: string; material?: string }): number | undefined {
  if (reagent?.drying?.max_c != null && Number.isFinite(reagent.drying.max_c)) {
    return reagent.drying.max_c;
  }
  return careFor(reagent?.material ?? reagent?.family)?.max_safe;
}

/** The temperature an ACE-type dryer can be set to, in SpoolBook (the unit may cap it lower). */
export const DRYER_MIN = 35;
export const DRYER_MAX = 70;

/** Loaded spools that the temperature would harm: softening, sticking, warped spools. */
export function harmedBy(temp: number, loaded: { slot: number; material?: string; max_c?: number }[]): { slot: number; label: string; max: number }[] {
  const out: { slot: number; label: string; max: number }[] = [];
  for (const l of loaded) {
    const c = careFor(l.material);
    const max = l.max_c ?? c?.max_safe;
    if (max != null && temp > max) out.push({ slot: l.slot, label: l.material ?? c?.label ?? `Slot ${l.slot + 1}`, max });
  }
  return out;
}

/** The warmest temperature that's safe for everything loaded (or undefined if nothing is known). */
export function safeForAll(loaded: { material?: string; max_c?: number }[]): number | undefined {
  const maxes = loaded.map((l) => l.max_c ?? careFor(l.material)?.max_safe).filter((x): x is number => x !== undefined);
  return maxes.length ? Math.max(DRYER_MIN, Math.min(...maxes) - 5) : undefined;
}

export interface EnclosureTip {
  kind: "closed" | "vent" | "warn";
  text: string;
}

/**
 * Tips for an enclosed printer, from the filaments in the print: keep it shut for
 * ABS-type plastics, let it breathe for PLA-type ones, and warn when the chamber
 * reads too warm for what's printing. The stricter tip comes first.
 */
export function enclosureTips(materials: (string | undefined)[], chamber?: number): EnclosureTip[] {
  const cares = [...new Set(materials.map((m) => careFor(m)).filter((c): c is MaterialCare => !!c))];
  const closed = cares.filter((c) => c.enclosure === "closed").map((c) => c.label);
  const vent = cares.filter((c) => c.enclosure === "vent").map((c) => c.label);
  const out: EnclosureTip[] = [];
  const list = (a: string[]) => (a.length > 1 ? `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}` : a[0]);
  if (chamber !== undefined) {
    const hot = cares.filter((c) => c.max_chamber !== undefined && chamber > c.max_chamber);
    if (hot.length) {
      out.push({ kind: "warn", text: `The chamber is at ${Math.round(chamber)}°, warm for ${list(hot.map((c) => c.label))} (keep it under about ${Math.min(...hot.map((c) => c.max_chamber!))}°). Open the lid or door a little, or turn up the chamber fan, before the hotend clogs.` });
    }
  }
  if (closed.length) {
    out.push({ kind: "closed", text: `${list(closed)}: keep the door and lid closed, and let the chamber warm up before printing. Drafts make these warp and crack. They give off fumes, so use the printer's filter and air the room.` });
  }
  if (vent.length) {
    out.push({
      kind: "vent",
      text: closed.length
        ? `${list(vent)} is in this print too. A closed, warm chamber is hard on it, so watch the chamber temperature.`
        : `${list(vent)}: open the lid or door a little, or run the chamber fan. Heat building up in a closed printer softens the filament above the hotend (heat creep, clogs) and can warp parts.`,
    });
  }
  return out;
}
