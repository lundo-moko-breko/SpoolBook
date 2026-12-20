/**
 * Turns parsed G-code into what the 3D view draws: one list of line segments
 * for everything printed (layer after layer, so the layer slider is just a
 * draw range), one for travel moves, and two color sets (by feature, by
 * filament) to switch between without rebuilding.
 */
import { FEATURES, type ParsedGcode } from "./parser";

/** Feature colors, close to what OrcaSlicer shows, so the view reads the same. */
export const FEATURE_COLORS: Record<string, string> = {
  "outer-wall": "#ff7d38",
  "inner-wall": "#ffe64d",
  "overhang-wall": "#2563eb",
  "sparse-infill": "#b03029",
  "internal-solid-infill": "#9654cc",
  "top-surface": "#f04040",
  "bottom-surface": "#6c7a89",
  bridge: "#4d80ba",
  "gap-fill": "#e8e8e8",
  ironing: "#ff8c69",
  support: "#22c55e",
  "support-interface": "#15803d",
  skirt: "#00876e",
  brim: "#00876e",
  "prime-tower": "#a3d9a5",
  custom: "#5ed194",
  travel: "#3b82f6",
  other: "#9ca3af",
};

/** Plain words for the legend. */
export const FEATURE_LABELS: Record<string, string> = {
  "outer-wall": "Outer wall",
  "inner-wall": "Inner wall",
  "overhang-wall": "Overhang wall",
  "sparse-infill": "Sparse infill",
  "internal-solid-infill": "Solid infill",
  "top-surface": "Top surface",
  "bottom-surface": "Bottom surface",
  bridge: "Bridge",
  "gap-fill": "Gap fill",
  ironing: "Ironing",
  support: "Support",
  "support-interface": "Support interface",
  skirt: "Skirt",
  brim: "Brim",
  "prime-tower": "Prime tower",
  custom: "Custom G-code",
  travel: "Travel",
  other: "Other",
};

/** Slot colors when the file doesn't say (a distinct color per slot). */
const SLOT_FALLBACK = ["#e6e6e6", "#e74c3c", "#3498db", "#2ecc71", "#f1c40f", "#9b59b6", "#e67e22", "#1abc9c", "#34495e", "#ff6fb5", "#8d6e63", "#00bcd4", "#cddc39", "#795548", "#607d8b", "#ff5722"];

export function slotColor(colors: string[], slot: number): string {
  return colors[slot] || SLOT_FALLBACK[slot % SLOT_FALLBACK.length];
}

const rgb = (c: string): [number, number, number] => {
  const t = c.replace("#", "");
  return [parseInt(t.slice(0, 2), 16) || 0, parseInt(t.slice(2, 4), 16) || 0, parseInt(t.slice(4, 6), 16) || 0];
};

export interface Built {
  /** Printed segments: 2 points × xyz each. */
  positions: Float32Array;
  byFeature: Uint8Array;
  byFilament: Uint8Array;
  /** Where each layer's points start (`layers + 1` entries; the last is the end). */
  layerStart: Uint32Array;
  travel: Float32Array;
  travelStart: Uint32Array;
  /** Segments per feature and per slot (for the legend). */
  featureCount: number[];
  slotCount: number[];
}

/**
 * Builds the segments, leaving out hidden features. A line is shaded a little
 * by its direction, so walls and infill read as surfaces, not flat color.
 */
export function build(g: ParsedGcode, colors: string[], hidden: Set<number>): Built {
  const TRAVEL = FEATURES.indexOf("travel");
  let n = 0;
  let nt = 0;
  const featureCount = new Array(FEATURES.length).fill(0);
  const slotCount = new Array(Math.max(g.toolCount, 1)).fill(0);
  for (const l of g.layers) {
    for (let i = 0; i < l.feature.length; i++) {
      const f = l.feature[i];
      if (f === TRAVEL) nt++;
      else {
        featureCount[f]++;
        slotCount[l.tool[i]] = (slotCount[l.tool[i]] ?? 0) + 1;
        if (!hidden.has(f)) n++;
      }
    }
  }
  const positions = new Float32Array(n * 6);
  const byFeature = new Uint8Array(n * 6);
  const byFilament = new Uint8Array(n * 6);
  const travel = new Float32Array(nt * 6);
  const layerStart = new Uint32Array(g.layers.length + 1);
  const travelStart = new Uint32Array(g.layers.length + 1);
  const fc = FEATURES.map((f) => rgb(FEATURE_COLORS[f] ?? "#999999"));
  const sc = slotCount.map((_, s) => rgb(slotColor(colors, s)));
  let o = 0;
  let t = 0;
  g.layers.forEach((l, li) => {
    layerStart[li] = o / 3;
    travelStart[li] = t / 3;
    const p = l.positions;
    for (let i = 0; i < l.feature.length; i++) {
      const f = l.feature[i];
      const k = i * 6;
      if (f === TRAVEL) {
        travel.set(p.subarray(k, k + 6), t);
        t += 6;
        continue;
      }
      if (hidden.has(f)) continue;
      positions.set(p.subarray(k, k + 6), o);
      const dx = p[k + 3] - p[k];
      const dy = p[k + 4] - p[k + 1];
      const len = Math.hypot(dx, dy) || 1;
      // Light from one side: 0.72 … 1.0.
      const shade = 0.72 + 0.28 * Math.abs((dx * 0.6 + dy * 0.8) / len);
      const a = fc[f];
      const b = sc[l.tool[i]] ?? sc[0];
      for (let v = 0; v < 2; v++) {
        const q = o + v * 3;
        byFeature[q] = a[0] * shade;
        byFeature[q + 1] = a[1] * shade;
        byFeature[q + 2] = a[2] * shade;
        byFilament[q] = b[0] * shade;
        byFilament[q + 1] = b[1] * shade;
        byFilament[q + 2] = b[2] * shade;
      }
      o += 6;
    }
  });
  layerStart[g.layers.length] = o / 3;
  travelStart[g.layers.length] = t / 3;
  return { positions, byFeature, byFilament, layerStart, travel, travelStart, featureCount, slotCount };
}
