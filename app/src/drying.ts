// Drying and enclosure advice by material: what to dry it at, what heat harms
// it, and whether to keep an enclosed printer shut or let it breathe.
//
// Generic values, in the middle of what filament makers publish in their data
// sheets (Bambu Lab, Polymaker, Prusament, eSUN, Anycubic). A spool's own
// catalog entry wins where it has drying figures.

export interface MaterialCare {
  /** Shown in the picker. */
  label: string;
  /** Drying temperature, °C, and hours. */
  temp: number;
  hours: number;
  /** Above this the spool softens, sticks to itself or warps (°C). */
  max_safe: number;
  /** Enclosed printers: "vent" = open the lid or door a bit, "closed" = keep it shut. */
  enclosure: "vent" | "closed" | "either";
  /** Chamber temperature worth warning about while it prints (°C). */
  max_chamber?: number;
}

const CARE: [RegExp, MaterialCare][] = [
  [/^(PETG|PCTG|PET)[-\s]?(CF|GF)/, { label: "PETG-CF / GF", temp: 65, hours: 8, max_safe: 70, enclosure: "vent", max_chamber: 45 }],
  [/^(PETG|PCTG|PET)/, { label: "PETG", temp: 60, hours: 6, max_safe: 70, enclosure: "vent", max_chamber: 45 }],
  [/^PLA/, { label: "PLA", temp: 50, hours: 6, max_safe: 55, enclosure: "vent", max_chamber: 35 }],
  [/^(TPU|TPE|TPC)/, { label: "TPU", temp: 50, hours: 6, max_safe: 60, enclosure: "vent", max_chamber: 40 }],
  [/^(PVA|BVOH)/, { label: "PVA / BVOH", temp: 50, hours: 8, max_safe: 55, enclosure: "either", max_chamber: 45 }],
  [/^HIPS/, { label: "HIPS", temp: 60, hours: 6, max_safe: 75, enclosure: "closed" }],
  [/^ABS/, { label: "ABS", temp: 70, hours: 6, max_safe: 85, enclosure: "closed" }],
  [/^ASA/, { label: "ASA", temp: 70, hours: 6, max_safe: 85, enclosure: "closed" }],
  [/^PC/, { label: "PC", temp: 70, hours: 8, max_safe: 110, enclosure: "closed" }],
  [/^(PA|PPA|NYLON)/, { label: "PA / Nylon", temp: 70, hours: 12, max_safe: 90, enclosure: "closed" }],
];

/** Everything in the picker, in a friendly order. */
export const CARE_LIST: MaterialCare[] = CARE.map(([, c]) => c);

export function careFor(material?: string): MaterialCare | undefined {
  const m = (material ?? "").toUpperCase().trim();
  return m ? CARE.find(([re]) => re.test(m))?.[1] : undefined;
}

/** The temperature an ACE-type dryer can be set to, in SpoolBook (the unit may cap it lower). */
export const DRYER_MIN = 35;
export const DRYER_MAX = 70;

/** Loaded spools that the temperature would harm: softening, sticking, warped spools. */
export function harmedBy(temp: number, loaded: { slot: number; material?: string }[]): { slot: number; label: string; max: number }[] {
  const out: { slot: number; label: string; max: number }[] = [];
  for (const l of loaded) {
    const c = careFor(l.material);
    if (c && temp > c.max_safe) out.push({ slot: l.slot, label: l.material ?? c.label, max: c.max_safe });
  }
  return out;
}

/** The warmest temperature that's safe for everything loaded (or undefined if nothing is known). */
export function safeForAll(loaded: { material?: string }[]): number | undefined {
  const maxes = loaded.map((l) => careFor(l.material)?.max_safe).filter((x): x is number => x !== undefined);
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
