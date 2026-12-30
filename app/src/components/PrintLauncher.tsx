import { useEffect, useMemo, useState } from "react";
import { api, inHub } from "../api";
import { attunedFor, useAttunements } from "../attune";
import { buildInputs, castKeepsColor, factsFor } from "../pages/Presets";
import { guessPrinter } from "../printerPreset";
import { type LoadedRecipes, clashes, comboList, enchantValues, layerName, loadRecipeSettings, recipeList } from "../recipes";
import { baseMaterial, feederIssue, interfaceFit, materialOf, mixesTemps, sharedTemp } from "../supports";
import { feedsOf, isAt, slotActive, slotLabel, spoolColor, spoolNo, switchManual } from "../spools";
import ProjectViewer from "./ProjectViewer";
import { fitProjectView } from "../projectView";
import { setSiteDownload } from "../siteDownloads";
import type { SlicerConnection, Companion, Feed, FilamentIn, ComparePicks, KeepSettings, PresetSpec, Recipe, RecipeIn, RecipeCombo, SlicerInfo, SpoolRecord, StandardPreset, StoredRecord } from "../types";
import { underMaintenance } from "../tickets";
import { useWorkshop } from "../workshop";
import { slicersFor, useSlicers } from "./PrinterSlicers";
import PrinterPick from "./PrinterPick";
import { connectionWords, pickConnection } from "../slicerConnection";
import { gearLabel, gearOf, installedPlate } from "../gear";
import { bedOnPlate, orcaBed, PLATE_CHOICES, plateAdvice } from "../plates";
import { mergedWords, mixRoom, mixSupport, placeMixes, usedWithMixes } from "../mixing/mix";
import { defaultMap, fileName, FileSettings, nearestProcess, processName, StartFrom, TransmogrifyMap, usedOf, type NewSlot, type Source } from "./TransmogrifyFrom";
import CompareSettings from "./CompareSettings";
import PageHelpLink from "./PageHelpLink";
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
  /** On a one-temperature printer: the nozzle temperature you nudged it to. */
  sharedTemp?: number;
  /** The process's name in the project, when you typed one (else made from your picks). */
  procName?: string;
  /** The build plate (SpoolBook's plate type), when you picked one; else what's on the printer. */
  plate?: string;
}

type ProcessPicks = Pick<PrintPlan, "process" | "recipes" | "combo" | "material" | "layer" | "procName">;
const NO_PICKS: ProcessPicks = { process: undefined, recipes: undefined, combo: undefined, material: undefined, layer: undefined, procName: undefined };

/** Enchantments shown before the list folds up. */
const FOLD_AT = 8;
const FOLD_KEY = "spoolbook.print.enchantments.open";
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
/**
 * The Print setup. From the Vault it starts with a project already chosen
 * (`initialSource`), a printer, and where the fitted copy goes (`output`).
 */
export default function PrintLauncher(props: { initialSource?: string; printerId?: string; output?: string; onOpened?: (file: string, attention: string[], slicer: string, opened: boolean) => void } = {}) {
  const ws = useWorkshop();
  const attunements = useAttunements();
  const allSlicers = useSlicers();
  const printers = ws.companions;
  const healthy = printers.filter((p) => !underMaintenance(p.record.id, ws.tickets));
  const [cid, setCidRaw] = useState(() => props.printerId || lsGet<string>(PRINTER_KEY, ""));
  const wanted = printers.find((p) => p.record.id === cid);
  const rec = (wanted && !underMaintenance(wanted.record.id, ws.tickets) ? wanted : undefined) ?? healthy[0];
  const c = rec?.record;
  const setCid = (id: string) => {
    setCidRaw(id);
    lsSet(PRINTER_KEY, id);
  };
  // Transmogrify: an existing project to rewrite for this printer, and which slot each of its filaments goes to.
  const [source, setSourceRaw] = useState<Source | null>(null);
  /** The process picks for an existing project: they start clean and aren't remembered for the printer. */
  const [filePicks, setFilePicks] = useState<ProcessPicks>({});
  /** With one of the printer's own processes: still bring the settings changed for the model. */
  const [carry, setCarry] = useState(true);
  /** Settings picked one by one in Compare. */
  const [picks, setPicks] = useState<ComparePicks>({});
  const [comparing, setComparing] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [bedKnown, setBedKnown] = useState(true);
  const setSource = (s: Source | null) => {
    setSourceRaw(s);
    setPicks({});
    setFilePicks({});
    setCarry(true);
    setDone("");
    setError("");
  };
  /** The project has print settings of its own to keep. */
  const fromFile = !!source?.info.has_process;
  const [savedPlan, setPlanRaw] = useState<PrintPlan>({});
  useEffect(() => {
    if (c) setPlanRaw(lsGet<PrintPlan>(planKey(c.id), {}));
    // A process picked for another printer isn't this one's; the enchantments stay.
    setFilePicks((x) => ({ ...x, process: undefined }));
    setPicks({});
  }, [c?.id]);
  const plan: PrintPlan = fromFile ? { ...savedPlan, ...NO_PICKS, ...filePicks } : savedPlan;
  const setPlan = (p: PrintPlan) => {
    let next = p;
    if (fromFile) {
      const { process, recipes, combo, material, layer, procName } = p;
      setFilePicks({ process, recipes, combo, material, layer, procName });
      next = { ...p };
      for (const k of Object.keys(NO_PICKS) as (keyof ProcessPicks)[]) Object.assign(next, { [k]: savedPlan[k] });
    }
    setPlanRaw(next);
    if (c) lsSet(planKey(c.id), next);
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
  // An existing project keeps its own settings unless you pick one of the printer's processes.
  const keepsFile = fromFile && !processes.some((p) => p.name === plan.process);
  const fileChanges = source?.info.process_changes ?? null;
  // Two projects can change the same process differently, so each names its own.
  const fileStem = (source?.path.split(/[\\/]/).pop() ?? "").replace(/\.3mf$/i, "").slice(0, 40);
  const fileProcess = processName(source?.info.process ?? "");
  // The printer's process under the file's settings: the same one, or the nearest layer height.
  const under = keepsFile ? nearestProcess(processes, source!.info) : undefined;
  const process = processes.some((p) => p.name === plan.process) ? plan.process! : (under ?? standard)?.name ?? "";
  const pickCount = Object.keys(picks).length;
  /** The file uses this slicer's own process as it is, so there's nothing to copy. */
  const plainFile = keepsFile && !Object.keys(picks).length && fileChanges?.length === 0 && source!.info.process === process;
  const keep: KeepSettings | undefined = !fromFile ? undefined : keepsFile ? "all" : carry && fileChanges?.length ? "changes" : undefined;

  // Printer presets the user made in each slicer with a connection (Moonraker at an address...).
  // Projects name the chosen one so the slicer opens with the right printer and its connection.
  const [conns, setConns] = useState<Record<string, SlicerConnection[]>>({});
  const [changeConn, setChangeConn] = useState<string | null>(null);
  useEffect(() => {
    if (!c) return;
    let stop = false;
    (async () => {
      const out: Record<string, SlicerConnection[]> = {};
      for (const s of slicers) {
        try {
          const [accounts, machines] = await Promise.all([api.slicerAccounts(s.id), api.slicerStandards(s.id, "machine")]);
          const pp = s.id === preferred?.id ? printerPreset : guessPrinter(machines.presets.map((x) => x.name), c, nozzle);
          if (!pp) continue;
          const rows = await api.slicerConnections(s.id, accounts[0]?.folder ?? "default", pp);
          if (rows.length) out[s.id] = rows;
        } catch {
          /* a slicer that can't be read just shows no choice */
        }
      }
      if (!stop) setConns(out);
    })();
    return () => { stop = true; };
  }, [c?.id, slicers.map((s) => s.id).join(","), printerPreset, nozzle]);
  const connFor = (sid: string) => (c && conns[sid] ? pickConnection(c, sid, conns[sid]) : { name: "", auto: true, ask: false });
  const chooseConn = async (sid: string, name: string) => {
    if (!rec) return;
    const slicersPref = { ...(rec.record.slicers ?? {}), connection: { ...(rec.record.slicers?.connection ?? {}), [sid]: name } };
    try {
      const updated = { ...rec.record, slicers: slicersPref } as Companion;
      const saved = await api.saveRecord("companion", updated, rec.path, rec.version);
      ws.patchRecord("companion", saved);
    } catch (e) {
      setError(errText(e));
    }
  };

  // Recipes from the Enchantments tab.
  const [recipeSettings, setRecipeSettings] = useState<LoadedRecipes | undefined>();
  useEffect(() => {
    loadRecipeSettings().then(setRecipeSettings).catch(() => {});
  }, []);
  const recipes = recipeList(recipeSettings);
  const picked = (plan.recipes ?? []).map((id) => recipes.find((r) => r.id === id)).filter((r): r is Recipe => !!r);
  const combos = comboList(recipeSettings);
  // The process's own name in the project: your recipe's, or the base plus what you added.
  const comboName = plan.combo ? combos.find((x) => x.id === plan.combo)?.name : undefined;
  const autoName = `SB · ${(!fromFile && comboName) || [`${keepsFile ? fileProcess : processName(process)}${(keep && !plainFile) || pickCount ? ` (${fileStem})` : ""}${plan.layer ? ` at ${plan.layer.toFixed(2)} mm` : ""}`, ...picked.map((r) => r.name)].join(" + ")} @${c?.nickname ?? ""}`;
  const procName = plan.procName?.trim() || autoName;
  const clashList = useMemo(() => clashes(picked, { material: plan.material, companions: c ? [ws.companions.find((x) => x.record.id === c.id)!].filter(Boolean) : [] }), [picked.map((r) => r.id).join(","), plan.material, c?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  /** A recipe from the lab: its enchantments, and the process at its layer height. */
  const useCombo = (rc: RecipeCombo) => {
    const layerOf = (p: StandardPreset) => (p.layer_height ?? Number.parseFloat(p.name)) || undefined;
    const at = rc.layer ? processes.filter((p) => Math.abs((layerOf(p) ?? 0) - rc.layer!) < 0.001) : [];
    // On an existing project's own settings, a recipe brings its enchantments and layer height.
    if (keepsFile) {
      setPlan({ ...plan, combo: rc.id, material: rc.material, recipes: [...rc.enchantments], layer: rc.layer || undefined });
      return;
    }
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

  const [tmap, setTmap] = useState<string[]>([]);
  useEffect(() => {
    if (!props.initialSource) return;
    let gone = false;
    api
      .projectRead(props.initialSource)
      .then((info) => !gone && setSource({ path: props.initialSource!, info }))
      .catch((e) => !gone && setLoadError(errText(e)));
    return () => {
      gone = true;
    };
  }, [props.initialSource]);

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
  const reagentOf = (id: string) => ws.reagentById.get(id)?.reagent;
  const pairs = ws.catalog?.support_interfaces ?? [];
  const mixed = c ? mixesTemps(c, ws.catalog) : { ok: true };
  // The build plate: your pick, else what's on the printer, else the model's usual one.
  const catPrinter = c ? (ws.catalog?.printers ?? []).find((p) => p.id === c.catalog_id) : undefined;
  const gear = c ? gearOf(c, catPrinter) : [];
  const ownPlates = gear.filter((g) => g.kind === "plate" && g.type);
  const onPrinter = c ? gear.find((g) => g.id === installedPlate(c, gear))?.type : undefined;
  const plate = plan.plate ?? onPrinter ?? (catPrinter?.default_plate ? PLATE_CHOICES.find((p) => orcaBed(p) === catPrinter.default_plate) : undefined);
  const newSlots: NewSlot[] = inProject.map((x) => {
    const r = reagentOf(x.what!.reagent);
    const b = r?.bed_temp;
    const onPlate = bedOnPlate(b, plate);
    return { key: slotKey(x.f, x.slot), label: labelOf(x.f, x.slot), name: `${nameOf(x.what!.reagent)} ${x.what!.color}`.trim(), material: materialOf(r), hex: x.what!.hex, bed: onPlate ? [onPlate - 5, onPlate + 5] : b?.range };
  });
  // A map from another printer or plan falls back to the best match.
  const map = source ? (tmap.length === source.info.filaments.length && tmap.every((k) => newSlots.some((s) => s.key === k)) ? tmap : defaultMap(source.info, newSlots)) : [];
  // The filaments this print really uses: all of the plan, or what a transmogrified project's used slots map to.
  const keepsMixes = (s?: SlicerInfo) => mixSupport(s) !== "no";
  const usedFor = (s?: SlicerInfo) => {
    if (!source) return [];
    if (!keepsMixes(s)) return usedOf(source.info);
    // A mix that's kept prints from the slots of the filaments in it, not one of its own.
    return usedWithMixes(source.info).map((u, i) => u && !source.info.mixes?.some((m) => m.number === i + 1));
  };
  const usedKeys = source ? new Set(map.filter((_, i) => usedFor(preferred)[i])) : null;
  const inPlay = usedKeys ? inProject.filter((x) => usedKeys.has(slotKey(x.f, x.slot)) || slotKey(x.f, x.slot) === plan.support?.slot) : inProject;
  /** The part's material: the recipe's, else the first slot that isn't printing the interface. */
  const mainMaterial = plan.material ? baseMaterial(plan.material) : materialOf(reagentOf(inPlay.find((x) => slotKey(x.f, x.slot) !== plan.support?.slot)?.what!.reagent ?? ""));
  const mainTemp = reagentOf(inPlay.find((x) => slotKey(x.f, x.slot) !== plan.support?.slot && materialOf(reagentOf(x.what!.reagent)) === mainMaterial)?.what!.reagent ?? "")?.nozzle_temp;
  const fitOf = (reagent: string) => interfaceFit(reagentOf(reagent) ?? {}, mainMaterial, pairs, mixed.ok, c?.nickname ?? "This printer", mainTemp);
  const fits = inProject.map((x) => ({ ...x, fit: fitOf(x.what!.reagent) }));
  const supportCandidates = fits.filter((x) => x.fit.ok);
  const supportSlot = interfaceBy ? inProject.find((x) => slotKey(x.f, x.slot) === plan.support?.slot) ?? supportCandidates[0] : undefined;
  const supportFit = supportSlot ? fitOf(supportSlot.what!.reagent) : undefined;
  // One nozzle temperature for everything (QuarTeks-style heads).
  const pairTemps = (reagent: string) => {
    const r = reagentOf(reagent);
    const name = `${r?.brand ?? ""} ${r?.name ?? ""}`;
    const p = pairs.find((x) => x.nozzle && x.match && new RegExp(x.match, "i").test(name) && !(x.not_brand && new RegExp(x.not_brand, "i").test(r?.brand ?? "")));
    return p?.nozzle ? { min: p.nozzle[0], max: p.nozzle[1] } : r?.nozzle_temp;
  };
  const oneTemp = !mixed.ok && inPlay.length > 1
    ? sharedTemp(
        [...new Map(inPlay.map((x) => [x.what!.reagent, x])).values()].map((x) => {
          const r = reagentOf(x.what!.reagent);
          return { name: nameOf(x.what!.reagent), nozzle: pairTemps(x.what!.reagent), flow: r?.max_volumetric_speed ?? undefined, main: materialOf(r) === mainMaterial && slotKey(x.f, x.slot) !== (supportSlot && slotKey(supportSlot.f, supportSlot.slot)) };
        }),
        plan.sharedTemp,
      )
    : undefined;
  const materialsInProject = [...new Set(inPlay.map((x) => materialOf(reagentOf(x.what!.reagent))).filter(Boolean))];
  const supportBase = !!plan.support?.base;
  const emptySlots = active.filter((x) => !contents(x.f, x.slot));
  const variantOf = (f: Feed, slot: number) => plan.variants?.[slotKey(f, slot)];
  const manualFeeds = feeds.filter((x) => x.manual || x.kind === "holder" || x.kind === "port");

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
  if (!c || !rec) {
    if (!printers.length) return null;
    return (
      <div className="print-launch">
        <section className="print-step print-printer">
          <h3>1. Choose printer</h3>
          <PrinterPick value="" onPick={setCid} />
          <div className="notice">All printers are currently under maintenance. Resolve a ticket in Lore › Tickets when one is ready to print.</div>
        </section>
      </div>
    );
  }


  const supportKey = supportSlot ? slotKey(supportSlot.f, supportSlot.slot) : "";
  // Filament N in the project is the printer's slot N (the slicer matches them by number),
  // so empty slots before the last filled one stay as placeholders.
  const lastFilled = active.reduce((n, x, i) => (contents(x.f, x.slot) ? i : n), -1);
  const order = active.slice(0, lastFilled + 1).map((x) => slotKey(x.f, x.slot));
  /** The project's filaments as the printer's slots hold them, for the preview. */
  const previewSlots = active.slice(0, lastFilled + 1).map((x) => {
    const s = newSlots.find((n) => n.key === slotKey(x.f, x.slot));
    return { color: s?.hex ?? "#808080", kind: s?.material || null, name: s ? `${s.label}: ${s.name}` : `${labelOf(x.f, x.slot)}: empty` };
  });
  const slotNumbers = map.map((k) => Math.max(1, order.indexOf(k) + 1));
  const mixesFor = (s?: SlicerInfo) => (source ? placeMixes(source.info, slotNumbers, previewSlots.map((x) => x.color), keepsMixes(s), mixRoom(s, previewSlots.length)) : { remap: slotNumbers, placed: [], merged: [], same: [], single: [], left: [] });
  const mixes = mixesFor(preferred);
  const remap = source ? mixes.remap : undefined;
  // Slicer extruder numbers start at 1; 0 = the object's own filament.
  const supportNo = supportKey ? order.indexOf(supportKey) + 1 : 0;
  /** What goes over the process: the recipe's layer height, then each enchantment as this slicer writes it. */
  const recipeInsFor = (slicer: string): RecipeIn[] => {
    const valuesOf = (r: Recipe) => {
      const v = enchantValues(r, plan.material, c.id, slicer);
      if (r !== interfaceBy || !supportNo) return v;
      return { ...v, support_interface_filament: String(supportNo), support_filament: supportBase ? String(supportNo) : "0" };
    };
    return [...(plan.layer ? [{ id: "layer", name: `${plan.layer} mm layers`, values: { layer_height: String(plan.layer) } }] : []), ...picked.map((r) => ({ id: r.id, name: r.name, values: valuesOf(r) }))];
  };
  /** Compare, for the preferred slicer: the same picks Open sends, without writing anything. */
  const compareWith = async (p: ComparePicks) => {
    if (!preferred || !source) throw new Error("Pick a project and a printer first.");
    const accounts = await api.slicerAccounts(preferred.id);
    return api.slicerCompareProject({ slicer: preferred.id, account: accounts[0]?.folder ?? "default", printer: printerPreset, process, source: source.path, recipes: recipeInsFor(preferred.id), remap: remap ?? [], keep, picks: p });
  };

  /** Writes the project, and opens it in the slicer unless it's only saved (to the Vault). */
  const open = async (s: SlicerInfo, launch = true, toVault = false) => {
    setBusy(launch ? s.id : toVault ? "vault" : "save");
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
      // One temperature: every filament prints at it, with the shared flow limit.
      const one = oneTemp?.temp
        ? { nozzle_temperature: [String(oneTemp.temp)], nozzle_temperature_initial_layer: [String(oneTemp.temp)], ...(oneTemp.flow ? { filament_max_volumetric_speed: [String(oneTemp.flow)] } : {}) }
        : null;
      const byKey = new Map(withKeys.map((x) => [x.key, x]));
      // Transmogrify: the model's parts and paint move to the slot each old filament maps to;
      // a slot always keeps its own filament.
      if (source && map.some((k, i) => usedFor(s)[i] && !byKey.has(k))) throw new Error("Each filament the project uses needs a slot with a filament SpoolBook can build a preset for.");
      const slots = order.map((k) => {
        const x = byKey.get(k);
        if (!x) return { filament: null, color: "#808080" };
        return { filament: one ? { ...x.filament, overrides: { ...(x.filament.overrides ?? {}), ...one } } : x.filament, color: x.color };
      });
      // The process as its own named preset. Ticked: added to the slicer first, so the project's matches it.
      const recipeIns = recipeInsFor(s.id);
      const own = mixesFor(s);
      const castNotes: string[] = [];
      const fromFileIn = source && ((keep && !plainFile) || pickCount) ? { path: source.path, ...(keep ? { keep } : {}), remap: own.remap, picks } : undefined;
      if (alsoCast && (recipeIns.length || fromFileIn)) {
        try {
          const done = await api.recipePresetsCast(s.id, account, pp, [{ id: "print-setup", name: procName, full_name: procName, base: proc, values: Object.assign({}, ...recipeIns.map((r) => r.values)), ...(fromFileIn ? { from_file: fromFileIn } : {}) }]);
          castNotes.push(done.cast ? `Added the process “${procName}” to ${s.name}.` : done.skipped.length ? `${s.name} already has a process called “${procName}” that SpoolBook didn't make or that was changed there, so it was left alone.` : `“${procName}” was already in ${s.name}.`);
        } catch (e) {
          castNotes.push(`The process wasn't added to ${s.name}: ${errText(e)}`);
        }
      }
      // Ticked: the filament presets go into the slicer first, so the project's match them.
      if (alsoCast && slots.some((x) => x.filament)) {
        try {
          const cast = await api.filamentPresetsCast(s.id, account, pp, slots.flatMap((x) => (x.filament ? [x.filament] : [])));
          castNotes.push(cast.cast ? `Added ${cast.cast} filament preset${cast.cast === 1 ? "" : "s"} to ${s.name}; manage them under Slicers.` : `The filament presets were already in ${s.name}.`);
        } catch (e) {
          castNotes.push(`The filament presets weren't added to ${s.name}: ${errText(e)}`);
        }
      }
      const res = await api.slicerOpenProject(s.id, account, pp, proc, slots, c.nickname, recipeIns, source?.path, procName, orcaBed(plate), source ? own.remap : undefined, connFor(s.id).name, props.output, launch, keep, pickCount ? picks : undefined, own.placed.map((p) => ({ from: p.from, color: p.color })));
      const withProc = keepsFile ? "its own print settings" : keep ? `${proc} and the model's changes` : proc;
      const bits = [
        props.output && !launch
          ? `Wrote ${res.file.split(/[\\/]/).pop()} for ${c.nickname} with ${withProc}, without opening a slicer.`
          : props.output
          ? `Wrote ${res.file.split(/[\\/]/).pop()} in the model's work folder and opened it in ${s.name} with ${withProc}. When you save it there, the Vault offers to keep it as a revision.`
          : source && !launch
          ? `Wrote ${res.file} with ${withProc}, without opening a slicer. The original is unchanged.`
          : source
          ? `Wrote ${res.file.split(/[\\/]/).pop()} next to the original and opened it in ${s.name} with ${withProc}${picked.length ? ` + ${picked.map((r) => r.name).join(" + ")}` : ""}. The original is unchanged.`
          : `Opened in ${s.name} with ${proc}${picked.length ? ` + ${picked.map((r) => r.name).join(" + ")}` : ""}.`,
      ];
      for (const w of res.warnings ?? []) bits.push(`⚠ ${w}`);
      bits.push(...castNotes);
      const mixed = own.placed.length + own.same.length;
      if (mixed) bits.push(`${mixed === 1 ? `${own.merged.length ? "One" : "The"} mixed filament is` : `${own.merged.length ? "" : "The "}${mixed} mixed filaments are`} kept, made from your slots.`);
      if (own.merged.length) bits.push(`⚠ ${mergedWords(own.merged, own.placed, s.name)}`);
      if (own.left.length) bits.push(`⚠ Mixed filament${own.left.length === 1 ? "" : "s"} ${own.left.join(", ")} can't be kept for ${s.name}, so ${own.left.length === 1 ? "it prints" : "each prints"} in one of your filaments instead.`);
      if (one) bits.push(`Every filament prints at ${oneTemp!.temp} °C${oneTemp!.flow ? `, flow up to ${oneTemp!.flow} mm³/s` : ""}.`);
      if (supportSlot && supportNo) {
        const w = supportSlot.what!;
        bits.push(`${supportBase ? "Supports print" : "The support interface prints"} with ${nameOf(w.reagent)} (filament ${supportNo}).${w.planned && !w.spool ? ` Load it into ${labelOf(supportSlot.f, supportSlot.slot)} before printing.` : ""}`);
      }
      if (res.skipped.length) bits.push(`A generic filament stands in for (nothing to build their preset on): ${res.skipped.join(", ")}.`);
      const empties = active.slice(0, order.length).filter((a) => !contents(a.f, a.slot)).map((a) => labelOf(a.f, a.slot));
      if (empties.length) bits.push(`${empties.join(", ")} ${empties.length === 1 ? "is" : "are"} empty, so the project has a generic placeholder there to keep the numbers matching the printer.`);
      setDone(bits.join(" "));
      // What still needs reading: warnings, things not added, placeholders.
      const attention = [...(res.warnings ?? []), ...castNotes.filter((n) => /wasn't|weren't|left alone/.test(n)), ...(res.skipped.length ? [bits.find((b) => b.startsWith("A generic filament"))!] : []), ...(empties.length ? [bits[bits.length - 1]] : [])];
      props.onOpened?.(res.file, attention, s.name, launch);
      if (toVault) {
        // The Vault's Add model copies it in, with its name, category and tags to check.
        setSiteDownload({ site: "", site_name: "", path: res.file, name: res.file.split(/[\\/]/).pop() ?? res.file, page: "", ok: true, note: [`Set up for ${c.nickname} with ${withProc}. The Vault keeps its own copy; this one stays at ${res.file}.`, ...attention].join(" ") });
        ws.go("vault");
      }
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

  const blocked = clashList.find((w) => w.level === "block");
  const folds = recipes.length > FOLD_AT;
  const showAll = !folds || (foldOpen ?? false);
  const supportOptions = [...ws.stash]
    .flatMap((st) => st.record.colors.map((col) => ({ reagent: st.record.reagent_id, color: col.name, fit: fitOf(st.record.reagent_id) })))
    .sort((a, b) => Number(b.fit.ok) - Number(a.fit.ok) || nameOf(a.reagent).localeCompare(nameOf(b.reagent)));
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
        <StartFrom source={source} onSource={setSource} slots={newSlots} onMap={setTmap} hub={inHub} />
        <section className="print-step print-printer">
          <h3>1. Choose printer</h3>
          <PrinterPick value={c.id} onPick={setCid} />
        </section>
        <section className="print-step print-open-panel" aria-label="Open">
          <div className="print-summary small">
            {source && <>✦ {source.path.split(/[\\/]/).pop()} → </>}
            <b>{c.nickname}</b> · {keepsFile ? "the file's own print settings" : process || "no process"}{keep === "changes" ? " + the model's changes" : ""}
            {plan.layer ? ` at ${plan.layer.toFixed(2)} mm` : ""}
            {picked.length ? ` + ${picked.map((r) => r.name).join(" + ")}` : ""} · {inProject.length} filament{inProject.length === 1 ? "" : "s"}
            {supportSlot ? ` · interface in ${labelOf(supportSlot.f, supportSlot.slot)}` : ""}
          </div>
          {blocked && <div className="small notice error">Can't open yet: {blocked.text}</div>}
          {loadError && <div className="notice error">{loadError}</div>}
          {error && <div className="notice error">{error}</div>}
          {done && <div className="notice">{done}</div>}
          {slicers.filter((s) => conns[s.id]?.length).map((s) => {
            const pick = connFor(s.id);
            const changing = changeConn === s.id || pick.ask;
            return (
              <div key={s.id} className="small print-conn">
                {changing ? (
                  <label className="field">
                    Which of your printers in {s.name} is this one?
                    <select value={pick.name} onChange={(e) => { chooseConn(s.id, e.target.value); setChangeConn(null); }}>
                      <option value="">{s.name}'s own printer (no connection)</option>
                      {conns[s.id].map((r) => <option key={r.name} value={r.name}>{r.name} ({connectionWords(r)})</option>)}
                    </select>
                  </label>
                ) : (
                  <span className="muted">
                    {pick.name ? <>Opens as “{pick.name}” in {s.name}. </> : <>Opens as {s.name}'s own printer. </>}
                    <button className="linkish small" onClick={() => setChangeConn(s.id)}>Change</button>
                  </span>
                )}
              </div>
            );
          })}
          <div className="print-open">
            {inHub && props.output && <div className="small muted">The Hub writes the project for {c.nickname} into the model, then slices it there.</div>}
            {!(inHub && props.output) && slicers.map((s, i) => (
              <button key={s.id} className={`btn ${i === 0 ? "primary big" : ""}`} disabled={!!busy || !process || !!blocked} onClick={() => open(s)}>
                {busy === s.id ? "Opening…" : `Open in ${s.name}`}
              </button>
            ))}
            {props.output && slicers[0] && (
              <button className={`btn ${inHub ? "primary big" : ""}`} disabled={!!busy || !process || !!blocked} onClick={() => open(slicers[0], false)} title="Writes the project for this printer into the model's Projects and revisions, without opening a slicer">
                {busy === "save" ? "Saving…" : inHub ? "Save and slice" : "Save to the Vault only"}
              </button>
            )}
            {source && !inHub && preferred && (
              <button className="btn" disabled={!!busy || !printerPreset} onClick={() => setPreviewing(true)} title={`See the plates on ${c.nickname}'s bed, in the colors of the slots you picked`}>
                Preview the plates…
              </button>
            )}
            {source && !props.output && !inHub && slicers[0] && (
              <>
                <button className="btn" disabled={!!busy || !process || !!blocked} onClick={() => open(slicers[0], false, true)} title="Writes the fitted project, then opens Add model in the Vault with it">
                  {busy === "vault" ? "Saving…" : "Save to the Vault…"}
                </button>
                <button className="btn" disabled={!!busy || !process || !!blocked} onClick={() => open(slicers[0], false)} title="Writes the fitted project next to the original, without opening a slicer">
                  {busy === "save" ? "Saving…" : "Save the file only"}
                </button>
              </>
            )}
          </div>
          {!inHub && <label className="check small print-open-check">
            <input type="checkbox" checked={alsoCast} onChange={(e) => setAlsoCast(e.target.checked)} />
            <span>
              Also add these presets (process and filaments) to the slicer
              <span className="muted"> · Unchecked: the slicer shows them while this project is open, but doesn't keep them.</span>
            </span>
          </label>}
        </section>
        {previewing && source && preferred && (
          <ProjectViewer
            path={source.path}
            title={`Preview on ${c.nickname}`}
            note={bedKnown ? "" : `the bed is the original project's, because ${preferred.name}'s preset doesn't give this printer's size`}
            load={{
              view: async () => {
                const accounts = await api.slicerAccounts(preferred.id);
                const { fit_bed, ...view } = await api.projectFileView(source.path, preferred.id, accounts[0]?.folder ?? "default", printerPreset);
                setBedKnown(!!fit_bed);
                return fitProjectView(view, {
                  bed: fit_bed,
                  remap: remap ?? [],
                  slots: previewSlots,
                  mixes: mixes.placed.map((p) => ({
                    color: p.color,
                    kind: null,
                    name: `Mix of ${p.components.map((n) => active[n - 1]).filter(Boolean).map((x) => labelOf(x.f, x.slot)).join(" + ")}`,
                    filaments: p.components,
                    shares: p.shares,
                    gradient: p.gradient,
                  })),
                });
              },
              mesh: (id) => api.projectFileMesh(source.path, id),
            }}
            onClose={() => setPreviewing(false)}
          />
        )}
        {source && <TransmogrifyMap source={source} map={map} onMap={setTmap} slots={newSlots} printer={c.nickname} nozzle={nozzle} oneTemp={!mixed.ok} mixes={mixes} mixSlicer={preferred?.name ?? "this slicer"} mixUnknown={mixSupport(preferred) === "unknown"} slotOf={(n) => newSlots.find((x) => x.key === order[n - 1])} />}
        {source && <PageHelpLink slug="fit-project-to-printer" label="How fitting a project to another printer works" />}

      <section className="print-step">
        <h3>2. Process</h3>
        <label className="field print-plate">
          <span className="small muted">Build plate{plan.plate ? "" : onPrinter ? ` (on ${c.nickname} now)` : ""}</span>
          <select value={plate ?? ""} onChange={(e) => setPlan({ ...plan, plate: e.target.value || undefined })}>
            {!plate && <option value="">The slicer's usual plate</option>}
            {ownPlates.length > 0 && (
              <optgroup label={`Yours for ${c.nickname}`}>
                {[...new Map(ownPlates.map((g) => [g.type!, g])).values()].map((g) => (
                  <option key={g.id} value={g.type} disabled={!orcaBed(g.type)}>
                    {gearLabel(g)}
                    {orcaBed(g.type) ? "" : " (the slicer has no setting for it)"}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Other plates">
              {PLATE_CHOICES.filter((p) => !ownPlates.some((g) => g.type === p)).map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </optgroup>
          </select>
          {plan.plate && onPrinter && plan.plate !== onPrinter && <span className="small muted"> · {c.nickname} has {onPrinter} on now: swap it before printing.</span>}
        </label>
        {[...new Set(inPlay.map((x) => plateAdvice(materialOf(reagentOf(x.what!.reagent)), plate)).filter(Boolean))].map((a) => (
          <div key={a} className="small warn-text">
            ⚠ {a}
          </div>
        ))}
        {!preferred && <div className="notice small">No Orca-family slicer that prints to {c.nickname} was found. Check its Slicers card on the printer page.</div>}
        {preferred && (
          <>
            {!processes.length && !loadError && <div className="notice small">{preferred.name} has no process presets for {printerPreset || c.model}. Check the printer's Slicers card, or pick another printer.</div>}
            <label className="field">
              <span className="small muted">{fromFile ? "Start with" : `${preferred.name}'s own, for ${printerPreset || c.model}`}</span>
              {fromFile ? (
                <select value={keepsFile ? "" : process} onChange={(e) => { setPlan({ ...plan, process: e.target.value || undefined, combo: undefined, layer: undefined }); setPicks({}); }}>
                  <option value="">The file's own settings: {fileProcess || "unnamed process"}{fileChanges?.length ? ` + ${fileChanges.length} change${fileChanges.length === 1 ? "" : "s"}` : ""}</option>
                  <optgroup label={`${preferred.name}'s own, for ${printerPreset || c.model}`}>
                    {processes.map((p) => (
                      <option key={p.name} value={p.name}>{p.name}</option>
                    ))}
                  </optgroup>
                </select>
              ) : (
                <select value={process} onChange={(e) => setPlan({ ...plan, process: e.target.value, combo: undefined, layer: undefined })}>
                  {processes.map((p) => (
                    <option key={p.name}>{p.name}</option>
                  ))}
                </select>
              )}
            </label>
            {fromFile && source && !!process && (
              <div className="file-compare small">
                <button className="btn small" onClick={() => setComparing(true)}>Compare settings…</button>
                {pickCount > 0 && (
                  <span>
                    {pickCount} setting{pickCount === 1 ? "" : "s"} picked by hand{" "}
                    <button className="linkish small" onClick={() => setPicks({})}>Undo</button>
                  </span>
                )}
              </div>
            )}
            {comparing && source && <CompareSettings load={compareWith} picks={picks} onPicks={setPicks} file={fileName(source.path)} process={process} onClose={() => setComparing(false)} />}
            {fromFile && source && <FileSettings info={source.info} keepsFile={keepsFile} carry={carry} onCarry={setCarry} printer={c.nickname} />}
            {plan.layer && keepsFile && <div className="small muted">The recipe sets the layer height to {plan.layer.toFixed(2)} mm, over the file's own{source?.info.layer_height ? ` (${source.info.layer_height} mm)` : ""}.</div>}
            {plan.layer && !keepsFile && <div className="small muted">{preferred.name} has no {plan.layer.toFixed(2)} mm process for this printer, so the project uses {process} with the layer height set to {plan.layer.toFixed(2)} mm.</div>}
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
            {(picked.length > 0 || !!plan.layer || (!!keep && !plainFile) || pickCount > 0) && (
              <label className="field print-proc-name">
                <span className="small muted">
                  Process name in the project{plan.procName ? "" : " (made from your picks)"}
                  {plan.procName && (
                    <>
                      {" · "}
                      <button className="linkish small" onClick={() => setPlan({ ...plan, procName: undefined })}>
                        Use the made-up name
                      </button>
                    </>
                  )}
                </span>
                <input value={procName} onChange={(e) => setPlan({ ...plan, procName: e.target.value })} />
              </label>
            )}
          </>
        )}
      </section>

      <section className="print-step">
        <h3>3. Filaments</h3>
        <div className="small muted" style={{ marginBottom: 6 }}>From what's loaded, each with its default preset. Change any slot to what you plan to load. The project lists them in slot order, and your choices for {c.nickname} are remembered on this computer.</div>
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
                const feedIssue = r ? feederIssue(f, r, ws.catalog?.feeder_limits) : null;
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
                          {feedIssue && <div className={`small ${feedIssue.level === "no" ? "warn-text" : "muted"}`} title={feedIssue.unit.sources?.join("\n")}>{feedIssue.level === "no" ? "⚠ " : ""}{feedIssue.text}{feedIssue.level === "no" && manualFeeds.length ? ` Try the ${manualFeeds.map((m) => m.name).join(" or ")}.` : ""}</div>}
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
        {oneTemp && (
          <div className="print-support">
            <b>One nozzle temperature</b> <span className="small muted">· {c.nickname} prints every filament at the same temperature</span>
            {oneTemp.range && oneTemp.temp ? (
              <>
                <div className="small" style={{ marginTop: 4 }}>
                  Prints together at <b>{oneTemp.temp} °C</b> (they share {oneTemp.range[0]}–{oneTemp.range[1]} °C)
                  {oneTemp.flow ? <> · flow up to {oneTemp.flow} mm³/s, limited by {oneTemp.limitedBy}</> : null}.
                </div>
                {oneTemp.range[1] > oneTemp.range[0] && (
                  <label className="field" style={{ marginTop: 4, maxWidth: 360 }}>
                    <span className="small muted">Nudge it within the shared range</span>
                    <input type="range" min={oneTemp.range[0]} max={oneTemp.range[1]} step={1} value={oneTemp.temp} onChange={(e) => setPlan({ ...plan, sharedTemp: Number(e.target.value) })} />
                  </label>
                )}
                <div className="small muted">
                  The project sets every filament to this temperature and flow, so the slicer doesn't fight it. Lower in a filament's range means less flow: it's scaled down to 60% at the bottom, a rule of thumb until you Attune the pair.
                  {oneTemp.unknown.length > 0 && ` No temperature data for ${oneTemp.unknown.join(", ")}, so it isn't counted.`}
                </div>
              </>
            ) : (
              <div className="small warn-text" style={{ marginTop: 4 }}>⚠ These filaments don't share a nozzle temperature, so they can't print together on {c.nickname}. Swap one for a filament that runs at the same temperature.</div>
            )}
          </div>
        )}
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
            <div className="print-support-grid">
              {materialsInProject.length > 1 && (
                <label className="field">
                  <span className="small muted">The part prints in</span>
                  <select value={mainMaterial} onChange={(e) => setPlan({ ...plan, material: e.target.value })}>
                    {[...new Set([mainMaterial, ...materialsInProject])].filter(Boolean).map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                </label>
              )}
              {inProject.length > 1 && (
                <label className="field">
                  <span className="small muted">The interface prints with</span>
                  <select value={supportSlot ? slotKey(supportSlot.f, supportSlot.slot) : ""} onChange={(e) => setPlan({ ...plan, support: { ...(plan.support ?? {}), slot: e.target.value || undefined } })}>
                    {!supportSlot && <option value="">Pick a slot</option>}
                    {[...fits].sort((x, y) => Number(y.fit.ok) - Number(x.fit.ok)).map((x) => (
                      <option key={slotKey(x.f, x.slot)} value={slotKey(x.f, x.slot)} disabled={!x.fit.ok && slotKey(x.f, x.slot) !== plan.support?.slot}>
                        {x.fit.ok ? "✓ " : ""}
                        {labelOf(x.f, x.slot)} · {nameOf(x.what!.reagent)} {x.what!.color}
                        {x.fit.ok ? "" : ` (${x.fit.why})`}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {supportSlot && supportFit?.ok && supportFit.pair && (
              <div className="small muted" style={{ marginTop: 4 }}>
                ✓ {materialOf(reagentOf(supportSlot.what!.reagent)) || supportFit.pair.interface} works as the interface for your {mainMaterial} on {c.nickname}: {supportFit.pair.kind === "different material" ? "the two don't bond, so it peels away" : supportFit.pair.kind}.
                {supportFit.pair.conditional ? ` ${supportFit.pair.conditional}` : supportFit.pair.level === "draft" ? " (Not tested yet.)" : ""}
                {supportFit.shared && ` On ${c.nickname} both print at one temperature: set both to ${supportFit.shared[0] === supportFit.shared[1] ? supportFit.shared[0] : `${supportFit.shared[0]}–${supportFit.shared[1]}`} °C.`}
                {supportFit.shared && supportFit.shared[1] - supportFit.shared[0] < 15 && <span className="warn-text"> ⚠ That's a narrow window: test it first.</span>}
                {supportFit.pair.tips && <div className="small muted">Tips: {supportFit.pair.tips}</div>}
              </div>
            )}
            {supportSlot && supportFit && !supportFit.ok && <div className="small warn-text" style={{ marginTop: 4 }}>⚠ {nameOf(supportSlot.what!.reagent)} isn't a good interface here: {supportFit.why}.</div>}
            {!mixed.ok && (
              <div className="small muted" style={{ marginTop: 4 }}>
                {c.nickname} can't mix temperatures in one print{mixed.why ? `: ${mixed.why}` : "."} Only support filaments made for {mainMaterial || "the part's material"} are offered.
              </div>
            )}
            {supportSlot && supportSlot.what!.planned && !supportSlot.what!.spool && (
              <div className="small warn-text" style={{ marginTop: 4 }}>
                Load {nameOf(supportSlot.what!.reagent)} {supportSlot.what!.color} into {labelOf(supportSlot.f, supportSlot.slot)} before printing.
              </div>
            )}
            {!supportCandidates.length && (
              <div className="notice small" style={{ marginTop: 6 }}>
                ⚠ None of the filaments in this project makes a good interface for {mainMaterial || "the part"} on {c.nickname}.
                {emptySlots.length ? (
                  <>
                    {" "}Plan one for an empty slot:
                    <div className="actions" style={{ marginTop: 6, flexWrap: "wrap" }}>
                      <select aria-label="Interface filament" value={supPick.fil} onChange={(e) => setSupPick({ ...supPick, fil: e.target.value })}>
                        <option value="">Pick a filament…</option>
                        {supportOptions.map((o) => (
                          <option key={`${o.reagent}|${o.color}`} value={`${o.reagent}|${o.color}`} disabled={!o.fit.ok}>
                            {o.fit.ok ? "✓ " : ""}
                            {nameOf(o.reagent)} {o.color}
                            {o.fit.ok ? "" : ` (${o.fit.why})`}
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
                  <> Every slot is in use: change one above to {supportOptions.find((o) => o.fit.ok) ? `a filament like ${nameOf(supportOptions.find((o) => o.fit.ok)!.reagent)}` : "a support filament"}, then pick it here.</>
                )}
              </div>
            )}
          </div>
        )}
      </section>

    </div>
  );
}
