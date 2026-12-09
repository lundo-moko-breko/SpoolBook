import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { AddedPreset, AddedRef, InOutDone } from "../types";

const errText = (e: unknown) => String(e).replace(/^Error: /, "");
const STATE: Record<AddedPreset["state"], { label: string; cls: string }> = {
  same: { label: "In the slicer", cls: "good" },
  changed: { label: "Changed in the slicer", cls: "warn" },
  missing: { label: "Gone from the slicer", cls: "muted" },
  out: { label: "Taken out", cls: "muted" },
};
const KIND: Record<string, string> = { filament: "Filaments", process: "Processes", machine: "Printers" };
const refOf = (p: AddedPreset): AddedRef => ({ slicer: p.slicer, account: p.account, kind: p.kind, file: p.file });
const idOf = (p: AddedPreset) => `${p.slicer}|${p.account}|${p.file}`;

/**
 * Slicers › Added by SpoolBook (Presets stage 5): every "SB ·" preset
 * SpoolBook put in a slicer, where it stands, and Take out / Put back to keep
 * slicer lists short. Only presets SpoolBook added are touched; a backup of
 * the slicer's folder is made first.
 */
export default function SlicerAdded() {
  const [list, setList] = useState<AddedPreset[] | null>(null);
  const [on, setOn] = useState<Set<string>>(new Set());
  const [changedToo, setChangedToo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = () => api.slicerAdded().then(setList).catch((e) => setError(errText(e)));
  useEffect(() => {
    load();
  }, []);

  const groups = useMemo(() => {
    const m = new Map<string, AddedPreset[]>();
    for (const p of list ?? []) m.set(p.slicer_name, [...(m.get(p.slicer_name) ?? []), p]);
    return [...m.entries()];
  }, [list]);
  const picked = (list ?? []).filter((p) => on.has(idOf(p)));
  const pickedIn = picked.filter((p) => p.state !== "out");
  const pickedOut = picked.filter((p) => p.state === "out");
  const allOut = (list ?? []).filter((p) => p.state === "out");

  const say = (verb: string, d: InOutDone) => {
    const bits = [`${verb} ${d.done} preset${d.done === 1 ? "" : "s"}.`];
    if (d.running.length) bits.push(`Restart ${d.running.join(" and ")} to see it: slicers read presets when they start.`);
    if (d.skipped.length) bits.push(`Left alone: ${d.skipped.slice(0, 6).join(", ")}${d.skipped.length > 6 ? ` and ${d.skipped.length - 6} more` : ""}.`);
    if (d.backups.length) bits.push("A backup of the slicer's folder was made first.");
    setNotice(bits.join(" "));
  };
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await f();
      setOn(new Set());
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const takeOut = (ps: AddedPreset[]) => run(async () => say("Took out", await api.slicerTakeOut(ps.map(refOf), changedToo)));
  const putBack = (ps: AddedPreset[]) => run(async () => say("Put back", await api.slicerPutBack(ps.map(refOf))));
  const toggle = (p: AddedPreset, v: boolean) => {
    const n = new Set(on);
    if (v) n.add(idOf(p));
    else n.delete(idOf(p));
    setOn(n);
  };

  return (
    <div className="added">
      <p className="small muted" style={{ marginTop: 0 }}>
        Every preset SpoolBook put in a slicer ("SB · …"). Take some out to keep the slicer's lists short, and put them back any time. Only presets SpoolBook added are ever touched, and a backup of the slicer's folder is made first. To add more, Cast from the Filaments or Enchantments tab, or tick <b>Also add these presets</b> on Print.
      </p>
      {error && <div className="notice error">{error}</div>}
      {notice && <div className="notice">{notice}</div>}
      <div className="actions" style={{ marginBottom: 10, flexWrap: "wrap" }}>
        <button className="btn" disabled={busy || !pickedIn.length} onClick={() => takeOut(pickedIn)}>Take out{pickedIn.length ? ` (${pickedIn.length})` : ""}</button>
        <button className="btn" disabled={busy || !pickedOut.length} onClick={() => putBack(pickedOut)}>Put back{pickedOut.length ? ` (${pickedOut.length})` : ""}</button>
        <button className="btn" disabled={busy || !allOut.length} onClick={() => putBack(allOut)}>Put all back ({allOut.length})</button>
        <label className="check small">
          <input type="checkbox" checked={changedToo} onChange={(e) => setChangedToo(e.target.checked)} />
          <span>Also take out ones changed in the slicer</span>
        </label>
      </div>
      {list && !list.length && <div className="small muted">SpoolBook hasn't added any presets to a slicer on this computer yet.</div>}
      {!list && !error && <div className="small muted">Looking…</div>}
      {groups.map(([slicer, ps]) => {
        const kinds = [...new Set(ps.map((p) => p.kind))];
        const inNow = ps.filter((p) => p.state === "same" || p.state === "changed");
        return (
          <section key={slicer} className="card added-slicer">
            <div className="added-head">
              <h3 style={{ margin: 0 }}>{slicer}</h3>
              <span className="small muted">{inNow.length} in the slicer · {ps.filter((p) => p.state === "out").length} taken out</span>
              <span style={{ flex: 1 }} />
              <button className="btn small" disabled={busy || !inNow.length} onClick={() => takeOut(inNow)}>Take out all</button>
            </div>
            {kinds.map((k) => (
              <div key={k} className="added-kind">
                <div className="small muted">{KIND[k] ?? k}</div>
                {ps.filter((p) => p.kind === k).map((p) => (
                  <label key={idOf(p)} className={`added-row st-${p.state}`}>
                    <input type="checkbox" checked={on.has(idOf(p))} disabled={busy || p.state === "missing"} onChange={(e) => toggle(p, e.target.checked)} />
                    <span className="added-name">{p.name.replace(/^SB · /, "")}</span>
                    <span className={`small ${STATE[p.state].cls}`}>{STATE[p.state].label}</span>
                  </label>
                ))}
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}
