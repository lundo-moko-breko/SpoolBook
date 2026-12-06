import type { ResolvedReagent } from "./types";

/**
 * What a store's product page says about a filament, picked out of its text
 * (the page copied with Select All, or its specs section). Facts only: the
 * page's descriptions and photos are never kept.
 */
export interface ProductFacts {
  title?: string;
  brand?: string;
  /** "microcenter", "amazon"... when the link or the text says. */
  store?: string;
  sku?: string;
  mfr_part?: string;
  upc?: string;
  /** The color the title or specs name, e.g. "Gradient Frosty". */
  color?: string;
  material?: string;
  diameter?: number;
  weight_g?: number;
  nozzle?: [number, number];
  bed?: [number, number];
  /** Outer diameter, width and hub of the spool, mm. */
  spool?: { diameter?: number; width?: number; hub?: number };
  cardboard?: boolean;
  refill?: boolean;
  /** "Shore 62D", "95A", "Rockwell R110". */
  hardness?: string;
  /** Recommended print speed, mm/s: [low, high] (low = high for "up to"). */
  speed?: [number, number];
  /** g/cm³ */
  density?: number;
  tensile_mpa?: number;
  elongation_pct?: number;
  /** Diameter tolerance, ± mm. */
  tolerance?: number;
  /** Fiber content, % by weight ("17% Carbon Fiber"). */
  fiber_pct?: number;
  /** Tags for facts the page states (see TRAIT_HELP): esd, cf, uv_resistant… */
  traits: string[];
  abrasive?: boolean;
  /** The price shown: the list price, and the sale price when it says "SAVE". */
  price?: { list: number; sale?: number; currency: string };
  /** Which of the above were found, in the page's words, for showing. */
  found: string[];
}

const num = (s: string) => Number(s.replace(",", "."));

/** Short names for the tags pages give us. */
export const TRAIT_LABEL: Record<string, string> = {
  cf: "carbon fiber",
  gf: "glass fiber",
  esd: "ESD-safe",
  uv_resistant: "UV resistant",
  weather_resistant: "weather resistant",
  heat_resistant: "heat resistant",
  chemical_resistant: "chemical resistant",
  uv_color_change: "changes color in sunlight",
  glow: "glows in the dark",
  fluorescent: "fluorescent",
  foaming: "foaming (lightweight)",
  multi_filament: "for multi-filament systems",
  glitter: "glitter",
  sandable: "easy to sand",
  high_speed: "high speed",
  needs_drying: "dry before printing",
  upcoming: "upcoming",
};

/** What a tag means, in plain words, for a tooltip. */
export const TRAIT_HELP: Record<string, string> = {
  cf: "Carbon fiber filled: stiffer and matte, and abrasive, so use a hardened nozzle.",
  gf: "Glass fiber filled: stiffer and more heat resistant, and abrasive, so use a hardened nozzle.",
  esd: "Electrostatic-discharge safe: it bleeds off static, for parts that hold or touch electronics.",
  uv_resistant: "Holds up in sunlight without going brittle or fading quickly. Good for outdoor parts.",
  weather_resistant: "Holds up outdoors: rain, heat and cold.",
  heat_resistant: "Keeps its shape at higher temperatures than plain PLA or PETG.",
  chemical_resistant: "Stands up to oils, fuels or solvents better than common filaments.",
  uv_color_change: "Photochromic: changes color in sunlight or UV light, and back indoors.",
  glow: "Glows in the dark after light charges it. The glow powder is mildly abrasive.",
  fluorescent: "Bright under UV or black light.",
  foaming: "Foams as it prints: hotter or slower makes it lighter. Tune the flow for it.",
  multi_filament: "Made to feed through a multi-filament system (AMS, ACE, CFS…).",
  glitter: "Has sparkles mixed in. A 0.4 mm or larger nozzle is safest.",
  sandable: "Made to sand and paint easily, for props and cosplay.",
  high_speed: "Made for fast printers: it melts quickly enough for high flow.",
  needs_drying: "Takes in moisture quickly: dry it before printing.",
  upcoming: "Listed by the store but not on sale yet. Details come when its full page appears.",
};

/**
 * Two temperatures like "190°C - 230°C" next to a label. Values followed by
 * their label (a features list: "190°C - 230°C Print Temperature") are
 * tried first, then a label starting a line with the values after it (a
 * specs table), so one label's line break can't hand it the next one's values.
 */
function tempRange(text: string, labels: string[]): [number, number] | undefined {
  const pair = "(\\d{2,3})\\s*°?\\s*C?\\s*(?:-|–|to|~)\\s*(\\d{2,3})\\s*°\\s*C";
  // Some tables give Fahrenheit first: "428°F - 464°F (220°C - 240°C)"; one value alone means min = max.
  const fahr = "(?:\\d{2,3}\\s*°\\s*[FC]\\s*(?:-|–|to|~)\\s*\\d{2,3}\\s*°\\s*[FC]\\s*\\(?\\s*)?";
  const single = "(\\d{2,3})\\s*°\\s*C";
  const ok = (m: RegExpMatchArray | null): [number, number] | undefined => {
    if (!m) return undefined;
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a > 0 && b >= a && b < 500 ? [a, b] : undefined;
  };
  const one = (m: RegExpMatchArray | null): [number, number] | undefined => {
    const a = m ? Number(m[1]) : 0;
    return a > 0 && a < 500 ? [a, a] : undefined;
  };
  for (const raw of labels) {
    const l = raw.replace(/ /g, "\\s+");
    // Values then label on the same line only: in a specs table the next row's label follows the values.
    const v =
      ok(text.match(new RegExp(`${pair}[ \\t]*${l}`, "i"))) ??
      ok(text.match(new RegExp(`(?:^|\\n)\\s*${l}\\s*:?\\s*${fahr}${pair}`, "i"))) ??
      one(text.match(new RegExp(`(?:^|\\n)\\s*${l}\\s*:?\\s*${single}`, "i")));
    if (v) return v;
  }
  return undefined;
}

/** A field in a specs table: "UPC 618996790388", "Mfr Part#: MCGRADFROSTY-RA". */
function field(text: string, label: string, value = "[A-Za-z0-9][A-Za-z0-9._/+-]{2,40}"): string | undefined {
  const m = text.match(new RegExp(`${label}\\s*:?\\s*(${value})`, "i"));
  return m?.[1];
}

/** "7.87 in. (200.00 mm)" or "200 mm" after a label, on its line or the next. */
function mm(text: string, label: string): number | undefined {
  const m = text.match(new RegExp(`${label}\\s*:?\\s*(?:\\d+(?:\\.\\d+)?\\s*in\\.?\\s*)?\\(?\\s*(\\d+(?:\\.\\d+)?)\\s*mm`, "i"));
  return m ? num(m[1]) : undefined;
}

export function parseProductPage(raw: string, link?: string): ProductFacts {
  const text = raw.replace(/\r/g, "").replace(/[ \t]+/g, " ");
  const found: string[] = [];
  const f: ProductFacts = { found, traits: [] };
  const host = link ? (() => { try { return new URL(link).hostname; } catch { return ""; } })() : "";
  if (/microcenter\./i.test(host) || /micro center/i.test(text)) f.store = "microcenter";
  else if (/amazon\./i.test(host)) f.store = "amazon";

  // The title: the longest early line naming a diameter or "filament".
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !/^https?:|\.pdf$/i.test(l));
  const title = lines.slice(0, 40).filter((l) => /filament|1\.75\s*mm|2\.85\s*mm/i.test(l) && l.length < 220).sort((a, b) => b.length - a.length)[0];
  if (title) {
    f.title = title.replace(/\s*[-|]\s*Micro Center.*$/i, "");
    f.brand = f.title.split(/\s+/)[0];
  }
  f.sku = field(text, "\\bSKU", "\\d{4,8}|[A-Z0-9-]{4,20}");
  f.mfr_part = field(text, "Mfr\\.?\\s*Part\\s*#?");
  f.upc = field(text, "\\bUPC", "\\d{8,14}") ?? field(text, "\\bEAN", "\\d{8,14}");
  const color =
    f.title?.match(/Spool(?:less|ess)?\s*[-–]\s*([^;,]+)/i)?.[1] ??
    f.title?.match(/\)\s*[-–]\s*([^;,]+)$/)?.[1] ??
    field(text, "\\bColor\\b", "[A-Za-z][A-Za-z -]{1,30}");
  if (color && !/multi-?color/i.test(color)) f.color = color.trim();
  f.material = field(text, "\\bMaterial\\b", "[A-Za-z][A-Za-z0-9+ -]{1,20}")?.trim();
  const d = text.match(/(1\.75|2\.85|3\.00?)\s*mm/i);
  if (d) f.diameter = num(d[1]);
  const kg = text.match(/Weight\s*:?\s*(?:\d+(?:\.\d+)?\s*lbs\.?\s*)?\(?\s*(\d+(?:\.\d+)?)\s*kg/i) ?? f.title?.match(/(\d+(?:\.\d+)?)\s*kg/i);
  if (kg) f.weight_g = Math.round(num(kg[1]) * 1000);
  f.nozzle = tempRange(text, ["Print(?:ing)? Temp(?:erature)?", "Extruder Temperature", "Nozzle Temp(?:erature)?", "Hot ?end Temperature"]);
  f.bed = tempRange(text, ["Plate Temperature", "Bed Temp(?:erature)?", "Build Plate Temperature", "Heated Bed"]);
  const spool = { diameter: mm(text, "Spool Diameter"), width: mm(text, "Spool Width"), hub: mm(text, "Spool Hub Diameter") };
  if (spool.diameter || spool.width || spool.hub) f.spool = spool;
  if (/cardboard spool/i.test(f.title ?? text)) f.cardboard = true;
  if (/spoo?less|refill/i.test(f.title ?? "")) f.refill = true;
  // Specs rows: the label, then its value on the same or the next line.
  const row = (label: string, value: string) => text.match(new RegExp(`(?:^|\\n)\\s*${label}\\s*:?\\s*${value}`, "i"));
  const shore = row("Hardness", "(?:Shore\\s*)?([AD])\\s*(\\d{2,3})\\b") ?? row("Hardness", "(?:Shore\\s*)?(\\d{2,3})\\s*([AD])\\b");
  if (shore) {
    const [a, b] = /\d/.test(shore[1]) ? [shore[2], shore[1]] : [shore[1], shore[2]];
    f.hardness = `Shore ${b}${a.toUpperCase()}`;
  } else {
    const rock = row("Hardness", "(R\\s*\\d{2,3}(?:\\s*-\\s*\\d{2,3})?)\\b") ?? text.match(/\bShore\s*hardness\s*(?:of\s*)?(\d{2,3})\s*([AD])\b/i);
    if (rock) f.hardness = rock[2] ? `Shore ${rock[1]}${rock[2].toUpperCase()}` : `Rockwell ${rock[1].replace(/\s+/g, "")}`;
  }
  const sp = row("Recommended Print Speed", "(?:up\\s*to\\s*)?(\\d{2,4})(?:\\s*(?:-|–|to)\\s*(\\d{2,4}))?\\s*mm\\s*/\\s*s");
  if (sp) f.speed = [Number(sp[1]), Number(sp[2] ?? sp[1])];
  const dens = row("Density(?:\\s*\\(g\\/cm3\\))?", "(\\d\\.\\d{1,3})\\s*g\\s*\\/\\s*cm");
  if (dens && num(dens[1]) > 0.5 && num(dens[1]) < 3) f.density = num(dens[1]);
  const ten = row("Tensile Strength(?:\\s*\\(N\\/mm2\\))?", "(\\d+(?:\\.\\d+)?)");
  if (ten) f.tensile_mpa = num(ten[1]);
  const el = row("Elongation at Break(?:\\s*\\(%\\))?", "(\\d+(?:\\.\\d+)?)\\s*%");
  if (el) f.elongation_pct = num(el[1]);
  const tol = text.match(/(?:Dimensional Accuracy|Tolerance)\s*:?\s*(?:\+?\s*\/?\s*-|±)?\s*(0\.0\d)\s*mm/i);
  if (tol) f.tolerance = num(tol[1]);

  // Facts the page states in its title, features or overview, kept as tags (never its words).
  const about = `${f.title ?? ""}\n${text}`;
  const has = (re: RegExp) => re.test(about);
  const tag = (t: string, when: boolean) => {
    if (when && !f.traits.includes(t)) f.traits.push(t);
  };
  // Fiber from the title only: store pages list sibling materials ("Carbon Fiber PETG") as options.
  const name = f.title ?? "";
  const cf = /carbon[\s-]*fib(?:er|re)|\b[A-Z]{2,5}\d{0,3}-CF\d{0,2}\b/i.test(name);
  const gf = /glass[\s-]*fib(?:er|re)|\b[A-Z]{2,5}-GF\b/i.test(name);
  tag("cf", cf);
  tag("gf", gf);
  if (cf || gf) f.abrasive = true;
  const pct = about.match(/(\d{1,2})\s*%\s*(?:carbon|glass)\s*fib/i) ?? about.match(/-(?:CF|GF)(\d{2})\b/);
  if (pct && (cf || gf)) f.fiber_pct = Number(pct[1]);
  tag("esd", has(/\bESD\b|electro-?static/i));
  tag("uv_resistant", has(/\bUV(?:\s*(?:&|and)\s*weather|[\s-]*resist|[\s-]*stab)/i));
  tag("weather_resistant", has(/weather[\s-]*(?:resist|proof)|UV\s*(?:&|and)\s*weather/i));
  tag("heat_resistant", has(/heat[\s-]*resist|high[\s-]*temperature[\s-]*resist/i));
  tag("chemical_resistant", has(/chemical[\s-]*resist/i));
  tag("uv_color_change", has(/UV\s*color\s*change|photochrom/i));
  tag("glow", has(/glow[\s-]*in[\s-]*the[\s-]*dark/i));
  tag("fluorescent", has(/fluorescent/i));
  tag("foaming", has(/light-?weight\s*PLA|LW-PLA|foam(?:ed|ing)/i));
  tag("multi_filament", has(/multi-?filament\s*system|\bfor\s*MFS\b/i));
  tag("glitter", has(/twinkl|glitter|sparkl/i));
  tag("sandable", has(/easy\s*to\s*sand|sandable/i));
  tag("high_speed", /high[\s-]*speed/i.test(f.title ?? ""));
  tag("needs_drying", has(/requires\s*drying|dry\s*before\s*(?:printing|use)/i));

  // "$27.99 SAVE $16.53" is a list price on sale; else a lone "$24.99" just after the SKU.
  const save = text.match(/\$\s*(\d{1,4}\.\d{2})\s*SAVE\s*\$\s*(\d{1,4}\.\d{2})/i);
  if (save) f.price = { list: num(save[1]), sale: Math.round((num(save[1]) - num(save[2])) * 100) / 100, currency: "USD" };
  else {
    // Printed pages split it: "24.", "$", "99" on their own lines.
    const split = text.match(/(?:^|\n)\s*(\d{1,4})\.\s*\n\s*\$\s*\n\s*(\d{2})\s*(?:\n|$)/);
    const lone = text.match(/SKU:?\s*\d+[^$]{0,40}\$\s*(\d{1,4}\.\d{2})/i);
    if (split) f.price = { list: num(`${split[1]}.${split[2]}`), currency: "USD" };
    else if (lone) f.price = { list: num(lone[1]), currency: "USD" };
  }

  if (f.sku) found.push(`SKU ${f.sku}`);
  if (f.mfr_part) found.push(`part ${f.mfr_part}`);
  if (f.upc) found.push(`UPC ${f.upc}`);
  if (f.color) found.push(f.color);
  if (f.material) found.push(f.material);
  if (f.diameter) found.push(`${f.diameter} mm`);
  if (f.weight_g) found.push(f.weight_g >= 1000 ? `${f.weight_g / 1000} kg` : `${f.weight_g} g`);
  if (f.nozzle) found.push(`nozzle ${f.nozzle[0]}–${f.nozzle[1]} °C`);
  if (f.bed) found.push(`bed ${f.bed[0]}–${f.bed[1]} °C`);
  if (f.spool?.diameter) found.push(`spool ${f.spool.diameter}×${f.spool.width ?? "?"} mm, hub ${f.spool.hub ?? "?"} mm`);
  if (f.cardboard) found.push("cardboard spool");
  if (f.refill) found.push("refill (no spool)");
  if (f.hardness) found.push(f.hardness);
  if (f.speed) found.push(f.speed[0] === f.speed[1] ? `up to ${f.speed[1]} mm/s` : `${f.speed[0]}–${f.speed[1]} mm/s`);
  if (f.density) found.push(`${f.density} g/cm³`);
  if (f.tensile_mpa) found.push(`tensile ${f.tensile_mpa} MPa`);
  if (f.elongation_pct) found.push(`elongation ${f.elongation_pct}%`);
  if (f.tolerance) found.push(`±${f.tolerance} mm`);
  if (f.fiber_pct) found.push(`${f.fiber_pct}% fiber`);
  for (const t of f.traits) found.push(TRAIT_LABEL[t] ?? t);
  if (f.price) found.push(f.price.sale != null ? `$${f.price.list.toFixed(2)} (on sale $${f.price.sale.toFixed(2)})` : `$${f.price.list.toFixed(2)}`);
  return f;
}

/**
 * The catalog filament a page is most likely about: a store SKU or barcode
 * the catalog knows wins; else the one whose brand and line name share the
 * most words with the title (longer names win ties, so "Silk PLA" beats "PLA").
 */
export function guessFilament(reagents: ResolvedReagent[], f: ProductFacts): { r: ResolvedReagent; color?: string } | null {
  for (const r of reagents) {
    for (const c of r.reagent.colors ?? []) {
      if ((f.sku && c.retail?.some((x) => x.sku === f.sku)) || (f.upc && c.packages?.some((p) => p.gtin && p.gtin.replace(/^0+/, "") === f.upc!.replace(/^0+/, "")))) {
        return { r, color: c.name };
      }
    }
  }
  if (!f.title) return null;
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9+]+/g, " ").split(" ").filter(Boolean);
  const t = new Set(words(f.title.replace(/[-–]\s*[^-–]*$/, "")));
  let best: { r: ResolvedReagent; score: number } | null = null;
  for (const r of reagents) {
    if (!t.has(r.reagent.brand.toLowerCase().split(" ")[0])) continue;
    const name = words(r.reagent.name);
    if (!name.every((w) => t.has(w))) continue;
    const score = name.length * 10 + name.join("").length;
    if (!best || score > best.score) best = { r, score };
  }
  return best ? { r: best.r, color: f.color } : null;
}
