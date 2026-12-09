import type { Catalog, Companion, Feed, FeederLimits, SupportInterface } from "./types";

const KNOWN = ["PETG", "PET", "PPA", "PPS", "PLA", "ABS", "ASA", "PVA", "BVOH", "HIPS", "TPU", "PA", "PC"];
/** The base material ("PLA+" and "PLA Matte" are PLA). */
export function baseMaterial(m?: string): string {
  const u = (m ?? "").toUpperCase();
  return KNOWN.find((k) => new RegExp(`(^|[^A-Z])${k}([^A-Z]|$)`).test(u)) ?? u.trim();
}

/** A filament's base material, from its material or else its family. */
export const materialOf = (r?: { material?: string; family?: string }) => baseMaterial(r?.material || r?.family);

/** Whether one print on this printer can mix materials at different nozzle temperatures. */
export function mixesTemps(c: Companion, cat: Catalog | null | undefined): { ok: boolean; why?: string } {
  if (typeof c.mixed_temps === "boolean") return { ok: c.mixed_temps };
  const p = cat?.printers.find((x) => x.id === c.catalog_id);
  return { ok: p?.mixed_temps !== false, why: p?.mixed_temps_why };
}

export interface InterfaceFit {
  ok: boolean;
  /** The pair that makes it work, or the reason it doesn't. */
  pair?: SupportInterface;
  why?: string;
  /** On a printer that can't mix temperatures: the nozzle range both can print at. */
  shared?: [number, number];
}

type Temps = { min?: number; max?: number } | undefined;

/** Whether a filament makes a good support interface for the main material on this printer. */
export function interfaceFit(
  filament: { material?: string; family?: string; name?: string; brand?: string; nozzle_temp?: Temps },
  main: string,
  pairs: SupportInterface[],
  mixed: boolean,
  printer: string,
  mainTemp?: Temps,
): InterfaceFit {
  const mat = materialOf(filament);
  const name = `${filament.brand ?? ""} ${filament.name ?? ""}`;
  const mainB = baseMaterial(main);
  const forMain = pairs.filter((p) => p.main.some((m) => baseMaterial(m) === mainB));
  // A named product first ("Support for PLA/PETG"), then the plain material.
  const pair = forMain.find((p) => p.match && new RegExp(p.match, "i").test(name) && !(p.not_brand && new RegExp(p.not_brand, "i").test(filament.brand ?? ""))) ?? forMain.find((p) => !p.match && baseMaterial(p.interface) === mat);
  if (!pair) return { ok: false, why: mat === mainB ? `same material as the part (${mainB}), so it bonds` : `not a known interface for ${mainB}` };
  if (mixed) return { ok: true, pair };
  if (!pair.same_temp) return { ok: false, pair, why: `${printer} can't mix temperatures in one print` };
  // Same nozzle for both: their ranges must overlap.
  const lo = pair.nozzle?.[0] ?? filament.nozzle_temp?.min;
  const hi = pair.nozzle?.[1] ?? filament.nozzle_temp?.max;
  if (lo == null || hi == null || mainTemp?.min == null || mainTemp?.max == null) return { ok: true, pair };
  const shared: [number, number] = [Math.max(lo, mainTemp.min), Math.min(hi, mainTemp.max)];
  if (shared[0] > shared[1]) return { ok: false, pair, why: `it prints at ${lo}–${hi} °C and your ${mainB} at ${mainTemp.min}–${mainTemp.max} °C, and ${printer} prints both at one temperature` };
  return { ok: true, pair, shared };
}

/** Why a feed can't take this filament, or that it must be dried first; null when it's fine. */
export function feederIssue(
  feed: Feed,
  filament: { material?: string; family?: string; name?: string; brand?: string },
  limits: FeederLimits[] | undefined,
): { level: "no" | "dry" | "warn"; text: string; unit: FeederLimits } | null {
  if (feed.kind !== "unit") return null;
  const unit = (limits ?? []).find((u) => new RegExp(u.match, "i").test(feed.name));
  if (!unit) return null;
  const mat = materialOf(filament);
  const name = filament.name ?? "";
  const brand = filament.brand ?? "";
  const re = (p: string, v: string) => new RegExp(p, "i").test(v);
  // Made for this unit ("TPU for AMS", "TPU for ACE"): fit by its maker's word.
  const unitWord = feed.name.match(/\b(AMS|ACE|CFS|MMU)\b/i)?.[1];
  if (unitWord && re(`for ${unitWord}`, name)) return null;
  for (const r of unit.not_supported) {
    if (r.material && baseMaterial(r.material) !== mat) continue;
    if (r.name && !re(r.name, name)) continue;
    if (r.brand && !re(r.brand, brand)) continue;
    if (r.not_brand && re(r.not_brand, brand)) continue;
    if (r.not_name && re(r.not_name, name)) continue;
    if (r.level === "warn") return { level: "warn", text: `${unit.name}: ${r.what} isn't recommended.${r.why ? ` ${r.why}` : ""}`, unit };
    return { level: "no", text: `The ${unit.name} doesn't feed ${r.what}.${r.why ? ` ${r.why}` : ""}`, unit };
  }
  if (unit.wear && re(unit.wear, name)) return { level: "warn", text: `The ${unit.name} takes it, but fiber fills wear its tubes and hubs over time.`, unit };
  if (unit.dry_first?.some((m) => baseMaterial(m) === mat)) return { level: "dry", text: `Dry ${mat} before it goes in the ${unit.name}: damp ${mat} goes soft and jams.`, unit };
  return null;
}

export interface SharedTemp {
  /** The range every filament can print at, or null when there's none. */
  range: [number, number] | null;
  /** The temperature picked: the main filament's own, kept inside the range. */
  temp?: number;
  /** Max flow at that temperature (mm³/s) and the filament that limits it. */
  flow?: number;
  limitedBy?: string;
  /** Filaments with no temperature data, left out of the range. */
  unknown: string[];
}

/**
 * One nozzle temperature for every filament (a QuarTeks-style head): the
 * range they share, a temperature leaning to the main filament's own, and
 * the flow the slowest one manages there. A filament near the bottom of its
 * range melts less per second, so its max flow is scaled down (to 60% at
 * its minimum: a rule of thumb until Attune has real numbers).
 */
export function sharedTemp(fils: { name: string; nozzle?: { min?: number; max?: number; recommended?: number }; flow?: number; main?: boolean }[], nudge?: number): SharedTemp {
  const known = fils.filter((f) => f.nozzle?.min != null && f.nozzle?.max != null);
  const unknown = fils.filter((f) => !known.includes(f)).map((f) => f.name);
  if (!known.length) return { range: null, unknown };
  const lo = Math.max(...known.map((f) => f.nozzle!.min!));
  const hi = Math.min(...known.map((f) => f.nozzle!.max!));
  if (lo > hi) return { range: null, unknown };
  const main = known.find((f) => f.main) ?? known[0];
  const want = nudge ?? main.nozzle!.recommended ?? Math.round((main.nozzle!.min! + main.nozzle!.max!) / 2);
  const temp = Math.min(hi, Math.max(lo, want));
  let flow: number | undefined;
  let limitedBy: string | undefined;
  for (const f of known) {
    if (!f.flow) continue;
    const span = f.nozzle!.max! - f.nozzle!.min!;
    const at = span > 0 ? (temp - f.nozzle!.min!) / span : 1;
    const v = Math.round(f.flow * (0.6 + 0.4 * at) * 10) / 10;
    if (flow == null || v < flow) {
      flow = v;
      limitedBy = f.name;
    }
  }
  return { range: [lo, hi], temp, flow, limitedBy, unknown };
}
