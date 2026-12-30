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
