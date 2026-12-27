// Pure barcode, label-text, and filament-matching helpers.
// Zero DOM, Vite, or API imports so both `offlineShoppingEntry.tsx` and `node --test` can use them directly.

import { parseSensorQr } from "./sensors.pure.ts";
import type { CatalogColor, LabelRecord, ResolvedReagent, StashFilament, StoredRecord } from "./types.ts";

/** No 0/O or 1/I/L, so a code can be read off a scuffed sticker and typed in. */
export const LABEL_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";

export type Scan =
  | { kind: "label"; code: string }
  | { kind: "sensor"; id: string }
  | { kind: "gtin"; gtin: string }
  | { kind: "unknown"; text: string };

/** What a scanner or a typed entry gave us: a label link or code, a sensor QR, a product barcode, or something else. */
export function parseScan(raw: string): Scan {
  const text = raw.trim();
  const sensorId = parseSensorQr(text);
  if (sensorId) return { kind: "sensor", id: sensorId };
  const inLink = text.match(/\/l\/([0-9a-z]{6})(?:[/?#]|$)/i);
  const code = (inLink?.[1] ?? text).toLowerCase();
  if (code.length === 6 && [...code].every((c) => LABEL_ALPHABET.includes(c)) && (inLink || /[a-z]/i.test(text))) {
    return { kind: "label", code };
  }
  if (/^\d{8,14}$/.test(text)) return { kind: "gtin", gtin: text };
  return { kind: "unknown", text };
}

export const gtinKey = (g: string) => g.trim().toLowerCase().replace(/^0+/, "");

/**
 * The catalog filament and color with this barcode (UPC, EAN or GTIN-14), or
 * a store's SKU for it (e.g. Micro Center's six digits on its shelf tag).
 */
export function findByGtin(reagents: ResolvedReagent[], gtin: string): { r: ResolvedReagent; color: CatalogColor } | null {
  const key = gtinKey(gtin);
  if (!key) return null;
  let store: { r: ResolvedReagent; color: CatalogColor } | null = null;
  for (const r of reagents) {
    for (const c of r.reagent.colors ?? []) {
      const extra = c as unknown as { gtins?: string[]; skus?: string[] };
      if (c.packages?.some((p) => p.gtin && gtinKey(p.gtin) === key)) return { r, color: c };
      if (extra.gtins?.some((g) => gtinKey(g) === key)) return { r, color: c };
      if (!store && c.retail?.some((x) => gtinKey(x.sku) === key)) store = { r, color: c };
      if (!store && extra.skus?.some((s) => gtinKey(s) === key)) store = { r, color: c };
    }
  }
  return store;
}

export interface BarcodeSource {
  loaded: { reagents: ResolvedReagent[] } | null;
  stash: { record: Pick<StashFilament, "reagent_id" | "colors"> }[];
  reagentById: Map<string, ResolvedReagent>;
}

/**
 * A barcode in the catalog (or offline copy), or one you taught SpoolBook
 * (kept on the color in your list, so every computer knows it).
 */
export function findBarcode(
  ws: BarcodeSource,
  gtin: string,
): { r: ResolvedReagent; color: string; hex?: string; taught?: boolean } | null {
  const hit = findByGtin(ws.loaded?.reagents ?? [], gtin);
  if (hit) return { r: hit.r, color: hit.color.name, hex: hit.color.hex };
  const key = gtinKey(gtin);
  if (!key) return null;
  for (const st of ws.stash) {
    for (const c of st.record.colors) {
      if (!c.gtins?.some((g) => gtinKey(g) === key)) continue;
      const r = ws.reagentById.get(st.record.reagent_id);
      if (r) return { r, color: c.name, hex: c.hex, taught: true };
    }
  }
  return null;
}

/** True when a code is a web link that isn't a SpoolBook label or sensor QR. */
export function isWebLink(text: string): boolean {
  const t = text.trim();
  if (!/^(?:https?:\/\/|www\.)\S+$/i.test(t)) return false;
  return parseScan(t).kind === "unknown";
}

/**
 * Exact web hosts found on maker boxes that name the brand, not the filament.
 * Exact host match only (like ModelSitePolicy), https or http.
 */
export const MAKER_WEB_HOSTS: Record<string, string> = {
  "3dsunlu.com": "Sunlu",
  "www.sunlu.com": "Sunlu",
  "sunlu.com": "Sunlu",
};

/** Returns the maker brand when a scanned code is a known maker box web link (never a SpoolBook label). */
export function makerFromWebLink(text: string): string | null {
  const t = text.trim();
  if (!/^https?:\/\/\S+$/i.test(t)) return null;
  if (parseScan(t).kind !== "unknown") return null;
  const idx = t.indexOf("://");
  const rest = t.slice(idx + 3);
  const end = rest.search(/[/?#]/);
  const authority = end < 0 ? rest : rest.slice(0, end);
  if (authority.includes("@")) return null;
  let parsed: URL;
  try {
    parsed = new URL(t);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (parsed.username || parsed.password) return null;
  const defaultPort = parsed.protocol === "https:" ? "443" : "80";
  if (parsed.port && parsed.port !== defaultPort) return null;
  let host = parsed.hostname.toLowerCase();
  if (host.endsWith(".")) host = host.slice(0, -1);
  return Object.prototype.hasOwnProperty.call(MAKER_WEB_HOSTS, host) ? MAKER_WEB_HOSTS[host] : null;
}

/** Message shown when a scanned QR code points at a maker's main web host. */
export function makerBoxMessage(brand: string): string {
  return `This looks like a ${brand} box. Read the label to find the exact filament`;
}

/** Amazon FNSKU stock code: "X00" + 7 letters or digits. Treated as a product code, never a serial. */
export function isAmazonCode(code: string): boolean {
  return /^X00[A-Z0-9]{7}$/i.test(code.trim());
}

/** True when a SKU has a trailing pack-count suffix such as "AHPE01-103-2". */
export function isPackSku(sku?: string): boolean {
  return !!sku && /^[A-Z]{3,}[A-Z0-9]*-\d{2,}-([2-9]|1\d|20)$/i.test(sku.trim());
}

/** What a maker's printed label says, picked out of its text. */
export interface LabelText {
  sku?: string;
  sn?: string;
  color?: string;
  /** All colors read from a Color/Colour field (for multi-roll boxes). */
  colors?: string[];
  /** Number of rolls in the box when stated (e.g. "1 kg x 2" → 2). */
  count?: number;
  material?: string;
  weight_g?: number;
  diameter?: number;
  temps?: [number, number];
}

const NOT_COLOR_LINE = /\b(?:sku|item|model|p\/?n|s\/?n|serial|lot|batch|made|china|rohs|fcc|storage|caution|warning|humidity|net|weight|length|diameter|temp|nozzle|bed|print|printing|recommended|speed|brand|filament|spools?|rolls?|pack|box|colou?r|pla\+?|petg|abs|asa|tpu|pctg|pa6?|pa12|pc|pva|hips|kg|mm|cm|℃|°c|anycubic|sunlu|bambu|elegoo|esun|polymaker|inland|hatchbox|overture|creality|prusa)\b|\d+\s*m\b/i;

/** Words that make a loose line under a label's color count as another color. */
const COLOR_WORD = /\b(?:black|white|gr[ae]y|silver|gold|golden|red|blue|green|yellow|orange|purple|violet|pink|magenta|cyan|teal|turquoise|brown|beige|ivory|cream|bronze|copper|natural|clear|transparent|translucent|navy|olive|lime|mint|lavender|lilac|rose|burgundy|maroon|khaki|tan|sand|charcoal|marble|wood|rainbow|skin|coral|peach|aqua|indigo|amber|crimson|scarlet)\b/i;

function splitColorList(raw: string): string[] {
  return raw
    .split(/\s*(?:,|\/|\+|&|\band\b)\s*/i)
    .map((s) => s.trim().replace(/^[:：\-–—]+|[:：\-–—]+$/g, "").trim())
    .filter((s) => s.length >= 2 && s.length <= 28 && /^[A-Za-z][A-Za-z \-]*$/.test(s) && !NOT_COLOR_LINE.test(s));
}

/**
 * Picks the useful parts out of a label's text lines, e.g. Anycubic's spool
 * sticker "SKU : AHPLCY-107 / Color : Cyan / S/N : A14 26010 3165", or a
 * multi-roll box like "AHPE01-103-2 / 1 kg x 2 / 230-250℃ / Color: Black, White".
 */
export function parseLabelText(lines: string[]): LabelText {
  const out: LabelText = {};
  const all = lines.join("\n");
  const after = (re: RegExp) => {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(re);
      if (!m) continue;
      const rest = (m[1] ?? "").trim();
      // "Color" on one line and "Cyan" on the next.
      return rest || lines[i + 1]?.trim();
    }
    return undefined;
  };
  const sku = after(/\b(?:SKU|Item|Model|P\/?N)\b\s*(?:No\.?)?\s*[:：]?\s*(.*)$/i);
  const skuTok = (t?: string) => t?.match(/[A-Z0-9][A-Z0-9-]{3,}/i)?.[0];
  out.sku =
    skuTok(sku) ??
    lines.map((l) => l.trim()).find((l) => /^[A-Z]{3,}[A-Z0-9]*-\d{2,}(?:-\d+)?$/i.test(l));
  const sn = after(/\b(?:S\/?N|Serial(?:\s*No\.?)?)\b\s*(?:No\.?)?\s*[:：]?\s*(.*)$/i);
  if (sn) out.sn = sn.replace(/\s+/g, "").match(/[A-Z0-9-]{6,}/i)?.[0];

  out.material = all.match(/\b(PLA\+?|PETG|ABS|ASA|TPU|PCTG|PA6?|PA12|PC|PVA|HIPS)\b/)?.[1];

  // Count and weight: "1 kg x 2", "2 x 1kg", "1kg*2", "2-Pack", "2 rolls", "2 spools".
  const trailCount = all.match(/(\d+(?:[.,]\d+)?)\s*(kg|g)\s*[x×*]\s*(\d+)\b/i);
  const leadCount = all.match(/\b(\d+)\s*[x×*]\s*(\d+(?:[.,]\d+)?)\s*(kg|g)\b/i);
  const wordCount = all.match(/\b(\d+)\s*[-\s]?\s*(?:pack|rolls?|spools?)\b/i);
  if (trailCount) {
    out.weight_g = Math.round(parseFloat(trailCount[1].replace(",", ".")) * (trailCount[2].toLowerCase() === "kg" ? 1000 : 1));
    const n = Number(trailCount[3]);
    if (n >= 2 && n <= 20) out.count = n;
  } else if (leadCount) {
    const n = Number(leadCount[1]);
    if (n >= 2 && n <= 20) out.count = n;
    out.weight_g = Math.round(parseFloat(leadCount[2].replace(",", ".")) * (leadCount[3].toLowerCase() === "kg" ? 1000 : 1));
  } else {
    const w = all.match(/(\d+(?:[.,]\d+)?)\s*(kg|g)\b/i);
    if (w) out.weight_g = Math.round(parseFloat(w[1].replace(",", ".")) * (w[2].toLowerCase() === "kg" ? 1000 : 1));
    if (wordCount) {
      const n = Number(wordCount[1]);
      if (n >= 2 && n <= 20) out.count = n;
    }
  }

  // Colors: single or multiple, on the same line or continuing across column lines.
  const isPackLabel = (out.count ?? 1) > 1 || isPackSku(out.sku);
  const colorIdx = lines.findIndex((l) => /^\s*Colou?r\b\s*[:：]?/i.test(l));
  if (colorIdx >= 0) {
    const collected: string[] = [];
    const first = lines[colorIdx].replace(/^\s*Colou?r\b\s*[:：]?\s*/i, "").trim();
    let openList = false;
    if (first) {
      collected.push(...splitColorList(first));
      openList = /[,/+&]\s*$/.test(first);
    } else {
      openList = true;
    }
    const maxColors = out.count ?? 4;
    for (let j = colorIdx + 1; j < lines.length && j <= colorIdx + 4; j++) {
      const nextLine = lines[j].trim();
      if (!nextLine) continue;
      const startsWithSep = /^[,/+&]/.test(nextLine);
      const isSecondColorField = /^\s*Colou?r\b\s*[:：]?/i.test(nextLine);
      const canContinuePack = isPackLabel && collected.length < maxColors;
      if (!openList && !startsWithSep && !canContinuePack && collected.length > 0) break;
      const cleaned = isSecondColorField ? nextLine.replace(/^\s*Colou?r\b\s*[:：]?\s*/i, "").trim() : nextLine;
      let parts = splitColorList(cleaned);
      // Nothing on the label ties this line to the color, so it must read like one ("White", not "Keep dry").
      if (!openList && !startsWithSep && !isSecondColorField && collected.length > 0) parts = parts.filter((c) => COLOR_WORD.test(c));
      if (!parts.length) break;
      collected.push(...parts);
      openList = /[,/+&]\s*$/.test(nextLine);
      if (!openList && !canContinuePack && collected.length >= 2) break;
      if (!openList && !canContinuePack && collected.length === 1 && !/^\s*$/.test(first)) break;
      if (!openList && isPackLabel && collected.length >= maxColors) break;
    }
    const dedup = collected.filter((c, i, a) => a.findIndex((x) => x.toLowerCase() === c.toLowerCase()) === i);
    if (dedup.length === 1) {
      out.color = dedup[0];
      out.colors = dedup;
    } else if (dedup.length > 1) {
      out.colors = dedup;
    }
  }

  const d = all.match(/\b(1\.75|2\.85|3\.0?0?)\s*(?:±\s*[\d.]+\s*)?mm/);
  if (d) out.diameter = parseFloat(d[1]);
  const t = all.match(/(\d{3})\s*[-–~]\s*(\d{3})\s*(?:℃|[°º˚]?\s*C\b)/);
  if (t) out.temps = [Number(t[1]), Number(t[2])];

  // "Color: Red/Blue" on one roll is one two-color filament. Only a count, a pack code or a comma list means several rolls.
  const line = colorIdx >= 0 ? lines[colorIdx].replace(/^\s*Colou?r\b\s*[:：]?\s*/i, "").trim() || (lines[colorIdx + 1] ?? "").trim() : "";
  if ((out.colors?.length ?? 0) > 1 && !out.count && !isPackSku(out.sku) && /[/+&]|\band\b/i.test(line) && !line.includes(",")) {
    out.color = line;
    out.colors = [line];
  }
  return out;
}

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
  /** True when the label looks like a multi-roll box (count > 1, several colors, or pack SKU ending). */
  isPack?: boolean;
  candidates: Candidate[];
}

export interface IdentifySource extends BarcodeSource {
  labels: StoredRecord<LabelRecord>[];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const has = (text: string, word: string) =>
  !!word && new RegExp(`(^|[^a-z0-9])${esc(word.toLowerCase())}($|[^a-z0-9])`).test(text);
const MATERIAL_WORDS = new Set([
  "pla",
  "pla+",
  "petg",
  "abs",
  "asa",
  "tpu",
  "pctg",
  "pa",
  "pa6",
  "pa12",
  "pc",
  "pva",
  "hips",
  "filament",
]);

/** How far apart two colors look, roughly (0 = same; RGB distance). */
function hexGap(a?: string, b?: string): number {
  const rgb = (h: string) => [0, 2, 4].map((i) => parseInt(h.replace(/^#/, "").slice(i, i + 2), 16));
  if (!a || !b || !/^#?[0-9a-f]{6}/i.test(a) || !/^#?[0-9a-f]{6}/i.test(b)) return Infinity;
  const [x, y] = [rgb(a), rgb(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
}

/**
 * Works out what a filament box or spool is from everything read off it at once:
 * barcodes, product codes (SKUs), and the printed words (brand, line, material,
 * color). Each clue adds to a guess; the best few come back with their reasons.
 */
export function identify(ws: IdentifySource, codes: string[], lines: string[], hex?: string): Identified {
  const label = parseLabelText(lines);
  const text = lines.join("\n").toLowerCase();
  const out = new Map<string, Candidate>();
  const add = (
    r: ResolvedReagent,
    color: string,
    cHex: string | undefined,
    score: number,
    why: string,
    sure = false,
  ) => {
    const k = `${r.id}|${color.toLowerCase()}`;
    const c = out.get(k) ?? { r, color, hex: cHex, score: 0, why: [] };
    c.score += score;
    if (!c.why.includes(why)) c.why.push(why);
    c.sure ||= sure;
    out.set(k, c);
  };

  // 1. Codes that already mean a filament and color: catalog barcodes and taught codes.
  if (!label.sku) {
    const packCode = codes.find((c) => isPackSku(c));
    if (packCode) label.sku = packCode.trim();
  }
  const all = [...new Set([...codes, ...(label.sku ? [label.sku] : [])])];
  const productCodes: string[] = [];
  const webBrands = new Set<string>();
  let serial: string | undefined = label.sn;
  for (const code of all) {
    const webBrand = makerFromWebLink(code);
    if (webBrand) {
      webBrands.add(webBrand.toLowerCase());
      continue;
    }
    const p = parseScan(code);
    if (p.kind === "label" || isWebLink(code)) continue;
    const hit = findBarcode(ws, code);
    if (hit) {
      add(
        hit.r,
        hit.color,
        hit.hex,
        100,
        `${hit.taught ? "the code" : "barcode"} ${code} is ${hit.taught ? "taught for it" : "in the catalog"}`,
        true,
      );
      continue;
    }
    // A label already stands for this code: a serial.
    if (ws.labels.some((l) => l.record.aliases?.some((a) => a.toLowerCase() === code.toLowerCase()))) {
      serial ??= code;
      continue;
    }
    if (p.kind === "gtin" || code === label.sku || isAmazonCode(code) || isPackSku(code)) productCodes.push(code);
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
  const brandFromQr = (brand: string) => webBrands.has(brand.toLowerCase());
  // When the label or maker box QR names a maker, other makers' filaments are out.
  const named = new Set(
    [...new Set((ws.loaded?.reagents ?? []).map((r) => r.reagent.brand))].filter(
      (brand) => brandSeen(brand) || brandFromQr(brand),
    ),
  );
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
    const words = g.name
      .toLowerCase()
      .split(/[\s/()+-]+/)
      .filter((w) => w.length > 2 && !MATERIAL_WORDS.has(w) && !has(brand, w));
    const lineSeen = words.filter((w) => has(text, w));
    const lineMissed = words.length - lineSeen.length;

    let base = 0;
    const why: string[] = [];
    if (seen) {
      base += 30;
      why.push(brandSeen(g.brand) ? `the label says ${g.brand}` : `the box's QR is ${g.brand}`);
    }
    if (hinted) {
      base += 25;
      why.push(`a code like ${[...productCodes][0]} is taught for another color of it`);
    }
    if (matSeen) {
      base += 12;
      why.push(`it says ${g.material ?? g.family}`);
    }
    if (lineSeen.length) {
      base += 12 * lineSeen.length;
      why.push(`it says "${lineSeen.join(" ")}"`);
    }
    base -= 6 * lineMissed;
    if (mine.has(r.id)) {
      base += 6;
      why.push("you have this filament");
    }
    if (base < 20) continue;

    const seenColor = new Set<string>();
    const colors = [
      ...(ws.stash.find((s) => s.record.reagent_id === r.id)?.record.colors ?? []).map((c) => ({
        name: c.name,
        hex: c.hex,
      })),
      ...(g.colors ?? []).map((c) => ({ name: c.name, hex: c.hex })),
    ].filter((c) => {
      const k = c.name.toLowerCase();
      if (seenColor.has(k)) return false;
      seenColor.add(k);
      return true;
    });
    let matched = false;
    for (const c of colors) {
      const exact = label.color && c.name.toLowerCase() === label.color.toLowerCase();
      if (!exact && !has(text, c.name)) continue;
      matched = true;
      for (const w of why) add(r, c.name, c.hex, 0, w);
      add(
        r,
        c.name,
        c.hex,
        base + (exact ? 35 : 22) + Math.min(10, c.name.length),
        `the color reads ${c.name}`,
      );
    }
    if (!matched && hex) {
      const near = colors
        .map((c) => ({ c, d: hexGap(hex, c.hex) }))
        .filter((x) => x.d < 60)
        .sort((a, b) => a.d - b.d)[0];
      if (near) {
        matched = true;
        for (const w of why) add(r, near.c.name, near.c.hex, 0, w);
        add(
          r,
          near.c.name,
          near.c.hex,
          base + 30 - Math.round(near.d / 3) + (near.d < 4 ? 10 : 0),
          near.d < 4
            ? `the chip's color ${hex} is ${near.c.name} exactly`
            : `the chip's color ${hex} is close to ${near.c.name}`,
        );
      }
    }
    if (!matched && label.color && base >= 40) {
      for (const w of why) add(r, label.color, undefined, 0, w);
      add(r, label.color, undefined, base + 10, `the color reads ${label.color} (new for this filament)`);
    }
  }

  const isPack = (label.count ?? 1) > 1 || (label.colors?.length ?? 0) > 1 || isPackSku(label.sku);
  const candidates = [...out.values()].sort((a, b) => b.score - a.score);
  const top = candidates[0]?.score ?? 0;
  return {
    label,
    productCodes: [...new Set(productCodes.map((c) => c.trim()))].filter((c) => !!gtinKey(c) && !isWebLink(c)),
    serial,
    ...(isPack ? { isPack: true } : {}),
    candidates: candidates.filter((c) => c.score >= top * 0.6).slice(0, 4),
  };
}
