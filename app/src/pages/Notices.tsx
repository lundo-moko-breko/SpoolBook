import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ALERT_HISTORY_OPTIONS,
  ALERT_HOW_LABEL,
  DEFAULT_ALERT_HISTORY_MONTHS,
  groupAlertLogsByMonth,
  logAndClearNotice,
  saveAlertHistoryMonths,
  type AlertLogRec,
} from "../alertlog";
import { api, inDemo } from "../api";
import Icon from "../components/Icon";
import { clearNotice, clearNotices, NOTICE_KINDS, openNotices, restoreNotice, sortNotices, type NoticeRec } from "../notices";
import { isSafeHttpUrl } from "../reports.pure";
import { showWhen } from "../time";
import type { AlertLog, AlertLogHow, DeliveryLogEntry, Notice } from "../types";
import { useWorkshop, type Page } from "../workshop";

type Tab = "now" | "history" | "deliveries";
type DateRange = "all" | "7d" | "30d" | "12m";

const RANGE_OPTIONS: { value: DateRange; label: string }[] = [
  { value: "all", label: "All time" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "12m", label: "Last 12 months" },
];

function rangeCutoffMs(range: DateRange, nowMs: number): number | null {
  if (range === "all") return null;
  if (range === "7d") return nowMs - 7 * 24 * 60 * 60 * 1000;
  if (range === "30d") return nowMs - 30 * 24 * 60 * 60 * 1000;
  const d = new Date(nowMs);
  d.setUTCMonth(d.getUTCMonth() - 12);
  return d.getTime();
}

/**
 * Alerts (Lore › Alerts):
 * - Now: live notifications waiting for your attention, plus "Log and Clear" on
 *   printer/print alerts to record a Chronicle entry in one tap.
 * - History: permanent archive of cleared and self-resolved alerts, searchable
 *   and grouped by month.
 */
export default function NoticesPage(props: { focus?: string }) {
  const ws = useWorkshop();
  const [tab, setTab] = useState<Tab>(() =>
    props.focus === "deliveries" ? "deliveries" : props.focus?.startsWith("history") ? "history" : "now",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const [showCleared, setShowCleared] = useState(false);
  const [printerNowFilter, setPrinterNowFilter] = useState(() =>
    props.focus?.startsWith("printer:") ? props.focus.slice(8) : "",
  );
  const [spoolNowFilter, setSpoolNowFilter] = useState(() =>
    props.focus?.startsWith("spool:") ? props.focus.slice(6) : "",
  );
  const [filamentNowFilter, setFilamentNowFilter] = useState(() =>
    props.focus?.startsWith("filament:") ? props.focus.slice(9) : "",
  );

  // History tab state
  const [history, setHistory] = useState<AlertLogRec[] | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [savingRetention, setSavingRetention] = useState(false);
  const [query, setQuery] = useState("");
  const [printerFilter, setPrinterFilter] = useState(() =>
    props.focus?.startsWith("history:") ? props.focus.slice(8) : "",
  );
  const [kindFilter, setKindFilter] = useState("");
  const [levelFilter, setLevelFilter] = useState("");
  const [howFilter, setHowFilter] = useState<"" | AlertLogHow>("");
  const [rangeFilter, setRangeFilter] = useState<DateRange>("all");

  // Deliveries tab state
  const [deliveries, setDeliveries] = useState<DeliveryLogEntry[] | null>(null);
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);
  const [deliveriesError, setDeliveriesError] = useState<string | null>(null);

  useEffect(() => {
    if (!props.focus) return;
    if (props.focus === "deliveries") {
      setTab("deliveries");
    } else if (props.focus === "history") {
      setTab("history");
      setPrinterFilter("");
    } else if (props.focus.startsWith("history:")) {
      setTab("history");
      setPrinterFilter(props.focus.slice(8));
    } else if (props.focus.startsWith("printer:")) {
      setTab("now");
      setPrinterNowFilter(props.focus.slice(8));
      setSpoolNowFilter("");
      setFilamentNowFilter("");
    } else if (props.focus.startsWith("spool:")) {
      setTab("now");
      setSpoolNowFilter(props.focus.slice(6));
      setPrinterNowFilter("");
      setFilamentNowFilter("");
    } else if (props.focus.startsWith("filament:")) {
      setTab("now");
      setFilamentNowFilter(props.focus.slice(9));
      setPrinterNowFilter("");
      setSpoolNowFilter("");
    }
  }, [props.focus]);

  const all = sortNotices(ws.notices);
  const openAll = openNotices(all);
  const filamentSpoolIds = useMemo(() => {
    if (!filamentNowFilter) return null;
    const ids = new Set<string>();
    for (const s of ws.spools) {
      if (s.record.reagent_id === filamentNowFilter) ids.add(s.record.id);
    }
    return ids;
  }, [filamentNowFilter, ws.spools]);
  const open = printerNowFilter
    ? openAll.filter((n) => n.record.about?.printer === printerNowFilter)
    : spoolNowFilter
      ? openAll.filter((n) => n.record.about?.spool === spoolNowFilter)
      : filamentNowFilter && filamentSpoolIds
        ? openAll.filter((n) => {
            const sid = n.record.about?.spool;
            if (sid && filamentSpoolIds.has(sid)) return true;
            const f = n.record.link?.focus;
            return f === filamentNowFilter || Boolean(f && f.startsWith(`${filamentNowFilter}#`));
          })
        : openAll;
  const cleared = all.filter((n) => n.record.cleared_at);
  const deviceId = ws.status?.device_id;
  const retentionMonths = ws.loreSettings?.record.alert_history_months ?? DEFAULT_ALERT_HISTORY_MONTHS;

  const printerNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of ws.companions) {
      map.set(c.record.id, c.record.nickname || c.record.id);
    }
    return map;
  }, [ws.companions]);

  const printerLabel = (id?: string) => (id ? printerNames.get(id) ?? id : "");
  const spoolLabel = (id?: string) => {
    if (!id) return "";
    const s = ws.spools.find((x) => x.record.id === id)?.record;
    if (!s) return id;
    const r = ws.reagentById.get(s.reagent_id)?.reagent;
    const no = s.id.match(/-(\d+)$/)?.[1];
    return `${r ? `${r.brand} ${r.name}` : s.reagent_id} ${s.color}${no ? ` #${no}` : ""}`;
  };
  const filamentLabel = (id?: string) => {
    if (!id) return "";
    const r = ws.reagentById.get(id)?.reagent;
    return r ? `${r.brand} ${r.name}` : id;
  };

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast(null);
      toastTimer.current = null;
    }, 4500);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
  }, []);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await api.listRecords<AlertLog>("alert_log");
      setHistory(res.records);
    } catch (e) {
      setHistoryError(String(e).replace(/^Error: /, ""));
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const loadDeliveries = useCallback(async () => {
    setDeliveriesLoading(true);
    setDeliveriesError(null);
    try {
      setDeliveries(await api.notificationsLog(14, 100));
    } catch (e) {
      setDeliveriesError(String(e).replace(/^Error: /, ""));
    } finally {
      setDeliveriesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === "history") {
      void loadHistory();
    } else if (tab === "deliveries") {
      void loadDeliveries();
    }
  }, [tab, loadHistory, loadDeliveries]);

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
      if (history !== null) void loadHistory();
    }
  };

  const handleLogAndClear = async (n: NoticeRec) => {
    const printerId = n.record.about?.printer;
    if (!printerId) return;
    setBusy(true);
    setError(null);
    try {
      await logAndClearNotice(n, deviceId);
      showToast(`Logged to ${printerLabel(printerId)}'s Chronicle`);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
      await ws.reload();
      if (history !== null) void loadHistory();
    }
  };

  const handleRetentionChange = async (months: number) => {
    setSavingRetention(true);
    setHistoryError(null);
    try {
      const saved = await saveAlertHistoryMonths(months, ws.loreSettings);
      ws.patchRecord("setting", saved);
    } catch (e) {
      setHistoryError(String(e).replace(/^Error: /, ""));
    } finally {
      setSavingRetention(false);
    }
  };

  const printerOptions = useMemo(() => {
    const ids = new Map<string, string>(printerNames);
    for (const h of history ?? []) {
      const p = h.record.about?.printer;
      if (p && !ids.has(p)) ids.set(p, p);
    }
    return [...ids.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [printerNames, history]);

  const filteredHistory = useMemo(() => {
    if (!history) return [];
    const q = query.trim().toLowerCase();
    const cutoff = rangeCutoffMs(rangeFilter, Date.now());
    return history.filter((item) => {
      const r = item.record;
      if (printerFilter && r.about?.printer !== printerFilter) return false;
      if (kindFilter && r.kind !== kindFilter) return false;
      if (levelFilter && (r.level ?? "info") !== levelFilter) return false;
      if (howFilter && r.how !== howFilter) return false;
      if (cutoff !== null) {
        const t = Date.parse(r.at);
        if (!Number.isFinite(t) || t < cutoff) return false;
      }
      if (q) {
        const hay = `${r.title} ${r.text ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [history, query, printerFilter, kindFilter, levelFilter, howFilter, rangeFilter]);

  const groupedHistory = useMemo(() => groupAlertLogsByMonth(filteredHistory), [filteredHistory]);
  const hasActiveFilters = Boolean(query.trim() || printerFilter || kindFilter || levelFilter || howFilter || rangeFilter !== "all");

  const clearFilters = () => {
    setQuery("");
    setPrinterFilter("");
    setKindFilter("");
    setLevelFilter("");
    setHowFilter("");
    setRangeFilter("all");
  };

  const row = (n: NoticeRec, isCleared: boolean) => {
    const r = n.record;
    const kind = NOTICE_KINDS[r.kind] ?? NOTICE_KINDS.other;
    const canLog = !isCleared && Boolean(r.about?.printer);
    return (
      <li key={n.path} className={`notice-row ${r.level ?? "info"} ${isCleared ? "cleared" : ""}`}>
        <span className="notice-icon" aria-hidden="true"><Icon name={kind.icon} size={20} /></span>
        <div className="notice-main">
          <div className="notice-title">{r.title}</div>
          {r.text && !isCleared && <div className="notice-text">{r.text}</div>}
          <div className="notice-meta small muted">
            {kind.label} · {showWhen(r.at)}
            {r.mode === "condition" && !isCleared && " · goes away once fixed"}
            {isCleared && r.cleared_at && ` · ${r.logged ? "logged & cleared" : "cleared"} ${showWhen(r.cleared_at)}`}
          </div>
        </div>
        <div className="notice-acts">
          {r.link && !isCleared && (
            <button className="btn primary" onClick={() => ws.go(r.link!.page as Page, r.link!.focus)}>
              {r.link.label ?? "Go there"}
            </button>
          )}
          {!inDemo && r.external && !isCleared && isSafeHttpUrl(r.external.url) && (
            <a className="btn" href={r.external.url} target="_blank" rel="noopener noreferrer">
              {r.external.label ?? "Reorder"}
            </a>
          )}
          {canLog && (
            <button
              className="btn"
              disabled={busy}
              onClick={() => void handleLogAndClear(n)}
              aria-label={`Log to Chronicle and clear: ${r.title}`}
            >
              Log and Clear
            </button>
          )}
          {isCleared ? (
            <button className="btn" disabled={busy} onClick={() => run(() => restoreNotice(n))}>Bring back</button>
          ) : (
            <button className="btn" disabled={busy} onClick={() => run(() => clearNotice(n, deviceId))} aria-label={`Clear: ${r.title}`}>Clear</button>
          )}
        </div>
      </li>
    );
  };

  const historyRow = (item: AlertLogRec) => {
    const r = item.record;
    const kind = NOTICE_KINDS[r.kind as Notice["kind"]] ?? NOTICE_KINDS.other;
    const printerId = r.about?.printer;
    const howText = ALERT_HOW_LABEL[r.how] ?? r.how;
    return (
      <li key={item.path} className={`notice-row ${r.level ?? "info"} alert-history-row`}>
        <span className="notice-icon" aria-hidden="true"><Icon name={kind.icon} size={20} /></span>
        <div className="notice-main">
          <div className="notice-title">{r.title}</div>
          {r.text && <div className="notice-text">{r.text}</div>}
          <div className="notice-meta small muted">
            {kind.label}
            {printerId && <> · <b>{printerLabel(printerId)}</b></>}
            {" · "}happened {showWhen(r.at)}
            {" · "}
            <span className={`notice-how-tag how-${r.how}`}>{howText}</span>
            {r.cleared_at && ` ${showWhen(r.cleared_at)}`}
          </div>
        </div>
        <div className="notice-acts">
          {r.journal && printerId && (
            <button
              className="btn"
              onClick={() => ws.go("my-printers", printerId)}
              title={`Open ${printerLabel(printerId)}'s Chronicle`}
            >
              View in Chronicle
            </button>
          )}
        </div>
      </li>
    );
  };

  return (
    <>
      <div className="page-head">
        <h1>Alerts</h1>
        <div className="seg" role="tablist" aria-label="Alert views">
          <button
            role="tab"
            aria-selected={tab === "now"}
            className={tab === "now" ? "on" : ""}
            onClick={() => setTab("now")}
          >
            Now{open.length > 0 ? ` (${open.length})` : ""}
          </button>
          <button
            role="tab"
            aria-selected={tab === "history"}
            className={tab === "history" ? "on" : ""}
            onClick={() => setTab("history")}
          >
            History
          </button>
          <button
            role="tab"
            aria-selected={tab === "deliveries"}
            className={tab === "deliveries" ? "on" : ""}
            onClick={() => setTab("deliveries")}
          >
            Deliveries
          </button>
        </div>
        <span className="muted">
          {tab === "now"
            ? (open.length ? `${open.length} waiting` : "All clear")
            : tab === "history"
              ? history
                ? `${filteredHistory.length} of ${history.length} archived`
                : historyLoading ? "Loading…" : ""
              : deliveries
                ? `${deliveries.length} recent`
                : deliveriesLoading ? "Loading…" : ""}
        </span>
        <span style={{ flex: 1 }} />
        {tab === "now" && open.length > 1 && (
          <button className="btn" disabled={busy} onClick={() => run(() => clearNotices(open, deviceId))}>Clear all</button>
        )}
        {tab === "history" && (
          <button className="btn" disabled={historyLoading} onClick={() => void loadHistory()}>
            {historyLoading ? "Refreshing…" : "Refresh"}
          </button>
        )}
        {tab === "deliveries" && (
          <button className="btn" disabled={deliveriesLoading} onClick={() => void loadDeliveries()}>
            {deliveriesLoading ? "Refreshing…" : "Refresh"}
          </button>
        )}
      </div>

      {toast && (
        <div className="notice-toast" role="status" aria-live="polite">
          <span>{toast}</span>
          <button className="linkish" onClick={() => setToast(null)} aria-label="Dismiss message">Dismiss</button>
        </div>
      )}

      {tab === "now" ? (
        <div className="notices-page">
          {(printerNowFilter || spoolNowFilter || filamentNowFilter) && (
            <div className="alerts-filters" style={{ marginBottom: 10 }}>
              {printerNowFilter && <span className="tag">Printer: {printerLabel(printerNowFilter)}</span>}
              {spoolNowFilter && <span className="tag">Spool: {spoolLabel(spoolNowFilter)}</span>}
              {filamentNowFilter && <span className="tag">Filament: {filamentLabel(filamentNowFilter)}</span>}
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setPrinterNowFilter("");
                  setSpoolNowFilter("");
                  setFilamentNowFilter("");
                }}
              >
                Show all alerts
              </button>
            </div>
          )}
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
          <p className="small muted notices-foot">The list is kept in your library, so clearing here clears it on every computer and phone. Every cleared or self-resolved alert is archived in History.</p>
        </div>
      ) : tab === "deliveries" ? (
        <div className="notices-page">
          {deliveriesError && <div className="notice error" role="alert">{deliveriesError}</div>}
          {deliveriesLoading && deliveries === null ? (
            <div className="notices-empty"><div className="small muted">Loading notification deliveries…</div></div>
          ) : !deliveries || deliveries.length === 0 ? (
            <div className="notices-empty">
              <div className="notices-empty-title">No notifications sent yet</div>
              <div className="small muted">When SpoolBook sends desktop, ntfy, webhook, or Pushover alerts, each delivery is recorded here with which computer sent it.</div>
            </div>
          ) : (
            <ul className="notice-list">
              {deliveries.map((d, i) => (
                <li key={`${d.at}-${d.destination_id}-${i}`} className={`notice-row ${d.ok ? "info" : "warning"}`}>
                  <div className="notice-main">
                    <div className="notice-title">{d.title}</div>
                    {d.error && <div className="notice-text">{d.error}</div>}
                    <div className="notice-meta small muted">
                      <b>{d.destination_name}</b> ({d.destination_kind}) · {d.event.replace(/_/g, " ")} · sent by <b>{d.sent_by_name}</b> · {showWhen(d.at)}
                      {d.http_status ? ` · HTTP ${d.http_status}` : ""}
                      {d.ok ? " · delivered" : " · failed"}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="notices-page alerts-history-page">
          {historyError && <div className="notice error" role="alert">{historyError}</div>}

          <div className="alerts-history-bar">
            <label className="alerts-retention">
              <span className="small muted">Keep alert history for</span>
              <select
                className="select"
                value={retentionMonths}
                disabled={savingRetention}
                onChange={(e) => void handleRetentionChange(Number(e.target.value))}
                aria-label="Keep alert history for"
              >
                {ALERT_HISTORY_OPTIONS.map((o) => (
                  <option key={o.months} value={o.months}>{o.label}</option>
                ))}
              </select>
            </label>
            <span className="small muted">Older entries are cleaned up automatically in the background.</span>
          </div>

          <div className="alerts-filters">
            <input
              type="search"
              className="search"
              placeholder="Search alert title or details…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search alert history"
            />
            <select
              className="select"
              value={printerFilter}
              onChange={(e) => setPrinterFilter(e.target.value)}
              aria-label="Filter by printer"
            >
              <option value="">All printers</option>
              {printerOptions.map(([id, name]) => (
                <option key={id} value={id}>{name}</option>
              ))}
            </select>
            <select
              className="select"
              value={kindFilter}
              onChange={(e) => setKindFilter(e.target.value)}
              aria-label="Filter by kind"
            >
              <option value="">All kinds</option>
              {Object.entries(NOTICE_KINDS).map(([k, v]) => (
                <option key={k} value={k}>{v.label}</option>
              ))}
            </select>
            <select
              className="select"
              value={levelFilter}
              onChange={(e) => setLevelFilter(e.target.value)}
              aria-label="Filter by level"
            >
              <option value="">All levels</option>
              <option value="critical">Critical</option>
              <option value="warning">Warning</option>
              <option value="info">Info</option>
            </select>
            <select
              className="select"
              value={howFilter}
              onChange={(e) => setHowFilter(e.target.value as "" | AlertLogHow)}
              aria-label="Filter by resolution"
            >
              <option value="">Any outcome</option>
              <option value="cleared">Cleared</option>
              <option value="resolved_itself">Resolved itself</option>
              <option value="logged">Logged to Chronicle</option>
            </select>
            <select
              className="select"
              value={rangeFilter}
              onChange={(e) => setRangeFilter(e.target.value as DateRange)}
              aria-label="Filter by date range"
            >
              {RANGE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
            {hasActiveFilters && (
              <button className="btn" onClick={clearFilters}>Reset</button>
            )}
          </div>

          {historyLoading && history === null ? (
            <div className="notices-empty">
              <div className="small muted">Loading alert history…</div>
            </div>
          ) : groupedHistory.length === 0 ? (
            <div className="notices-empty">
              <div className="notices-empty-title">
                {history && history.length > 0 ? "No alerts match those filters" : "No archived alerts yet"}
              </div>
              <div className="small muted">
                {history && history.length > 0
                  ? "Try clearing a filter or widening the date range."
                  : "Cleared and self-resolved alerts are recorded here automatically."}
              </div>
            </div>
          ) : (
            <div className="alerts-months">
              {groupedHistory.map((g) => (
                <section key={g.key} className="alerts-month">
                  <h2 className="alerts-month-head">
                    <span>{g.label}</span>
                    <span className="small muted">{g.items.length}</span>
                  </h2>
                  <ul className="notice-list">
                    {g.items.map(historyRow)}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}
