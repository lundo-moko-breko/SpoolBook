import { useDeferredValue, useMemo, useState } from "react";
import type { Layer, ResolvedReagent, StashFilament } from "../types";
import { familyColor, tempRange, fmt } from "../util";
import { useWorkshop } from "../workshop";
import { api } from "../api";
import ReagentDetail from "../components/ReagentDetail";
import ReagentEditor from "../components/ReagentEditor";

const PAGE = 200;
const MAIN_FAMILIES = ["PLA", "PETG", "ABS", "ASA", "TPU", "PA", "PC"];

type LayerFilter = "all" | "owned" | Layer;

export default function ReagentsPage(props: { focus?: string }) {
  const ws = useWorkshop();
  const loaded = ws.loaded;
  const hasLibrary = !!ws.status?.library;
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<string | null>(null);
  const [brand, setBrand] = useState("");
  const [layer, setLayer] = useState<LayerFilter>("all");
  const [selected, setSelected] = useState<string | null>(props.focus ?? null);
  const [lastFocus, setLastFocus] = useState(props.focus);
  if (props.focus !== lastFocus) {
    setLastFocus(props.focus);
    setSelected(props.focus ?? null);
  }
  const [limit, setLimit] = useState(PAGE);
  const [creating, setCreating] = useState(false);
  // Select several and add them to My filaments in one go.
  const [selecting, setSelecting] = useState(false);
  const [picks, setPicks] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const togglePick = (id: string) => {
    const n = new Set(picks);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setPicks(n);
  };
  const addPicked = async () => {
    setAdding(true);
    setNote(null);
    let added = 0;
    try {
      for (const id of picks) {
        if (ws.stashById.has(id)) continue;
        const rec: StashFilament = { id, reagent_id: id, colors: [] };
        const saved = await api.saveRecord("stash_filament", rec);
        ws.patchRecord("stash_filament", { path: saved.path, version: saved.version, record: rec });
        added++;
      }
      const had = picks.size - added;
      setNote(`Added ${added} to My filaments${had ? ` (${had} you already had)` : ""}. Add their colors and spools from each one's page.`);
      setPicks(new Set());
      setSelecting(false);
    } catch (e) {
      setNote(String(e).replace(/^Error: /, ""));
      await ws.reload();
    } finally {
      setAdding(false);
    }
  };
  const q = useDeferredValue(query);

  const all = loaded?.reagents ?? [];
  const brands = useMemo(() => [...new Set(all.map((r) => r.reagent.brand))].sort((a, b) => a.localeCompare(b)), [all]);

  const filtered = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const out = all.filter((r) => {
      const x = r.reagent;
      if (family && x.family !== family && !(family === "Other" && !MAIN_FAMILIES.includes(x.family))) return false;
      if (brand && x.brand !== brand) return false;
      if (layer === "owned" && !ws.stashById.has(r.id)) return false;
      if (layer !== "all" && layer !== "owned" && !r.hits.some((h) => h.layer === layer)) return false;
      if (words.length) {
        const hay = `${x.brand} ${x.name} ${x.family} ${x.material ?? ""} ${(x.traits ?? []).join(" ")}`.toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });
    // Owned and your own entries first, then community, then by brand and name.
    // Lines a store lists but doesn't sell yet go last.
    const rank = (r: ResolvedReagent) =>
      r.reagent.status === "upcoming"
        ? 3
        : ws.stashById.has(r.id) || r.hits.some((h) => h.layer === "personal")
          ? 0
          : r.hits.some((h) => h.layer === "community")
            ? 1
            : 2;
    return out.sort(
      (a, b) =>
        rank(a) - rank(b) ||
        a.reagent.brand.localeCompare(b.reagent.brand) ||
        a.reagent.name.localeCompare(b.reagent.name),
    );
  }, [all, q, family, brand, layer, ws.stashById]);

  const current = filtered.find((r) => r.id === selected) ?? all.find((r) => r.id === selected) ?? filtered[0];

  return (
    <>
      <div className="page-head">
        <h1>Filament catalog</h1>
        <input
          className="search"
          placeholder="Search brand, name, type or trait (e.g. sunlu silk)"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(PAGE);
          }}
        />
        <select className="select" value={brand} onChange={(e) => setBrand(e.target.value)} aria-label="Brand">
          <option value="">All brands</option>
          {brands.map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
        <select className="select" value={layer} onChange={(e) => setLayer(e.target.value as LayerFilter)} aria-label="Layer">
          <option value="all">All sources</option>
          <option value="owned">Ones I own</option>
          <option value="core">Core (OrcaSlicer)</option>
          <option value="catalog">Open data</option>
          <option value="community">Community</option>
          <option value="personal">Made by me</option>
        </select>
        <button className="btn" disabled={!hasLibrary} title={hasLibrary ? "" : "Choose a library folder first"} onClick={() => setCreating(true)}>
          Create a filament
        </button>
        <button className={`btn ${selecting ? "on" : ""}`} disabled={!hasLibrary} onClick={() => { setSelecting(!selecting); setPicks(new Set()); setNote(null); }} title="Tick several filaments and add them to My filaments together">
          {selecting ? "Done selecting" : "Select several…"}
        </button>
        {selecting && (
          <div className="select-bar">
            <b>{picks.size} selected</b>
            <button className="btn primary" disabled={!picks.size || adding} onClick={addPicked}>{adding ? "Adding…" : "Add to My filaments"}</button>
            {picks.size > 0 && <button className="linkish small" onClick={() => setPicks(new Set())}>Clear</button>}
            <span className="muted small">Click filaments in the list to tick them. Search and filters keep your ticks.</span>
          </div>
        )}
        {note && <div className="notice" style={{ width: "100%" }}>{note}</div>}
        <div className="chips" style={{ width: "100%" }}>
          {[...MAIN_FAMILIES, "Other"].map((f) => (
            <button key={f} className={`chip ${family === f ? "on" : ""}`} onClick={() => setFamily(family === f ? null : f)}>
              {f}
            </button>
          ))}
          <span className="muted small" style={{ alignSelf: "center", marginLeft: 6 }}>
            {filtered.length.toLocaleString()} shown
          </span>
        </div>
      </div>
      <div className="page-body">
        <div className="list">
          {!loaded && <div className="empty">Opening the spellbook…</div>}
          {loaded && filtered.length === 0 && <div className="empty">No reagents match.</div>}
          {filtered.slice(0, limit).map((r) => (
            <div
              key={r.id}
              className={`list-row ${current?.id === r.id ? "sel" : ""} ${selecting ? "selecting" : ""} ${selecting && picks.has(r.id) ? "picked" : ""}`}
              onClick={() => (selecting ? togglePick(r.id) : setSelected(r.id))}
            >
              {selecting && <input type="checkbox" className="pick" checked={picks.has(r.id)} readOnly aria-label={`Select ${r.reagent.brand} ${r.reagent.name}`} />}
              <span className="swatch" style={{ background: familyColor(r.reagent.family) }} />
              <div style={{ minWidth: 0 }}>
                <div className="row-title">
                  {r.reagent.name}
                  {ws.stashById.has(r.id) && <span className="owned-mark" title="You own this">owned</span>}
                  <span className="dots">
                    {[...new Set(r.hits.map((h) => h.layer))].map((l) => (
                      <span key={l} className={`dot ${l}`} title={l} />
                    ))}
                  </span>
                </div>
                <div className="row-sub">
                  {r.reagent.brand} · {r.reagent.material ?? r.reagent.family}
                </div>
              </div>
              <div className="row-right">
                {tempRange(r.reagent)}
                <br />
                <span className="muted">{fmt(r.reagent.max_volumetric_speed, "mm³/s")}</span>
              </div>
            </div>
          ))}
          {filtered.length > limit && (
            <div className="more">
              <button className="btn" onClick={() => setLimit(limit + PAGE)}>
                Show more ({(filtered.length - limit).toLocaleString()} left)
              </button>
            </div>
          )}
        </div>
        <div className="detail">
          {current ? (
            <ReagentDetail item={current} />
          ) : (
            loaded && <div className="empty">Pick a reagent to see its settings.</div>
          )}
        </div>
      </div>
      {creating && (
        <ReagentEditor
          editor={{ mode: "new" }}
          existingIds={new Set(all.map((r) => r.id))}
          onClose={() => setCreating(false)}
          onSaved={async (id) => {
            setCreating(false);
            await ws.reload();
            setSelected(id);
          }}
        />
      )}
    </>
  );
}
