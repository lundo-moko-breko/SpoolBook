import { useEffect, useMemo, useRef, useState } from "react";
import { api, inDemo } from "../../api";
import { money } from "../../ledger";
import {
  buildMaterialsReport,
  buildPrinterReport,
  exportFilename,
  isSafeHttpUrl,
  keepStockedToCsv,
  monthlyTrendToCsv,
  printerReportToCsv,
  REPORT_PERIODS,
  stockNowToCsv,
  usageByMaterialToCsv,
  weeklyHoursToCsv,
  type KeepStockedRow,
  type MaterialTrend,
  type PrinterReportRow,
  type ReportPeriod,
  type WeeklyHoursBucket,
} from "../../reports.pure";
import { buildMaterialsReportPdf, buildPrinterReportPdf, pickReportPaper } from "../../reportsPdf";
import { useWorkshop } from "../../workshop";

type ReportSection = "printers" | "materials";

const TREND_COLORS = [
  "var(--accent)",
  "var(--ember)",
  "var(--good)",
  "var(--community)",
  "var(--warn)",
];

function fmtHours(h: number): string {
  if (h <= 0) return "0 h";
  return h >= 10 ? `${Math.round(h)} h` : `${h.toFixed(1)} h`;
}

function fmtGrams(g: number): string {
  if (g >= 1000) return `${(g / 1000).toFixed(2)} kg`;
  return `${Math.round(g)} g`;
}

function fmtPct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return "—";
  return `${Math.round(pct)}%`;
}

function fmtDaysLeft(days: number | null): string {
  if (days === null || !Number.isFinite(days)) return "—";
  if (days < 1) return "< 1 d";
  return `${Math.round(days)} d`;
}

function fmtCostLine(totalG: number, knownCostG: number, knownCost: number, currency: string): string {
  if (totalG <= 0) return "—";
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
  return parts.length ? `at least ${parts.join(" / ")}` : "—";
}

/** Inline SVG bar chart of weekly print hours for a printer or total row. */
function WeeklyHoursChart(props: { buckets: WeeklyHoursBucket[]; label: string }) {
  const { buckets } = props;
  if (!buckets.length) return null;
  const maxH = Math.max(1, ...buckets.map((b) => b.hours));
  const w = 260;
  const h = 56;
  const padY = 6;
  const barGap = 2;
  const barW = Math.max(2, (w - barGap * (buckets.length - 1)) / buckets.length);

  return (
    <div className="report-chart">
      <div className="report-chart-head small muted">
        <span>Weekly print hours</span>
        <span>peak {fmtHours(Math.max(...buckets.map((b) => b.hours)))}</span>
      </div>
      <svg
        className="report-bars-svg"
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label={`${props.label} weekly print hours`}
        preserveAspectRatio="none"
      >
        <line x1={0} y1={h - 1} x2={w} y2={h - 1} stroke="var(--line)" strokeWidth={1} />
        {buckets.map((b, i) => {
          const bh = b.hours > 0 ? Math.max(2, ((b.hours / maxH) * (h - padY - 2))) : 0;
          const x = i * (barW + barGap);
          const y = h - 1 - bh;
          return (
            <rect
              key={b.weekStartIso}
              x={x}
              y={y}
              width={barW}
              height={bh}
              rx={1.5}
              fill="var(--accent)"
              opacity={b.hours > 0 ? 0.88 : 0.15}
            >
              <title>{`Week of ${b.weekStartIso}: ${fmtHours(b.hours)}`}</title>
            </rect>
          );
        })}
      </svg>
    </div>
  );
}

/** Inline SVG 12-month stacked bar chart for the top 5 materials. */
function MaterialTrendChart(props: { trend: MaterialTrend }) {
  const { months, series } = props.trend;
  if (!series.length) {
    return <p className="muted small">No SpoolBook-attributed prints in the last 12 months yet.</p>;
  }
  const monthTotals = months.map((_, mIdx) => series.reduce((acc, s) => acc + (s.monthlyGrams[mIdx] ?? 0), 0));
  const maxMonth = Math.max(1, ...monthTotals);
  const w = 640;
  const h = 150;
  const topPad = 10;
  const bottomPad = 24;
  const plotH = h - topPad - bottomPad;
  const colW = w / months.length;
  const barW = Math.min(34, colW * 0.62);

  return (
    <div className="report-trend">
      <div className="report-trend-legend">
        {series.map((s, idx) => (
          <span key={s.material} className="report-legend-item small">
            <span className="report-legend-dot" style={{ background: TREND_COLORS[idx % TREND_COLORS.length] }} />
            <b>{s.material}</b>
            <span className="muted">{fmtGrams(s.totalGrams)}</span>
          </span>
        ))}
      </div>
      <svg
        className="report-trend-svg"
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label="12-month material usage trend"
      >
        <line x1={0} y1={topPad + plotH} x2={w} y2={topPad + plotH} stroke="var(--line)" strokeWidth={1} />
        {months.map((ym, mIdx) => {
          const cx = mIdx * colW + colW / 2;
          const x = cx - barW / 2;
          let yCursor = topPad + plotH;
          const shortMonth = ym.slice(5); // MM
          return (
            <g key={ym}>
              {series.map((s, sIdx) => {
                const g = s.monthlyGrams[mIdx] ?? 0;
                if (g <= 0) return null;
                const segH = Math.max(1.5, (g / maxMonth) * plotH);
                yCursor -= segH;
                return (
                  <rect
                    key={s.material}
                    x={x}
                    y={yCursor}
                    width={barW}
                    height={segH}
                    fill={TREND_COLORS[sIdx % TREND_COLORS.length]}
                  >
                    <title>{`${ym} · ${s.material}: ${fmtGrams(g)}`}</title>
                  </rect>
                );
              })}
              <text
                x={cx}
                y={h - 6}
                textAnchor="middle"
                fontSize="11"
                fill="var(--ink-3)"
              >
                {shortMonth}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function PrinterCard(props: {
  row: PrinterReportRow;
  currency: string;
  isTotal?: boolean;
  highlighted?: boolean;
  onOpenPrinter?: () => void;
}) {
  const { row, currency, isTotal, highlighted } = props;
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (highlighted && ref.current) {
      ref.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [highlighted]);

  const successStr = row.successRate !== null ? `${Math.round(row.successRate * 100)}%` : "—";

  return (
    <div ref={ref} className={`card report-printer-card ${isTotal ? "is-total" : ""} ${highlighted ? "sel" : ""}`}>
      <div className="report-card-head">
        <div>
          <h3 style={{ margin: 0, textTransform: "none", letterSpacing: 0, fontSize: 16, color: "var(--ink)" }}>
            {row.nickname}
          </h3>
          <div className="muted small">{row.model}</div>
        </div>
        {!isTotal && props.onOpenPrinter && (
          <button className="btn small-btn" onClick={props.onOpenPrinter}>
            Open printer
          </button>
        )}
      </div>

      <WeeklyHoursChart buckets={row.weeklyHours} label={row.nickname} />

      <div className="report-kpis">
        <div className="report-kpi">
          <span className="muted small">Prints</span>
          <b>{row.totalPrints}</b>
          <span className="muted small">
            {row.completed} done · {row.cancelled} cancelled · {row.error} error
          </span>
          {row.markedFailedWhenDone > 0 && (
            <span className="report-verdict-note small">
              {row.markedFailedWhenDone} printer said done, you marked failed
            </span>
          )}
        </div>
        <div className="report-kpi">
          <span className="muted small">Success rate</span>
          <b>{successStr}</b>
          <span className="muted small">{fmtHours(row.printHours)} printing</span>
        </div>
        <div className="report-kpi">
          <span className="muted small">Uptime</span>
          <b>{fmtPct(row.uptimePct)}</b>
          <span className="muted small">
            {row.downtimeHours > 0 ? `${fmtHours(row.downtimeHours)} down` : "No downtime"}
          </span>
        </div>
        <div className="report-kpi">
          <span className="muted small">Utilization</span>
          <b>{fmtPct(row.utilizationPct)}</b>
          <span className="muted small">time printing while available</span>
        </div>
      </div>

      <div className="report-details">
        <div className="kv">
          <span className="k">Filament used</span>
          <span className="v">{row.totalG > 0 ? fmtGrams(row.totalG) : "—"}</span>
        </div>
        <div className="kv">
          <span className="k">Known cost</span>
          <span className="v">{fmtCostLine(row.totalG, row.knownCostG, row.knownCost, currency)}</span>
        </div>
        <div className="kv">
          <span className="k">Maintenance</span>
          <span className="v">
            {row.maintenanceDone} done
            {row.maintenanceOverdue > 0 && (
              <span className="tag warn">{row.maintenanceOverdue} overdue</span>
            )}
          </span>
        </div>
        {row.topFailureReasons.length > 0 && (
          <div className="kv">
            <span className="k">Top failure reasons</span>
            <span className="v chips">
              {row.topFailureReasons.slice(0, 3).map((fr) => (
                <span key={fr.cause} className="tag">
                  {fr.cause} ({fr.count})
                </span>
              ))}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function KeepStockedBadge(props: { status: KeepStockedRow["status"] }) {
  const label = props.status === "out" ? "Out" : props.status === "low" ? "Low" : "OK";
  return <span className={`ks-badge ks-${props.status}`}>{label}</span>;
}

export default function ReportsTab(props: { focus?: string }) {
  const ws = useWorkshop();
  const [section, setSection] = useState<ReportSection>(() =>
    props.focus === "materials" ? "materials" : "printers",
  );
  const [period, setPeriod] = useState<ReportPeriod>("30d");
  const [exporting, setExporting] = useState(false);
  const [exportErr, setExportErr] = useState<string | null>(null);

  // If navigated with a printer focus or "materials", activate the matching section.
  useEffect(() => {
    if (props.focus === "materials") {
      setSection("materials");
    } else if (props.focus && ws.companions.some((c) => c.record.id === props.focus)) {
      setSection("printers");
    }
  }, [props.focus, ws.companions]);

  const inputs = useMemo(
    () => ({
      companions: ws.companions.map((c) => c.record),
      prints: ws.prints.map((p) => p.record),
      tickets: ws.tickets.map((t) => t.record),
      spools: ws.spools.map((s) => s.record),
      stash: ws.stash.map((s) => s.record),
      journal: ws.journal.map((j) => j.record),
      maintenance: ws.maintenance.map((m) => m.record),
      reagents: ws.loaded?.reagents ?? [],
    }),
    [ws.companions, ws.prints, ws.tickets, ws.spools, ws.stash, ws.journal, ws.maintenance, ws.loaded],
  );

  const printerReport = useMemo(() => buildPrinterReport(inputs, period), [inputs, period]);
  const materialsReport = useMemo(() => buildMaterialsReport(inputs, period), [inputs, period]);

  async function saveCsv(reportSlug: string, csvText: string) {
    setExportErr(null);
    try {
      const bytes = new TextEncoder().encode(csvText);
      const name = exportFilename(reportSlug, period, "csv");
      await api.saveFile(name, bytes, { name: "CSV", extensions: ["csv"] });
    } catch (err) {
      setExportErr(err instanceof Error ? err.message : String(err));
    }
  }

  async function savePdf() {
    setExportErr(null);
    setExporting(true);
    try {
      const meta = {
        libraryName: ws.status?.library?.name ?? "SpoolBook",
        currency: ws.currency,
        paper: pickReportPaper(ws.labelSettings?.record),
      };
      const bytes =
        section === "printers"
          ? await buildPrinterReportPdf(printerReport, meta)
          : await buildMaterialsReportPdf(materialsReport, meta);
      const slugName = section === "printers" ? "printer-report" : "materials-report";
      const name = exportFilename(slugName, period, "pdf");
      await api.saveFile(name, bytes, { name: "PDF", extensions: ["pdf"] });
    } catch (err) {
      setExportErr(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="reports-page">
      <div className="reports-toolbar">
        <div className="seg" role="tablist" aria-label="Report type">
          <button
            role="tab"
            aria-selected={section === "printers"}
            className={section === "printers" ? "on" : ""}
            onClick={() => setSection("printers")}
          >
            Printer report
          </button>
          <button
            role="tab"
            aria-selected={section === "materials"}
            className={section === "materials" ? "on" : ""}
            onClick={() => setSection("materials")}
          >
            Materials report
          </button>
        </div>

        <div className="reports-toolbar-right">
          <label className="reports-period">
            <span className="muted small">Period</span>
            <select
              className="select"
              aria-label="Report period"
              value={period}
              onChange={(e) => setPeriod(e.target.value as ReportPeriod)}
            >
              {REPORT_PERIODS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>
          <button className="btn" disabled={exporting} onClick={() => void savePdf()}>
            {exporting ? "Saving PDF…" : "Save as PDF"}
          </button>
        </div>
      </div>

      {exportErr && <div className="notice error">{exportErr}</div>}

      {section === "printers" && (
        <div className="reports-section">
          {printerReport.printers.length === 0 ? (
            <div className="empty">No printers yet. Add a printer in My printers to see reports.</div>
          ) : (
            <>
              <div className="reports-export-row">
                <button
                  className="btn small-btn"
                  onClick={() => void saveCsv("printer-report", printerReportToCsv(printerReport, ws.currency))}
                >
                  Export CSV
                </button>
                <button
                  className="btn small-btn"
                  onClick={() => void saveCsv("weekly-print-hours", weeklyHoursToCsv(printerReport))}
                >
                  Export weekly hours CSV
                </button>
              </div>
              <PrinterCard row={printerReport.total} currency={ws.currency} isTotal />
              <div className="reports-printer-grid">
                {printerReport.printers.map((row) => (
                  <PrinterCard
                    key={row.companionId}
                    row={row}
                    currency={ws.currency}
                    highlighted={props.focus === row.companionId}
                    onOpenPrinter={() => ws.go("my-printers", row.companionId)}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {section === "materials" && (
        <div className="reports-section">
          <div className="card">
            <div className="reports-card-title">
              <h3>Keep stocked</h3>
              <button
                className="btn small-btn"
                disabled={materialsReport.keepStocked.length === 0}
                onClick={() => void saveCsv("keep-stocked", keepStockedToCsv(materialsReport))}
              >
                Export CSV
              </button>
            </div>
            {materialsReport.keepStocked.length === 0 ? (
              <p className="muted small" style={{ margin: 0 }}>
                No Keep stocked minimums set yet. Open any filament in My filaments to set a minimum spool count or gram reserve.
              </p>
            ) : (
              <div className="reports-table-wrap">
                <table className="reports-table">
                  <thead>
                    <tr>
                      <th>Status</th>
                      <th>Filament</th>
                      <th>Target</th>
                      <th>Unopened</th>
                      <th>Remaining</th>
                      <th>90d burn</th>
                      <th>Days left</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {materialsReport.keepStocked.map((row) => (
                      <tr key={`${row.stashId}|${row.color ?? "*"}`}>
                        <td>
                          <KeepStockedBadge status={row.status} />
                        </td>
                        <td>
                          <button className="linkish" onClick={() => ws.go("my-filaments", row.stashId)}>
                            {row.reagentLabel}
                          </button>
                          {row.color && <span className="muted small"> · {row.color}</span>}
                        </td>
                        <td className="small muted">{fmtTarget(row.target)}</td>
                        <td className="num">{row.unopenedSpools}</td>
                        <td className="num">{fmtGrams(row.remainingG)}</td>
                        <td className="num">{row.burnRateGPerDay > 0 ? `${row.burnRateGPerDay.toFixed(1)} g/d` : "0 g/d"}</td>
                        <td className="num">{fmtDaysLeft(row.daysLeft)}</td>
                        <td className="num">
                          {!inDemo && row.storeUrl && isSafeHttpUrl(row.storeUrl) && (
                            <a
                              className="btn small-btn"
                              href={row.storeUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              Reorder
                            </a>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card">
            <div className="reports-card-title">
              <h3>Usage by material &amp; color ({materialsReport.bounds.label})</h3>
              <button
                className="btn small-btn"
                disabled={materialsReport.usage.length === 0}
                onClick={() => void saveCsv("usage-by-material", usageByMaterialToCsv(materialsReport, ws.currency))}
              >
                Export CSV
              </button>
            </div>
            {materialsReport.usage.length === 0 ? (
              <p className="muted small" style={{ margin: "0 0 6px" }}>
                No SpoolBook-attributed filament usage in this period.
              </p>
            ) : (
              <div className="reports-table-wrap">
                <table className="reports-table">
                  <thead>
                    <tr>
                      <th>Filament</th>
                      <th>Material</th>
                      <th>Color</th>
                      <th>Used</th>
                      <th>Known cost</th>
                      <th>Prints</th>
                      <th>Failed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {materialsReport.usage.map((u) => (
                      <tr key={`${u.reagentId}|${u.color}`}>
                        <td>{u.reagentLabel}</td>
                        <td className="muted">{u.material}</td>
                        <td>{u.color}</td>
                        <td className="num">{fmtGrams(u.grams)}</td>
                        <td className="num">{fmtCostLine(u.grams, u.knownCostG, u.knownCost, ws.currency)}</td>
                        <td className="num">{u.prints}</td>
                        <td className="num">{u.failedGrams > 0 ? fmtGrams(u.failedGrams) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="muted small" style={{ margin: "8px 0 0" }}>
              Prints not started from SpoolBook aren&apos;t attributed to a filament or color
              {materialsReport.unattributedPrints > 0
                ? ` (${materialsReport.unattributedPrints} print${materialsReport.unattributedPrints === 1 ? "" : "s"}, ${fmtGrams(materialsReport.unattributedGrams)} in this period).`
                : "."}
            </p>
          </div>

          <div className="card">
            <div className="reports-card-title">
              <h3>12-month trend (top 5 materials)</h3>
              <button
                className="btn small-btn"
                disabled={materialsReport.trend.series.length === 0}
                onClick={() => void saveCsv("monthly-trend", monthlyTrendToCsv(materialsReport))}
              >
                Export CSV
              </button>
            </div>
            <MaterialTrendChart trend={materialsReport.trend} />
          </div>

          <div className="card">
            <div className="reports-card-title">
              <h3>Stock now</h3>
              <button
                className="btn small-btn"
                disabled={materialsReport.stockNow.length === 0}
                onClick={() => void saveCsv("stock-now", stockNowToCsv(materialsReport))}
              >
                Export CSV
              </button>
            </div>
            {materialsReport.stockNow.length === 0 ? (
              <p className="muted small" style={{ margin: 0 }}>
                No filaments in your stash yet.
              </p>
            ) : (
              <div className="reports-table-wrap">
                <table className="reports-table">
                  <thead>
                    <tr>
                      <th>Filament</th>
                      <th>Material</th>
                      <th>Unopened spools</th>
                      <th>Remaining</th>
                      <th>90d burn rate</th>
                      <th>Days left</th>
                    </tr>
                  </thead>
                  <tbody>
                    {materialsReport.stockNow.map((s) => (
                      <tr key={s.stashId}>
                        <td>
                          <button className="linkish" onClick={() => ws.go("my-filaments", s.stashId)}>
                            {s.reagentLabel}
                          </button>
                        </td>
                        <td className="muted">{s.material}</td>
                        <td className="num">{s.unopenedSpools}</td>
                        <td className="num">{fmtGrams(s.remainingG)}</td>
                        <td className="num">{s.burnRateGPerDay > 0 ? `${s.burnRateGPerDay.toFixed(1)} g/day` : "0 g/day"}</td>
                        <td className="num">{fmtDaysLeft(s.daysLeft)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
