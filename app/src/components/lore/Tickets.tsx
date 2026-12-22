import { useEffect, useMemo, useState } from "react";
import { portal } from "../portal";
import CloseX from "../CloseX";
import { showWhen } from "../../time";
import {
  appendTicketActivity,
  createTicket,
  reopenTicket,
  resolveTicket,
  sortTickets,
  TICKET_KIND_LABEL,
  type TicketRec,
} from "../../tickets";
import type { TicketKind, TicketStatus } from "../../types";
import { useLoreContext } from "../../loreContext";
import { useWorkshop } from "../../workshop";
import { feedsOf } from "../../spools";
import { isContainer } from "../../places.pure";

const DISABLE_CAPS: { id: string; label: string }[] = [
  { id: "dry", label: "Drying" },
  { id: "feed", label: "Feeding" },
  { id: "heat", label: "Heating" },
  { id: "camera", label: "Camera" },
  { id: "rfid", label: "RFID" },
];

/** Small badge shown wherever a printer has an open ticket with `down: true`. */
export function MaintenanceBadge({ title }: { title?: string }) {
  return (
    <span className="maint-badge" title={title ?? "This printer has an open repair ticket marking it down"}>
      Under Maintenance
    </span>
  );
}

/** Modal to open a new break/fix or maintenance ticket (reusable from Lore › Tickets and My printers). */
export function NewTicketModal(props: {
  initialCompanion?: string;
  initialPlace?: string;
  initialKind?: TicketKind;
  initialDown?: boolean;
  onClose: () => void;
  onCreated: (rec: TicketRec) => void;
}) {
  const ws = useWorkshop();
  const printers = ws.companions;
  const containers = useMemo(() => ws.places.filter((p) => isContainer(p.record.kind)), [ws.places]);
  const [targetType, setTargetType] = useState<"printer" | "place">(props.initialPlace ? "place" : "printer");
  const [companion, setCompanion] = useState(props.initialCompanion ?? printers[0]?.record.id ?? "");
  const [feedId, setFeedId] = useState("");
  const [placeId, setPlaceId] = useState(props.initialPlace ?? containers[0]?.record.id ?? "");
  const [disables, setDisables] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<TicketKind>(props.initialKind ?? "break_fix");
  const [downTouched, setDownTouched] = useState(props.initialDown !== undefined);
  const [down, setDown] = useState(
    props.initialDown ?? (!props.initialPlace && (props.initialKind ?? "break_fix") === "break_fix"),
  );
  const [note, setNote] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedComp = printers.find((p) => p.record.id === companion)?.record;
  const compFeeds = useMemo(() => (selectedComp ? feedsOf(selectedComp) : []), [selectedComp]);

  const toggleDisable = (cap: string) => {
    setDisables((prev) => (prev.includes(cap) ? prev.filter((x) => x !== cap) : [...prev, cap]));
  };

  const changeKind = (next: TicketKind) => {
    setKind(next);
    if (!downTouched) setDown(targetType === "printer" && !feedId && next === "break_fix");
  };

  const hasTarget = targetType === "printer" ? !!companion : !!placeId;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hasTarget || !title.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const chosenFeed = targetType === "printer" && feedId ? compFeeds.find((f) => f.id === feedId) : undefined;
      const saved = await createTicket({
        companion: targetType === "printer" ? companion : "",
        feed: chosenFeed?.id,
        unit_id: chosenFeed?.unit?.id,
        place: targetType === "place" ? placeId : undefined,
        disables: disables.length ? disables : undefined,
        title: title.trim(),
        kind,
        down: targetType === "printer" ? down : false,
        note: note.trim() || undefined,
        tags,
        by: ws.status?.library?.name || "this-device",
      });
      ws.patchRecord("ticket", saved);
      props.onCreated(saved);
    } catch (err) {
      setError(String(err).replace(/^Error: /, ""));
      setBusy(false);
    }
  };

  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="New ticket" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>New ticket</h2>
          <CloseX />
        </div>
        <form onSubmit={submit} className="ticket-form">
          {error && <div className="notice error" role="alert">{error}</div>}
          {containers.length > 0 && (
            <div className="seg" role="tablist" aria-label="Ticket target">
              <button
                type="button"
                role="tab"
                aria-selected={targetType === "printer"}
                className={targetType === "printer" ? "on" : ""}
                onClick={() => setTargetType("printer")}
              >
                Printer or feed unit
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={targetType === "place"}
                className={targetType === "place" ? "on" : ""}
                onClick={() => { setTargetType("place"); if (!downTouched) setDown(false); }}
              >
                Dryer / container
              </button>
            </div>
          )}
          {targetType === "printer" ? (
            <div className="ticket-form-row">
              <label className="field">
                <span>Printer</span>
                <select value={companion} onChange={(e) => { setCompanion(e.target.value); setFeedId(""); }} required>
                  {printers.length === 0 && <option value="">No printers yet</option>}
                  {printers.map((p) => (
                    <option key={p.record.id} value={p.record.id}>
                      {p.record.nickname} ({p.record.model})
                    </option>
                  ))}
                </select>
              </label>
              {compFeeds.length > 0 && (
                <label className="field">
                  <span>Feed unit (optional)</span>
                  <select
                    value={feedId}
                    onChange={(e) => {
                      setFeedId(e.target.value);
                      if (e.target.value && !downTouched) setDown(false);
                    }}
                  >
                    <option value="">Whole printer</option>
                    {compFeeds.map((f) => (
                      <option key={f.id} value={f.id}>{f.name}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          ) : (
            <label className="field">
              <span>Dryer or container</span>
              <select value={placeId} onChange={(e) => setPlaceId(e.target.value)} required>
                {containers.map((p) => (
                  <option key={p.record.id} value={p.record.id}>{p.record.name}</option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            <span>Title</span>
            <input
              type="text"
              autoFocus
              required
              placeholder="e.g. Hotend clog, ACE heater fan noisy"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <div className="ticket-form-row">
            <label className="field">
              <span>Kind</span>
              <select value={kind} onChange={(e) => changeKind(e.target.value as TicketKind)}>
                <option value="break_fix">Break / fix</option>
                <option value="maintenance">Maintenance</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label className="field">
              <span>Tags (optional, comma-separated)</span>
              <input
                type="text"
                placeholder="hotend, extrusion"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
              />
            </label>
          </div>
          <div className="field">
            <span>Disables (partial fault — optional)</span>
            <div className="chips">
              {DISABLE_CAPS.map((cap) => (
                <button
                  key={cap.id}
                  type="button"
                  className={`chip ${disables.includes(cap.id) ? "on" : ""}`}
                  aria-pressed={disables.includes(cap.id)}
                  onClick={() => toggleDisable(cap.id)}
                >
                  {cap.label}
                </button>
              ))}
            </div>
            <span className="from">Tick only what's broken so the rest of the printer or unit keeps working.</span>
          </div>
          {targetType === "printer" && (
            <label className="check ticket-down-check">
              <input
                type="checkbox"
                checked={down}
                onChange={(e) => {
                  setDownTouched(true);
                  setDown(e.target.checked);
                }}
              />
              <span>
                <b>Printer is down for this</b>
                <span className="small muted"> — marks the printer Under Maintenance and takes it out of print pickers until resolved.</span>
              </span>
            </label>
          )}
          <label className="field">
            <span>First note</span>
            <textarea
              rows={3}
              placeholder="What happened, symptoms, parts needed…"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <div className="actions">
            <button type="button" className="btn" onClick={props.onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="btn primary" disabled={busy || !hasTarget || !title.trim()}>
              {busy ? "Creating…" : "Create ticket"}
            </button>
          </div>
        </form>
      </div>
    </div>,
  );
}

/** Lore › Tickets: break/fix and maintenance tickets with activity log, resolve, and reopen. */
export default function TicketsTab(props: { focus?: string }) {
  const ws = useWorkshop();
  const [statusFilter, setStatusFilter] = useState<TicketStatus | "all">("open");
  const [printerFilter, setPrinterFilter] = useState(() =>
    props.focus?.startsWith("printer:") ? props.focus.slice(8) : "",
  );
  const [kindFilter, setKindFilter] = useState<TicketKind | "">("");
  const [tagFilter, setTagFilter] = useState("");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    props.focus && !props.focus.startsWith("printer:") ? props.focus : null,
  );
  const [creating, setCreating] = useState(false);

  const [noteText, setNoteText] = useState("");
  const [resolving, setResolving] = useState(false);
  const [resolutionText, setResolutionText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.focus) return;
    if (props.focus.startsWith("printer:")) {
      setPrinterFilter(props.focus.slice(8));
      setStatusFilter("all");
      setSelectedId(null);
      return;
    }
    setSelectedId(props.focus);
    const hit = ws.tickets.find((t) => t.record.id === props.focus);
    if (hit && hit.record.status === "resolved" && statusFilter === "open") {
      setStatusFilter("all");
    }
  }, [props.focus, ws.tickets, statusFilter]);

  const printerName = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of ws.companions) m.set(c.record.id, c.record.nickname);
    return (id: string) => m.get(id) ?? id;
  }, [ws.companions]);
  const placeNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of ws.places) m.set(p.record.id, p.record.name);
    return (id: string) => m.get(id) ?? id;
  }, [ws.places]);
  const ticketTargetLabel = (t: TicketRec["record"]) => {
    if (t.place) return placeNameById(t.place);
    const comp = ws.companions.find((c) => c.record.id === t.companion)?.record;
    const feed = comp && (t.unit_id ? feedsOf(comp).find((f) => f.unit?.id === t.unit_id) : t.feed ? feedsOf(comp).find((f) => f.id === t.feed) : undefined);
    return [t.companion ? printerName(t.companion) : "", feed?.name ?? t.feed ?? ""].filter(Boolean).join(" · ");
  };

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const t of ws.tickets) {
      for (const tag of t.record.tags ?? []) set.add(tag);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [ws.tickets]);

  const sorted = useMemo(() => sortTickets(ws.tickets), [ws.tickets]);

  const filtered = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return sorted.filter((rec) => {
      const t = rec.record;
      if (statusFilter !== "all" && t.status !== statusFilter) return false;
      if (printerFilter && t.companion !== printerFilter) return false;
      if (kindFilter && t.kind !== kindFilter) return false;
      if (tagFilter && !(t.tags ?? []).includes(tagFilter)) return false;
      if (!words.length) return true;
      const hay = [
        t.title,
        printerName(t.companion),
        t.resolution ?? "",
        ...(t.tags ?? []),
        ...(t.activity ?? []).map((a) => a.text),
      ]
        .join(" ")
        .toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [sorted, statusFilter, printerFilter, kindFilter, tagFilter, query, printerName]);

  const selected = useMemo(
    () => ws.tickets.find((t) => t.record.id === selectedId) ?? filtered[0] ?? null,
    [ws.tickets, selectedId, filtered],
  );

  useLoreContext(selected ? { kind: "ticket", id: selected.record.id, label: selected.record.title } : null);

  const openCount = ws.tickets.filter((t) => t.record.status === "open").length;
  const resolvedCount = ws.tickets.length - openCount;

  const addNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !noteText.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await appendTicketActivity(selected, noteText.trim(), {
        by: ws.status?.library?.name || "this-device",
      });
      ws.patchRecord("ticket", saved);
      setNoteText("");
    } catch (err) {
      setError(String(err).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const doResolve = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await resolveTicket(selected, resolutionText, ws.status?.library?.name || "this-device");
      ws.patchRecord("ticket", saved);
      setResolving(false);
      setResolutionText("");
    } catch (err) {
      setError(String(err).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const doReopen = async () => {
    if (!selected || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await reopenTicket(selected, ws.status?.library?.name || "this-device");
      ws.patchRecord("ticket", saved);
    } catch (err) {
      setError(String(err).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const noLibrary = !ws.status?.library;

  return (
    <>
      <div className="page-head">
        <h1>Tickets</h1>
        <div className="seg" role="group" aria-label="Ticket status">
          <button className={statusFilter === "open" ? "on" : ""} onClick={() => setStatusFilter("open")}>
            Open ({openCount})
          </button>
          <button className={statusFilter === "resolved" ? "on" : ""} onClick={() => setStatusFilter("resolved")}>
            Resolved ({resolvedCount})
          </button>
          <button className={statusFilter === "all" ? "on" : ""} onClick={() => setStatusFilter("all")}>
            All ({ws.tickets.length})
          </button>
        </div>
        <input
          className="search"
          placeholder="Search title, notes, tags…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select className="select" aria-label="Filter by printer" value={printerFilter} onChange={(e) => setPrinterFilter(e.target.value)}>
          <option value="">All printers</option>
          {ws.companions.map((c) => (
            <option key={c.record.id} value={c.record.id}>{c.record.nickname}</option>
          ))}
        </select>
        <select className="select" aria-label="Filter by kind" value={kindFilter} onChange={(e) => setKindFilter(e.target.value as TicketKind | "")}>
          <option value="">All kinds</option>
          <option value="break_fix">Break / fix</option>
          <option value="maintenance">Maintenance</option>
          <option value="other">Other</option>
        </select>
        {allTags.length > 0 && (
          <select className="select" aria-label="Filter by tag" value={tagFilter} onChange={(e) => setTagFilter(e.target.value)}>
            <option value="">All tags</option>
            {allTags.map((tag) => (
              <option key={tag} value={tag}>{tag}</option>
            ))}
          </select>
        )}
        <button
          className="btn primary"
          disabled={noLibrary || (ws.companions.length === 0 && !ws.places.some((p) => isContainer(p.record.kind)))}
          title={noLibrary ? "Choose a library folder in Settings first" : undefined}
          onClick={() => setCreating(true)}
        >
          + New ticket
        </button>
      </div>

      <div className="page-body">
        <div className="list">
          {filtered.length === 0 ? (
            <div className="empty" style={{ padding: 24 }}>
              <p className="muted">
                {ws.tickets.length === 0
                  ? "No tickets yet. Open a break/fix ticket when a printer needs repair."
                  : "No tickets match these filters."}
              </p>
            </div>
          ) : (
            filtered.map((rec) => {
              const t = rec.record;
              const isSelected = selected?.record.id === t.id;
              return (
                <button
                  key={rec.path}
                  className={`row ticket-row ${isSelected ? "sel" : ""}`}
                  onClick={() => {
                    setSelectedId(t.id);
                    setResolving(false);
                    setError(null);
                  }}
                >
                  <div className="ticket-row-top">
                    <b>{t.title}</b>
                    {t.status === "open" && t.down && <MaintenanceBadge />}
                    {t.status === "open" && (t.disables ?? []).map((d) => <span key={d} className="tag">no {d}</span>)}
                    {t.status === "resolved" && <span className="tag">Resolved</span>}
                  </div>
                  <div className="small muted ticket-row-meta">
                    <span>{ticketTargetLabel(t)}</span>
                    <span>· {TICKET_KIND_LABEL[t.kind] ?? t.kind}</span>
                    <span>· {showWhen(t.opened_at)}</span>
                    {(t.activity?.length ?? 0) > 0 && <span>· {t.activity.length} note{t.activity.length === 1 ? "" : "s"}</span>}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="panel ticket-detail">
          {!selected ? (
            <div className="empty">
              <p className="muted">Select a ticket to view its activity log, or create a new one.</p>
            </div>
          ) : (
            <>
              <div className="panel-head">
                <div>
                  <h2 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span>{selected.record.title}</span>
                    {selected.record.status === "open" && selected.record.down && <MaintenanceBadge />}
                    {selected.record.status === "open" && (selected.record.disables ?? []).map((d) => <span key={d} className="tag">no {d}</span>)}
                    {selected.record.status === "resolved" && <span className="tag">Resolved</span>}
                  </h2>
                  <div className="small muted" style={{ marginTop: 4 }}>
                    {selected.record.place ? (
                      <button className="linkish small" onClick={() => ws.go("places")}>
                        {placeNameById(selected.record.place)}
                      </button>
                    ) : (
                      <button className="linkish small" onClick={() => ws.go("my-printers", selected.record.companion)}>
                        {ticketTargetLabel(selected.record)}
                      </button>
                    )}
                    {" · "}
                    {TICKET_KIND_LABEL[selected.record.kind] ?? selected.record.kind}
                    {" · Opened "}
                    {showWhen(selected.record.opened_at)}
                    {selected.record.resolved_at && ` · Resolved ${showWhen(selected.record.resolved_at)}`}
                  </div>
                  {(selected.record.tags?.length ?? 0) > 0 && (
                    <div className="chips" style={{ marginTop: 6 }}>
                      {selected.record.tags!.map((tag) => (
                        <span key={tag} className="tag">{tag}</span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="actions" style={{ margin: 0 }}>
                  {selected.record.status === "open" ? (
                    <button className="btn primary" disabled={busy} onClick={() => setResolving(!resolving)}>
                      {resolving ? "Cancel" : "Resolve…"}
                    </button>
                  ) : (
                    <button className="btn" disabled={busy} onClick={doReopen}>
                      Reopen
                    </button>
                  )}
                </div>
              </div>

              {error && <div className="notice error" role="alert">{error}</div>}

              {selected.record.status === "resolved" && selected.record.resolution && (
                <div className="card ticket-resolution">
                  <h3>Resolution</h3>
                  <p style={{ margin: 0 }}>{selected.record.resolution}</p>
                </div>
              )}

              {resolving && selected.record.status === "open" && (
                <form className="card ticket-resolve-box" onSubmit={doResolve}>
                  <h3>Resolve ticket</h3>
                  <label className="field">
                    <span>What fixed it?</span>
                    <textarea
                      rows={2}
                      autoFocus
                      placeholder="e.g. Replaced 0.4 mm nozzle and ran flow calibration"
                      value={resolutionText}
                      onChange={(e) => setResolutionText(e.target.value)}
                    />
                  </label>
                  <div className="actions">
                    <button type="button" className="btn" onClick={() => setResolving(false)} disabled={busy}>Cancel</button>
                    <button type="submit" className="btn primary" disabled={busy}>
                      {busy ? "Saving…" : selected.record.down ? "Resolve & bring printer back" : "Mark resolved"}
                    </button>
                  </div>
                </form>
              )}

              <div className="card">
                <h3>Activity</h3>
                {(selected.record.activity?.length ?? 0) === 0 ? (
                  <p className="small muted">No notes yet.</p>
                ) : (
                  <ul className="ticket-activity">
                    {selected.record.activity.map((a, idx) => (
                      <li key={`${a.at}-${idx}`} className="ticket-activity-item">
                        <div className="small muted">
                          <b>{a.by}</b> · {showWhen(a.at)}
                        </div>
                        <div className="ticket-activity-text">{a.text}</div>
                      </li>
                    ))}
                  </ul>
                )}
                <form className="ticket-note-form" onSubmit={addNote}>
                  <textarea
                    rows={2}
                    placeholder="Add a note (steps tried, parts ordered, measurements)…"
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    disabled={busy}
                  />
                  <div className="actions">
                    <button type="submit" className="btn" disabled={busy || !noteText.trim()}>
                      {busy ? "Adding…" : "Add note"}
                    </button>
                  </div>
                </form>
              </div>
            </>
          )}
        </div>
      </div>

      {creating && (
        <NewTicketModal
          initialCompanion={printerFilter || undefined}
          onClose={() => setCreating(false)}
          onCreated={(saved) => {
            setCreating(false);
            setStatusFilter("open");
            setSelectedId(saved.record.id);
          }}
        />
      )}
    </>
  );
}
