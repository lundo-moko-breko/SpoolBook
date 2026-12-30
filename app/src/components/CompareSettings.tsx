import { useEffect, useMemo, useState } from "react";
import { labelOf } from "../recipes";
import { settingText } from "../settingText.pure";
import type { CompareRow, ComparePicks, ProjectCompare } from "../types";
import CloseX, { overlayClass } from "./CloseX";
import { portal } from "./portal";

type Side = "file" | "printer";

/**
 * Compare: the file's own settings beside the printer's process and what the
 * new project gets, with a pick per setting. Picks win over enchantments.
 */
export default function CompareSettings(props: {
  load: (picks: ComparePicks) => Promise<ProjectCompare>;
  picks: ComparePicks;
  onPicks: (p: ComparePicks) => void;
  file: string;
  process: string;
  onClose: () => void;
}) {
  const [full, setFull] = useState(false);
  const [data, setData] = useState<ProjectCompare | null>(null);
  const [error, setError] = useState("");
  const [find, setFind] = useState("");
  const [all, setAll] = useState(false);
  /** Rows stay put while you pick, so a setting that now matches doesn't vanish. */
  const [seen, setSeen] = useState<Map<string, CompareRow>>(new Map());
  const key = JSON.stringify(props.picks);
  useEffect(() => {
    let gone = false;
    props
      .load(props.picks)
      .then((d) => {
        if (gone) return;
        setError("");
        setData(d);
        setSeen((old) => {
          const now = new Map(d.rows.map((r) => [r.key, r]));
          const next = new Map(old);
          // Gone from the list: the result now matches both sides.
          for (const [k, r] of old) if (!now.has(k)) next.set(k, { ...r, result: r.file ?? r.printer });
          for (const [k, r] of now) next.set(k, r);
          return next;
        });
      })
      .catch((e) => !gone && setError(String(e).replace(/^\w*Error: /, "")));
    return () => {
      gone = true;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const [first, setFirst] = useState<Set<string> | null>(null);
  useEffect(() => {
    // What differed from the file when the page opened, plus anything picked before.
    if (!data || first) return;
    const differs = data.rows.filter((r) => r.result !== r.file || props.picks[r.key]).map((r) => r.key);
    setFirst(new Set(differs));
    // Nothing differs from the file: show what the printer's process would do instead.
    if (!differs.length) setAll(true);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => {
    const q = find.trim().toLowerCase();
    return [...seen.values()]
      .filter((r) => all || q || first?.has(r.key) || props.picks[r.key])
      .filter((r) => !q || r.key.includes(q.replace(/ /g, "_")) || labelOf(r.key).toLowerCase().includes(q))
      .sort((a, b) => Number(b.changed) - Number(a.changed) || labelOf(a.key).localeCompare(labelOf(b.key)));
  }, [seen, first, all, find, props.picks]);

  const pick = (k: string, side: Side | null) => {
    const next = { ...props.picks };
    if (side) next[k] = side;
    else delete next[k];
    props.onPicks(next);
  };
  const n = Object.keys(props.picks).length;
  const cell = (r: CompareRow, side: Side) => {
    const v = r[side];
    const none = side === "file" ? "Not available" : "Slicer's default";
    return (
      <button type="button" className={`compare-pick ${props.picks[r.key] === side ? "on" : ""}`} aria-pressed={props.picks[r.key] === side} disabled={side === "file" && v === null} onClick={() => pick(r.key, props.picks[r.key] === side ? null : side)}>
        <span className="compare-side">{side === "file" ? "File" : "Printer"}</span>
        {v === null ? <span className="muted">{none}</span> : settingText(r.key, v)}
      </button>
    );
  };
  return portal(
    <div className={overlayClass(full)} onClick={props.onClose}>
      <div className="modal compare-modal" onClick={(e) => e.stopPropagation()}>
        <CloseX full={full} onFull={setFull} />
        <h2>Compare settings</h2>
        <p className="muted small">What the new project gets, beside {props.file}'s own settings and {props.process || "the printer's process"}. Click a value to use it for that setting. Click it again to undo.</p>
        {error && <div className="notice error">{error}</div>}
        <div className="compare-tools">
          <input type="search" className="search" placeholder="Find a setting" aria-label="Find a setting" value={find} onChange={(e) => setFind(e.target.value)} />
          <label className="check small">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            <span>Also show where only the printer's process differs</span>
          </label>
        </div>
        {!data && !error && <div className="muted">Comparing…</div>}
        {data && !rows.length && <div className="notice">{find ? "No setting that differs matches." : "The new project has the same settings as the file."}</div>}
        {rows.length > 0 && (
          <table className="compare-table">
            <thead>
              <tr>
                <th>Setting</th>
                <th>The file</th>
                <th>The printer's process</th>
                <th>New project</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td>
                    <b title={r.key}>{labelOf(r.key)}</b>
                    {r.changed && <div className="small muted">Changed for this model</div>}
                  </td>
                  <td>{cell(r, "file")}</td>
                  <td>{cell(r, "printer")}</td>
                  <td className="compare-result">
                    <span className="compare-side">New project</span>
                    {r.result === null ? <span className="muted">Slicer's default</span> : settingText(r.key, r.result)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data?.notes.map((t) => (
          <div key={t} className="small warn-text">⚠ {t}</div>
        ))}
        <div className="modal-foot">
          {n > 0 && <button className="btn" onClick={() => props.onPicks({})}>Undo all picks</button>}
          <button className="btn primary" onClick={props.onClose}>Done{n ? ` (${n} picked)` : ""}</button>
        </div>
      </div>
    </div>,
  );
}
