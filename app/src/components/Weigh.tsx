import { portal } from "./portal";
import { useState } from "react";
import type { WeighStep } from "../types";
import { useWorkshop } from "../workshop";
import { addWeighing, editWeighing, looksLikeKg, parseGrams, removeWeighing, STEP_LABEL } from "../ledger";
import { spoolNo, type SpoolRec } from "../spools";
import CloseX from "./CloseX";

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
  const g = parseGrams(gross);
  const t = tare.trim() ? parseGrams(tare) : undefined;
  const empty = step === "used_up";
  // Kilograms typed into a grams box (1.13 for a full spool): offer the grams it meant.
  const kgGross = looksLikeKg(g, empty ? "tare" : "gross", t);
  const kgTare = !empty && t !== undefined ? looksLikeKg(t, "tare") : undefined;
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
        <CloseX />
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
            <input type="text" inputMode="decimal" autoFocus value={gross} onChange={(e) => setGross(e.target.value)} placeholder="g, or 1.13 kg" />
          </label>
          {!empty && (
            <label className="field" title="The empty spool. Weigh one once, or check the maker's site.">
              Empty spool (g)
              <input type="text" inputMode="decimal" value={tare} onChange={(e) => setTare(e.target.value)} placeholder="unknown" />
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
        {(kgGross !== undefined || kgTare !== undefined) && (
          <div className="notice small warn-text" role="alert">
            {kgGross !== undefined && <>Did you mean {kgGross} g ({g} kg)? <button type="button" className="btn small-btn" onClick={() => setGross(String(kgGross))}>Use {kgGross} g</button> </>}
            {kgTare !== undefined && <>An empty spool of {t} g is very light. Did you mean {kgTare} g? <button type="button" className="btn small-btn" onClick={() => setTare(String(kgTare))}>Use {kgTare} g</button></>}
          </div>
        )}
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
  const ws = useWorkshop();
  const all = props.spool.record.weighings ?? [];
  const list = all.map((w, i) => ({ w, i })).reverse();
  const [editing, setEditing] = useState<number | null>(null);
  const [gross, setGross] = useState("");
  const [tare, setTare] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!list.length) return <div className="small muted">Not weighed yet.</div>;
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      await ws.reload();
      setEditing(null);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  const g = parseGrams(gross);
  const t = tare.trim() ? parseGrams(tare) : undefined;
  const grams = (n: number) => (n < 10 ? String(Math.round(n * 100) / 100) : String(Math.round(n)));
  return (
    <>
      <table className="weigh-history small">
        <tbody>
          {list.map(({ w, i }) =>
            editing === i ? (
              <tr key={i}>
                <td>{w.at.slice(0, 10)}</td>
                <td colSpan={3}>
                  <span className="row">
                    <input type="text" inputMode="decimal" autoFocus value={gross} onChange={(e) => setGross(e.target.value)} aria-label={w.step === "used_up" ? "Empty spool (g)" : "Scale reads (g)"} style={{ width: 90 }} />
                    {w.step !== "used_up" && <input type="text" inputMode="decimal" value={tare} onChange={(e) => setTare(e.target.value)} placeholder="empty spool" aria-label="Empty spool (g)" style={{ width: 90 }} />}
                    <button className="btn small-btn" disabled={busy || !Number.isFinite(g) || g < 0 || (t !== undefined && !(Number.isFinite(t) && t >= 0))} onClick={() => run(() => editWeighing(props.spool, i, g, t))}>Save</button>
                    <button className="btn small-btn" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
                  </span>
                </td>
              </tr>
            ) : (
              <tr key={i}>
                <td>{w.at.slice(0, 10)}</td>
                <td>{STEP_LABEL[w.step] ?? w.step}</td>
                <td>{grams(w.gross_g)} g{w.step === "used_up" ? " empty" : ""}{w.was_gross_g !== undefined && <span className="muted" title="Corrected later"> (was {grams(w.was_gross_g)})</span>}</td>
                <td>{w.net_g !== undefined && w.step !== "used_up" ? `${Math.round(w.net_g)} g left` : ""}</td>
                <td className="nowrap">
                  {(() => {
                    // A reading typed in kilograms: one tap puts it right, kept as a correction ("was …").
                    const used = w.step === "used_up";
                    const fixG = looksLikeKg(w.gross_g, used ? "tare" : "gross", w.tare_g);
                    const fixT = !used && w.tare_g !== undefined ? looksLikeKg(w.tare_g, "tare") : undefined;
                    if (fixG === undefined && fixT === undefined) return null;
                    const ng = fixG ?? w.gross_g;
                    const nt = used ? undefined : fixT ?? w.tare_g;
                    return (
                      <button className="btn small-btn warn-text" title={`Looks like kilograms in a grams box. Change it to ${ng} g${nt !== undefined && fixT !== undefined ? `, empty spool ${nt} g` : ""}.`} disabled={busy} onClick={() => run(() => editWeighing(props.spool, i, ng, nt))}>
                        Fix: {ng} g{fixT !== undefined ? ` / ${nt} g` : ""}?
                      </button>
                    );
                  })()}{" "}
                  <button className="linkish small" title="Fix this reading" onClick={() => { setEditing(i); setGross(String(w.gross_g)); setTare(w.step !== "used_up" && w.tare_g !== undefined ? String(w.tare_g) : ""); }}>Edit</button>{" "}
                  <button className="linkish small" title="Take this reading out" disabled={busy} onClick={() => run(() => removeWeighing(props.spool, i))}>Delete</button>
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
      {error && <div className="small" style={{ color: "var(--danger, #b3261e)" }}>{error}</div>}
    </>
  );
}
