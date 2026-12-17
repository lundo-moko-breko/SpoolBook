import { useState } from "react";
import Icon from "../components/Icon";
import { clearNotice, clearNotices, NOTICE_KINDS, openNotices, restoreNotice, sortNotices, type NoticeRec } from "../notices";
import { showWhen } from "../time";
import { useWorkshop, type Page } from "../workshop";

/**
 * Notifications: everything that wants your attention, newest first. Each one
 * takes you to the page that fixes it, and can be cleared here (on every
 * device at once: the list lives in the library).
 */
export default function NoticesPage() {
  const ws = useWorkshop();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showCleared, setShowCleared] = useState(false);
  const all = sortNotices(ws.notices);
  const open = openNotices(all);
  const cleared = all.filter((n) => n.record.cleared_at);

  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
      await ws.reload();
    }
  };

  const row = (n: NoticeRec, isCleared: boolean) => {
    const r = n.record;
    const kind = NOTICE_KINDS[r.kind] ?? NOTICE_KINDS.other;
    return (
      <li key={n.path} className={`notice-row ${r.level ?? "info"} ${isCleared ? "cleared" : ""}`}>
        <span className="notice-icon" aria-hidden="true"><Icon name={kind.icon} size={20} /></span>
        <div className="notice-main">
          <div className="notice-title">{r.title}</div>
          {r.text && !isCleared && <div className="notice-text">{r.text}</div>}
          <div className="notice-meta small muted">
            {kind.label} · {showWhen(r.at)}
            {r.mode === "condition" && !isCleared && " · goes away once fixed"}
            {isCleared && r.cleared_at && ` · cleared ${showWhen(r.cleared_at)}`}
          </div>
        </div>
        <div className="notice-acts">
          {r.link && !isCleared && (
            <button className="btn primary" onClick={() => ws.go(r.link!.page as Page, r.link!.focus)}>
              {r.link.label ?? "Go there"}
            </button>
          )}
          {isCleared ? (
            <button className="btn" disabled={busy} onClick={() => run(() => restoreNotice(n))}>Bring back</button>
          ) : (
            <button className="btn" disabled={busy} onClick={() => run(() => clearNotice(n))} aria-label={`Clear: ${r.title}`}>Clear</button>
          )}
        </div>
      </li>
    );
  };

  return (
    <>
      <div className="page-head">
        <h1>Notifications</h1>
        <span className="muted">{open.length ? `${open.length} waiting` : "All clear"}</span>
        <span style={{ flex: 1 }} />
        {open.length > 1 && (
          <button className="btn" disabled={busy} onClick={() => run(() => clearNotices(open))}>Clear all</button>
        )}
      </div>
      <div className="notices-page">
        {error && <div className="notice error" role="alert">{error}</div>}
        {open.length === 0 ? (
          <div className="notices-empty">
            <div className="notices-empty-title">Nothing needs you right now</div>
            <div className="small muted">Finished and failed prints, printer errors, low spools in a printer and models waiting in the Vault show up here. When something does, the orb on the wizard's staff lights up.</div>
          </div>
        ) : (
          <ul className="notice-list">{open.map((n) => row(n, false))}</ul>
        )}
        {cleared.length > 0 && (
          <div className="notices-cleared">
            <button className="linkish" aria-expanded={showCleared} onClick={() => setShowCleared(!showCleared)}>
              {showCleared ? "Hide" : "Show"} cleared this week ({cleared.length})
            </button>
            {showCleared && <ul className="notice-list">{cleared.map((n) => row(n, true))}</ul>}
          </div>
        )}
        <p className="small muted notices-foot">The list is kept in your library, so clearing here clears it on every computer and phone. Sending notifications to your phone or by email comes next, in Settings.</p>
      </div>
    </>
  );
}
