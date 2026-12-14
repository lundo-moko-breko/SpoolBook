// Quick sync: casts the current best filament preset for every spool loaded
// in one printer into each slicer set up for it. The same Cast as the
// Presets page (your tuned default, Attunement, else built on the maker's
// preset), with its backups and its rule of leaving presets you changed in
// the slicer alone. It never touches printer presets.

import { useEffect, useState } from "react";
import { api } from "../api";
import { attunedFor, useAttunements } from "../attune";
import { buildInputs, castKeepsColor, factsFor } from "../pages/Presets";
import { guessPrinter } from "../printerPreset";
import type { Companion, FilamentIn, PresetSpec, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";
import { slicersFor, useSlicers } from "./PrinterSlicers";

const errText = (e: unknown) => String(e).replace(/^\w*Error: /, "");

export default function QuickCast(props: { printer: Companion }) {
  const c = props.printer;
  const ws = useWorkshop();
  const allSlicers = useSlicers();
  const attunements = useAttunements();
  const [tuned, setTuned] = useState<StoredRecord<PresetSpec>[]>([]);
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    api.listRecords<PresetSpec>("preset").then((r) => setTuned(r.records.filter((x) => !!x.record.reagent_id))).catch(() => {});
  }, []);

  const loaded = ws.spools.map((s) => s.record).filter((s) => !s.emptied && s.location?.companion === c.id);
  const reagents = [...new Set(loaded.map((s) => s.reagent_id))];
  const slicers = slicersFor(c, allSlicers);
  const nozzle = c.gear?.find((g) => g.id === c.installed?.nozzles?.[0])?.size ?? 0.4;

  /** The filament's default preset for this slicer and printer preset: your starred one, else Balanced. */
  const inputFor = (reagentId: string, slicer: string, printer: string): FilamentIn | null => {
    const r = ws.reagentById.get(reagentId);
    if (!r) return null;
    const st = ws.stash.find((x) => x.record.reagent_id === reagentId)?.record;
    const facts = factsFor(r, st, ws.spools.map((x) => x.record).filter((x) => x.reagent_id === reagentId));
    const saved = tuned.filter((t) => t.record.reagent_id === reagentId && t.record.slicer === slicer && t.record.printer === printer);
    const attuned = attunedFor(attunements, reagentId, printer, [c], new Map((ws.catalog?.printers ?? []).map((p) => [p.id, p])));
    const all = buildInputs(reagentId, facts, saved, attuned);
    const pick = all.find((i) => i.saved?.record.default) ?? all.find((i) => !i.variant) ?? all[0];
    if (!pick) return null;
    const { saved: _s, ...input } = pick;
    void _s;
    return { ...input, ...(castKeepsColor() ? { keep_color: true } : {}) };
  };

  const run = async () => {
    setBusy(true);
    setLines([]);
    const out: string[] = [];
    for (const s of slicers) {
      try {
        const [accounts, machines] = await Promise.all([api.slicerAccounts(s.id), api.slicerStandards(s.id, "machine")]);
        const pp = guessPrinter(machines.presets.map((x) => x.name), c, nozzle);
        if (!pp) {
          out.push(`${s.name}: no printer preset for the ${c.model}, so nothing was cast.`);
          continue;
        }
        const inputs = reagents.map((id) => inputFor(id, s.id, pp)).filter((x): x is FilamentIn => !!x);
        if (!inputs.length) continue;
        const r = await api.filamentPresetsCast(s.id, accounts[0]?.folder ?? "default", pp, inputs);
        const current = inputs.length - r.cast - r.skipped.length;
        const bits = [r.cast ? `cast ${r.cast}` : "", current > 0 ? `${current} already up to date` : "", r.skipped.length ? `skipped ${r.skipped.join(", ")} (nothing to build on, or changed in ${s.name})` : ""].filter(Boolean);
        out.push(`${s.name}: ${bits.join("; ") || "nothing to do"}.${r.running && r.cast ? ` Restart ${s.name} to see them.` : ""}`);
      } catch (e) {
        out.push(`${s.name}: ${errText(e)}`);
      }
    }
    setLines(out.length ? out : ["No slicer is set up for this printer."]);
    setBusy(false);
  };

  return (
    <div className="quick-cast">
      <div className="quick-cast-row">
        <button className="btn small-btn" disabled={busy || !reagents.length || !slicers.length} onClick={run} title="Your default preset for each loaded filament (with its Attunement), built on the maker's, into each slicer set up for this printer. Printer presets aren't touched.">
          {busy ? "Casting…" : "Cast for loaded filaments"}
        </button>
        <span className="small muted">
          {reagents.length
            ? `Puts your preset for the ${reagents.length === 1 ? "filament" : `${reagents.length} filaments`} loaded here into ${slicers.map((s) => s.name).join(", ") || "no slicer yet"}.`
            : "Nothing is loaded here yet."}
        </span>
      </div>
      {lines.map((l) => <div key={l} className="small">{l}</div>)}
    </div>
  );
}
