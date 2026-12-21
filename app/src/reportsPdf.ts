// Vector PDF export for Lore › Reports (B13 L6b).
// Uses jspdf (already installed) with vector tables & bar charts via doc.rect.

import type { jsPDF } from "jspdf";
import { layoutById } from "./labels";
import { money } from "./ledger";
import type {
  KeepStockedRow,
  MaterialsReport,
  MaterialTrend,
  PrinterReport,
  PrinterReportRow,
  WeeklyHoursBucket,
} from "./reports.pure";
import type { LabelSettings } from "./types";

export type ReportPaper = "letter" | "a4";

export interface ReportPdfMeta {
  libraryName: string;
  currency: string;
  paper?: ReportPaper;
  generatedAt?: Date;
}

const LETTER_REGIONS = new Set(["US", "CA", "MX", "PH", "CL", "CO", "CR", "DO", "GT", "NI", "PA", "PR", "VE"]);

/** Picks A4 or Letter from the user's saved label stock if it's a sheet, else from locale. */
export function pickReportPaper(labelSettings?: LabelSettings | null, locale?: string): ReportPaper {
  if (labelSettings?.layout) {
    const l = layoutById(labelSettings.layout);
    if (l.group === "Sticker sheets") {
      if (Math.abs(l.page.w - 210) < 2 && Math.abs(l.page.h - 297) < 2) return "a4";
      if (Math.abs(l.page.w - 215.9) < 2 && Math.abs(l.page.h - 279.4) < 2) return "letter";
    }
  }
  const loc =
    locale ??
    (typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().locale : undefined) ??
    "en-US";
  const m = loc.match(/[-_]([A-Z]{2})\b/i);
  const region = m ? m[1].toUpperCase() : "US";
  return LETTER_REGIONS.has(region) ? "letter" : "a4";
}

// Palette (RGB) aligned with SpoolBook's UI theme.
const INK: [number, number, number] = [28, 25, 23];
const MUTED: [number, number, number] = [107, 101, 96];
const LINE: [number, number, number] = [221, 215, 207];
const PANEL_BG: [number, number, number] = [247, 244, 239];
const ACCENT: [number, number, number] = [107, 78, 179];
const AMBER: [number, number, number] = [180, 83, 9];
const RED: [number, number, number] = [185, 28, 28];
const GREEN: [number, number, number] = [21, 128, 61];
const TREND_RGB: [number, number, number][] = [
  [107, 78, 179], // accent purple
  [217, 107, 43], // ember
  [21, 128, 61],  // good green
  [15, 118, 110], // community teal
  [180, 120, 20], // warn ochre
];

const MARGIN = 14;
const FOOTER_H = 12;

function fmtHours(h: number): string {
  if (h <= 0) return "0 h";
  return h >= 10 ? `${Math.round(h)} h` : `${h.toFixed(1)} h`;
}

function fmtGrams(g: number): string {
  if (g >= 1000) return `${(g / 1000).toFixed(2)} kg`;
  return `${Math.round(g)} g`;
}

function fmtPct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return "-";
  return `${Math.round(pct)}%`;
}

function fmtDaysLeft(days: number | null): string {
  if (days === null || !Number.isFinite(days)) return "-";
  if (days < 1) return "< 1 d";
  return `${Math.round(days)} d`;
}

function fmtCost(totalG: number, knownCostG: number, knownCost: number, currency: string): string {
  if (totalG <= 0) return "-";
  const allKnown = Math.abs(totalG - knownCostG) < 0.5 && knownCostG > 0;
  if (allKnown) return money(knownCost, currency);
  if (knownCostG > 0) {
    return `${money(knownCost, currency)} (cost known for ${Math.round(knownCostG)} of ${Math.round(totalG)} g)`;
  }
  return `cost known for 0 of ${Math.round(totalG)} g`;
}

function fmtTarget(t: { min_spools?: number; min_g?: number }): string {
  const parts: string[] = [];
  if (t.min_spools && t.min_spools > 0) parts.push(`${t.min_spools} spool${t.min_spools === 1 ? "" : "s"}`);
  if (t.min_g && t.min_g > 0) parts.push(`${Math.round(t.min_g)} g`);
  return parts.length ? `at least ${parts.join(" / ")}` : "-";
}

function fmtLocalDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function clipText(doc: jsPDF, text: string, maxW: number): string {
  if (doc.getTextWidth(text) <= maxW) return text;
  let t = text;
  while (t.length > 1 && doc.getTextWidth(`${t}...`) > maxW) t = t.slice(0, -1);
  return `${t}...`;
}

function drawHeader(
  doc: jsPDF,
  title: string,
  meta: ReportPdfMeta,
  periodLabel: string,
  startIso: string,
  endIso: string,
): number {
  const pw = doc.internal.pageSize.getWidth();
  const cw = pw - MARGIN * 2;
  const gen = (meta.generatedAt ?? new Date()).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(...INK);
  doc.text(title, MARGIN, MARGIN + 4);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(...MUTED);
  const sub = `${meta.libraryName || "SpoolBook"}  |  ${periodLabel} (${fmtLocalDate(startIso)} - ${fmtLocalDate(endIso)})`;
  doc.text(clipText(doc, sub, cw - 45), MARGIN, MARGIN + 10);
  doc.text(`Generated ${gen}`, pw - MARGIN, MARGIN + 10, { align: "right" });

  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.3);
  doc.line(MARGIN, MARGIN + 13, pw - MARGIN, MARGIN + 13);
  return MARGIN + 19;
}

function addFooters(doc: jsPDF) {
  const total = doc.getNumberOfPages();
  const pw = doc.internal.pageSize.getWidth();
  const ph = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.2);
    doc.line(MARGIN, ph - FOOTER_H, pw - MARGIN, ph - FOOTER_H);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...MUTED);
    doc.text("SpoolBook Report", MARGIN, ph - 6);
    doc.text(`Page ${i} of ${total}`, pw - MARGIN, ph - 6, { align: "right" });
  }
}

function drawWeeklyBars(doc: jsPDF, buckets: WeeklyHoursBucket[], x: number, y: number, w: number, h: number): number {
  const peak = buckets.length ? Math.max(...buckets.map((b) => b.hours)) : 0;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(...MUTED);
  doc.text("Weekly print hours", x, y + 3);
  doc.text(`Peak ${fmtHours(peak)}`, x + w, y + 3, { align: "right" });

  const chartY = y + 5.5;
  const chartH = h - 10;
  doc.setFillColor(...PANEL_BG);
  doc.rect(x, chartY, w, chartH, "F");
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.25);
  doc.line(x, chartY + chartH, x + w, chartY + chartH);

  if (buckets.length > 0) {
    const maxH = Math.max(1, peak);
    const padX = 2;
    const gap = 1.2;
    const availW = w - padX * 2;
    const barW = Math.max(1.5, (availW - gap * (buckets.length - 1)) / buckets.length);
    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      const bx = x + padX + i * (barW + gap);
      if (b.hours > 0) {
        const bh = Math.max(1.2, (b.hours / maxH) * (chartH - 3));
        doc.setFillColor(...ACCENT);
        doc.rect(bx, chartY + chartH - bh, barW, bh, "F");
      } else {
        doc.setFillColor(...LINE);
        doc.rect(bx, chartY + chartH - 0.8, barW, 0.8, "F");
      }
    }
    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    doc.text(buckets[0].weekStartIso, x, chartY + chartH + 3.5);
    if (buckets.length > 1) {
      doc.text(buckets[buckets.length - 1].weekStartIso, x + w, chartY + chartH + 3.5, { align: "right" });
    }
  }
  return y + h + 2;
}

interface TableCol {
  label: string;
  width: number;
  align?: "left" | "right";
}

function drawTable(
  doc: jsPDF,
  startY: number,
  cols: TableCol[],
  rows: { cells: string[]; statusColor?: [number, number, number] }[],
  emptyText: string,
): number {
  const pw = doc.internal.pageSize.getWidth();
  const ph = doc.internal.pageSize.getHeight();
  const maxY = ph - FOOTER_H - 6;
  const cw = pw - MARGIN * 2;
  const totalW = cols.reduce((a, c) => a + c.width, 0);
  const scale = cw / totalW;
  const widths = cols.map((c) => c.width * scale);

  let y = startY;

  const drawHead = () => {
    doc.setFillColor(...PANEL_BG);
    doc.rect(MARGIN, y, cw, 6.5, "F");
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.25);
    doc.line(MARGIN, y + 6.5, MARGIN + cw, y + 6.5);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(...MUTED);
    let cx = MARGIN;
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      const tx = col.align === "right" ? cx + widths[i] - 1.5 : cx + 1.5;
      doc.text(clipText(doc, col.label, widths[i] - 3), tx, y + 4.4, { align: col.align ?? "left" });
      cx += widths[i];
    }
    y += 7;
  };

  if (rows.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...MUTED);
    doc.text(emptyText, MARGIN, y + 4);
    return y + 9;
  }

  if (y + 14 > maxY) {
    doc.addPage();
    y = MARGIN + 2;
  }
  drawHead();

  const rowH = 6.2;
  for (const row of rows) {
    if (y + rowH > maxY) {
      doc.addPage();
      y = MARGIN + 2;
      drawHead();
    }
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.2);
    let cx = MARGIN;
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      const val = row.cells[i] ?? "";
      if (i === 0 && row.statusColor) {
        doc.setFont("helvetica", "bold");
        doc.setTextColor(...row.statusColor);
      } else {
        doc.setFont("helvetica", "normal");
        doc.setTextColor(...INK);
      }
      const tx = col.align === "right" ? cx + widths[i] - 1.5 : cx + 1.5;
      doc.text(clipText(doc, val, widths[i] - 3), tx, y + 4.2, { align: col.align ?? "left" });
      cx += widths[i];
    }
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.15);
    doc.line(MARGIN, y + rowH, MARGIN + cw, y + rowH);
    y += rowH;
  }

  return y + 4;
}

function drawPrinterSection(doc: jsPDF, row: PrinterReportRow, currency: string, startY: number): number {
  const pw = doc.internal.pageSize.getWidth();
  const cw = pw - MARGIN * 2;
  let y = startY;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(...INK);
  doc.text(row.nickname, MARGIN, y + 4);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(...MUTED);
  doc.text(row.model, MARGIN, y + 9);
  y += 13;

  // Vector weekly print hours bar chart
  y = drawWeeklyBars(doc, row.weeklyHours, MARGIN, y, cw, 34);
  y += 2;

  // 2x2 KPI grid
  const boxW = (cw - 4) / 2;
  const boxH = 19;
  const successStr = row.successRate !== null ? `${Math.round(row.successRate * 100)}%` : "-";
  const kpis: { label: string; value: string; sub: string; warn?: string }[] = [
    {
      label: "Prints",
      value: String(row.totalPrints),
      sub: `${row.completed} done, ${row.cancelled} cancelled, ${row.error} error`,
      warn: row.markedFailedWhenDone > 0 ? `${row.markedFailedWhenDone} printer said done, you marked failed` : undefined,
    },
    {
      label: "Success rate",
      value: successStr,
      sub: `${fmtHours(row.printHours)} printing`,
    },
    {
      label: "Uptime",
      value: fmtPct(row.uptimePct),
      sub: row.downtimeHours > 0 ? `${fmtHours(row.downtimeHours)} down` : "No downtime",
    },
    {
      label: "Utilization",
      value: fmtPct(row.utilizationPct),
      sub: "time printing while available",
    },
  ];

  for (let i = 0; i < kpis.length; i++) {
    const k = kpis[i];
    const col = i % 2;
    const r = Math.floor(i / 2);
    const bx = MARGIN + col * (boxW + 4);
    const by = y + r * (boxH + 3);
    doc.setFillColor(...PANEL_BG);
    doc.setDrawColor(...LINE);
    doc.setLineWidth(0.2);
    doc.rect(bx, by, boxW, boxH, "FD");

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...MUTED);
    doc.text(k.label, bx + 3, by + 4.5);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(...INK);
    doc.text(k.value, bx + 3, by + 10.5);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.6);
    doc.setTextColor(...MUTED);
    doc.text(clipText(doc, k.sub, boxW - 6), bx + 3, by + 14.5);

    if (k.warn) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(7.2);
      doc.setTextColor(...AMBER);
      doc.text(clipText(doc, k.warn, boxW - 6), bx + 3, by + 17.8);
    }
  }
  y += boxH * 2 + 10;

  // Detail stats table
  const detailRows: { cells: string[] }[] = [
    { cells: ["Filament used", row.totalG > 0 ? fmtGrams(row.totalG) : "-"] },
    { cells: ["Known cost", fmtCost(row.totalG, row.knownCostG, row.knownCost, currency)] },
    {
      cells: [
        "Maintenance",
        `${row.maintenanceDone} done${row.maintenanceOverdue > 0 ? `, ${row.maintenanceOverdue} overdue` : ""}`,
      ],
    },
    {
      cells: [
        "Top failure reasons",
        row.topFailureReasons.length > 0
          ? row.topFailureReasons.slice(0, 5).map((f) => `${f.cause} (${f.count})`).join(", ")
          : "None",
      ],
    },
  ];

  y = drawTable(
    doc,
    y,
    [
      { label: "Metric", width: 48, align: "left" },
      { label: "Value", width: 132, align: "right" },
    ],
    detailRows,
    "",
  );
  return y;
}

/** Generates a vector PDF for the Printer report with page breaks between printer cards and "Page n of m" footers. */
export async function buildPrinterReportPdf(report: PrinterReport, meta: ReportPdfMeta): Promise<Uint8Array> {
  const { jsPDF } = await import("jspdf");
  const paper = meta.paper ?? pickReportPaper();
  const doc = new jsPDF({ unit: "mm", format: paper, orientation: "portrait" });

  let y = drawHeader(doc, "Printer report", meta, report.bounds.label, report.bounds.startIso, report.bounds.endIso);
  if (report.printers.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(...MUTED);
    doc.text("No printers in this library yet.", MARGIN, y + 6);
  } else {
    drawPrinterSection(doc, report.total, meta.currency, y);
    for (const printer of report.printers) {
      doc.addPage();
      const py = drawHeader(doc, `Printer report - ${printer.nickname}`, meta, report.bounds.label, report.bounds.startIso, report.bounds.endIso);
      drawPrinterSection(doc, printer, meta.currency, py);
    }
  }

  addFooters(doc);
  return new Uint8Array(doc.output("arraybuffer"));
}

function drawMaterialTrendVector(doc: jsPDF, trend: MaterialTrend, startY: number): number {
  const pw = doc.internal.pageSize.getWidth();
  const ph = doc.internal.pageSize.getHeight();
  const cw = pw - MARGIN * 2;
  const needH = 56;
  let y = startY;
  if (y + needH > ph - FOOTER_H - 4) {
    doc.addPage();
    y = MARGIN + 2;
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...INK);
  doc.text("12-month trend (top 5 materials)", MARGIN, y + 4);
  y += 8;

  if (!trend.series.length) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...MUTED);
    doc.text("No SpoolBook-attributed prints in the last 12 months yet.", MARGIN, y + 4);
    return y + 10;
  }

  // Legend row
  let lx = MARGIN;
  doc.setFontSize(8);
  for (let i = 0; i < trend.series.length; i++) {
    const s = trend.series[i];
    const rgb = TREND_RGB[i % TREND_RGB.length];
    doc.setFillColor(...rgb);
    doc.rect(lx, y - 2.3, 2.8, 2.8, "F");
    doc.setFont("helvetica", "bold");
    doc.setTextColor(...INK);
    const label = `${s.material} `;
    doc.text(label, lx + 3.8, y);
    const lw = doc.getTextWidth(label);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...MUTED);
    const grams = fmtGrams(s.totalGrams);
    doc.text(grams, lx + 3.8 + lw, y);
    lx += 3.8 + lw + doc.getTextWidth(grams) + 6;
  }
  y += 4;

  // Stacked vector bar chart
  const chartH = 34;
  doc.setFillColor(...PANEL_BG);
  doc.rect(MARGIN, y, cw, chartH, "F");
  doc.setDrawColor(...LINE);
  doc.setLineWidth(0.25);
  doc.line(MARGIN, y + chartH, MARGIN + cw, y + chartH);

  const monthTotals = trend.months.map((_, mIdx) =>
    trend.series.reduce((acc, s) => acc + (s.monthlyGrams[mIdx] ?? 0), 0),
  );
  const maxMonth = Math.max(1, ...monthTotals);
  const colW = cw / trend.months.length;
  const barW = Math.min(10, colW * 0.58);

  for (let mIdx = 0; mIdx < trend.months.length; mIdx++) {
    const ym = trend.months[mIdx];
    const cx = MARGIN + mIdx * colW + colW / 2;
    const bx = cx - barW / 2;
    let yCursor = y + chartH;
    for (let sIdx = 0; sIdx < trend.series.length; sIdx++) {
      const g = trend.series[sIdx].monthlyGrams[mIdx] ?? 0;
      if (g <= 0) continue;
      const segH = Math.max(0.8, (g / maxMonth) * (chartH - 3));
      yCursor -= segH;
      doc.setFillColor(...TREND_RGB[sIdx % TREND_RGB.length]);
      doc.rect(bx, yCursor, barW, segH, "F");
    }
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED);
    doc.text(ym.slice(5), cx, y + chartH + 4, { align: "center" });
  }

  return y + chartH + 10;
}

function statusRgb(status: KeepStockedRow["status"]): [number, number, number] {
  return status === "out" ? RED : status === "low" ? AMBER : GREEN;
}

function drawSectionHeading(doc: jsPDF, title: string, startY: number): number {
  const ph = doc.internal.pageSize.getHeight();
  let y = startY;
  if (y + 18 > ph - FOOTER_H - 4) {
    doc.addPage();
    y = MARGIN + 2;
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...INK);
  doc.text(title, MARGIN, y + 4);
  return y + 7;
}

/** Generates a vector PDF for the Materials report with Keep stocked, Usage, 12-month vector chart, and Stock now. */
export async function buildMaterialsReportPdf(report: MaterialsReport, meta: ReportPdfMeta): Promise<Uint8Array> {
  const { jsPDF } = await import("jspdf");
  const paper = meta.paper ?? pickReportPaper();
  const doc = new jsPDF({ unit: "mm", format: paper, orientation: "portrait" });

  let y = drawHeader(doc, "Materials report", meta, report.bounds.label, report.bounds.startIso, report.bounds.endIso);

  // 1. Keep stocked
  y = drawSectionHeading(doc, "Keep stocked", y);
  y = drawTable(
    doc,
    y,
    [
      { label: "Status", width: 16 },
      { label: "Filament", width: 56 },
      { label: "Target", width: 34 },
      { label: "Unopened", width: 18, align: "right" },
      { label: "Remaining", width: 20, align: "right" },
      { label: "90d burn", width: 18, align: "right" },
      { label: "Days left", width: 18, align: "right" },
    ],
    report.keepStocked.map((k) => ({
      statusColor: statusRgb(k.status),
      cells: [
        k.status.toUpperCase(),
        k.color ? `${k.reagentLabel} - ${k.color}` : k.reagentLabel,
        fmtTarget(k.target),
        String(k.unopenedSpools),
        fmtGrams(k.remainingG),
        k.burnRateGPerDay > 0 ? `${k.burnRateGPerDay.toFixed(1)} g/d` : "0 g/d",
        fmtDaysLeft(k.daysLeft),
      ],
    })),
    "No Keep stocked minimums set yet.",
  );

  // 2. Usage by material & color
  y = drawSectionHeading(doc, `Usage by material & color (${report.bounds.label})`, y);
  y = drawTable(
    doc,
    y,
    [
      { label: "Filament", width: 42 },
      { label: "Mat.", width: 16 },
      { label: "Color", width: 28 },
      { label: "Used", width: 18, align: "right" },
      { label: "Known cost", width: 46, align: "right" },
      { label: "Prints", width: 13, align: "right" },
      { label: "Failed", width: 17, align: "right" },
    ],
    report.usage.map((u) => ({
      cells: [
        u.reagentLabel,
        u.material,
        u.color,
        fmtGrams(u.grams),
        fmtCost(u.grams, u.knownCostG, u.knownCost, meta.currency),
        String(u.prints),
        u.failedGrams > 0 ? fmtGrams(u.failedGrams) : "-",
      ],
    })),
    "No SpoolBook-attributed filament usage in this period.",
  );

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...MUTED);
  const note =
    "Prints not started from SpoolBook aren't attributed to a filament or color" +
    (report.unattributedPrints > 0
      ? ` (${report.unattributedPrints} print${report.unattributedPrints === 1 ? "" : "s"}, ${fmtGrams(report.unattributedGrams)} in this period).`
      : ".");
  doc.text(note, MARGIN, y - 1);
  y += 5;

  // 3. 12-month trend (vector stacked bars)
  y = drawMaterialTrendVector(doc, report.trend, y);

  // 4. Stock now
  y = drawSectionHeading(doc, "Stock now", y);
  drawTable(
    doc,
    y,
    [
      { label: "Filament", width: 64 },
      { label: "Material", width: 22 },
      { label: "Unopened", width: 22, align: "right" },
      { label: "Remaining", width: 24, align: "right" },
      { label: "90d burn", width: 26, align: "right" },
      { label: "Days left", width: 22, align: "right" },
    ],
    report.stockNow.map((s) => ({
      cells: [
        s.reagentLabel,
        s.material,
        String(s.unopenedSpools),
        fmtGrams(s.remainingG),
        s.burnRateGPerDay > 0 ? `${s.burnRateGPerDay.toFixed(1)} g/day` : "0 g/day",
        fmtDaysLeft(s.daysLeft),
      ],
    })),
    "No filaments in your stash yet.",
  );

  addFooters(doc);
  return new Uint8Array(doc.output("arraybuffer"));
}
