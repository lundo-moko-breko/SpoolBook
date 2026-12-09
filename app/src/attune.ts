// Attunement: calibration for one printer + filament + nozzle (spec §4.4).
// The tests are the ones in OrcaSlicer's (and Bambu Studio's) Calibration
// menu; SpoolBook suggests the test values, does the maths on what you read
// off the print, and keeps the result with its history.

import { useEffect, useState } from "react";
import { api } from "./api";
import type { CatalogPrinter, Companion, Reagent, StoredRecord } from "./types";
import { slugify } from "./util";

export interface Attuned {
  flow_ratio?: number;
  pressure_advance?: number;
  max_volumetric_speed?: number;
  nozzle_temp?: number;
  retraction_length?: number;
  retraction_speed?: number;
}
export type AttuneField = keyof Attuned;

export interface AttuneEntry {
  at: string;
  field: AttuneField;
  value: number | null;
  previous?: number | null;
  /** The test, e.g. "Flow rate, pass 1", or "Undo" / "Typed in". */
  method: string;
  /** What was read off the print, e.g. "block +5" or "height 12.5 mm". */
  read?: string;
  note?: string;
  spool?: string;
  /** The slicer the test was printed from, e.g. "orcaslicer". */
  slicer?: string;
  /** The test, e.g. "flow1". */
  test?: TestId;
}

export interface AttunementRecord {
  id: string;
  schema?: number;
  companion: string;
  reagent: string;
  /** "0.4 mm hardened steel" */
  nozzle: string;
  nozzle_size: number;
  nozzle_type?: string;
  current: Attuned;
  history: AttuneEntry[];
  [k: string]: unknown;
}

export const FIELDS: { id: AttuneField; label: string; unit: string; digits: number }[] = [
  { id: "nozzle_temp", label: "Temperature", unit: "°C", digits: 0 },
  { id: "flow_ratio", label: "Flow ratio", unit: "", digits: 3 },
  { id: "pressure_advance", label: "Pressure advance", unit: "", digits: 4 },
  { id: "max_volumetric_speed", label: "Max flow", unit: "mm³/s", digits: 1 },
  { id: "retraction_length", label: "Retraction", unit: "mm", digits: 2 },
  { id: "retraction_speed", label: "Retraction speed", unit: "mm/s", digits: 0 },
];

export const fmtField = (f: AttuneField, v: number | null | undefined) => {
  const m = FIELDS.find((x) => x.id === f)!;
  if (v === null || v === undefined || !Number.isFinite(v)) return "–";
  return `${Number(v.toFixed(m.digits))}${m.unit ? ` ${m.unit}` : ""}`;
};

export const attuneId = (companion: string, reagent: string, size: number, type?: string) =>
  slugify(`${companion} ${reagent} ${size} ${type ?? ""}`).slice(0, 140).replace(/-+$/, "");

export const nozzleLabel = (size: number, type?: string, typeLabel?: (t?: string) => string) =>
  `${size} mm${type ? ` ${(typeLabel ? typeLabel(type) : type).toLowerCase()}` : ""}`;

/** Material family in lower case: "pla", "petg", "tpu"... */
function fam(r?: Reagent): string {
  return `${r?.family ?? r?.material ?? ""}`.toLowerCase();
}
const has = (r: Reagent | undefined, ...xs: string[]) => xs.some((x) => fam(r).includes(x));

// ---- the tests ----

export type TestId = "temp" | "flow1" | "flow2" | "pa" | "mvs" | "retraction";

export interface TestSetup {
  /** What to set in the slicer's Calibration dialog. */
  settings: [string, string][];
  /** What to look for on the print. */
  look: string;
}

export interface TestDef {
  id: TestId;
  name: string;
  field: AttuneField;
  menu: string;
  /** What you read off the print. */
  input: { label: string; unit?: string; step: number; placeholder?: string };
  /** Extra numbers you can change to match what you set in the slicer. */
  params?: { id: string; label: string; step: number }[];
  setup: (ctx: TestCtx) => TestSetup & { params?: Record<string, number> };
  /** The calibrated value from what you read and the current value. */
  result: (read: number, ctx: TestCtx, params: Record<string, number>) => number;
}

export interface TestCtx {
  reagent?: Reagent;
  /** The value now (calibrated, else the filament's data, else a usual default). */
  current: Attuned;
  bowden: boolean;
  nozzle: number;
}

const round = (v: number, d: number) => Number(v.toFixed(d));

function tempRange(r?: Reagent): [number, number] {
  const n = r?.nozzle_temp;
  if (n?.min && n?.max) return [n.min, n.max];
  if (has(r, "petg", "pet")) return [230, 260];
  if (has(r, "abs", "asa")) return [240, 270];
  if (has(r, "pc")) return [260, 290];
  if (has(r, "pa", "nylon")) return [260, 290];
  if (has(r, "tpu", "tpe")) return [210, 240];
  return [190, 230];
}

function typicalMvs(r?: Reagent): number {
  if (has(r, "tpu", "tpe")) return 6;
  if (has(r, "petg", "pet")) return 18;
  if (has(r, "abs", "asa")) return 22;
  if (has(r, "pc", "pa", "nylon")) return 16;
  return 22;
}

export const TESTS: TestDef[] = [
  {
    id: "temp",
    name: "Temperature tower",
    field: "nozzle_temp",
    menu: "Calibration › Temperature",
    input: { label: "Best looking block", unit: "°C", step: 5 },
    setup: ({ reagent }) => {
      const [lo, hi] = tempRange(reagent);
      return {
        settings: [["Start temp", `${hi} °C`], ["End temp", `${lo} °C`], ["Temp step", "5 °C"]],
        look: "Pick the block with the cleanest overhangs and bridges, the least stringing, and layers that won't snap apart when you bend the tower.",
      };
    },
    result: (read) => read,
  },
  {
    id: "flow1",
    name: "Flow rate, pass 1",
    field: "flow_ratio",
    menu: "Calibration › Flow rate › Pass 1",
    input: { label: "Smoothest block's number", step: 5, placeholder: "e.g. 5 or -5" },
    params: [{ id: "base", label: "Flow ratio the test was printed with", step: 0.001 }],
    setup: ({ current }) => ({
      settings: [["Nothing to set", "the test uses the flow ratio in the filament preset you picked"]],
      look: "The blocks are marked -20 to +20. Pick the one with the smoothest, fully closed top with no ridges. Between two, take the middle. Check that the flow ratio below matches the preset's.",
      params: { base: current.flow_ratio ?? 0.98 },
    }),
    result: (read, _ctx, p) => round(((p.base || 0.98) * (100 + read)) / 100, 3),
  },
  {
    id: "flow2",
    name: "Flow rate, pass 2",
    field: "flow_ratio",
    menu: "Calibration › Flow rate › Pass 2",
    input: { label: "Smoothest block's number", step: 1, placeholder: "e.g. -3" },
    params: [{ id: "base", label: "Flow ratio the test was printed with", step: 0.001 }],
    setup: ({ current }) => ({
      settings: [["First", "put pass 1's flow ratio into the filament preset (or cast it from SpoolBook)"]],
      look: "Fine tuning after pass 1: the blocks are marked -9 to 0. Pick the smoothest top.",
      params: { base: current.flow_ratio ?? 0.98 },
    }),
    result: (read, _ctx, p) => round(((p.base || 0.98) * (100 + read)) / 100, 3),
  },
  {
    id: "pa",
    name: "Pressure advance",
    field: "pressure_advance",
    menu: "Calibration › Pressure advance (Pattern)",
    input: { label: "Best value", step: 0.001, placeholder: "e.g. 0.04" },
    params: [
      { id: "height", label: "Or, for the tower: height of the best part (mm)", step: 0.5 },
      { id: "start", label: "Tower start PA", step: 0.001 },
      { id: "step", label: "Tower PA step per mm", step: 0.001 },
    ],
    setup: ({ bowden, reagent }) => {
      const soft = has(reagent, "tpu", "tpe");
      const end = bowden ? 1 : soft ? 0.2 : 0.1;
      const step = bowden ? 0.02 : 0.002;
      return {
        settings: [["Method", "Pattern (or Line, or Tower)"], ["Start PA", "0"], ["End PA", `${end}`], ["PA step", `${step}`]],
        look: "On the pattern or lines, pick the value where corners are sharp and lines are even, without gaps or bulges. On a tower, measure the height where corners look best.",
        params: { height: 0, start: 0, step: bowden ? 0.02 : 0.002 },
      };
    },
    result: (read, _ctx, p) => (p.height > 0 ? round(p.start + p.height * p.step, 4) : round(read, 4)),
  },
  {
    id: "mvs",
    name: "Max flow (volumetric speed)",
    field: "max_volumetric_speed",
    menu: "Calibration › Max flowrate",
    input: { label: "Height where it starts to fail", unit: "mm", step: 0.5 },
    params: [
      { id: "start", label: "Start volumetric speed", step: 0.5 },
      { id: "step", label: "Step per mm", step: 0.1 },
      { id: "margin", label: "Keep this % of it (safety margin)", step: 5 },
    ],
    setup: ({ reagent, nozzle }) => {
      const top = Math.round(typicalMvs(reagent) * 1.5 * (nozzle / 0.4));
      return {
        settings: [["Start volumetric speed", "5 mm³/s"], ["End volumetric speed", `${top} mm³/s`], ["Step", "0.5 mm³/s"]],
        look: "Find the height where the wall turns rough, gaps appear or the extruder clicks, and measure it with calipers.",
        params: { start: 5, step: 0.5, margin: 90 },
      };
    },
    result: (read, _ctx, p) => round((p.start + read * p.step) * ((p.margin || 100) / 100), 1),
  },
  {
    id: "retraction",
    name: "Retraction",
    field: "retraction_length",
    menu: "Calibration › Retraction test",
    input: { label: "Length where stringing stops", unit: "mm", step: 0.1 },
    setup: ({ bowden }) => ({
      settings: [["Start retraction length", "0 mm"], ["End retraction length", bowden ? "6 mm" : "2 mm"], ["Step", bowden ? "0.2 mm" : "0.1 mm"]],
      look: "The length changes up the tower. Find the lowest point where stringing stops, and work out its length from the start, step and height (see the slicer's note for the test).",
    }),
    result: (read) => round(read, 2),
  },
];

/** Where to find the test in a slicer. Bambu Studio and its forks name some tests differently. */
export function menuIn(test: TestDef, slicer?: { id: string; name: string }): string {
  if (!slicer || slicer.id === "orcaslicer" || slicer.id.startsWith("creality") || slicer.id.startsWith("elegoo")) return test.menu;
  const bambu: Record<TestId, string> = {
    temp: "Calibration › Temperature",
    flow1: "Calibration › Flow Rate (coarse, or pass 1)",
    flow2: "Calibration › Flow Rate (fine, or pass 2)",
    pa: "Calibration › Flow Dynamics (its name for pressure advance), manual",
    mvs: "Calibration › Max Volumetric Speed, manual",
    retraction: "Calibration › Retraction",
  };
  return bambu[test.id];
}

// ---- loading, saving ----

let cache: StoredRecord<AttunementRecord>[] | null = null;
let loading: Promise<void> | null = null;
const subs = new Set<(r: StoredRecord<AttunementRecord>[]) => void>();

export async function reloadAttunements(): Promise<StoredRecord<AttunementRecord>[]> {
  try {
    const { records } = await api.listRecords<AttunementRecord>("attunement");
    cache = records;
  } catch {
    cache = cache ?? [];
  }
  for (const f of subs) f(cache!);
  return cache!;
}

/** Every calibration in the library, kept fresh after saves. */
export function useAttunements(): StoredRecord<AttunementRecord>[] {
  const [list, setList] = useState<StoredRecord<AttunementRecord>[]>(cache ?? []);
  useEffect(() => {
    subs.add(setList);
    if (!cache) {
      loading ??= reloadAttunements().then(() => { loading = null; });
    } else setList(cache);
    return () => { subs.delete(setList); };
  }, []);
  return list;
}

/** Records a new calibrated value (or several), keeping the history. */
export async function recordAttunement(
  existing: StoredRecord<AttunementRecord> | undefined,
  base: Pick<AttunementRecord, "id" | "companion" | "reagent" | "nozzle" | "nozzle_size" | "nozzle_type">,
  changes: { field: AttuneField; value: number | null; method: string; read?: string; note?: string; spool?: string; slicer?: string; test?: TestId }[],
): Promise<void> {
  const rec: AttunementRecord = existing
    ? { ...existing.record }
    : { id: base.id, schema: 1, companion: base.companion, reagent: base.reagent, nozzle: base.nozzle, nozzle_size: base.nozzle_size, ...(base.nozzle_type ? { nozzle_type: base.nozzle_type } : {}), current: {}, history: [] };
  const at = new Date().toISOString();
  const current = { ...rec.current };
  const history = [...(rec.history ?? [])];
  for (const c of changes) {
    const previous = current[c.field] ?? null;
    if (c.value === null) delete current[c.field];
    else current[c.field] = c.value;
    history.push({ at, field: c.field, value: c.value, previous, method: c.method, ...(c.read ? { read: c.read } : {}), ...(c.note ? { note: c.note } : {}), ...(c.spool ? { spool: c.spool } : {}), ...(c.slicer ? { slicer: c.slicer } : {}), ...(c.test ? { test: c.test } : {}) });
  }
  await api.saveRecord("attunement", { ...rec, current, history } as AttunementRecord, existing?.path, existing?.version);
  await reloadAttunements();
}

/** Puts a field back to what it was before its last change. */
export async function undoLast(rec: StoredRecord<AttunementRecord>, field: AttuneField): Promise<void> {
  const last = [...rec.record.history].reverse().find((h) => h.field === field);
  if (!last) return;
  await recordAttunement(rec, rec.record, [{ field, value: last.previous ?? null, method: "Undo" }]);
}

export async function removeAttunement(rec: StoredRecord<AttunementRecord>): Promise<void> {
  await api.deleteRecord(rec.path, rec.version);
  await reloadAttunements();
}

/**
 * The calibration for a slicer printer preset ("Bambu Lab A1 0.4 nozzle"):
 * one of your printers of that model, the filament, and that nozzle size.
 */
export function attunedFor(
  list: StoredRecord<AttunementRecord>[],
  reagentId: string,
  printerPreset: string,
  companions: Companion[],
  catalog: Map<string, CatalogPrinter>,
): Attuned | undefined {
  const size = Number(/(\d+(?:\.\d+)?)\s*nozzle/i.exec(printerPreset)?.[1] ?? NaN);
  const p = printerPreset.toLowerCase();
  const mine = companions.filter((c) => {
    const cat = c.catalog_id ? catalog.get(c.catalog_id) : undefined;
    return (cat?.machine_presets ?? []).some((m) => m.toLowerCase() === p) || (!!c.model && p.includes(c.model.toLowerCase()));
  });
  const hits = list.filter((a) => a.record.reagent === reagentId && mine.some((c) => c.id === a.record.companion) && (!Number.isFinite(size) || a.record.nozzle_size === size));
  // The most recently changed one wins when you have two of the same printer.
  const last = (a: StoredRecord<AttunementRecord>) => a.record.history?.[a.record.history.length - 1]?.at ?? "";
  const best = hits.sort((a, b) => last(b).localeCompare(last(a)))[0];
  // Temperature holds for any nozzle on the printer (spec §6, "Where settings live"): take it from another nozzle when this one has none.
  const temp = best?.record.current?.nozzle_temp ?? list
    .filter((a) => a.record.reagent === reagentId && a.record.current?.nozzle_temp !== undefined && (best ? a.record.companion === best.record.companion : mine.some((c) => c.id === a.record.companion)))
    .sort((a, b) => last(b).localeCompare(last(a)))[0]?.record.current?.nozzle_temp;
  const out = { ...(best?.record.current ?? {}), ...(temp !== undefined ? { nozzle_temp: temp } : {}) };
  return Object.keys(out).length ? out : undefined;
}
