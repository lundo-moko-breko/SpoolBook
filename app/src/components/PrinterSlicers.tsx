import { useEffect, useMemo, useState } from "react";
import { api, inHub } from "../api";
import { attunedFor, useAttunements } from "../attune";
import { buildInputs, factsFor } from "../pages/Presets";
import { feedSlots, isAt, slotLabel, spoolColor } from "../spools";
import type { Companion, FilamentIn, PresetSpec, SlicerInfo, SpoolRecord, StandardPreset, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";
import { guessPrinter } from "../printerPreset";
import { pickConnection } from "../slicerConnection";
import { portal } from "./portal";
import Spool from "./Spool";
import CloseX from "./CloseX";

/** The slicers found on this computer, loaded once and shared. */
let cache: SlicerInfo[] | null = null;
const waiting: ((l: SlicerInfo[]) => void)[] = [];
let loading = false;
export function useSlicers(): SlicerInfo[] {
  const [list, setList] = useState<SlicerInfo[]>(cache ?? []);
  useEffect(() => {
    if (cache) return;
    waiting.push(setList);
    if (!loading) {
      loading = true;
      api.slicerList()
        .then((l) => { cache = l; waiting.splice(0).forEach((f) => f(l)); })
        .catch(() => { waiting.splice(0).forEach((f) => f([])); })
        .finally(() => { loading = false; });
    }
  }, []);
  return list;
}

/** Slicers that have a Calibration menu with Orca's tests (the Orca family). */
export const hasCalibrationMenu = (s?: SlicerInfo) => s?.family === "orca";

/**
 * The slicers that can print to this printer, the preferred one first.
 * Unset means every slicer found on this computer can.
 */
export function slicersFor(c: Companion | undefined, list: SlicerInfo[]): SlicerInfo[] {
  const found = list.filter((s) => s.path && !s.missing);
  const off = new Set(c?.slicers?.off ?? []);
  const ok = found.filter((s) => !off.has(s.id));
  const pref = c?.slicers?.preferred;
  return [...ok.filter((s) => s.id === pref), ...ok.filter((s) => s.id !== pref)];
}

/** Printer page: which slicer you use for this printer, and which ones can print to it. */
export default function PrinterSlicersCard(props: { rec: StoredRecord<Companion>; onSaved: (saved: StoredRecord<Companion>) => void }) {
  const list = useSlicers();
  const c = props.rec.record;
  const found = list.filter((s) => s.path && !s.missing);
  const off = new Set(c.slicers?.off ?? []);
  const preferred = slicersFor(c, list)[0]?.id;
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const pref = found.find((s) => s.id === preferred);
  const save = async (next: { preferred?: string; off?: string[] }) => {
    setError("");
    const slicers = { ...(c.slicers ?? {}), ...next };
    if (!slicers.off?.length) delete slicers.off;
    if (!slicers.preferred) delete slicers.preferred;
    try {
      const updated = { ...c, slicers } as Companion;
      const saved = await api.saveRecord("companion", updated, props.rec.path, props.rec.version);
      props.onSaved({ path: saved.path, version: saved.version, record: updated });
    } catch (e) {
      setError(String(e).replace(/^\w*Error: /, ""));
    }
  };
  return (
    <div className="card">
      <h3>Slicers</h3>
      {!found.length && <div className="muted small">No slicers found on this computer. Point to them in Settings › Slicers.</div>}
      {found.length > 0 && (
        <>
          <div className="muted small" style={{ marginBottom: 6 }}>
            The one you use for this printer opens first for calibration tests and new projects. Untick any that can't print to it.
          </div>
          <table className="printer-list kv-table">
            <tbody>
              {found.map((s) => {
                const can = !off.has(s.id);
                return (
                  <tr key={s.id}>
                    <td>
                      <label className="check small">
                        <input
                          type="checkbox"
                          checked={can}
                          onChange={(e) => {
                            const o = new Set(off);
                            if (e.target.checked) o.delete(s.id);
                            else o.add(s.id);
                            save({ off: [...o].sort(), preferred: !e.target.checked && c.slicers?.preferred === s.id ? undefined : c.slicers?.preferred });
                          }}
                        />{" "}
                        <b>{s.name}</b>
                      </label>
                    </td>
                    <td className="small">
                      {can ? (
                        preferred === s.id ? (
                          <span className="proof tested">Preferred</span>
                        ) : (
                          <button className="linkish small" onClick={() => save({ preferred: s.id })}>Make preferred</button>
                        )
                      ) : (
                        <span className="muted">Can't print to it</span>
                      )}
                    </td>
                    <td className="small muted">{hasCalibrationMenu(s) ? "Has calibration tests" : "No calibration tests"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
      {pref && !inHub && (
        <div className="actions" style={{ marginTop: 8, justifyContent: "flex-start" }}>
          <button className="btn" onClick={() => api.slicerOpen(pref.id).catch((e) => setError(String(e)))}>Open {pref.name}</button>
          <button className="btn primary" onClick={() => setStarting(true)}>New project with tuned settings…</button>
        </div>
      )}
      {error && <div className="notice">{error}</div>}
      {starting && <StarterDialog companion={c} onClose={() => setStarting(false)} />}
    </div>
  );
}

/** The printer preset in a slicer for one of your printers: names its model, with the nozzle size if it can. */
/**
 * The printer preset, quality and filament presets to build a project from
 * in one slicer, for one of your printers: guessed, and changeable.
 */
export function usePresetPick(c: Companion | undefined, slicer: SlicerInfo | undefined, nozzle: number) {
  const ws = useWorkshop();
  const attunements = useAttunements();
  const [printers, setPrinters] = useState<string[]>([]);
  const [printer, setPrinter] = useState("");
  const [processes, setProcesses] = useState<StandardPreset[]>([]);
  const [process, setProcess] = useState("");
  const [account, setAccount] = useState("default");
  const [tuned, setTuned] = useState<StoredRecord<PresetSpec>[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    api.listRecords<PresetSpec>("preset").then((r) => setTuned(r.records.filter((x) => !!x.record.reagent_id))).catch(() => {});
  }, []);
  useEffect(() => {
    if (!slicer || slicer.family !== "orca" || !c) return;
    setError("");
    api.slicerAccounts(slicer.id).then((a) => setAccount(a[0]?.folder ?? "default")).catch(() => {});
    Promise.all([api.slicerStandards(slicer.id, "machine"), api.slicerStandards(slicer.id, "process")])
      .then(([m, p]) => {
        const names = m.presets.map((x) => x.name);
        setPrinters(names);
        setPrinter(guessPrinter(names, c, nozzle));
        setProcesses(p.presets);
      })
      .catch((e) => setError(String(e)));
  }, [slicer?.id, c?.id, nozzle]);
  const forPrinter = processes.filter((p) => !p.printers.length || p.printers.includes(printer));
  useEffect(() => {
    const std = forPrinter.find((p) => p.quality === "standard" && p.layer_height === 0.2) ?? forPrinter.find((p) => /standard/i.test(p.name)) ?? forPrinter[0];
    setProcess(std?.name ?? "");
  }, [printer, processes.length]);
  /** A filament as the preset views build it: its saved default preset, data, style and calibration. */
  const inputFor = (reagentId: string): FilamentIn | null => {
    const r = ws.reagentById.get(reagentId);
    if (!r || !c) return null;
    const st = ws.stash.find((x) => x.record.reagent_id === reagentId)?.record;
    const facts = factsFor(r, st, ws.spools.map((x) => x.record).filter((x) => x.reagent_id === reagentId));
    const saved = tuned.filter((t) => t.record.reagent_id === reagentId && t.record.slicer === slicer?.id && t.record.printer === printer);
    const attuned = attunedFor(attunements, reagentId, printer, [c], new Map((ws.catalog?.printers ?? []).map((p) => [p.id, p])));
    const all = buildInputs(reagentId, facts, saved, attuned);
    const pick = all.find((i) => i.saved?.record.default) ?? all.find((i) => !i.variant) ?? all[0];
    if (!pick) return null;
    const { saved: _s, ...input } = pick;
    void _s;
    return input;
  };
  return { printers, printer, setPrinter, forPrinter, process, setProcess, account, error, inputFor };
}

/** Pickers for the printer preset and quality. */
export function PresetPickFields(props: { pick: ReturnType<typeof usePresetPick> }) {
  const p = props.pick;
  return (
    <>
      <label className="field">
        Printer preset
        <select value={p.printer} onChange={(e) => p.setPrinter(e.target.value)}>
          {!p.printer && <option value="">Pick one…</option>}
          {p.printers.map((n) => <option key={n}>{n}</option>)}
        </select>
      </label>
      <label className="field">
        Quality
        <select value={p.process} onChange={(e) => p.setProcess(e.target.value)}>
          {p.forPrinter.map((x) => <option key={x.name}>{x.name}</option>)}
        </select>
      </label>
    </>
  );
}

/**
 * New project with tuned settings: opens the slicer with an empty plate set
 * to this printer, a quality, and the presets for the spools loaded in it, in
 * slot order, with their colors.
 */
export function StarterDialog(props: { companion: Companion; onClose: () => void }) {
  const ws = useWorkshop();
  const c = props.companion;
  const slicers = slicersFor(c, useSlicers()).filter((s) => s.family === "orca");
  const [slicerId, setSlicerId] = useState("");
  const slicer = slicers.find((s) => s.id === slicerId) ?? slicers[0];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const nozzle = (() => {
    const id = c.installed?.nozzles?.[0];
    return c.gear?.find((g) => g.id === id)?.size ?? 0.4;
  })();
  const pick = usePresetPick(c, slicer, nozzle);
  const { printers, printer, process, account } = pick;

  // The loaded spools, in slot order.
  const loaded = useMemo(
    () =>
      feedSlots(c)
        .map(({ feed, slot }) => ({ feed, slot, s: ws.spools.find((x) => !x.record.emptied && isAt(x.record, c, feed.id, slot))?.record }))
        .filter((x): x is { feed: typeof x.feed; slot: number; s: SpoolRecord } => !!x.s),
    [c, ws.spools],
  );
  const open = async () => {
    if (!slicer || !printer || !process) return;
    setBusy(true);
    setError("");
    try {
      const slots = loaded
        .map(({ s }) => ({ filament: pick.inputFor(s.reagent_id), color: spoolColor(ws.stash, s).hex ?? "#808080" }))
        .filter((x): x is { filament: FilamentIn; color: string } => !!x.filament);
      // The printer as set up in the slicer with its connection, when there's one for this printer.
      const rows = await api.slicerConnections(slicer.id, account, printer).catch(() => []);
      const res = await api.slicerOpenProject(slicer.id, account, printer, process, slots, c.nickname, undefined, undefined, undefined, undefined, undefined, pickConnection(c, slicer.id, rows).name);
      setDone(`Opened in ${slicer.name}.${res.skipped.length ? ` Left out (nothing to build their preset on): ${res.skipped.join(", ")}.` : ""}`);
    } catch (e) {
      setError(String(e).replace(/^\w*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 640 }}>
        <CloseX />
        <h2>New project for {c.nickname}</h2>
        <div className="muted small" style={{ marginBottom: 8 }}>
          Opens the slicer with an empty plate, set to this printer, a quality, and the filaments loaded in it, each with your tuned settings and calibration.
          Your slicer's own settings aren't changed.
        </div>
        {!slicers.length && <div className="notice small">No Orca-family slicer that prints to {c.nickname} was found on this computer.</div>}
        {slicers.length > 0 && (
          <div className="form-grid">
            <label className="field">
              Slicer
              <select value={slicer?.id ?? ""} onChange={(e) => setSlicerId(e.target.value)}>
                {slicers.map((s, i) => <option key={s.id} value={s.id}>{s.name}{i === 0 && c.slicers?.preferred === s.id ? " (preferred)" : ""}</option>)}
              </select>
            </label>
            <PresetPickFields pick={pick} />
          </div>
        )}
        {slicer && printers.length > 0 && !printer && (
          <div className="notice small">
            {slicer.name} has no printer preset for the {c.model}. Pick one above, or if {slicer.name} can't print to this printer, untick it under Slicers.
          </div>
        )}
        <div className="section-title">Filaments, in slot order</div>
        {!loaded.length && <div className="muted small">Nothing is loaded in {c.nickname}. The project starts with a generic PLA.</div>}
        {loaded.map(({ feed, slot, s }) => {
          const r = ws.reagentById.get(s.reagent_id)?.reagent;
          return (
            <div key={s.id} className="owned-row">
              <span className="muted small" style={{ minWidth: 60 }}>{slotLabel(c, feed.id, slot) || `Slot ${slot}`}</span>
              <Spool color={spoolColor(ws.stash, s)} size={24} traits={r?.traits} />
              <span><b>{r ? `${r.brand} ${r.name}` : s.reagent_id}</b> {s.color}</span>
            </div>
          );
        })}
        {done && <div className="notice small">{done}</div>}
        {(error || pick.error) && <div className="notice">{error || pick.error}</div>}
        <div className="modal-foot">
          <button className="btn" onClick={props.onClose}>{done ? "Done" : "Cancel"}</button>
          <button className="btn primary" disabled={busy || !slicer || !printer || !process} onClick={open}>{busy ? "Opening…" : `Open in ${slicer?.name ?? "slicer"}`}</button>
        </div>
      </div>
    </div>,
  );
}
