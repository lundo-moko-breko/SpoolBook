// Suggest useful filament mixes and find the closest mix to a target color.
//
// Blended colors always come from blend() in ./mix.ts with slots in ascending
// slot order so there is only one mixing model in the app.
//
// Color math:
// - sRGB -> CIE L*a*b* (D65): W3C CSS Color Module Level 4
//   https://www.w3.org/TR/css-color-4/
// - Perceptual distance: CIEDE2000 (kL = kC = kH = 1), Sharma, Wu & Dalal (2005)
//   https://hajim.rochester.edu/ece/sites/gsharma/papers/CIEDE2000CRNAFeb05.pdf

import { blend } from "./mix.ts";

export type Lab = readonly [number, number, number];

export interface LoadedSlot {
  /** 1-based slot number on the printer / feed. */
  slot: number;
  /** Display name of the loaded filament / spool. */
  name: string;
  /** Raw material string (e.g. "PLA Matte", "PLA-CF", "PETG"). Normalized via mixMaterial(). */
  material: string;
  /** Primary sRGB hex color (e.g. "#C82829"). */
  hex: string;
  /** Optional display color name, used to detect multicolor filaments when no hexes array is given. */
  colorName?: string;
  /** Optional multi-color hex list (2+ valid hexes marks the slot as multicolor). */
  hexes?: readonly string[];
  /** Explicit multicolor flag (e.g. from colors.ts multiHexes/isMulticolor). */
  multicolor?: boolean;
  /** Explicit support-filament flag (e.g. from reagent.support_role or soluble). */
  support?: boolean;
  /** Optional filament traits/tags (e.g. from reagent.traits). A "support" tag excludes the slot. */
  traits?: readonly string[];
  /** Optional filament line name (e.g. "Support for PLA"), checked when no tags are present. */
  filamentName?: string;
  /** Optional slot label such as "AMS 1 · A2" or "Slot 2". */
  slotLabel?: string;
}

export interface EligibleSlot {
  slot: number;
  name: string;
  material: string;
  hex: string;
  lab: Lab;
  slotLabel?: string;
}

export interface SuggestedMix {
  material: string;
  slots: EligibleSlot[];
  shares: number[];
  color: string;
  lab: Lab;
}

export interface ClosestMixResult {
  mix: SuggestedMix | null;
  distance: number;
  loadedCloser: { slot: EligibleSlot; distance: number } | null;
  farOff: boolean;
}

/**
 * Minimum CIEDE2000 distance for a suggested mix to count as clearly distinct
 * from every loaded color and from every other suggested mix.
 *
 * In CIEDE2000, ~1–2 is barely noticeable, ~5 is clearly different side-by-side,
 * and 12 guarantees an unmistakably distinct color on a printed part even with
 * real-world filament pigment and lighting variation.
 */
export const CLEAR_DISTANCE = 12;

/**
 * CIEDE2000 distance above which even the closest available mix (or loaded
 * filament) is visibly far from the requested target color.
 */
export const FAR_DISTANCE = 15;

const MULTICOLOR_RE = /rainbow|multi|dual|tri[- ]?colou?r|gradient|cmyk|chameleon|galaxy/i;
const SUPPORT_RE = /\bsupport\b/i;
const FINISH_WORD_RE = /(^|[\s-]+)(?:basic|matte|silk)(?=$|[\s-]+)/gi;
const HEX6_RE = /^#?[0-9a-f]{6}$/i;

// 2-filament splits in 5% steps, each >= 20%, summing to 100%.
const TWO_SPLITS: readonly (readonly [number, number])[] = (() => {
  const out: [number, number][] = [];
  for (let a = 20; a <= 80; a += 5) {
    out.push([a / 100, (100 - a) / 100]);
  }
  return out;
})();

// 3-filament splits in 5% steps, each >= 20%, summing to 100% (45 splits).
const THREE_SPLITS: readonly (readonly [number, number, number])[] = (() => {
  const out: [number, number, number][] = [];
  for (let a = 20; a <= 60; a += 5) {
    for (let b = 20; b <= 80 - a; b += 5) {
      const c = 100 - a - b;
      if (c >= 20) out.push([a / 100, b / 100, c / 100]);
    }
  }
  return out;
})();

// Coarse 20%-step 3-filament splits used to screen triples when many slots share a material.
const THREE_SPLITS_COARSE: readonly (readonly [number, number, number])[] = [
  [0.2, 0.2, 0.6],
  [0.2, 0.4, 0.4],
  [0.2, 0.6, 0.2],
  [0.4, 0.2, 0.4],
  [0.4, 0.4, 0.2],
  [0.6, 0.2, 0.2],
];

const POW25_7 = 25 ** 7;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function normalizeHex(hex?: string | null): string | null {
  if (!hex) return null;
  const trimmed = hex.trim();
  if (!HEX6_RE.test(trimmed)) return null;
  const raw = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  return `#${raw.toUpperCase()}`;
}

function srgbToLinear(u: number): number {
  return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4;
}

function labF(t: number): number {
  return t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;
}

/** Convert an sRGB hex string ("#RRGGBB") to CIE L*a*b* under illuminant D65. */
export function hexToLab(hex: string): Lab {
  const clean = normalizeHex(hex);
  if (!clean) return [0, 0, 0];
  const n = parseInt(clean.slice(1), 16);
  const rl = srgbToLinear(((n >> 16) & 255) / 255);
  const gl = srgbToLinear(((n >> 8) & 255) / 255);
  const bl = srgbToLinear((n & 255) / 255);

  const x = 0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl;
  const y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
  const z = 0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl;

  // D65 reference white (CIE 1931 2-degree observer).
  const fx = labF(x / 0.95047);
  const fy = labF(y / 1.00000);
  const fz = labF(z / 1.08883);

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** CIEDE2000 perceptual color difference (kL = kC = kH = 1). */
export function deltaE2000(lab1: Lab, lab2: Lab): number {
  const [L1, a1, b1] = lab1;
  const [L2, a2, b2] = lab2;

  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) * 0.5;
  const Cbar7 = Cbar ** 7;
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + POW25_7)));

  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);

  let h1p = b1 === 0 && a1p === 0 ? 0 : Math.atan2(b1, a1p) * RAD2DEG;
  if (h1p < 0) h1p += 360;
  let h2p = b2 === 0 && a2p === 0 ? 0 : Math.atan2(b2, a2p) * RAD2DEG;
  if (h2p < 0) h2p += 360;

  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  const C1pC2p = C1p * C2p;

  let dhp = 0;
  if (C1pC2p !== 0) {
    const dh = h2p - h1p;
    if (Math.abs(dh) <= 180) dhp = dh;
    else if (dh > 180) dhp = dh - 360;
    else dhp = dh + 360;
  }
  const dHp = 2 * Math.sqrt(C1pC2p) * Math.sin((dhp * 0.5) * DEG2RAD);

  const Lbarp = (L1 + L2) * 0.5;
  const Cbarp = (C1p + C2p) * 0.5;

  let hbarp: number;
  if (C1pC2p === 0) {
    hbarp = h1p + h2p;
  } else if (Math.abs(h1p - h2p) <= 180) {
    hbarp = (h1p + h2p) * 0.5;
  } else if (h1p + h2p < 360) {
    hbarp = (h1p + h2p + 360) * 0.5;
  } else {
    hbarp = (h1p + h2p - 360) * 0.5;
  }

  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * DEG2RAD) +
    0.24 * Math.cos((2 * hbarp) * DEG2RAD) +
    0.32 * Math.cos((3 * hbarp + 6) * DEG2RAD) -
    0.20 * Math.cos((4 * hbarp - 63) * DEG2RAD);

  const dTheta = 30 * Math.exp(-(((hbarp - 275) / 25) ** 2));
  const Cbarp7 = Cbarp ** 7;
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + POW25_7));

  const L50sq = (Lbarp - 50) ** 2;
  const SL = 1 + (0.015 * L50sq) / Math.sqrt(20 + L50sq);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin((2 * dTheta) * DEG2RAD) * RC;

  const dL = dLp / SL;
  const dC = dCp / SC;
  const dH = dHp / SH;

  return Math.sqrt(dL * dL + dC * dC + dH * dH + RT * dC * dH);
}

function isSlotMulticolor(slot: LoadedSlot): boolean {
  if (slot.multicolor) return true;
  if (slot.hexes) {
    const valid = slot.hexes.filter((h) => normalizeHex(h) !== null);
    if (valid.length >= 2) return true;
  }
  if (slot.colorName && MULTICOLOR_RE.test(slot.colorName)) return true;
  if (MULTICOLOR_RE.test(slot.name)) return true;
  return false;
}

/**
 * Normalize a filament material string for mixing.
 * Folds only finish or marketing words (+, Basic, Matte, Silk) while keeping
 * type modifiers (e.g. -CF, -GF, -AERO, 6, 12) distinct so incompatible
 * filaments are never mixed.
 */
export function mixMaterial(raw?: string | null): string {
  if (!raw) return "";
  return raw
    .replace(/\+/g, " ")
    .replace(FINISH_WORD_RE, "$1")
    .replace(/--+/g, "-")
    .replace(/^[-\s]+|[-\s]+$/g, "")
    .replace(/\s+/g, " ")
    .toUpperCase();
}

function isSlotSupport(slot: LoadedSlot): boolean {
  if (slot.support) return true;
  const traits = slot.traits ?? [];
  if (traits.some((t) => SUPPORT_RE.test(t))) return true;
  if (traits.length === 0) {
    if (SUPPORT_RE.test(slot.name)) return true;
    if (slot.filamentName && SUPPORT_RE.test(slot.filamentName)) return true;
  }
  return false;
}

/**
 * Filter loaded slots down to mixable candidates:
 * - sorted by ascending slot number
 * - must have a real 6-digit hex and a non-empty material
 * - excludes multicolor and support filaments
 * - deduplicates identical colors within the same material (keeps lowest slot)
 */
export function eligibleSlots(slots: readonly LoadedSlot[]): EligibleSlot[] {
  const sorted = [...slots].sort((a, b) => a.slot - b.slot);
  const seen = new Set<string>();
  const out: EligibleSlot[] = [];

  for (const s of sorted) {
    if (!Number.isFinite(s.slot)) continue;
    const hex = normalizeHex(s.hex);
    if (!hex) continue;
    if (isSlotMulticolor(s)) continue;
    if (isSlotSupport(s)) continue;
    const material = mixMaterial(s.material);
    if (!material) continue;
    const dedupKey = `${material}|${hex}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push({
      slot: s.slot,
      name: s.name,
      material,
      hex,
      lab: hexToLab(hex),
      slotLabel: s.slotLabel,
    });
  }
  return out;
}

function groupByMaterial(slots: readonly EligibleSlot[]): Map<string, EligibleSlot[]> {
  const groups = new Map<string, EligibleSlot[]>();
  for (const s of slots) {
    const list = groups.get(s.material);
    if (list) list.push(s);
    else groups.set(s.material, [s]);
  }
  return groups;
}

/** Returns true when at least two eligible slots share the same base material. */
export function hasMixableSlots(slots: readonly LoadedSlot[]): boolean {
  const groups = groupByMaterial(eligibleSlots(slots));
  for (const list of groups.values()) {
    if (list.length >= 2) return true;
  }
  return false;
}

function minDistanceTo(lab: Lab, refs: readonly Lab[]): number {
  let min = Infinity;
  for (let i = 0; i < refs.length; i++) {
    const d = deltaE2000(lab, refs[i]);
    if (d < min) min = d;
  }
  return min;
}

function mixTieKey(m: SuggestedMix): string {
  const slotKey = m.slots.map((s) => String(s.slot).padStart(4, "0")).join(",");
  const shareKey = m.shares.map((s) => String(Math.round(s * 100)).padStart(3, "0")).join(",");
  return `${slotKey}|${shareKey}`;
}

function makeMix(material: string, slots: EligibleSlot[], shares: readonly number[]): SuggestedMix {
  // Slots are always in ascending slot order before calling blend().
  const color = blend(
    slots.map((s) => s.hex),
    [...shares],
  );
  return {
    material,
    slots,
    shares: [...shares],
    color,
    lab: hexToLab(color),
  };
}

function pickGreedy(
  candidates: SuggestedMix[],
  refs: Lab[],
  limit: number,
  picked: SuggestedMix[],
): void {
  if (candidates.length === 0 || picked.length >= limit) return;

  // Track each candidate's current min distance to all refs (loaded + picked).
  const minDist = new Float64Array(candidates.length);
  for (let i = 0; i < candidates.length; i++) {
    minDist[i] = minDistanceTo(candidates[i].lab, refs);
  }

  while (picked.length < limit) {
    let bestIdx = -1;
    let bestScore = -1;
    let bestKey = "";

    for (let i = 0; i < candidates.length; i++) {
      const d = minDist[i];
      if (d < CLEAR_DISTANCE) continue;
      const key = mixTieKey(candidates[i]);
      if (d > bestScore + 1e-9 || (Math.abs(d - bestScore) <= 1e-9 && key < bestKey)) {
        bestScore = d;
        bestIdx = i;
        bestKey = key;
      }
    }

    if (bestIdx === -1) break;
    const chosen = candidates[bestIdx];
    picked.push(chosen);
    refs.push(chosen.lab);
    minDist[bestIdx] = -1;

    // Update remaining candidates against the newly added mix.
    for (let i = 0; i < candidates.length; i++) {
      if (minDist[i] < CLEAR_DISTANCE) continue;
      const d = deltaE2000(candidates[i].lab, chosen.lab);
      if (d < minDist[i]) minDist[i] = d;
    }
  }
}

/**
 * Suggest up to `maxCount` (default 8) clearly distinct mixes from loaded slots.
 * Two-filament mixes are always chosen first; three-filament mixes fill any
 * remaining slots if fewer than `maxCount` distinct two-filament mixes exist.
 */
export function suggestMixes(slots: readonly LoadedSlot[], maxCount = 8): SuggestedMix[] {
  if (maxCount <= 0) return [];
  const eligible = eligibleSlots(slots);
  const groups = groupByMaterial(eligible);
  const mixableGroups = [...groups.entries()]
    .filter(([, list]) => list.length >= 2)
    .sort((a, b) => a[0].localeCompare(b[0]));
  if (mixableGroups.length === 0) return [];

  const refs: Lab[] = eligible.map((s) => s.lab);
  const picked: SuggestedMix[] = [];

  // Pass 1: 2-filament mixes.
  const twoCandidates: SuggestedMix[] = [];
  for (const [material, list] of mixableGroups) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const pair = [list[i], list[j]];
        for (const split of TWO_SPLITS) {
          twoCandidates.push(makeMix(material, pair, split));
        }
      }
    }
  }
  pickGreedy(twoCandidates, refs, maxCount, picked);

  // Pass 2: 3-filament mixes only if we still need more suggestions.
  if (picked.length < maxCount) {
    const threeCandidates: SuggestedMix[] = [];
    for (const [material, list] of mixableGroups) {
      if (list.length < 3) continue;
      const splits = list.length > 10 ? THREE_SPLITS_COARSE : THREE_SPLITS;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          for (let k = j + 1; k < list.length; k++) {
            const triple = [list[i], list[j], list[k]];
            for (const split of splits) {
              threeCandidates.push(makeMix(material, triple, split));
            }
          }
        }
      }
    }
    pickGreedy(threeCandidates, refs, maxCount, picked);
  }

  return picked;
}

/**
 * Find the closest 2- or 3-filament mix to `targetHex`.
 * Also reports whether a single loaded filament is already as close or closer,
 * and whether even the best match is noticeably far off (> FAR_DISTANCE).
 */
export function closestMix(slots: readonly LoadedSlot[], targetHex: string): ClosestMixResult {
  const cleanTarget = normalizeHex(targetHex);
  if (!cleanTarget) {
    return { mix: null, distance: Infinity, loadedCloser: null, farOff: true };
  }

  const targetLab = hexToLab(cleanTarget);
  const eligible = eligibleSlots(slots);

  let bestLoaded: { slot: EligibleSlot; distance: number } | null = null;
  for (const s of eligible) {
    const d = deltaE2000(s.lab, targetLab);
    if (
      !bestLoaded ||
      d < bestLoaded.distance - 1e-9 ||
      (Math.abs(d - bestLoaded.distance) <= 1e-9 && s.slot < bestLoaded.slot.slot)
    ) {
      bestLoaded = { slot: s, distance: d };
    }
  }

  const groups = groupByMaterial(eligible);
  const mixableGroups = [...groups.entries()]
    .filter(([, list]) => list.length >= 2)
    .sort((a, b) => a[0].localeCompare(b[0]));

  let bestMix: SuggestedMix | null = null;
  let bestDist = Infinity;
  let bestKey = "";

  const consider = (m: SuggestedMix) => {
    const d = deltaE2000(m.lab, targetLab);
    const key = `${m.slots.length}|${mixTieKey(m)}`;
    if (d < bestDist - 1e-9 || (Math.abs(d - bestDist) <= 1e-9 && key < bestKey)) {
      bestDist = d;
      bestMix = m;
      bestKey = key;
    }
  };

  for (const [material, list] of mixableGroups) {
    // All 2-filament mixes.
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const pair = [list[i], list[j]];
        for (const split of TWO_SPLITS) {
          consider(makeMix(material, pair, split));
        }
      }
    }

    // 3-filament mixes.
    if (list.length >= 3) {
      if (list.length <= 10) {
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            for (let k = j + 1; k < list.length; k++) {
              const triple = [list[i], list[j], list[k]];
              for (const split of THREE_SPLITS) {
                consider(makeMix(material, triple, split));
              }
            }
          }
        }
      } else {
        // Coarse-to-fine search keeps 16-slot runs well under 0.5 s even under
        // CPU contention while still checking full 5% steps on the best triples.
        const screenSplit: readonly [number, number, number] = [0.35, 0.35, 0.3];
        const topTriples: { triple: EligibleSlot[]; dist: number }[] = [];
        for (let i = 0; i < list.length; i++) {
          for (let j = i + 1; j < list.length; j++) {
            for (let k = j + 1; k < list.length; k++) {
              const triple = [list[i], list[j], list[k]];
              const m = makeMix(material, triple, screenSplit);
              topTriples.push({ triple, dist: deltaE2000(m.lab, targetLab) });
            }
          }
        }
        topTriples.sort((a, b) => a.dist - b.dist);
        const refineLimit = Math.min(25, topTriples.length);
        for (let idx = 0; idx < refineLimit; idx++) {
          const triple = topTriples[idx].triple;
          for (const split of THREE_SPLITS) {
            consider(makeMix(material, triple, split));
          }
        }
      }
    }
  }

  const loadedCloser =
    bestLoaded && (!bestMix || bestLoaded.distance <= bestDist + 1e-9) ? bestLoaded : null;
  const bestOverall = Math.min(bestDist, bestLoaded?.distance ?? Infinity);
  const farOff = bestOverall > FAR_DISTANCE;

  return {
    mix: bestMix,
    distance: bestDist,
    loadedCloser,
    farOff,
  };
}
