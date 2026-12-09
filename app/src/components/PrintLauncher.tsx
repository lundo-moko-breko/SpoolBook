import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { attunedFor, useAttunements } from "../attune";
import { buildInputs, castKeepsColor, factsFor } from "../pages/Presets";
import { guessPrinter } from "../printerPreset";
import { clashes, comboList, enchantValues, layerName, loadRecipeSettings, recipeList } from "../recipes";
import { feedsOf, isAt, slotActive, slotLabel, spoolColor, spoolNo, switchManual } from "../spools";
import type { Companion, Feed, FilamentIn, PresetSpec, Recipe, RecipeCombo, RecipeSettings, SlicerInfo, SpoolRecord, StandardPreset, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";
import { slicersFor, useSlicers } from "./PrinterSlicers";
import Spool from "./Spool";

/** What you plan for one slot: a spool, a filament (no spool picked), or nothing. Unset = what's loaded. */
type SlotPlan = { spool: string } | { reagent: string; color: string } | { empty: true };

/** Per printer, on this computer: the last process, recipes, slots and manual feeds planned. */
interface PrintPlan {
  process?: string;
  recipes?: string[];
  /** The recipe from the Enchantments lab this plan started from, and its main material. */
  combo?: string;
  material?: string;
  /** The recipe's layer height when this printer has no process at it: set over the picked process. */
  layer?: number;
  slots?: Record<string, SlotPlan>;
  /** Manual feeds you plan to use without switching the printer over yet. */
  manual?: string[];
}

const PRINTER_KEY = "spoolbook.print.printer";
const planKey = (id: string) => `spoolbook.print.plan.${id}`;
function lsGet<T>(k: string, d: T): T {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : d;
  } catch {
    return d;
  }
}
function lsSet(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* not remembered */
  }
}
const errText = (e: unknown) => String(e).replace(/^\w*Error: /, "");
const slotKey = (f: Feed, slot: number) => `${f.id}#${slot}`;

/**
 * Print (the Presets page's first tab): pick a printer, a process and what's
 * in each slot, then open a ready project in a slicer. Nothing is cast for
 * good unless you ask.
 */
export default function PrintLauncher() {
  const ws = useWorkshop();
  const attunements = useAttunements();
  const allSlicers = useSlicers();
  const printers = ws.companions;
  const [cid, setCidRaw] = useState(() => lsGet<string>(PRINTER_KEY, ""));
  const rec = printers.find((p) => p.record.id === cid) ?? printers[0];
  const c = rec?.record;
  const setCid = (id: string) => {
    setCidRaw(id);
    lsSet(PRINTER_KEY, id);
  };
  const [plan, setPlanRaw] = useState<PrintPlan>({});
  useEffect(() => {
    if (c) setPlanRaw(lsGet<PrintPlan>(planKey(c.id), {}));
  }, [c?.id]);
  const setPlan = (p: PrintPlan) => {
    setPlanRaw(p);
    if (c) lsSet(planKey(c.id), p);
  };

  const slicers = slicersFor(c, allSlicers).filter((s) => s.family === "orca");
  const preferred = slicers[0];
  const nozzle = (() => {
    const id = c?.installed?.nozzles?.[0];
    return c?.gear?.find((g) => g.id === id)?.size ?? 0.4;
  })();

  // The preferred slicer's printer preset and processes, for the process list.
  const [printerPreset, setPrinterPreset] = useState("");
  const [processes, setProcesses] = useState<StandardPreset[]>([]);
  const [loadError, setLoadError] = useState("");
  useEffect(() => {
    if (!preferred || !c) return;
    setLoadError("");
    Promise.all([api.slicerStandards(preferred.id, "machine"), api.slicerStandards(preferred.id, "process")])
      .then(([m, p]) => {
        const pp = guessPrinter(m.presets.map((x) => x.name), c, nozzle);
        setPrinterPreset(pp);
        setProcesses(p.presets.filter((x) => !x.printers.length || x.printers.includes(pp)));
      })
      .catch((e) => setLoadError(errText(e)));
  }, [preferred?.id, c?.id, nozzle]);
  const standard = processes.find((p) => p.quality === "standard" && p.layer_height === 0.2) ?? processes.find((p) => /standard/i.test(p.name)) ?? processes[0];
  const process = processes.some((p) => p.name === plan.process) ? plan.process! : standard?.name ?? "";

  // Recipes from the Enchantments tab.
  const [recipeSettings, setRecipeSettings] = useState<StoredRecord<RecipeSettings> | undefined>();
  useEffect(() => {
    loadRecipeSettings().then(setRecipeSettings).catch(() => {});
  }, []);
  const recipes = recipeList(recipeSettings);
  const picked = (plan.recipes ?? []).map((id) => recipes.find((r) => r.id === id)).filter((r): r is Recipe => !!r);
  const combos = comboList(recipeSettings);
  const clashList = useMemo(() => clashes(picked, { material: plan.material, companions: c ? [ws.companions.find((x) => x.record.id === c.id)!].filter(Boolean) : [] }), [picked.map((r) => r.id).join(","), plan.material, c?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  /** A recipe from the lab: its enchantments, and the process at its layer height. */
  const useCombo = (rc: RecipeCombo) => {
    const layerOf = (p: StandardPreset) => (p.layer_height ?? Number.parseFloat(p.name)) || undefined;
    const at = rc.layer ? processes.filter((p) => Math.abs((layerOf(p) ?? 0) - rc.layer!) < 0.001) : [];
    const proc = at.find((p) => ["standard", "optimal", "balanced"].includes(p.quality ?? "")) ?? at[0];
    setPlan({ ...plan, combo: rc.id, material: rc.material, recipes: [...rc.enchantments], process: proc?.name ?? plan.process, layer: rc.layer && !proc ? rc.layer : undefined });
  };

  // Tuned presets, for each filament's default.
  const [tuned, setTuned] = useState<StoredRecord<PresetSpec>[]>([]);
  useEffect(() => {
    api.listRecords<PresetSpec>("preset").then((r) => setTuned(r.records.filter((x) => !!x.record.reagent_id))).catch(() => {});
  }, []);
  const inputFor = (reagentId: string, slicer: string, printer: string): FilamentIn | null => {
    const r = ws.reagentById.get(reagentId);
    if (!r || !c) return null;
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

  // Slots: what's loaded, what you plan, and whether each is feeding.
  const planned = useMemo<Companion | undefined>(() => (c ? { ...c, manual_in_use: [...new Set([...(c.manual_in_use ?? []), ...(plan.manual ?? [])])] } : undefined), [c, plan.manual]);
  const feeds = feedsOf(c);
  const spoolsLive = ws.spools.map((s) => s.record).filter((s) => !s.emptied);
  const loadedIn = (f: Feed, slot: number) => (c ? spoolsLive.find((s) => isAt(s, c, f.id, slot)) : undefined);
  /** What goes in a slot for this print: a spool, or a filament and color. */
  const contents = (f: Feed, slot: number): { spool?: SpoolRecord; reagent: string; color: string; hex?: string; planned: boolean } | null => {
    const p = plan.slots?.[slotKey(f, slot)];
    if (p && "empty" in p) return null;
    if (p && "spool" in p) {
      const s = spoolsLive.find((x) => x.id === p.spool);
      if (s) return { spool: s, reagent: s.reagent_id, color: s.color ?? "", hex: spoolColor(ws.stash, s).hex, planned: true };
    }
    if (p && "reagent" in p) {
      const oc = ws.stash.find((x) => x.record.reagent_id === p.reagent)?.record.colors.find((x) => x.name === p.color);
      return { reagent: p.reagent, color: p.color, hex: oc?.hex, planned: true };
    }
    const s = loadedIn(f, slot);
    return s ? { spool: s, reagent: s.reagent_id, color: s.color ?? "", hex: spoolColor(ws.stash, s).hex, planned: false } : null;
  };
  const rows = feeds.flatMap((f) => Array.from({ length: f.slots }, (_, i) => ({ f, slot: i + 1 })));
  const active = rows.filter(({ f, slot }) => planned && slotActive(planned, f, slot));
  const inProject = active.map((x) => ({ ...x, what: contents(x.f, x.slot) })).filter((x) => x.what);

  const [ask, setAsk] = useState<{ feed: Feed; key: string; value: SlotPlan } | null>(null);
  const setSlot = (f: Feed, slot: number, v: SlotPlan | null) => {
    const key = slotKey(f, slot);
    const slots = { ...(plan.slots ?? {}) };
    if (v) slots[key] = v;
    else delete slots[key];
    // A manual feed that isn't switched in: ask first.
    if (v && !("empty" in v) && f.manual && c && !(c.manual_in_use ?? []).includes(f.id) && !(plan.manual ?? []).includes(f.id)) {
      setAsk({ feed: f, key, value: v });
      return;
    }
    setPlan({ ...plan, slots });
  };
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [alsoCast, setAlsoCast] = useState(false);

  if (!printers.length)
    return <div className="notice">Add a printer first (My printers), then come back to start a print.</div>;
  if (!c || !rec) return null;

  const open = async (s: SlicerInfo) => {
    setBusy(s.id);
    setError("");
    setDone("");
    try {
      // This slicer's printer preset, process and preset folder.
      const [accounts, machines] = await Promise.all([api.slicerAccounts(s.id), api.slicerStandards(s.id, "machine")]);
      const account = accounts[0]?.folder ?? "default";
      const pp = s.id === preferred?.id ? printerPreset : guessPrinter(machines.presets.map((x) => x.name), c, nozzle);
      if (!pp) throw new Error(`${s.name} has no printer preset for the ${c.model}.`);
      let proc = process;
      if (s.id !== preferred?.id && preferred) {
        proc = (await api.standardPair(preferred.id, "process", process, s.id, pp)) ?? "";
        if (!proc) {
          const procs = (await api.slicerStandards(s.id, "process")).presets.filter((x) => !x.printers.length || x.printers.includes(pp));
          proc = (procs.find((x) => x.quality === "standard" && x.layer_height === 0.2) ?? procs[0])?.name ?? "";
        }
      }
      if (!proc) throw new Error(`${s.name} has no process preset for ${pp}.`);
      const slots = inProject
        .map(({ what }) => ({ filament: inputFor(what!.reagent, s.id, pp), color: what!.hex ?? "#808080" }))
        .filter((x): x is { filament: FilamentIn; color: string } => !!x.filament);
      const res = await api.slicerOpenProject(s.id, account, pp, proc, slots, c.nickname, [...(plan.layer ? [{ id: "layer", name: `${plan.layer} mm layers`, values: { layer_height: String(plan.layer) } }] : []), ...picked.map((r) => ({ id: r.id, name: r.name, values: enchantValues(r, plan.material, c.id) }))]);
      const bits = [`Opened in ${s.name} with ${proc}${picked.length ? ` + ${picked.map((r) => r.name).join(" + ")}` : ""}.`];
      if (res.skipped.length) bits.push(`Left out (nothing to build their preset on): ${res.skipped.join(", ")}.`);
      if (alsoCast && slots.length) {
        const cast = await api.filamentPresetsCast(s.id, account, pp, slots.map((x) => x.filament));
        bits.push(cast.cast ? `Added ${cast.cast} filament preset${cast.cast === 1 ? "" : "s"} to ${s.name}; manage them under Slicers.` : `The filament presets were already in ${s.name}.`);
      }
      setDone(bits.join(" "));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy("");
    }
  };

  const options = (
    <>
      <optgroup label="Spools">
        {spoolsLive
          .map((s) => {
            const r = ws.reagentById.get(s.reagent_id)?.reagent;
            return { s, label: `${r ? `${r.brand} ${r.name}` : s.reagent_id} ${s.color ?? ""} #${spoolNo(s)}` };
          })
          .sort((a, b) => a.label.localeCompare(b.label))
          .map(({ s, label }) => (
            <option key={s.id} value={`spool:${s.id}`}>
              {label}
            </option>
          ))}
      </optgroup>
      <optgroup label="Filaments you own (no spool picked)">
        {ws.stash.flatMap((st) => {
          const r = ws.reagentById.get(st.record.reagent_id)?.reagent;
          return st.record.colors.map((col) => (
            <option key={`${st.record.reagent_id}|${col.name}`} value={`fil:${st.record.reagent_id}|${col.name}`}>
              {r ? `${r.brand} ${r.name}` : st.record.reagent_id} {col.name}
            </option>
          ));
        })}
      </optgroup>
    </>
  );
  const valueOf = (f: Feed, slot: number) => {
    const p = plan.slots?.[slotKey(f, slot)];
    if (!p) return "";
    if ("empty" in p) return "empty";
    if ("spool" in p) return `spool:${p.spool}`;
    return `fil:${p.reagent}|${p.color}`;
  };
  const parse = (v: string): SlotPlan | null => {
    if (!v) return null;
    if (v === "empty") return { empty: true };
    if (v.startsWith("spool:")) return { spool: v.slice(6) };
    const [reagent, color] = v.slice(4).split("|");
    return { reagent, color: color ?? "" };
  };

  return (
    <div className="print-launch">
      <section className="print-step">
        <h3>1. Printer</h3>
        <div className="chips">
          {printers.map((p) => (
            <button key={p.record.id} className={`chip ${p.record.id === c.id ? "on" : ""}`} onClick={() => setCid(p.record.id)}>
              {p.record.nickname}
            </button>
          ))}
        </div>
      </section>

      <section className="print-step">
        <h3>2. Process</h3>
        {!preferred && <div className="notice small">No Orca-family slicer that prints to {c.nickname} was found. Check its Slicers card on the printer page.</div>}
        {preferred && (
          <>
            {!processes.length && !loadError && <div className="notice small">{preferred.name} has no process presets for {printerPreset || c.model}. Check the printer's Slicers card, or pick another printer.</div>}
            <label className="field">
              <span className="small muted">{preferred.name}'s own, for {printerPreset || c.model}</span>
              <select value={process} onChange={(e) => setPlan({ ...plan, process: e.target.value, combo: undefined, layer: undefined })}>
                {processes.map((p) => (
                  <option key={p.name}>{p.name}</option>
                ))}
              </select>
            </label>
            {plan.layer && <div className="small muted">{preferred.name} has no {plan.layer.toFixed(2)} mm process for this printer, so the project uses {process} with the layer height set to {plan.layer.toFixed(2)} mm.</div>}
            {combos.length > 0 && (
              <>
                <div className="small muted" style={{ margin: "8px 0 4px" }}>Or start from one of your recipes:</div>
                <div className="chips">
                  {combos.map((rc) => (
                    <button key={rc.id} className={`chip ${plan.combo === rc.id ? "on" : ""}`} title={`${layerName(rc.layer)}${rc.material ? ` · for ${rc.material}` : ""}`} onClick={() => useCombo(rc)}>
                      {rc.name}
                    </button>
                  ))}
                </div>
              </>
            )}
            {recipes.length > 0 && (
              <>
                <div className="small muted" style={{ margin: "8px 0 4px" }}>Add enchantments (from the Enchantments tab), applied in the order you pick them:</div>
                <div className="chips">
                  {recipes.map((r) => {
                    const on = (plan.recipes ?? []).includes(r.id);
                    return (
                      <button key={r.id} className={`chip ${on ? "on" : ""}`} title={r.about} onClick={() => setPlan({ ...plan, combo: undefined, recipes: on ? (plan.recipes ?? []).filter((x) => x !== r.id) : [...(plan.recipes ?? []), r.id] })}>
                        {r.name}
                      </button>
                    );
                  })}
                </div>
                {clashList.map((w) => (
                  <div key={w.text} className={`small ${w.level === "block" ? "notice error" : "warn-text"}`}>
                    {w.level === "block" ? "Can't go together: " : "⚠ "}{w.text}
                  </div>
                ))}
              </>
            )}
          </>
        )}
      </section>

      <section className="print-step">
        <h3>3. Filaments</h3>
        <div className="small muted" style={{ marginBottom: 6 }}>From what's loaded, each with its default preset. Change any slot to what you plan to load.</div>
        {feeds.map((f) => {
          const on = planned ? Array.from({ length: f.slots }, (_, i) => slotActive(planned, f, i + 1)).some(Boolean) : true;
          const switched = (c.manual_in_use ?? []).includes(f.id);
          const planning = (plan.manual ?? []).includes(f.id);
          return (
            <div key={f.id} className={`print-feed ${on ? "" : "paused"}`}>
              <div className="print-feed-head">
                <b>{f.name}</b>
                {f.manual && (switched ? <span className="small"> · switched in</span> : planning ? <span className="small"> · planned, not switched yet</span> : <span className="small muted"> · not in use</span>)}
                {!on && !f.manual && <span className="small muted"> · paused while a spool holder is in use</span>}
                {f.manual && planning && !switched && (
                  <button className="btn small" onClick={() => setPlan({ ...plan, manual: (plan.manual ?? []).filter((x) => x !== f.id) })}>
                    Don't use
                  </button>
                )}
                {f.manual && switched && (
                  <button className="btn small" onClick={() => switchManual(rec, f, false).then(ws.reload).catch((e) => setError(errText(e)))}>
                    Switch back
                  </button>
                )}
              </div>
              {Array.from({ length: f.slots }, (_, i) => i + 1).map((slot) => {
                const what = contents(f, slot);
                const r = what ? ws.reagentById.get(what.reagent)?.reagent : undefined;
                const loaded = loadedIn(f, slot);
                return (
                  <div key={slot} className={`print-slot ${planned && slotActive(planned, f, slot) ? "" : "off"}`}>
                    <span className="small muted print-slot-label">{slotLabel(c, f.id, slot) || `Slot ${slot}`}</span>
                    {what ? <Spool color={{ name: what.color, hex: what.hex }} size={24} traits={r?.traits} /> : <span className="print-slot-empty" />}
                    <span className="print-slot-name">
                      {what ? (
                        <>
                          <b>{r ? `${r.brand} ${r.name}` : what.reagent}</b> {what.color}
                          {what.spool && <span className="small muted"> #{spoolNo(what.spool)}</span>}
                          {what.planned && <span className="small"> · planned</span>}
                        </>
                      ) : (
                        <span className="muted">Empty</span>
                      )}
                    </span>
                    <select aria-label="Change what's in this slot" value={valueOf(f, slot)} onChange={(e) => setSlot(f, slot, parse(e.target.value))}>
                      <option value="">{loaded ? "What's loaded" : "Empty (nothing loaded)"}</option>
                      {loaded && <option value="empty">Leave empty</option>}
                      {options}
                    </select>
                  </div>
                );
              })}
              {ask?.feed.id === f.id && (
                <div className="notice print-ask">
                  <b>Switch {c.nickname} to the {f.name}?</b>
                  <div className="small">While it's in use, the other feeds on its nozzle pause.</div>
                  <div className="actions" style={{ marginTop: 6 }}>
                    <button
                      className="btn primary"
                      onClick={async () => {
                        const slots = { ...(plan.slots ?? {}), [ask.key]: ask.value };
                        setPlan({ ...plan, slots });
                        setAsk(null);
                        try {
                          await switchManual(rec, f, true);
                          await ws.reload();
                        } catch (e) {
                          setError(errText(e));
                        }
                      }}
                    >
                      Switch now
                    </button>
                    <button
                      className="btn"
                      onClick={() => {
                        setPlan({ ...plan, slots: { ...(plan.slots ?? {}), [ask.key]: ask.value }, manual: [...(plan.manual ?? []), f.id] });
                        setAsk(null);
                      }}
                    >
                      Just planning
                    </button>
                    <button className="btn" onClick={() => setAsk(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </section>

      <section className="print-step">
        <h3>4. Open</h3>
        {loadError && <div className="notice error">{loadError}</div>}
        {error && <div className="notice error">{error}</div>}
        {done && <div className="notice">{done}</div>}
        <div className="print-open">
          {slicers.map((s, i) => (
            <button key={s.id} className={`btn ${i === 0 ? "primary big" : ""}`} disabled={!!busy || !process || clashList.some((w) => w.level === "block")} onClick={() => open(s)}>
              {busy === s.id ? "Opening…" : `Open in ${s.name}`}
            </button>
          ))}
        </div>
        <label className="check small" style={{ display: "flex", marginTop: 8 }}>
          <input type="checkbox" checked={alsoCast} onChange={(e) => setAlsoCast(e.target.checked)} />
          <span>Also add these filament presets to the slicer (otherwise they live only in this project)</span>
        </label>
        <div className="small muted" style={{ marginTop: 4 }}>
          {inProject.length} filament{inProject.length === 1 ? "" : "s"} go in the project, in slot order. Your choices for {c.nickname} are remembered on this computer.
        </div>
      </section>
    </div>
  );
}
