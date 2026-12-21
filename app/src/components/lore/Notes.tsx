import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import type { Artifact, NoteKind, NoteMentionKind, NoteRecord, StoredRecord } from "../../types";
import { useWorkshop } from "../../workshop";
import { showWhen } from "../../time";
import MarkdownView from "../../markdown";
import {
  buildMentionCandidates,
  createNote,
  deleteNote,
  MENTION_KIND_LABEL,
  toggleNotePinned,
  updateNote,
  type MentionCandidate,
} from "../../notes";
import {
  filamentJournalEntries,
  filterNotes,
  formatMention,
  isFilamentMaterialNote,
  isRepairOrDowntimeNote,
  noteMentionsOf,
  rankArtifactProblems,
  sortNotes,
  type ArtifactProblemEntry,
} from "../../notes.pure";

type GroupView = "all" | "repairs" | "filaments" | "vault-problems";

function LockBadge() {
  return (
    <span className="note-private-badge" title="Private to your library — never shared on public or viewer links">
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <path
          d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2h.5A1.5 1.5 0 0 1 13.5 8.5v5A1.5 1.5 0 0 1 12 15H4a1.5 1.5 0 0 1-1.5-1.5v-5A1.5 1.5 0 0 1 4 7h.5Zm1.5 0h4V5a2 2 0 1 0-4 0v2Z"
          fill="currentColor"
        />
      </svg>
      Private
    </span>
  );
}

/**
 * Lore › Notes tab: private notes & articles with `@`-tags and 4 grouped views.
 */
export default function NotesTab(props: { focus?: string }) {
  const ws = useWorkshop();
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [group, setGroup] = useState<GroupView>(() =>
    props.focus === "group:filaments" ? "filaments" : "all",
  );
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | NoteKind>("all");
  const [tagFilter, setTagFilter] = useState("");
  const [mentionFilter, setMentionFilter] = useState(() =>
    props.focus?.startsWith("mention:") ? props.focus.slice(8) : "",
  );
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    props.focus && !props.focus.startsWith("mention:") && !props.focus.startsWith("group:")
      ? props.focus
      : null,
  );
  const [editing, setEditing] = useState<"new" | "edit" | null>(null);
  const [expandedArtifact, setExpandedArtifact] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    api
      .vaultList()
      .then((list) => {
        if (!gone) setArtifacts(list.map((x) => x.record));
      })
      .catch(() => {
        if (!gone) setArtifacts([]);
      });
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    if (!props.focus) return;
    if (props.focus.startsWith("mention:")) {
      setGroup("all");
      setMentionFilter(props.focus.slice(8));
      setSelectedId(null);
      setEditing(null);
    } else if (props.focus === "group:filaments") {
      setGroup("filaments");
      setMentionFilter("");
      setEditing(null);
    } else {
      setSelectedId(props.focus);
      setGroup("all");
      setEditing(null);
    }
  }, [props.focus]);

  const candidates = useMemo(() => buildMentionCandidates(ws, artifacts), [ws, artifacts]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const n of ws.notes) {
      for (const t of n.record.tags ?? []) set.add(t.toLowerCase());
    }
    return [...set].sort();
  }, [ws.notes]);

  const parsedMentionFilter = useMemo(() => {
    if (!mentionFilter) return null;
    const colon = mentionFilter.indexOf(":");
    if (colon <= 0) return null;
    return {
      kind: mentionFilter.slice(0, colon) as NoteMentionKind,
      id: mentionFilter.slice(colon + 1),
    };
  }, [mentionFilter]);

  const scopedNotes = useMemo(() => {
    let base = ws.notes;
    if (group === "repairs") {
      base = base.filter((n) => isRepairOrDowntimeNote(n.record));
    } else if (group === "filaments") {
      base = base.filter((n) => isFilamentMaterialNote(n.record));
    }
    const filtered = filterNotes(base, {
      query,
      kind: kindFilter,
      tag: tagFilter,
      mention: parsedMentionFilter,
    });
    return sortNotes(filtered);
  }, [ws.notes, group, query, kindFilter, tagFilter, parsedMentionFilter]);

  const repairTickets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ws.tickets
      .filter((t) => {
        if (!q) return true;
        return [t.record.title, t.record.resolution, ...(t.record.tags ?? [])]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(q);
      })
      .slice(0, 30);
  }, [ws.tickets, query]);

  const filamentJournal = useMemo(() => {
    const q = query.trim().toLowerCase();
    return filamentJournalEntries(ws.journal)
      .filter((j) => {
        if (!q) return true;
        const r = j.record.links.reagent ? ws.reagentById.get(j.record.links.reagent)?.reagent : undefined;
        return [j.record.text, j.record.issue, r?.brand, r?.name, j.record.links.color]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(q);
      })
      .slice(0, 30);
  }, [ws.journal, ws.reagentById, query]);

  const artifactProblems: ArtifactProblemEntry[] = useMemo(() => {
    const ranked = rankArtifactProblems(
      artifacts,
      ws.prints.map((p) => p.record),
      ws.tickets.map((t) => t.record),
      ws.notes.map((n) => n.record),
      10,
    );
    const q = query.trim().toLowerCase();
    if (!q) return ranked;
    return ranked.filter((e) => e.artifact.title.toLowerCase().includes(q));
  }, [artifacts, ws.prints, ws.tickets, ws.notes, query]);

  const selected = useMemo(() => {
    if (editing === "new") return null;
    if (selectedId) {
      const hit = ws.notes.find((n) => n.record.id === selectedId);
      if (hit) return hit;
    }
    return scopedNotes[0] ?? null;
  }, [ws.notes, scopedNotes, selectedId, editing]);

  const repairCount = useMemo(
    () => ws.notes.filter((n) => isRepairOrDowntimeNote(n.record)).length + ws.tickets.length,
    [ws.notes, ws.tickets],
  );
  const filamentCount = useMemo(
    () => ws.notes.filter((n) => isFilamentMaterialNote(n.record)).length + filamentJournalEntries(ws.journal).length,
    [ws.notes, ws.journal],
  );

  const noLibrary = !ws.status?.library;

  const handlePin = async (item: StoredRecord<NoteRecord>) => {
    setError(null);
    try {
      const saved = await toggleNotePinned(item);
      ws.patchRecord("note", saved);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };

  const handleDelete = async (item: StoredRecord<NoteRecord>) => {
    setError(null);
    try {
      await deleteNote(item);
      if (selectedId === item.record.id) setSelectedId(null);
      setEditing(null);
      await ws.reload();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };

  return (
    <div className="notes-page">
      <div className="page-head">
        <h1>Notes</h1>
        <input
          className="search"
          type="search"
          placeholder="Search title, body, tags"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search notes"
        />
        {group !== "vault-problems" && (
          <>
            <select
              className="area-filter"
              aria-label="Kind"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value as "all" | NoteKind)}
            >
              <option value="all">All kinds</option>
              <option value="note">Notes</option>
              <option value="article">Articles</option>
            </select>
            {allTags.length > 0 && (
              <select
                className="area-filter"
                aria-label="Filter by tag"
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
              >
                <option value="">All tags</option>
                {allTags.map((t) => (
                  <option key={t} value={t}>
                    #{t}
                  </option>
                ))}
              </select>
            )}
            <select
              className="area-filter"
              aria-label="Mentions of"
              value={mentionFilter}
              onChange={(e) => setMentionFilter(e.target.value)}
            >
              <option value="">Mentions any record</option>
              {candidates.slice(0, 120).map((c) => (
                <option key={`${c.kind}:${c.id}`} value={`${c.kind}:${c.id}`}>
                  {MENTION_KIND_LABEL[c.kind]}: {c.label}
                </option>
              ))}
            </select>
          </>
        )}
        <button
          className="btn primary"
          disabled={noLibrary}
          onClick={() => {
            setGroup("all");
            setEditing("new");
          }}
        >
          + New note
        </button>
      </div>

      <div className="notes-views-bar" role="group" aria-label="Grouped views">
        <button
          type="button"
          className={`chip ${group === "all" ? "on" : ""}`}
          onClick={() => setGroup("all")}
        >
          All notes ({ws.notes.length})
        </button>
        <button
          type="button"
          className={`chip ${group === "repairs" ? "on" : ""}`}
          onClick={() => setGroup("repairs")}
        >
          Repairs and downtime ({repairCount})
        </button>
        <button
          type="button"
          className={`chip ${group === "filaments" ? "on" : ""}`}
          onClick={() => setGroup("filaments")}
        >
          Filament and material notes ({filamentCount})
        </button>
        <button
          type="button"
          className={`chip ${group === "vault-problems" ? "on" : ""}`}
          onClick={() => setGroup("vault-problems")}
        >
          Vault artifacts with the most problems ({artifactProblems.length})
        </button>
      </div>

      {error && <div className="notice error" style={{ margin: "0 20px 12px" }}>{error}</div>}

      {group === "vault-problems" ? (
        <div className="grid-wrap notes-grouped-wrap">
          {artifactProblems.length === 0 ? (
            <div className="hero">
              <div className="hero-title">No problem artifacts yet</div>
              <div className="muted">
                Vault models with failed prints, print issue reasons, linked tickets, or notes mentioning them will appear here, ranked by problem count.
              </div>
            </div>
          ) : (
            <div className="notes-problem-list">
              {artifactProblems.map((entry, idx) => {
                const isOpen = expandedArtifact === entry.artifact.id;
                return (
                  <div key={entry.artifact.id} className="card notes-problem-row">
                    <div className="notes-problem-head">
                      <span className="notes-problem-rank">#{idx + 1}</span>
                      <div className="notes-problem-title">
                        <button
                          type="button"
                          className="linkish"
                          onClick={() => ws.go("vault", entry.artifact.id)}
                        >
                          <b>{entry.artifact.title}</b>
                        </button>
                        <div className="small muted">
                          {entry.failedPrints.length > 0 && `${entry.failedPrints.length} print issue${entry.failedPrints.length === 1 ? "" : "s"}`}
                          {entry.failedPrints.length > 0 && (entry.tickets.length > 0 || entry.notes.length > 0) && " · "}
                          {entry.tickets.length > 0 && `${entry.tickets.length} ticket${entry.tickets.length === 1 ? "" : "s"}`}
                          {entry.tickets.length > 0 && entry.notes.length > 0 && " · "}
                          {entry.notes.length > 0 && `${entry.notes.length} note${entry.notes.length === 1 ? "" : "s"}`}
                        </div>
                      </div>
                      <span className="tag warn">
                        {entry.total} {entry.total === 1 ? "problem" : "problems"}
                      </span>
                      <button
                        type="button"
                        className="btn small-btn"
                        aria-expanded={isOpen}
                        onClick={() => setExpandedArtifact(isOpen ? null : entry.artifact.id)}
                      >
                        {isOpen ? "Hide problems" : "Show problems"}
                      </button>
                      <button
                        type="button"
                        className="btn small-btn"
                        onClick={() => ws.go("vault", entry.artifact.id)}
                      >
                        Open in Vault
                      </button>
                    </div>
                    {isOpen && (
                      <div className="notes-problem-detail">
                        {entry.failedPrints.length > 0 && (
                          <div className="notes-problem-group">
                            <div className="small muted"><b>Prints with issues</b></div>
                            {entry.failedPrints.map((p) => (
                              <div key={p.id} className="notes-problem-item">
                                <button
                                  type="button"
                                  className="linkish"
                                  onClick={() => ws.go("prints", p.companion)}
                                >
                                  {p.file || p.id}
                                </button>
                                <span className="small muted">
                                  {" "}· {p.verdict ?? p.status}
                                  {p.reasons?.length ? ` (${p.reasons.join(", ")})` : ""} · {showWhen(p.start)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                        {entry.tickets.length > 0 && (
                          <div className="notes-problem-group">
                            <div className="small muted"><b>Tickets</b></div>
                            {entry.tickets.map((t) => (
                              <div key={t.id} className="notes-problem-item">
                                <button
                                  type="button"
                                  className="linkish"
                                  onClick={() => ws.go("tickets", t.id)}
                                >
                                  {t.title}
                                </button>
                                <span className="small muted"> · {t.status} · {showWhen(t.opened_at)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {entry.notes.length > 0 && (
                          <div className="notes-problem-group">
                            <div className="small muted"><b>Notes</b></div>
                            {entry.notes.map((n) => (
                              <div key={n.id} className="notes-problem-item">
                                <button
                                  type="button"
                                  className="linkish"
                                  onClick={() => {
                                    setGroup("all");
                                    setSelectedId(n.id);
                                    setEditing(null);
                                  }}
                                >
                                  {n.title}
                                </button>
                                <span className="small muted"> · {n.kind}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="notes-split">
          <div className="notes-list-pane">
            {scopedNotes.length === 0 && group === "all" && !query && !tagFilter && !mentionFilter && kindFilter === "all" ? (
              <div className="notes-empty">
                <div className="small muted">No notes yet.</div>
                <button className="btn primary small-btn" disabled={noLibrary} onClick={() => setEditing("new")}>
                  + New note
                </button>
              </div>
            ) : (
              <>
                {scopedNotes.length === 0 && (
                  <div className="small muted" style={{ padding: "12px 14px" }}>
                    No matching notes.
                  </div>
                )}
                {scopedNotes.map((item) => {
                  const n = item.record;
                  const active = editing !== "new" && selected?.record.id === n.id;
                  const snippet = (n.body ?? "").replace(/\s+/g, " ").trim().slice(0, 110);
                  return (
                    <button
                      key={n.id}
                      type="button"
                      className={`notes-list-item ${active ? "active" : ""}`}
                      onClick={() => {
                        setSelectedId(n.id);
                        setEditing(null);
                      }}
                    >
                      <div className="notes-item-top">
                        <span className="notes-item-title">
                          {n.pinned && <span className="note-pin-mark" title="Pinned">★ </span>}
                          {n.title}
                        </span>
                        <span className={`tag note-kind-tag ${n.kind}`}>{n.kind === "article" ? "Article" : "Note"}</span>
                      </div>
                      {snippet && <div className="notes-item-snippet small muted">{snippet}</div>}
                      <div className="notes-item-meta small muted">
                        <LockBadge />
                        <span>{showWhen(n.updated_at || n.created_at)}</span>
                        {(n.tags ?? []).slice(0, 3).map((t) => (
                          <span key={t} className="tag">#{t}</span>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </>
            )}

            {group === "repairs" && (
              <div className="notes-companion-section">
                <div className="section-title">Tickets ({repairTickets.length})</div>
                {repairTickets.length === 0 ? (
                  <div className="small muted" style={{ padding: "4px 12px 12px" }}>No tickets.</div>
                ) : (
                  repairTickets.map(({ record: t }) => {
                    const printer = ws.companions.find((c) => c.record.id === t.companion)?.record.nickname ?? t.companion;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className="notes-companion-row"
                        onClick={() => ws.go("tickets", t.id)}
                      >
                        <div className="notes-item-top">
                          <span><b>{t.title}</b></span>
                          <span className={`tag ${t.down ? "warn" : ""}`}>
                            {t.down ? "Down" : t.status}
                          </span>
                        </div>
                        <div className="small muted">
                          {printer} · {showWhen(t.opened_at)} · Open in Tickets ›
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {group === "filaments" && (
              <div className="notes-companion-section">
                <div className="section-title">Filament journal entries ({filamentJournal.length})</div>
                {filamentJournal.length === 0 ? (
                  <div className="small muted" style={{ padding: "4px 12px 12px" }}>No filament journal entries.</div>
                ) : (
                  filamentJournal.map(({ record: j }) => {
                    const r = j.links.reagent ? ws.reagentById.get(j.links.reagent)?.reagent : undefined;
                    const label = r ? `${r.brand} ${r.name}` : j.links.reagent ?? j.links.spool ?? "Filament";
                    return (
                      <button
                        key={j.id}
                        type="button"
                        className="notes-companion-row"
                        onClick={() => j.links.reagent && ws.go("filaments", j.links.reagent)}
                      >
                        <div className="notes-item-top">
                          <span><b>{label}</b>{j.links.color ? ` · ${j.links.color}` : ""}</span>
                          {j.issue && <span className="tag">{j.issue}</span>}
                        </div>
                        {j.text && <div className="small muted">{j.text}</div>}
                        <div className="small muted">{showWhen(j.at)}</div>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>

          <div className="notes-detail-pane">
            {editing === "new" ? (
              <NoteEditor
                mode="new"
                candidates={candidates}
                artifacts={artifacts}
                onCancel={() => setEditing(null)}
                onSaved={(saved) => {
                  ws.patchRecord("note", saved);
                  setSelectedId(saved.record.id);
                  setEditing(null);
                }}
              />
            ) : editing === "edit" && selected ? (
              <NoteEditor
                mode="edit"
                existing={selected}
                candidates={candidates}
                artifacts={artifacts}
                onCancel={() => setEditing(null)}
                onSaved={(saved) => {
                  ws.patchRecord("note", saved);
                  setSelectedId(saved.record.id);
                  setEditing(null);
                }}
              />
            ) : selected ? (
              <NoteReader
                item={selected}
                artifacts={artifacts}
                onEdit={() => setEditing("edit")}
                onPin={() => handlePin(selected)}
                onDelete={() => handleDelete(selected)}
              />
            ) : (
              <div className="hero">
                <div className="hero-title">Your private workshop notebook</div>
                <div className="muted">
                  Write quick notes or longer articles, and type <code>@</code> to link printers, filaments, spools, Vault models, tickets, prints, or maintenance tasks.
                </div>
                <button className="btn primary" disabled={noLibrary} onClick={() => setEditing("new")}>
                  + New note
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function NoteReader(props: {
  item: StoredRecord<NoteRecord>;
  artifacts: Artifact[];
  onEdit: () => void;
  onPin: () => void;
  onDelete: () => void;
}) {
  const ws = useWorkshop();
  const n = props.item.record;
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <div className="note-reader">
      <div className="note-reader-head">
        <div>
          <div className="note-reader-badges">
            <span className={`tag note-kind-tag ${n.kind}`}>{n.kind === "article" ? "Article" : "Note"}</span>
            <LockBadge />
            {n.pinned && <span className="tag">★ Pinned</span>}
          </div>
          <h2>{n.title}</h2>
          <div className="small muted">
            Updated {showWhen(n.updated_at || n.created_at)}
            {n.created_at && n.updated_at && n.created_at !== n.updated_at ? ` · Created ${showWhen(n.created_at)}` : ""}
          </div>
        </div>
        <div className="note-reader-actions">
          <button type="button" className="btn small-btn" onClick={props.onPin}>
            {n.pinned ? "Unpin" : "Pin"}
          </button>
          <button type="button" className="btn primary small-btn" onClick={props.onEdit}>
            Edit
          </button>
          {!confirmDelete ? (
            <button type="button" className="btn danger small-btn" onClick={() => setConfirmDelete(true)}>
              Delete
            </button>
          ) : (
            <span className="note-confirm-del">
              <button type="button" className="btn danger small-btn" onClick={props.onDelete}>
                Confirm delete
              </button>
              <button type="button" className="btn small-btn" onClick={() => setConfirmDelete(false)}>
                Cancel
              </button>
            </span>
          )}
        </div>
      </div>

      {(n.tags ?? []).length > 0 && (
        <div className="chips" style={{ marginBottom: 12 }}>
          {(n.tags ?? []).map((t) => (
            <span key={t} className="tag">#{t}</span>
          ))}
        </div>
      )}

      <div className="card note-body-card">
        <MarkdownView source={n.body} ws={ws} artifacts={props.artifacts} />
      </div>
    </div>
  );
}

interface MentionTrigger {
  atIndex: number;
  caret: number;
  query: string;
}

function detectMentionTrigger(text: string, caret: number): MentionTrigger | null {
  const before = text.slice(0, caret);
  const lastAt = before.lastIndexOf("@");
  if (lastAt === -1) return null;
  if (lastAt > 0 && !/[\s([{-]/.test(before[lastAt - 1])) return null;
  const query = before.slice(lastAt + 1);
  // Stop if user already typed `[` (an existing formatted mention) or newline or > 32 chars
  if (/[\n\r[\]()]/.test(query) || query.length > 32) return null;
  return { atIndex: lastAt, caret, query };
}

export function NoteEditor(props: {
  mode: "new" | "edit";
  existing?: StoredRecord<NoteRecord>;
  initialBody?: string;
  initialTitle?: string;
  candidates: MentionCandidate[];
  artifacts: Artifact[];
  onCancel: () => void;
  onSaved: (saved: StoredRecord<NoteRecord>) => void;
}) {
  const ws = useWorkshop();
  const [kind, setKind] = useState<NoteKind>(props.existing?.record.kind ?? "note");
  const [title, setTitle] = useState(props.existing?.record.title ?? props.initialTitle ?? "");
  const [body, setBody] = useState(props.existing?.record.body ?? props.initialBody ?? "");
  const [tags, setTags] = useState<string[]>(props.existing?.record.tags ?? []);
  const [tagInput, setTagInput] = useState("");
  const [pinned, setPinned] = useState<boolean>(!!props.existing?.record.pinned);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [trigger, setTrigger] = useState<MentionTrigger | null>(null);
  const [pickerIndex, setPickerIndex] = useState(0);

  const pickerMatches = useMemo(() => {
    if (!trigger) return [];
    const q = trigger.query.trim().toLowerCase();
    const list = q
      ? props.candidates.filter(
          (c) =>
            c.label.toLowerCase().includes(q) ||
            (c.subtitle ?? "").toLowerCase().includes(q) ||
            MENTION_KIND_LABEL[c.kind].toLowerCase().includes(q),
        )
      : props.candidates;
    return list.slice(0, 12);
  }, [trigger, props.candidates]);

  const insertMention = (c: MentionCandidate) => {
    const token = formatMention(c.label, c.kind, c.id);
    if (trigger) {
      const next = body.slice(0, trigger.atIndex) + token + " " + body.slice(trigger.caret);
      setBody(next);
      setTrigger(null);
      setPickerIndex(0);
      const nextPos = trigger.atIndex + token.length + 1;
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextPos, nextPos);
      });
    } else {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? body.length;
      const end = el?.selectionEnd ?? body.length;
      const next = body.slice(0, start) + token + " " + body.slice(end);
      setBody(next);
      const nextPos = start + token.length + 1;
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(nextPos, nextPos);
      });
    }
  };

  const addTag = () => {
    const clean = tagInput.trim().toLowerCase().replace(/^#+/, "");
    if (clean && !tags.includes(clean)) {
      setTags([...tags, clean]);
    }
    setTagInput("");
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const draft = { kind, title, body, tags, pinned };
      const saved =
        props.mode === "edit" && props.existing
          ? await updateNote(props.existing, draft)
          : await createNote(draft, ws.notes);
      props.onSaved(saved);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      setBusy(false);
    }
  };

  return (
    <div className="note-editor">
      <div className="note-editor-top">
        <div className="seg" role="group" aria-label="Note type">
          <button type="button" className={kind === "note" ? "on" : ""} onClick={() => setKind("note")}>
            Note
          </button>
          <button type="button" className={kind === "article" ? "on" : ""} onClick={() => setKind("article")}>
            Article
          </button>
        </div>
        <LockBadge />
        <button
          type="button"
          className={`btn small-btn ${pinned ? "primary" : ""}`}
          onClick={() => setPinned(!pinned)}
          aria-pressed={pinned}
        >
          {pinned ? "★ Pinned" : "☆ Pin"}
        </button>
        <span style={{ flex: 1 }} />
        <div className="seg" role="group" aria-label="Editor mode">
          <button type="button" className={!preview ? "on" : ""} onClick={() => setPreview(false)}>
            Write
          </button>
          <button type="button" className={preview ? "on" : ""} onClick={() => setPreview(true)}>
            Preview
          </button>
        </div>
      </div>

      {error && <div className="notice error">{error}</div>}

      <label className="field">
        <span>Title</span>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={kind === "article" ? "e.g. PETG drying & bed prep guide" : "Short title for this note"}
          autoFocus
        />
      </label>

      <div className="field">
        <div className="note-body-label-row">
          <span>Body (Markdown · type <code>@</code> to tag a record)</span>
          {!preview && (
            <button
              type="button"
              className="linkish small"
              onClick={() => {
                const el = textareaRef.current;
                const pos = el?.selectionStart ?? body.length;
                const prefix = pos > 0 && !/\s/.test(body[pos - 1]) ? " @" : "@";
                const next = body.slice(0, pos) + prefix + body.slice(pos);
                const nextPos = pos + prefix.length;
                setBody(next);
                setTrigger({ atIndex: nextPos - 1, caret: nextPos, query: "" });
                setPickerIndex(0);
                requestAnimationFrame(() => {
                  el?.focus();
                  el?.setSelectionRange(nextPos, nextPos);
                });
              }}
            >
              + Insert @mention
            </button>
          )}
        </div>

        {preview ? (
          <div className="card note-preview-box">
            <MarkdownView source={body} ws={ws} artifacts={props.artifacts} />
          </div>
        ) : (
          <div className="note-textarea-wrap">
            <textarea
              ref={textareaRef}
              className="note-textarea"
              rows={kind === "article" ? 14 : 8}
              value={body}
              placeholder="Write in Markdown. Type @ to mention a printer, filament, spool, Vault model, ticket, print, or maintenance task."
              onChange={(e) => {
                const val = e.target.value;
                setBody(val);
                const nextTrigger = detectMentionTrigger(val, e.target.selectionStart);
                setTrigger(nextTrigger);
                setPickerIndex(0);
              }}
              onKeyDown={(e) => {
                if (!trigger || pickerMatches.length === 0) return;
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setPickerIndex((i) => (i + 1) % pickerMatches.length);
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setPickerIndex((i) => (i - 1 + pickerMatches.length) % pickerMatches.length);
                } else if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  insertMention(pickerMatches[pickerIndex]);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setTrigger(null);
                }
              }}
            />
            {trigger && pickerMatches.length > 0 && (
              <div className="mention-picker" role="listbox" aria-label="Mention a record">
                {pickerMatches.map((c, idx) => (
                  <button
                    key={`${c.kind}:${c.id}`}
                    type="button"
                    role="option"
                    aria-selected={idx === pickerIndex}
                    className={`mention-picker-row ${idx === pickerIndex ? "on" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insertMention(c);
                    }}
                  >
                    <span className="mention-kind">{MENTION_KIND_LABEL[c.kind]}</span>
                    <span className="mention-picker-label">{c.label}</span>
                    {c.subtitle && <span className="small muted">{c.subtitle}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="field">
        <span>Tags</span>
        <div className="note-tags-editor">
          {tags.map((t) => (
            <span key={t} className="tag note-tag-chip">
              #{t}
              <button
                type="button"
                aria-label={`Remove tag ${t}`}
                onClick={() => setTags(tags.filter((x) => x !== t))}
              >
                ×
              </button>
            </span>
          ))}
          <input
            className="note-tag-input"
            value={tagInput}
            placeholder="Add tag (e.g. repair, drying)…"
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                addTag();
              }
            }}
            onBlur={() => {
              if (tagInput.trim()) addTag();
            }}
          />
        </div>
      </div>

      <div className="note-editor-foot">
        <button type="button" className="btn" disabled={busy} onClick={props.onCancel}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={busy || !title.trim()} onClick={save}>
          {busy ? "Saving…" : props.mode === "edit" ? "Save changes" : "Save note"}
        </button>
      </div>
    </div>
  );
}

/**
 * Compact "Notes" card for printer detail, filament detail, and Vault artifact detail pages.
 * Lists notes mentioning this record and lets the user create a new note pre-filled with its `@`-tag.
 */
export function RecordNotesSection(props: {
  kind: NoteMentionKind;
  id: string;
  label: string;
  heading?: string;
}) {
  const ws = useWorkshop();
  const [composing, setComposing] = useState(false);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);

  useEffect(() => {
    if (!composing) return;
    let gone = false;
    api
      .vaultList()
      .then((list) => {
        if (!gone) setArtifacts(list.map((x) => x.record));
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [composing]);

  const matching = useMemo(() => {
    return sortNotes(
      ws.notes.filter((n) =>
        noteMentionsOf(n.record).some((m) => m.kind === props.kind && m.id === props.id),
      ),
    );
  }, [ws.notes, props.kind, props.id]);

  const candidates = useMemo(
    () => (composing ? buildMentionCandidates(ws, artifacts) : []),
    [composing, ws, artifacts],
  );

  const prefill = `${formatMention(props.label, props.kind, props.id)} `;

  return (
    <div className="card record-notes-card">
      <div className="record-notes-head">
        <h3>{props.heading ?? "Notes"}</h3>
        <LockBadge />
        <span style={{ flex: 1 }} />
        {!composing && (
          <button
            type="button"
            className="btn small-btn"
            disabled={!ws.status?.library}
            onClick={() => setComposing(true)}
          >
            + Note
          </button>
        )}
      </div>

      {composing ? (
        <NoteEditor
          mode="new"
          initialBody={prefill}
          candidates={candidates}
          artifacts={artifacts}
          onCancel={() => setComposing(false)}
          onSaved={(saved) => {
            ws.patchRecord("note", saved);
            setComposing(false);
          }}
        />
      ) : matching.length === 0 ? (
        <p className="muted small">
          No private notes mention {props.label} yet.
        </p>
      ) : (
        <div className="record-notes-list">
          {matching.map(({ record: n }) => (
            <button
              key={n.id}
              type="button"
              className="record-note-row"
              onClick={() => ws.go("notes", n.id)}
            >
              <span className="record-note-title">
                {n.pinned && <span className="note-pin-mark">★ </span>}
                <b>{n.title}</b>
              </span>
              <span className={`tag note-kind-tag ${n.kind}`}>{n.kind === "article" ? "Article" : "Note"}</span>
              <span className="small muted">{showWhen(n.updated_at || n.created_at)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
