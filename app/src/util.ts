import type { Layer, Reagent } from "./types";

export const LAYER_LABEL: Record<Layer, string> = {
  core: "Core",
  catalog: "Open data",
  community: "Community",
  guild: "Guild",
  personal: "Mine",
};

/** One color per material family, for the list swatches. */
const FAMILY_COLOR: Record<string, string> = {
  PLA: "#5b8def",
  PETG: "#2fae8f",
  PET: "#2fae8f",
  PCTG: "#3bb3a4",
  ABS: "#e0703a",
  ASA: "#d4543b",
  PC: "#8c6fd8",
  PA: "#b5895a",
  PPA: "#9c7348",
  TPU: "#e0a13a",
  PVA: "#a0b4c8",
  HIPS: "#9aa0a8",
  PP: "#7fa36b",
};

export function familyColor(family: string): string {
  return FAMILY_COLOR[family.toUpperCase()] ?? "#9b93ad";
}

export function fmt(n: number | undefined | null, unit = ""): string {
  if (n === undefined || n === null || Number.isNaN(n)) return "–";
  const s = Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  return unit ? `${s} ${unit}` : s;
}

/** One temperature, or the range when a maker gives no single value; empty when neither is known. */
export function tempsText(one?: number | null, min?: number | null, max?: number | null): string {
  if (one != null) return `${fmt(one)} °C`;
  if (min != null && max != null && min !== max) return `${fmt(min)}–${fmt(max)} °C`;
  const v = min ?? max;
  return v != null ? `${fmt(v)} °C` : "";
}

export function tempRange(r: Reagent): string {
  const t = r.nozzle_temp;
  if (!t) return "–";
  if (t.min != null && t.max != null) return `${t.min}–${t.max} °C`;
  return fmt(t.recommended, "°C");
}

export function displayName(r: Reagent): string {
  return `${r.brand} ${r.name}`;
}

/** Same rules as the Rust `slugify`, used for new record ids. */
export function slugify(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\+/g, " plus ")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** "Bambu LAN: ... (official-ish)" -> tier label for a control route. */
export function controlTier(route: string): "official" | "experimental" | "community" {
  const r = route.toLowerCase();
  if (r.includes("experimental")) return "experimental";
  if (r.includes("community")) return "community";
  return "official";
}

/** The open filament databases the Catalog layer comes from. */
export const OPEN_DATA = [
  {
    key: "ofd",
    name: "Open Filament Database",
    by: "Open Filament Collective, facilitated by SimplyPrint",
    url: "https://openfilamentdatabase.org/",
    repo: "https://github.com/OpenFilamentCollective/open-filament-database",
    contribute: "https://openfilamentdatabase.org/",
    gives: "Filament lines, colors, spool sizes and barcodes",
  },
  {
    key: "openprinttag",
    name: "OpenPrintTag database",
    by: "Prusa Research and contributors",
    url: "https://openprinttag.org/",
    repo: "https://github.com/OpenPrintTag/openprinttag-database",
    contribute: "https://github.com/OpenPrintTag/openprinttag-database",
    gives: "Materials, colors and barcodes",
  },
  {
    key: "spoolmandb",
    name: "SpoolmanDB",
    by: "Donkie and contributors",
    url: "https://donkie.github.io/SpoolmanDB/",
    repo: "https://github.com/Donkie/SpoolmanDB",
    contribute: "https://github.com/Donkie/SpoolmanDB/blob/main/CONTRIBUTING.md",
    gives: "Colors and weighed empty spool weights",
  },
] as const;
