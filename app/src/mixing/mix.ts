import { deltaE2000, hexToLab, normalizeHex } from "./lab.ts";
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

/**
 * How many filaments and mixes a project can hold in a slicer. OrcaSlicer reads
 * painted faces up to 32 and drops the rest. Bambu Studio 2.9 takes 64 mixes on
 * top of 32 filaments; before that it stopped at 32 too.
 */
export function mixRoom(slicer: Pick<SlicerInfo, "id" | "version"> | undefined, slots: number): number {
  const [major = 0, minor = 0] = (slicer?.version ?? "").split(".").map((x) => Number.parseInt(x, 10) || 0);
  if (slicer?.id === "bambu-studio" && (major > 2 || (major === 2 && minor >= 9))) return slots > 32 ? 0 : 64;
  return Math.max(0, 32 - slots);
}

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

/** A mix that prints in the color closest to it, because the slicer has no room for it. */
export interface MergedMix {
  /** Its number in the original project. */
  from: number;
  /** The filament or mix it prints in, by its number in the new project. */
  number: number;
  color: string;
}

export interface PlacedMixes {
  /** Each old filament's number in the new project. */
  remap: number[];
  placed: PlacedMix[];
  merged: MergedMix[];
  /** Mixes that came out just like an earlier one, so they share its number (`into`, the original number). */
  same: { from: number; into: number }[];
  /** Mixes that became one slot's filament. */
  single: number[];
  /** Mixes this slicer can't have. */
  left: number[];
}

/**
 * Which mixes to give up so `room` are left: again and again the one that looks
 * most like another mix, or a slot the mixes are made of (so an empty slot or
 * another material never stands in). One that fades with height goes last, as
 * nothing else looks like it.
 */
function giveUp(mixes: { color: string; gradient: boolean; components: number[] }[], colors: string[], room: number): { mix: number; to: { slot: number } | { mix: number } }[] {
  const labs = mixes.map((m) => hexToLab(m.color));
  const made = new Set(mixes.flatMap((m) => m.components));
  const slots = colors.map((c, i) => (made.has(i + 1) && normalizeHex(c) ? hexToLab(c) : null));
  const toSlot = labs.map((a) => slots.map((b) => (b ? deltaE2000(a, b) : Infinity)));
  const toMix = labs.map((a, i) => labs.map((b, j) => (i === j || mixes[j].gradient ? Infinity : deltaE2000(a, b))));
  const keep = new Set(mixes.keys());
  const nearest = (i: number) => {
    let best: { d: number; to: { slot: number } | { mix: number } } = { d: Infinity, to: { slot: mixes[i].components[0] - 1 } };
    toSlot[i].forEach((d, slot) => d < best.d && (best = { d, to: { slot } }));
    for (const mix of keep) if (toMix[i][mix] < best.d) best = { d: toMix[i][mix], to: { mix } };
    return best;
  };
  const gone: number[] = [];
  while (keep.size > room) {
    let pick = -1;
    let least = Infinity;
    for (const i of keep) {
      const d = nearest(i).d + (mixes[i].gradient ? 1000 : 0);
      // Of two alike, the later one goes.
      if (pick < 0 || d <= least) [pick, least] = [i, d];
    }
    keep.delete(pick);
    gone.push(pick);
  }
  return gone.map((mix) => ({ mix, to: nearest(mix).to }));
}

/**
 * Where a project's filaments and mixes go. `to` is each old filament's slot
 * number, `colors` the new slots' colors. A used mix goes after the slots, in
 * order; one whose filaments all share a slot becomes that slot's filament.
 * Mixes that come out identical share one number. With more mixes than `room`, those that look most alike share one. Without
 * `keep` (a slicer that can't mix), `to` stands for mixes too.
 */
export function placeMixes(info: Pick<ProjectInfo, "mixes" | "used">, to: number[], colors: string[], keep: boolean, room: number): PlacedMixes {
  const remap = [...to];
  const all: Omit<PlacedMix, "number">[] = [];
  const same: { from: number; into: number }[] = [];
  const recipes = new Map<string, number>();
  const single: number[] = [];
  const left: number[] = [];
  for (const m of info.mixes ?? []) {
    const i = m.number - 1;
    if (!(info.used?.[i] ?? true)) continue;
    if (!keep) {
      left.push(m.number);
      continue;
    }
    const parts = new Map<number, number>();
    m.components.forEach((c, k) => parts.set(to[c - 1], (parts.get(to[c - 1]) ?? 0) + m.shares[k]));
    const components = [...parts.keys()];
    if (components.length < 2) {
      remap[i] = components[0];
      single.push(m.number);
    } else {
      const shares = [...parts.values()];
      const gradient = m.gradient && components.length === m.components.length;
      // The same filaments in the same shares (one that fades can fade its own way).
      const recipe = [...parts].sort((a, b) => a[0] - b[0]).map(([c, s]) => `${c}:${Math.round(s * 1000)}`).join(",");
      const into = gradient ? undefined : recipes.get(recipe);
      if (into) {
        same.push({ from: m.number, into });
        continue;
      }
      if (!gradient) recipes.set(recipe, m.number);
      all.push({ from: m.number, components, shares, gradient, color: blend(components.map((c) => colors[c - 1]), shares) });
    }
  }
  const gone = giveUp(all, colors, room);
  const out = new Set(gone.map((g) => g.mix));
  const placed: PlacedMix[] = [];
  const numbers = new Map<number, number>();
  all.forEach((m, k) => {
    if (out.has(k)) return;
    const number = colors.length + placed.length + 1;
    numbers.set(k, number);
    remap[m.from - 1] = number;
    placed.push({ ...m, number });
  });
  const merged = gone
    .map(({ mix, to: t }) => {
      const number = "slot" in t ? t.slot + 1 : numbers.get(t.mix)!;
      remap[all[mix].from - 1] = number;
      return { from: all[mix].from, number, color: "slot" in t ? colors[t.slot] : all[t.mix].color };
    })
    .sort((a, b) => a.from - b.from);
  for (const s of same) remap[s.from - 1] = remap[s.into - 1];
  return { remap, placed, merged, same, single, left };
}

/** What to say when mixes had to share. */
export const mergedWords = (merged: MergedMix[], placed: PlacedMix[], slicer: string) =>
  `${slicer} has no room for all ${merged.length + placed.length} different mixes here, so ${merged.length} of them ${merged.length === 1 ? "prints" : "print"} in the closest color that's left.`;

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
