// Label templates: which fields go where on a label. Every field is the same
// kind of thing: a box (or, on round labels, a line along the top or bottom
// edge) that shows one piece of information. Built-in templates ship with
// SpoolBook; changing one keeps your version in the library, with a way back.
import { allLayouts, arcText, type LabelKind, clip, fit, fitArc, labelShape, labelUrl, layoutById, qrModules, roundShape, ringWords, type LabelFace, type Layout, type Pdf } from "./labels";
import type { Workshop } from "./workshop";

/** "Automatic": SpoolBook's own layout for each stock (no fixed positions). */
export const AUTO_TEMPLATE = "auto";

export type FieldKind =
  | "qr"
  | "code"
  | "link"
  | "name"
  | "kind"
  | "what"
  | "title"
  | "brand"
  | "line"
  | "material"
  | "color"
  | "sub"
  | "details"
  | "nozzle"
  | "bed"
  | "weight"
  | "location"
  | "library"
  | "store"
  | "lot"
  | "purchased"
  | "opened"
  | "added"
  | "dried"
  | "printed"
  | "text";

/** What each field can show, in the order the picker lists them. */
export const FIELD_NAME: Record<FieldKind, string> = {
  qr: "QR code",
  code: "Code (K7Q2MX)",
  link: "Link",
  name: "Name (of what it's on: spool, dryer, shelf, printer)",
  kind: "Kind of thing (Dry box, Shelf, printer model)",
  what: "Filament · color",
  title: "Main line (filament, or the location's or printer's name)",
  brand: "Brand",
  line: "Filament name",
  material: "Material",
  color: "Color",
  sub: "Second line (color and number, kind, or model)",
  details: "Temperatures",
  nozzle: "Nozzle temperature",
  bed: "Bed temperature",
  weight: "Weight",
  location: "Where it is",
  library: "Library name",
  store: "Store",
  lot: "Lot",
  purchased: "Date bought",
  opened: "Date opened",
  added: "Date added",
  dried: "Date dried",
  printed: "Date printed (the label)",
  text: "Your own text",
};

/** One thing on a label. Position and size are fractions of the label (0–1), so a template fits any size of its shape. */
export interface TemplateField {
  id: string;
  kind: FieldKind;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Font size in points; unset = as big as fits. */
  size?: number;
  align?: "left" | "center" | "right";
  bold?: boolean;
  off?: boolean;
  /** For "Your own text": shown as is. For other kinds: put before the value ("Opened "). */
  text?: string;
  /** Round labels: set along the top or bottom edge. Then y is the gap from the edge and h the letter height. */
  arc?: "top" | "bottom";
}

export interface LabelTemplate {
  id: string;
  name: string;
  shape: "rect" | "round";
  fields: TemplateField[];
  builtin?: boolean;
  /** A built-in you changed: your version is used until you reset it. */
  changed?: boolean;
  /** Smallest label it is made for (the short side, mm); smaller stocks don't offer it. */
  min?: number;
}

let seq = 0;
export const newFieldId = () => `${Date.now().toString(36).slice(-4)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const f = (kind: FieldKind, x: number, y: number, w: number, h: number, more: Partial<TemplateField> = {}): TemplateField => ({ id: `${kind}-${Math.round(x * 100)}-${Math.round(y * 100)}`, kind, x, y, w, h, ...more });

/** Fields that copy the Automatic layout of a stock, as a starting point. */
export function autoFields(layout: Layout): TemplateField[] {
  const { w, h } = layout.label;
  if (layout.round) {
    const d = Math.min(w, h);
    const g = roundShape(d);
    const out = [f("qr", g.qx / d, g.qTop / d, g.q / d, g.q / d), f("code", (g.R - g.q * 0.55) / d, g.codeTop / d, (g.q * 1.1) / d, g.codeH / d, { align: "center" })];
    if (g.ring) out.push(f("what", 0, 0.035, 1, 0.1, { arc: "top", bold: true }), f("link", 0, 0.03, 1, 0.085, { arc: "bottom" }));
    return out;
  }
  const { pad, q, qx, besides, under } = labelShape(w, h);
  const out = [f("qr", qx / w, pad / h, q / w, q / h)];
  if (!besides) {
    if (under) out.push(f("code", pad / w, (pad + q) / h, (w - 2 * pad) / w, under / h, { align: "center" }));
    return out;
  }
  const tx = (pad + q + Math.max(1, pad)) / w;
  const tw = 1 - tx - pad / w;
  if (h < 16) return [...out, f("code", tx, 0.2, tw, 0.6)];
  return [...out, f("title", tx, 0.08, tw, 0.2, { bold: true }), f("sub", tx, 0.3, tw, 0.18), ...(h >= 24 ? [f("details", tx, 0.5, tw, 0.15)] : []), f("code", tx, 0.7, tw, 0.22)];
}

/** Built-in templates, laid out from the stocks they're meant for. */
export function builtinTemplates(): LabelTemplate[] {
  return [
    { id: AUTO_TEMPLATE, name: "Automatic (fits each stock)", shape: "rect", fields: [], builtin: true },
    { id: "qr-beside", name: "QR with words beside it", shape: "rect", builtin: true, fields: autoFields(layoutById("avery-5160")) },
    { id: "qr-code", name: "QR and code", shape: "rect", builtin: true, fields: autoFields(layoutById("avery-94102")) },
    { id: "round-ring", name: "Round: words around the edge", shape: "round", builtin: true, fields: autoFields(layoutById("avery-94066")) },
    { id: "round-plain", name: "Round: QR and code", shape: "round", builtin: true, fields: autoFields(layoutById("avery-94072")) },
    // Made for the bigger stickers (Lundo's Avery sheets, Dec 7). Positions are fractions, so each fits every sheet of its size and up.
    {
      id: "round-details",
      name: "Round 1¼ in and up: edge words, QR, code, temperatures",
      shape: "round",
      builtin: true,
      min: 30,
      fields: [
        f("what", 0, 0.035, 1, 0.085, { arc: "top", bold: true }),
        f("link", 0, 0.03, 1, 0.06, { arc: "bottom" }),
        f("qr", 0.31, 0.19, 0.38, 0.38),
        f("code", 0.26, 0.585, 0.48, 0.09, { align: "center" }),
        f("details", 0.24, 0.68, 0.52, 0.07, { align: "center" }),
      ],
    },
    {
      id: "round-full",
      name: "Round 2 in: full details",
      shape: "round",
      builtin: true,
      min: 45,
      fields: [
        f("what", 0, 0.035, 1, 0.075, { arc: "top", bold: true }),
        f("link", 0, 0.03, 1, 0.055, { arc: "bottom" }),
        f("qr", 0.33, 0.17, 0.34, 0.34),
        f("code", 0.27, 0.52, 0.46, 0.08, { align: "center" }),
        f("weight", 0.22, 0.61, 0.56, 0.065, { align: "center", bold: true }),
        f("details", 0.22, 0.68, 0.56, 0.06, { align: "center" }),
        f("opened", 0.28, 0.745, 0.44, 0.05, { align: "center", text: "Opened " }),
      ],
    },
    {
      // For printers, slots and shelves on square stickers: what it is, big, under the QR.
      id: "square-name",
      name: "Square: QR with the name under it (printers, slots, shelves)",
      shape: "rect",
      builtin: true,
      min: 20,
      fields: [
        f("qr", 0.17, 0.04, 0.66, 0.6),
        f("title", 0.04, 0.66, 0.92, 0.16, { bold: true, align: "center" }),
        f("code", 0.04, 0.83, 0.92, 0.13, { align: "center" }),
      ],
    },
    {
      id: "square-lines",
      name: "Square 1½ in and up: QR, code and four lines",
      shape: "rect",
      builtin: true,
      min: 34,
      fields: [
        f("qr", 0.06, 0.05, 0.5, 0.5),
        f("code", 0.6, 0.08, 0.36, 0.12),
        f("material", 0.6, 0.24, 0.36, 0.11, { bold: true }),
        f("weight", 0.6, 0.38, 0.36, 0.1),
        f("title", 0.06, 0.6, 0.88, 0.12, { bold: true }),
        f("sub", 0.06, 0.73, 0.88, 0.1),
        f("details", 0.06, 0.85, 0.88, 0.09),
      ],
    },
    {
      id: "square-full",
      name: "Square 2 in: full details",
      shape: "rect",
      builtin: true,
      min: 45,
      fields: [
        f("qr", 0.05, 0.05, 0.48, 0.48),
        f("code", 0.57, 0.06, 0.39, 0.11),
        f("brand", 0.57, 0.2, 0.39, 0.09),
        f("material", 0.57, 0.3, 0.39, 0.1, { bold: true }),
        f("weight", 0.57, 0.42, 0.39, 0.09),
        f("title", 0.05, 0.57, 0.9, 0.1, { bold: true }),
        f("color", 0.05, 0.68, 0.9, 0.08),
        f("details", 0.05, 0.77, 0.9, 0.08),
        f("location", 0.05, 0.86, 0.9, 0.07),
      ],
    },
  ];
}

type Ws = Pick<Workshop, "labelSettings">;

export const shapeOf = (layout: Layout): "rect" | "round" => (layout.round ? "round" : "rect");

const savedTemplates = (ws: Ws) => (ws.labelSettings?.record.templates as LabelTemplate[] | undefined) ?? [];

/** Built-in (your changed version where you changed one) and your own templates. */
export function allTemplates(ws: Ws): LabelTemplate[] {
  const saved = savedTemplates(ws);
  const builtins = builtinTemplates().map((b) => {
    const mine = b.id === AUTO_TEMPLATE ? undefined : saved.find((t) => t.id === b.id);
    return mine ? { ...mine, builtin: true, changed: true } : b;
  });
  const own = saved.filter((t) => !builtins.some((b) => b.id === t.id)).map((t) => ({ ...t, builtin: false, changed: false }));
  return [...builtins, ...own];
}

/** Templates that suit a stock (Automatic suits all). */
export const templatesFor = (ws: Ws, layout: Layout) =>
  allTemplates(ws).filter((t) => t.id === AUTO_TEMPLATE || (t.shape === shapeOf(layout) && !(t.min && Math.min(layout.label.w, layout.label.h) < t.min)));

/** The template a stock prints with: the one asked for, else the default, when it suits the stock; else Automatic. */
export function templateFor(ws: Ws, layout: Layout, id?: string): LabelTemplate {
  const ok = templatesFor(ws, layout);
  const def = ws.labelSettings?.record.default_template as string | undefined;
  return ok.find((t) => t.id === id) ?? ok.find((t) => t.id === def && def !== AUTO_TEMPLATE) ?? ok.find((t) => t.id === layout.template) ?? ok.find((t) => t.id === def) ?? ok[0];
}

/** Kinds of thing a label can be on, for per-kind defaults, in the order the editor lists them. */
export const LABEL_KINDS: { id: LabelKind; name: string }[] = [
  { id: "spool", name: "Spools" },
  { id: "companion", name: "Printers" },
  { id: "slot", name: "Printer slots" },
  { id: "place", name: "Shelves and places" },
  { id: "item", name: "Other things" },
  { id: "blank", name: "Blank labels" },
];

/** The template for one label: the kind's default for this shape when it fits, else the sheet's usual one. */
export function templateForKind(ws: Ws, layout: Layout, kind?: LabelKind): LabelTemplate {
  const id = kind ? ws.labelSettings?.record.kind_defaults?.[kind]?.[shapeOf(layout)] : undefined;
  const ok = templatesFor(ws, layout);
  return ok.find((t) => t.id === id) ?? templateFor(ws, layout);
}

/** What to print each label with: one template picked for the whole sheet, or each kind's own default. */
export const templatePicker = (ws: Ws, layout: Layout, picked?: string) =>
  picked ? templateFor(ws, layout, picked) : (f: LabelFace) => templateForKind(ws, layout, f.kind);

/** The words a field shows on one label. */
export function fieldText(field: TemplateField, face: LabelFace, address: string, library?: string): string {
  const v = face.values ?? {};
  const value = (() => {
    switch (field.kind) {
      case "code":
        return face.code;
      case "title":
        return face.title;
      case "sub":
        return face.sub ?? "";
      case "details":
        return face.details ?? "";
      case "what":
        return ringWords(face, address).top;
      case "link":
        return ringWords(face, address).bottom;
      case "location":
        return face.location ?? "";
      case "library":
        return library ?? "";
      case "printed":
        return new Date().toISOString().slice(0, 10);
      case "text":
        return "";
      case "qr":
        return "";
      default:
        return v[field.kind] ?? "";
    }
  })();
  if (field.kind === "text") return field.text ?? "";
  return value ? `${field.text ?? ""}${value}` : "";
}

/** Example values, for fields a sample label has no value for. */
export const SAMPLE_VALUES: Record<string, string> = {
  name: "SUNLU PETG Black #1",
  kind: "Dry box",
  brand: "SUNLU",
  line: "PETG",
  material: "PETG",
  color: "Black",
  nozzle: "245 °C",
  bed: "70 °C",
  weight: "1000 g",
  store: "Micro Center",
  lot: "2412-A",
  purchased: "2026-11-28",
  opened: "2026-12-01",
  added: "2026-11-30",
  dried: "2026-12-03",
};

export const PT = 0.3528; // mm per point

/** Where an edge line sits: the circle its letters stand on (top) or hang from (bottom). */
export function arcRadius(field: TemplateField, d: number, sizeMm: number): number {
  const R = d / 2;
  // Top: the letters' tops (about 0.72 of the size) touch the gap from the edge.
  // Bottom: the descenders (about 0.2) touch it.
  return field.arc === "top" ? R - field.y * d - sizeMm * 0.72 : R - field.y * d - sizeMm * 0.2;
}

/** The size an edge line starts at before it shrinks to fit: its letter height. */
export const arcSize = (field: TemplateField, d: number) => (field.size ? field.size * PT : field.h * d);

/** Draws a label from a template into the PDF, at x, y (mm), w × h. */
export function drawTemplate(doc: Pdf, face: LabelFace, t: LabelTemplate, x: number, y: number, w: number, h: number, address: string, library?: string) {
  const round = t.shape === "round";
  const d = Math.min(w, h);
  for (const fl of t.fields) {
    if (fl.off) continue;
    const fx = x + fl.x * w;
    const fy = y + fl.y * h;
    const fw = fl.w * w;
    const fh = fl.h * h;
    if (fl.kind === "qr") {
      const m = qrModules(labelUrl(address, face.code));
      const side = Math.min(fw, fh);
      const cell = side / m.length;
      const ox = fx + (fw - side) / 2;
      const oy = fy + (fh - side) / 2;
      doc.setFillColor(0, 0, 0);
      m.forEach((row, r) => row.forEach((on, c) => on && doc.rect(ox + c * cell, oy + r * cell, cell + 0.01, cell + 0.01, "F")));
      continue;
    }
    const text = fieldText(fl, face, address, library);
    if (!text) continue;
    doc.setTextColor(0, 0, 0);
    doc.setFont(fl.kind === "code" ? "courier" : "helvetica", fl.bold || fl.kind === "code" ? "bold" : "normal");
    if (round && fl.arc) {
      const sizeMm = arcSize(fl, d);
      const top = fl.arc === "top";
      // Fit along the arc first; the radius then follows the size actually used.
      const probeR = arcRadius(fl, d, sizeMm);
      const shown = fitArc(doc, text, probeR, top ? 200 : 130, sizeMm / PT, 3);
      const used = doc.getFontSize() * PT;
      arcText(doc, shown, x + d / 2, y + d / 2, arcRadius(fl, d, used), top);
      continue;
    }
    const size = fit(doc, text, fw, fl.size ?? fh / PT / 1.05, 3);
    const shown = clip(doc, text, fw);
    const ax = fl.align === "center" ? fx + fw / 2 : fl.align === "right" ? fx + fw : fx;
    doc.text(shown, ax, fy + fh / 2 + size * PT * 0.35, { align: fl.align ?? "left", baseline: "alphabetic" });
  }
}

/** Stocks a template can be shown on. */
export const stocksFor = (t: LabelTemplate) => allLayouts().filter((l) => t.id === AUTO_TEMPLATE || (shapeOf(l) === t.shape && !(t.min && Math.min(l.label.w, l.label.h) < t.min)));
