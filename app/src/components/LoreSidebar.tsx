import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { ALERT_HOW_LABEL, logAndClearNotice } from "../alertlog";
import { useCurrentLoreContext, type LoreContext } from "../loreContext";
import {
  relatedLore,
  type LoreContextKind,
  type LoreSeeAllLink,
  type RelatedLoreResult,
} from "../loreRelated.pure";
import { clearNotice, NOTICE_KINDS, type NoticeRec } from "../notices";
import { buildMentionCandidates } from "../notes";
import { formatMention } from "../notes.pure";
import { TICKET_KIND_LABEL, type TicketRec } from "../tickets";
import { showWhen } from "../time";
import type { Artifact, NoteMentionKind, NoteRecord, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";
import Icon from "./Icon";
import { NoteEditor } from "./lore/Notes";
import { NewTicketModal } from "./lore/Tickets";

const STORAGE_KEY = "spoolbook.loreSidebar.open";

const CONTEXT_KIND_LABEL: Record<LoreContextKind, string> = {
  companion: "Printer",
  reagent: "Filament",
  stash_filament: "Filament",
  spool: "Spool",
  artifact: "Vault",
  ticket: "Ticket",
  print: "Print",
};

const KEEP_STOCKED_LABEL: Record<string, string> = {
  ok: "Stocked",
  low: "Running low",
  order: "Reorder now",
  unconfigured: "Not tracked",
};

function readStoredOpen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeStoredOpen(open: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, open ? "1" : "0");
  } catch {
    // Private browsing or storage unavailable.
  }
}

/**
 * Manages the Lore sidebar open/closed state (persisted per device)
 * and registers the global `Cmd/Ctrl+L` toggle shortcut.
 */
export function useLoreSidebar() {
  const [open, setOpenState] = useState<boolean>(() => readStoredOpen());

  const setOpen = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setOpenState((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      writeStoredOpen(value);
      return value;
    });
  }, []);

  const toggle = useCallback(() => setOpen((v) => !v), [setOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  return { open, setOpen, toggle };
}

/** Memoized wrapper around `relatedLore(ctx, ws)`. */
export function useRelatedLore(): { ctx: LoreContext | null; result: RelatedLoreResult } {
  const ws = useWorkshop();
  const ctx = useCurrentLoreContext();

  const result = useMemo(
    () =>
      relatedLore(ctx, {
        companions: ws.companions,
        stash: ws.stash,
        spools: ws.spools,
        reagentById: ws.reagentById,
        notices: ws.notices,
        alertLogs: ws.alertLogs,
        tickets: ws.tickets,
        maintenance: ws.maintenance,
        notes: ws.notes,
        journal: ws.journal,
        prints: ws.prints,
      }),
    [
      ctx,
      ws.companions,
      ws.stash,
      ws.spools,
      ws.reagentById,
      ws.notices,
      ws.alertLogs,
      ws.tickets,
      ws.maintenance,
      ws.notes,
      ws.journal,
      ws.prints,
    ],
  );

  return { ctx, result };
}

/** Header/shell button that toggles the Lore sidebar and displays the collapsed alert/due badge. */
export function LoreSidebarToggle(props: {
  open: boolean;
  onToggle: () => void;
  compact?: boolean;
}) {
  const { result } = useRelatedLore();
  const count = result.badgeCount;

  return (
    <button
      type="button"
      className={`lore-toggle-btn ${props.open ? "open" : ""} ${props.compact ? "compact" : ""}`}
      aria-expanded={props.open}
      aria-controls="lore-sidebar-panel"
      aria-label={count > 0 ? `Lore, ${count} need attention` : "Lore"}
      title={props.open ? "Hide Lore sidebar (⌘L / Ctrl+L)" : "Show Lore sidebar (⌘L / Ctrl+L)"}
      onClick={props.onToggle}
    >
      <Icon name="tome" size={16} />
      <span className="lore-toggle-label">Lore</span>
      {count > 0 && (
        <span
          className="lore-toggle-badge"
          aria-label={`${count} open alert${count === 1 ? "" : "s"} or due item${count === 1 ? "" : "s"}`}
        >
          {count > 99 ? "99+" : count}
        </span>
      )}
    </button>
  );
}

function prefillMentionFor(ctx: LoreContext | null, title: string): string {
  if (!ctx) return "";
  const mentionKind: NoteMentionKind = ctx.kind;
  return `${formatMention(title || ctx.id, mentionKind, ctx.id)} `;
}

function formatGrams(g: number): string {
  if (!Number.isFinite(g) || g <= 0) return "0 g";
  if (g >= 1000) return `${(g / 1000).toFixed(2).replace(/\.?0+$/, "")} kg`;
  return `${Math.round(g)} g`;
}

function formatDaysLeft(days: number | null): string {
  if (days === null || !Number.isFinite(days)) return "No recent burn";
  if (days < 1) return "< 1 day left";
  if (days >= 365) return `${Math.round(days / 30)} mo left`;
  return `~${Math.round(days)} d left`;
}

/** Collapsible right-hand Lore panel on desktop; bottom sheet on narrow windows and phones. */
export default function LoreSidebar(props: { open: boolean; onClose: () => void }) {
  const ws = useWorkshop();
  const { ctx, result } = useRelatedLore();
  const [busyNotice, setBusyNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [noteModalOpen, setNoteModalOpen] = useState(false);
  const [ticketModalOpen, setTicketModalOpen] = useState(false);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);

  // Lazy-load Vault artifacts only when the user opens "+ Note" so the sidebar stays fast.
  useEffect(() => {
    if (!noteModalOpen) return;
    let alive = true;
    api
      .vaultList()
      .then((list) => {
        if (alive) setArtifacts(list.map((x) => x.record));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [noteModalOpen]);

  // Close sheet/panel on Escape when no nested modal is open.
  useEffect(() => {
    if (!props.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !noteModalOpen && !ticketModalOpen) {
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.open, props.onClose, noteModalOpen, ticketModalOpen]);

  const candidates = useMemo(
    () => (noteModalOpen ? buildMentionCandidates(ws, artifacts) : []),
    [noteModalOpen, ws, artifacts],
  );

  const companionName = useCallback(
    (id?: string) => {
      if (!id) return "";
      return ws.companions.find((c) => c.record.id === id)?.record.nickname ?? id;
    },
    [ws.companions],
  );

  const navigate = useCallback(
    (link: LoreSeeAllLink) => {
      ws.go(link.page, link.focus);
      // On narrow viewports, close the bottom sheet so the user sees the target tab immediately.
      if (typeof window !== "undefined" && window.innerWidth < 900) {
        props.onClose();
      }
    },
    [ws, props],
  );

  const handleLogAndClear = async (n: NoticeRec) => {
    setBusyNotice(n.record.id);
    setActionError(null);
    try {
      if (n.record.about?.printer) {
        await logAndClearNotice(n);
      } else {
        await clearNotice(n);
      }
      await ws.reload();
    } catch (e) {
      setActionError(String(e));
    } finally {
      setBusyNotice(null);
    }
  };

  if (!props.open) return null;

  const hasAnySection =
    Boolean(result.stock) ||
    result.alerts.items.length > 0 ||
    result.tickets.items.length > 0 ||
    result.maintenance.items.length > 0 ||
    result.notes.items.length > 0 ||
    result.journal.items.length > 0 ||
    result.prints.items.length > 0 ||
    result.alertHistory.items.length > 0;

  const kindLabel = ctx ? CONTEXT_KIND_LABEL[ctx.kind] : "Workshop";
  const canWrite = Boolean(ws.status?.library);

  return (
    <>
      <div className="lore-sheet-backdrop" aria-hidden="true" onClick={props.onClose} />
      <aside
        id="lore-sidebar-panel"
        className="lore-sidebar"
        aria-label={`Lore for ${result.title}`}
      >
        <div className="lore-sheet-handle" aria-hidden="true" />
        <header className="lore-sidebar-head">
          <div className="lore-sidebar-title-wrap">
            <span className="lore-kind-pill">{kindLabel}</span>
            <h2 className="lore-sidebar-title" title={result.title}>
              {result.title}
            </h2>
          </div>
          <button
            type="button"
            className="lore-close-btn"
            aria-label="Close Lore sidebar"
            title="Close (⌘L / Ctrl+L)"
            onClick={props.onClose}
          >
            ×
          </button>
        </header>

        <div className="lore-quick-actions">
          <button
            type="button"
            className="btn ghost lore-qa-btn"
            onClick={() => { ws.go("notices"); props.onClose(); }}
          >
            All notifications
          </button>
        {canWrite && (
          <>
            <button
              type="button"
              className="btn ghost lore-qa-btn"
              onClick={() => setNoteModalOpen(true)}
            >
              + Note
            </button>
            {ctx?.kind === "companion" && (
              <button
                type="button"
                className="btn ghost lore-qa-btn"
                onClick={() => setTicketModalOpen(true)}
              >
                Open ticket
              </button>
            )}
          </>
        )}
        </div>

        {actionError && (
          <div className="notice error lore-sidebar-err" role="alert">
            <span>{actionError.replace(/^Error: /, "")}</span>
          </div>
        )}

        <div className="lore-sidebar-body">
          {/* 1. Stock (filaments only) */}
          {result.stock && (
            <section className="lore-sec">
              <div className="lore-sec-head">
                <h3>Stock</h3>
                <button
                  type="button"
                  className="lore-see-all"
                  onClick={() => navigate(result.stock!.seeAll)}
                >
                  {result.stock.seeAll.label}
                </button>
              </div>
              <div className="lore-stock-card">
                <div className="lore-stock-top">
                  <strong className="lore-stock-grams">{formatGrams(result.stock.remainingG)}</strong>
                  <span className={`lore-pill lore-stock-${result.stock.keepStockedStatus}`}>
                    {KEEP_STOCKED_LABEL[result.stock.keepStockedStatus] ?? result.stock.keepStockedStatus}
                  </span>
                </div>
                <div className="lore-stock-meta">
                  <span>
                    {result.stock.activeSpools} active · {result.stock.unopenedSpools} unopened
                  </span>
                  <span>{formatDaysLeft(result.stock.daysLeft)}</span>
                </div>
              </div>
            </section>
          )}

          {/* 2. Open alerts */}
          {result.alerts.items.length > 0 && (
            <section className="lore-sec">
              <div className="lore-sec-head">
                <h3>
                  Open alerts <span className="lore-sec-count">{result.alerts.total}</span>
                </h3>
                <button
                  type="button"
                  className="lore-see-all"
                  onClick={() => navigate(result.alerts.seeAll)}
                >
                  {result.alerts.seeAll.label}
                </button>
              </div>
              <ul className="lore-list">
                {result.alerts.items.map((n) => {
                  const rec = n.record;
                  const meta = NOTICE_KINDS[rec.kind] ?? NOTICE_KINDS.other;
                  const hasPrinter = Boolean(rec.about?.printer);
                  return (
                    <li key={rec.id} className={`lore-item lore-alert-${rec.level}`}>
                      <div className="lore-item-top">
                        <span className="lore-item-title">{rec.title || meta.label}</span>
                        <span className="lore-item-when">{showWhen(rec.at)}</span>
                      </div>
                      {rec.text && <p className="lore-item-sub">{rec.text}</p>}
                      {canWrite && (
                        <div className="lore-item-actions">
                          <button
                            type="button"
                            className="lore-mini-btn"
                            disabled={busyNotice === rec.id}
                            onClick={() => handleLogAndClear(n)}
                          >
                            {busyNotice === rec.id
                              ? "Saving…"
                              : hasPrinter
                                ? "Log and Clear"
                                : "Clear"}
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* 3. Maintenance (printers + general) */}
          {result.maintenance.items.length > 0 && (
            <section className="lore-sec">
              <div className="lore-sec-head">
                <h3>
                  Maintenance <span className="lore-sec-count">{result.maintenance.total}</span>
                </h3>
                <button
                  type="button"
                  className="lore-see-all"
                  onClick={() => navigate(result.maintenance.seeAll)}
                >
                  {result.maintenance.seeAll.label}
                </button>
              </div>
              <ul className="lore-list">
                {result.maintenance.items.map(({ rec, state }) => (
                  <li key={rec.record.id} className="lore-item">
                    <div className="lore-item-top">
                      <span className="lore-item-title">{rec.record.task}</span>
                      <span className={`lore-pill lore-maint-${state.status}`}>{state.status}</span>
                    </div>
                    <p className="lore-item-sub">
                      {result.mode === "general" ? `${companionName(rec.record.companion)} · ` : ""}
                      {state.reason}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* 4. Tickets */}
          {result.tickets.items.length > 0 && (
            <section className="lore-sec">
              <div className="lore-sec-head">
                <h3>
                  Tickets <span className="lore-sec-count">{result.tickets.total}</span>
                </h3>
                <button
                  type="button"
                  className="lore-see-all"
                  onClick={() => navigate(result.tickets.seeAll)}
                >
                  {result.tickets.seeAll.label}
                </button>
              </div>
              <ul className="lore-list">
                {result.tickets.items.map((t) => {
                  const rec = t.record;
                  return (
                    <li key={rec.id} className="lore-item">
                      <button
                        type="button"
                        className="lore-item-link"
                        onClick={() => navigate({ page: "tickets", focus: rec.id, label: rec.title })}
                      >
                        <div className="lore-item-top">
                          <span className="lore-item-title">{rec.title}</span>
                          <span className={`lore-pill lore-ticket-${rec.status}`}>{rec.status}</span>
                        </div>
                        <p className="lore-item-sub">
                          {TICKET_KIND_LABEL[rec.kind] ?? rec.kind}
                          {rec.down && rec.status === "open" ? " · Printer down" : ""}
                          {result.mode === "general" ? ` · ${companionName(rec.companion)}` : ""}
                        </p>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* 5. Notes */}
          {result.notes.items.length > 0 && (
            <section className="lore-sec">
              <div className="lore-sec-head">
                <h3>
                  Notes <span className="lore-sec-count">{result.notes.total}</span>
                </h3>
                <button
                  type="button"
                  className="lore-see-all"
                  onClick={() => navigate(result.notes.seeAll)}
                >
                  {result.notes.seeAll.label}
                </button>
              </div>
              <ul className="lore-list">
                {result.notes.items.map((n) => (
                  <li key={n.record.id} className="lore-item">
                    <button
                      type="button"
                      className="lore-item-link"
                      onClick={() => navigate({ page: "notes", focus: n.record.id, label: n.record.title })}
                    >
                      <div className="lore-item-top">
                        <span className="lore-item-title">
                          {n.record.pinned ? "★ " : ""}
                          {n.record.title}
                        </span>
                        <span className="lore-item-when">{showWhen(n.record.updated_at)}</span>
                      </div>
                      {n.record.tags && n.record.tags.length > 0 && (
                        <p className="lore-item-sub">{n.record.tags.map((tag) => `#${tag}`).join(" ")}</p>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* 6. Journal / Chronicle */}
          {result.journal.items.length > 0 && (
            <section className="lore-sec">
              <div className="lore-sec-head">
                <h3>
                  Chronicle <span className="lore-sec-count">{result.journal.total}</span>
                </h3>
                <button
                  type="button"
                  className="lore-see-all"
                  onClick={() => navigate(result.journal.seeAll)}
                >
                  {result.journal.seeAll.label}
                </button>
              </div>
              <ul className="lore-list">
                {result.journal.items.map((j) => (
                  <li key={j.record.id} className="lore-item">
                    <div className="lore-item-top">
                      <span className="lore-item-title">
                        {j.record.issue ? "Issue · " : ""}
                        {j.record.text}
                      </span>
                      <span className="lore-item-when">{showWhen(j.record.at)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* 7. Recent prints */}
          {result.prints.items.length > 0 && (
            <section className="lore-sec">
              <div className="lore-sec-head">
                <h3>
                  Recent prints <span className="lore-sec-count">{result.prints.total}</span>
                </h3>
                <button
                  type="button"
                  className="lore-see-all"
                  onClick={() => navigate(result.prints.seeAll)}
                >
                  {result.prints.seeAll.label}
                </button>
              </div>
              <ul className="lore-list">
                {result.prints.items.map(({ rec, isFailure, topFailureReason }) => (
                  <li key={rec.record.id} className="lore-item">
                    <div className="lore-item-top">
                      <span className="lore-item-title">{rec.record.file || rec.record.id}</span>
                      <span className={`lore-pill ${isFailure ? "lore-print-fail" : "lore-print-ok"}`}>
                        {isFailure ? "Failed" : "OK"}
                      </span>
                    </div>
                    <p className="lore-item-sub">
                      {topFailureReason ? `${topFailureReason} · ` : ""}
                      {showWhen(rec.record.start)}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* 8. Alert history */}
          {result.alertHistory.items.length > 0 && (
            <section className="lore-sec">
              <div className="lore-sec-head">
                <h3>
                  Alert history <span className="lore-sec-count">{result.alertHistory.total}</span>
                </h3>
                <button
                  type="button"
                  className="lore-see-all"
                  onClick={() => navigate(result.alertHistory.seeAll)}
                >
                  {result.alertHistory.seeAll.label}
                </button>
              </div>
              <ul className="lore-list">
                {result.alertHistory.items.map((a) => (
                  <li key={a.record.id} className="lore-item">
                    <div className="lore-item-top">
                      <span className="lore-item-title">{a.record.title}</span>
                      <span className="lore-pill lore-hist-how">
                        {ALERT_HOW_LABEL[a.record.how] ?? a.record.how}
                      </span>
                    </div>
                    <p className="lore-item-sub">{showWhen(a.record.at)}</p>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {!hasAnySection && (
            <div className="lore-empty">
              <p>
                {result.mode === "general"
                  ? "No open alerts, due maintenance, or open tickets right now."
                  : `No related Lore yet for ${result.title}.`}
              </p>
              {canWrite && (
                <p className="lore-empty-hint">
                  Use <b>+ Note</b> above to jot something down and tag it automatically.
                </p>
              )}
            </div>
          )}
        </div>
      </aside>

      {noteModalOpen && (
        <div className="overlay center" role="dialog" aria-modal="true" aria-label="New note" onClick={() => setNoteModalOpen(false)}>
          <div className="modal lore-note-modal" onClick={(e) => e.stopPropagation()}>
            <NoteEditor
              mode="new"
              initialBody={prefillMentionFor(ctx, result.title)}
              candidates={candidates}
              artifacts={artifacts}
              onCancel={() => setNoteModalOpen(false)}
              onSaved={(saved: StoredRecord<NoteRecord>) => {
                ws.patchRecord("note", saved);
                setNoteModalOpen(false);
              }}
            />
          </div>
        </div>
      )}

      {ticketModalOpen && ctx?.kind === "companion" && (
        <NewTicketModal
          initialCompanion={ctx.id}
          onClose={() => setTicketModalOpen(false)}
          onCreated={(rec: TicketRec) => {
            ws.patchRecord("ticket", rec);
            setTicketModalOpen(false);
          }}
        />
      )}
    </>
  );
}
