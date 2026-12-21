// Pure report & Keep stocked calculations (B13 L6).
// No DOM/Vite/api imports so `node --test` can execute directly.

import { scheduleDueState } from "./maintenance.pure.ts";
import type { PrintRecord } from "./prints.ts";
import type {
  Companion,
  JournalEntry,
  KeepStocked,
  Maintenance,
  Notice,
  Reagent,
  ResolvedReagent,
  SpoolRecord,
  StashFilament,
  StoredRecord,
  Ticket,
} from "./types.ts";

export type ReportPeriod = "30d" | "90d" | "12m" | "ytd";

export const REPORT_PERIODS: { id: ReportPeriod; label: string }[] = [
  { id: "30d", label: "Last 30 days" },
  { id: "90d", label: "Last 90 days" },
  { id: "12m", label: "Last 12 months" },
  { id: "ytd", label: "This year" },
];

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const DEFAULT_WEIGHT_G = 1000;

export interface PeriodBounds {
  period: ReportPeriod;
  label: string;
  startMs: number;
  endMs: number;
  startIso: string;
  endIso: string;
}

export interface RunPlanSlot {
  index?: number;
  slot?: number;
  spool?: string;
  material?: string;
  color?: string;
  planned_g?: number;
  used_g?: number;
}

/** Local pure slug helper matching `util.slugify`. */
function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Validates an external URL strictly to `http:` or `https:`. */
export function isSafeHttpUrl(url?: string | null): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Extracts a safe `http:`/`https:` store URL from a reagent if one is present. */
export function reagentStoreUrl(reagent?: Reagent): string | undefined {
  if (!reagent) return undefined;
  const direct = [reagent.store_url, reagent.buy_url, reagent.url];
  for (const cand of direct) {
    if (typeof cand === "string" && isSafeHttpUrl(cand)) return cand.trim();
  }
  const sources = reagent.sources ?? [];
  const preferredKinds = new Set(["vendor_page", "store", "shop", "retail"]);
  for (const s of sources) {
    if (preferredKinds.has(s.kind) && isSafeHttpUrl(s.url)) return s.url.trim();
  }
  return undefined;
}

/** Computes UTC period boundaries `[startMs, endMs]`. */
export function periodBounds(period: ReportPeriod, nowMs = Date.now()): PeriodBounds {
  const endMs = nowMs;
  let startMs: number;
  if (period === "30d") {
    startMs = endMs - 30 * DAY_MS;
  } else if (period === "90d") {
    startMs = endMs - 90 * DAY_MS;
  } else if (period === "12m") {
    const d = new Date(endMs);
    d.setUTCFullYear(d.getUTCFullYear() - 1);
    startMs = d.getTime();
  } else {
    const d = new Date(endMs);
    startMs = Date.UTC(d.getUTCFullYear(), 0, 1, 0, 0, 0, 0);
  }
  const label = REPORT_PERIODS.find((p) => p.id === period)?.label ?? period;
  return {
    period,
    label,
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}

/** True when a print's `start` timestamp falls in `[startMs, endMs]` (UTC). */
export function printInPeriod(p: PrintRecord, startMs: number, endMs: number): boolean {
  const t = Date.parse(p.start);
  return Number.isFinite(t) && t >= startMs && t <= endMs;
}

/**
 * Cost per gram of a spool:
 * 1. `spool.price / spool.weight_g` when both are set (`weight_g > 0`, `price >= 0`).
 * 2. Else stash filament's `price / weight_g` (weight from spool if > 0, else 1000 g).
 * 3. Else `null` (unknown — never zero).
 */
export function spoolCostPerGram(
  spool: SpoolRecord | undefined,
  stashByReagentId: Map<string, StashFilament>,
): number | null {
  if (!spool) return null;
  const spoolWeight = typeof spool.weight_g === "number" && Number.isFinite(spool.weight_g) && spool.weight_g > 0 ? spool.weight_g : null;
  if (typeof spool.price === "number" && Number.isFinite(spool.price) && spool.price >= 0 && spoolWeight !== null) {
    return spool.price / spoolWeight;
  }
  const stash = stashByReagentId.get(spool.reagent_id);
  if (stash && typeof stash.price === "number" && Number.isFinite(stash.price) && stash.price >= 0) {
    const weight = spoolWeight ?? DEFAULT_WEIGHT_G;
    return stash.price / weight;
  }
  return null;
}

export interface SlotAttribution {
  spoolId?: string;
  reagentId?: string;
  color?: string;
  material?: string;
  grams: number;
  knownCost: number | null;
}

export interface PrintOutput {
  isSpoolBookRun: boolean;
  totalG: number;
  knownCostG: number;
  knownCost: number;
  slots: SlotAttribution[];
}

function getRunPlan(p: PrintRecord): RunPlanSlot[] | null {
  if (p.source !== "spoolbook") return null;
  const plan = (p as { plan?: unknown }).plan;
  return Array.isArray(plan) ? (plan as RunPlanSlot[]) : null;
}

/**
 * Computes grams and known cost for one print:
 * - SpoolBook runs: sum `plan[].used_g` with each slot's `spool` for exact cost.
 * - Other prints: `used_g_you ?? used_g` with unknown cost (never guesses a spool).
 */
export function printGramsAndCost(
  p: PrintRecord,
  spoolById: Map<string, SpoolRecord>,
  stashByReagentId: Map<string, StashFilament>,
): PrintOutput {
  const plan = getRunPlan(p);
  if (plan) {
    let totalG = 0;
    let knownCostG = 0;
    let knownCost = 0;
    const slots: SlotAttribution[] = [];
    for (const slot of plan) {
      const g = typeof slot.used_g === "number" && Number.isFinite(slot.used_g) && slot.used_g > 0 ? slot.used_g : 0;
      if (g <= 0) continue;
      const spool = slot.spool ? spoolById.get(slot.spool) : undefined;
      const cpg = spoolCostPerGram(spool, stashByReagentId);
      totalG += g;
      if (cpg !== null) {
        knownCostG += g;
        knownCost += g * cpg;
      }
      slots.push({
        spoolId: slot.spool,
        reagentId: spool?.reagent_id,
        color: spool?.color ?? slot.color,
        material: slot.material,
        grams: g,
        knownCost: cpg !== null ? g * cpg : null,
      });
    }
    return { isSpoolBookRun: true, totalG, knownCostG, knownCost, slots };
  }

  const raw = p.used_g_you !== undefined ? p.used_g_you : p.used_g;
  const g = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : 0;
  return {
    isSpoolBookRun: false,
    totalG: g,
    knownCostG: 0,
    knownCost: 0,
    slots: [],
  };
}

/** Merges overlapping `[start, end]` intervals and returns total duration in milliseconds. */
export function mergeIntervalsMs(intervals: [number, number][]): number {
  const valid = intervals
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a)
    .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  if (valid.length === 0) return 0;
  let total = 0;
  let [curStart, curEnd] = valid[0];
  for (let i = 1; i < valid.length; i++) {
    const [a, b] = valid[i];
    if (a <= curEnd) {
      if (b > curEnd) curEnd = b;
    } else {
      total += curEnd - curStart;
      curStart = a;
      curEnd = b;
    }
  }
  total += curEnd - curStart;
  return total;
}

/**
 * Computes merged downtime hours for `companionId` within `[startMs, endMs]`.
 * Each ticket with `down === true` contributes `[down_from ?? opened_at, down_to ?? resolved_at ?? now]`,
 * clipped to `[startMs, endMs]` and merged so overlapping tickets are not double-counted.
 */
export function downtimeHours(
  tickets: Ticket[],
  companionId: string,
  startMs: number,
  endMs: number,
  nowMs = Date.now(),
): number {
  if (endMs <= startMs) return 0;
  const clipped: [number, number][] = [];
  for (const t of tickets) {
    if (t.companion !== companionId || !t.down) continue;
    const rawStart = Date.parse(t.down_from ?? t.opened_at);
    const rawEnd = t.down_to ? Date.parse(t.down_to) : t.resolved_at ? Date.parse(t.resolved_at) : nowMs;
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const lo = Math.max(rawStart, startMs);
    const hi = Math.min(rawEnd, endMs);
    if (hi > lo) clipped.push([lo, hi]);
  }
  return mergeIntervalsMs(clipped) / HOUR_MS;
}

/** Finds the earliest known timestamp for a printer (created_at or first print start). */
export function printerOriginMs(companion: Companion, allPrints: PrintRecord[]): number | null {
  let earliest: number | null = null;
  const consider = (iso?: unknown) => {
    if (typeof iso !== "string") return;
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return;
    if (earliest === null || t < earliest) earliest = t;
  };
  consider(companion.created_at);
  for (const p of allPrints) {
    if (p.companion === companion.id) consider(p.start);
  }
  return earliest;
}

export interface FailureReasonCount {
  cause: string;
  count: number;
}

export interface WeeklyHoursBucket {
  weekStartIso: string;
  hours: number;
}

export interface PrinterReportRow {
  companionId: string;
  nickname: string;
  model: string;
  /** Completed prints NOT overridden with `verdict: "failed"`. */
  completed: number;
  /** Prints where printer reported `completed` but user set `verdict: "failed"`. */
  markedFailedWhenDone: number;
  cancelled: number;
  error: number;
  /** `completed + markedFailedWhenDone + cancelled + error`. */
  totalPrints: number;
  /** `completed / totalPrints` (0..1), or `null` when no decided prints. */
  successRate: number | null;
  printHours: number;
  totalG: number;
  knownCostG: number;
  knownCost: number;
  effectiveStartIso: string;
  periodHours: number;
  downtimeHours: number;
  availableHours: number;
  /** `(periodHours - downtimeHours) / periodHours * 100`, or `null` if `periodHours === 0`. */
  uptimePct: number | null;
  /** `printHours / availableHours * 100`, or `null` if `availableHours <= 0`. */
  utilizationPct: number | null;
  maintenanceDone: number;
  maintenanceOverdue: number;
  topFailureReasons: FailureReasonCount[];
  weeklyHours: WeeklyHoursBucket[];
}

export interface PrinterReport {
  bounds: PeriodBounds;
  printers: PrinterReportRow[];
  total: PrinterReportRow;
}

export interface ReportInputs {
  companions: Companion[];
  prints: PrintRecord[];
  tickets: Ticket[];
  spools: SpoolRecord[];
  stash: StashFilament[];
  journal: JournalEntry[];
  maintenance: Maintenance[];
  reagents?: ResolvedReagent[];
}

function parseJournalMs(at: string): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return Date.parse(`${at}T00:00:00Z`);
  return Date.parse(at);
}

function buildWeeklyBuckets(prints: PrintRecord[], startMs: number, endMs: number): WeeklyHoursBucket[] {
  if (endMs <= startMs) return [];
  const count = Math.max(1, Math.ceil((endMs - startMs) / WEEK_MS));
  const buckets: WeeklyHoursBucket[] = [];
  for (let i = 0; i < count; i++) {
    buckets.push({
      weekStartIso: new Date(startMs + i * WEEK_MS).toISOString().slice(0, 10),
      hours: 0,
    });
  }
  for (const p of prints) {
    const t = Date.parse(p.start);
    if (!Number.isFinite(t) || t < startMs || t > endMs) continue;
    const idx = Math.min(count - 1, Math.floor((t - startMs) / WEEK_MS));
    if (typeof p.print_s === "number" && Number.isFinite(p.print_s) && p.print_s > 0) {
      buckets[idx].hours += p.print_s / 3600;
    }
  }
  return buckets;
}

function extractCausePrefix(reason: string): string {
  const idx = reason.indexOf(":");
  return (idx >= 0 ? reason.slice(0, idx) : reason).trim().toLowerCase();
}

/** Builds the Printer report (one row per printer + a total row) for `period`. */
export function buildPrinterReport(inputs: ReportInputs, period: ReportPeriod, nowMs = Date.now()): PrinterReport {
  const bounds = periodBounds(period, nowMs);
  const spoolById = new Map(inputs.spools.map((s) => [s.id, s]));
  const stashByReagentId = new Map(inputs.stash.map((s) => [s.reagent_id, s]));
  const periodPrints = inputs.prints.filter((p) => printInPeriod(p, bounds.startMs, bounds.endMs));

  const combinedReasons = new Map<string, number>();
  const rows: PrinterReportRow[] = [];

  const sortedCompanions = [...inputs.companions].sort((a, b) => a.nickname.localeCompare(b.nickname));

  for (const c of sortedCompanions) {
    const origin = printerOriginMs(c, inputs.prints);
    const effectiveStartMs = origin !== null ? Math.max(bounds.startMs, Math.min(origin, bounds.endMs)) : bounds.startMs;
    const periodH = Math.max(0, (bounds.endMs - effectiveStartMs) / HOUR_MS);
    const downH = downtimeHours(inputs.tickets, c.id, effectiveStartMs, bounds.endMs, nowMs);
    const availH = Math.max(0, periodH - downH);

    const myPrints = periodPrints.filter((p) => p.companion === c.id);
    let completed = 0;
    let markedFailedWhenDone = 0;
    let cancelled = 0;
    let error = 0;
    let printSec = 0;
    let totalG = 0;
    let knownCostG = 0;
    let knownCost = 0;
    const reasonCounts = new Map<string, number>();

    for (const p of myPrints) {
      if (p.status === "completed") {
        if (p.verdict === "failed") markedFailedWhenDone += 1;
        else completed += 1;
      } else if (p.status === "cancelled") {
        cancelled += 1;
      } else if (p.status === "error") {
        error += 1;
      }
      if (typeof p.print_s === "number" && Number.isFinite(p.print_s) && p.print_s > 0) {
        printSec += p.print_s;
      }
      const out = printGramsAndCost(p, spoolById, stashByReagentId);
      totalG += out.totalG;
      knownCostG += out.knownCostG;
      knownCost += out.knownCost;

      for (const r of p.reasons ?? []) {
        const cause = extractCausePrefix(r);
        if (!cause) continue;
        reasonCounts.set(cause, (reasonCounts.get(cause) ?? 0) + 1);
        combinedReasons.set(cause, (combinedReasons.get(cause) ?? 0) + 1);
      }
    }

    const totalPrints = completed + markedFailedWhenDone + cancelled + error;
    const printHours = printSec / 3600;

    let maintenanceDone = 0;
    for (const j of inputs.journal) {
      if (j.links?.companion !== c.id) continue;
      if (!j.text || !j.text.startsWith("Maintenance done:")) continue;
      const jt = parseJournalMs(j.at);
      if (Number.isFinite(jt) && jt >= bounds.startMs && jt <= bounds.endMs) {
        maintenanceDone += 1;
      }
    }

    let maintenanceOverdue = 0;
    for (const m of inputs.maintenance) {
      if (m.companion !== c.id) continue;
      if (scheduleDueState(m, inputs.prints, nowMs).status === "overdue") {
        maintenanceOverdue += 1;
      }
    }

    const topFailureReasons = [...reasonCounts.entries()]
      .map(([cause, count]) => ({ cause, count }))
      .sort((a, b) => b.count - a.count || a.cause.localeCompare(b.cause));

    rows.push({
      companionId: c.id,
      nickname: c.nickname,
      model: c.model,
      completed,
      markedFailedWhenDone,
      cancelled,
      error,
      totalPrints,
      successRate: totalPrints > 0 ? completed / totalPrints : null,
      printHours,
      totalG,
      knownCostG,
      knownCost,
      effectiveStartIso: new Date(effectiveStartMs).toISOString(),
      periodHours: periodH,
      downtimeHours: downH,
      availableHours: availH,
      uptimePct: periodH > 0 ? (availH / periodH) * 100 : null,
      utilizationPct: availH > 0 ? (printHours / availH) * 100 : null,
      maintenanceDone,
      maintenanceOverdue,
      topFailureReasons,
      weeklyHours: buildWeeklyBuckets(myPrints, bounds.startMs, bounds.endMs),
    });
  }

  // Aggregate total row across all printers.
  const sum = <K extends keyof PrinterReportRow>(k: K) =>
    rows.reduce((acc, r) => acc + (r[k] as number), 0);

  const totCompleted = sum("completed");
  const totMarkedFailed = sum("markedFailedWhenDone");
  const totCancelled = sum("cancelled");
  const totError = sum("error");
  const totPrints = totCompleted + totMarkedFailed + totCancelled + totError;
  const totPrintHours = sum("printHours");
  const totPeriodHours = sum("periodHours");
  const totDownHours = sum("downtimeHours");
  const totAvailHours = sum("availableHours");

  const total: PrinterReportRow = {
    companionId: "__total__",
    nickname: "All printers",
    model: `${rows.length} printer${rows.length === 1 ? "" : "s"}`,
    completed: totCompleted,
    markedFailedWhenDone: totMarkedFailed,
    cancelled: totCancelled,
    error: totError,
    totalPrints: totPrints,
    successRate: totPrints > 0 ? totCompleted / totPrints : null,
    printHours: totPrintHours,
    totalG: sum("totalG"),
    knownCostG: sum("knownCostG"),
    knownCost: sum("knownCost"),
    effectiveStartIso: bounds.startIso,
    periodHours: totPeriodHours,
    downtimeHours: totDownHours,
    availableHours: totAvailHours,
    uptimePct: totPeriodHours > 0 ? (totAvailHours / totPeriodHours) * 100 : null,
    utilizationPct: totAvailHours > 0 ? (totPrintHours / totAvailHours) * 100 : null,
    maintenanceDone: sum("maintenanceDone"),
    maintenanceOverdue: sum("maintenanceOverdue"),
    topFailureReasons: [...combinedReasons.entries()]
      .map(([cause, count]) => ({ cause, count }))
      .sort((a, b) => b.count - a.count || a.cause.localeCompare(b.cause)),
    weeklyHours: buildWeeklyBuckets(periodPrints, bounds.startMs, bounds.endMs),
  };

  return { bounds, printers: rows, total };
}

// ---- Materials report & Keep stocked ----------------------------------------

/** True when a spool counts as unopened: not opened, and remaining_g >= 95% of weight_g (or unset). */
export function isUnopenedSpool(s: SpoolRecord): boolean {
  if (s.emptied || s.opened) return false;
  if (s.remaining_g === undefined) return true;
  const full = typeof s.weight_g === "number" && s.weight_g > 0 ? s.weight_g : DEFAULT_WEIGHT_G;
  return s.remaining_g >= 0.95 * full;
}

/** Remaining grams on an active (non-emptied) spool. */
export function spoolRemainingG(s: SpoolRecord): number {
  if (s.emptied) return 0;
  if (typeof s.remaining_g === "number" && Number.isFinite(s.remaining_g)) return Math.max(0, s.remaining_g);
  const full = typeof s.weight_g === "number" && Number.isFinite(s.weight_g) && s.weight_g > 0 ? s.weight_g : DEFAULT_WEIGHT_G;
  return full;
}

export interface MaterialUsageRow {
  reagentId: string;
  reagentLabel: string;
  material: string;
  color: string;
  grams: number;
  knownCost: number;
  knownCostG: number;
  prints: number;
  failedGrams: number;
}

export interface MaterialTrendSeries {
  material: string;
  totalGrams: number;
  monthlyGrams: number[];
}

export interface MaterialTrend {
  /** 12 UTC months `YYYY-MM`, oldest first. */
  months: string[];
  series: MaterialTrendSeries[];
}

export interface StockNowRow {
  stashId: string;
  reagentId: string;
  reagentLabel: string;
  material: string;
  unopenedSpools: number;
  remainingG: number;
  /** Grams used in the last 90 days ÷ 90. */
  burnRateGPerDay: number;
  /** `remainingG / burnRateGPerDay`, or `null` when burn rate is 0. */
  daysLeft: number | null;
}

export type KeepStockedStatus = "ok" | "low" | "out";

export interface KeepStockedRow {
  stashId: string;
  reagentId: string;
  reagentLabel: string;
  /** Set when this row is a per-color minimum; undefined for filament-wide. */
  color?: string;
  target: KeepStocked;
  unopenedSpools: number;
  remainingG: number;
  burnRateGPerDay: number;
  daysLeft: number | null;
  status: KeepStockedStatus;
  storeUrl?: string;
}

export interface MaterialsReport {
  bounds: PeriodBounds;
  usage: MaterialUsageRow[];
  unattributedPrints: number;
  unattributedGrams: number;
  trend: MaterialTrend;
  stockNow: StockNowRow[];
  keepStocked: KeepStockedRow[];
}

function hasValidKeepStocked(ks?: KeepStocked): ks is KeepStocked {
  if (!ks) return false;
  const s = typeof ks.min_spools === "number" && Number.isFinite(ks.min_spools) && ks.min_spools > 0;
  const g = typeof ks.min_g === "number" && Number.isFinite(ks.min_g) && ks.min_g > 0;
  return s || g;
}

/** Computes 90-day burn grams per reagent and per `(reagent, lowerColor)` from SpoolBook runs. */
function computeBurn90d(
  prints: PrintRecord[],
  spoolById: Map<string, SpoolRecord>,
  nowMs: number,
): { byReagent: Map<string, number>; byColor: Map<string, number> } {
  const start90 = nowMs - 90 * DAY_MS;
  const byReagent = new Map<string, number>();
  const byColor = new Map<string, number>();
  for (const p of prints) {
    if (!printInPeriod(p, start90, nowMs)) continue;
    const plan = getRunPlan(p);
    if (!plan) continue;
    for (const slot of plan) {
      const g = typeof slot.used_g === "number" && Number.isFinite(slot.used_g) && slot.used_g > 0 ? slot.used_g : 0;
      if (g <= 0 || !slot.spool) continue;
      const sp = spoolById.get(slot.spool);
      if (!sp) continue;
      byReagent.set(sp.reagent_id, (byReagent.get(sp.reagent_id) ?? 0) + g);
      const ck = `${sp.reagent_id}|${sp.color.toLowerCase()}`;
      byColor.set(ck, (byColor.get(ck) ?? 0) + g);
    }
  }
  return { byReagent, byColor };
}

function stockStatus(unopenedSpools: number, remainingG: number, target: KeepStocked): KeepStockedStatus {
  if (remainingG <= 0 && unopenedSpools === 0) return "out";
  const lowSpools = typeof target.min_spools === "number" && target.min_spools > 0 && unopenedSpools < target.min_spools;
  const lowGrams = typeof target.min_g === "number" && target.min_g > 0 && remainingG < target.min_g;
  if (lowSpools || lowGrams) return "low";
  return "ok";
}

function reagentLabelOf(reagentId: string, reagentById: Map<string, Reagent>): string {
  const r = reagentById.get(reagentId);
  return r ? `${r.brand} ${r.name}` : reagentId;
}

function reagentMaterialOf(reagentId: string, reagentById: Map<string, Reagent>, fallback?: string): string {
  const r = reagentById.get(reagentId);
  return r?.material || r?.family || fallback || "Unknown";
}

/** Evaluates every filament-wide and per-color `keep_stocked` target. */
export function evaluateKeepStocked(
  stash: StashFilament[],
  spools: SpoolRecord[],
  prints: PrintRecord[],
  reagents: ResolvedReagent[] = [],
  nowMs = Date.now(),
): KeepStockedRow[] {
  const spoolById = new Map(spools.map((s) => [s.id, s]));
  const reagentById = new Map(reagents.map((r) => [r.id, r.reagent]));
  const burn = computeBurn90d(prints, spoolById, nowMs);
  const rows: KeepStockedRow[] = [];

  for (const st of stash) {
    const label = reagentLabelOf(st.reagent_id, reagentById);
    const storeUrl = reagentStoreUrl(reagentById.get(st.reagent_id));
    const mySpools = spools.filter((s) => s.reagent_id === st.reagent_id && !s.emptied);

    for (const c of st.colors) {
      if (!hasValidKeepStocked(c.keep_stocked)) continue;
      const colorSpools = mySpools.filter((s) => s.color.toLowerCase() === c.name.toLowerCase());
      const unopenedSpools = colorSpools.filter(isUnopenedSpool).length;
      const remainingG = colorSpools.reduce((acc, s) => acc + spoolRemainingG(s), 0);
      const burnRate = (burn.byColor.get(`${st.reagent_id}|${c.name.toLowerCase()}`) ?? 0) / 90;
      const daysLeft = burnRate > 0 ? remainingG / burnRate : null;
      rows.push({
        stashId: st.id,
        reagentId: st.reagent_id,
        reagentLabel: label,
        color: c.name,
        target: c.keep_stocked,
        unopenedSpools,
        remainingG,
        burnRateGPerDay: burnRate,
        daysLeft,
        status: stockStatus(unopenedSpools, remainingG, c.keep_stocked),
        ...(storeUrl ? { storeUrl } : {}),
      });
    }

    if (hasValidKeepStocked(st.keep_stocked)) {
      const unopenedSpools = mySpools.filter(isUnopenedSpool).length;
      const remainingG = mySpools.reduce((acc, s) => acc + spoolRemainingG(s), 0);
      const burnRate = (burn.byReagent.get(st.reagent_id) ?? 0) / 90;
      const daysLeft = burnRate > 0 ? remainingG / burnRate : null;
      rows.push({
        stashId: st.id,
        reagentId: st.reagent_id,
        reagentLabel: label,
        target: st.keep_stocked,
        unopenedSpools,
        remainingG,
        burnRateGPerDay: burnRate,
        daysLeft,
        status: stockStatus(unopenedSpools, remainingG, st.keep_stocked),
        ...(storeUrl ? { storeUrl } : {}),
      });
    }
  }

  const rank: Record<KeepStockedStatus, number> = { out: 0, low: 1, ok: 2 };
  return rows.sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      a.reagentLabel.localeCompare(b.reagentLabel) ||
      (a.color ?? "").localeCompare(b.color ?? ""),
  );
}

/** Builds the Materials report (usage by material+color, 12-month top-5 trend, Stock now, Keep stocked). */
export function buildMaterialsReport(inputs: ReportInputs, period: ReportPeriod, nowMs = Date.now()): MaterialsReport {
  const bounds = periodBounds(period, nowMs);
  const spoolById = new Map(inputs.spools.map((s) => [s.id, s]));
  const stashByReagentId = new Map(inputs.stash.map((s) => [s.reagent_id, s]));
  const reagentById = new Map((inputs.reagents ?? []).map((r) => [r.id, r.reagent]));

  // 1. Usage by reagent + color in period.
  const usageMap = new Map<
    string,
    {
      reagentId: string;
      color: string;
      material: string;
      grams: number;
      knownCost: number;
      knownCostG: number;
      failedGrams: number;
      printIds: Set<string>;
    }
  >();
  let unattributedPrints = 0;
  let unattributedGrams = 0;

  for (const p of inputs.prints) {
    if (!printInPeriod(p, bounds.startMs, bounds.endMs)) continue;
    const out = printGramsAndCost(p, spoolById, stashByReagentId);
    if (!out.isSpoolBookRun) {
      unattributedPrints += 1;
      unattributedGrams += out.totalG;
      continue;
    }
    const isFailed = p.status === "error" || p.status === "cancelled" || p.verdict === "failed";
    let anyAttributed = false;
    for (const slot of out.slots) {
      if (!slot.reagentId) {
        unattributedGrams += slot.grams;
        continue;
      }
      anyAttributed = true;
      const color = slot.color || "Unknown";
      const key = `${slot.reagentId}|${color.toLowerCase()}`;
      let entry = usageMap.get(key);
      if (!entry) {
        entry = {
          reagentId: slot.reagentId,
          color,
          material: reagentMaterialOf(slot.reagentId, reagentById, slot.material),
          grams: 0,
          knownCost: 0,
          knownCostG: 0,
          failedGrams: 0,
          printIds: new Set<string>(),
        };
        usageMap.set(key, entry);
      }
      entry.grams += slot.grams;
      if (slot.knownCost !== null) {
        entry.knownCost += slot.knownCost;
        entry.knownCostG += slot.grams;
      }
      if (isFailed) entry.failedGrams += slot.grams;
      entry.printIds.add(p.id);
    }
    if (!anyAttributed && out.totalG > 0) unattributedPrints += 1;
  }

  const usage: MaterialUsageRow[] = [...usageMap.values()]
    .map((e) => ({
      reagentId: e.reagentId,
      reagentLabel: reagentLabelOf(e.reagentId, reagentById),
      material: e.material,
      color: e.color,
      grams: e.grams,
      knownCost: e.knownCost,
      knownCostG: e.knownCostG,
      prints: e.printIds.size,
      failedGrams: e.failedGrams,
    }))
    .sort((a, b) => b.grams - a.grams || a.reagentLabel.localeCompare(b.reagentLabel));

  // 2. 12-month trend for top 5 materials (always last 12 UTC months ending with nowMs's month).
  const nowDate = new Date(nowMs);
  const months: string[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() - i, 1));
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    months.push(ym);
  }
  const monthIdx = new Map(months.map((m, idx) => [m, idx]));
  const matMonths = new Map<string, number[]>();

  for (const p of inputs.prints) {
    const t = Date.parse(p.start);
    if (!Number.isFinite(t)) continue;
    const d = new Date(t);
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const idx = monthIdx.get(ym);
    if (idx === undefined) continue;
    const plan = getRunPlan(p);
    if (!plan) continue;
    for (const slot of plan) {
      const g = typeof slot.used_g === "number" && Number.isFinite(slot.used_g) && slot.used_g > 0 ? slot.used_g : 0;
      if (g <= 0) continue;
      const sp = slot.spool ? spoolById.get(slot.spool) : undefined;
      if (!sp) continue;
      const mat = reagentMaterialOf(sp.reagent_id, reagentById, slot.material);
      let arr = matMonths.get(mat);
      if (!arr) {
        arr = new Array<number>(12).fill(0);
        matMonths.set(mat, arr);
      }
      arr[idx] += g;
    }
  }

  const series: MaterialTrendSeries[] = [...matMonths.entries()]
    .map(([material, monthlyGrams]) => ({
      material,
      totalGrams: monthlyGrams.reduce((a, b) => a + b, 0),
      monthlyGrams,
    }))
    .filter((s) => s.totalGrams > 0)
    .sort((a, b) => b.totalGrams - a.totalGrams || a.material.localeCompare(b.material))
    .slice(0, 5);

  // 3. Stock now per stash filament.
  const burn = computeBurn90d(inputs.prints, spoolById, nowMs);
  const stockNow: StockNowRow[] = inputs.stash
    .map((st) => {
      const mySpools = inputs.spools.filter((s) => s.reagent_id === st.reagent_id && !s.emptied);
      const unopenedSpools = mySpools.filter(isUnopenedSpool).length;
      const remainingG = mySpools.reduce((acc, s) => acc + spoolRemainingG(s), 0);
      const burnRate = (burn.byReagent.get(st.reagent_id) ?? 0) / 90;
      const daysLeft = burnRate > 0 ? remainingG / burnRate : null;
      return {
        stashId: st.id,
        reagentId: st.reagent_id,
        reagentLabel: reagentLabelOf(st.reagent_id, reagentById),
        material: reagentMaterialOf(st.reagent_id, reagentById),
        unopenedSpools,
        remainingG,
        burnRateGPerDay: burnRate,
        daysLeft,
      };
    })
    .sort((a, b) => {
      if (a.daysLeft !== null && b.daysLeft !== null) return a.daysLeft - b.daysLeft;
      if (a.daysLeft !== null) return -1;
      if (b.daysLeft !== null) return 1;
      return a.reagentLabel.localeCompare(b.reagentLabel);
    });

  // 4. Keep stocked table.
  const keepStocked = evaluateKeepStocked(inputs.stash, inputs.spools, inputs.prints, inputs.reagents, nowMs);

  return {
    bounds,
    usage,
    unattributedPrints,
    unattributedGrams,
    trend: { months, series },
    stockNow,
    keepStocked,
  };
}

// ---- Restock notices (Keeper condition notices) -----------------------------

export function restockNoticeId(stashId: string, color?: string): string {
  return color ? slug(`restock-${stashId}-${color}`) : slug(`restock-${stashId}`);
}

/**
 * Produces desired `restock` condition notices (`level: "info"`) for every
 * Keep stocked filament or color currently `low` or `out`.
 */
export function planRestockNotices(
  stash: StoredRecord<StashFilament>[],
  spools: StoredRecord<SpoolRecord>[],
  prints: PrintRecord[],
  reagents: ResolvedReagent[] = [],
  nowMs = Date.now(),
): Notice[] {
  const iso = new Date(nowMs).toISOString();
  const rows = evaluateKeepStocked(
    stash.map((s) => s.record),
    spools.map((s) => s.record),
    prints,
    reagents,
    nowMs,
  );
  const out: Notice[] = [];
  for (const row of rows) {
    if (row.status === "ok") continue;
    const id = restockNoticeId(row.stashId, row.color);
    const name = row.color ? `${row.reagentLabel} (${row.color})` : row.reagentLabel;
    const spoolWord = row.unopenedSpools === 1 ? "1 unopened spool" : `${row.unopenedSpools} unopened spools`;
    const leftText = `${spoolWord}, ${Math.round(row.remainingG)} g left`;
    const daysText = row.daysLeft !== null ? `about ${Math.round(row.daysLeft)} days left` : "days left: —";
    const notice: Notice = {
      id,
      kind: "restock",
      level: "info",
      mode: "condition",
      title: row.status === "out" ? `${name} is out of stock` : `Time to reorder ${name}`,
      text: `${leftText} (${daysText}).`,
      at: iso,
      link: { page: "my-filaments", focus: row.stashId, label: "Open the filament" },
      ...(row.storeUrl ? { external: { url: row.storeUrl, label: "Reorder" } } : {}),
    };
    out.push(notice);
  }
  return out;
}

// ---- CSV export helpers (B13 L6b) -------------------------------------------

export type CsvValue = string | number | boolean | null | undefined;

const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

function roundNum(n: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

/**
 * Formats one RFC 4180 CSV cell.
 * - `null` / `undefined` / non-finite numbers become an empty cell `""`.
 * - Numbers stay unquoted plain decimals (`.` decimal, including negative numbers).
 * - Strings starting with `=`, `+`, `-`, `@`, `\t`, or `\r` get a leading `'`
 *   to prevent spreadsheet formula injection.
 * - Fields containing `,`, `"`, `\n`, or `\r` are wrapped in `"` with `"` doubled.
 */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  let s = String(value);
  if (FORMULA_TRIGGER.test(s)) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Encodes headers + rows as RFC 4180 CSV with UTF-8 BOM and CRLF line endings. */
export function toCsv(headers: string[], rows: CsvValue[][]): string {
  const lines = [headers.map(csvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(csvCell).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** Default export filename: `spoolbook-<report>-<period>-<yyyy-mm-dd>.<ext>`. */
export function exportFilename(
  report: string,
  period: ReportPeriod,
  ext: "csv" | "pdf",
  nowMs = Date.now(),
): string {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  return `spoolbook-${slug(report)}-${period}-${day}.${ext}`;
}

function currencyColSuffix(currency?: string): string {
  const clean = (currency || "USD").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  return clean || "usd";
}

/** 1. Printer report CSV: one row per printer (plus total) with every card stat + period. */
export function printerReportToCsv(report: PrinterReport, currency = "USD"): string {
  const cur = currencyColSuffix(currency);
  const headers = [
    "printer_id",
    "printer",
    "model",
    "period",
    "period_start",
    "period_end",
    "total_prints",
    "completed",
    "marked_failed_when_done",
    "cancelled",
    "error",
    "success_rate_pct",
    "print_hours",
    "filament_g",
    "known_cost_g",
    `known_cost_${cur}`,
    "period_hours",
    "downtime_hours",
    "available_hours",
    "uptime_pct",
    "utilization_pct",
    "maintenance_done",
    "maintenance_overdue",
    "top_failure_reasons",
  ];
  const allRows = [...report.printers, report.total];
  const rows: CsvValue[][] = allRows.map((r) => [
    r.companionId,
    r.nickname,
    r.model,
    report.bounds.period,
    report.bounds.startIso,
    report.bounds.endIso,
    r.totalPrints,
    r.completed,
    r.markedFailedWhenDone,
    r.cancelled,
    r.error,
    r.successRate !== null ? roundNum(r.successRate * 100, 1) : null,
    roundNum(r.printHours, 2),
    roundNum(r.totalG, 1),
    roundNum(r.knownCostG, 1),
    r.knownCostG > 0 ? roundNum(r.knownCost, 2) : null,
    roundNum(r.periodHours, 2),
    roundNum(r.downtimeHours, 2),
    roundNum(r.availableHours, 2),
    r.uptimePct !== null ? roundNum(r.uptimePct, 1) : null,
    r.utilizationPct !== null ? roundNum(r.utilizationPct, 1) : null,
    r.maintenanceDone,
    r.maintenanceOverdue,
    r.topFailureReasons.map((f) => `${f.cause} (${f.count})`).join("; "),
  ]);
  return toCsv(headers, rows);
}

/** 2. Weekly print hours CSV: one row per (printer, week) plus All printers. */
export function weeklyHoursToCsv(report: PrinterReport): string {
  const headers = ["printer_id", "printer", "period", "week_start", "print_hours"];
  const rows: CsvValue[][] = [];
  for (const r of [...report.printers, report.total]) {
    for (const b of r.weeklyHours) {
      rows.push([r.companionId, r.nickname, report.bounds.period, b.weekStartIso, roundNum(b.hours, 2)]);
    }
  }
  return toCsv(headers, rows);
}

/** 3. Usage by material and color CSV. */
export function usageByMaterialToCsv(report: MaterialsReport, currency = "USD"): string {
  const cur = currencyColSuffix(currency);
  const headers = [
    "period",
    "period_start",
    "period_end",
    "reagent_id",
    "filament",
    "material",
    "color",
    "used_g",
    "known_cost_g",
    `known_cost_${cur}`,
    "prints",
    "failed_g",
  ];
  const rows: CsvValue[][] = report.usage.map((u) => [
    report.bounds.period,
    report.bounds.startIso,
    report.bounds.endIso,
    u.reagentId,
    u.reagentLabel,
    u.material,
    u.color,
    roundNum(u.grams, 1),
    roundNum(u.knownCostG, 1),
    u.knownCostG > 0 ? roundNum(u.knownCost, 2) : null,
    u.prints,
    roundNum(u.failedGrams, 1),
  ]);
  return toCsv(headers, rows);
}

/** 4. Monthly trend CSV (12-month top 5 materials). */
export function monthlyTrendToCsv(report: MaterialsReport): string {
  const headers = ["month", ...report.trend.series.map((s) => `${s.material}_g`)];
  const rows: CsvValue[][] = report.trend.months.map((ym, mIdx) => [
    ym,
    ...report.trend.series.map((s) => roundNum(s.monthlyGrams[mIdx] ?? 0, 1)),
  ]);
  return toCsv(headers, rows);
}

/** 5. Stock now CSV. */
export function stockNowToCsv(report: MaterialsReport): string {
  const headers = [
    "reagent_id",
    "filament",
    "material",
    "unopened_spools",
    "remaining_g",
    "burn_rate_g_per_day",
    "days_left",
  ];
  const rows: CsvValue[][] = report.stockNow.map((s) => [
    s.reagentId,
    s.reagentLabel,
    s.material,
    s.unopenedSpools,
    roundNum(s.remainingG, 1),
    roundNum(s.burnRateGPerDay, 2),
    s.daysLeft !== null ? roundNum(s.daysLeft, 1) : null,
  ]);
  return toCsv(headers, rows);
}

/** 6. Keep stocked CSV. */
export function keepStockedToCsv(report: MaterialsReport): string {
  const headers = [
    "status",
    "reagent_id",
    "filament",
    "color",
    "min_spools",
    "min_g",
    "unopened_spools",
    "remaining_g",
    "burn_rate_g_per_day",
    "days_left",
    "store_url",
  ];
  const rows: CsvValue[][] = report.keepStocked.map((k) => [
    k.status,
    k.reagentId,
    k.reagentLabel,
    k.color ?? "",
    k.target.min_spools ?? null,
    k.target.min_g ?? null,
    k.unopenedSpools,
    roundNum(k.remainingG, 1),
    roundNum(k.burnRateGPerDay, 2),
    k.daysLeft !== null ? roundNum(k.daysLeft, 1) : null,
    k.storeUrl && isSafeHttpUrl(k.storeUrl) ? k.storeUrl : "",
  ]);
  return toCsv(headers, rows);
}
