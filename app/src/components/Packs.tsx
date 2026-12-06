import { useState } from "react";
import { api } from "../api";
import { itemWeight, newPackId, packCount, splitPrice } from "../packs";
import { sameColor } from "../spools";
import type { PackItem, PackRecord, ResolvedReagent, StoredRecord } from "../types";
import type { Workshop } from "../workshop";
import FilamentPicker from "./FilamentPicker";
import { ColorInputs } from "./OwnColors";
import Spool from "./Spool";

const kg = (g: number) => (g >= 1000 ? `${+(g / 1000).toFixed(2)} kg` : `${g} g`);
const money = (n: number, cur: string) => {
  try {
    return n.toLocaleString(undefined, { style: "currency", currency: cur });
  } catch {
    return `${n.toFixed(2)} ${cur}`;
  }
};

/** What's in a pack: a row per kind of roll, with its swatch, count and size. */
export function PackContents(props: { ws: Workshop; pack: Pick<PackRecord, "items">; total?: number }) {
  const { ws, pack } = props;
  const prices = props.total != null ? splitPrice(ws, pack, props.total) : null;
  return (
    <div className="pack-rows">
      {pack.items.map((it, i) => {
        const r = ws.reagentById.get(it.reagent_id)?.reagent;
        const each = prices?.[i];
        return (
          <div key={i} className="pack-row">
            <Spool color={{ name: it.color, hex: it.hex, hexes: it.hexes, pattern: it.pattern }} size={32} traits={r?.traits} />
            <span className="pack-name">
              <b>{it.count > 1 ? `${it.count} × ` : ""}{r ? `${r.brand} ${r.name}` : it.reagent_id} {it.color}</b>
              <span className="small muted">
                {kg(itemWeight(ws, it))}
                {it.gtin ? ` · own code ${it.gtin}` : ""}
                {each?.length ? ` · ${money(each[0], ws.currency)}${it.count > 1 ? " each" : ""}` : ""}
              </span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** A scanned pack: check what's inside, then add a spool for each roll. */
export function PackCard(props: {
  ws: Workshop;
  pack: StoredRecord<PackRecord>;
  busy: boolean;
  /** Only show what's in it (Look up). */
  lookOnly?: boolean;
  onAdd: (total?: number) => void;
  onEdit: () => void;
}) {
  const { ws } = props;
  const p = props.pack.record;
  const [price, setPrice] = useState(p.price != null ? String(p.price) : "");
  const total = price.trim() && Number.isFinite(Number(price)) && Number(price) >= 0 ? Number(price) : undefined;
  const n = packCount(p);
  return (
    <div className="pack-card">
      <PackContents ws={ws} pack={p} total={ws.colorsOnly ? undefined : total} />
      {!props.lookOnly && (
        <div className="pack-actions">
          {!ws.colorsOnly && (
            <label className="small">
              Pack price ({ws.currency})
              <input type="number" min={0} step="any" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="–" style={{ width: 90 }} />
            </label>
          )}
          <button className="btn primary" disabled={props.busy} onClick={() => props.onAdd(total)}>
            {ws.colorsOnly ? "Add these colors" : `Add ${n} spool${n === 1 ? "" : "s"}`}
          </button>
          <button className="btn" onClick={props.onEdit}>Edit pack…</button>
        </div>
      )}
      {!props.lookOnly && !ws.colorsOnly && total != null && <div className="small muted">The price is split by how much filament each roll holds.</div>}
    </div>
  );
}

type Row = PackItem & { key: number };
let rowKey = 0;
const blankRow = (): Row => ({ key: ++rowKey, reagent_id: "", color: "", count: 1 });

/**
 * Teach SpoolBook a pack: the box's code, and the rolls inside (each can
 * also have its own barcode, for when it's sold alone). Saved in your
 * library, so the next scan of the box knows it.
 */
export function PackEditor(props: {
  ws: Workshop;
  /** The code just scanned, for a new pack. */
  code?: string;
  existing?: StoredRecord<PackRecord>;
  /** Show "Save and add spools" (in the scan station). */
  canAdd?: boolean;
  onSaved: (pack: StoredRecord<PackRecord>, add: boolean) => void;
  onCancel: () => void;
}) {
  const { ws } = props;
  const ex = props.existing?.record;
  const [name, setName] = useState(ex?.name ?? "");
  const [codes, setCodes] = useState((ex?.codes ?? (props.code ? [props.code] : [])).join(", "));
  const [rows, setRows] = useState<Row[]>(() => (ex?.items.length ? ex.items.map((it) => ({ ...it, key: ++rowKey })) : [blankRow(), blankRow()]));
  const [price, setPrice] = useState(ex?.price != null ? String(ex.price) : "");
  const [notes, setNotes] = useState(ex?.notes ?? "");
  const [picking, setPicking] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const set = (key: number, patch: Partial<PackItem>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const picked = (key: number, r: ResolvedReagent) => {
    const only = r.reagent.colors?.length === 1 ? r.reagent.colors[0] : undefined;
    set(key, { reagent_id: r.id, ...(only ? { color: only.name, hex: only.hex, hexes: only.hexes, pattern: only.pattern } : { color: "", hex: undefined, hexes: undefined, pattern: undefined }) });
  };
  // A color the catalog or your list knows brings its swatch along.
  const colorsOf = (rid: string) => {
    const r = ws.reagentById.get(rid);
    return [
      ...(ws.stashById.get(rid)?.record.colors ?? []).map((c) => ({ name: c.name, hex: c.hex, hexes: c.hexes, pattern: c.pattern })),
      ...(r?.reagent.colors ?? []).map((c) => ({ name: c.name, hex: c.hex, hexes: c.hexes, pattern: c.pattern })),
    ].filter((c, i, a) => a.findIndex((x) => sameColor(x.name, c.name)) === i);
  };
  const typed = (key: number, rid: string, color: string) => {
    const known = colorsOf(rid).find((c) => sameColor(c.name, color));
    set(key, known ? { color: known.name, hex: known.hex, hexes: known.hexes, pattern: known.pattern } : { color });
  };

  const items = rows.filter((r) => r.reagent_id && r.color.trim());
  const auto = (() => {
    // A name to start from: "Inland PLA Basic 4-pack".
    const first = ws.reagentById.get(items[0]?.reagent_id ?? "")?.reagent;
    const n = items.reduce((s, r) => s + r.count, 0);
    return first && n ? `${first.brand} ${first.name}${items.every((r) => r.reagent_id === items[0].reagent_id) ? "" : " and more"} ${n}-pack` : "";
  })();

  const save = async (add: boolean) => {
    setErr("");
    if (!items.length) return setErr("Add at least one roll: its filament and color.");
    if (rows.some((r) => r.reagent_id && !r.color.trim())) return setErr("Every roll needs a color.");
    const list = codes.split(/[,\s]+/).map((c) => c.trim()).filter(Boolean);
    const clash = ws.packs.find((p) => p.record.id !== ex?.id && p.record.codes.some((c) => list.includes(c)));
    if (clash) return setErr(`${clash.record.codes.find((c) => list.includes(c))} already belongs to the pack "${clash.record.name}".`);
    const nm = name.trim() || auto || "Pack";
    const p = Number(price);
    const record: PackRecord = {
      ...(ex ?? {}),
      id: ex?.id ?? newPackId(ws, nm),
      name: nm,
      codes: list,
      items: items.map(({ key: _k, ...it }) => ({
        reagent_id: it.reagent_id,
        color: it.color.trim(),
        ...(it.hex ? { hex: it.hex } : {}),
        ...(it.hexes && it.hexes.length > 1 ? { hexes: it.hexes, pattern: it.pattern ?? "split" } : {}),
        count: Math.max(1, Math.min(100, Math.round(it.count) || 1)),
        ...(it.weight_g ? { weight_g: it.weight_g } : {}),
        ...(it.gtin?.trim() ? { gtin: it.gtin.trim() } : {}),
      })),
    };
    if (price.trim() && Number.isFinite(p) && p >= 0) record.price = p;
    else delete record.price;
    if (notes.trim()) record.notes = notes.trim();
    else delete record.notes;
    setBusy(true);
    try {
      const saved = await api.saveRecord("pack", record, props.existing?.path, props.existing?.version);
      props.onSaved({ path: saved.path, version: saved.version, record }, add);
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!props.existing) return;
    setBusy(true);
    try {
      await api.deleteRecord(props.existing.path, props.existing.version);
      await ws.reload();
      props.onCancel();
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pack-editor">
      <div className="small muted">
        List the rolls in the box once. Scanning the box later adds them all. If a roll is also sold on its own, add its own barcode too.
      </div>
      <label>
        Pack name
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={auto || "e.g. Inland PLA Basic CMYK 4-pack"} />
      </label>
      <label>
        Box codes <span className="muted small">(barcode or product code; several with commas)</span>
        <input value={codes} onChange={(e) => setCodes(e.target.value)} placeholder="Scan or type the box's code" />
      </label>
      <div className="pack-edit-rows">
        {rows.map((r) => {
          const rr = ws.reagentById.get(r.reagent_id);
          const known = colorsOf(r.reagent_id);
          const isKnown = known.some((c) => sameColor(c.name, r.color));
          return (
            <div key={r.key} className="pack-edit-row">
              <Spool color={{ name: r.color || "?", hex: r.hex, hexes: r.hexes, pattern: r.pattern }} size={28} traits={rr?.reagent.traits} />
              <button className="btn" onClick={() => setPicking(r.key)}>{rr ? `${rr.reagent.brand} ${rr.reagent.name}` : "Pick filament…"}</button>
              {rr && (
                <>
                  <input list={`pack-colors-${r.key}`} value={r.color} onChange={(e) => typed(r.key, r.reagent_id, e.target.value)} placeholder="Color" aria-label="Color" />
                  <datalist id={`pack-colors-${r.key}`}>
                    {known.map((c) => <option key={c.name} value={c.name} />)}
                  </datalist>
                  {r.color.trim() && !isKnown && <ColorInputs c={{ name: r.color, hex: r.hex, hexes: r.hexes, pattern: r.pattern }} onChange={(p) => set(r.key, p)} />}
                </>
              )}
              <label className="small">
                ×
                <input type="number" min={1} max={100} value={r.count} onChange={(e) => set(r.key, { count: Math.max(1, Math.min(100, Number(e.target.value) || 1)) })} style={{ width: 52 }} aria-label="How many" />
              </label>
              <label className="small">
                g
                <input type="number" min={1} step="any" value={r.weight_g ?? ""} onChange={(e) => set(r.key, { weight_g: Number(e.target.value) || undefined })} placeholder={String(itemWeight(ws, r))} style={{ width: 70 }} aria-label="Filament per roll, grams" />
              </label>
              <input value={r.gtin ?? ""} onChange={(e) => set(r.key, { gtin: e.target.value })} placeholder="Roll's own code (optional)" aria-label="The roll's own barcode" style={{ width: 170 }} />
              <button className="linkish small" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} aria-label="Remove this roll">✕</button>
            </div>
          );
        })}
        <button className="btn small" onClick={() => setRows((rs) => [...rs, { ...blankRow(), ...(rs.at(-1)?.reagent_id ? { reagent_id: rs.at(-1)!.reagent_id } : {}) }])}>+ Another roll</button>
      </div>
      {!ws.colorsOnly && (
        <label>
          Usual pack price ({ws.currency}) <span className="muted small">(optional; split across the rolls by weight)</span>
          <input type="number" min={0} step="any" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="–" style={{ width: 110 }} />
        </label>
      )}
      <label>
        Notes
        <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="–" />
      </label>
      {err && <div className="notice error small">{err}</div>}
      <div className="pack-actions">
        {props.canAdd && (
          <button className="btn primary" disabled={busy || !items.length} onClick={() => save(true)}>
            {ws.colorsOnly ? "Save and add colors" : `Save and add ${items.reduce((s, r) => s + r.count, 0)} spools`}
          </button>
        )}
        <button className={`btn ${props.canAdd ? "" : "primary"}`} disabled={busy || !items.length} onClick={() => save(false)}>Save pack</button>
        <button className="btn" onClick={props.onCancel}>Cancel</button>
        {props.existing && <button className="btn danger" style={{ marginLeft: "auto" }} disabled={busy} onClick={remove}>Forget this pack</button>}
      </div>
      {picking != null && (
        <FilamentPicker
          title="Which filament is this roll?"
          onClose={() => setPicking(null)}
          onPick={(x) => {
            picked(picking, x);
            setPicking(null);
          }}
        />
      )}
    </div>
  );
}
