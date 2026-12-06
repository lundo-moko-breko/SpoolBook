import { useState } from "react";
import { api } from "../api";
import type { JournalEntry, JournalIssue } from "../types";
import { useWorkshop, type Workshop } from "../workshop";
import { addJournal, issueLabel, issuesBy, ISSUES, journalFor, SEVERITY, type JournalFilter } from "../ledger";
import { feedOf, feedsOf, spoolNo } from "../spools";

/** Words for what an entry is about, leaving out what the panel already shows. */
function about(ws: Workshop, l: JournalEntry["links"], skip: JournalFilter): string {
  const parts: string[] = [];
  if (l.reagent && !skip.reagent) {
    const r = ws.reagentById.get(l.reagent)?.reagent;
    parts.push(r ? `${r.brand} ${r.name}` : l.reagent);
  }
  if (l.color && !skip.color && !skip.spool) parts.push(l.color);
  if (l.spool && !skip.spool) {
    const s = ws.spools.find((x) => x.record.id === l.spool)?.record;
    if (s) parts.push(`spool #${spoolNo(s)}`);
  }
  if (l.companion && !skip.companion) {
    const c = ws.companions.find((x) => x.record.id === l.companion)?.record;
    parts.push(c?.nickname ?? l.companion);
  }
  if (l.feed) {
    const c = ws.companions.find((x) => x.record.id === l.companion)?.record;
    if (c) parts.push(feedOf(c, l.feed).name);
  }
  return parts.join(" · ");
}

/**
 * Notes and issues about one thing (a filament, spool or printer), with a
 * form to add one. `links` fills in what a new entry is about.
 */
export default function JournalPanel(props: { filter: JournalFilter; links: JournalEntry["links"]; title?: string; askPrinter?: boolean }) {
  const ws = useWorkshop();
  const entries = journalFor(ws.journal, props.filter);
  const [adding, setAdding] = useState(false);
  return (
    <div className="journal">
      <div className="journal-head">
        <h3 style={{ margin: 0 }}>{props.title ?? "Journal"}</h3>
        <span className="muted small">{entries.length ? `${entries.length} entr${entries.length === 1 ? "y" : "ies"}` : "Nothing yet"}</span>
        {!adding && ws.status?.library && <button className="btn small-btn" onClick={() => setAdding(true)}>+ Note or issue</button>}
      </div>
      {adding && <JournalForm links={props.links} askPrinter={props.askPrinter ?? !props.links.companion} onDone={() => setAdding(false)} />}
      {entries.length > 0 && <IssueSummary entries={entries} filter={props.filter} />}
      <div className="journal-list">
        {entries.slice(0, 50).map((j) => (
          <div key={j.path} className="journal-entry">
            <div className="journal-meta small">
              <span>{j.record.at}</span>
              {j.record.issue && <span className={`tag issue sev${j.record.severity ?? 1}`}>{issueLabel(j.record.issue)}{j.record.severity && j.record.severity > 1 ? ` · ${SEVERITY[j.record.severity]}` : ""}</span>}
              <span className="muted">{about(ws, j.record.links, props.filter)}</span>
              <button
                className="linkish small"
                style={{ marginLeft: "auto" }}
                onClick={async () => {
                  await api.deleteRecord(j.path, j.version);
                  await ws.reload();
                }}
              >
                Delete
              </button>
            </div>
            {j.record.text && <div className="journal-text">{j.record.text}</div>}
          </div>
        ))}
      </div>
    </div>
  );
}

/** "3 issues: 2 on the AMS Lite, 1 direct" style counts, for spotting patterns. */
function IssueSummary(props: { entries: Workshop["journal"]; filter: JournalFilter }) {
  const ws = useWorkshop();
  const issues = props.entries.filter((j) => j.record.issue);
  if (issues.length < 2) return null;
  const name = (k: keyof JournalEntry["links"], id: string) => {
    if (!id) return "not recorded";
    if (k === "reagent") {
      const r = ws.reagentById.get(id)?.reagent;
      return r ? `${r.brand} ${r.name}` : id;
    }
    if (k === "companion") return ws.companions.find((x) => x.record.id === id)?.record.nickname ?? id;
    return id;
  };
  const rows: [string, [string, number][]][] = [];
  if (!props.filter.companion) rows.push(["By printer", issuesBy(issues, "companion").map(([id, n]) => [name("companion", id), n])]);
  if (!props.filter.reagent) rows.push(["By filament", issuesBy(issues, "reagent").map(([id, n]) => [name("reagent", id), n])]);
  // Feeds only mean something within a printer.
  const feeds = new Map<string, number>();
  for (const j of issues) {
    const c = ws.companions.find((x) => x.record.id === j.record.links.companion)?.record;
    if (!c || !j.record.links.feed) continue;
    const label = props.filter.companion ? feedOf(c, j.record.links.feed).name : `${c.nickname}, ${feedOf(c, j.record.links.feed).name}`;
    feeds.set(label, (feeds.get(label) ?? 0) + 1);
  }
  if (feeds.size) rows.push(["By feed", [...feeds.entries()].sort((a, b) => b[1] - a[1])]);
  const kinds = new Map<string, number>();
  for (const j of issues) kinds.set(issueLabel(j.record.issue), (kinds.get(issueLabel(j.record.issue)) ?? 0) + 1);
  rows.unshift(["Issues", [...kinds.entries()].sort((a, b) => b[1] - a[1])]);
  return (
    <div className="issue-summary small">
      {rows.filter(([, v]) => v.length).map(([k, v]) => (
        <div key={k}>
          <span className="muted">{k}:</span> {v.map(([n, c]) => `${n} ${c}`).join(", ")}
        </div>
      ))}
    </div>
  );
}

export function JournalForm(props: { links: JournalEntry["links"]; askPrinter: boolean; onDone: () => void }) {
  const ws = useWorkshop();
  const [text, setText] = useState("");
  const [issue, setIssue] = useState<JournalIssue | "">("");
  const [severity, setSeverity] = useState(1);
  const [companion, setCompanion] = useState(props.links.companion ?? "");
  const [feed, setFeed] = useState(props.links.feed ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const c = ws.companions.find((x) => x.record.id === companion)?.record;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await addJournal({
        text,
        ...(issue ? { issue, severity: severity as 1 | 2 | 3 } : {}),
        links: { ...props.links, companion: companion || undefined, feed: companion ? feed || undefined : undefined },
      });
      await ws.reload();
      props.onDone();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      setBusy(false);
    }
  };
  return (
    <div className="journal-form">
      <textarea rows={3} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="What happened, or anything worth remembering…" />
      <div className="journal-form-row">
        <select value={issue} onChange={(e) => setIssue(e.target.value as JournalIssue | "")} aria-label="Issue">
          <option value="">Just a note</option>
          <optgroup label="An issue">
            {ISSUES.map((i) => (
              <option key={i.id} value={i.id}>{i.label}</option>
            ))}
          </optgroup>
        </select>
        {issue && (
          <select value={severity} onChange={(e) => setSeverity(Number(e.target.value))} aria-label="How bad">
            {[1, 2, 3].map((n) => (
              <option key={n} value={n}>{SEVERITY[n]}</option>
            ))}
          </select>
        )}
        {props.askPrinter && ws.companions.length > 0 && (
          <select value={companion} onChange={(e) => { setCompanion(e.target.value); setFeed(""); }} aria-label="On which printer">
            <option value="">No printer</option>
            {ws.companions.map((x) => (
              <option key={x.record.id} value={x.record.id}>{x.record.nickname}</option>
            ))}
          </select>
        )}
        {c && feedsOf(c).length > 1 && (
          <select value={feed} onChange={(e) => setFeed(e.target.value)} aria-label="Which feed">
            <option value="">Any feed</option>
            {feedsOf(c).map((f) => (
              <option key={f.id} value={f.id}>{f.name}</option>
            ))}
          </select>
        )}
      </div>
      {error && <div className="notice error">{error}</div>}
      <div className="journal-form-row">
        <button className="btn primary" disabled={busy || (!text.trim() && !issue)} onClick={save}>Save</button>
        <button className="btn" onClick={props.onDone}>Cancel</button>
      </div>
    </div>
  );
}
