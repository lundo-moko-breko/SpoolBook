import { blend } from "./mix.ts";
import type { ProjectView, ProjectViewFilament } from "../types.ts";

/** Override for a single mixed filament slot in the color preview. */
export interface MixOverride {
  /** 1-based component filament numbers (2 or 3). */
  filaments?: number[];
  /** Component shares; normalized to add up to 1 if needed. */
  shares?: number[];
}

/** Temporary in-memory color overrides for `previewColors`. */
export interface PreviewChanges {
  /** Base filament index (1-based) -> replacement hex color. */
  colors?: Record<number, string>;
  /** Mixed filament index (1-based) -> overridden components and/or shares. */
  mixes?: Record<number, MixOverride>;
}

/** Result of computing preview colors per 1-based filament number. */
export interface PreviewResult {
  /** Final hex color for each 1-based filament number. */
  colors: Map<number, string>;
  /** Mixed filament numbers that are gradients (shown at the middle). */
  gradients: Set<number>;
  /** Mixed filament numbers that were re-blended because of a change. */
  reblended: Set<number>;
  /** Plain-language notes for gradients, missing filaments, or normalized shares. */
  notes: Map<number, string>;
}

export function normalizeHex(hex: string): string {
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-f]{6}/i.test(clean)) {
    return `#${clean.slice(0, 6).toUpperCase()}`;
  }
  return "#888888";
}

/**
 * Normalize a list of shares so positive finite entries add up to 1.
 * If none are positive, returns equal shares matching `count`.
 */
export function normalizeShares(raw: readonly number[] | undefined, count: number): { shares: number[]; adjusted: boolean } {
  if (count <= 0) return { shares: [], adjusted: false };
  if (!raw || raw.length !== count) {
    return { shares: Array(count).fill(1 / count), adjusted: true };
  }
  const clean = raw.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const sum = clean.reduce((a, b) => a + b, 0);
  if (sum <= 0) {
    return { shares: Array(count).fill(1 / count), adjusted: true };
  }
  const adjusted = Math.abs(sum - 1) > 1e-4 || clean.some((v, i) => v !== raw[i]);
  return { shares: clean.map((v) => v / sum), adjusted };
}

function isMix(f: ProjectViewFilament): boolean {
  return (f.filaments?.length ?? 0) > 1;
}

function arraysEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Compute preview colors per 1-based filament number without modifying `view`.
 *
 * A mix is re-blended with `blend()` only if one of its component filaments,
 * its component list, or its shares changed. Untouched filaments and mixes
 * keep the exact hex color stored in the file.
 */
export function previewColors(view: Pick<ProjectView, "filaments">, changes: PreviewChanges = {}): PreviewResult {
  const colors = new Map<number, string>();
  const gradients = new Set<number>();
  const reblended = new Set<number>();
  const notes = new Map<number, string>();

  const colorOverrides = changes.colors ?? {};
  const mixOverrides = changes.mixes ?? {};
  const byIndex = new Map<number, ProjectViewFilament>();
  for (const f of view.filaments) {
    byIndex.set(f.index, f);
  }

  // Pass 1: base (non-mixed) filaments.
  for (const f of view.filaments) {
    if (isMix(f)) continue;
    const override = colorOverrides[f.index];
    colors.set(f.index, override !== undefined ? normalizeHex(override) : f.color);
  }

  // Pass 2: mixed filaments.
  for (const f of view.filaments) {
    if (!isMix(f)) continue;
    const fileComps = f.filaments ?? [];
    const mixOv = mixOverrides[f.index];
    const comps = mixOv?.filaments && mixOv.filaments.length >= 2 ? mixOv.filaments : fileComps;
    const compsChanged = !arraysEqual(comps, fileComps);
    const sharesOverridden = mixOv?.shares !== undefined;
    const baseColorChanged = comps.some((c) => colorOverrides[c] !== undefined);

    if (f.gradient) {
      gradients.add(f.index);
      notes.set(f.index, "Gradient mix: showing the middle color.");
    }

    // Untouched mix: keep the exact color from the file.
    if (!compsChanged && !sharesOverridden && !baseColorChanged) {
      colors.set(f.index, f.color);
      continue;
    }

    // Check that every referenced component filament exists.
    const missing = comps.filter((c) => !colors.has(c) && !byIndex.has(c));
    if (missing.length > 0) {
      colors.set(f.index, f.color);
      notes.set(
        f.index,
        `Missing filament ${missing.join(", ")}: keeping the file's color.`,
      );
      continue;
    }

    const rawShares = sharesOverridden ? mixOv!.shares : f.shares;
    const { shares, adjusted } = normalizeShares(
      f.gradient && !sharesOverridden ? Array(comps.length).fill(1 / comps.length) : rawShares,
      comps.length,
    );

    const compHexes = comps.map((c) => colors.get(c) ?? byIndex.get(c)?.color ?? "#888888");
    const blended = blend(compHexes, shares);
    colors.set(f.index, blended);
    reblended.add(f.index);

    if (f.gradient) {
      notes.set(f.index, "Gradient mix: showing the middle color.");
    } else if (adjusted) {
      notes.set(f.index, "Shares were adjusted to add up to 100%.");
    }
  }

  return { colors, gradients, reblended, notes };
}

import { deltaE2000, hexToLab } from "./lab.ts";

export const FOURTH_WHITE_HEX = "#FFFFFF";
export const FOURTH_BLACK_HEX = "#1A1A1A";
export const FOURTH_GRAY_HEX = "#808080";

const CMY_TARGETS = {
  cyan: hexToLab("#00AEEF"),
  magenta: hexToLab("#EC008C"),
  yellow: hexToLab("#FFF200"),
  black: hexToLab("#111111"),
  white: hexToLab("#FFFFFF"),
} as const;

export interface DetectedCmykSlots {
  cyan: number;
  magenta: number;
  yellow: number;
  /** Default 4th slot to try out (White, Black, Gray). */
  fourth: number;
  hasBlack: boolean;
  hasWhite: boolean;
  /** True when the project has both black and white, so the user should pick which slot to try out. */
  needsChoice: boolean;
}

/**
 * Find cyan, magenta, yellow, and a fourth slot by Lab color distance (never by name).
 * Returns `null` when the project does not have clear C, M, Y plus at least one other base filament.
 */
export function detectCmykSlots(view: Pick<ProjectView, "filaments">): DetectedCmykSlots | null {
  const base = view.filaments.filter((f) => !isMix(f));
  if (base.length < 4) return null;

  const used = new Set<number>();
  const pickNearest = (target: readonly [number, number, number], maxDeltaE: number): number | null => {
    let best: number | null = null;
    let bestD = Infinity;
    for (const f of base) {
      if (used.has(f.index)) continue;
      const d = deltaE2000(hexToLab(normalizeHex(f.color)), target);
      if (d < bestD && d <= maxDeltaE) {
        bestD = d;
        best = f.index;
      }
    }
    return best;
  };

  const cyan = pickNearest(CMY_TARGETS.cyan, 28);
  if (cyan === null) return null;
  used.add(cyan);

  const magenta = pickNearest(CMY_TARGETS.magenta, 28);
  if (magenta === null) return null;
  used.add(magenta);

  const yellow = pickNearest(CMY_TARGETS.yellow, 28);
  if (yellow === null) return null;
  used.add(yellow);

  const remaining = base.filter((f) => !used.has(f.index));
  if (remaining.length === 0) return null;

  const blackCandidate = remaining.find((f) => deltaE2000(hexToLab(normalizeHex(f.color)), CMY_TARGETS.black) <= 30);
  const whiteCandidate = remaining.find((f) => deltaE2000(hexToLab(normalizeHex(f.color)), CMY_TARGETS.white) <= 25);
  const hasBlack = Boolean(blackCandidate);
  const hasWhite = Boolean(whiteCandidate);
  const fourth = whiteCandidate?.index ?? blackCandidate?.index ?? remaining[0].index;

  return {
    cyan,
    magenta,
    yellow,
    fourth,
    hasBlack,
    hasWhite,
    needsChoice: hasBlack && hasWhite,
  };
}

export interface ComparisonVariant {
  id: "original" | "white" | "black" | "gray";
  label: string;
  result: PreviewResult;
}

/** Build the four side-by-side comparison variants for a chosen fourth slot. */
export function comparisonVariants(
  view: Pick<ProjectView, "filaments">,
  fourthSlot: number,
): ComparisonVariant[] {
  return [
    { id: "original", label: "As in the file", result: previewColors(view, {}) },
    { id: "white", label: "White", result: previewColors(view, { colors: { [fourthSlot]: FOURTH_WHITE_HEX } }) },
    { id: "black", label: "Black", result: previewColors(view, { colors: { [fourthSlot]: FOURTH_BLACK_HEX } }) },
    { id: "gray", label: "Gray", result: previewColors(view, { colors: { [fourthSlot]: FOURTH_GRAY_HEX } }) },
  ];
}

/**
 * Update one part's percentage in a 2- or 3-filament mix while keeping all
 * shares adding up to 1 (100%).
 */
export function rebalanceMixShares(
  current: readonly number[] | undefined,
  partIdx: number,
  pctValue: number,
  count: number,
): number[] {
  if (count <= 0) return [];
  const next = current && current.length === count ? [...current] : Array(count).fill(1 / count);
  if (partIdx < 0 || partIdx >= count) return normalizeShares(next, count).shares;
  const clamped = Math.max(0, Math.min(100, pctValue));
  const targetFrac = clamped / 100;
  const othersIdx = next.map((_, i) => i).filter((i) => i !== partIdx);
  const rem = Math.max(0, 1 - targetFrac);
  const othersSum = othersIdx.reduce((sum, i) => sum + (Number.isFinite(next[i]) && next[i] > 0 ? next[i] : 0), 0);
  next[partIdx] = targetFrac;
  for (const i of othersIdx) {
    next[i] = othersSum > 0
      ? (Math.max(0, Number.isFinite(next[i]) ? next[i] : 0) / othersSum) * rem
      : rem / othersIdx.length;
  }
  return next;
}

/** State helper so one slider or color-field drag becomes exactly one Undo entry. */
export interface DragUndoResult {
  history: PreviewChanges[];
  pushed: boolean;
}

export function commitDragUndo(
  history: readonly PreviewChanges[],
  before: PreviewChanges | null,
  after: PreviewChanges,
  maxEntries = 20,
): DragUndoResult {
  if (!before || JSON.stringify(before) === JSON.stringify(after)) {
    return { history: [...history], pushed: false };
  }
  return {
    history: [...history.slice(-(maxEntries - 1)), before],
    pushed: true,
  };
}
