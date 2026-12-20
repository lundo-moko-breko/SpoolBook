import { useState } from "react";
import { api } from "../api";
import { gearLabel, gearOf, installedNozzles, installedPlate, newGearId, NOZZLE_TYPES, PLATE_TYPES, withGear } from "../gear";
import type { CatalogPrinter, Companion, GearItem, StoredRecord } from "../types";

/**
 * Nozzles and build plates you own for a printer: how many of each, and
 * which nozzle (one per print head) and plate are on it now.
 */
export default function GearCard(props: { rec: StoredRecord<Companion>; cat?: CatalogPrinter; onSaved: (saved: StoredRecord<Companion>) => Promise<void> | void }) {
  const c = props.rec.record;
  const gear = gearOf(c, props.cat);
  const nozzles = gear.filter((g) => g.kind === "nozzle");
  const plates = gear.filter((g) => g.kind === "plate");
  const onHeads = installedNozzles(c, gear);
  const onPlate = installedPlate(c, gear);
  const heads = onHeads.length;
  const [adding, setAdding] = useState<GearItem["kind"] | null>(null);
  const [draft, setDraft] = useState<Partial<GearItem>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (next: GearItem[], installed: Companion["installed"] = { nozzles: onHeads, plate: onPlate }) => {
    setBusy(true);
    setError(null);
    try {
      const updated = withGear(c, next, installed);
      const saved = await api.saveRecord("companion", updated, props.rec.path, props.rec.version);
      await props.onSaved({ path: saved.path, version: saved.version, record: updated });
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  const setCount = (g: GearItem, n: number) => save(gear.map((x) => (x.id === g.id ? { ...x, count: Math.max(0, n) } : x)));
  const remove = (g: GearItem) => save(gear.filter((x) => x.id !== g.id), { nozzles: onHeads.map((h) => (h === g.id ? null : h)), plate: onPlate === g.id ? null : onPlate });
  const add = async () => {
    if (!adding) return;
    const item: GearItem = { id: newGearId(adding, gear), kind: adding, count: Math.max(1, draft.count ?? 1), ...(adding === "nozzle" ? { size: Number(draft.size) || 0.4, type: draft.type || "brass", ...(draft.high_flow ? { high_flow: true } : {}) } : { type: draft.type || PLATE_TYPES[0] }), ...(draft.name?.trim() ? { name: draft.name.trim() } : {}) };
    await save([...gear, item]);
    setAdding(null);
    setDraft({});
  };

  const row = (g: GearItem) => {
    const on = g.kind === "plate" ? onPlate === g.id : onHeads.includes(g.id);
    return (
      <div key={g.id} className={`gear-row ${on ? "on" : ""}`}>
        <span className="gear-name">
          {g.kind === "nozzle" && !g.name ? `${g.size ?? "?"} mm` : gearLabel(g)}
          {g.kind === "nozzle" && (
            <select className="gear-type" value={g.type ?? ""} disabled={busy} aria-label="Nozzle type" onChange={(e) => save(gear.map((x) => (x.id === g.id ? { ...x, type: e.target.value || undefined } : x)))}>
              {!g.type && <option value="">Type?</option>}
              {NOZZLE_TYPES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          )}
          {g.kind === "nozzle" && g.high_flow && <span className="tag" style={{ marginLeft: 6 }}>High flow</span>}
          {on && <span className="tag here" style={{ marginLeft: 6 }}>{g.kind === "plate" ? "On the printer" : heads > 1 ? `In head ${onHeads.map((h, i) => (h === g.id ? i + 1 : 0)).filter(Boolean).join(", ")}` : "Installed"}</span>}
        </span>
        <span className="gear-count">
          <button className="btn small-btn" disabled={busy || g.count <= 0} onClick={() => setCount(g, g.count - 1)} aria-label="One fewer">−</button>
          <b>{g.count}</b>
          <button className="btn small-btn" disabled={busy} onClick={() => setCount(g, g.count + 1)} aria-label="One more">+</button>
        </span>
        <button className="linkish small" disabled={busy} onClick={() => remove(g)}>Remove</button>
      </div>
    );
  };

  return (
    <div className="card gear-card">
      <h3>Nozzles and plates</h3>
      <div className="gear-installed">
        {Array.from({ length: heads }, (_, i) => (
          <label key={i}>
            {heads > 1 ? `Nozzle in head ${i + 1}` : "Nozzle on it now"}
            <select value={onHeads[i] ?? ""} disabled={busy} onChange={(e) => save(gear, { nozzles: onHeads.map((h, j) => (j === i ? e.target.value || null : h)), plate: onPlate })}>
              <option value="">Not set</option>
              {nozzles.map((g) => <option key={g.id} value={g.id}>{gearLabel(g)}</option>)}
            </select>
          </label>
        ))}
        <label>
          Plate on it now
          <select value={onPlate ?? ""} disabled={busy} onChange={(e) => save(gear, { nozzles: onHeads, plate: e.target.value || null })}>
            <option value="">Not set</option>
            {plates.map((g) => <option key={g.id} value={g.id}>{gearLabel(g)}</option>)}
          </select>
        </label>
      </div>
      <div className="small muted" style={{ margin: "4px 0 8px" }}>Set by hand for now. Once SpoolBook talks to the printer, it fills these in where the printer reports them.</div>
      <div className="gear-list">
        <div className="gear-sub">Nozzles</div>
        {nozzles.map(row)}
        {!nozzles.length && <div className="small muted">None yet.</div>}
        <div className="gear-sub">Build plates</div>
        {plates.map(row)}
        {!plates.length && <div className="small muted">None yet.</div>}
      </div>
      {adding ? (
        <div className="gear-add">
          {adding === "nozzle" ? (
            <>
              <label>Size (mm)<input type="number" step="0.05" min="0.1" max="2" value={draft.size ?? 0.4} onChange={(e) => setDraft({ ...draft, size: Number(e.target.value) })} style={{ width: 80 }} /></label>
              <label>Type
                <select value={draft.type ?? "brass"} onChange={(e) => setDraft({ ...draft, type: e.target.value })}>
                  {NOZZLE_TYPES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <label className="check"><input type="checkbox" checked={!!draft.high_flow} onChange={(e) => setDraft({ ...draft, high_flow: e.target.checked || undefined })} /> High flow</label>
            </>
          ) : (
            <label>Surface
              <input list="plate-types" value={draft.type ?? ""} placeholder="Textured PEI" onChange={(e) => setDraft({ ...draft, type: e.target.value })} />
              <datalist id="plate-types">{PLATE_TYPES.map((p) => <option key={p} value={p} />)}</datalist>
            </label>
          )}
          <label>How many<input type="number" min="1" value={draft.count ?? 1} onChange={(e) => setDraft({ ...draft, count: Number(e.target.value) })} style={{ width: 70 }} /></label>
          <label>Name (optional)<input value={draft.name ?? ""} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder={adding === "nozzle" ? "e.g. CHT 0.6" : "e.g. Biqu Cryogrip"} /></label>
          <button className="btn primary" disabled={busy} onClick={add}>Add</button>
          <button className="btn" onClick={() => { setAdding(null); setDraft({}); }}>Cancel</button>
        </div>
      ) : (
        <div className="actions" style={{ marginTop: 8 }}>
          <button className="btn" onClick={() => setAdding("nozzle")}>+ Nozzle</button>
          <button className="btn" onClick={() => setAdding("plate")}>+ Plate</button>
        </div>
      )}
      {error && <div className="notice error small">{error}</div>}
    </div>
  );
}
