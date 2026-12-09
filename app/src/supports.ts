import type { Catalog, Companion, SupportInterface } from "./types";

const KNOWN = ["PETG", "PLA", "ABS", "ASA", "PVA", "BVOH", "HIPS", "TPU", "PA", "PC"];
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
}

/** Whether a filament makes a good support interface for the main material on this printer. */
export function interfaceFit(
  filament: { material?: string; family?: string; name?: string; brand?: string },
  main: string,
  pairs: SupportInterface[],
  mixed: boolean,
  printer: string,
): InterfaceFit {
  const mat = materialOf(filament);
  const name = `${filament.brand ?? ""} ${filament.name ?? ""}`;
  const mainB = baseMaterial(main);
  const forMain = pairs.filter((p) => p.main.some((m) => baseMaterial(m) === mainB));
  const pair = forMain.find((p) => (p.match ? new RegExp(p.match, "i").test(name) : baseMaterial(p.interface) === mat));
  if (!pair) return { ok: false, why: mat === mainB ? `same material as the part (${mainB}), so it bonds` : `not a known interface for ${mainB}` };
  if (!pair.same_temp && !mixed) return { ok: false, pair, why: `${printer} can't mix temperatures in one print` };
  return { ok: true, pair };
}
