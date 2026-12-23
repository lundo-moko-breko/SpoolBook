import qrcode from "qrcode-generator";
import { api } from "./api";
import type { CatalogColor, LabelRecord, LabelSettings, LabelSheet, LabelTarget, ResolvedReagent, StoredRecord } from "./types";
import type { Workshop } from "./workshop";
import { feedSlots, kindLabel, slotLabel, spoolNo, spoolHex, today } from "./spools";
import { slugify } from "./util";
import { AUTO_TEMPLATE, drawTemplate, type LabelTemplate } from "./labelTemplates";
import { parseSensorQr, sensorLast4 } from "./sensors.pure";

export type LabelRec = StoredRecord<LabelRecord>;

/** No 0/O or 1/I/L, so a code can be read off a scuffed sticker and typed in. */
export const LABEL_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
export const showCode = (code: string) => code.toUpperCase();

function randomCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => LABEL_ALPHABET[b % LABEL_ALPHABET.length]).join("");
}

/**
 * Makes `n` new label codes, blank or for the given targets. Each is saved as
 * new, so if another computer took a code first the save is refused and
 * another code is tried: two labels never share a code.
 */
export async function newLabels(targets: (LabelTarget | undefined)[], extra: Partial<LabelRecord> = {}): Promise<LabelRecord[]> {
  const out: LabelRecord[] = [];
  for (const target of targets) {
    for (let tries = 0; ; tries++) {
      const record: LabelRecord = { ...extra, id: randomCode(), created: today(), ...(target ? { target } : {}) };
      try {
        await api.saveRecord("label", record);
        out.push(record);
        break;
      } catch (e) {
        if (tries >= 8 || !/exist/i.test(String(e))) throw e;
      }
    }
  }
  return out;
}

export const sameTarget = (a?: LabelTarget, b?: LabelTarget) =>
  !!a && !!b && a.kind === b.kind && a.id === b.id && (a.feed ?? "") === (b.feed ?? "") && (a.slot ?? 1) === (b.slot ?? 1);

/** The label already stuck on something, if any. */
/** A label that stands for an NFC chip (`nfc:<uid>`) rather than a printed sticker. */
export const isChipLabel = (l: LabelRec) => !!l.record.aliases?.some((a) => /^nfc:/i.test(a));

/** The printed label (QR sticker) on a thing. Chips linked to it are not labels: see the spool's NFC tag line. */
export const labelOf = (labels: LabelRec[], t: LabelTarget) => labels.find((l) => sameTarget(l.record.target, t) && !isChipLabel(l));

/** Links a blank label (or moves a label) to a thing. */
export async function assignLabel(l: LabelRec, target: LabelTarget | undefined): Promise<void> {
  const record: LabelRecord = { ...l.record, target };
  if (!target) delete record.target;
  // Remember where it was, so a spool's history still shows its old label.
  const old = l.record.target;
  if (old && !sameTarget(old, target)) record.was = [...(l.record.was ?? []), { target: old, until: today() }];
  await api.saveRecord("label", record, l.path, l.version);
}

/**
 * A label still on a used-up (or deleted) spool is spent: it can be stuck on
 * something new without asking, like a refill going onto the same spool.
 */
export function isSpent(ws: Pick<Workshop, "spools">, l: LabelRec): boolean {
  const t = l.record.target;
  if (t?.kind !== "spool") return false;
  const s = ws.spools.find((x) => x.record.id === t.id);
  return !s || !!s.record.emptied;
}

/** Labels that used to be on this thing. */
export const formerLabels = (labels: LabelRec[], t: LabelTarget) => labels.filter((l) => !isChipLabel(l) && l.record.was?.some((w) => sameTarget(w.target, t)));

/** Notes that labels were printed, with the address their QR codes carry. */
/** The words a label carries (name · second line), kept with each print so a rename can be spotted. */
export const faceText = (f: LabelFace) => [f.title, f.sub && f.sub.trim().toLowerCase() !== f.title.trim().toLowerCase() ? f.sub : undefined].filter(Boolean).join(" · ");

/** What a label said when it was last printed, if SpoolBook kept it. */
export const printedText = (l: LabelRecord) => [...(l.printed ?? [])].reverse().find((p) => p.text !== undefined)?.text;

export async function markPrinted(labels: LabelRec[], codes: string[], address: string, layout: string, variantOf?: string, sheet?: string, texts?: Record<string, string>, profile?: string): Promise<void> {
  const at = new Date().toISOString();
  for (const code of new Set(codes)) {
    const l = labels.find((x) => x.record.id === code);
    if (!l) continue;
    const record: LabelRecord = { ...l.record, printed: [...(l.record.printed ?? []), { at, address, layout, ...(variantOf ? { variant_of: variantOf } : {}), ...(sheet ? { sheet } : {}), ...(texts?.[code] !== undefined ? { text: texts[code] } : {}), ...(profile ? { profile } : {}) }] };
    await api.saveRecord("label", record, l.path, l.version);
  }
}

/** A sheet as shown: a saved one, or an older printing gathered from the labels' print history. */
export interface Sheet extends LabelSheet {
  /** Gathered from print history, not saved as a sheet yet. */
  legacy?: boolean;
  /** The address its links last carried, and when. */
  address?: string;
  printedAt?: string;
}

/** Every sheet, newest first: the saved ones, then older printings not in any of them. */
export function allSheets(ws: Pick<Workshop, "labels" | "labelSettings">): Sheet[] {
  const saved: Sheet[] = (ws.labelSettings?.record.sheets ?? []).map((s) => ({ ...s }));
  const inSaved = new Set(saved.flatMap((s) => s.codes));
  const by = new Map<string, Sheet>();
  for (const l of ws.labels) {
    for (const p of l.record.printed ?? []) {
      if (p.sheet) {
        const s = saved.find((x) => x.id === p.sheet);
        if (s && (!s.address || p.at > (s.printedAt ?? ""))) Object.assign(s, { address: p.address, printedAt: p.at });
        continue;
      }
      if (inSaved.has(l.record.id)) continue;
      const s = by.get(p.at) ?? { id: `printed-${p.at}`, created: p.at, codes: [], variants: [{ id: "v1", layout: p.layout, skip: 0, printed: [p.at] }], legacy: true, address: p.address };
      if (!s.codes.includes(l.record.id)) s.codes.push(l.record.id);
      by.set(p.at, s);
    }
  }
  return [...saved.filter((s) => !s.hidden), ...by.values()].sort((a, b) => b.created.localeCompare(a.created));
}

/** Saves a sheet (adding it if new). Older printings become saved sheets the first time they're changed. */
export async function saveSheet(ws: Pick<Workshop, "labelSettings">, sheet: LabelSheet): Promise<string> {
  const clean: LabelSheet = { id: sheet.id.replace(/^printed-/, "s-"), ...(sheet.name ? { name: sheet.name } : {}), created: sheet.created, codes: sheet.codes, variants: sheet.variants, ...(sheet.hidden ? { hidden: true } : {}) };
  await saveLabelSettings(ws, (cur) => {
    const list = cur.sheets ?? [];
    return { sheets: list.some((s) => s.id === clean.id) ? list.map((s) => (s.id === clean.id ? clean : s)) : [clean, ...list] };
  });
  return clean.id;
}

export async function removeSheet(ws: Pick<Workshop, "labelSettings">, id: string): Promise<void> {
  await saveLabelSettings(ws, (cur) => ({ sheets: (cur.sheets ?? []).filter((s) => s.id !== id) }));
}

export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Things that could use a label and don't have one: printers, their slots, places, spools. */
export function unlabeled(ws: Workshop): { printers: LabelTarget[]; slots: LabelTarget[]; places: LabelTarget[]; spools: LabelTarget[] } {
  const free = (t: LabelTarget) => !labelOf(ws.labels, t);
  const printers = ws.companions.map((c) => ({ kind: "companion" as const, id: c.record.id })).filter(free);
  const slots = ws.companions.flatMap((c) => feedSlots(c.record).map((x) => ({ kind: "slot" as const, id: c.record.id, feed: x.feed.id, slot: x.slot }))).filter(free);
  const places = ws.places.map((p) => ({ kind: "place" as const, id: p.record.id })).filter(free);
  const spools = ws.spools.filter((s) => !s.record.emptied).map((s) => ({ kind: "spool" as const, id: s.record.id })).filter(free);
  return { printers, slots, places, spools };
}

/**
 * Deletes label codes (scanning them then finds nothing). Codes stuck on
 * something are only deleted when `linked` is true.
 */
export async function deleteLabels(labels: LabelRec[], codes: string[], linked: boolean): Promise<number> {
  let n = 0;
  for (const l of labels) {
    if (!codes.includes(l.record.id) || (l.record.target && !linked)) continue;
    await api.deleteRecord(l.path, l.version);
    n++;
  }
  return n;
}

/** The address printed in label links. Defaults to a ZeroConf name from the library's name. */
export function labelAddress(ws: Pick<Workshop, "labelSettings" | "status">): string {
  const set = ws.labelSettings?.record.address?.trim();
  if (set) return set;
  return `${slugify(ws.status?.library?.name ?? "") || "spoolbook"}.local`;
}

export async function saveLabelSettings(_ws: Pick<Workshop, "labelSettings">, patch: Partial<LabelSettings> | ((s: LabelSettings) => Partial<LabelSettings>)): Promise<void> {
  // Always build on the saved copy, so quick changes in a row don't trip over each other.
  const s = (await api.listRecords<LabelSettings>("setting")).records.find((r) => r.record.id === "labels");
  const base: LabelSettings = { ...(s?.record ?? {}), id: "labels" };
  await api.saveRecord("setting", { ...base, ...(typeof patch === "function" ? patch(base) : patch), id: "labels" }, s?.path, s?.version);
}

/**
 * The link in a label's QR. Upper case so the QR can use its compact
 * alphanumeric mode (host names and our paths don't care about case).
 */
export const labelUrl = (address: string, code: string) => `https://${address}/l/${code}`.toUpperCase();

// ---- reading scans ----------------------------------------------------------

export type Scan = { kind: "label"; code: string } | { kind: "sensor"; id: string } | { kind: "gtin"; gtin: string } | { kind: "unknown"; text: string };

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
      if (c.packages?.some((p) => p.gtin && gtinKey(p.gtin) === key)) return { r, color: c };
      if (!store && c.retail?.some((x) => gtinKey(x.sku) === key)) store = { r, color: c };
    }
  }
  return store;
}

/**
 * A barcode in the catalog, or one you taught SpoolBook (kept on the color in
 * your list, so every computer knows it).
 */
export function findBarcode(ws: Pick<Workshop, "loaded" | "stash" | "reagentById">, gtin: string): { r: ResolvedReagent; color: string; hex?: string; taught?: boolean } | null {
  const hit = findByGtin(ws.loaded?.reagents ?? [], gtin);
  if (hit) return { r: hit.r, color: hit.color.name, hex: hit.color.hex };
  const key = gtinKey(gtin);
  for (const st of ws.stash) {
    for (const c of st.record.colors) {
      if (!c.gtins?.some((g) => gtinKey(g) === key)) continue;
      const r = ws.reagentById.get(st.record.reagent_id);
      if (r) return { r, color: c.name, hex: c.hex, taught: true };
    }
  }
  return null;
}

/** What a maker's printed label says, picked out of its text. */
export interface LabelText {
  sku?: string;
  sn?: string;
  color?: string;
  material?: string;
  weight_g?: number;
  diameter?: number;
  temps?: [number, number];
}

/**
 * Picks the useful parts out of a label's text lines, e.g. Anycubic's spool
 * sticker "SKU : AHPLCY-107 / Color : Cyan / S/N : A14 26010 3165".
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
  out.sku = skuTok(sku) ?? lines.map((l) => l.trim()).find((l) => /^[A-Z]{3,}[A-Z0-9]*-\d{2,}$/.test(l));
  const sn = after(/\b(?:S\/?N|Serial(?:\s*No\.?)?)\b\s*[:：]?\s*(.*)$/i);
  if (sn) out.sn = sn.replace(/\s+/g, "").match(/[A-Z0-9-]{6,}/i)?.[0];
  const color = after(/^\s*Colou?r\b\s*[:：]?\s*(.*)$/i);
  if (color && /^[A-Za-z][A-Za-z \-]{1,30}$/.test(color)) out.color = color.trim();
  out.material = all.match(/\b(PLA\+?|PETG|ABS|ASA|TPU|PCTG|PA6?|PA12|PC|PVA|HIPS)\b/)?.[1];
  const w = all.match(/(\d+(?:[.,]\d+)?)\s*(kg|g)\b/i);
  if (w) out.weight_g = Math.round(parseFloat(w[1].replace(",", ".")) * (w[2].toLowerCase() === "kg" ? 1000 : 1));
  const d = all.match(/\b(1\.75|2\.85|3\.0?0?)\s*(?:±\s*[\d.]+\s*)?mm/);
  if (d) out.diameter = parseFloat(d[1]);
  const t = all.match(/(\d{3})\s*[-–~]\s*(\d{3})\s*°?\s*C\b/);
  if (t) out.temps = [Number(t[1]), Number(t[2])];
  return out;
}

// ---- what a label shows -----------------------------------------------------

export interface LabelFace {
  code: string;
  title: string;
  sub?: string;
  details?: string;
  hex?: string;
  /** Where the thing is now (a location or printer), for templates that show it. */
  location?: string;
  /** More facts for template fields: brand, material, color, dates… (see labelTemplates FIELD_NAME). */
  values?: Record<string, string>;
  /** What it's on, to pick that kind's template: spool, printer (companion), slot, place, item, or blank. */
  kind?: LabelKind;
}

export type LabelKind = LabelTarget["kind"] | "blank";
export const kindOf = (t?: LabelTarget): LabelKind => t?.kind ?? "blank";

/** Words for the thing a label is stuck on: "SUNLU PETG" / "Black #2" / "245 °C · bed 70 °C". */
export function describeTarget(ws: Workshop, t?: LabelTarget): { title: string; sub?: string; details?: string; hex?: string; location?: string; values?: Record<string, string> } {
  if (!t) return { title: "Not linked yet" };
  if (t.kind === "spool") {
    const s = ws.spools.find((x) => x.record.id === t.id)?.record;
    if (!s) return { title: "A spool that's gone" };
    const r = ws.reagentById.get(s.reagent_id)?.reagent;
    const no = spoolNo(s);
    const temps = r?.nozzle_temp ? `${r.nozzle_temp.recommended ?? r.nozzle_temp.min ?? ""} °C` : "";
    const bed = r?.bed_temp ? r.bed_temp.default ?? Object.values(r.bed_temp).find((v) => typeof v === "number") : undefined;
    return {
      title: r ? `${r.brand} ${r.name}` : s.reagent_id,
      sub: `${s.color}${no ? ` #${no}` : ""}`,
      details: [temps, bed ? `bed ${bed} °C` : ""].filter(Boolean).join(" · ") || undefined,
      hex: spoolHex(ws.stash, s),
      location: s.location?.place
        ? ws.places.find((p) => p.record.id === s.location?.place)?.record.name
        : s.location?.companion
          ? ws.companions.find((c) => c.record.id === s.location?.companion)?.record.nickname
          : undefined,
      values: Object.fromEntries(
        Object.entries({
          name: `${r ? `${r.brand} ${r.name}` : s.reagent_id} ${s.color}${no ? ` #${no}` : ""}`,
          brand: r?.brand,
          line: r?.name,
          material: r?.material ?? r?.family,
          color: s.color,
          nozzle: temps,
          bed: bed ? `${bed} °C` : "",
          weight: s.weight_g ? `${s.weight_g} g` : "",
          store: s.store,
          lot: s.lot,
          purchased: s.purchased?.slice(0, 10),
          opened: s.opened?.slice(0, 10),
          added: s.added?.slice(0, 10),
          dried: s.dried?.slice(0, 10),
        }).filter((e): e is [string, string] => !!e[1]),
      ),
    };
  }
  if (t.kind === "place") {
    const p = ws.places.find((x) => x.record.id === t.id)?.record;
    if (!p) return { title: "A location that's gone" };
    const sensorShort = p.sensor ? sensorLast4(p.sensor.id) : null;
    const sensorText = p.sensor ? `Sensor: ${p.sensor.name}${sensorShort ? ` (${sensorShort})` : ""}` : undefined;
    const details = [p.slots ? `${p.slots} slots` : undefined, sensorText].filter(Boolean).join(" · ") || undefined;
    return {
      title: p.name,
      sub: kindLabel(p.kind),
      details,
      location: p.in ? ws.places.find((x) => x.record.id === p.in)?.record.name : undefined,
      values: { name: p.name, kind: kindLabel(p.kind), ...(sensorText ? { sensor: sensorText } : {}) },
    };
  }
  const c = ws.companions.find((x) => x.record.id === t.id)?.record;
  if (!c) return { title: "A printer that's gone" };
  if (t.kind === "slot") {
    const slot = slotLabel(c, t.feed, t.slot) || "Spool holder";
    return { title: c.nickname, sub: slot, values: { name: `${c.nickname}, ${slot}`, kind: "Printer slot" } };
  }
  // A printer still named after its model shows the name once.
  const same = !c.model || c.nickname.trim().toLowerCase() === c.model.trim().toLowerCase();
  return { title: c.nickname, sub: same ? undefined : c.model, values: { name: c.nickname, kind: c.model ?? "Printer" } };
}

export function faceOf(ws: Workshop, l: LabelRecord): LabelFace {
  return { code: showCode(l.id), kind: kindOf(l.target), ...describeTarget(ws, l.target) };
}

// ---- layouts ----------------------------------------------------------------

export interface Layout {
  id: string;
  name: string;
  group: "Sticker sheets" | "Label printers" | "Your stocks";
  /** Page size, mm. */
  page: { w: number; h: number };
  label: { w: number; h: number };
  cols: number;
  rows: number;
  /** Top-left of the first label, and the distance from one label to the next, mm. */
  left: number;
  top: number;
  pitchX: number;
  pitchY: number;
  round?: boolean;
  note?: string;
  /** The maker doesn't publish margins and spacing; these are a best guess to check with a test page. */
  estimated?: boolean;
  /** Other product numbers sold on the same sheet (the maker's "template compatibility" list), for search. */
  aliases?: string[];
  /** Rounded corners on square stickers, mm (drawn in test pages only). */
  corner?: number;
  /** The built-in template this stock prints with unless you pick another. */
  template?: string;
}

/** Expands "Presta 36485-36489" style ranges into single numbers. */
const nums = (...list: string[]): string[] =>
  list.flatMap((x) => {
    const m = /^(.*?)(\d+)-(\d+)$/.exec(x);
    if (!m) return [x];
    const out: string[] = [];
    for (let n = Number(m[2]); n <= Number(m[3]); n++) out.push(`${m[1]}${n}`);
    return out;
  });

/** Does a stock match what someone typed (its name, number, or any number it's also sold as)? */
export function layoutMatches(l: Layout, q: string): boolean {
  const t = q.trim().toLowerCase().replace(/^0+(?=\d)/, "");
  if (!t) return true;
  const hay = [l.name, l.id, ...(l.aliases ?? [])].map((x) => x.toLowerCase());
  return t.split(/\s+/).every((w) => hay.some((h) => h.includes(w) || h.replace(/(^|\s)0+(?=\d)/g, "$1").includes(w)));
}

/** Per-sheet fine tuning, mm: shift everything, and stretch the spacing between labels. */
export interface LayoutNudge {
  dx: number;
  dy: number;
  dpx: number;
  dpy: number;
}
export const NO_NUDGE: LayoutNudge = { dx: 0, dy: 0, dpx: 0, dpy: 0 };

/** A layout with the saved nudge for it applied. */
export function nudged(layout: Layout, n?: Partial<LayoutNudge>): Layout {
  if (!n || layout.cols * layout.rows <= 1) return layout;
  return {
    ...layout,
    left: layout.left + (n.dx ?? 0),
    top: layout.top + (n.dy ?? 0),
    pitchX: layout.pitchX + (n.dpx ?? 0),
    pitchY: layout.pitchY + (n.dpy ?? 0),
  };
}

/**
 * A paper printer's own correction, kept apart from the sheets: most office
 * printers stretch or shrink the page a little across or down, the same on
 * every sheet. Saved in the library (settings/labels.json "paper_printers"),
 * so every computer printing to that printer uses the same fix.
 */
export interface PaperPrinter {
  id: string;
  /** What people call it, e.g. "Office Brother laser". */
  name: string;
  /** The system's name for the printer, to tell which one to pick in the print dialog. */
  queue?: string;
  /** Correction, percent: 100 is none; 101.2 spreads everything 1.2% wider. */
  across: number;
  down: number;
  /** Shift everything, mm (right and down are positive). */
  dx: number;
  dy: number;
  note?: string;
}

export const AS_DESIGNED = "";

export const paperPrinters = (ws: Pick<Workshop, "labelSettings">): PaperPrinter[] =>
  ((ws.labelSettings?.record.paper_printers as PaperPrinter[] | undefined) ?? []).filter((p) => p && p.id);

const PRINTER_KEY = "spoolbook.labels.paperPrinter";
/** The profile this computer used last ("" = as designed). */
export function lastPaperPrinter(ws: Pick<Workshop, "labelSettings">): string {
  let id = "";
  try {
    id = localStorage.getItem(PRINTER_KEY) ?? "";
  } catch {
    /* private window */
  }
  return paperPrinters(ws).some((p) => p.id === id) ? id : AS_DESIGNED;
}
export function rememberPaperPrinter(id: string) {
  try {
    localStorage.setItem(PRINTER_KEY, id);
  } catch {
    /* private window */
  }
}

export async function savePaperPrinters(ws: Pick<Workshop, "labelSettings">, fn: (list: PaperPrinter[]) => PaperPrinter[]): Promise<void> {
  await saveLabelSettings(ws, (cur) => ({ paper_printers: fn(((cur.paper_printers as PaperPrinter[] | undefined) ?? []).filter((p) => p && p.id)) }));
}

/**
 * A layout as a printer needs to be told it, so it comes out as designed:
 * positions and sizes scaled from the page's top-left corner, then shifted.
 * The stock itself never changes.
 */
export function corrected(layout: Layout, p?: PaperPrinter | null): Layout {
  if (!p) return layout;
  const a = (p.across || 100) / 100;
  const d = (p.down || 100) / 100;
  if (a === 1 && d === 1 && !p.dx && !p.dy) return layout;
  return {
    ...layout,
    left: layout.left * a + (p.dx ?? 0),
    top: layout.top * d + (p.dy ?? 0),
    pitchX: layout.pitchX * a,
    pitchY: layout.pitchY * d,
    label: { w: layout.label.w * a, h: layout.label.h * d },
  };
}

/**
 * The across (or down) correction that fixes a measured drift: the last
 * column printed `off` mm from where it belongs (left/up is negative),
 * measured against the first column `span` mm away.
 */
export function correctionFor(current: number, off: number, span: number): number {
  if (!span) return current;
  // What actually printed is (1 + off/span) times what we asked for.
  return Math.round(((current || 100) / (1 + off / span)) * 100) / 100;
}

const IN = 25.4;
const LETTER = { w: 8.5 * IN, h: 11 * IN };
const A4 = { w: 210, h: 297 };
const single = (id: string, name: string, w: number, h: number, note?: string): Layout => ({
  id,
  name,
  group: "Label printers",
  page: { w, h },
  label: { w, h },
  cols: 1,
  rows: 1,
  left: 0,
  top: 0,
  pitchX: w,
  pitchY: h,
  note,
});

/** Sheet measurements are the makers' published sizes; print a test page on plain paper first. */
export const LAYOUTS: Layout[] = [
  {
    id: "avery-5167",
    name: "Avery 5167 · 1¾ × ½ in, 80 per sheet (compact)",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 1.75 * IN, h: 0.5 * IN },
    cols: 4,
    rows: 20,
    left: 0.3 * IN,
    top: 0.5 * IN,
    // Checked against Avery's 5167 template PDF (Dec 7): columns are 2.05 in apart.
    pitchX: 2.05 * IN,
    pitchY: 0.5 * IN,
    aliases: nums("15667", "18167", "18667", "22892", "48267", "48467", "48867", "5139", "5267", "5667", "5967", "64507", "8167", "8667", "8867", "8927", "95667", "Presta 36445-36449", "Presta 36504-36508", "Presta 36544-36548", "Presta 94203"),
  },
  {
    id: "avery-5163",
    name: "Avery 5163 · 2 × 4 in, 10 per sheet (shelf labels, full details)",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 4 * IN, h: 2 * IN },
    cols: 2,
    rows: 5,
    left: 0.15625 * IN,
    top: 0.5 * IN,
    pitchX: 4.1875 * IN,
    pitchY: 2 * IN,
  },
  {
    id: "avery-5160",
    name: "Avery 5160 · 2⅝ × 1 in, 30 per sheet",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 2.625 * IN, h: 1 * IN },
    cols: 3,
    rows: 10,
    left: 0.1875 * IN,
    top: 0.5 * IN,
    pitchX: 2.75 * IN,
    pitchY: 1 * IN,
    aliases: nums("15509", "15660", "15700", "15960", "16460", "16790", "18160", "18260", "18660", "22837", "28660", "38260", "45160", "48160", "48460", "48860", "48960", "5136", "5260", "55160", "5520", "55360", "5620", "5630", "5660", "58160", "58660", "5960", "6240", "6521", "6525", "6526", "6585", "80509", "8160", "8215", "8250", "8460", "85560", "8620", "8660", "88560", "8860", "8920", "95520", "95915", "Presta 94200", "Presta 97180"),
  },
  {
    // Avery Presta 94102: ¾ in squares, 8 × 10 on a 1 in grid, ⅜ in from the left and ⅝ in from the top (Avery's template PDF, Dec 7).
    id: "avery-94102",
    name: "Avery Presta 94102 · ¾ in square, 80 per sheet (QR and code only)",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 0.75 * IN, h: 0.75 * IN },
    cols: 8,
    rows: 10,
    left: 0.375 * IN,
    top: 0.625 * IN,
    pitchX: 1 * IN,
    pitchY: 1 * IN,
  },
  {
    // Avery Presta 94066: 1 in circles, 7 × 9; columns 1 1/12 in apart and rows 1⅛ in, ½ in margins (Avery's template PDF, Dec 7).
    // (94500 is the 48-per-sheet 5224 sheet.)
    id: "avery-94066",
    name: "Avery Presta 94066 · 1 in round, 63 per sheet",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 1 * IN, h: 1 * IN },
    cols: 7,
    rows: 9,
    left: 0.5 * IN,
    top: 0.5 * IN,
    pitchX: 78 / 72 * IN,
    pitchY: 1.125 * IN,
    round: true,
  },
  {
    // Avery 5224 template, from Avery's own template PDF: 6 × 8 circles of 1 in on a 1¼ in grid, ⅝ in from the top and left.
    // The same sheet is sold as 05224, 5232 / 05232 and Presta 94500, 97203, 5656, 36485–36489, 36529–36533, 36579–36583.
    id: "avery-5224",
    name: "Avery 5224 · 1 in round, 48 per sheet (also 05224, 5232, Presta 94500)",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 1 * IN, h: 1 * IN },
    cols: 6,
    rows: 8,
    left: 0.625 * IN,
    top: 0.625 * IN,
    pitchX: 1.25 * IN,
    pitchY: 1.25 * IN,
    round: true,
    aliases: nums("05224", "05232", "5232", "Presta 36485-36489", "Presta 36529-36533", "Presta 36579-36583", "Presta 5656", "Presta 94500", "Presta 97203"),
  },
  {
    // Avery Presta 94072: ¾ in circles, 9 × 12; ⅞ in across, 0.84375 in down, ⅜ in from the left, 0.484 in from the top (Avery's template PDF, Dec 7).
    id: "avery-94072",
    name: "Avery Presta 94072 · ¾ in round, 108 per sheet (QR and code only)",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 0.75 * IN, h: 0.75 * IN },
    cols: 9,
    rows: 12,
    left: 0.375 * IN,
    top: 34.85 / 72 * IN,
    pitchX: 0.875 * IN,
    pitchY: 60.75 / 72 * IN,
    round: true,
  },
  // ---- From Avery's own template PDFs (Lundo sent them Dec 7); positions read from the PDFs' outlines. ----
  {
    id: "avery-97197",
    name: "Avery Presta 97197 · 1 in square, 48 per sheet (also 5658, 94103)",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 1 * IN, h: 1 * IN },
    cols: 6,
    rows: 8,
    left: 0.625 * IN,
    top: 0.625 * IN,
    pitchX: 1.25 * IN,
    pitchY: 1.25 * IN,
    corner: 0.8,
    aliases: nums("5658", "69993", "Presta 94103"),
  },
  {
    id: "avery-94082",
    name: "Avery Presta 94082 · 1¼ in round, 48 per sheet",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 1.25 * IN, h: 1.25 * IN },
    cols: 6,
    rows: 8,
    left: 0.34375 * IN,
    top: 0.28125 * IN,
    pitchX: 1.3125 * IN,
    pitchY: 1.3125 * IN,
    round: true,
    template: "round-details",
  },
  {
    id: "avery-94505",
    name: "Avery Presta 94505 · 1¼ in round, 30 per sheet (also 69678)",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 1.25 * IN, h: 1.25 * IN },
    cols: 5,
    rows: 6,
    left: 0.375 * IN,
    top: 0.8125 * IN,
    pitchX: 1.625 * IN,
    pitchY: 1.625 * IN,
    round: true,
    template: "round-details",
    aliases: ["69678"],
  },
  {
    id: "avery-94091",
    name: "Avery Presta 94091 · 1½ in round, 30 per sheet",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 1.5 * IN, h: 1.5 * IN },
    cols: 5,
    rows: 6,
    left: 0.25 * IN,
    top: 0.6875 * IN,
    pitchX: 1.625 * IN,
    pitchY: 1.625 * IN,
    round: true,
    template: "round-details",
  },
  {
    id: "avery-94506",
    name: "Avery Presta 94506 · 1½ in round, 20 per sheet (also 5228, 8293)",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 1.5 * IN, h: 1.5 * IN },
    cols: 4,
    rows: 5,
    left: 0.5 * IN,
    top: 0.75 * IN,
    pitchX: 2 * IN,
    pitchY: 2 * IN,
    round: true,
    template: "round-details",
    aliases: nums("05228", "5228", "8293", "8324", "Presta 36490-36494", "Presta 36534-36538", "Presta 36584-36588"),
  },
  {
    id: "avery-22805",
    name: "Avery 22805 · 1½ in square, 24 per sheet",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 1.5 * IN, h: 1.5 * IN },
    cols: 4,
    rows: 6,
    left: 56.15 / 72 * IN,
    top: 0.5 * IN,
    pitchX: 130.55 / 72 * IN,
    pitchY: 1.7 * IN,
    template: "square-lines",
  },
  {
    id: "avery-94106",
    name: "Avery Presta 94106 · 1½ in square, 20 per sheet",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 1.5 * IN, h: 1.5 * IN },
    cols: 4,
    rows: 5,
    left: 0.5 * IN,
    top: 0.625 * IN,
    pitchX: 2 * IN,
    pitchY: 148.5 / 72 * IN,
    corner: 0.8,
    template: "square-lines",
  },
  {
    id: "avery-22806",
    name: "Avery 22806 · 2 in square, 12 per sheet (also 22816, 5908, 94107)",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 2 * IN, h: 2 * IN },
    cols: 3,
    rows: 4,
    left: 0.625 * IN,
    top: 0.625 * IN,
    pitchX: 2.625 * IN,
    pitchY: 186 / 72 * IN,
    template: "square-full",
    aliases: nums("22565", "22816", "22853", "22921", "22960", "5908", "64503", "64510", "80510", "Presta 36475-36479", "Presta 94107", "Presta 97198"),
  },
  {
    id: "avery-22807",
    name: "Avery 22807 · 2 in round, 12 per sheet (also 22817, 5907, 94501)",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 2 * IN, h: 2 * IN },
    cols: 3,
    rows: 4,
    left: 0.625 * IN,
    top: 0.625 * IN,
    pitchX: 2.625 * IN,
    pitchY: 186 / 72 * IN,
    round: true,
    template: "round-full",
    aliases: nums("22205", "22612", "22817", "22825", "22877", "22921", "22923", "22933", "40105", "41464", "41494", "5657", "5907", "64502", "80510", "92807", "Presta 36495-36498", "Presta 94501", "Presta 97217"),
  },
  {
    id: "avery-5366",
    name: "Avery 5366 · 3⁷⁄₁₆ × ⅔ in, 30 per sheet (file-folder strips: shelves, bins, dry boxes)",
    group: "Sticker sheets",
    page: LETTER,
    label: { w: 247.54 / 72 * IN, h: 47.95 / 72 * IN },
    cols: 2,
    rows: 15,
    left: 38.2 / 72 * IN,
    top: 0.5 * IN,
    pitchX: 4 * IN,
    pitchY: 47.95 / 72 * IN,
    aliases: nums("45366", "48266", "48366", "5029", "5566", "6505", "75366", "8066", "8366", "8478", "8593", "Presta 94210"),
  },
  {
    id: "avery-l7651",
    name: "Avery L7651 (A4) · 38.1 × 21.2 mm, 65 per sheet",
    group: "Sticker sheets",
    page: A4,
    label: { w: 38.1, h: 21.2 },
    cols: 5,
    rows: 13,
    left: 4.75,
    top: 10.7,
    pitchX: 40.6,
    pitchY: 21.2,
  },
  {
    id: "avery-l7160",
    name: "Avery L7160 (A4) · 63.5 × 38.1 mm, 21 per sheet",
    group: "Sticker sheets",
    page: A4,
    label: { w: 63.5, h: 38.1 },
    cols: 3,
    rows: 7,
    left: 7.25,
    top: 15.15,
    pitchX: 66,
    pitchY: 38.1,
  },
  single("tape-12", "12 mm tape · 12 × 30 mm (Brother, Niimbot)", 30, 12),
  single("tape-29", "29 mm square (Brother DK-22210)", 29, 29),
  { ...single("brother-dk1218", "Brother DK-1218 · 24 mm round (about 1 in), die-cut roll", 24, 24, "Direct thermal: darkens in a filament dryer."), round: true },
  single("brother-dk1221", "Brother DK-1221 · 23 mm square, die-cut roll", 23, 23, "Direct thermal: darkens in a filament dryer."),
  single("tape-62", "62 × 29 mm (Brother DK-22205)", 62, 29),
  single("dymo-30332", "Dymo 30332 · 1 × 1 in", IN, IN),
  single("dymo-30336", "Dymo 30336 · 2⅛ × 1 in", 2.125 * IN, IN),
  single("niimbot-40x30", "40 × 30 mm (Niimbot B1, Phomemo)", 40, 30),
];
/** Your own stocks (settings/labels.json "stocks"): page and grid set by hand, for sheets we don't list or got wrong. */
let customLayouts: Layout[] = [];
export function setCustomLayouts(list: Layout[] | undefined) {
  customLayouts = (list ?? []).filter((l) => l && l.id && l.page && l.label).map((l) => ({ ...l, group: LAYOUTS.find((b) => b.id === l.id)?.group ?? ("Your stocks" as const) }));
}
/** Stocks by group for a picker, leaving out empty groups. */
export const layoutGroups = (except?: string): [string, Layout[]][] =>
  (["Your stocks", "Sticker sheets", "Label printers"] as const)
    .map((g): [string, Layout[]] => [g, allLayouts().filter((l) => l.group === g && l.id !== except)])
    .filter(([, list]) => list.length > 0);
/** Every stock: yours first (one with a built-in's id replaces it), then the built-in ones. */
export const allLayouts = (): Layout[] => [...customLayouts, ...LAYOUTS.filter((l) => !customLayouts.some((c) => c.id === l.id))];
export const isCustomLayout = (id: string) => customLayouts.some((c) => c.id === id);
export const layoutById = (id?: string) => allLayouts().find((l) => l.id === id) ?? LAYOUTS[0];

// ---- drawing ----------------------------------------------------------------

/** The QR's dark modules for a link, as a square grid. */
export function qrModules(text: string): boolean[][] {
  const alnum = /^[0-9A-Z $%*+\-./:]+$/.test(text);
  const qr = qrcode(0, "M");
  qr.addData(text, alnum ? "Alphanumeric" : "Byte");
  qr.make();
  const n = qr.getModuleCount();
  return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => qr.isDark(r, c)));
}

/** A QR as an SVG path, for showing on screen. */
export function qrSvgPath(text: string): { d: string; n: number } {
  const m = qrModules(text);
  let d = "";
  m.forEach((row, y) => row.forEach((on, x) => on && (d += `M${x} ${y}h1v1h-1z`)));
  return { d, n: m.length };
}

/**
 * Lays out labels as a PDF: sheets for sticker paper, one page per label for
 * label printers. `skip` leaves the first N spots empty, for part-used sheets.
 */
export async function labelsPdf(faces: (LabelFace | null)[], layout: Layout, address: string, skip = 0, templateOrPick?: LabelTemplate | ((f: LabelFace) => LabelTemplate | undefined), library?: string): Promise<Uint8Array> {
  const { jsPDF } = await import("jspdf");
  const pw = layout.page.w;
  const ph = layout.page.h;
  const doc = new jsPDF({ unit: "mm", format: [pw, ph], orientation: pw > ph ? "landscape" : "portrait" });
  // Ask PDF viewers to print at actual size, not "fit to page" (which shrinks the sheet and makes labels drift).
  doc.viewerPreferences({ PrintScaling: "None" });
  const per = layout.cols * layout.rows;
  let spot = layout.cols * layout.rows > 1 ? Math.min(skip, per - 1) : 0;
  faces.forEach((f, i) => {
    if (i > 0 && spot % per === 0) doc.addPage([pw, ph], pw > ph ? "landscape" : "portrait");
    const k = spot % per;
    const x = layout.left + (k % layout.cols) * layout.pitchX;
    const y = layout.top + Math.floor(k / layout.cols) * layout.pitchY;
    if (!f) {
      spot++; // left empty: reprinting only some labels keeps the others' places
      return;
    }
    const template = typeof templateOrPick === "function" ? templateOrPick(f) : templateOrPick;
    if (template && template.id !== AUTO_TEMPLATE) drawTemplate(doc, f, template, x, y, layout.label.w, layout.label.h, address, library);
    else if (layout.round) drawRound(doc, f, x, y, Math.min(layout.label.w, layout.label.h), address);
    else drawLabel(doc, f, x, y, layout.label.w, layout.label.h, address);
    spot++;
  });
  return new Uint8Array(doc.output("arraybuffer"));
}

/**
 * An alignment test: every label's outline and its number, for printing on
 * plain paper and holding against a sheet of labels up to the light.
 */
export async function testPagePdf(layout: Layout, profile?: PaperPrinter | null): Promise<Uint8Array> {
  const ra = (profile?.across || 100) / 100;
  const { jsPDF } = await import("jspdf");
  const pw = layout.page.w;
  const ph = layout.page.h;
  const doc = new jsPDF({ unit: "mm", format: [pw, ph], orientation: pw > ph ? "landscape" : "portrait" });
  // Ask PDF viewers to print at actual size, not "fit to page" (which shrinks the sheet and makes labels drift).
  doc.viewerPreferences({ PrintScaling: "None" });
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.2);
  doc.setTextColor(0, 0, 0);
  doc.setFont("helvetica", "normal");
  const { w, h } = layout.label;
  for (let k = 0; k < layout.cols * layout.rows; k++) {
    const x = layout.left + (k % layout.cols) * layout.pitchX;
    const y = layout.top + Math.floor(k / layout.cols) * layout.pitchY;
    if (layout.round) doc.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, "S");
    else doc.rect(x, y, w, h, "S");
    // A cross at the centre shows which way and how far a label is off.
    const c = Math.min(w, h) * 0.15;
    doc.line(x + w / 2 - c, y + h / 2, x + w / 2 + c, y + h / 2);
    doc.line(x + w / 2, y + h / 2 - c, x + w / 2, y + h / 2 + c);
    doc.setFontSize(Math.max(4, Math.min(7, h * 0.25)));
    doc.text(String(k + 1), x + 0.8, y + 0.8, { baseline: "top" });
  }
  // Scale check: a 100 mm ruler along the top. If it doesn't measure 100 mm, the printer scaled the page
  // (labels then drift more the further they are from the corner): print at 100% / Actual size.
  const rx = Math.max(6, (pw - 100) / 2);
  const ry = Math.max(3, Math.min(layout.top - 3, 6));
  doc.setLineWidth(0.15);
  doc.line(rx, ry, rx + 100 * ra, ry);
  for (let mm = 0; mm <= 100; mm++) doc.line(rx + mm * ra, ry, rx + mm * ra, ry - (mm % 10 === 0 ? 2.2 : mm % 5 === 0 ? 1.5 : 0.8));
  doc.setFontSize(5);
  for (let cm = 0; cm <= 10; cm++) doc.text(String(cm * 10), rx + cm * 10 * ra, ry + 0.6, { align: "center", baseline: "top" });
  doc.setFontSize(6);
  doc.text(profile ? `With "${profile.name}" this line should measure exactly 100 mm. If not, change its Across %.` : "This line should measure exactly 100 mm. Shorter or longer means the page was scaled.", rx + 50 * ra, ry + 3, { align: "center", baseline: "top" });
  doc.setFontSize(7);
  doc.text(`${layout.name}. Print at 100% (actual size) on plain paper, then hold it against a label sheet up to the light.`, pw / 2, ph - 3, { align: "center", maxWidth: pw - 10 });
  return new Uint8Array(doc.output("arraybuffer"));
}

export type Pdf = import("jspdf").jsPDF;

export function fit(doc: Pdf, text: string, maxW: number, size: number, min = 4): number {
  let s = size;
  doc.setFontSize(s);
  while (s > min && doc.getTextWidth(text) > maxW) doc.setFontSize((s -= 0.5));
  return s;
}

export function clip(doc: Pdf, text: string, maxW: number): string {
  if (doc.getTextWidth(text) <= maxW) return text;
  let t = text;
  while (t.length > 1 && doc.getTextWidth(`${t}…`) > maxW) t = t.slice(0, -1);
  return `${t}…`;
}

function hexRgb(hex: string): [number, number, number] | null {
  const m = hex.match(/^#?([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** How a label splits up: QR on the left with text beside it, or (on a square) the code under the QR. */
export function labelShape(w: number, h: number) {
  const pad = Math.min(1.5, h * 0.08);
  const side = Math.min(h, w) - 2 * pad;
  const besides = w - side - 2 * pad - Math.max(1, pad) >= 6;
  // On a square big enough, give up a strip at the bottom for the code.
  const under = !besides && h >= 12 ? Math.min(3.2, h * 0.17) : 0;
  const q = side - under;
  return { pad, q, qx: pad + (w - 2 * pad - q) / 2 * (besides ? 0 : 1), besides, under };
}

/**
 * How a round label splits up: the QR in the middle with the code under it,
 * both inside the circle, and (from about 7/8 in up) a ring of words around
 * the edge. Sizes in mm from the label's top-left.
 */
export function roundShape(d: number) {
  const R = d / 2;
  const ring = d >= 22 ? Math.min(3.8, d * 0.15) : 0;
  const r = R - ring - (ring ? 0.3 : 0.7);
  const codeH = Math.min(2.6, d * 0.12);
  const gap = 0.3;
  const k = gap + codeH;
  // The QR (side q) and the code under it fit in radius r: (q/2)² + ((q+k)/2)² ≤ r².
  const q = (-2 * k + Math.sqrt(4 * k * k - 8 * (k * k - 4 * r * r))) / 4;
  const qTop = R - (q + k) / 2;
  return { R, ring, q, qx: R - q / 2, qTop, codeTop: qTop + q + gap, codeH };
}

/** The words around a round label: what it's on along the top, its link along the bottom. */
export function ringWords(f: LabelFace, address: string): { top: string; bottom: string } {
  const top = [f.title, f.sub && f.sub.trim().toLowerCase() !== f.title.trim().toLowerCase() ? f.sub : undefined].filter(Boolean).join(" · ") || "SpoolBook";
  // The link as people would type it: host in lower case, the code as printed.
  return { top, bottom: `${address.toLowerCase()}/L/${f.code.toUpperCase()}` };
}

/** Text set along an arc, one letter at a time. Top: over the top, read left to right; else along the bottom, upright. */
export function arcText(doc: Pdf, text: string, cx: number, cy: number, r: number, top: boolean) {
  const widths = Array.from(text, (ch) => doc.getTextWidth(ch));
  const total = widths.reduce((a, b) => a + b, 0);
  const rad = Math.PI / 180;
  let th = top ? 90 + (total / r / rad) / 2 : 270 - (total / r / rad) / 2;
  Array.from(text).forEach((ch, i) => {
    const px = cx + r * Math.cos(th * rad);
    const py = cy - r * Math.sin(th * rad);
    doc.text(ch, px, py, { angle: top ? th - 90 : th - 270 });
    th += (top ? -1 : 1) * (widths[i] / r / rad);
  });
}

/** Shrinks the font (down to `min` pt) until text fits an arc, then shortens it. */
export function fitArc(doc: Pdf, text: string, r: number, span: number, size: number, min = 4): string {
  const len = r * span * (Math.PI / 180);
  fit(doc, text, len, size, min);
  return clip(doc, text, len);
}

function drawRound(doc: Pdf, f: LabelFace, x: number, y: number, d: number, address: string) {
  const g = roundShape(d);
  const m = qrModules(labelUrl(address, f.code));
  const cell = g.q / m.length;
  doc.setFillColor(0, 0, 0);
  m.forEach((row, r) => row.forEach((on, c) => on && doc.rect(x + g.qx + c * cell, y + g.qTop + r * cell, cell + 0.01, cell + 0.01, "F")));
  doc.setTextColor(0, 0, 0);
  doc.setFont("courier", "bold");
  const size = fit(doc, f.code, g.q * 1.1, (g.codeH * 0.95) / 0.3528, 4);
  doc.text(f.code, x + g.R, y + g.codeTop + size * 0.3528 * 0.78, { align: "center", baseline: "alphabetic" });
  if (!g.ring) return;
  const cx = x + g.R;
  const cy = y + g.R;
  const words = ringWords(f, address);
  const pt = Math.min(7, (g.ring * 0.62) / 0.3528 / 0.72);
  // Top: letters stand on a circle just outside the middle and reach toward the edge.
  doc.setFont("helvetica", "bold");
  const rTop = g.R - g.ring + 0.45;
  arcText(doc, fitArc(doc, words.top, rTop, 200, pt), cx, cy, rTop, true);
  // Bottom: letters hang from a circle near the edge, upright.
  doc.setFont("helvetica", "normal");
  const rBot = g.R - 0.95;
  arcText(doc, fitArc(doc, words.bottom, rBot, 130, pt * 0.85), cx, cy, rBot, false);
}

function drawLabel(doc: Pdf, f: LabelFace, x: number, y: number, w: number, h: number, address: string) {
  const { pad, q, qx, besides, under } = labelShape(w, h);
  const m = qrModules(labelUrl(address, f.code));
  const cell = q / m.length;
  doc.setFillColor(0, 0, 0);
  m.forEach((row, r) => row.forEach((on, c) => on && doc.rect(x + qx + c * cell, y + pad + r * cell, cell + 0.01, cell + 0.01, "F")));
  if (!besides) {
    if (!under) return; // too small for anything but the QR
    doc.setTextColor(0, 0, 0);
    doc.setFont("courier", "bold");
    const size = fit(doc, f.code, w - 2 * pad, (under * 0.95) / 0.3528, 4);
    doc.text(f.code, x + w / 2, y + pad + q + (size * 0.3528) * 0.85, { align: "center", baseline: "alphabetic" });
    return;
  }

  const tx = x + pad + q + Math.max(1, pad);
  const tw = x + w - pad - tx;
  doc.setTextColor(0, 0, 0);
  const lines = h < 16 ? 1 : h < 24 ? 3 : 4;
  // Code along the bottom, monospaced so it's easy to type in.
  doc.setFont("courier", "bold");
  if (lines === 1) {
    const codeSize = fit(doc, f.code, tw, Math.min(16, (h * 0.5) / 0.3528), 4);
    doc.text(f.code, tx, y + h / 2 + (codeSize * 0.3528) / 2.8, { baseline: "alphabetic" });
    return;
  }
  const codeSize = fit(doc, f.code, tw, Math.min(12, h * 0.42), 4);
  doc.text(f.code, tx, y + h - pad - 0.3);
  doc.setFont("helvetica", "bold");
  const top = y + pad;
  const lh = (h - 2 * pad - codeSize * 0.3528) / (lines - 0.2);
  const titleSize = Math.min(9, lh / 0.3528 / 1.15);
  fit(doc, f.title, tw, titleSize, 4);
  doc.text(clip(doc, f.title, tw), tx, top + lh * 0.8);
  doc.setFont("helvetica", "normal");
  if (f.sub) {
    let sx = tx;
    const rgb = f.hex ? hexRgb(f.hex) : null;
    const sw = lh * 0.6;
    if (rgb && lines >= 3) {
      doc.setFillColor(rgb[0], rgb[1], rgb[2]);
      doc.setDrawColor(120, 120, 120);
      doc.setLineWidth(0.1);
      doc.rect(sx, top + lh * 1.8 - sw * 0.9, sw, sw, "FD");
      sx += sw + 0.8;
    }
    fit(doc, f.sub, tx + tw - sx, titleSize, 4);
    doc.text(clip(doc, f.sub, tx + tw - sx), sx, top + lh * 1.8);
  }
  if (f.details && lines >= 4) {
    fit(doc, f.details, tw, titleSize * 0.85, 4);
    doc.text(clip(doc, f.details, tw), tx, top + lh * 2.8);
  }
}
