// Pure relation engine for the Lore sidebar (B13 L7).
// Zero DOM/API imports so `node --test` can execute directly.

import { scheduleDueState, type DueState } from "./maintenance.pure.ts";
import { noteMentionsOf, sortNotes } from "./notes.pure.ts";
import { openNotices, sortNotices, type NoticeRec } from "./notices.pure.ts";
import type { PrintRecord } from "./prints.ts";
import {
  evaluateKeepStocked,
  isUnopenedSpool,
  spoolRemainingG,
  type KeepStockedRow,
  type KeepStockedStatus,
} from "./reports.pure.ts";
import { openTickets, sortTickets, type TicketRec } from "./tickets.pure.ts";
import type {
  AlertLog,
  Artifact,
  Companion,
  JournalEntry,
  Maintenance,
  NoteRecord,
  Notice,
  ResolvedReagent,
  SpoolRecord,
  StashFilament,
  StoredRecord,
  Ticket,
} from "./types.ts";

export type LoreContextKind =
  | "companion"
  | "reagent"
  | "stash_filament"
  | "spool"
  | "artifact"
  | "ticket"
  | "print";

export interface LoreContextInput {
  kind: LoreContextKind;
  id: string;
  label?: string;
  reagentId?: string;
  artifactFiles?: string[];
}

export interface RelatedLoreWorkspace {
  companions: StoredRecord<Companion>[];
  stash: StoredRecord<StashFilament>[];
  spools: StoredRecord<SpoolRecord>[];
  reagentById?: Map<string, ResolvedReagent>;
  reagents?: ResolvedReagent[];
  notices: StoredRecord<Notice>[];
  alertLogs: StoredRecord<AlertLog>[];
  tickets: StoredRecord<Ticket>[];
  maintenance: StoredRecord<Maintenance>[];
  notes: StoredRecord<NoteRecord>[];
  journal: StoredRecord<JournalEntry>[];
  prints: StoredRecord<PrintRecord>[];
  artifacts?: Artifact[];
}

export interface LoreSeeAllLink {
  /** Target page passed to `ws.go(page, focus)` (Lore redirects map to Lore tabs). */
  page: "notices" | "tickets" | "maintenance" | "notes" | "prints" | "reports" | "my-printers" | "my-filaments";
  focus?: string;
  label: string;
}

export interface RelatedMaintenanceItem {
  rec: StoredRecord<Maintenance>;
  state: DueState;
}

export interface RelatedPrintItem {
  rec: StoredRecord<PrintRecord>;
  isFailure: boolean;
  topFailureReason?: string;
}

export interface RelatedStockSummary {
  reagentId: string;
  stashId?: string;
  remainingG: number;
  unopenedSpools: number;
  activeSpools: number;
  burnRateGPerDay: number;
  daysLeft: number | null;
  keepStockedStatus: KeepStockedStatus | "unconfigured";
  keepStockedRows: KeepStockedRow[];
  seeAll: LoreSeeAllLink;
}

export interface RelatedSection<T> {
  items: T[];
  total: number;
  seeAll: LoreSeeAllLink;
}

export interface RelatedLoreResult {
  mode: "context" | "general";
  ctx: LoreContextInput | null;
  /** Resolved display title for the sidebar header. */
  title: string;
  /** Count of open alerts + due/overdue maintenance items for the collapsed badge. */
  badgeCount: number;
  alerts: RelatedSection<NoticeRec>;
  tickets: RelatedSection<TicketRec>;
  maintenance: RelatedSection<RelatedMaintenanceItem>;
  notes: RelatedSection<StoredRecord<NoteRecord>>;
  journal: RelatedSection<StoredRecord<JournalEntry>>;
  prints: RelatedSection<RelatedPrintItem>;
  alertHistory: RelatedSection<StoredRecord<AlertLog>>;
  /** Present only for filament contexts (`reagent` / `stash_filament`). */
  stock: RelatedStockSummary | null;
}

const SECTION_LIMIT = 5;
const HISTORY_LIMIT = 3;
const RESOLVED_TICKET_LIMIT = 2;
const DAY_MS = 86_400_000;

interface RunPlanSlot {
  spool?: string;
  used_g?: number;
}

function getRunPlan(p: PrintRecord): RunPlanSlot[] | null {
  if (p.source !== "spoolbook") return null;
  const plan = (p as { plan?: unknown }).plan;
  return Array.isArray(plan) ? (plan as RunPlanSlot[]) : null;
}

function formatReasonWords(key: string): string {
  const idx = key.indexOf(":");
  return (idx >= 0 ? key.slice(idx + 1) : key).trim() || key;
}

function toRelatedPrint(rec: StoredRecord<PrintRecord>): RelatedPrintItem {
  const p = rec.record;
  const isFailure = p.verdict === "failed" || p.status === "error" || p.status === "cancelled";
  const topFailureReason =
    isFailure && Array.isArray(p.reasons) && p.reasons.length > 0
      ? formatReasonWords(p.reasons[0])
      : undefined;
  return { rec, isFailure, ...(topFailureReason ? { topFailureReason } : {}) };
}

function normalizeFileBase(raw: string): { base: string; stem: string } {
  const clean = raw.trim().replace(/\\/g, "/");
  const base = (clean.split("/").pop() ?? clean).toLowerCase();
  const stem = base
    .replace(/\.gcode\.3mf$/i, "")
    .replace(/\.(gcode|bgcode|3mf|stl|obj|step|stp)$/i, "");
  return { base, stem };
}

function buildArtifactFileMatcher(
  artifactId: string,
  artifact: Artifact | undefined,
  extraFiles?: string[],
): { bases: Set<string>; stems: Set<string> } {
  const bases = new Set<string>();
  const stems = new Set<string>();
  const add = (raw?: string | null) => {
    if (!raw || typeof raw !== "string") return;
    const { base, stem } = normalizeFileBase(raw);
    if (base) bases.add(base);
    if (stem && stem.length >= 3) stems.add(stem);
  };
  if (artifact) {
    add(artifact.source?.original_name);
    for (const f of artifact.files ?? []) add(f.path);
    for (const r of artifact.revisions ?? []) add(r.file);
  }
  for (const f of extraFiles ?? []) add(f);
  if (bases.size === 0 && stems.size === 0 && artifactId) {
    add(artifactId);
  }
  return { bases, stems };
}

function printMatchesArtifact(
  p: PrintRecord,
  artifactId: string,
  matcher: { bases: Set<string>; stems: Set<string> },
): boolean {
  if (p.artifact === artifactId) return true;
  if (!p.file) return false;
  const { base, stem } = normalizeFileBase(p.file);
  return matcher.bases.has(base) || (stem.length >= 3 && matcher.stems.has(stem));
}

function maintenanceStatusRank(status: DueState["status"]): number {
  if (status === "overdue") return 0;
  if (status === "due") return 1;
  if (status === "soon") return 2;
  return 3;
}

/**
 * Selects open tickets first (newest opened_at first), then up to 2 most recent
 * resolved tickets (newest resolved_at/opened_at first), capped at `SECTION_LIMIT` (5).
 */
function pickTickets(matching: TicketRec[]): { items: TicketRec[]; total: number } {
  if (matching.length === 0) return { items: [], total: 0 };
  const open = openTickets(matching);
  const resolved = matching
    .filter((t) => t.record.status === "resolved")
    .sort((a, b) => {
      const at = a.record.resolved_at || a.record.opened_at || "";
      const bt = b.record.resolved_at || b.record.opened_at || "";
      return bt.localeCompare(at);
    });
  const openPick = open.slice(0, SECTION_LIMIT);
  const resolvedSlots = Math.min(RESOLVED_TICKET_LIMIT, Math.max(0, SECTION_LIMIT - openPick.length));
  const resolvedPick = resolved.slice(0, resolvedSlots);
  return { items: [...openPick, ...resolvedPick], total: matching.length };
}

function sortByIsoDesc<T>(list: T[], getIso: (item: T) => string): T[] {
  return list.slice().sort((a, b) => getIso(b).localeCompare(getIso(a)));
}

function emptySection<T>(seeAll: LoreSeeAllLink): RelatedSection<T> {
  return { items: [], total: 0, seeAll };
}

function resolveReagent(ws: RelatedLoreWorkspace, id: string): ResolvedReagent | undefined {
  if (ws.reagentById) return ws.reagentById.get(id);
  return ws.reagents?.find((r) => r.id === id);
}

/**
 * Computes all related Lore sections for the currently open record (`ctx`),
 * or the general Lore summary when `ctx` is `null`.
 *
 * Pure function — memoize on `ctx` and workshop arrays in React.
 */
export function relatedLore(
  ctx: LoreContextInput | null,
  ws: RelatedLoreWorkspace,
  nowMs = Date.now(),
): RelatedLoreResult {
  // ---- General Lore summary (no specific record open) -----------------------
  if (!ctx) {
    const allOpenAlerts = sortNotices(openNotices(ws.notices));
    const allOpenTickets = sortTickets(openTickets(ws.tickets));

    // Pre-group prints by companion once so maintenance due calculation is O(P + M)
    // instead of O(M * P) when there are 5,000+ prints.
    const printsByCompanion = new Map<string, PrintRecord[]>();
    if (ws.maintenance.length > 0) {
      for (const p of ws.prints) {
        const cid = p.record.companion;
        let arr = printsByCompanion.get(cid);
        if (!arr) {
          arr = [];
          printsByCompanion.set(cid, arr);
        }
        arr.push(p.record);
      }
    }

    const dueMaint: RelatedMaintenanceItem[] = [];
    let dueOrOverdueCount = 0;
    for (const m of ws.maintenance) {
      const st = scheduleDueState(m.record, printsByCompanion.get(m.record.companion) ?? [], nowMs);
      if (st.status === "overdue" || st.status === "due") dueOrOverdueCount++;
      if (st.status === "overdue" || st.status === "due" || st.status === "soon") {
        dueMaint.push({ rec: m, state: st });
      }
    }
    dueMaint.sort(
      (a, b) =>
        maintenanceStatusRank(a.state.status) - maintenanceStatusRank(b.state.status) ||
        b.state.fraction - a.state.fraction ||
        a.rec.record.task.localeCompare(b.rec.record.task),
    );

    return {
      mode: "general",
      ctx: null,
      title: "Workshop Lore",
      badgeCount: allOpenAlerts.length + dueOrOverdueCount,
      alerts: {
        items: allOpenAlerts.slice(0, SECTION_LIMIT),
        total: allOpenAlerts.length,
        seeAll: { page: "notices", label: "See all alerts" },
      },
      tickets: {
        items: allOpenTickets.slice(0, SECTION_LIMIT),
        total: allOpenTickets.length,
        seeAll: { page: "tickets", label: "See all tickets" },
      },
      maintenance: {
        items: dueMaint.slice(0, SECTION_LIMIT),
        total: dueMaint.length,
        seeAll: { page: "maintenance", label: "See all maintenance" },
      },
      notes: emptySection({ page: "notes", label: "See all notes" }),
      journal: emptySection({ page: "notes", label: "See all journal" }),
      prints: emptySection({ page: "prints", label: "See all prints" }),
      alertHistory: emptySection({ page: "notices", focus: "history", label: "See all alert history" }),
      stock: null,
    };
  }

  // ---- Record-specific context ---------------------------------------------
  const { kind, id } = ctx;

  // 1. Printer (`companion`)
  if (kind === "companion") {
    const comp = ws.companions.find((c) => c.record.id === id)?.record;
    const title = ctx.label || comp?.nickname || id;

    const matchingOpenAlerts = sortNotices(
      openNotices(ws.notices).filter((n) => n.record.about?.printer === id),
    );
    const matchingTickets = ws.tickets.filter((t) => t.record.companion === id);
    const pickedTickets = pickTickets(matchingTickets);

    const printerPrintRecs: StoredRecord<PrintRecord>[] = [];
    const printerPrintsRaw: PrintRecord[] = [];
    for (const p of ws.prints) {
      if (p.record.companion === id) {
        printerPrintRecs.push(p);
        printerPrintsRaw.push(p.record);
      }
    }

    const dueMaint: RelatedMaintenanceItem[] = [];
    let dueOrOverdueCount = 0;
    for (const m of ws.maintenance) {
      if (m.record.companion !== id) continue;
      const st = scheduleDueState(m.record, printerPrintsRaw, nowMs);
      if (st.status === "overdue" || st.status === "due") dueOrOverdueCount++;
      if (st.status === "overdue" || st.status === "due" || st.status === "soon") {
        dueMaint.push({ rec: m, state: st });
      }
    }
    dueMaint.sort(
      (a, b) =>
        maintenanceStatusRank(a.state.status) - maintenanceStatusRank(b.state.status) ||
        b.state.fraction - a.state.fraction ||
        a.rec.record.task.localeCompare(b.rec.record.task),
    );

    const matchingNotes = sortNotes(
      ws.notes.filter((n) => noteMentionsOf(n.record).some((m) => m.kind === "companion" && m.id === id)),
    );
    const matchingJournal = sortByIsoDesc(
      ws.journal.filter((j) => j.record.links?.companion === id),
      (j) => j.record.at || "",
    );
    const recentPrints = sortByIsoDesc(printerPrintRecs, (p) => p.record.start || "")
      .slice(0, SECTION_LIMIT)
      .map(toRelatedPrint);
    const matchingHistory = sortByIsoDesc(
      ws.alertLogs.filter((a) => a.record.about?.printer === id),
      (a) => a.record.at || "",
    );

    return {
      mode: "context",
      ctx,
      title,
      badgeCount: matchingOpenAlerts.length + dueOrOverdueCount,
      alerts: {
        items: matchingOpenAlerts.slice(0, SECTION_LIMIT),
        total: matchingOpenAlerts.length,
        seeAll: { page: "notices", focus: `printer:${id}`, label: "See all" },
      },
      tickets: {
        items: pickedTickets.items,
        total: pickedTickets.total,
        seeAll: { page: "tickets", focus: `printer:${id}`, label: "See all" },
      },
      maintenance: {
        items: dueMaint.slice(0, SECTION_LIMIT),
        total: dueMaint.length,
        seeAll: { page: "maintenance", focus: id, label: "See all" },
      },
      notes: {
        items: matchingNotes.slice(0, SECTION_LIMIT),
        total: matchingNotes.length,
        seeAll: { page: "notes", focus: `mention:companion:${id}`, label: "See all" },
      },
      journal: {
        items: matchingJournal.slice(0, SECTION_LIMIT),
        total: matchingJournal.length,
        seeAll: { page: "my-printers", focus: id, label: "See all" },
      },
      prints: {
        items: recentPrints,
        total: printerPrintRecs.length,
        seeAll: { page: "prints", focus: id, label: "See all" },
      },
      alertHistory: {
        items: matchingHistory.slice(0, HISTORY_LIMIT),
        total: matchingHistory.length,
        seeAll: { page: "notices", focus: `history:${id}`, label: "See all" },
      },
      stock: null,
    };
  }

  // 2. Filament (`reagent` / `stash_filament`)
  if (kind === "reagent" || kind === "stash_filament") {
    const stashRec = ws.stash.find(
      (s) => s.record.id === id || s.record.reagent_id === id || (ctx.reagentId && s.record.reagent_id === ctx.reagentId),
    );
    const reagentId = ctx.reagentId ?? stashRec?.record.reagent_id ?? id;
    const stashId = stashRec?.record.id;
    const resolved = resolveReagent(ws, reagentId);
    const title =
      ctx.label ||
      (resolved ? `${resolved.reagent.brand} ${resolved.reagent.name}` : reagentId);

    const filamentSpools: SpoolRecord[] = [];
    const spoolIds = new Set<string>();
    const activeSpoolList: SpoolRecord[] = [];
    for (const s of ws.spools) {
      if (s.record.reagent_id === reagentId) {
        filamentSpools.push(s.record);
        spoolIds.add(s.record.id);
        if (!s.record.emptied) activeSpoolList.push(s.record);
      }
    }

    const matchingOpenAlerts = sortNotices(
      openNotices(ws.notices).filter((n) => {
        const ab = n.record.about;
        if (ab?.spool && spoolIds.has(ab.spool)) return true;
        if (n.record.kind === "restock" && stashId && n.record.link?.focus === stashId) return true;
        return false;
      }),
    );

    const matchingTickets = ws.tickets.filter((t) => {
      const links = t.record.links;
      if (!links) return false;
      if (links.reagent === reagentId) return true;
      if (links.spool && spoolIds.has(links.spool)) return true;
      return false;
    });
    const pickedTickets = pickTickets(matchingTickets);

    const matchingNotes = sortNotes(
      ws.notes.filter((n) =>
        noteMentionsOf(n.record).some(
          (m) =>
            (m.kind === "reagent" && m.id === reagentId) ||
            (m.kind === "stash_filament" && (m.id === id || (stashId !== undefined && m.id === stashId))) ||
            (m.kind === "spool" && spoolIds.has(m.id)),
        ),
      ),
    );

    const matchingJournal = sortByIsoDesc(
      ws.journal.filter((j) => {
        const l = j.record.links;
        return l?.reagent === reagentId || (!!l?.spool && spoolIds.has(l.spool));
      }),
      (j) => j.record.at || "",
    );

    // Recent prints: SpoolBook runs (`source === "spoolbook"`) that used any of this filament's spools.
    const matchingPrintRecs: StoredRecord<PrintRecord>[] = [];
    const matchingPrintsRaw: PrintRecord[] = [];
    let burn90G = 0;
    const start90 = nowMs - 90 * DAY_MS;
    if (spoolIds.size > 0) {
      for (const p of ws.prints) {
        const plan = getRunPlan(p.record);
        if (!plan) continue;
        let usedHere = false;
        let runG = 0;
        for (const slot of plan) {
          if (slot.spool && spoolIds.has(slot.spool)) {
            usedHere = true;
            if (typeof slot.used_g === "number" && Number.isFinite(slot.used_g) && slot.used_g > 0) {
              runG += slot.used_g;
            }
          }
        }
        if (usedHere) {
          matchingPrintRecs.push(p);
          matchingPrintsRaw.push(p.record);
          if (runG > 0) {
            const t = Date.parse(p.record.start);
            if (Number.isFinite(t) && t >= start90 && t <= nowMs) {
              burn90G += runG;
            }
          }
        }
      }
    }
    const recentPrints = sortByIsoDesc(matchingPrintRecs, (p) => p.record.start || "")
      .slice(0, SECTION_LIMIT)
      .map(toRelatedPrint);

    const matchingHistory = sortByIsoDesc(
      ws.alertLogs.filter((a) => !!a.record.about?.spool && spoolIds.has(a.record.about.spool)),
      (a) => a.record.at || "",
    );

    // Stock summary (reusing L6 reports.pure.ts functions)
    const remainingG = activeSpoolList.reduce((acc, s) => acc + spoolRemainingG(s), 0);
    const unopenedSpools = activeSpoolList.filter(isUnopenedSpool).length;
    const burnRateGPerDay = burn90G / 90;
    const daysLeft = burnRateGPerDay > 0 ? remainingG / burnRateGPerDay : null;

    const keepStockedRows = stashRec
      ? evaluateKeepStocked(
          [stashRec.record],
          filamentSpools,
          matchingPrintsRaw,
          resolved ? [resolved] : [],
          nowMs,
        )
      : [];
    const keepStockedStatus: KeepStockedStatus | "unconfigured" =
      keepStockedRows.length > 0 ? keepStockedRows[0].status : "unconfigured";

    const hasRecord = Boolean(stashRec || resolved || filamentSpools.length > 0);
    const stock: RelatedStockSummary | null = hasRecord
      ? {
          reagentId,
          ...(stashId ? { stashId } : {}),
          remainingG,
          unopenedSpools,
          activeSpools: activeSpoolList.length,
          burnRateGPerDay,
          daysLeft,
          keepStockedStatus,
          keepStockedRows,
          seeAll: { page: "reports", focus: "materials", label: "Materials report" },
        }
      : null;

    return {
      mode: "context",
      ctx,
      title,
      badgeCount: matchingOpenAlerts.length,
      alerts: {
        items: matchingOpenAlerts.slice(0, SECTION_LIMIT),
        total: matchingOpenAlerts.length,
        seeAll: { page: "notices", label: "See all" },
      },
      tickets: {
        items: pickedTickets.items,
        total: pickedTickets.total,
        seeAll: { page: "tickets", label: "See all" },
      },
      maintenance: emptySection({ page: "maintenance", label: "See all" }),
      notes: {
        items: matchingNotes.slice(0, SECTION_LIMIT),
        total: matchingNotes.length,
        seeAll: { page: "notes", focus: `mention:reagent:${reagentId}`, label: "See all" },
      },
      journal: {
        items: matchingJournal.slice(0, SECTION_LIMIT),
        total: matchingJournal.length,
        seeAll: { page: "notes", focus: "group:filaments", label: "See all" },
      },
      prints: {
        items: recentPrints,
        total: matchingPrintRecs.length,
        seeAll: { page: "prints", label: "See all" },
      },
      alertHistory: {
        items: matchingHistory.slice(0, HISTORY_LIMIT),
        total: matchingHistory.length,
        seeAll: { page: "notices", focus: "history", label: "See all" },
      },
      stock,
    };
  }

  // 3. Spool (`spool`)
  if (kind === "spool") {
    const spool = ws.spools.find((s) => s.record.id === id)?.record;
    const resolved = spool ? resolveReagent(ws, spool.reagent_id) : undefined;
    const title =
      ctx.label ||
      (spool
        ? `${resolved ? `${resolved.reagent.brand} ${resolved.reagent.name}` : spool.reagent_id} · ${spool.color}`
        : id);

    const matchingOpenAlerts = sortNotices(
      openNotices(ws.notices).filter((n) => n.record.about?.spool === id),
    );
    const matchingTickets = ws.tickets.filter((t) => t.record.links?.spool === id);
    const pickedTickets = pickTickets(matchingTickets);
    const matchingNotes = sortNotes(
      ws.notes.filter((n) => noteMentionsOf(n.record).some((m) => m.kind === "spool" && m.id === id)),
    );
    const matchingJournal = sortByIsoDesc(
      ws.journal.filter((j) => j.record.links?.spool === id),
      (j) => j.record.at || "",
    );

    const matchingPrintRecs: StoredRecord<PrintRecord>[] = [];
    for (const p of ws.prints) {
      const plan = getRunPlan(p.record);
      if (plan && plan.some((slot) => slot.spool === id)) {
        matchingPrintRecs.push(p);
      }
    }
    const recentPrints = sortByIsoDesc(matchingPrintRecs, (p) => p.record.start || "")
      .slice(0, SECTION_LIMIT)
      .map(toRelatedPrint);

    const matchingHistory = sortByIsoDesc(
      ws.alertLogs.filter((a) => a.record.about?.spool === id),
      (a) => a.record.at || "",
    );

    return {
      mode: "context",
      ctx,
      title,
      badgeCount: matchingOpenAlerts.length,
      alerts: {
        items: matchingOpenAlerts.slice(0, SECTION_LIMIT),
        total: matchingOpenAlerts.length,
        seeAll: { page: "notices", label: "See all" },
      },
      tickets: {
        items: pickedTickets.items,
        total: pickedTickets.total,
        seeAll: { page: "tickets", label: "See all" },
      },
      maintenance: emptySection({ page: "maintenance", label: "See all" }),
      notes: {
        items: matchingNotes.slice(0, SECTION_LIMIT),
        total: matchingNotes.length,
        seeAll: { page: "notes", focus: `mention:spool:${id}`, label: "See all" },
      },
      journal: {
        items: matchingJournal.slice(0, SECTION_LIMIT),
        total: matchingJournal.length,
        seeAll: { page: "notes", focus: "group:filaments", label: "See all" },
      },
      prints: {
        items: recentPrints,
        total: matchingPrintRecs.length,
        seeAll: { page: "prints", label: "See all" },
      },
      alertHistory: {
        items: matchingHistory.slice(0, HISTORY_LIMIT),
        total: matchingHistory.length,
        seeAll: { page: "notices", focus: "history", label: "See all" },
      },
      stock: null,
    };
  }

  // 4. Vault artifact (`artifact`)
  if (kind === "artifact") {
    const artifact = ws.artifacts?.find((a) => a.id === id);
    const title = ctx.label || artifact?.title || id;
    const matcher = buildArtifactFileMatcher(id, artifact, ctx.artifactFiles);

    const matchingOpenAlerts = sortNotices(
      openNotices(ws.notices).filter((n) => {
        if (n.record.about?.artifact === id) return true;
        if (n.record.about?.file) {
          const { base, stem } = normalizeFileBase(n.record.about.file);
          return matcher.bases.has(base) || (stem.length >= 3 && matcher.stems.has(stem));
        }
        return false;
      }),
    );

    const matchingTickets = ws.tickets.filter((t) => t.record.links?.artifact === id);
    const pickedTickets = pickTickets(matchingTickets);

    const matchingNotes = sortNotes(
      ws.notes.filter((n) => noteMentionsOf(n.record).some((m) => m.kind === "artifact" && m.id === id)),
    );

    const matchingJournal = sortByIsoDesc(
      ws.journal.filter((j) => (j.record.links as Record<string, unknown> | undefined)?.artifact === id),
      (j) => j.record.at || "",
    );

    const matchingPrintRecs: StoredRecord<PrintRecord>[] = [];
    for (const p of ws.prints) {
      if (printMatchesArtifact(p.record, id, matcher)) {
        matchingPrintRecs.push(p);
      }
    }
    const recentPrints = sortByIsoDesc(matchingPrintRecs, (p) => p.record.start || "")
      .slice(0, SECTION_LIMIT)
      .map(toRelatedPrint);

    const matchingHistory = sortByIsoDesc(
      ws.alertLogs.filter((a) => {
        if (a.record.about?.artifact === id) return true;
        if (a.record.about?.file) {
          const { base, stem } = normalizeFileBase(a.record.about.file);
          return matcher.bases.has(base) || (stem.length >= 3 && matcher.stems.has(stem));
        }
        return false;
      }),
      (a) => a.record.at || "",
    );

    return {
      mode: "context",
      ctx,
      title,
      badgeCount: matchingOpenAlerts.length,
      alerts: {
        items: matchingOpenAlerts.slice(0, SECTION_LIMIT),
        total: matchingOpenAlerts.length,
        seeAll: { page: "notices", label: "See all" },
      },
      tickets: {
        items: pickedTickets.items,
        total: pickedTickets.total,
        seeAll: { page: "tickets", label: "See all" },
      },
      maintenance: emptySection({ page: "maintenance", label: "See all" }),
      notes: {
        items: matchingNotes.slice(0, SECTION_LIMIT),
        total: matchingNotes.length,
        seeAll: { page: "notes", focus: `mention:artifact:${id}`, label: "See all" },
      },
      journal: {
        items: matchingJournal.slice(0, SECTION_LIMIT),
        total: matchingJournal.length,
        seeAll: { page: "notes", label: "See all" },
      },
      prints: {
        items: recentPrints,
        total: matchingPrintRecs.length,
        seeAll: { page: "prints", label: "See all" },
      },
      alertHistory: {
        items: matchingHistory.slice(0, HISTORY_LIMIT),
        total: matchingHistory.length,
        seeAll: { page: "notices", focus: "history", label: "See all" },
      },
      stock: null,
    };
  }

  // 5. Ticket (`ticket`)
  if (kind === "ticket") {
    const ticket = ws.tickets.find((t) => t.record.id === id)?.record;
    const title = ctx.label || ticket?.title || id;
    const compId = ticket?.companion;

    const matchingOpenAlerts = compId
      ? sortNotices(openNotices(ws.notices).filter((n) => n.record.about?.printer === compId))
      : [];
    const matchingNotes = sortNotes(
      ws.notes.filter((n) => noteMentionsOf(n.record).some((m) => m.kind === "ticket" && m.id === id)),
    );
    const matchingJournal = compId
      ? sortByIsoDesc(
          ws.journal.filter((j) => j.record.links?.companion === compId),
          (j) => j.record.at || "",
        )
      : [];
    const matchingPrintRecs = ticket?.links?.print
      ? ws.prints.filter((p) => p.record.id === ticket.links!.print)
      : compId
        ? ws.prints.filter((p) => p.record.companion === compId)
        : [];
    const recentPrints = sortByIsoDesc(matchingPrintRecs, (p) => p.record.start || "")
      .slice(0, SECTION_LIMIT)
      .map(toRelatedPrint);
    const matchingHistory = compId
      ? sortByIsoDesc(
          ws.alertLogs.filter((a) => a.record.about?.printer === compId),
          (a) => a.record.at || "",
        )
      : [];

    return {
      mode: "context",
      ctx,
      title,
      badgeCount: matchingOpenAlerts.length,
      alerts: {
        items: matchingOpenAlerts.slice(0, SECTION_LIMIT),
        total: matchingOpenAlerts.length,
        seeAll: { page: "notices", focus: compId ? `printer:${compId}` : undefined, label: "See all" },
      },
      tickets: emptySection({ page: "tickets", focus: compId ? `printer:${compId}` : undefined, label: "See all" }),
      maintenance: emptySection({ page: "maintenance", focus: compId, label: "See all" }),
      notes: {
        items: matchingNotes.slice(0, SECTION_LIMIT),
        total: matchingNotes.length,
        seeAll: { page: "notes", focus: `mention:ticket:${id}`, label: "See all" },
      },
      journal: {
        items: matchingJournal.slice(0, SECTION_LIMIT),
        total: matchingJournal.length,
        seeAll: compId ? { page: "my-printers", focus: compId, label: "See all" } : { page: "notes", label: "See all" },
      },
      prints: {
        items: recentPrints,
        total: matchingPrintRecs.length,
        seeAll: { page: "prints", focus: compId, label: "See all" },
      },
      alertHistory: {
        items: matchingHistory.slice(0, HISTORY_LIMIT),
        total: matchingHistory.length,
        seeAll: { page: "notices", focus: compId ? `history:${compId}` : "history", label: "See all" },
      },
      stock: null,
    };
  }

  // 6. Print (`print`)
  const printRec = ws.prints.find((p) => p.record.id === id)?.record;
  const title = ctx.label || printRec?.file || id;
  const compId = printRec?.companion;
  const artId = printRec?.artifact;

  const matchingOpenAlerts = printRec
    ? sortNotices(
        openNotices(ws.notices).filter(
          (n) =>
            (compId && n.record.about?.printer === compId) ||
            (artId && n.record.about?.artifact === artId) ||
            (printRec.file && n.record.about?.file === printRec.file),
        ),
      )
    : [];
  const matchingTickets = printRec
    ? ws.tickets.filter(
        (t) =>
          t.record.links?.print === id ||
          (artId && t.record.links?.artifact === artId) ||
          (compId && t.record.companion === compId),
      )
    : [];
  const pickedTickets = pickTickets(matchingTickets);
  const matchingNotes = sortNotes(
    ws.notes.filter((n) => noteMentionsOf(n.record).some((m) => m.kind === "print" && m.id === id)),
  );
  const matchingJournal = compId
    ? sortByIsoDesc(
        ws.journal.filter((j) => j.record.links?.companion === compId),
        (j) => j.record.at || "",
      )
    : [];
  const matchingHistory = printRec
    ? sortByIsoDesc(
        ws.alertLogs.filter(
          (a) =>
            (compId && a.record.about?.printer === compId) ||
            (artId && a.record.about?.artifact === artId) ||
            (printRec.file && a.record.about?.file === printRec.file),
        ),
        (a) => a.record.at || "",
      )
    : [];

  return {
    mode: "context",
    ctx,
    title,
    badgeCount: matchingOpenAlerts.length,
    alerts: {
      items: matchingOpenAlerts.slice(0, SECTION_LIMIT),
      total: matchingOpenAlerts.length,
      seeAll: { page: "notices", focus: compId ? `printer:${compId}` : undefined, label: "See all" },
    },
    tickets: {
      items: pickedTickets.items,
      total: pickedTickets.total,
      seeAll: { page: "tickets", focus: compId ? `printer:${compId}` : undefined, label: "See all" },
    },
    maintenance: emptySection({ page: "maintenance", focus: compId, label: "See all" }),
    notes: {
      items: matchingNotes.slice(0, SECTION_LIMIT),
      total: matchingNotes.length,
      seeAll: { page: "notes", focus: `mention:print:${id}`, label: "See all" },
    },
    journal: {
      items: matchingJournal.slice(0, SECTION_LIMIT),
      total: matchingJournal.length,
      seeAll: compId ? { page: "my-printers", focus: compId, label: "See all" } : { page: "notes", label: "See all" },
    },
    prints: emptySection({ page: "prints", focus: compId, label: "See all" }),
    alertHistory: {
      items: matchingHistory.slice(0, HISTORY_LIMIT),
      total: matchingHistory.length,
      seeAll: { page: "notices", focus: compId ? `history:${compId}` : "history", label: "See all" },
    },
    stock: null,
  };
}
