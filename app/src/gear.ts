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
/** Short marks for the monitor badge: HS hardened steel, SS stainless, TC tungsten carbide, R ruby. */
export const nozzleTypeShort = (t?: string) => ({ hardened_steel: "HS", stainless_steel: "SS", tungsten_carbide: "TC", ruby: "R", copper: "Cu" } as Record<string, string>)[t ?? ""] ?? "";
/** Wears through a brass nozzle quickly. */
export const wearsBrass = (t?: string) => !t || t === "brass" || t === "copper";

export const NOZZLE_SIZES = [0.2, 0.25, 0.4, 0.5, 0.6, 0.8, 1.0];

export const HEAD_KINDS: { id: import("./types").HeadKind; label: string; hint: string }[] = [
  { id: "single", label: "One head, one nozzle", hint: "A multi-material unit swaps filament in it" },
  { id: "dual", label: "One head, two nozzles", hint: "Both nozzles sit in one head and take turns, one lifted out of the way: Bambu Lab H2D" },
  { id: "independent", label: "Independent heads", hint: "Two or more full heads that print on their own: IDEX (copy and mirror modes), four heads on one rail, two heads on their own moving rails" },
  { id: "toolchanger", label: "Tool changer", hint: "A head per tool, parked and picked up: Snapmaker U1, InfiMech MX Pro, Prusa XL" },
  { id: "channels", label: "One nozzle, a channel per filament", hint: "Filaments meet only in the tip, so they share one temperature: Creality SPARKX i8 QuarTeks" },
  { id: "indx", label: "INDX (nozzle tools in a dock)", hint: "One smart head that docks thin induction-heated nozzle tools, each with its own filament: Bondtech INDX, e.g. on a Prusa Core One (typically 4 to 8 tools)" },
  { id: "changer", label: "Nozzle changer", hint: "A head (usually one) whose nozzle is swapped from a rack of spares; the filament stays the same. Set what's on the head now" },
];

export function gearLabel(g: GearItem): string {
  if (g.name) return g.name;
  if (g.kind === "nozzle") return `${g.size ?? "?"} mm${g.type ? ` ${nozzleTypeLabel(g.type).toLowerCase()}` : ""}${g.high_flow ? " high flow" : ""}`;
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

/** The nozzle on a head (from 1), if you've said which. */
export function nozzleOnHead(c: Companion, cat: CatalogPrinter | undefined, head: number): GearItem | undefined {
  const gear = gearOf(c, cat);
  const id = installedNozzles(c, gear)[head - 1];
  return id ? gear.find((g) => g.id === id) : undefined;
}

/**
 * The gear list with a nozzle for each head's pick (size, type, high flow),
 * reusing a matching one you own, else adding it.
 */
export function gearForHeads(gear: GearItem[], picks: { size: number; type: string; high_flow?: boolean }[]): { gear: GearItem[]; ids: string[] } {
  const out = [...gear];
  const ids = picks.map((p) => {
    const same = out.find((g) => g.kind === "nozzle" && g.size === p.size && (g.type ?? "brass") === p.type && !!g.high_flow === !!p.high_flow);
    if (same) return same.id;
    const item: GearItem = { id: newGearId("nozzle", out), kind: "nozzle", size: p.size, type: p.type, ...(p.high_flow ? { high_flow: true } : {}), count: 1 };
    out.push(item);
    return item.id;
  });
  return { gear: out, ids };
}

/**
 * Nozzles with a channel per filament that meet only in the tip (Creality's
 * QuarTeks on the SPARKX i8: four channels, one heater). Set on the printer, or
 * known from the maker.
 */
export function channelsOf(c: Companion): number | undefined {
  if (c.head_kind && c.head_kind !== "channels") return undefined;
  if (c.head_kind === "channels") return Math.max(2, c.nozzle_channels ?? 4);
  if (c.nozzle_channels) return c.nozzle_channels > 1 ? c.nozzle_channels : undefined;
  return /spark\s*x\s*i8/i.test(`${c.brand} ${c.model}`) ? 4 : undefined;
}

/** Fills that grind brass: carbon or glass fiber, metal, glow in the dark, wood. */
export function isAbrasive(material?: string, flag?: boolean): boolean {
  return !!flag || /(^|[\s+_-])(CF|GF|CF\d+|GF\d+)($|[\s+_-])|carbon|glass.?fib|metal|glow|wood/i.test(material ?? "");
}

/** "PLA-CF on Head 2 wears its brass nozzle fast…", when the nozzle's type is known. */
export function wearWarning(material: string | undefined, abrasive: boolean | undefined, nozzle: GearItem | undefined, head?: number): string | undefined {
  if (!nozzle?.type || !wearsBrass(nozzle.type) || !isAbrasive(material, abrasive)) return undefined;
  return `${material || "This filament"} is abrasive and wears the ${nozzleTypeLabel(nozzle.type).toLowerCase()} nozzle${head ? ` on head ${head}` : ""} fast. Use a hardened steel one.`;
}
