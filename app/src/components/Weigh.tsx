import { portal } from "./portal";
import { useState } from "react";
import type { WeighStep } from "../types";
import { useWorkshop } from "../workshop";
import { addWeighing, STEP_LABEL } from "../ledger";
import { spoolNo, type SpoolRec } from "../spools";

/**
 * Weigh a spool: type what the scale reads. The empty spool's weight turns it
 * into grams left. Scales that report by themselves come later (spec §4.2e).
 */
export default function WeighDialog(props: { spool: SpoolRec; step: WeighStep; onClose: () => void; skippable?: boolean }) {
  const ws = useWorkshop();
  const s = props.spool;
  const r = s.record;
  const reagent = ws.reagentById.get(r.reagent_id)?.reagent;
  const [step, setStep] = useState<WeighStep>(props.step);
  const [gross, setGross] = useState("");
  const [tare, setTare] = useState(r.spool_weight_g !== undefined ? String(r.spool_weight_g) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const g = gross.trim() ? Number(gross) : NaN;
  const t = tare.trim() ? Number(tare) : undefined;
  const empty = step === "used_up";
  const left = !empty && Number.isFinite(g) && t !== undefined ? Math.max(0, g - t) : null;
  const ok = Number.isFinite(g) && g >= 0 && (t === undefined || (Number.isFinite(t) && t >= 0));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await addWeighing(s, step, g, empty ? undefined : t);
      await ws.reload();
      props.onClose();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      setBusy(false);
    }
  };

  return portal(
    <div className="overlay center" onClick={(e) => { e.stopPropagation(); props.onClose(); }}>
      <form
        className="modal weigh-dialog"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) save();
        }}
      >
        <h2>{empty ? "Weigh the empty spool" : "Weigh the spool"}</h2>
        <div>
          {reagent ? `${reagent.brand} ${reagent.name}` : r.reagent_id} {r.color} <span className="muted">#{spoolNo(r)}</span>
        </div>
        <div className="muted small" style={{ margin: "4px 0 12px" }}>
          {empty
            ? "Put the empty spool on the scale. Its weight makes \"grams left\" accurate for the next spools of this kind."
            : "Put the spool on the scale and type what it reads."}
        </div>
        <div className="weigh-grid">
          <label className="field">
            {empty ? "Empty spool" : "Scale reads"} (g)
            <input type="number" min={0} step="any" inputMode="decimal" autoFocus value={gross} onChange={(e) => setGross(e.target.value)} />
          </label>
          {!empty && (
            <label className="field" title="The empty spool. Weigh one once, or check the maker's site.">
              Empty spool (g)
              <input type="number" min={0} step="any" inputMode="decimal" value={tare} onChange={(e) => setTare(e.target.value)} placeholder="unknown" />
            </label>
          )}
          <label className="field">
            When
            <select value={step} onChange={(e) => setStep(e.target.value as WeighStep)}>
              {(Object.keys(STEP_LABEL) as WeighStep[]).map((k) => (
                <option key={k} value={k}>{STEP_LABEL[k]}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="small" style={{ minHeight: 20 }}>
          {left !== null ? <b>{Math.round(left)} g of filament left</b> : !empty && Number.isFinite(g) ? <span className="muted">Add the empty spool's weight to work out what's left.</span> : null}
        </div>
        {error && <div className="notice error">{error}</div>}
        <div className="modal-foot">
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={props.onClose}>{props.skippable ? "Skip" : "Cancel"}</button>
          <button className="btn primary" disabled={busy || !ok}>Save</button>
        </div>
      </form>
    </div>
  );
}

/** A spool's weighings, newest first. */
export function WeighHistory(props: { spool: SpoolRec }) {
  const list = [...(props.spool.record.weighings ?? [])].reverse();
  if (!list.length) return <div className="small muted">Not weighed yet.</div>;
  return (
    <table className="weigh-history small">
      <tbody>
        {list.map((w, i) => (
          <tr key={i}>
            <td>{w.at.slice(0, 10)}</td>
            <td>{STEP_LABEL[w.step] ?? w.step}</td>
            <td>{Math.round(w.gross_g)} g{w.step === "used_up" ? " empty" : ""}</td>
            <td>{w.net_g !== undefined && w.step !== "used_up" ? `${Math.round(w.net_g)} g left` : ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
