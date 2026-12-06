import type { ResolvedReagent } from "./types";
import type { Workshop } from "./workshop";
import { findBarcode, gtinKey, parseLabelText, parseScan, type LabelText } from "./labels";

/** One guess at what a box or spool is, and why. */
export interface Candidate {
  r: ResolvedReagent;
  color: string;
  hex?: string;
  score: number;
  /** Plain reasons, like "SKU AHPLCY-107 is taught for it" or "the label says Cyan". */
  why: string[];
  /** A code that already names this filament and color exactly. */
  sure?: boolean;
}

export interface Identified {
  label: LabelText;
  /** Codes and text that could name the product (barcodes, SKUs), to teach once confirmed. */
  productCodes: string[];
  /** A code unique to one box or spool (a serial), if one was read. */
  serial?: string;
  candidates: Candidate[];
}

type WS = Pick<Workshop, "loaded" | "stash" | "reagentById" | "labels">;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const has = (text: string, word: string) => !!word && new RegExp(`(^|[^a-z0-9])${esc(word.toLowerCase())}($|[^a-z0-9])`).test(text);
const MATERIAL_WORDS = new Set(["pla", "pla+", "petg", "abs", "asa", "tpu", "pctg", "pa", "pa6", "pa12", "pc", "pva", "hips", "filament"]);

/**
 * Works out what a filament box or spool is from everything read off it at once:
 * barcodes, product codes (SKUs), and the printed words (brand, line, material,
 * color). Each clue adds to a guess; the best few come back with their reasons.
 */
/** How far apart two colors look, roughly (0 = same; RGB distance). */
function hexGap(a?: string, b?: string): number {
  const rgb = (h: string) => [0, 2, 4].map((i) => parseInt(h.replace(/^#/, "").slice(i, i + 2), 16));
  if (!a || !b || !/^#?[0-9a-f]{6}/i.test(a) || !/^#?[0-9a-f]{6}/i.test(b)) return Infinity;
  const [x, y] = [rgb(a), rgb(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/** `hex`: a color read from a chip (Anycubic, OpenSpool tags carry one, not a name). */
export function identify(ws: WS, codes: string[], lines: string[], hex?: string): Identified {
  const label = parseLabelText(lines);
  const text = lines.join("\n").toLowerCase();
  const out = new Map<string, Candidate>();
  const add = (r: ResolvedReagent, color: string, hex: string | undefined, score: number, why: string, sure = false) => {
    const k = `${r.id}|${color.toLowerCase()}`;
    const c = out.get(k) ?? { r, color, hex, score: 0, why: [] };
    c.score += score;
    if (!c.why.includes(why)) c.why.push(why);
    c.sure ||= sure;
    out.set(k, c);
  };

  // 1. Codes that already mean a filament and color: catalog barcodes and taught codes.
  const all = [...new Set([...codes, ...(label.sku ? [label.sku] : [])])];
  const productCodes: string[] = [];
  let serial: string | undefined = label.sn;
  for (const code of all) {
    const p = parseScan(code);
    if (p.kind === "label") continue;
    const hit = findBarcode(ws, code);
    if (hit) {
      add(hit.r, hit.color, hit.hex, 100, `${hit.taught ? "the code" : "barcode"} ${code} is ${hit.taught ? "taught for it" : "in the catalog"}`, true);
      continue;
    }
    // A label already stands for this code: a serial.
    if (ws.labels.some((l) => l.record.aliases?.some((a) => a.toLowerCase() === code.toLowerCase()))) {
      serial ??= code;
      continue;
    }
    if (p.kind === "gtin" || code === label.sku) productCodes.push(code);
    else if (!serial && code !== label.sn) serial = code;
  }

  // 2. Codes taught for one color often follow a pattern the maker uses for the others (AHPLCY-107, AHPLBK-…).
  const shapeOf = (c: string) => `${c.slice(0, 4).toLowerCase()}|${c.length}`;
  const shapes = new Set(productCodes.filter((c) => !/^\d+$/.test(c)).map(shapeOf));
  const brandHint = new Set<string>();
  if (shapes.size) {
    for (const st of ws.stash) {
      if (!st.record.colors.some((c) => c.gtins?.some((g) => shapes.has(shapeOf(g))))) continue;
      const r = ws.reagentById.get(st.record.reagent_id);
      if (r) brandHint.add(r.id);
    }
  }

  // 3. The printed words: brand, product line, material and color.
  const mine = new Set(ws.stash.map((s) => s.record.reagent_id));
  const brandSeen = (brand: string) => {
    const b = brand.toLowerCase();
    const first = b.split(/\s+/)[0];
    return has(text, b) || (first.length >= 4 && has(text, first));
  };
  // When the label names a maker, other makers' filaments are out.
  const named = new Set([...new Set((ws.loaded?.reagents ?? []).map((r) => r.reagent.brand))].filter(brandSeen));
  const material = label.material?.toLowerCase();
  for (const r of ws.loaded?.reagents ?? []) {
    const g = r.reagent;
    const brand = g.brand.toLowerCase();
    const seen = named.has(g.brand);
    const hinted = brandHint.has(r.id);
    if (named.size && !seen && !hinted) continue;
    // Without the brand, only filaments you already have are worth guessing.
    if (!seen && !hinted && !mine.has(r.id)) continue;
    const mat = (g.material ?? g.family ?? "").toLowerCase();
    const matSeen = !!mat && (material === mat || has(text, mat));
    if (material && mat && material !== mat && !has(text, mat)) continue; // the label says another material
    const words = g.name.toLowerCase().split(/[\s/()+-]+/).filter((w) => w.length > 2 && !MATERIAL_WORDS.has(w) && !has(brand, w));
    const lineSeen = words.filter((w) => has(text, w));
    const lineMissed = words.length - lineSeen.length;

    let base = 0;
    const why: string[] = [];
    if (seen) { base += 30; why.push(`the label says ${g.brand}`); }
    if (hinted) { base += 25; why.push(`a code like ${[...productCodes][0]} is taught for another color of it`); }
    if (matSeen) { base += 12; why.push(`it says ${g.material ?? g.family}`); }
    if (lineSeen.length) { base += 12 * lineSeen.length; why.push(`it says "${lineSeen.join(" ")}"`); }
    base -= 6 * lineMissed;
    if (mine.has(r.id)) { base += 6; why.push("you have this filament"); }
    if (base < 20) continue;

    const colors = [
      ...(ws.stash.find((s) => s.record.reagent_id === r.id)?.record.colors ?? []).map((c) => ({ name: c.name, hex: c.hex })),
      ...(g.colors ?? []).map((c) => ({ name: c.name, hex: c.hex })),
    ];
    let matched = false;
    for (const c of colors) {
      const exact = label.color && c.name.toLowerCase() === label.color.toLowerCase();
      if (!exact && !has(text, c.name)) continue;
      matched = true;
      // Longer names that match ("Jade White" over "White") are more telling.
      for (const w of why) add(r, c.name, c.hex, 0, w);
      add(r, c.name, c.hex, base + (exact ? 35 : 22) + Math.min(10, c.name.length), `the color reads ${c.name}`);
    }
    if (!matched && hex) {
      // The chip gave a color, not a name: the closest of this filament's colors, if it's close.
      const near = colors.map((c) => ({ c, d: hexGap(hex, c.hex) })).filter((x) => x.d < 60).sort((a, b) => a.d - b.d)[0];
      if (near) {
        matched = true;
        for (const w of why) add(r, near.c.name, near.c.hex, 0, w);
        add(r, near.c.name, near.c.hex, base + 30 - Math.round(near.d / 3) + (near.d < 4 ? 10 : 0), near.d < 4 ? `the chip's color ${hex} is ${near.c.name} exactly` : `the chip's color ${hex} is close to ${near.c.name}`);
      }
    }
    if (!matched && label.color && base >= 40) {
      // A color the catalog doesn't list yet.
      for (const w of why) add(r, label.color, undefined, 0, w);
      add(r, label.color, undefined, base + 10, `the color reads ${label.color} (new for this filament)`);
    }
  }

  const candidates = [...out.values()].sort((a, b) => b.score - a.score);
  // Keep one entry per filament+color, and drop guesses far behind the best.
  const top = candidates[0]?.score ?? 0;
  return {
    label,
    productCodes: [...new Set(productCodes.map((c) => c.trim()))].filter((c) => !!gtinKey(c)),
    serial,
    candidates: candidates.filter((c) => c.score >= top * 0.6).slice(0, 4),
  };
}
