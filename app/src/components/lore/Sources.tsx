import { useDeferredValue, useMemo, useState } from "react";
import type { Layer, ResolvedReagent } from "../../types";
import { LAYER_LABEL, familyColor } from "../../util";
import { useWorkshop } from "../../workshop";
import { useAttunements } from "../../attune";

/**
 * Lore › Sources (read only, first version): everything SpoolBook knows about
 * filaments, where each fact came from, and how sure it is. Writing your own
 * Lore notes, editing and sharing come with step 4.
 */

const LEVELS = [
  { id: "verified", label: "Verified", help: "Checked against the spool label or data sheet by a Loremaster." },
  { id: "proven", label: "Proven", help: "Confirmed by several people on several printer models." },
  { id: "tested", label: "Tested", help: "At least one person printed with it and confirmed it works, or you calibrated it on one of your printers." },
  { id: "draft", label: "Draft", help: "Collected from a profile or open database, not yet checked on real prints." },
  { id: "none", label: "Profile only", help: "Taken straight from a slicer's bundled profile; no proof level given." },
] as const;
type Level = (typeof LEVELS)[number]["id"];

const RANK: Record<Level, number> = { none: 0, draft: 1, tested: 2, proven: 3, verified: 4 };
/** The proof level, raised to Tested when you calibrated it yourself. */
function levelOf(r: ResolvedReagent, calibrated?: Set<string>): Level {
  const l = (r.reagent.confidence?.level ?? "none") as Level;
  return calibrated?.has(r.id) && RANK[l] < RANK.tested ? "tested" : l;
}

/** The source groups shown in the source filter, e.g. "Open Filament Database" or "Data sheets". */
function sourceGroups(r: ResolvedReagent): string[] {
  const out = new Set<string>();
  for (const s of r.reagent.sources ?? []) {
    if (s.kind === "data_sheet") out.add("Maker data sheets");
    else if (s.kind === "safety_sheet") out.add("Safety data sheets");
    else out.add(s.name ?? s.kind);
  }
  return [...out];
}

const PAGE = 150;

export default function LoreSources() {
  const ws = useWorkshop();
  const all = ws.loaded?.reagents ?? [];
  const attunements = useAttunements();
  const calibratedOn = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const a of attunements) {
      if (!Object.keys(a.record.current ?? {}).length) continue;
      const nick = ws.companions.find((c) => c.record.id === a.record.companion)?.record.nickname ?? a.record.companion;
      m.set(a.record.reagent, [...new Set([...(m.get(a.record.reagent) ?? []), nick])]);
    }
    return m;
  }, [attunements, ws.companions]);
  const calibrated = useMemo(() => new Set(calibratedOn.keys()), [calibratedOn]);
  const issues = ws.loaded?.issues ?? [];
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query);
  const [level, setLevel] = useState<Level | "">("");
  const [layer, setLayer] = useState<Layer | "">("");
  const [source, setSource] = useState("");
  const [material, setMaterial] = useState("");
  const [tested, setTested] = useState("");
  const [notesOnly, setNotesOnly] = useState(false);
  const [mineOnly, setMineOnly] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [tab, setTab] = useState<"entries" | "sources" | "problems">("entries");

  const materials = useMemo(() => [...new Set(all.map((r) => r.reagent.family).filter(Boolean))].sort(), [all]);
  const printersTested = useMemo(() => [...new Set(all.flatMap((r) => r.reagent.confidence?.printers_tested ?? []))].sort(), [all]);
  const sources = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of all) for (const g of sourceGroups(r)) m.set(g, (m.get(g) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [all]);
  const layersPresent = useMemo(() => [...new Set(all.flatMap((r) => r.hits.map((h) => h.layer)))], [all]);

  const words = q.toLowerCase().match(/"[^"]+"|\S+/g)?.map((w) => w.replace(/"/g, "")) ?? [];
  const hits = all.filter((r) => {
    const x = r.reagent;
    if (level && levelOf(r, calibrated) !== level) return false;
    if (layer && !r.hits.some((h) => h.layer === layer)) return false;
    if (source && !sourceGroups(r).includes(source)) return false;
    if (material && x.family !== material) return false;
    if (tested && !(x.confidence?.printers_tested ?? []).includes(tested)) return false;
    if (notesOnly && !x.notes) return false;
    if (mineOnly && !calibrated.has(r.id)) return false;
    if (words.length) {
      const hay = `${x.brand} ${x.name} ${x.family} ${x.material ?? ""} ${x.notes ?? ""} ${(x.traits ?? []).join(" ")} ${(x.sources ?? []).map((s) => s.name ?? "").join(" ")}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  const counts = useMemo(() => {
    const m = new Map<Level, number>();
    for (const r of all) m.set(levelOf(r, calibrated), (m.get(levelOf(r, calibrated)) ?? 0) + 1);
    return m;
  }, [all, calibrated]);
  const any = !!(query || level || layer || source || material || tested || notesOnly || mineOnly);
  const clear = () => {
    setQuery("");
    setLevel("");
    setLayer("");
    setSource("");
    setMaterial("");
    setTested("");
    setNotesOnly(false);
    setMineOnly(false);
  };

  return (
    <div className="lib-page">
      <div className="page-head">
        <h1>Lore</h1>
        <div className="seg" role="tablist" aria-label="View">
          {([["entries", "Entries"], ["sources", "Sources"], ["problems", `Problems${issues.length ? ` (${issues.length})` : ""}`]] as const).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="muted small" style={{ marginBottom: 10 }}>
        What SpoolBook knows about {all.length.toLocaleString()} filaments, where each fact came from, and how sure it is. Read only for now: your own Lore notes,
        editing and sharing come later.
      </div>

      {tab === "entries" && (
        <>
          <div className="lore-levels">
            {LEVELS.map((l) => (
              <button key={l.id} className={`lore-level ${level === l.id ? "on" : ""}`} title={l.help} onClick={() => { setLevel(level === l.id ? "" : l.id); setShown(PAGE); }}>
                <span className={`proof ${l.id}`}>{l.label}</span>
                <b>{(counts.get(l.id) ?? 0).toLocaleString()}</b>
              </button>
            ))}
          </div>
          <div className="lore-filters">
            <input className="search" placeholder="Search brand, name, notes, source…" value={query} onChange={(e) => { setQuery(e.target.value); setShown(PAGE); }} />
            <select value={layer} onChange={(e) => setLayer(e.target.value as Layer | "")} aria-label="Layer">
              <option value="">All layers</option>
              {layersPresent.map((l) => <option key={l} value={l}>{LAYER_LABEL[l]}</option>)}
            </select>
            <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source">
              <option value="">All sources</option>
              {sources.map(([s, n]) => <option key={s} value={s}>{s} ({n.toLocaleString()})</option>)}
            </select>
            <select value={material} onChange={(e) => setMaterial(e.target.value)} aria-label="Material">
              <option value="">All materials</option>
              {materials.map((m) => <option key={m}>{m}</option>)}
            </select>
            {printersTested.length > 0 && (
              <select value={tested} onChange={(e) => setTested(e.target.value)} aria-label="Tested on">
                <option value="">Tested on any printer</option>
                {printersTested.map((p) => <option key={p}>{p}</option>)}
              </select>
            )}
            <label className="check small"><input type="checkbox" checked={notesOnly} onChange={(e) => setNotesOnly(e.target.checked)} /> With notes</label>
            {calibrated.size > 0 && <label className="check small"><input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} /> Calibrated by you</label>}
            {any && <button className="linkish small" onClick={clear}>Clear</button>}
          </div>
          <div className="muted small" style={{ margin: "6px 0" }}>{hits.length.toLocaleString()} entr{hits.length === 1 ? "y" : "ies"}</div>
          <table className="printer-list lore-table">
            <thead>
              <tr>
                <th>Filament</th>
                <th>Material</th>
                <th>Proof</th>
                <th>Layers</th>
                <th>Sources</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {hits.slice(0, shown).map((r) => {
                const x = r.reagent;
                const lv = levelOf(r, calibrated);
                const tested = x.confidence?.printers_tested ?? [];
                return (
                  <tr key={r.id} onClick={() => ws.go("filaments", r.id)} title="Open in Filaments">
                    <td>
                      <span className="lore-dot" style={{ background: familyColor(x.family) }} />
                      <b>{x.brand}</b> {x.name}
                    </td>
                    <td>{x.material ?? x.family}</td>
                    <td>
                      <span className={`proof ${lv}`} title={LEVELS.find((l) => l.id === lv)?.help}>{LEVELS.find((l) => l.id === lv)?.label}</span>
                      {(x.confidence?.proved_by ?? 0) > 0 && <span className="muted small"> · {x.confidence!.proved_by} proofs</span>}
                      {tested.length > 0 && <div className="muted small">on {tested.join(", ")}</div>}
                      {calibratedOn.has(r.id) && <div className="muted small">calibrated on {calibratedOn.get(r.id)!.join(", ")}</div>}
                    </td>
                    <td className="small">{[...new Set(r.hits.map((h) => LAYER_LABEL[h.layer]))].join(", ")}</td>
                    <td className="small">{sourceGroups(r).join(", ") || "–"}</td>
                    <td className="small"><div className="lore-notes">{x.notes ?? ""}</div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {hits.length > shown && (
            <div style={{ margin: "10px 0" }}>
              <button className="btn" onClick={() => setShown(shown + PAGE * 2)}>Show more ({(hits.length - shown).toLocaleString()} left)</button>
            </div>
          )}
          {!hits.length && <div className="empty">Nothing matches. {any && <button className="linkish" onClick={clear}>Clear the filters</button>}</div>}
        </>
      )}

      {tab === "sources" && (
        <div className="reading">
          <p className="small muted">Where the Lore comes from, with how many filaments each source contributes to. Every source is credited in CREDITS.md and on each filament's page.</p>
          <table className="printer-list">
            <thead>
              <tr><th>Source</th><th>Filaments</th><th /></tr>
            </thead>
            <tbody>
              {sources.map(([s, n]) => (
                <tr key={s} onClick={() => { setSource(s); setTab("entries"); setShown(PAGE); }}>
                  <td><b>{s}</b></td>
                  <td>{n.toLocaleString()}</td>
                  <td className="small muted">Show them</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "problems" && (
        <div className="reading">
          {!issues.length && <div className="muted">No problems: every Lore file read cleanly.</div>}
          {issues.length > 0 && <p className="small muted">Lore files SpoolBook couldn't read fully. The rest of the Lore still works.</p>}
          {issues.map((i, n) => (
            <div key={n} className="source">
              <div><b>{LAYER_LABEL[i.layer]}</b> <span className="muted small">{i.path}</span></div>
              <div className="small">{i.message}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
