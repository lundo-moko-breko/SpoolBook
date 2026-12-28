import { useEffect, useState } from "react";
import { api } from "../api";
import type { SlicerInfo } from "../types";

const FAMILY: Record<string, string> = { orca: "Orca-family presets (JSON)", prusa: "PrusaSlicer presets (INI)", cura: "Cura profiles" };

/** Device Settings › Slicers: where each slicer is on this computer. Found on its own; fix it by hand if it's somewhere else. */
export default function SlicerSettings() {
  const [list, setList] = useState<SlicerInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    api.slicerList().then(setList).catch((e) => setError(String(e)));
  }, []);
  const set = async (s: SlicerInfo, path: string) => {
    setError(null);
    try {
      setList(await api.slicerSetPath(s.id, path));
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };
  const switches = async (s: SlicerInfo, watch: boolean, cast: boolean) => {
    setError(null);
    try {
      setList(await api.slicerSetSwitches(s.id, watch, cast));
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };
  const choose = async (s: SlicerInfo) => {
    const p = await api.pickFile(`Where is ${s.name}?`).catch(() => null);
    if (p) set(s, p);
  };
  const found = list?.filter((s) => s.path) ?? [];
  const shown = showAll ? list ?? [] : found;
  return (
    <div>
      <div className="small muted" style={{ marginBottom: 8 }}>
        SpoolBook looks for slicers in the usual places on this computer. If one is somewhere else, point to it. Sending a project to a slicer, hand-off folders and preset import and export will use these. Watch presets and Cast to slicer are off until you turn them on, one slicer at a time. Even then, SpoolBook only opens preset files: never a slicer's login, account or token files.
      </div>
      {error && <div className="notice error">{error}</div>}
      {list && !found.length && !showAll && <div className="muted small">No slicers found on this computer.</div>}
      {shown.map((s) => (
        <div key={s.id} className="slicer-row">
          <div className="flow-card-text">
            <b>{s.name}{s.version ? <span className="small muted"> {s.version}</span> : null}</b>
            {s.path ? (
              <span className="small"><code className="path">{s.path}</code> {s.custom ? <span className="tag">Set by hand</span> : <span className="tag">Found</span>}</span>
            ) : (
              <span className="small muted">Not found</span>
            )}
            {s.missing && <span className="small notice error">Nothing is there any more. Choose it again, or let SpoolBook look.</span>}
            <span className="small muted">{FAMILY[s.family] ?? s.family}{s.presets ? ` · presets in ${s.presets}` : ""}</span>
            {s.family === "orca" && s.presets && (
              <span className="slicer-switches small">
                <label className="check">
                  <input type="checkbox" checked={!!s.watch} onChange={(e) => switches(s, e.target.checked, !!s.cast)} />
                  <span>Watch presets <span className="muted">(Pull yours into the library)</span></span>
                </label>
                <label className="check">
                  <input type="checkbox" checked={!!s.cast} onChange={(e) => switches(s, !!s.watch, e.target.checked)} />
                  <span>Cast to slicer <span className="muted">(write SpoolBook's presets into it)</span></span>
                </label>
              </span>
            )}
          </div>
          <div className="actions">
            <button className="btn" onClick={() => choose(s)}>{s.path ? "Change…" : "Choose…"}</button>
            {s.custom && <button className="btn" onClick={() => set(s, "")}>Find it again</button>}
          </div>
        </div>
      ))}
      {list && list.length > found.length && (
        <button className="linkish small" onClick={() => setShowAll(!showAll)}>{showAll ? "Show only the slicers found" : `Show all ${list.length} slicers SpoolBook knows`}</button>
      )}
      <h3 style={{ marginTop: 16 }}>Coming next</h3>
      <div className="small muted">
        Hand-off folders for each slicer (send a project, bring back what you save and slice), and a Familiar watching presets on other computers.
      </div>
    </div>
  );
}
