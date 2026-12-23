import { useEffect, useMemo, useState } from "react";
import {
  createMaintenance,
  deleteMaintenance,
  formatInterval,
  markMaintenanceDone,
  printerDueSummary,
  snoozeMaintenance,
  sortMaintenanceRows,
  TEMPLATES_DISCLAIMER,
  templatesForPrinter,
  toggleMaintenancePaused,
  updateMaintenance,
  type DueState,
  type MaintenanceRec,
  type MaintenanceRow,
  type MaintenanceTemplate,
} from "../../maintenance";
import type { CatalogPrinter, Companion, MaintenanceEvery } from "../../types";
import { useWorkshop } from "../../workshop";

function statusLabel(state: DueState): { text: string; cls: string } {
  if (state.paused) return { text: "Paused", cls: "paused" };
  if (state.snoozedUntil) return { text: `Snoozed until ${state.snoozedUntil.slice(0, 10)}`, cls: "snoozed" };
  if (state.status === "overdue") return { text: "Overdue", cls: "overdue" };
  if (state.status === "due") return { text: "Due", cls: "due" };
  if (state.status === "soon") return { text: "Soon", cls: "soon" };
  return { text: "OK", cls: "ok" };
}

/**
 * Small reminder chip for Printer Monitor tiles. Visually distinct from the red/amber
 * "Under Maintenance" outage badge and never blocks printing.
 */
export function MaintenanceDueChip(props: { companionId: string }) {
  const ws = useWorkshop();
  const printRecs = useMemo(() => ws.prints.map((p) => p.record), [ws.prints]);
  const summary = useMemo(
    () => printerDueSummary(props.companionId, ws.maintenance, printRecs),
    [props.companionId, ws.maintenance, printRecs],
  );
  if (summary.total === 0) return null;
  const label = summary.total === 1 ? "Maintenance due" : `${summary.total} maintenance due`;
  const title =
    summary.overdue > 0
      ? `${summary.overdue} overdue, ${summary.due} due — reminder only, printer stays online`
      : `${summary.due} recommended maintenance reminder${summary.due === 1 ? "" : "s"} due — printer stays online`;
  return (
    <span className={`maint-due-chip ${summary.overdue > 0 ? "overdue" : "due"}`} title={title}>
      {label}
    </span>
  );
}

/** Modal for adding or editing a custom (or existing) maintenance schedule. */
function MaintenanceFormModal(props: {
  companions: Companion[];
  initialCompanion?: string;
  existing?: MaintenanceRec;
  onClose: () => void;
  onSaved: () => void;
}) {
  const ws = useWorkshop();
  const editing = props.existing;
  const [companion, setCompanion] = useState(
    editing?.record.companion ?? props.initialCompanion ?? props.companions[0]?.id ?? "",
  );
  const [feed, setFeed] = useState(editing?.record.feed ?? "");
  const [task, setTask] = useState(editing?.record.task ?? "");
  const selectedCompanion = props.companions.find((c) => c.id === companion);
  const companionFeeds = selectedCompanion?.feeds ?? [];
  const [hours, setHours] = useState(editing?.record.every.hours ? String(editing.record.every.hours) : "");
  const [days, setDays] = useState(editing?.record.every.days ? String(editing.record.every.days) : "");
  const [prints, setPrints] = useState(editing?.record.every.prints ? String(editing.record.every.prints) : "");
  const [notes, setNotes] = useState(editing?.record.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsePos = (raw: string): number | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    const n = Number(trimmed);
    return Number.isFinite(n) && n > 0 ? n : NaN;
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!companion) {
      setError("Pick a printer first.");
      return;
    }
    if (!task.trim()) {
      setError("Enter a task name.");
      return;
    }
    const h = parsePos(hours);
    const d = parsePos(days);
    const p = parsePos(prints);
    if (Number.isNaN(h) || Number.isNaN(d) || Number.isNaN(p)) {
      setError("Intervals must be positive numbers (or left blank).");
      return;
    }
    if (!h && !d && !p) {
      setError("Set at least one interval: print hours, days, or print count.");
      return;
    }
    const every: MaintenanceEvery = {
      ...(h ? { hours: h } : {}),
      ...(d ? { days: Math.round(d) } : {}),
      ...(p ? { prints: Math.round(p) } : {}),
    };
    setSaving(true);
    try {
      if (editing) {
        const saved = await updateMaintenance(editing, { task: task.trim(), every, notes: notes.trim() || null });
        ws.patchRecord("maintenance", saved);
      } else {
        const chosenFeed = companionFeeds.find((f) => f.id === feed);
        const saved = await createMaintenance({
          companion,
          feed: feed || undefined,
          unit_id: chosenFeed?.unit?.id || undefined,
          task: task.trim(),
          every,
          source: "custom",
          notes: notes.trim() || null,
        });
        ws.patchRecord("maintenance", saved);
      }
      props.onSaved();
    } catch (err) {
      setError(String(err).replace(/^Error: /, ""));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="overlay center" onClick={props.onClose}>
      <form className="modal maint-modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{editing ? "Edit maintenance reminder" : "Add custom maintenance"}</h2>
        {!editing && props.companions.length > 1 && (
          <label className="field">
            Printer
            <select
              value={companion}
              onChange={(e) => {
                setCompanion(e.target.value);
                setFeed("");
              }}
            >
              {props.companions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nickname} ({c.model})
                </option>
              ))}
            </select>
          </label>
        )}
        {!editing && companionFeeds.length > 0 && (
          <label className="field">
            Feed unit (optional)
            <select value={feed} onChange={(e) => setFeed(e.target.value)}>
              <option value="">Whole printer</option>
              {companionFeeds.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name || f.id}
                  {f.unit?.model ? ` (${f.unit.model})` : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          Task
          <input
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder="e.g. Lubricate Z lead screws"
            autoFocus
          />
        </label>
        <div className="maint-interval-grid">
          <label className="field">
            Every (print hours)
            <input type="number" min="1" step="1" value={hours} onChange={(e) => setHours(e.target.value)} placeholder="e.g. 200" />
          </label>
          <label className="field">
            Every (days)
            <input type="number" min="1" step="1" value={days} onChange={(e) => setDays(e.target.value)} placeholder="e.g. 90" />
          </label>
          <label className="field">
            Every (prints)
            <input type="number" min="1" step="1" value={prints} onChange={(e) => setPrints(e.target.value)} placeholder="e.g. 25" />
          </label>
        </div>
        <div className="muted small" style={{ marginTop: -4, marginBottom: 10 }}>
          Whichever limit comes first triggers the reminder. Reminders never take a printer offline.
        </div>
        <label className="field">
          Notes (optional)
          <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Tools, grease type, or quick steps" />
        </label>
        {error && <div className="notice error small">{error}</div>}
        <div className="actions">
          <button type="button" className="btn" onClick={props.onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? "Saving…" : editing ? "Save changes" : "Add reminder"}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Modal with checkboxes to add generic FDM recommended maintenance schedules for a printer. */
function AddRecommendedModal(props: {
  companion: Companion;
  catalogPrinter?: CatalogPrinter;
  existingTemplates: Set<string>;
  onClose: () => void;
  onAdded: () => void;
}) {
  const ws = useWorkshop();
  const { suggested, optional } = useMemo(
    () => templatesForPrinter(props.companion, props.catalogPrinter),
    [props.companion, props.catalogPrinter],
  );
  const allTemplates = useMemo(() => [...suggested, ...optional], [suggested, optional]);
  const [selected, setSelected] = useState<Set<string>>(() => {
    const init = new Set<string>();
    for (const t of suggested) {
      if (!props.existingTemplates.has(t.id)) init.add(t.id);
    }
    return init;
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const addSelected = async () => {
    const toAdd = allTemplates.filter((t) => selected.has(t.id) && !props.existingTemplates.has(t.id));
    if (!toAdd.length) {
      props.onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      for (const t of toAdd) {
        const saved = await createMaintenance({
          companion: props.companion.id,
          task: t.task,
          every: t.every,
          source: "recommended",
          template: t.id,
          notes: t.notes,
        });
        ws.patchRecord("maintenance", saved);
      }
      props.onAdded();
    } catch (err) {
      setError(String(err).replace(/^Error: /, ""));
    } finally {
      setSaving(false);
    }
  };

  const renderItem = (t: MaintenanceTemplate) => {
    const already = props.existingTemplates.has(t.id);
    const checked = already || selected.has(t.id);
    return (
      <label key={t.id} className={`maint-tpl-row ${already ? "already" : ""}`}>
        <input type="checkbox" checked={checked} disabled={already || saving} onChange={() => toggle(t.id)} />
        <span className="maint-tpl-body">
          <span className="maint-tpl-top">
            <b>{t.task}</b>
            <span className="tag">{formatInterval(t.every)}</span>
            {already && <span className="muted small">Already added</span>}
          </span>
          <span className="muted small">{t.notes}</span>
        </span>
      </label>
    );
  };

  return (
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal maint-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Add recommended maintenance for {props.companion.nickname}</h2>
        <div className="notice small" style={{ marginBottom: 12 }}>
          {TEMPLATES_DISCLAIMER} You can edit, snooze, pause, or remove any task at any time.
        </div>
        <div className="maint-tpl-list">{suggested.map(renderItem)}</div>
        {optional.length > 0 && (
          <>
            <div className="muted small" style={{ margin: "12px 0 6px" }}>
              Optional for other printer setups
            </div>
            <div className="maint-tpl-list">{optional.map(renderItem)}</div>
          </>
        )}
        {error && <div className="notice error small" style={{ marginTop: 10 }}>{error}</div>}
        <div className="actions">
          <button type="button" className="btn" onClick={props.onClose} disabled={saving}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={addSelected} disabled={saving || selected.size === 0}>
            {saving ? "Adding…" : `Add ${selected.size} reminder${selected.size === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </div>
  );
}

/** One maintenance task row with progress bar, status chip, and full action controls. */
function MaintenanceItemRow(props: {
  row: MaintenanceRow;
  printerName?: string;
  onOpenPrinter?: () => void;
  onEdit: (rec: MaintenanceRec) => void;
}) {
  const ws = useWorkshop();
  const { rec, state } = props.row;
  const m = rec.record;
  const badge = statusLabel(state);
  const pct = state.paused ? 0 : Math.min(100, Math.round(state.fraction * 100));

  const [markingDone, setMarkingDone] = useState(false);
  const [doneNote, setDoneNote] = useState("");
  const [snoozing, setSnoozing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const runDone = async () => {
    setBusy(true);
    setErr(null);
    try {
      const by = ws.status?.device_id || "this device";
      const { maintenance, journal } = await markMaintenanceDone(rec, by, doneNote);
      ws.patchRecord("maintenance", maintenance);
      ws.patchRecord("journal", journal);
      setMarkingDone(false);
      setDoneNote("");
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const runSnooze = async (days: number) => {
    setBusy(true);
    setErr(null);
    try {
      const saved = await snoozeMaintenance(rec, days);
      ws.patchRecord("maintenance", saved);
      setSnoozing(false);
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const runTogglePause = async () => {
    setBusy(true);
    setErr(null);
    try {
      const saved = await toggleMaintenancePaused(rec);
      ws.patchRecord("maintenance", saved);
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const runDelete = async () => {
    setBusy(true);
    setErr(null);
    try {
      await deleteMaintenance(rec);
      await ws.reload();
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
      setBusy(false);
    }
  };

  return (
    <div className={`maint-row status-${badge.cls}`}>
      <div className="maint-row-top">
        <div className="maint-row-title">
          <b>{m.task}</b>
          {m.feed && <span className="tag">{m.feed}</span>}
          {props.printerName && (
            <button type="button" className="linkish small" onClick={props.onOpenPrinter}>
              {props.printerName}
            </button>
          )}
        </div>
        <span className={`maint-status-chip ${badge.cls}`}>{badge.text}</span>
      </div>

      <div className="maint-progress-wrap">
        <div className="maint-bar" role="progressbar" aria-label={m.task} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <span className={`maint-bar-fill ${badge.cls}`} style={{ width: `${pct}%` }} />
        </div>
        <div className="maint-meta small muted">
          <span>{state.reason}</span>
          <span>{formatInterval(m.every)}</span>
          <span>{m.last_done ? `Last done ${m.last_done.at.slice(0, 10)}` : `Added ${m.created_at.slice(0, 10)}`}</span>
        </div>
      </div>

      {m.notes && <div className="small muted maint-notes">{m.notes}</div>}
      {err && <div className="small bad-text">{err}</div>}

      {markingDone ? (
        <div className="maint-inline-form">
          <input
            className="input"
            value={doneNote}
            onChange={(e) => setDoneNote(e.target.value)}
            placeholder="Optional note for printer journal…"
            disabled={busy}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                runDone();
              } else if (e.key === "Escape") {
                setMarkingDone(false);
              }
            }}
          />
          <button type="button" className="btn small-btn primary" onClick={runDone} disabled={busy}>
            {busy ? "Saving…" : "Confirm done"}
          </button>
          <button type="button" className="btn small-btn" onClick={() => { setMarkingDone(false); setDoneNote(""); }} disabled={busy}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="maint-actions">
          <button type="button" className="btn small-btn primary" onClick={() => { setSnoozing(false); setConfirmDelete(false); setMarkingDone(true); }} disabled={busy}>
            Mark done
          </button>
          {snoozing ? (
            <span className="maint-snooze-group">
              <button type="button" className="btn small-btn" onClick={() => runSnooze(1)} disabled={busy}>1d</button>
              <button type="button" className="btn small-btn" onClick={() => runSnooze(7)} disabled={busy}>7d</button>
              <button type="button" className="btn small-btn" onClick={() => runSnooze(30)} disabled={busy}>30d</button>
              <button type="button" className="btn small-btn" onClick={() => setSnoozing(false)} disabled={busy}>✕</button>
            </span>
          ) : (
            <button type="button" className="btn small-btn" onClick={() => { setConfirmDelete(false); setSnoozing(true); }} disabled={busy || !!m.paused}>
              Snooze
            </button>
          )}
          <button type="button" className="btn small-btn" onClick={() => props.onEdit(rec)} disabled={busy}>
            Edit
          </button>
          <button type="button" className="btn small-btn" onClick={runTogglePause} disabled={busy}>
            {m.paused ? "Resume" : "Pause"}
          </button>
          {confirmDelete ? (
            <span className="maint-snooze-group">
              <button type="button" className="btn small-btn danger" onClick={runDelete} disabled={busy}>Remove</button>
              <button type="button" className="btn small-btn" onClick={() => setConfirmDelete(false)} disabled={busy}>Cancel</button>
            </span>
          ) : (
            <button type="button" className="btn small-btn" onClick={() => { setSnoozing(false); setConfirmDelete(true); }} disabled={busy}>
              Delete
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Maintenance card shown in My printers › detail beside the Tickets card. */
export function PrinterMaintenanceCard(props: { companion: Companion; catalogPrinter?: CatalogPrinter }) {
  const ws = useWorkshop();
  const [addingRec, setAddingRec] = useState(false);
  const [addingCustom, setAddingCustom] = useState(false);
  const [editing, setEditing] = useState<MaintenanceRec | null>(null);

  const printRecs = useMemo(() => ws.prints.map((p) => p.record), [ws.prints]);
  const unitIds = useMemo(
    () => new Set((props.companion.feeds ?? []).map((f) => f.unit?.id).filter((id): id is string => !!id)),
    [props.companion.feeds],
  );
  const mine = useMemo(
    () =>
      ws.maintenance.filter(
        (m) =>
          m.record.companion === props.companion.id ||
          (!!m.record.unit_id && unitIds.has(m.record.unit_id)),
      ),
    [ws.maintenance, props.companion.id, unitIds],
  );
  const rows = useMemo(() => sortMaintenanceRows(mine, printRecs), [mine, printRecs]);
  const dueCount = rows.filter((r) => r.state.status === "due" || r.state.status === "overdue").length;
  const existingTemplates = useMemo(
    () => new Set(mine.map((m) => m.record.template).filter((t): t is string => !!t)),
    [mine],
  );

  return (
    <div className="card maint-card">
      <div className="card-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>
          Maintenance{" "}
          {rows.length > 0 && <span className="muted small">({rows.length})</span>}
          {dueCount > 0 && <span className="maint-due-chip due" style={{ marginLeft: 8 }}>{dueCount} due</span>}
        </h3>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button type="button" className="btn small-btn" onClick={() => setAddingRec(true)}>
            Add recommended…
          </button>
          <button type="button" className="btn small-btn" onClick={() => setAddingCustom(true)}>
            + Custom
          </button>
          <button type="button" className="btn small-btn" onClick={() => ws.go("lore", "maintenance")}>
            All maintenance
          </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="muted small" style={{ margin: "8px 0 0" }}>
          No maintenance reminders for {props.companion.nickname} yet. Add suggested starting points or your own intervals — reminders never take a printer offline.
        </p>
      ) : (
        <div className="maint-list">
          {rows.map((row) => (
            <MaintenanceItemRow key={row.rec.record.id} row={row} onEdit={setEditing} />
          ))}
        </div>
      )}

      {addingRec && (
        <AddRecommendedModal
          companion={props.companion}
          catalogPrinter={props.catalogPrinter}
          existingTemplates={existingTemplates}
          onClose={() => setAddingRec(false)}
          onAdded={() => setAddingRec(false)}
        />
      )}
      {(addingCustom || editing) && (
        <MaintenanceFormModal
          companions={[props.companion]}
          initialCompanion={props.companion.id}
          existing={editing ?? undefined}
          onClose={() => { setAddingCustom(false); setEditing(null); }}
          onSaved={() => { setAddingCustom(false); setEditing(null); }}
        />
      )}
    </div>
  );
}

/** Lore › Maintenance tab: all printers' schedules sorted overdue → due → soon → ok → paused. */
export default function MaintenanceTab(props: { focus?: string }) {
  const ws = useWorkshop();
  const [printerFilter, setPrinterFilter] = useState(props.focus ?? "");
  const [statusFilter, setStatusFilter] = useState<"all" | "due" | "paused">("all");

  useEffect(() => {
    if (props.focus !== undefined) setPrinterFilter(props.focus);
  }, [props.focus]);
  const [addingRecFor, setAddingRecFor] = useState<Companion | null>(null);
  const [addingCustom, setAddingCustom] = useState(false);
  const [editing, setEditing] = useState<MaintenanceRec | null>(null);

  const companions = useMemo(
    () => [...ws.companions.map((c) => c.record)].sort((a, b) => a.nickname.localeCompare(b.nickname)),
    [ws.companions],
  );
  const companionById = useMemo(() => new Map(companions.map((c) => [c.id, c])), [companions]);
  const catalogById = useMemo(
    () => new Map((ws.catalog?.printers ?? []).map((p) => [p.id, p])),
    [ws.catalog],
  );
  const printRecs = useMemo(() => ws.prints.map((p) => p.record), [ws.prints]);

  const allRows = useMemo(() => sortMaintenanceRows(ws.maintenance, printRecs), [ws.maintenance, printRecs]);
  const filtered = useMemo(() => {
    return allRows.filter((r) => {
      if (printerFilter && r.rec.record.companion !== printerFilter) return false;
      if (statusFilter === "due") return r.state.status === "due" || r.state.status === "overdue";
      if (statusFilter === "paused") return !!r.state.paused;
      return true;
    });
  }, [allRows, printerFilter, statusFilter]);

  const dueTotal = allRows.filter((r) => r.state.status === "due" || r.state.status === "overdue").length;
  const pausedTotal = allRows.filter((r) => r.state.paused).length;

  const targetCompanionForRec =
    (printerFilter ? companionById.get(printerFilter) : undefined) ?? companions[0] ?? null;

  return (
    <div className="maint-page">
      <div className="page-head">
        <h1>Maintenance</h1>
        <span className="muted small hide-phone">
          Recommended and custom reminders across your printers. Reminders never take a printer offline.
        </span>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          className="btn"
          disabled={!targetCompanionForRec}
          onClick={() => targetCompanionForRec && setAddingRecFor(targetCompanionForRec)}
        >
          Add recommended…
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={companions.length === 0}
          onClick={() => setAddingCustom(true)}
        >
          + Add custom
        </button>
      </div>

      <div className="maint-toolbar">
        {companions.length > 0 && (
          <select
            className="select"
            aria-label="Filter by printer"
            value={printerFilter}
            onChange={(e) => setPrinterFilter(e.target.value)}
          >
            <option value="">All printers</option>
            {companions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nickname}
              </option>
            ))}
          </select>
        )}
        <div className="seg" role="tablist" aria-label="Status filter">
          <button type="button" role="tab" aria-selected={statusFilter === "all"} className={statusFilter === "all" ? "on" : ""} onClick={() => setStatusFilter("all")}>
            All {allRows.length}
          </button>
          <button type="button" role="tab" aria-selected={statusFilter === "due"} className={statusFilter === "due" ? "on" : ""} onClick={() => setStatusFilter("due")}>
            Due {dueTotal}
          </button>
          <button type="button" role="tab" aria-selected={statusFilter === "paused"} className={statusFilter === "paused" ? "on" : ""} onClick={() => setStatusFilter("paused")}>
            Paused {pausedTotal}
          </button>
        </div>
      </div>

      {companions.length === 0 ? (
        <div className="empty">
          <p>Add a printer first to set up maintenance reminders.</p>
          <button type="button" className="btn primary" onClick={() => ws.go("my-printers")}>
            Go to My printers
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="empty">
          <p>{allRows.length === 0 ? "No maintenance reminders yet." : "No maintenance reminders match this filter."}</p>
          {allRows.length === 0 && targetCompanionForRec && (
            <>
              <p className="muted small">{TEMPLATES_DISCLAIMER}</p>
              <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap" }}>
                <button type="button" className="btn primary" onClick={() => setAddingRecFor(targetCompanionForRec)}>
                  Add recommended for {targetCompanionForRec.nickname}…
                </button>
                <button type="button" className="btn" onClick={() => setAddingCustom(true)}>
                  + Add custom
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="maint-list">
          {filtered.map((row) => {
            const c = companionById.get(row.rec.record.companion);
            return (
              <MaintenanceItemRow
                key={row.rec.record.id}
                row={row}
                printerName={c?.nickname ?? row.rec.record.companion}
                onOpenPrinter={() => ws.go("my-printers", row.rec.record.companion)}
                onEdit={setEditing}
              />
            );
          })}
        </div>
      )}

      {addingRecFor && (
        <AddRecommendedModal
          companion={addingRecFor}
          catalogPrinter={addingRecFor.catalog_id ? catalogById.get(addingRecFor.catalog_id) : undefined}
          existingTemplates={
            new Set(
              ws.maintenance
                .filter((m) => m.record.companion === addingRecFor.id)
                .map((m) => m.record.template)
                .filter((t): t is string => !!t),
            )
          }
          onClose={() => setAddingRecFor(null)}
          onAdded={() => setAddingRecFor(null)}
        />
      )}
      {(addingCustom || editing) && (
        <MaintenanceFormModal
          companions={companions}
          initialCompanion={printerFilter || companions[0]?.id}
          existing={editing ?? undefined}
          onClose={() => { setAddingCustom(false); setEditing(null); }}
          onSaved={() => { setAddingCustom(false); setEditing(null); }}
        />
      )}
    </div>
  );
}
