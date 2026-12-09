import { useEffect, useState } from "react";
import { attunedFor, useAttunements } from "../attune";
import { api, inHub } from "../api";
import { buildInputs, factsFor, styleLabel } from "../pages/Presets";
import type { FilamentPresetRow, PresetSpec, ResolvedReagent, SlicerInfo, StashFilament, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";
import { showWhen } from "../time";

const SHORT: Record<FilamentPresetRow["state"], { label: string; cls: string }> = {
  new: { label: "Not cast", cls: "" },
  current: { label: "Up to date", cls: "here" },
  outdated: { label: "Needs update", cls: "warn" },
  edited: { label: "Changed in slicer", cls: "warn" },
  foreign: { label: "Name taken", cls: "warn" },
  none: { label: "No base", cls: "warn" },
};

interface Pair { slicer: string; printer: string; saved: StoredRecord<PresetSpec>[] }

/**
 * A filament's tuned presets: for each slicer and printer, which one is the
 * default (what a project uses), its style, and whether it's in the slicer.
 */
export default function FilamentPresets(props: { item: ResolvedReagent; stash?: StashFilament }) {
  const ws = useWorkshop();
  const id = props.item.id;
  const [pairs, setPairs] = useState<Pair[] | null>(null);
  const [slicers, setSlicers] = useState<SlicerInfo[]>([]);
  const [state, setState] = useState<Record<string, FilamentPresetRow["state"]>>({});
  useEffect(() => {
    if (inHub) return;
    Promise.all([api.listRecords<PresetSpec>("preset"), api.slicerList()]).then(([r, sl]) => {
      setSlicers(sl);
      const mine = r.records.filter((x) => x.record.reagent_id === id && x.record.slicer && x.record.printer);
      const m = new Map<string, Pair>();
      for (const t of mine) {
        const k = `${t.record.slicer}|${t.record.printer}`;
        const p = m.get(k) ?? { slicer: t.record.slicer!, printer: t.record.printer!, saved: [] };
        p.saved.push(t);
        m.set(k, p);
      }
      setPairs([...m.values()].sort((a, b) => `${a.slicer} ${a.printer}`.localeCompare(`${b.slicer} ${b.printer}`)));
    }).catch(() => setPairs([]));
  }, [id]);
  const attunements = useAttunements();
  const facts = factsFor(props.item, props.stash, ws.spools.map((s) => s.record).filter((s) => s.reagent_id === id));
  const defaultOf = (p: Pair) => {
    const all = buildInputs(id, facts, p.saved, attunedFor(attunements, id, p.printer, ws.companions.map((c) => c.record), new Map((ws.catalog?.printers ?? []).map((x) => [x.id, x]))));
    return all.find((i) => i.saved?.record.default) ?? all.find((i) => !i.variant) ?? all[0];
  };
  const factsKey = JSON.stringify(facts);
  useEffect(() => {
    if (!pairs?.length) return;
    let live = true;
    for (const p of pairs) {
      const d = defaultOf(p);
      if (!d) continue;
      const { saved: _s, ...input } = d;
      api.slicerAccounts(p.slicer)
        .then((a) => api.filamentPresets(p.slicer, a[0]?.folder ?? "default", p.printer, [input]))
        .then((rows) => { if (live && rows[0]) setState((s) => ({ ...s, [`${p.slicer}|${p.printer}`]: rows[0].state })); })
        .catch(() => {});
    }
    return () => { live = false; };
  }, [pairs, factsKey, JSON.stringify(attunements.map((a) => a.version))]);

  if (inHub || pairs === null) return null;
  const name = (sid: string) => slicers.find((s) => s.id === sid)?.name ?? sid;
  const open = (p: Pair, variant: string) => ws.go("presets", `bench:${JSON.stringify({ reagentId: id, slicer: p.slicer, printer: p.printer, variant })}`);
  return (
    <div className="filament-presets" style={{ marginBottom: 14 }}>
      <h3>Slicer presets</h3>
      {!pairs.length ? (
        <div className="small muted">
          None tuned yet. When cast, SpoolBook builds one from the slicer's base and this filament's data.{" "}
          <button className="linkish small" onClick={() => ws.go("presets")}>Tune it in Print setup</button>
        </div>
      ) : (
        <table className="editor-table small">
          <thead>
            <tr><th>Slicer</th><th>Printer</th><th>Default</th><th>In the slicer</th><th /></tr>
          </thead>
          <tbody>
            {pairs.map((p) => {
              const d = defaultOf(p);
              const st = state[`${p.slicer}|${p.printer}`];
              const last = p.saved.flatMap((t) => t.record.history ?? []).map((h) => h.at).sort().pop();
              return (
                <tr key={`${p.slicer}|${p.printer}`}>
                  <td>{name(p.slicer)}</td>
                  <td>{p.printer}</td>
                  <td>
                    ★ {d?.variant || "Main"}
                    {d?.style && d.style !== "balanced" && d.variant !== styleLabel(d.style) ? <span className="muted"> · {styleLabel(d.style)}</span> : null}
                    {p.saved.length > 1 && <span className="muted"> · {p.saved.length} saved</span>}
                    {last && <div className="muted">changed {showWhen(last)}</div>}
                  </td>
                  <td>{st ? <span className={`tag ${SHORT[st].cls}`}>{SHORT[st].label}</span> : <span className="muted">…</span>}</td>
                  <td><button className="btn" onClick={() => open(p, d?.variant ?? "")}>Open</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
