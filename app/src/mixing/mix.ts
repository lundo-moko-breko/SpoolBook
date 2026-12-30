import { COEF, INTERCEPT } from "./model.ts";
import type { ProjectInfo, ProjectMix, SlicerInfo } from "../types.ts";

/** Each term's inputs: every pick of up to four of the seven, in the model's order. */
const TERMS: number[][] = (() => {
  const out: number[][] = [];
  const grow = (term: number[], left: number, from: number) => {
    if (!left) return void out.push(term);
    for (let i = from; i < 7; i++) grow([...term, i], left - 1, i);
  };
  for (let degree = 0; degree <= 4; degree++) grow([], degree, 0);
  return out;
})();

type Rgb = [number, number, number];

function rgb(hex: string): Rgb {
  const h = hex.replace("#", "");
  return /^[0-9a-f]{6}/i.test(h) ? [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)] : [128, 128, 128];
}

/** Two colors mixed like pigments; `t` is the second one's share (0 to 1). */
export function mixTwo(a: Rgb, b: Rgb, t: number): Rgb {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const x = [...a, ...b, t];
  const sum = [...INTERCEPT];
  TERMS.forEach((term, i) => {
    const v = term.reduce((n, k) => n * x[k], 1);
    for (let c = 0; c < 3; c++) sum[c] += v * COEF[i][c];
  });
  return sum.map((v) => Math.min(255, Math.max(0, Math.trunc(v)))) as Rgb;
}

/**
 * The color a mix of filaments looks like, worked out as OrcaSlicer does.
 * (Orca also has measured colors for a few Bambu filaments, which this doesn't.)
 */
export function blend(hexes: string[], shares: number[]): string {
  let mixed: Rgb = [128, 128, 128];
  let total = 0;
  hexes.forEach((hex, i) => {
    const share = shares[i] ?? 0;
    if (share <= 0) return;
    mixed = total ? mixTwo(mixed, rgb(hex), share / (total + share)) : rgb(hex);
    total += share;
  });
  return `#${mixed.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

/** The first version of each slicer that keeps mixes the way SpoolBook writes them. */
const SINCE: Record<string, number[]> = { orcaslicer: [2, 5, 0], "bambu-studio": [2, 5, 3] };

/** Whether a slicer can print mixed filaments; "unknown" when its version can't be read. */
export function mixSupport(slicer?: Pick<SlicerInfo, "id" | "version">): "yes" | "no" | "unknown" {
  const since = SINCE[slicer?.id ?? ""];
  if (!since) return "no";
  const have = (slicer!.version ?? "").split(".").map((x) => Number.parseInt(x, 10));
  if (have.length < 2 || have.some(Number.isNaN)) return "unknown";
  for (let i = 0; i < since.length; i++) if ((have[i] ?? 0) !== since[i]) return (have[i] ?? 0) > since[i] ? "yes" : "no";
  return "yes";
}

/** Painted faces hold a filament number up to this one safely. */
const MOST = 17;

export interface PlacedMix {
  /** Its number in the original project. */
  from: number;
  /** Its number in the new one. */
  number: number;
  color: string;
  /** Slot numbers it's made of, and each one's share. */
  components: number[];
  shares: number[];
  gradient: boolean;
}

/**
 * Where a project's filaments and mixes go. `to` is each old filament's slot
 * number, `colors` the new slots' colors. A used mix goes after the slots, in
 * order; one whose filaments all share a slot becomes that slot's filament.
 * Without `keep` (a slicer that can't mix), `to` stands for mixes too.
 */
export function placeMixes(info: Pick<ProjectInfo, "mixes" | "used">, to: number[], colors: string[], keep: boolean): { remap: number[]; placed: PlacedMix[]; single: number[]; left: number[] } {
  const remap = [...to];
  const placed: PlacedMix[] = [];
  const single: number[] = [];
  const left: number[] = [];
  for (const m of info.mixes ?? []) {
    const i = m.number - 1;
    if (!(info.used?.[i] ?? true)) continue;
    const parts = new Map<number, number>();
    m.components.forEach((c, k) => parts.set(to[c - 1], (parts.get(to[c - 1]) ?? 0) + m.shares[k]));
    const components = [...parts.keys()];
    const number = colors.length + placed.length + 1;
    if (!keep || number > MOST) left.push(m.number);
    else if (components.length < 2) {
      remap[i] = components[0];
      single.push(m.number);
    } else {
      const shares = [...parts.values()];
      remap[i] = number;
      placed.push({ from: m.number, number, components, shares, gradient: m.gradient && components.length === m.components.length, color: blend(components.map((c) => colors[c - 1]), shares) });
    }
  }
  return { remap, placed, single, left };
}

/** "70% / 30%" */
export const shareWords = (shares: number[]) => shares.map((s) => `${Math.round(s * 100)}%`).join(" / ");

/** Which filaments need a slot: those used on their own, and those in a used mix. */
export function usedWithMixes(info: Pick<ProjectInfo, "filaments" | "used" | "mixes">): boolean[] {
  const used = info.filaments.map((_, i) => info.used?.[i] ?? true);
  const out = [...used];
  for (const m of info.mixes ?? []) if (used[m.number - 1]) for (const c of m.components) out[c - 1] = true;
  return out;
}

export const mixAt = (info: Pick<ProjectInfo, "mixes">, i: number): ProjectMix | undefined => info.mixes?.find((m) => m.number === i + 1);
