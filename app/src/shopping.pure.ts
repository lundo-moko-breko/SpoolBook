// Pure logic for the Shopping page (Part E1 — connected; E2 fills the same ShoppingData object from offline storage).
// No React/DOM/Vite/api imports so `node --test` can execute directly.

import type { PrintRecord } from "./prints.ts";
import type {
  ResolvedReagent,
  ShoppingItem,
  SpoolRecord,
  StashFilament,
  StoredRecord,
} from "./types.ts";
import {
  evaluateKeepStocked,
  isUnopenedSpool,
  reagentStoreUrl,
  spoolRemainingG,
  type KeepStockedRow,
  type KeepStockedStatus,
} from "./reports.pure.ts";

/** Plain object holding everything the Shopping screen renders (ready for E2 offline cache). */
export interface ShoppingData {
  reagents: ResolvedReagent[];
  stash: StashFilament[];
  spools: SpoolRecord[];
  prints: PrintRecord[];
  items: StoredRecord<ShoppingItem>[];
  savedAt?: string;
}

export type ShoppingSort = "low" | "color" | "material" | "brand";

/** Color families shown on the Shopping screen ("Unknown" from colors.ts maps to "Other"). */
export type ShoppingColorFamily =
  | "Black"
  | "White"
  | "Gray"
  | "Red"
  | "Orange"
  | "Yellow"
  | "Green"
  | "Blue"
  | "Purple"
  | "Pink"
  | "Brown"
  | "Gold & Silver"
  | "Other";

export const SHOPPING_COLOR_FAMILIES: ShoppingColorFamily[] = [
  "Black",
  "White",
  "Gray",
  "Red",
  "Orange",
  "Yellow",
  "Green",
  "Blue",
  "Purple",
  "Pink",
  "Brown",
  "Gold & Silver",
  "Other",
];

/** Optional color helpers injected by the UI from `app/src/colors.ts`. */
export interface ShoppingColorHelpers {
  colorGroups: (c: { name: string; hex?: string | null; hexes?: string[] }) => string[];
  colorHex: (c: { name: string; hex?: string | null }) => string | undefined;
  guessHex: (name: string) => string | undefined;
  familySwatch?: (family: ShoppingColorFamily) => string;
}

const FALLBACK_SWATCH: Record<ShoppingColorFamily, string> = {
  Black: "#222428",
  White: "#f4f4f1",
  Gray: "#8a8d91",
  Red: "#c93b32",
  Orange: "#e07a2c",
  Yellow: "#e5c12e",
  Green: "#3b8c52",
  Blue: "#2d6cb5",
  Purple: "#7952a3",
  Pink: "#d96b94",
  Brown: "#7a5233",
  "Gold & Silver": "#b89f4e",
  Other: "#9ca3af",
};

const FALLBACK_NAME_FAMILY: [RegExp, ShoppingColorFamily][] = [
  [/\b(black|obsidian|charcoal|jet|ebony)\b/i, "Black"],
  [/\b(white|ivory|bone|cream|pearl|milk)\b/i, "White"],
  [/\b(gray|grey|slate|graphite|ash|smoke)\b/i, "Gray"],
  [/\b(gold|golden|silver|bronze|copper|brass|chrome|titanium)\b/i, "Gold & Silver"],
  [/\b(red|crimson|ruby|scarlet|cherry|burgundy|wine|maroon)\b/i, "Red"],
  [/\b(orange|coral|peach|amber|tangerine)\b/i, "Orange"],
  [/\b(yellow|lemon|sun|mustard)\b/i, "Yellow"],
  [/\b(green|mint|teal|olive|forest|emerald|lime|jade|sage)\b/i, "Green"],
  [/\b(blue|cyan|azure|navy|sky|cobalt|aqua|indigo)\b/i, "Blue"],
  [/\b(purple|violet|lavender|magenta|plum|lilac)\b/i, "Purple"],
  [/\b(pink|rose|sakura|blush|salmon)\b/i, "Pink"],
  [/\b(brown|wood|oak|mocha|coffee|chocolate|tan|beige|khaki)\b/i, "Brown"],
];

function fallbackHex(name: string): string | undefined {
  for (const [re, fam] of FALLBACK_NAME_FAMILY) {
    if (re.test(name)) return FALLBACK_SWATCH[fam];
  }
  return undefined;
}

function fallbackFamilies(c: { name: string; hex?: string | null; hexes?: string[] }): string[] {
  const parts = c.name.split(/[/&,+]|\band\b/i).map((s) => s.trim()).filter(Boolean);
  const found: ShoppingColorFamily[] = [];
  for (const part of parts.length ? parts : [c.name]) {
    for (const [re, fam] of FALLBACK_NAME_FAMILY) {
      if (re.test(part) && !found.includes(fam)) found.push(fam);
    }
  }
  if (found.length) return found;
  if (c.hexes?.length) {
    for (const hx of c.hexes) {
      const h = hx.replace("#", "").toLowerCase();
      if ((h === "000000" || h === "111111") && !found.includes("Black")) found.push("Black");
      if (h === "ffffff" && !found.includes("White")) found.push("White");
    }
    if (found.length) return found;
  }
  if (c.hex) {
    const h = c.hex.replace("#", "").toLowerCase();
    if (h === "000000" || h === "111111") return ["Black"];
    if (h === "ffffff") return ["White"];
  }
  return ["Other"];
}

const DEFAULT_HELPERS: ShoppingColorHelpers = {
  colorGroups: fallbackFamilies,
  colorHex: (c) => c.hex || fallbackHex(c.name),
  guessHex: fallbackHex,
};

export function familySwatch(family: ShoppingColorFamily, helpers?: ShoppingColorHelpers): string {
  return helpers?.familySwatch ? helpers.familySwatch(family) : FALLBACK_SWATCH[family];
}

export function colorFamiliesOf(
  c: { name: string; hex?: string | null; hexes?: string[] },
  helpers: ShoppingColorHelpers = DEFAULT_HELPERS,
): ShoppingColorFamily[] {
  const groups = helpers.colorGroups(c);
  if (groups.length === 0) return ["Other"];
  const known = new Set<string>(SHOPPING_COLOR_FAMILIES);
  const mapped = groups.map((g): ShoppingColorFamily =>
    g === "Unknown" || !known.has(g) ? "Other" : (g as ShoppingColorFamily),
  );
  return [...new Set(mapped)];
}

/** Single shared helper for spool color info (`hex`, `hexes`, and color families) across inventory, counts, and check. */
export function spoolColorInfo(
  sp: SpoolRecord,
  stashByReagent: Map<string, StashFilament>,
  reagentById: Map<string, ResolvedReagent["reagent"]>,
  helpers: ShoppingColorHelpers = DEFAULT_HELPERS,
): { hex?: string; hexes?: string[]; families: ShoppingColorFamily[] } {
  const colorLower = sp.color.toLowerCase();
  const stashColor = stashByReagent.get(sp.reagent_id)?.colors.find((c) => c.name.toLowerCase() === colorLower);
  const reagentColor = reagentById.get(sp.reagent_id)?.colors?.find((c) => c.name.toLowerCase() === colorLower);
  const hexes = stashColor?.hexes?.length
    ? stashColor.hexes
    : reagentColor?.hexes?.length
      ? reagentColor.hexes
      : undefined;
  const hex = sp.hex || stashColor?.hex || reagentColor?.hex || helpers.colorHex({ name: sp.color });
  const families = colorFamiliesOf({ name: sp.color, hex, hexes }, helpers);
  return { hex, hexes, families };
}

/** Package size and empty-spool weight from the filament's catalog (matches `spools.ts:packageFor`). */
export function packageForReagentColor(
  reagent: ResolvedReagent["reagent"] | undefined,
  colorName?: string,
): { weight_g: number; spool_weight_g?: number; gtin?: string } {
  const colors = reagent?.colors ?? [];
  const matched = colorName
    ? colors.find((c) => c.name.toLowerCase() === colorName.toLowerCase())
    : undefined;
  const pkgs = matched?.packages ?? (colors.length === 1 ? colors[0]?.packages : undefined) ?? [];
  const best = pkgs.find((p) => p.weight_g === 1000) ?? pkgs[0];
  if (best && typeof best.weight_g === "number" && best.weight_g > 0) {
    return {
      weight_g: best.weight_g,
      ...(best.spool_weight_g ? { spool_weight_g: best.spool_weight_g } : {}),
      ...(best.gtin ? { gtin: best.gtin } : {}),
    };
  }
  return { weight_g: 1000 };
}

export interface InventoryRow {
  key: string;
  reagentId: string;
  brand: string;
  name: string;
  label: string;
  material: string;
  color: string;
  hex?: string;
  hexes?: string[];
  colorFamilies: ShoppingColorFamily[];
  unopened: number;
  open: number;
  totalSpools: number;
  remainingG: number;
  status: KeepStockedStatus;
  statusLabel: "Out" | "Low" | "";
  price?: number;
  buyAgain?: "yes" | "maybe" | "no";
  storeUrl?: string;
}

export interface ShoppingSuggestion {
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
  status: KeepStockedStatus;
  price?: number;
  buyAgain?: "yes" | "maybe" | "no";
  storeUrl?: string;
}

export function slugPart(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function shoppingItemId(name: string, nowMs = Date.now(), suffix?: string): string {
  const base = slugPart(name).slice(0, 40) || "item";
  const tail = suffix ? slugPart(suffix).slice(0, 12) : nowMs.toString(36).slice(-6);
  return `${base}-${tail}`.replace(/^-+|-+$/g, "");
}

function reagentMaps(reagents: ResolvedReagent[]) {
  const byId = new Map<string, ResolvedReagent["reagent"]>();
  for (const r of reagents) byId.set(r.id, r.reagent);
  return byId;
}

function materialOf(reagent?: ResolvedReagent["reagent"]): string {
  return (reagent?.material || reagent?.family || "Unknown").trim();
}

function isActiveSpool(s: SpoolRecord): boolean {
  return !s.emptied;
}

function rowStatusFromKeepStocked(
  ksRows: KeepStockedRow[],
  reagentId: string,
  colorLower: string,
  totalSpools: number,
  remainingG: number,
): KeepStockedStatus {
  const colorMatch = ksRows.find(
    (r) => r.reagentId === reagentId && r.color && r.color.toLowerCase() === colorLower,
  );
  if (colorMatch) return colorMatch.status;
  if (totalSpools === 0 && remainingG <= 0) return "out";
  const filamentMatch = ksRows.find((r) => r.reagentId === reagentId && !r.color);
  if (filamentMatch && filamentMatch.status !== "ok") return filamentMatch.status;
  return "ok";
}

function statusLabelOf(status: KeepStockedStatus): "Out" | "Low" | "" {
  if (status === "out") return "Out";
  if (status === "low") return "Low";
  return "";
}

/** Builds one inventory row per `(reagent, color)` across active spools and keep-stocked targets. */
export function buildInventoryRows(
  data: ShoppingData,
  nowMs = Date.now(),
  helpers: ShoppingColorHelpers = DEFAULT_HELPERS,
): InventoryRow[] {
  const reagentById = reagentMaps(data.reagents);
  const stashById = new Map(data.stash.map((st) => [st.reagent_id, st]));
  const ksRows = evaluateKeepStocked(data.stash, data.spools, data.prints, data.reagents, nowMs);

  const buckets = new Map<
    string,
    {
      reagentId: string;
      color: string;
      hex?: string;
      hexes?: string[];
      spools: SpoolRecord[];
    }
  >();

  for (const sp of data.spools) {
    if (!isActiveSpool(sp)) continue;
    const key = `${sp.reagent_id}|${sp.color.toLowerCase()}`;
    const info = spoolColorInfo(sp, stashById, reagentById, helpers);
    const existing = buckets.get(key);
    if (existing) {
      existing.spools.push(sp);
      if (!existing.hex && info.hex) existing.hex = info.hex;
      if (!existing.hexes && info.hexes?.length) existing.hexes = info.hexes;
    } else {
      buckets.set(key, {
        reagentId: sp.reagent_id,
        color: sp.color,
        hex: info.hex,
        hexes: info.hexes,
        spools: [sp],
      });
    }
  }

  // Ensure colors with keep_stocked targets appear even at 0 spools (so "Out" shows up).
  for (const st of data.stash) {
    for (const c of st.colors) {
      const key = `${st.reagent_id}|${c.name.toLowerCase()}`;
      const existing = buckets.get(key);
      if (existing) {
        if (!existing.hex && c.hex) existing.hex = c.hex;
        if (!existing.hexes && c.hexes?.length) existing.hexes = c.hexes;
      } else if (c.keep_stocked || c.spools > 0) {
        buckets.set(key, {
          reagentId: st.reagent_id,
          color: c.name,
          hex: c.hex,
          hexes: c.hexes,
          spools: [],
        });
      }
    }
  }

  const rows: InventoryRow[] = [];
  for (const [key, b] of buckets.entries()) {
    const r = reagentById.get(b.reagentId);
    const st = stashById.get(b.reagentId);
    const brand = r?.brand || "Unknown";
    const name = r?.name || b.reagentId;
    const label = r ? `${r.brand} ${r.name}` : b.reagentId;
    const material = materialOf(r);
    const colorObj = st?.colors.find((c) => c.name.toLowerCase() === b.color.toLowerCase());
    const hex = b.hex || colorObj?.hex || helpers.colorHex({ name: b.color });
    const hexes = b.hexes || colorObj?.hexes;
    const colorFamilies = colorFamiliesOf({ name: b.color, hex, hexes }, helpers);

    let unopened = 0;
    let open = 0;
    let remainingG = 0;
    for (const sp of b.spools) {
      if (isUnopenedSpool(sp)) unopened += 1;
      else open += 1;
      remainingG += spoolRemainingG(sp);
    }
    const legacy = b.spools.length === 0 ? colorObj?.spools || 0 : 0;
    unopened += legacy;
    const totalSpools = unopened + open;
    const status = rowStatusFromKeepStocked(ksRows, b.reagentId, b.color.toLowerCase(), totalSpools, remainingG);
    const lastSpoolPrice = b.spools.find((s) => typeof s.price === "number" && Number.isFinite(s.price))?.price;

    rows.push({
      key,
      reagentId: b.reagentId,
      brand,
      name,
      label,
      material,
      color: b.color,
      hex,
      hexes,
      colorFamilies,
      unopened,
      open,
      totalSpools,
      remainingG: Math.round(remainingG),
      status,
      statusLabel: statusLabelOf(status),
      price: st?.price ?? lastSpoolPrice,
      buyAgain: st?.buy_again,
      storeUrl: reagentStoreUrl(r),
    });
  }
  return rows;
}

/** Filters and sorts inventory rows for the "What I have" tab. */
export function filterAndSortInventory(
  rows: InventoryRow[],
  sort: ShoppingSort,
  query: string,
  colorFilter?: ShoppingColorFamily | "All",
): InventoryRow[] {
  const q = query.trim().toLowerCase();
  const filtered = rows.filter((row) => {
    if (colorFilter && colorFilter !== "All" && !row.colorFamilies.includes(colorFilter)) {
      return false;
    }
    if (!q) return true;
    const hay = `${row.brand} ${row.name} ${row.material} ${row.color} ${row.colorFamilies.join(" ")} ${row.statusLabel}`.toLowerCase();
    return hay.includes(q);
  });

  const statusRank = (s: KeepStockedStatus) => (s === "out" ? 0 : s === "low" ? 1 : 2);
  return [...filtered].sort((a, b) => {
    if (sort === "low") {
      const dr = statusRank(a.status) - statusRank(b.status);
      if (dr !== 0) return dr;
      return `${a.label} ${a.color}`.localeCompare(`${b.label} ${b.color}`);
    }
    if (sort === "color") {
      const ca = SHOPPING_COLOR_FAMILIES.indexOf(a.colorFamilies[0] ?? "Other");
      const cb = SHOPPING_COLOR_FAMILIES.indexOf(b.colorFamilies[0] ?? "Other");
      if (ca !== cb) return ca - cb;
      return `${a.color} ${a.label}`.localeCompare(`${b.color} ${b.label}`);
    }
    if (sort === "material") {
      const dm = a.material.localeCompare(b.material);
      if (dm !== 0) return dm;
      return `${a.label} ${a.color}`.localeCompare(`${b.label} ${b.color}`);
    }
    const db = a.brand.localeCompare(b.brand);
    if (db !== 0) return db;
    return `${a.name} ${a.color}`.localeCompare(`${b.name} ${b.color}`);
  });
}

/** Counts active spools per color family; multi-color spools show under each family, total counts each spool once. */
export function countByColorFamily(
  spools: SpoolRecord[],
  helpers: ShoppingColorHelpers = DEFAULT_HELPERS,
  stash: StashFilament[] = [],
  reagents: ResolvedReagent[] = [],
): {
  byFamily: Record<ShoppingColorFamily, number>;
  uniqueTotal: number;
} {
  const byFamily = {} as Record<ShoppingColorFamily, number>;
  for (const fam of SHOPPING_COLOR_FAMILIES) byFamily[fam] = 0;

  const stashByReagent = new Map(stash.map((st) => [st.reagent_id, st]));
  const reagentById = reagentMaps(reagents);

  let uniqueTotal = 0;
  for (const sp of spools) {
    if (!isActiveSpool(sp)) continue;
    uniqueTotal += 1;
    const { families } = spoolColorInfo(sp, stashByReagent, reagentById, helpers);
    for (const f of families) byFamily[f] += 1;
  }
  return { byFamily, uniqueTotal };
}

export interface DoIHaveResult {
  exactLine: string;
  exactUnopened: number;
  exactOpen: number;
  exactGrams: number;
  sameColorLine: string;
  sameColorTotal: number;
  sameMaterialLine: string;
  sameMaterialColors: string[];
  verdict: string;
}

function normMaterial(m: string): string {
  return m.trim().toUpperCase().split(/[\s\-+]/)[0] || m.trim().toUpperCase();
}

/** Answers "Do I have this?" in the exact 4-line order specified in the plan. */
export function checkDoIHave(
  data: ShoppingData,
  query: {
    color?: string;
    colorFamily?: ShoppingColorFamily;
    hex?: string;
    material?: string;
    reagentId?: string;
    reagentColor?: string;
  },
  nowMs = Date.now(),
  helpers: ShoppingColorHelpers = DEFAULT_HELPERS,
): DoIHaveResult {
  const reagentById = reagentMaps(data.reagents);
  const stashByReagent = new Map(data.stash.map((st) => [st.reagent_id, st]));
  const ksRows = evaluateKeepStocked(data.stash, data.spools, data.prints, data.reagents, nowMs);

  const qColor = (query.reagentColor || query.color || "").trim();
  const qHex = query.hex || (qColor ? helpers.guessHex(qColor) : undefined);
  const qFam: ShoppingColorFamily =
    query.colorFamily ||
    (qColor || qHex ? colorFamiliesOf({ name: qColor || "Other", hex: qHex }, helpers)[0] : "Other");
  const matchedReagent = query.reagentId ? reagentById.get(query.reagentId) : undefined;
  const qMat = (query.material || (matchedReagent ? materialOf(matchedReagent) : "")).trim();
  const qMatNorm = qMat ? normMaterial(qMat) : "";

  const active = data.spools.filter(isActiveSpool);
  const enriched = active.map((sp) => {
    const r = reagentById.get(sp.reagent_id);
    const mat = materialOf(r);
    const matNorm = normMaterial(mat);
    const info = spoolColorInfo(sp, stashByReagent, reagentById, helpers);
    return { sp, r, mat, matNorm, fams: info.families };
  });

  const colorMatches = enriched.filter((e) =>
    query.colorFamily || qColor || qHex ? e.fams.includes(qFam) : true,
  );
  const exactFamilyMat = colorMatches.filter((e) => (qMatNorm ? e.matNorm === qMatNorm : true));
  const exact = query.reagentId
    ? enriched.filter(
        (e) =>
          e.sp.reagent_id === query.reagentId &&
          (!query.reagentColor || e.sp.color.toLowerCase() === query.reagentColor.toLowerCase()),
      )
    : exactFamilyMat;

  let exactUnopened = 0;
  let exactOpen = 0;
  let exactGrams = 0;
  for (const e of exact) {
    if (isUnopenedSpool(e.sp)) exactUnopened += 1;
    else exactOpen += 1;
    exactGrams += spoolRemainingG(e.sp);
  }
  const exactSubject = query.reagentId
    ? `${matchedReagent ? `${matchedReagent.brand} ${matchedReagent.name}` : query.reagentId}${query.reagentColor ? ` (${query.reagentColor})` : ""}`
    : `${qFam} ${qMat}`.trim();
  const exactLine = query.reagentId
    ? `${exactSubject}: ${exactUnopened} unopened, ${exactOpen} open (${Math.round(exactGrams)} g).`
    : `You have ${exactUnopened} unopened, ${exactOpen} open (${Math.round(exactGrams)} g).`;

  const byMat = new Map<string, number>();
  for (const e of colorMatches) {
    byMat.set(e.matNorm, (byMat.get(e.matNorm) ?? 0) + 1);
  }
  const colorWord = qFam === "Other" && qColor ? qColor.toLowerCase() : qFam.toLowerCase();
  const matBreakdown = [...byMat.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([m, n]) => `${n} ${m}`)
    .join(", ");
  const sameColorLine =
    colorMatches.length === 0
      ? `0 ${colorWord} spools.`
      : `${colorMatches.length} ${colorWord} ${colorMatches.length === 1 ? "spool" : "spools"}: ${matBreakdown}.`;

  const otherColorMap = new Map<string, number>();
  for (const e of enriched) {
    if (qMatNorm && e.matNorm !== qMatNorm) continue;
    if ((query.colorFamily || qColor || qHex) && e.fams.includes(qFam)) continue;
    otherColorMap.set(e.sp.color, (otherColorMap.get(e.sp.color) ?? 0) + 1);
  }
  const sameMaterialColors = [...otherColorMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([c, n]) => `${n} ${c}`);
  const matWord = qMat || "this material";
  const sameMaterialLine =
    sameMaterialColors.length === 0
      ? `No other ${matWord} colors.`
      : `Other ${matWord} colors: ${sameMaterialColors.join(", ")}.`;

  // Verdict: check keep_stocked rows directly for the matched filament/color (even at 0 spools).
  const matchingKs = query.reagentId
    ? ksRows.filter(
        (k) =>
          k.reagentId === query.reagentId &&
          (!k.color || !query.reagentColor || k.color.toLowerCase() === query.reagentColor.toLowerCase()),
      )
    : ksRows.filter((k) => {
        const r = reagentById.get(k.reagentId);
        if (qMatNorm && normMaterial(materialOf(r)) !== qMatNorm) return false;
        if (!k.color) return exact.some((e) => e.sp.reagent_id === k.reagentId);
        const stColor = stashByReagent
          .get(k.reagentId)
          ?.colors.find((c) => c.name.toLowerCase() === k.color!.toLowerCase());
        const fams = colorFamiliesOf({ name: k.color, hex: stColor?.hex, hexes: stColor?.hexes }, helpers);
        return fams.includes(qFam);
      });

  const belowMin = matchingKs.some((k) => k.status === "low" || k.status === "out");
  let verdict = "No minimum set.";
  if (exact.length === 0 && belowMin) {
    verdict = "None on hand — below your minimum.";
  } else if (exact.length === 0) {
    verdict = "None on hand. No minimum set.";
  } else if (belowMin) {
    verdict = "Below your minimum — worth buying.";
  } else if (matchingKs.length > 0) {
    verdict = "Meets your minimum.";
  }

  return {
    exactLine,
    exactUnopened,
    exactOpen,
    exactGrams: Math.round(exactGrams),
    sameColorLine,
    sameColorTotal: colorMatches.length,
    sameMaterialLine,
    sameMaterialColors,
    verdict,
  };
}

/** Suggested items to buy, reusing `evaluateKeepStocked` from `reports.pure.ts`. */
export function buildSuggestions(
  data: ShoppingData,
  nowMs = Date.now(),
  helpers: ShoppingColorHelpers = DEFAULT_HELPERS,
): ShoppingSuggestion[] {
  const reagentById = reagentMaps(data.reagents);
  const stashById = new Map(data.stash.map((st) => [st.reagent_id, st]));
  const ksRows = evaluateKeepStocked(data.stash, data.spools, data.prints, data.reagents, nowMs);

  const out: ShoppingSuggestion[] = [];
  for (const row of ksRows) {
    if (row.status === "ok" && (row.daysLeft === null || row.daysLeft > 30)) continue;
    const r = reagentById.get(row.reagentId);
    const st = stashById.get(row.reagentId);
    const colorObj = row.color
      ? st?.colors.find((c) => c.name.toLowerCase() === row.color!.toLowerCase())
      : undefined;
    const pkg = packageForReagentColor(r, row.color);

    let needSpools = 0;
    if (typeof row.target.min_spools === "number" && row.target.min_spools > row.unopenedSpools) {
      needSpools = row.target.min_spools - row.unopenedSpools;
    }
    let needFromG = 0;
    if (typeof row.target.min_g === "number" && row.target.min_g > row.remainingG) {
      needFromG = Math.ceil((row.target.min_g - row.remainingG) / pkg.weight_g);
    }
    const suggestedQty = Math.max(1, needSpools, needFromG);
    const daysLeftLabel =
      row.daysLeft === null
        ? "not enough prints yet to tell"
        : `~${Math.max(0, Math.round(row.daysLeft))} days left`;
    const reason =
      row.status === "out"
        ? "Out of stock"
        : row.status === "low"
          ? `Below minimum (${row.unopenedSpools} unopened, ${Math.round(row.remainingG)} g left)`
          : "Running out soon";

    out.push({
      key: `${row.stashId}|${(row.color || "").toLowerCase()}`,
      stashId: row.stashId,
      reagentId: row.reagentId,
      brand: r?.brand || "Unknown",
      name: r?.name || row.reagentId,
      label: row.reagentLabel,
      material: materialOf(r),
      color: row.color,
      hex: colorObj?.hex || (row.color ? helpers.colorHex({ name: row.color }) : undefined),
      unopenedSpools: row.unopenedSpools,
      remainingG: Math.round(row.remainingG),
      spoolWeightG: pkg.weight_g,
      daysLeft: row.daysLeft,
      daysLeftLabel,
      suggestedQty,
      reason,
      status: row.status,
      price: st?.price,
      buyAgain: st?.buy_again,
      storeUrl: row.storeUrl,
    });
  }

  return out.sort((a, b) => {
    const rank = (s: KeepStockedStatus) => (s === "out" ? 0 : s === "low" ? 1 : 2);
    const dr = rank(a.status) - rank(b.status);
    if (dr !== 0) return dr;
    const da = a.daysLeft ?? Number.POSITIVE_INFINITY;
    const db = b.daysLeft ?? Number.POSITIVE_INFINITY;
    if (da !== db) return da - db;
    return `${a.label} ${a.color || ""}`.localeCompare(`${b.label} ${b.color || ""}`);
  });
}

/** True when a filament + optional color is already on the open (unticked, undeleted) shopping list. */
export function isOnShoppingList(
  items: StoredRecord<ShoppingItem>[],
  reagentId: string,
  color?: string,
): boolean {
  const cLower = (color || "").trim().toLowerCase();
  return items.some((r) => {
    const it = r.record;
    if (it.deleted_at || it.ticked) return false;
    if (it.reagent_id !== reagentId) return false;
    const ic = (it.color || "").trim().toLowerCase();
    return ic === cLower;
  });
}

/** Planned spools of a bought item that were never added. Once all were, deleting one later doesn't count. */
export function missingBoughtIds(item: ShoppingItem, existing: Set<string>): string[] {
  if (!item.bought_at || item.bought_done) return [];
  return (item.bought_spools ?? []).filter((id) => !existing.has(id));
}

/**
 * Merges two versions of the same shopping item:
 * - Removed (`deleted_at`) stays removed.
 * - Otherwise the newest tick/update timestamp wins.
 * - `bought_at`, `bought_spools` (union), and `bought_place` are always preserved from either side.
 */
export function mergeShoppingItems(a: ShoppingItem, b: ShoppingItem): ShoppingItem {
  const boughtAt = [a.bought_at, b.bought_at].filter(Boolean).sort().at(-1);
  const boughtSpoolsSet = new Set([...(a.bought_spools ?? []), ...(b.bought_spools ?? [])]);
  const boughtSpools = boughtSpoolsSet.size > 0 ? [...boughtSpoolsSet] : undefined;
  const boughtPlace = b.bought_place || a.bought_place;
  const preserve = {
    ...(a.bought_done || b.bought_done ? { bought_done: true } : {}),
    ...(boughtAt ? { bought_at: boughtAt } : {}),
    ...(boughtSpools ? { bought_spools: boughtSpools } : {}),
    ...(boughtPlace ? { bought_place: boughtPlace } : {}),
  };

  if (a.deleted_at || b.deleted_at) {
    const deletedAt = [a.deleted_at, b.deleted_at].filter(Boolean).sort().at(-1);
    return { ...(b.deleted_at ? b : a), ...preserve, deleted_at: deletedAt };
  }
  const ta = a.ticked_at || a.updated_at || "";
  const tb = b.ticked_at || b.updated_at || "";
  const winner = tb >= ta ? b : a;
  return { ...winner, ...preserve };
}

export interface BoughtPlan {
  alreadyBought: boolean;
  plannedIds: string[];
  missingIds: string[];
  weightG: number;
  spools: SpoolRecord[];
  updatedItem: ShoppingItem;
}

/**
 * Whether a save was refused because the record changed meanwhile. The words come from the
 * library itself (`Error::Changed` in crates/spoolbook-core/src/error.rs).
 */
export const isChangedError = (err: unknown) => /changed since it was read/i.test(String(err));

/** The number people see on a spool is the end of its id: the next free one for this color. */
export function nextSpoolNo(spools: Pick<SpoolRecord, "id" | "reagent_id" | "color">[], reagentId: string, color: string): number {
  const same = color.trim().toLowerCase();
  const nos = spools
    .filter((sp) => sp.reagent_id === reagentId && sp.color.trim().toLowerCase() === same)
    .map((sp) => Number(sp.id.match(/-(\d+)$/)?.[1] ?? 0));
  return Math.max(0, ...nos) + 1;
}

/** Spool ids made from the shopping item's id. They're saved on the item, so a retry uses the same ones. */
export function spoolIdsForItem(itemId: string, qty: number, firstNo = 1): string[] {
  const base = slugPart(itemId) || "item";
  const count = Math.max(1, Math.min(100, Math.round(qty)));
  return Array.from({ length: count }, (_, i) => `${base}-sp-${firstNo + i}`);
}

/**
 * Plans spools to add when marking a shopping item as Bought.
 * - Requires a real `reagent_id` present in `reagents` (never invents a filament).
 * - Uses the filament's own catalog spool size (`packageForReagentColor`).
 * - Generates deterministic IDs from `item.id` so a repeat or retry can never double-add.
 * - If `item.bought_at` is already set, returns only `missingIds` (for "Finish adding").
 */
export function planBoughtSpools(
  item: ShoppingItem,
  opts: {
    reagents: ResolvedReagent[];
    reagentId?: string;
    color?: string;
    hex?: string;
    qty: number;
    price?: number;
    store?: string;
    placeId?: string;
    existingSpoolIds: string[];
    /** The number the first new spool gets (`nextSpoolNo`). */
    firstNo?: number;
    nowIso?: string;
    today?: string;
  },
): BoughtPlan {
  const reagentId = opts.reagentId ?? item.reagent_id;
  if (!reagentId) {
    throw new Error("Pick which filament this is before marking it bought.");
  }
  const resolved = opts.reagents.find((r) => r.id === reagentId);
  if (!resolved) {
    throw new Error("That filament isn't in your library. Pick one or add it first.");
  }

  const nowIso = opts.nowIso || new Date().toISOString();
  const today = opts.today || nowIso.slice(0, 10);
  const color = (opts.color ?? item.color ?? "").trim() || resolved.reagent.colors?.[0]?.name || "Default";
  const pkg = packageForReagentColor(resolved.reagent, color);
  const existingSet = new Set(opts.existingSpoolIds);

  const plannedIds = item.bought_spools?.length
    ? item.bought_spools
    : spoolIdsForItem(item.id, opts.qty, opts.firstNo);
  const missingIds = plannedIds.filter((id) => !existingSet.has(id));

  if (item.bought_at && missingIds.length === 0) {
    return {
      alreadyBought: true,
      plannedIds,
      missingIds: [],
      weightG: pkg.weight_g,
      spools: [],
      updatedItem: item,
    };
  }

  const store = opts.store?.trim() || item.store?.trim() || undefined;
  const placeId = opts.placeId?.trim() || item.bought_place?.trim() || undefined;
  const price =
    typeof opts.price === "number" && Number.isFinite(opts.price) && opts.price >= 0
      ? opts.price
      : undefined;

  const spools: SpoolRecord[] = missingIds.map((id) => ({
    id,
    schema: 1,
    reagent_id: reagentId,
    color,
    hex: opts.hex ?? item.hex,
    weight_g: pkg.weight_g,
    remaining_g: pkg.weight_g,
    ...(pkg.spool_weight_g ? { spool_weight_g: pkg.spool_weight_g } : {}),
    ...(pkg.gtin ? { gtin: pkg.gtin } : {}),
    added: today,
    purchased: today,
    price,
    store,
    ...(placeId ? { location: { place: placeId } } : {}),
    notes: item.note?.trim() || undefined,
  }));

  return {
    alreadyBought: false,
    plannedIds,
    missingIds,
    weightG: pkg.weight_g,
    spools,
    updatedItem: {
      ...item,
      reagent_id: reagentId,
      brand: resolved.reagent.brand,
      material: materialOf(resolved.reagent),
      color,
      hex: opts.hex ?? item.hex,
      qty: plannedIds.length,
      price: price ?? item.price,
      store,
      ticked: true,
      ticked_at: item.ticked_at || nowIso,
      bought_at: item.bought_at || nowIso,
      bought_spools: plannedIds,
      ...(placeId ? { bought_place: placeId } : {}),
    },
  };
}

export interface BoughtFlowOutcome {
  status: "done" | "partial" | "conflict";
  savedItem?: StoredRecord<ShoppingItem>;
  createdSpools: StoredRecord<SpoolRecord>[];
  failedIds: string[];
  error?: string;
}

/**
 * Executes Bought safely:
 * 1. Saves the item FIRST (with its version, `bought_at`, and `bought_spools`).
 *    If that fails or conflicts, NO spools are created.
 * 2. Then creates only the missing deterministic spool IDs.
 *    If one fails, returns `partial` with the remaining `failedIds` so the UI offers "Finish adding".
 */
export async function executeBoughtFlow(
  plan: BoughtPlan,
  itemNeedsSave: boolean,
  deps: {
    saveItem: (item: ShoppingItem) => Promise<StoredRecord<ShoppingItem>>;
    saveSpool: (spool: SpoolRecord) => Promise<StoredRecord<SpoolRecord>>;
  },
): Promise<BoughtFlowOutcome> {
  let savedItem: StoredRecord<ShoppingItem> | undefined;
  if (itemNeedsSave) {
    try {
      savedItem = await deps.saveItem(plan.updatedItem);
    } catch (err) {
      return {
        status: "conflict",
        createdSpools: [],
        failedIds: plan.spools.map((s) => s.id),
        error: String(err),
      };
    }
  }

  const createdSpools: StoredRecord<SpoolRecord>[] = [];
  const failedIds: string[] = [];
  let firstErr: string | undefined;

  for (const sp of plan.spools) {
    try {
      const saved = await deps.saveSpool(sp);
      createdSpools.push(saved);
    } catch (err) {
      // The id has this item's own id in it, so a spool that's there already is from an earlier try.
      if (/already exists/i.test(String(err))) continue;
      failedIds.push(sp.id);
      if (!firstErr) firstErr = String(err);
    }
  }

  if (failedIds.length > 0) {
    return {
      status: "partial",
      savedItem,
      createdSpools,
      failedIds,
      error: firstErr,
    };
  }
  return {
    status: "done",
    savedItem,
    createdSpools,
    failedIds: [],
  };
}
