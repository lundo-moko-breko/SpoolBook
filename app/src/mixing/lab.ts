// How far apart two colors look.
//
// - sRGB -> CIE L*a*b* (D65): W3C CSS Color Module Level 4
//   https://www.w3.org/TR/css-color-4/
// - Perceptual distance: CIEDE2000 (kL = kC = kH = 1), Sharma, Wu & Dalal (2005)
//   https://hajim.rochester.edu/ece/sites/gsharma/papers/CIEDE2000CRNAFeb05.pdf

export type Lab = readonly [number, number, number];

const HEX6_RE = /^#?[0-9a-f]{6}$/i;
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
