import type { CatalogPrinter, Companion, GearItem } from "./types";

export const NOZZLE_TYPES: [string, string][] = [
  ["brass", "Brass"],
  ["hardened_steel", "Hardened steel"],
  ["stainless_steel", "Stainless steel"],
  ["tungsten_carbide", "Tungsten carbide"],
  ["ruby", "Ruby tipped"],
  ["copper", "Plated copper"],
];
export const PLATE_TYPES = ["Textured PEI", "Smooth PEI", "Cool plate", "Engineering plate", "SuperTack", "Glass", "Epoxy resin", "Carbon fiber", "Other"];

/** Orca's plate names ("Textured PEI Plate") as people say them. */
const plateName = (s: string) => s.replace(/\s*Plate$/i, "").replace(/^High Temp/i, "Smooth PEI").replace(/^Cool$/i, "Cool plate").replace(/^Engineering$/i, "Engineering plate").trim();

export const nozzleTypeLabel = (t?: string) => NOZZLE_TYPES.find(([id]) => id === t)?.[1] ?? t ?? "";

export function gearLabel(g: GearItem): string {
  if (g.name) return g.name;
  if (g.kind === "nozzle") return `${g.size ?? "?"} mm${g.type ? ` ${nozzleTypeLabel(g.type).toLowerCase()}` : ""}`;
  return g.type ?? "Plate";
}

/**
 * The gear you own for a printer. Printers saved before gear was tracked get
 * one of each nozzle size they list (and the catalog's default plate), until
 * the first change saves them properly.
 */
export function gearOf(c: Companion, cat?: CatalogPrinter): GearItem[] {
  const own = c.gear ?? [];
  const sizes = new Set(own.filter((g) => g.kind === "nozzle").map((g) => g.size));
  const fromList: GearItem[] = (c.nozzles ?? [])
    .map(Number)
    .filter((n) => Number.isFinite(n) && !sizes.has(n))
    .map((n) => ({ id: `nozzle-${n}`, kind: "nozzle", size: n, type: cat?.nozzle_type, count: 1 }));
  const plates: GearItem[] = c.gear || !cat?.default_plate ? [] : [{ id: "plate-default", kind: "plate", type: plateName(cat.default_plate), count: 1 }];
  return [...own, ...fromList, ...plates];
}

/** The nozzle on each head (gear ids). Unset: the only nozzle size, if there's one. */
export function installedNozzles(c: Companion, gear: GearItem[]): (string | null)[] {
  const heads = Math.max(1, c.heads ?? 1);
  const set = c.installed?.nozzles ?? [];
  const nozzles = gear.filter((g) => g.kind === "nozzle");
  return Array.from({ length: heads }, (_, i) => {
    const id = set[i];
    if (id !== undefined) return id && gear.some((g) => g.id === id) ? id : null;
    return nozzles.length === 1 ? nozzles[0].id : null;
  });
}

export function installedPlate(c: Companion, gear: GearItem[]): string | null {
  const id = c.installed?.plate;
  if (id !== undefined) return id && gear.some((g) => g.id === id) ? id : null;
  const plates = gear.filter((g) => g.kind === "plate");
  return plates.length === 1 ? plates[0].id : null;
}

/** What to save: the gear list, plus `nozzles` kept in step for older code. */
export function withGear(c: Companion, gear: GearItem[], installed?: Companion["installed"]): Companion {
  const sizes = [...new Set(gear.filter((g) => g.kind === "nozzle" && g.size).map((g) => String(g.size)))].sort((a, b) => Number(a) - Number(b));
  return { ...c, gear, nozzles: sizes, ...(installed ? { installed } : {}) };
}

export function newGearId(kind: GearItem["kind"], gear: GearItem[]): string {
  let i = gear.length + 1;
  while (gear.some((g) => g.id === `${kind}-${i}`)) i++;
  return `${kind}-${i}`;
}
