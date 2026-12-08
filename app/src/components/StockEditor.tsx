import { useState } from "react";
import { api } from "../api";
import { LAYOUTS, allLayouts, isCustomLayout, layoutById, layoutMatches, saveLabelSettings, testPagePdf, type Layout } from "../labels";
import { newFieldId } from "../labelTemplates";
import { useWorkshop } from "../workshop";

const IN = 25.4;
const r2 = (v: number) => Math.round(v * 100) / 100;
// Inches need three places: sheet specs come in eighths and sixteenths (0.125, 0.0625).
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Page layouts (label stocks): page size, labels across and down, the first
 * label's position and the spacing between labels. Built-in ones can be
 * corrected (your version is kept in the library, with Reset), or copied
 * to make a stock SpoolBook doesn't list.
 */
export default function StockEditor(props: { onClose: () => void }) {
  const ws = useWorkshop();
  const [find, setFind] = useState("");
  const [id, setId] = useState(ws.labelSettings?.record.layout ?? allLayouts()[0].id);
  const [draft, setDraft] = useState<Layout | null>(null);
  const [inch, setInch] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cur = draft ?? layoutById(id);
  const builtin = LAYOUTS.some((l) => l.id === cur.id);
  const changed = builtin && isCustomLayout(cur.id);
  const unit = inch ? IN : 1;

  const saved = () => ((ws.labelSettings?.record.stocks as Layout[] | undefined) ?? []).map(({ group: _g, ...l }) => l);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await f();
      await ws.reload();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  const store = (list: Omit<Layout, "group">[]) => saveLabelSettings(ws, { stocks: list });
  const save = () =>
    run(async () => {
      if (!draft) return;
      const { group: _g, ...l } = draft;
      const list = saved();
      await store(list.some((x) => x.id === l.id) ? list.map((x) => (x.id === l.id ? l : x)) : [...list, l]);
      setDraft(null);
      setNote(builtin ? "Saved your version of this stock. Reset brings the original back." : "Saved. It's in every stock list now.");
    });
  const duplicate = () => {
    const l: Layout = { ...cur, id: `stock-${newFieldId()}`, name: `${cur.name.split(" · ")[0]} (my copy)`, group: "Your stocks", estimated: undefined };
    setDraft(l);
    setId(l.id);
  };
  const remove = () =>
    run(async () => {
      await store(saved().filter((x) => x.id !== cur.id));
      setDraft(null);
      if (!builtin) setId(LAYOUTS[0].id);
    });
  const testPage = () =>
    run(async () => {
      const ok = await api.saveFile(`SpoolBook test page ${cur.name.split(" · ")[0].replace(/[/\\:]/g, "-")}.pdf`, await testPagePdf(cur), { name: "PDF", extensions: ["pdf"] });
      if (ok) setNote("Test page saved. Print at 100% on plain paper and hold it against a sheet up to the light.");
    });

  const set = (patch: Partial<Layout>) => setDraft({ ...cur, ...patch });
  const num = (label: string, v: number, onChange: (mm: number) => void, opts: { step?: number; count?: boolean } = {}) => (
    <label className="field">
      {label}
      <input
        type="number"
        step={opts.count ? 1 : (opts.step ?? (inch ? 0.0625 : 0.5))}
        min={opts.count ? 1 : 0}
        value={opts.count ? v : inch ? r3(v / unit) : r2(v / unit)}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (!Number.isFinite(n)) return;
          onChange(opts.count ? Math.max(1, Math.round(n)) : Math.max(0, n * unit));
        }}
      />
    </label>
  );

  // The sheet drawn small, every label outlined, to see the grid at a glance.
  const k = Math.min(300 / cur.page.w, 380 / cur.page.h);
  const spots = cur.cols * cur.rows;
  const off = cur.left + (cur.cols - 1) * cur.pitchX + cur.label.w > cur.page.w + 0.01 || cur.top + (cur.rows - 1) * cur.pitchY + cur.label.h > cur.page.h + 0.01;

  return (
    <div className="tpl-editor">
      <div className="tpl-head">
        <button className="linkish small" onClick={props.onClose}>‹ Back</button>
        <h2>Page layouts</h2>
      </div>
      <div className="tpl-body">
        <div className="tpl-list">
          <input type="search" placeholder="Find by number (5160, 94500…)" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find a stock" />
          {(["Your stocks", "Sticker sheets", "Label printers"] as const).map((g) => {
            const list = allLayouts().filter((l) => (g === "Your stocks" ? l.group === g && !LAYOUTS.some((b) => b.id === l.id) : LAYOUTS.some((b) => b.id === l.id && b.group === g)) && layoutMatches(l, find));
            if (!list.length && g === "Your stocks" && !find.trim()) return <div key={g} className="small muted">Copy a stock to make your own, or correct a built-in one.</div>;
            if (!list.length) return null;
            return (
              <div key={g}>
                <div className="small muted tpl-group">{g}</div>
                {list.map((l) => (
                  <button key={l.id} className={`labels-sheet ${cur.id === l.id ? "on" : ""}`} onClick={() => { setDraft(null); setId(l.id); }}>
                    <b>{l.name.split(" · ")[0]}</b>
                    <span className="small muted">
                      {l.name.split(" · ")[1]?.split(",")[0] ? `${l.name.split(" · ")[1].split(",")[0]} · ` : ""}
                      {l.cols * l.rows > 1 ? `${l.cols} × ${l.rows}` : "one per page"}
                      {isCustomLayout(l.id) && LAYOUTS.some((b) => b.id === l.id) ? " · changed" : ""}
                    </span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
        <div className="tpl-main">
          <div className="tpl-title">
            <input className="labels-name" value={cur.name} onChange={(e) => set({ name: e.target.value })} aria-label="Stock name" />
          </div>
          {cur.aliases?.length ? <div className="small muted" style={{ marginBottom: 6 }}>Also sold as: {cur.aliases.join(", ")}</div> : null}
          <div className="tpl-actions">
            <button className="btn" onClick={duplicate} disabled={busy}>Copy as my own</button>
            {!builtin && !draft && <button className="btn danger" onClick={remove} disabled={busy}>Delete</button>}
            {changed && !draft && <button className="btn" onClick={remove} disabled={busy}>Reset to original</button>}
            {draft && <button className="btn primary" onClick={save} disabled={busy || !cur.name.trim()}>Save</button>}
            {draft && <button className="btn" onClick={() => setDraft(null)} disabled={busy}>Undo changes</button>}
            <button className="btn" onClick={testPage} disabled={busy}>Test page…</button>
            <div className="seg">
              <button className={inch ? "on" : ""} onClick={() => setInch(true)}>in</button>
              <button className={!inch ? "on" : ""} onClick={() => setInch(false)}>mm</button>
            </div>
          </div>
          {builtin && !draft && !changed && <div className="small muted">Built-in stock. Change anything here to keep your corrected version in this library.</div>}
          {cur.estimated && <div className="small warn-text">The maker doesn't publish this sheet's margins: these are a best guess. Check with a test page.</div>}

          <div className="stock-grid">
            <div className="stock-form">
              <h3>Page</h3>
              <div className="tpl-xywh">
                {num(`Width, ${inch ? "in" : "mm"}`, cur.page.w, (v) => set({ page: { ...cur.page, w: v } }))}
                {num(`Height, ${inch ? "in" : "mm"}`, cur.page.h, (v) => set({ page: { ...cur.page, h: v } }))}
                <select value="" onChange={(e) => e.target.value && set({ page: e.target.value === "letter" ? { w: 8.5 * IN, h: 11 * IN } : e.target.value === "a4" ? { w: 210, h: 297 } : { w: 8.5 * IN, h: 14 * IN } })} aria-label="Page size">
                  <option value="">Size…</option>
                  <option value="letter">US Letter</option>
                  <option value="a4">A4</option>
                  <option value="legal">US Legal</option>
                </select>
              </div>
              <h3>Labels</h3>
              <div className="tpl-xywh">
                {num(`Width, ${inch ? "in" : "mm"}`, cur.label.w, (v) => set({ label: { ...cur.label, w: v } }))}
                {num(`Height, ${inch ? "in" : "mm"}`, cur.label.h, (v) => set({ label: { ...cur.label, h: v } }))}
                <label className="check">
                  <input type="checkbox" checked={!!cur.round} onChange={(e) => set({ round: e.target.checked || undefined })} /> Round
                </label>
              </div>
              <div className="tpl-xywh">
                {num("Across", cur.cols, (v) => set({ cols: v }), { count: true })}
                {num("Down", cur.rows, (v) => set({ rows: v }), { count: true })}
              </div>
              <h3>Position and spacing</h3>
              <div className="tpl-xywh">
                {num(`Left margin, ${inch ? "in" : "mm"}`, cur.left, (v) => set({ left: v }))}
                {num(`Top margin, ${inch ? "in" : "mm"}`, cur.top, (v) => set({ top: v }))}
              </div>
              <div className="tpl-xywh">
                {num(`Gap across, ${inch ? "in" : "mm"}`, cur.pitchX - cur.label.w, (v) => set({ pitchX: cur.label.w + v }))}
                {num(`Gap down, ${inch ? "in" : "mm"}`, cur.pitchY - cur.label.h, (v) => set({ pitchY: cur.label.h + v }))}
              </div>
              <div className="small muted">
                Label to label: {inch ? r3(cur.pitchX / unit) : r2(cur.pitchX)} × {inch ? r3(cur.pitchY / unit) : r2(cur.pitchY)} {inch ? "in" : "mm"} · {spots} per {spots > 1 ? "sheet" : "page"}
              </div>
              <button
                className="btn"
                onClick={() => set({ left: (cur.page.w - ((cur.cols - 1) * cur.pitchX + cur.label.w)) / 2, top: (cur.page.h - ((cur.rows - 1) * cur.pitchY + cur.label.h)) / 2 })}
                title="Same margin on both sides, and top and bottom"
              >
                Center on the page
              </button>
              {off && <div className="notice error small">Some labels run off the page: check the sizes, margins and gaps.</div>}
            </div>
            <svg className="stock-sheet" width={cur.page.w * k} height={cur.page.h * k} viewBox={`0 0 ${cur.page.w} ${cur.page.h}`}>
              <rect x={0} y={0} width={cur.page.w} height={cur.page.h} fill="#fff" stroke="#999" strokeWidth={0.6} />
              {Array.from({ length: Math.min(spots, 600) }, (_, i) => {
                const x = cur.left + (i % cur.cols) * cur.pitchX;
                const y = cur.top + Math.floor(i / cur.cols) * cur.pitchY;
                return cur.round ? (
                  <ellipse key={i} cx={x + cur.label.w / 2} cy={y + cur.label.h / 2} rx={cur.label.w / 2} ry={cur.label.h / 2} fill="#eef2ff" stroke="#6366f1" strokeWidth={0.3} />
                ) : (
                  <rect key={i} x={x} y={y} width={cur.label.w} height={cur.label.h} rx={0.8} fill="#eef2ff" stroke="#6366f1" strokeWidth={0.3} />
                );
              })}
            </svg>
          </div>
          {note && <div className="notice">{note}</div>}
          {error && <div className="notice error">{error}</div>}
        </div>
      </div>
    </div>
  );
}
