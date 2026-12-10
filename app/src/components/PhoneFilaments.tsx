import { useDeferredValue, useMemo, useState } from "react";
import { useWorkshop } from "../workshop";
import { labelOf, showCode } from "../labels";
import { spoolColor, spoolNo, whereIs, type SpoolRec } from "../spools";
import Spool from "./Spool";
import SpoolDetail from "./SpoolDetail";

type State = "all" | "loaded" | "low" | "sealed" | "used";
const STATES: { id: State; label: string }[] = [
  { id: "all", label: "All" },
  { id: "loaded", label: "Loaded" },
  { id: "low", label: "Low" },
  { id: "sealed", label: "Sealed" },
  { id: "used", label: "Used up" },
];
type Sort = "name" | "left" | "where";
const LOW_G = 150;

/**
 * My filaments on a phone: one scrolling list of spools, search and filters
 * pinned on top, one compact row each; tap a row for the spool.
 */
export default function PhoneFilaments(props: { onAdd: () => void; noLibrary: boolean }) {
  const ws = useWorkshop();
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query).toLowerCase();
  const [state, setState] = useState<State>("all");
  const [material, setMaterial] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>("name");
  const [open, setOpen] = useState<string | null>(null);

  const rows = useMemo(() => {
    return ws.spools.map((s) => {
      const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
      const l = labelOf(ws.labels, { kind: "spool", id: s.record.id });
      const name = `${r ? `${r.brand} ${r.name}` : s.record.reagent_id} ${s.record.color}`.trim();
      const mat = r?.material ?? r?.family ?? "";
      const where = whereIs(s.record, ws.companions, ws.places);
      return { s, r, name, mat, where, code: l ? showCode(l.record.id) : `#${spoolNo(s.record)}`, left: s.record.remaining_g };
    });
  }, [ws.spools, ws.reagentById, ws.labels, ws.companions, ws.places]);
  const materials = useMemo(() => [...new Set(rows.filter((x) => !x.s.record.emptied).map((x) => x.mat).filter(Boolean))].sort(), [rows]);

  const is = (x: (typeof rows)[number], st: State) => {
    const rec = x.s.record;
    if (st === "used") return !!rec.emptied;
    if (rec.emptied) return false;
    if (st === "loaded") return !!rec.location?.companion;
    if (st === "low") return x.left !== undefined && x.left < LOW_G;
    if (st === "sealed") return !rec.opened;
    return true;
  };
  const words = q.split(/\s+/).filter(Boolean);
  const shown = rows
    .filter((x) => is(x, state) && (!material || x.mat === material))
    .filter((x) => words.every((w) => `${x.name} ${x.mat} ${x.code} ${x.where}`.toLowerCase().includes(w)))
    .sort((a, b) =>
      sort === "left" ? (a.left ?? 1e9) - (b.left ?? 1e9) || a.name.localeCompare(b.name) : sort === "where" ? a.where.localeCompare(b.where) || a.name.localeCompare(b.name) : a.name.localeCompare(b.name),
    );
  const leftText = (s: SpoolRec) => (s.record.emptied ? "used up" : s.record.remaining_g !== undefined ? `${Math.round(s.record.remaining_g)} g` : s.record.opened ? "open" : "sealed");

  return (
    <div className="pf">
      <div className="pf-bar">
        <div className="pf-top">
          <input className="search" type="search" placeholder="Search spools, colors, codes…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <button className="btn primary" disabled={props.noLibrary} onClick={props.onAdd}>+ Add</button>
        </div>
        <div className="pf-chips">
          {STATES.map((s) => (
            <button key={s.id} className={`chip ${state === s.id ? "on" : ""}`} onClick={() => setState(s.id)}>{s.label}</button>
          ))}
        </div>
        {materials.length > 1 && (
          <div className="pf-chips">
            {materials.map((m) => (
              <button key={m} className={`chip ${material === m ? "on" : ""}`} onClick={() => setMaterial(material === m ? null : m)}>{m}</button>
            ))}
          </div>
        )}
        <div className="pf-count small muted">
          {shown.length} spool{shown.length === 1 ? "" : "s"}
          <label>
            Sort
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
              <option value="name">Name</option>
              <option value="left">Least left</option>
              <option value="where">Where</option>
            </select>
          </label>
        </div>
      </div>
      <div className="pf-list">
        {shown.map((x) => (
          <button key={x.s.record.id} className={`pf-row ${x.s.record.emptied ? "used" : ""}`} onClick={() => setOpen(x.s.record.id)}>
            <Spool color={spoolColor(ws.stash, x.s.record)} size={34} traits={x.r?.traits} />
            <span className="pf-text">
              <strong>{x.name}</strong>
              <span className="small muted">{[x.mat, x.where].filter(Boolean).join(" · ")}</span>
            </span>
            <span className="pf-right">
              <span className="pf-code">{x.code}</span>
              <span className={`small ${x.left !== undefined && x.left < LOW_G && !x.s.record.emptied ? "warn-text" : "muted"}`}>{leftText(x.s)}</span>
            </span>
          </button>
        ))}
        {shown.length === 0 && <div className="empty">{rows.length ? "No spool matches." : "No spools yet. Tap + Add."}</div>}
      </div>
      {open && <SpoolDetail id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
