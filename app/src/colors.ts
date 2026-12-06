import { COMMON_COLORS } from "./workshop";
import type { ColorPattern } from "./types";

/** Words in color names and the shade they usually mean, most specific first. */
const NAME_HEX: [string, string][] = [
  ["klein blue", "#1f3fbf"], ["sky blue", "#7cc3ef"], ["light blue", "#7cc3ef"], ["ice blue", "#bfe3f2"],
  ["dark blue", "#1d2f73"], ["navy", "#1d2f73"], ["aqua", "#3fc6d6"], ["azure", "#3b8fe0"], ["cyan", "#18b5d8"],
  ["teal", "#1f9a9a"], ["mint", "#9fe2bf"], ["olive", "#6b7a2a"], ["apple green", "#8fd46b"], ["light green", "#8fd46b"],
  ["yellow green", "#b5d33d"], ["jelly green", "#5fd38a"], ["dark green", "#1f5e35"], ["forest", "#1f5e35"],
  ["lemon", "#f6e15a"], ["vivid yellow", "#ffd400"], ["sunny orange", "#f28c28"], ["coral", "#f47c6b"],
  ["peach", "#f7b09a"], ["sakura", "#f4b6c8"], ["blush", "#f1b4c0"], ["magenta", "#cc2f8f"], ["burgundy", "#7a1f33"],
  ["cherry", "#c8312b"], ["lavender", "#b59ad8"], ["taro", "#a98fc6"], ["mocha", "#8b6a55"], ["chocolate", "#5a3825"],
  ["coffee", "#5a3825"], ["oak", "#b98a55"], ["wood", "#b98a55"], ["bone", "#e8e0cc"], ["cream", "#f3ead2"],
  ["skin", "#e7c3a0"], ["natural", "#ece6d6"], ["transparent", "#e8f1f4"], ["clear", "#e8f1f4"],
  ["grey", "#8a8d91"], ["gold", "#c9a43a"], ["golden", "#c9a43a"], ["copper", "#b4673b"], ["bronze", "#8c6a3a"],
  ["violet", "#7a46b8"], ["rose", "#e36f8e"],
];

/** Best guess at a color's hex from its name, or undefined when nothing matches. */
export function guessHex(name: string): string | undefined {
  const n = ` ${name.toLowerCase().replace(/[()/_-]/g, " ")} `;
  for (const [w, hex] of NAME_HEX) if (n.includes(` ${w} `) || n.includes(` ${w}`)) return hex;
  for (const c of COMMON_COLORS) if (n.includes(` ${c.name.toLowerCase()}`)) return c.hex;
  return undefined;
}

export function colorHex(c: { name: string; hex?: string | null }): string | undefined {
  return c.hex ?? guessHex(c.name);
}

/** Does this color look like several colors at once (rainbow, dual color, CMYK…)? */
export function isMulticolor(name: string): boolean {
  return /rainbow|multi|dual|tri[- ]?colou?r|gradient|cmyk|chameleon|galaxy/i.test(name);
}

type Colorish = { name: string; hex?: string | null; hexes?: string[]; pattern?: ColorPattern; traits?: string[] };

/** The colors of a multicolor filament, or null for a single color. */
export function multiHexes(c: Colorish): string[] | null {
  const hs = (c.hexes ?? []).filter((h) => /^#?[0-9a-f]{6}$/i.test(h)).map((h) => (h.startsWith("#") ? h : `#${h}`));
  return hs.length > 1 ? hs : null;
}

/** Split strand or gradient: as saved, else guessed from the name (rainbow and gradient change along the length). */
export function patternOf(c: Colorish): ColorPattern {
  if (c.pattern) return c.pattern;
  return /rainbow|gradient|chameleon|transition|ombre/i.test(c.name) ? "gradient" : "split";
}

/** A CSS background for a color dot or chip: split colors as wedges, gradients as a blend. */
export function swatchBackground(c: Colorish): string {
  const hs = multiHexes(c);
  if (!hs) return colorHex(c) ?? (isMulticolor(c.name) ? GROUP_SWATCH.Multicolor : "#9a9a9a");
  if (patternOf(c) === "gradient") return `linear-gradient(135deg,${hs.join(",")})`;
  const step = 360 / hs.length;
  return `conic-gradient(${hs.map((h, i) => `${h} ${i * step}deg ${(i + 1) * step}deg`).join(",")})`;
}

function hsl(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  const r = ((v >> 16) & 255) / 255, g = ((v >> 8) & 255) / 255, b = (v & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

/** Shelf groups for the color view, in display order. */
export const COLOR_GROUPS = [
  "Black", "Gray", "White", "Red", "Orange", "Brown", "Yellow", "Green", "Blue", "Purple", "Pink", "Multicolor", "Unknown",
] as const;
export type ColorGroup = (typeof COLOR_GROUPS)[number];

/** A swatch for each shelf group, for filter chips. */
export const GROUP_SWATCH: Record<ColorGroup, string> = {
  Black: "#1b1b1b", Gray: "#8a8d91", White: "#f4f4f1", Red: "#c8312b", Orange: "#ee7d2b", Brown: "#7a4e2d", Yellow: "#f2c531",
  Green: "#2f9b4b", Blue: "#2a5fc9", Purple: "#7a46b8", Pink: "#ef8fb8",
  Multicolor: "linear-gradient(135deg,#e8473c,#f2d84a,#4fbf6a,#3b8fe0,#8b5cd6)", Unknown: "#9a9a9a",
};

export function colorGroup(c: { name: string; hex?: string | null; hexes?: string[] }): ColorGroup {
  if (isMulticolor(c.name) || multiHexes(c)) return "Multicolor";
  return hexGroup(colorHex(c));
}

/** Every shelf a color belongs on: a yellow-and-red dual is Multicolor, Yellow and Red. */
export function colorGroups(c: { name: string; hex?: string | null; hexes?: string[] }): ColorGroup[] {
  const hs = multiHexes(c);
  const g = colorGroup(c);
  if (!hs) return [g];
  return [...new Set([g, ...hs.map(hexGroup)])].filter((x) => x !== "Unknown");
}

function hexGroup(hex?: string): ColorGroup {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return "Unknown";
  const [h, s, l] = hsl(hex);
  if (l < 0.16) return "Black";
  if (l > 0.86 && s < 0.6) return "White";
  if (s < 0.16) return l > 0.75 ? "White" : "Gray";
  if (h < 15 || h >= 345) return l > 0.7 ? "Pink" : "Red";
  if (h < 45) return l < 0.45 || s < 0.45 ? "Brown" : "Orange";
  if (h < 70) return l < 0.4 ? "Brown" : "Yellow";
  if (h < 165) return "Green";
  if (h < 250) return "Blue";
  if (h < 290) return "Purple";
  return "Pink";
}

/** Sort key so colors run dark to light within the shelf, by hue. */
export function hueKey(c: { name: string; hex?: string | null }): number {
  const hex = colorHex(c);
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return 999;
  const [h, , l] = hsl(hex);
  return h + l;
}
