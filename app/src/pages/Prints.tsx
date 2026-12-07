import { useEffect, useMemo, useState } from "react";
import { hours, importHistory, loadPrints, roomOf, setVerdict, STATUS_LABEL, type PrintRec, type PrintStatus, type Verdict } from "../prints";
import { dayOf, showWhen } from "../time";
import { useWorkshop } from "../workshop";

const PERIODS = [
  ["7", "Last 7 days"],
  ["30", "Last 30 days"],
  ["90", "Last 90 days"],
  ["365", "Last year"],
  ["", "All time"],
] as const;

/** Every print attempt, from each printer's own history, with totals and your verdict. */
export default function PrintsPage(props: { focus?: string | null }) {
  const ws = useWorkshop();
  const [prints, setPrints] = useState<PrintRec[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [printer, setPrinter] = useState(props.focus ?? "");
  const [room, setRoom] = useState("");
  const [status, setStatus] = useState<PrintStatus | "">("");
  const [period, setPeriod] = useState("30");
  const watched = ws.companions.filter((c) => c.record.scrying);

  const refresh = async (fetch: boolean) => {
    setBusy(true);
    setError(null);
    try {
      let have = await loadPrints();
      if (fetch && watched.length) {
        const r = await importHistory(ws.companions, have);
        if (r.added || r.updated) have = await loadPrints();
        setNote(
          [
            r.added ? `${r.added} new print${r.added === 1 ? "" : "s"}` : "",
            r.updated ? `${r.updated} brought up to date` : "",
            r.failed.length ? `couldn't reach ${r.failed.join(", ")}` : "",
          ]
            .filter(Boolean)
            .join(", ") || "Up to date.",
        );
      }
      setPrints(have);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void refresh(true), [ws.status?.library?.id]);

  const companion = (id: string) => ws.companions.find((c) => c.record.id === id)?.record;
  const rooms = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of ws.companions) {
      const r = roomOf(ws.places, c.record);
      if (r) m.set(r.id, r.name);
    }
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [ws.companions, ws.places]);

  const shown = useMemo(() => {
    const since = period ? dayOf(new Date(Date.now() - Number(period) * 86400000)) : "";
    return prints.filter(({ record: p }) => {
      if (printer && p.companion !== printer) return false;
      if (room && roomOf(ws.places, companion(p.companion))?.id !== room) return false;
      if (status && p.status !== status) return false;
      if (since && dayOf(p.start) < since) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prints, printer, room, status, period, ws.places, ws.companions]);

  const totals = useMemo(() => {
    const ended = shown.filter((p) => p.record.status !== "printing" && p.record.status !== "unknown");
    // Your verdict wins over what the printer said: a finished print you marked 👎 didn't succeed.
    const ok = ended.filter((p) => (p.record.verdict ? p.record.verdict !== "failed" : p.record.status === "completed")).length;
    return {
      count: shown.length,
      secs: shown.reduce((s, p) => s + (p.record.print_s ?? 0), 0),
      grams: shown.reduce((s, p) => s + (p.record.used_g ?? 0), 0),
      rate: ended.length ? Math.round((ok / ended.length) * 100) : null,
    };
  }, [shown]);

  const judge = async (p: PrintRec, v: Verdict) => {
    try {
      await setVerdict(p, p.record.verdict === v ? undefined : v);
      setPrints(await loadPrints());
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <>
      <div className="page-head">
        <h1>Print log</h1>
        <select value={printer} onChange={(e) => setPrinter(e.target.value)} aria-label="Printer">
          <option value="">All printers</option>
          {ws.companions.map((c) => (
            <option key={c.record.id} value={c.record.id}>{c.record.nickname}</option>
          ))}
        </select>
        {rooms.length > 1 && (
          <select value={room} onChange={(e) => setRoom(e.target.value)} aria-label="Room">
            <option value="">All rooms</option>
            {rooms.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>
        )}
        <select value={status} onChange={(e) => setStatus(e.target.value as PrintStatus | "")} aria-label="How it ended">
          <option value="">Any outcome</option>
          {(["completed", "cancelled", "error", "printing"] as const).map((s) => (
            <option key={s} value={s}>{STATUS_LABEL[s]}</option>
          ))}
        </select>
        <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="When">
          {PERIODS.map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </select>
        <button className="btn" disabled={busy || !watched.length} onClick={() => refresh(true)} title={watched.length ? "Read each monitored printer's recent jobs" : "Set up the Printer monitor for a printer first"}>
          {busy ? "Reading printers…" : "Get from printers"}
        </button>
      </div>
      <div className="prints-page">
        {error && <div className="notice error">{error}</div>}
        {note && <div className="muted small">{note}</div>}
        <div className="prints-totals">
          <div><b>{totals.count}</b><span>prints</span></div>
          <div><b>{hours(totals.secs)}</b><span>printing</span></div>
          <div><b>{totals.grams >= 1000 ? `${(totals.grams / 1000).toFixed(2)} kg` : `${Math.round(totals.grams)} g`}</b><span>filament</span></div>
          <div><b>{totals.rate === null ? "–" : `${totals.rate}%`}</b><span>came out right</span></div>
        </div>
        {!watched.length && !prints.length && (
          <div className="notice">
            Prints come from each printer's own history. Set one up in the{" "}
            <button className="linkish" onClick={() => ws.go("monitor")}>Printer monitor</button> and its jobs show up here.
          </div>
        )}
        {shown.length > 0 ? (
          <table className="printer-list prints-table">
            <thead>
              <tr><th>Started</th><th>Printer</th><th>File</th><th>Time</th><th>Filament</th><th>Printer says</th><th>Your verdict</th></tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const r = p.record;
                return (
                  <tr key={p.path}>
                    <td className="nowrap">{showWhen(r.start)}</td>
                    <td>{companion(r.companion)?.nickname ?? r.companion}</td>
                    <td className="prints-file" title={r.file}>{r.file}</td>
                    <td className="nowrap muted">{r.print_s ? hours(r.print_s) : ""}</td>
                    <td className="nowrap muted">{r.used_g ? `${r.used_g} g` : r.used_mm ? `${(r.used_mm / 1000).toFixed(1)} m` : ""}</td>
                    <td><span className={`prints-status ${r.status}`}>{STATUS_LABEL[r.status] ?? r.status}</span></td>
                    <td className="nowrap">
                      <button className={`btn small prints-vote ${r.verdict === "good" ? "on" : ""}`} aria-pressed={r.verdict === "good"} title="Came out right" onClick={() => judge(p, "good")}>👍</button>{" "}
                      <button className={`btn small prints-vote ${r.verdict === "failed" ? "on" : ""}`} aria-pressed={r.verdict === "failed"} title="Didn't come out right" onClick={() => judge(p, "failed")}>👎</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          prints.length > 0 && <div className="muted small">No prints match. Try a longer time or "All printers".</div>
        )}
        <div className="muted small">
          Times show in this device's time zone. A print's record is kept in your library under prints/, so it stays after the printer forgets it.
        </div>
      </div>
    </>
  );
}
