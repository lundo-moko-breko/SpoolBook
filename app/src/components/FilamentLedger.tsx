import { useEffect, useState } from "react";
import { api } from "../api";
import type { KeepStocked, ResolvedReagent, StashFilament, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";
import { money, perKg } from "../ledger";
import JournalPanel from "./Journal";

const BUY = [
  { id: "yes", label: "Yes" },
  { id: "maybe", label: "Maybe" },
  { id: "no", label: "No" },
] as const;

function parseKeepStocked(spoolsRaw: string, gramsRaw: string): { value?: KeepStocked; error?: string } {
  const sTrim = spoolsRaw.trim();
  const gTrim = gramsRaw.trim();
  if (!sTrim && !gTrim) return { value: undefined };
  const out: KeepStocked = {};
  if (sTrim) {
    const n = Number(sTrim);
    if (!Number.isInteger(n) || n <= 0) return { error: "Minimum spools must be a whole number greater than 0." };
    out.min_spools = n;
  }
  if (gTrim) {
    const g = Number(gTrim);
    if (!Number.isFinite(g) || g <= 0) return { error: "Minimum grams must be a number greater than 0." };
    out.min_g = g;
  }
  return { value: out };
}

/** Your price for a filament, whether you'd buy it again, Keep stocked targets, what you've spent, and its Journal. */
export default function FilamentLedger(props: { stash: StoredRecord<StashFilament>; reagent: ResolvedReagent }) {
  const ws = useWorkshop();
  const st = props.stash;
  const [price, setPrice] = useState(st.record.price !== undefined ? String(st.record.price) : "");
  const [minSpools, setMinSpools] = useState(st.record.keep_stocked?.min_spools !== undefined ? String(st.record.keep_stocked.min_spools) : "");
  const [minGrams, setMinGrams] = useState(st.record.keep_stocked?.min_g !== undefined ? String(st.record.keep_stocked.min_g) : "");
  const [showColorTargets, setShowColorTargets] = useState(() => st.record.colors.some((c) => c.keep_stocked));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setPrice(st.record.price !== undefined ? String(st.record.price) : ""), [st.version, st.record.price]);
  useEffect(() => {
    setMinSpools(st.record.keep_stocked?.min_spools !== undefined ? String(st.record.keep_stocked.min_spools) : "");
    setMinGrams(st.record.keep_stocked?.min_g !== undefined ? String(st.record.keep_stocked.min_g) : "");
  }, [st.version, st.record.keep_stocked]);

  const save = async (patch: Partial<StashFilament>, drop: (keyof StashFilament)[] = []) => {
    setBusy(true);
    setError(null);
    try {
      const record = { ...st.record, ...patch };
      for (const k of drop) delete record[k];
      const saved = await api.saveRecord("stash_filament", record, st.path, st.version);
      ws.patchRecord("stash_filament", saved);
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

  const saveFilamentKeepStocked = () => {
    const parsed = parseKeepStocked(minSpools, minGrams);
    if (parsed.error) return setError(parsed.error);
    const cur = st.record.keep_stocked;
    if (!parsed.value) {
      if (cur) save({}, ["keep_stocked"]);
      return;
    }
    if (cur?.min_spools !== parsed.value.min_spools || cur?.min_g !== parsed.value.min_g) {
      save({ keep_stocked: parsed.value });
    }
  };

  const saveColorKeepStocked = (colorIndex: number, spoolsRaw: string, gramsRaw: string) => {
    const parsed = parseKeepStocked(spoolsRaw, gramsRaw);
    if (parsed.error) return setError(parsed.error);
    const nextColors = st.record.colors.map((c, idx) => {
      if (idx !== colorIndex) return c;
      if (!parsed.value) {
        const { keep_stocked: _ks, ...rest } = c;
        void _ks;
        return rest;
      }
      return { ...c, keep_stocked: parsed.value };
    });
    save({ colors: nextColors });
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

      <div className="ks-editor">
        <div className="ks-editor-row">
          <span className="ks-editor-label">Keep stocked: at least</span>
          <input
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            aria-label="Keep stocked minimum spools"
            value={minSpools}
            disabled={busy || !ws.status?.library}
            onChange={(e) => setMinSpools(e.target.value)}
            onBlur={saveFilamentKeepStocked}
            onKeyDown={(e) => e.key === "Enter" && saveFilamentKeepStocked()}
            placeholder="0"
            className="ks-num"
          />
          <span className="muted small">spools /</span>
          <input
            type="number"
            min={1}
            step="any"
            inputMode="decimal"
            aria-label="Keep stocked minimum grams"
            value={minGrams}
            disabled={busy || !ws.status?.library}
            onChange={(e) => setMinGrams(e.target.value)}
            onBlur={saveFilamentKeepStocked}
            onKeyDown={(e) => e.key === "Enter" && saveFilamentKeepStocked()}
            placeholder="0"
            className="ks-num"
          />
          <span className="muted small">g</span>
          {st.record.colors.length > 0 && (
            <button
              type="button"
              className="linkish small"
              style={{ marginLeft: "auto" }}
              onClick={() => setShowColorTargets((v) => !v)}
            >
              {showColorTargets ? "Hide per-color targets" : "Per-color targets…"}
            </button>
          )}
        </div>
        <div className="from muted small">
          Leave blank to turn off restock alerts. Alerts appear in Lore › Alerts and Lore › Reports when stock dips below this target.
        </div>
        {showColorTargets && st.record.colors.length > 0 && (
          <div className="ks-color-list">
            {st.record.colors.map((c, idx) => (
              <ColorKeepStockedRow
                key={c.name}
                name={c.name}
                hex={c.hex}
                initial={c.keep_stocked}
                disabled={busy || !ws.status?.library}
                onSave={(sRaw, gRaw) => saveColorKeepStocked(idx, sRaw, gRaw)}
              />
            ))}
          </div>
        )}
      </div>

      {error && <div className="notice error">{error}</div>}
      <JournalPanel filter={{ reagent: st.record.reagent_id }} links={{ reagent: st.record.reagent_id }} />
    </div>
  );
}

function ColorKeepStockedRow(props: {
  name: string;
  hex?: string;
  initial?: KeepStocked;
  disabled: boolean;
  onSave: (spoolsRaw: string, gramsRaw: string) => void;
}) {
  const [spoolsRaw, setSpoolsRaw] = useState(props.initial?.min_spools !== undefined ? String(props.initial.min_spools) : "");
  const [gramsRaw, setGramsRaw] = useState(props.initial?.min_g !== undefined ? String(props.initial.min_g) : "");
  useEffect(() => {
    setSpoolsRaw(props.initial?.min_spools !== undefined ? String(props.initial.min_spools) : "");
    setGramsRaw(props.initial?.min_g !== undefined ? String(props.initial.min_g) : "");
  }, [props.initial?.min_spools, props.initial?.min_g]);

  return (
    <div className="ks-color-row">
      <span className="ks-color-name">
        {props.hex && <span className="cdot" style={{ background: props.hex }} />}
        <span>{props.name}</span>
      </span>
      <input
        type="number"
        min={1}
        step={1}
        inputMode="numeric"
        aria-label={`${props.name} minimum spools`}
        value={spoolsRaw}
        disabled={props.disabled}
        onChange={(e) => setSpoolsRaw(e.target.value)}
        onBlur={() => props.onSave(spoolsRaw, gramsRaw)}
        onKeyDown={(e) => e.key === "Enter" && props.onSave(spoolsRaw, gramsRaw)}
        placeholder="spools"
        className="ks-num"
      />
      <span className="muted small">spools /</span>
      <input
        type="number"
        min={1}
        step="any"
        inputMode="decimal"
        aria-label={`${props.name} minimum grams`}
        value={gramsRaw}
        disabled={props.disabled}
        onChange={(e) => setGramsRaw(e.target.value)}
        onBlur={() => props.onSave(spoolsRaw, gramsRaw)}
        onKeyDown={(e) => e.key === "Enter" && props.onSave(spoolsRaw, gramsRaw)}
        placeholder="g"
        className="ks-num"
      />
      <span className="muted small">g</span>
    </div>
  );
}
