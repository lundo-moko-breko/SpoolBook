import { portal } from "../components/portal";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type { CatalogPrinter } from "../types";
import { controlTier, fmt } from "../util";
import { useWorkshop } from "../workshop";
import PrinterForm from "../components/PrinterForm";
import CloseX from "../components/CloseX";

const PAGE = 120;

export default function PrintersPage(props: { focus?: string }) {
  const ws = useWorkshop();
  const catalog = ws.catalog;
  const [adding, setAdding] = useState<CatalogPrinter | null>(null);
  const [query, setQuery] = useState("");
  const [brand, setBrand] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<CatalogPrinter | null>(null);
  const q = useDeferredValue(query);
  const printers = catalog?.printers ?? [];

  useEffect(() => {
    if (!props.focus) return;
    const hit = printers.find((p) => p.id === props.focus);
    if (hit) setOpen(hit);
  }, [props.focus, printers]);

  const brands = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of printers) counts.set(p.brand, (counts.get(p.brand) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [printers]);

  const filtered = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return printers.filter((p) => {
      if (brand && p.brand !== brand) return false;
      const hay = `${p.brand} ${p.model} ${p.firmware ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [printers, q, brand]);

  return (
    <>
      <div className="page-head">
        <h1>Printer catalog</h1>
        <input
          className="search"
          placeholder="Search printers (e.g. kobra s1, sparkx, a1)"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setLimit(PAGE);
          }}
        />
        <select className="select" value={brand} onChange={(e) => setBrand(e.target.value)} aria-label="Brand">
          <option value="">All brands ({brands.length})</option>
          {brands.map(([b, n]) => (
            <option key={b} value={b}>
              {b} ({n})
            </option>
          ))}
        </select>
        <span className="muted small">
          {filtered.length} printers · from {catalog?.source.name ?? "…"} {catalog?.source.ref}
        </span>
      </div>
      <div className="grid-wrap">
        <div className="pgrid">
          {filtered.slice(0, limit).map((p) => (
            <button key={p.id} className="pcard" onClick={() => setOpen(p)}>
              <span className="pb">{p.brand}</span>
              <span className="pm">{p.model}</span>
              {ws.companions.some((c) => c.record.catalog_id === p.id) && <span className="owned-mark">yours</span>}
              <span className="small muted">
                {p.build_volume ? `${p.build_volume.x} × ${p.build_volume.y} × ${p.build_volume.z} mm` : "Size unknown"}
                {p.firmware ? ` · ${p.firmware}` : ""}
              </span>
              <span className="small">
                {(p.control ?? []).slice(0, 2).map((c) => (
                  <span key={c} className={`tier ${controlTier(c)}`}>{c.split(":")[0].split("(")[0].trim()}</span>
                ))}
              </span>
            </button>
          ))}
        </div>
        {filtered.length > limit && (
          <div className="more">
            <button className="btn" onClick={() => setLimit(limit + PAGE)}>Show more</button>
          </div>
        )}
      </div>
      {open && (
        <PrinterDrawer
          p={open}
          onClose={() => setOpen(null)}
          onAdd={() => {
            setAdding(open);
            setOpen(null);
          }}
        />
      )}
      {adding && (
        <PrinterForm
          start={adding}
          onClose={() => setAdding(null)}
          onSaved={(id) => {
            setAdding(null);
            ws.go("my-printers", id);
          }}
        />
      )}
    </>
  );
}

function PrinterDrawer(props: { p: CatalogPrinter; onClose: () => void; onAdd: () => void }) {
  const { p, onClose, onAdd } = props;
  const ws = useWorkshop();
  const mine = ws.companions.filter((c) => c.record.catalog_id === p.id);
  return portal(
    <div className="overlay" onClick={onClose}>
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <div className="brandline muted">{p.brand}</div>
        <h2 style={{ margin: "0 0 10px" }}>{p.model}</h2>
        <div className="actions">
          <button className="btn primary" disabled={!ws.status?.library} onClick={onAdd}>+ Add to my printers</button>
          {mine.map((c) => (
            <button key={c.record.id} className="btn" onClick={() => ws.go("my-printers", c.record.id)}>
              Open {c.record.nickname}
            </button>
          ))}
        </div>
        <div className="cards" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <div className="card">
            <h3>Build volume</h3>
            <div className="big">{p.build_volume ? `${p.build_volume.x}×${p.build_volume.y}×${p.build_volume.z}` : "–"}</div>
            <div className="muted small">mm</div>
          </div>
          <div className="card">
            <h3>Machine</h3>
            <div className="kv"><span className="k">Firmware</span><span className="v">{p.firmware ?? "–"}</span></div>
            <div className="kv"><span className="k">Max speed</span><span className="v">{fmt(p.max_speed, "mm/s")}</span></div>
            <div className="kv"><span className="k">Max accel</span><span className="v">{fmt(p.max_accel, "mm/s²")}</span></div>
            <div className="kv"><span className="k">Nozzles</span><span className="v">{(p.nozzles ?? []).join(", ") || "–"}</span></div>
            {p.default_plate && <div className="kv"><span className="k">Plate</span><span className="v">{p.default_plate}</span></div>}
          </div>
        </div>
        <div className="section-title">How SpoolBook could connect</div>
        <div className="card">
          {(p.control ?? []).length === 0 && <div className="muted">Not researched yet.</div>}
          {(p.control ?? []).map((c) => (
            <div key={c} className="source">
              <span className={`tier ${controlTier(c)}`}>{controlTier(c)}</span> {c}
            </div>
          ))}
        </div>
        <div className="section-title">Starting filaments</div>
        <div className="chips">
          {(p.default_filaments ?? []).map((id) => {
            const r = ws.reagentById.get(id)?.reagent;
            return (
              <button key={id} className="chip" onClick={() => ws.go("filaments", id)}>
                {r ? `${r.brand} ${r.name}` : id}
              </button>
            );
          })}
        </div>
        <div className="section-title">Slicer presets</div>
        <div className="small muted">{(p.machine_presets ?? []).join(" · ")}</div>
      </div>
    </div>
  );
}
