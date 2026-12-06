import { useState } from "react";
import { desiccantText, freshDesiccant, type Holder } from "../desiccant";

/** One place or feed's desiccant: how old it is, and one tap when fresh desiccant goes in. */
export default function DesiccantCard(props: { h: Holder; onSaved: () => Promise<void> | void; compact?: boolean }) {
  const { h } = props;
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState("");
  const [every, setEvery] = useState(String(h.every));
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const last = h.d?.readings?.[h.d.readings.length - 1];
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      await props.onSaved();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`desiccant-card ${h.due ? "due" : ""}`}>
      <div className="desiccant-head">
        <span className="desiccant-icon" aria-hidden>◍</span>
        <div className="flow-card-text">
          <b>Desiccant{props.compact ? `: ${h.title}${h.sub ? `, ${h.sub}` : ""}` : h.sub ? ` in ${h.sub}` : ""}</b>
          <span className="small muted">{desiccantText(h)}{last ? ` Last reading ${last.pct}% RH.` : ""}</span>
        </div>
      </div>
      <div className="desiccant-actions">
        {!props.compact && <input type="number" inputMode="decimal" min={0} max={100} value={pct} onChange={(e) => setPct(e.target.value)} placeholder="% RH (optional)" aria-label="Humidity now" />}
        <button className={`btn ${h.due ? "primary" : ""}`} disabled={busy} onClick={() => run(() => freshDesiccant(h, pct.trim() ? Number(pct) : undefined))}>
          {busy ? "Saving…" : "Fresh desiccant in"}
        </button>
        {!props.compact && (
          <button className="linkish small" onClick={() => setEditing(!editing)}>Every {h.every} days</button>
        )}
      </div>
      {editing && (
        <div className="desiccant-actions">
          <label className="small">Change it every <input type="number" min={1} max={365} value={every} onChange={(e) => setEvery(e.target.value)} style={{ width: 64 }} /> days</label>
          <button className="btn" disabled={busy || !(Number(every) >= 1)} onClick={() => run(async () => { await h.save({ ...(h.d ?? {}), every_days: Math.round(Number(every)) }); setEditing(false); })}>Save</button>
        </div>
      )}
      {error && <div className="notice error">{error}</div>}
    </div>
  );
}
