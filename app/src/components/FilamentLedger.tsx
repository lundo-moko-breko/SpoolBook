import { useEffect, useState } from "react";
import { api } from "../api";
import type { ResolvedReagent, StashFilament, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";
import { money, perKg } from "../ledger";
import JournalPanel from "./Journal";

const BUY = [
  { id: "yes", label: "Yes" },
  { id: "maybe", label: "Maybe" },
  { id: "no", label: "No" },
] as const;

/** Your price for a filament, whether you'd buy it again, what you've spent, and its Journal. */
export default function FilamentLedger(props: { stash: StoredRecord<StashFilament>; reagent: ResolvedReagent }) {
  const ws = useWorkshop();
  const st = props.stash;
  const [price, setPrice] = useState(st.record.price !== undefined ? String(st.record.price) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setPrice(st.record.price !== undefined ? String(st.record.price) : ""), [st.version, st.record.price]);

  const save = async (patch: Partial<StashFilament>, drop: (keyof StashFilament)[] = []) => {
    setBusy(true);
    setError(null);
    try {
      const record = { ...st.record, ...patch };
      for (const k of drop) delete record[k];
      const saved = await api.saveRecord("stash_filament", record, st.path, st.version);
      ws.patchRecord("stash_filament", { path: saved.path, version: saved.version, record });
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  const savePrice = () => {
    const v = price.trim();
    if (!v) return st.record.price !== undefined && save({}, ["price"]);
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return setError("The price needs to be a number, 0 or more.");
    if (n !== st.record.price) save({ price: n });
  };

  const spools = ws.spools.filter((s) => s.record.reagent_id === st.record.reagent_id);
  const paid = spools.filter((s) => s.record.price !== undefined);
  const spent = paid.reduce((n, s) => n + (s.record.price ?? 0), 0);
  const avgKg = paid.length ? paid.reduce((n, s) => n + (perKg(s.record.price, s.record.weight_g ?? 1000) ?? 0), 0) / paid.length : perKg(st.record.price, 1000);
  const usual = props.reagent.reagent.colors?.[0]?.packages?.find((p) => p.weight_g)?.weight_g ?? 1000;

  return (
    <div className="ledger">
      <div className="ledger-row">
        <label className="field" style={{ margin: 0 }}>
          Usual price per spool ({ws.currency})
          <input type="number" min={0} step="any" inputMode="decimal" value={price} disabled={busy || !ws.status?.library} onChange={(e) => setPrice(e.target.value)} onBlur={savePrice} onKeyDown={(e) => e.key === "Enter" && savePrice()} placeholder="e.g. 18.99" style={{ maxWidth: 140 }} />
          <span className="from">
            {st.record.price !== undefined ? `${money(perKg(st.record.price, usual), ws.currency)} per kg for a ${usual >= 1000 ? `${usual / 1000} kg` : `${usual} g`} spool. ` : ""}
            Used for spools without their own price.
          </span>
        </label>
        <div className="field" style={{ margin: 0 }}>
          Would you buy it again?
          <div className="seg">
            {BUY.map((b) => (
              <button key={b.id} className={st.record.buy_again === b.id ? "on" : ""} disabled={busy || !ws.status?.library} onClick={() => (st.record.buy_again === b.id ? save({}, ["buy_again"]) : save({ buy_again: b.id }))}>
                {b.label}
              </button>
            ))}
          </div>
        </div>
        {paid.length > 0 && (
          <div className="field small" style={{ margin: 0 }}>
            Spent
            <b>{money(spent, ws.currency)}</b>
            <span className="from">
              {paid.length} spool{paid.length === 1 ? "" : "s"} with a price, about {money(avgKg, ws.currency)} per kg
            </span>
          </div>
        )}
      </div>
      {error && <div className="notice error">{error}</div>}
      <JournalPanel filter={{ reagent: st.record.reagent_id }} links={{ reagent: st.record.reagent_id }} />
    </div>
  );
}
