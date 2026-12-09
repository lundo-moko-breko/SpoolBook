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
  /** The filament preset per slot: a variant's name, "" for the main (Balanced) one. Unset = the default. */
  variants?: Record<string, string>;
  /** Which slot prints the support interface, and whether it prints the support base too. */
  support?: { slot?: string; base?: boolean };
}

/** Enchantments shown before the list folds up. */
const FOLD_AT = 8;
const FOLD_KEY = "spoolbook.print.enchantments.open";
/** Filaments made for supports: soluble or breakaway. */
const isSupportMaterial = (r?: { name?: string; material?: string; brand?: string }) => !!r && /\b(PVA|BVOH|HIPS|support|breakaway)\b/i.test(`${r.material ?? ""} ${r.name ?? ""}`);
/** An enchantment that prints the interface in a second filament (no gap). */
const interfaceRecipe = (r: Recipe) => r.values.support_top_z_distance === "0" && ["1", "true"].includes(r.values.enable_support ?? "");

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
 * Print (the Print setup page's first tab): pick a printer, a process and what's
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
  const inputsFor = (reagentId: string, slicer: string, printer: string) => {
    const r = ws.reagentById.get(reagentId);
    if (!r || !c) return [];
    const st = ws.stash.find((x) => x.record.reagent_id === reagentId)?.record;
    const facts = factsFor(r, st, ws.spools.map((x) => x.record).filter((x) => x.reagent_id === reagentId));
    const saved = tuned.filter((t) => t.record.reagent_id === reagentId && t.record.slicer === slicer && t.record.printer === printer);
    const attuned = attunedFor(attunements, reagentId, printer, [c], new Map((ws.catalog?.printers ?? []).map((p) => [p.id, p])));
    return buildInputs(reagentId, facts, saved, attuned);
  };
  /** The filament preset for a slot: the variant you picked if this slicer has it, else the default. */
  const inputFor = (reagentId: string, slicer: string, printer: string, variant?: string): FilamentIn | null => {
    const all = inputsFor(reagentId, slicer, printer);
    const pick = (variant !== undefined ? all.find((i) => (i.variant ?? "") === variant) : undefined) ?? all.find((i) => i.saved?.record.default) ?? all.find((i) => !i.variant) ?? all[0];
    if (!pick) return null;
    const { saved: _s, ...input } = pick;
    void _s;
    return { ...input, ...(castKeepsColor() ? { keep_color: true } : {}) };
  };
  /** The preset choices for a filament on the preferred slicer: Balanced (or your default) first, then variants. */
  const presetChoices = (reagentId: string) => {
    const all = preferred ? inputsFor(reagentId, preferred.id, printerPreset) : [];
    const list = all.map((i) => ({ value: i.variant ?? "", label: i.variant || "Balanced", star: !!i.saved?.record.default }));
    const def = list.find((x) => x.star) ?? list.find((x) => !x.value) ?? list[0];
    return { list: def ? [def, ...list.filter((x) => x !== def)] : list, def: def?.value ?? "" };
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
  const nameOf = (reagent: string) => {
    const r = ws.reagentById.get(reagent)?.reagent;
    return r ? `${r.brand} ${r.name}` : reagent;
  };
  const labelOf = (f: Feed, slot: number) => (c ? slotLabel(c, f.id, slot) : "") || `${f.name} slot ${slot}`;

  // The support interface: which slot prints it, when an enchantment calls for a second filament.
  const interfaceBy = picked.find(interfaceRecipe);
  const supportCandidates = inProject.filter((x) => isSupportMaterial(ws.reagentById.get(x.what!.reagent)?.reagent));
  const supportSlot = interfaceBy ? inProject.find((x) => slotKey(x.f, x.slot) === plan.support?.slot) ?? supportCandidates[0] : undefined;
  const supportBase = !!plan.support?.base;
  const emptySlots = active.filter((x) => !contents(x.f, x.slot));
  const variantOf = (f: Feed, slot: number) => plan.variants?.[slotKey(f, slot)];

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
  const [foldOpen, setFoldOpenRaw] = useState<boolean | null>(() => lsGet<boolean | null>(FOLD_KEY, null));
  const setFoldOpen = (v: boolean) => {
    setFoldOpenRaw(v);
    lsSet(FOLD_KEY, v);
  };
  const [supPick, setSupPick] = useState({ fil: "", slot: "" });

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
      const withKeys = inProject
        .map(({ f, slot, what }) => ({ key: slotKey(f, slot), filament: inputFor(what!.reagent, s.id, pp, variantOf(f, slot)), color: what!.hex ?? "#808080" }))
        .filter((x): x is { key: string; filament: FilamentIn; color: string } => !!x.filament);
      const slots = withKeys.map(({ filament, color }) => ({ filament, color }));
      // Slicer extruder numbers start at 1; 0 = the object's own filament.
      const supportNo = supportSlot ? withKeys.findIndex((x) => x.key === slotKey(supportSlot.f, supportSlot.slot)) + 1 : 0;
      const valuesOf = (r: Recipe) => {
        const v = enchantValues(r, plan.material, c.id);
        if (r !== interfaceBy || !supportNo) return v;
        return { ...v, support_interface_filament: String(supportNo), support_filament: supportBase ? String(supportNo) : "0" };
      };
      const res = await api.slicerOpenProject(s.id, account, pp, proc, slots, c.nickname, [...(plan.layer ? [{ id: "layer", name: `${plan.layer} mm layers`, values: { layer_height: String(plan.layer) } }] : []), ...picked.map((r) => ({ id: r.id, name: r.name, values: valuesOf(r) }))]);
      const bits = [`Opened in ${s.name} with ${proc}${picked.length ? ` + ${picked.map((r) => r.name).join(" + ")}` : ""}.`];
      if (supportSlot && supportNo) {
        const w = supportSlot.what!;
        bits.push(`${supportBase ? "Supports print" : "The support interface prints"} with ${nameOf(w.reagent)} (filament ${supportNo}).${w.planned && !w.spool ? ` Load it into ${labelOf(supportSlot.f, supportSlot.slot)} before printing.` : ""}`);
      }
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

  const folds = recipes.length > FOLD_AT;
  const showAll = !folds || (foldOpen ?? false);
  const supportOptions = [...ws.stash]
    .flatMap((st) => st.record.colors.map((col) => ({ reagent: st.record.reagent_id, color: col.name, sup: isSupportMaterial(ws.reagentById.get(st.record.reagent_id)?.reagent) })))
    .sort((a, b) => Number(b.sup) - Number(a.sup) || nameOf(a.reagent).localeCompare(nameOf(b.reagent)));
  const planSupport = () => {
    const [reagent, color] = supPick.fil.split("|");
    const at = emptySlots.find((x) => slotKey(x.f, x.slot) === (supPick.slot || (emptySlots[0] && slotKey(emptySlots[0].f, emptySlots[0].slot))));
    if (!reagent || !at) return;
    const key = slotKey(at.f, at.slot);
    setPlan({ ...plan, slots: { ...(plan.slots ?? {}), [key]: { reagent, color: color ?? "" } }, support: { ...(plan.support ?? {}), slot: key } });
    setSupPick({ fil: "", slot: "" });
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
                  {(showAll ? recipes : picked).map((r) => {
                    const on = (plan.recipes ?? []).includes(r.id);
                    return (
                      <button key={r.id} className={`chip ${on ? "on" : ""}`} title={r.about} onClick={() => setPlan({ ...plan, combo: undefined, recipes: on ? (plan.recipes ?? []).filter((x) => x !== r.id) : [...(plan.recipes ?? []), r.id] })}>
                        {r.name}
                      </button>
                    );
                  })}
                  {folds && (
                    <button className="chip ghost" onClick={() => setFoldOpen(!showAll)}>
                      {showAll ? "Show only the picked ones" : `${picked.length ? "+ " : ""}Show all enchantments (${recipes.length})`}
                    </button>
                  )}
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
                const choices = what ? presetChoices(what.reagent) : undefined;
                const isSupport = !!supportSlot && supportSlot.f.id === f.id && supportSlot.slot === slot;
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
                          {isSupport && <span className="tag print-role">{supportBase ? "Supports" : "Support interface"}</span>}
                        </>
                      ) : (
                        <span className="muted">Empty</span>
                      )}
                    </span>
                    {choices ? (
                      <select aria-label="Filament preset" title="Filament preset" value={variantOf(f, slot) ?? choices.def} disabled={choices.list.length < 2} onChange={(e) => setPlan({ ...plan, variants: { ...(plan.variants ?? {}), [slotKey(f, slot)]: e.target.value } })}>
                        {choices.list.map((x) => (
                          <option key={x.value} value={x.value}>
                            {x.star ? "★ " : ""}
                            {x.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="print-slot-nopreset" />
                    )}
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
        {interfaceBy && (
          <div className="print-support">
            <div>
              <b>Support material</b>
              {interfaceBy.name !== "Support material" && <span className="small muted"> for {interfaceBy.name}</span>}
            </div>
            <div className="seg" role="radiogroup" style={{ margin: "6px 0" }}>
              <button className={!supportBase ? "on" : ""} onClick={() => setPlan({ ...plan, support: { ...(plan.support ?? {}), base: false } })}>
                Interface only
              </button>
              <button className={supportBase ? "on" : ""} onClick={() => setPlan({ ...plan, support: { ...(plan.support ?? {}), base: true } })}>
                Base and interface
              </button>
            </div>
            <div className="small muted">{supportBase ? "The whole support prints in it." : "Only the layers touching the part print in it; the rest of the support uses the main filament."}</div>
            {inProject.length > 1 && (
              <label className="field" style={{ marginTop: 6 }}>
                <span className="small muted">Prints with</span>
                <select value={supportSlot ? slotKey(supportSlot.f, supportSlot.slot) : ""} onChange={(e) => setPlan({ ...plan, support: { ...(plan.support ?? {}), slot: e.target.value || undefined } })}>
                  {!supportSlot && <option value="">Pick a slot</option>}
                  {[...supportCandidates, ...inProject.filter((x) => !supportCandidates.includes(x))].map((x) => (
                    <option key={slotKey(x.f, x.slot)} value={slotKey(x.f, x.slot)}>
                      {labelOf(x.f, x.slot)} · {nameOf(x.what!.reagent)} {x.what!.color}
                      {supportCandidates.includes(x) ? " (support material)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {supportSlot && supportSlot.what!.planned && !supportSlot.what!.spool && (
              <div className="small warn-text" style={{ marginTop: 4 }}>
                Load {nameOf(supportSlot.what!.reagent)} {supportSlot.what!.color} into {labelOf(supportSlot.f, supportSlot.slot)} before printing.
              </div>
            )}
            {!supportCandidates.length && (
              <div className="notice small" style={{ marginTop: 6 }}>
                ⚠ None of the filaments in this project is a support material (PVA, BVOH, HIPS or breakaway).
                {emptySlots.length ? (
                  <>
                    {" "}Plan one for an empty slot:
                    <div className="actions" style={{ marginTop: 6, flexWrap: "wrap" }}>
                      <select aria-label="Support filament" value={supPick.fil} onChange={(e) => setSupPick({ ...supPick, fil: e.target.value })}>
                        <option value="">Pick a filament…</option>
                        {supportOptions.map((o) => (
                          <option key={`${o.reagent}|${o.color}`} value={`${o.reagent}|${o.color}`}>
                            {nameOf(o.reagent)} {o.color}
                            {o.sup ? " (support material)" : ""}
                          </option>
                        ))}
                      </select>
                      <select aria-label="Slot for it" value={supPick.slot || slotKey(emptySlots[0].f, emptySlots[0].slot)} onChange={(e) => setSupPick({ ...supPick, slot: e.target.value })}>
                        {emptySlots.map((x) => (
                          <option key={slotKey(x.f, x.slot)} value={slotKey(x.f, x.slot)}>
                            {labelOf(x.f, x.slot)}
                          </option>
                        ))}
                      </select>
                      <button className="btn small" disabled={!supPick.fil} onClick={planSupport}>
                        Plan it
                      </button>
                    </div>
                  </>
                ) : (
                  <> Every slot is in use: change one above to a support filament, then pick it here.</>
                )}
              </div>
            )}
          </div>
        )}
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
          <span>
            Also add these filament presets to the slicer
            <span className="muted"> · Unchecked: the slicer shows them while this project is open, but doesn't keep them.</span>
          </span>
        </label>
        <div className="small muted" style={{ marginTop: 4 }}>
          {inProject.length} filament{inProject.length === 1 ? "" : "s"} go in the project, in slot order. Your choices for {c.nickname} are remembered on this computer.
        </div>
      </section>
    </div>
  );
}
