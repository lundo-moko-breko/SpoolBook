export type FeedInk = "light" | "dark";
export type SpinDir = "cw" | "ccw";
export type FeedAttach = "top" | "bottom" | "left" | "right";
export type FeedLeave = "left" | "right" | "up" | "down";

/** WCAG midpoint where contrast against black (#000) equals contrast against white (#fff). */
const WCAG_THRESHOLD = Math.sqrt(1.05 * 0.05) - 0.05; // ~0.1791

/** Alpha below this is treated as clear/translucent (light filament -> dark dashes). */
const CLEAR_ALPHA = 0.4;

function srgbToLinear(channel8: number): number {
  const c = channel8 / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Parse a single hex token (without leading `#`): 3, 4, 6, or 8 hex digits.
 * Returns effective WCAG relative luminance in [0, 1], treating alpha < 0.4 as 1 (light/clear).
 */
function parseHexLuminance(digits: string): number | null {
  let r: number;
  let g: number;
  let b: number;
  let a = 1;

  if (digits.length === 3 || digits.length === 4) {
    r = parseInt(digits[0] + digits[0], 16);
    g = parseInt(digits[1] + digits[1], 16);
    b = parseInt(digits[2] + digits[2], 16);
    if (digits.length === 4) a = parseInt(digits[3] + digits[3], 16) / 255;
  } else if (digits.length === 6 || digits.length === 8) {
    r = parseInt(digits.slice(0, 2), 16);
    g = parseInt(digits.slice(2, 4), 16);
    b = parseInt(digits.slice(4, 6), 16);
    if (digits.length === 8) a = parseInt(digits.slice(6, 8), 16) / 255;
  } else {
    return null;
  }

  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) || Number.isNaN(a)) return null;
  if (a < CLEAR_ALPHA) return 1;
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

/**
 * Choose readable moving-dash ink ("light" or "dark") for a filament color string.
 * - Dark filament -> "light" dashes; light filament -> "dark" dashes.
 * - Handles #rgb, #rgba, #rrggbb, #rrggbbaa (alpha < 0.4 = clear -> "dark").
 * - Multicolour/gradient strings (multiple hex colors) use average luminance.
 * - Bad or missing input defaults to "light".
 */
export function feedInk(hex: string): FeedInk {
  if (typeof hex !== "string") return "light";
  const trimmed = hex.trim();
  if (!trimmed) return "light";

  // Match all #-prefixed hex tokens (for gradients / multicolour strings).
  const hashTokens = [...trimmed.matchAll(/#([0-9a-fA-F]+)\b/g)].map((m) => m[1]);
  let luminances: number[] = [];

  if (hashTokens.length > 0) {
    // Reject if a single #-prefixed token is malformed (e.g. "#12" or "#12345").
    if (hashTokens.length === 1 && trimmed === `#${hashTokens[0]}`) {
      const lum = parseHexLuminance(hashTokens[0]);
      if (lum === null) return "light";
      luminances = [lum];
    } else {
      for (const tok of hashTokens) {
        const lum = parseHexLuminance(tok);
        if (lum !== null) luminances.push(lum);
      }
    }
  } else if (/^[0-9a-fA-F]{3,8}$/.test(trimmed)) {
    const lum = parseHexLuminance(trimmed);
    if (lum !== null) luminances = [lum];
  }

  if (luminances.length === 0) return "light";
  const avg = luminances.reduce((sum, l) => sum + l, 0) / luminances.length;
  return avg > WCAG_THRESHOLD ? "dark" : "light";
}

/** Convenience helper when a filament already has an array of hexes or a single optional hex. */
export function feedInkForColor(hex?: string | null, hexes?: string[]): FeedInk {
  if (hexes && hexes.length > 0) return feedInk(hexes.join(","));
  return feedInk(hex ?? "");
}

const ATTACH_VEC: Record<FeedAttach, [number, number]> = {
  top: [0, -1],
  bottom: [0, 1],
  left: [-1, 0],
  right: [1, 0],
};

const LEAVE_VEC: Record<FeedLeave, [number, number]> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};

/**
 * Determine spool spin direction ("cw" or "ccw") so the rim at `attach` moves
 * in the same direction as the filament leaving (`leave`).
 * In screen coordinates (+x right, +y down), r × v > 0 is clockwise.
 * When `reverse` is true (retracting/unloading), spin reverses.
 */
export function spoolSpin(attach: FeedAttach, leave: FeedLeave, reverse = false): SpinDir {
  const [rx, ry] = ATTACH_VEC[attach];
  const [vx, vy] = LEAVE_VEC[leave];
  const cross = rx * vy - ry * vx;
  const dir: SpinDir = cross >= 0 ? "cw" : "ccw";
  if (!reverse) return dir;
  return dir === "cw" ? "ccw" : "cw";
}
