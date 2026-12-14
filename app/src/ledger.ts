// Costs, weighings and the Journal (spec §4.2e). All optional.
import { api } from "./api";
import type { JournalEntry, JournalIssue, SpoolRecord, StoredRecord, WeighStep, Weighing } from "./types";
import type { Workshop } from "./workshop";
import { today, updateSpool, type SpoolRec } from "./spools";

// ---- money ------------------------------------------------------------------

export function money(n: number | undefined, currency: string): string {
  if (n === undefined || !Number.isFinite(n)) return "–";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(n);
  } catch {
    return `${n.toFixed(2)} ${currency}`;
  }
}

/** Currencies offered first; any ISO code works. */
export const CURRENCIES = ["USD", "CAD", "EUR", "GBP", "AUD", "NZD", "JPY", "CHF", "SEK", "NOK", "DKK", "PLN", "CZK", "CNY", "INR", "BRL", "MXN"];

/**
 * What a spool cost: what you paid, else the filament's usual price, else the
 * price a store showed for that color (in your currency), with the day
 * it was seen in `seen`.
 */
export function spoolPrice(
  ws: Pick<Workshop, "stashById"> & Partial<Pick<Workshop, "reagentById" | "currency">>,
  s: SpoolRecord,
): { price?: number; usual: boolean; seen?: string } {
  if (s.price !== undefined) return { price: s.price, usual: false };
  const p = ws.stashById.get(s.reagent_id)?.record.price;
  if (p !== undefined) return { price: p, usual: true };
  const store = storePrice(ws, s.reagent_id, s.color);
  return store ? { price: store.price, usual: true, seen: store.seen } : { usual: false };
}

/** What a store charged for a color when last seen, from the catalog. */
export function storePrice(
  ws: Partial<Pick<Workshop, "reagentById" | "currency">>,
  reagentId: string,
  color: string,
): { price: number; seen: string } | undefined {
  const r = ws.reagentById?.get(reagentId)?.reagent;
  const c = r?.colors?.find((x) => x.name.toLowerCase() === color.toLowerCase());
  const want = ws.currency ?? "USD";
  const hit = c?.retail?.find((x) => x.price && x.price.currency === want);
  if (!hit?.price) return undefined;
  const store = hit.store === "microcenter" ? "Micro Center" : hit.store;
  return { price: hit.price.now, seen: `${store} price seen ${hit.price.seen}` };
}

export const perKg = (price: number | undefined, grams: number | undefined) =>
  price !== undefined && grams ? (price / grams) * 1000 : undefined;

/** The value of the filament still on your spools, and what you paid for spools you know the price of. */
export function shelfValue(ws: Pick<Workshop, "stashById" | "spools"> & Partial<Pick<Workshop, "reagentById" | "currency">>): { value: number; priced: number; unpriced: number } {
  let value = 0;
  let priced = 0;
  let unpriced = 0;
  for (const s of ws.spools) {
    if (s.record.emptied) continue;
    const { price } = spoolPrice(ws, s.record);
    if (price === undefined) {
      unpriced++;
      continue;
    }
    priced++;
    const full = s.record.weight_g ?? 1000;
    const left = s.record.remaining_g ?? full;
    value += price * Math.min(1, left / full);
  }
  return { value, priced, unpriced };
}

// ---- weighing ---------------------------------------------------------------

export const STEP_LABEL: Record<WeighStep, string> = {
  added: "When added",
  opened: "When opened",
  stored: "Put away",
  check: "Check",
  used_up: "Used up (empty spool)",
};

/**
 * Records a reading and updates what's left. A used-up spool's reading is the
 * empty spool, which becomes its spool weight.
 */
export async function addWeighing(s: SpoolRec, step: WeighStep, gross: number, tare?: number, extra: Partial<SpoolRecord> = {}): Promise<void> {
  const r = s.record;
  const w: Weighing =
    step === "used_up"
      ? { at: new Date().toISOString(), step, gross_g: gross, tare_g: gross, net_g: 0, source: "manual" }
      : { at: new Date().toISOString(), step, gross_g: gross, ...(tare !== undefined ? { tare_g: tare, net_g: Math.max(0, gross - tare) } : {}), source: "manual" };
  const patch: Partial<SpoolRecord> = { weighings: [...(r.weighings ?? []), w], ...extra };
  if (step === "used_up") patch.spool_weight_g = gross;
  else if (w.net_g !== undefined) {
    patch.remaining_g = w.net_g;
    patch.spool_weight_g = tare;
    patch.opened = r.opened ?? (step === "added" ? undefined : today());
    if (patch.opened === undefined) delete patch.opened;
  }
  await updateSpool(s, patch);
}

/** What a spool's weighings say now: grams left from the latest reading, and the empty spool's weight. */
function fromWeighings(list: Weighing[]): { patch: Partial<SpoolRecord>; drop: (keyof SpoolRecord)[] } {
  const patch: Partial<SpoolRecord> = { weighings: list };
  const drop: (keyof SpoolRecord)[] = [];
  const net = [...list].reverse().find((w) => w.step !== "used_up" && w.net_g !== undefined);
  if (net?.net_g !== undefined) patch.remaining_g = net.net_g;
  else drop.push("remaining_g");
  const empty = [...list].reverse().find((w) => w.step === "used_up") ?? [...list].reverse().find((w) => w.tare_g !== undefined);
  if (empty) patch.spool_weight_g = empty.step === "used_up" ? empty.gross_g : empty.tare_g;
  return { patch, drop };
}

/** Corrects a reading typed wrong (`i` counts from the oldest). The grams left follow the latest reading. */
export async function editWeighing(s: SpoolRec, i: number, gross: number, tare?: number): Promise<void> {
  const list = [...(s.record.weighings ?? [])];
  const w = list[i];
  if (!w) return;
  const t = w.step === "used_up" ? undefined : tare;
  list[i] =
    w.step === "used_up"
      ? { ...w, gross_g: gross, tare_g: gross, net_g: 0, was_gross_g: w.was_gross_g ?? w.gross_g }
      : { ...w, gross_g: gross, ...(t !== undefined ? { tare_g: t, net_g: Math.max(0, gross - t) } : { tare_g: undefined, net_g: undefined }), was_gross_g: w.was_gross_g ?? w.gross_g };
  for (const k of ["tare_g", "net_g"] as const) if (list[i][k] === undefined) delete list[i][k];
  const { patch, drop } = fromWeighings(list);
  await updateSpool(s, patch, drop);
}

/** Takes a wrong reading out of the history. */
export async function removeWeighing(s: SpoolRec, i: number): Promise<void> {
  const list = (s.record.weighings ?? []).filter((_, j) => j !== i);
  const { patch, drop } = fromWeighings(list);
  await updateSpool(s, patch, drop);
}

// ---- journal ----------------------------------------------------------------

export const ISSUES: { id: JournalIssue; label: string }[] = [
  { id: "tangle", label: "Tangle or knot" },
  { id: "brittle", label: "Brittle, snapped" },
  { id: "wet", label: "Wet (popping, stringy)" },
  { id: "clog", label: "Clog or jam" },
  { id: "adhesion", label: "Bed adhesion" },
  { id: "stringing", label: "Stringing" },
  { id: "warping", label: "Warping" },
  { id: "diameter", label: "Diameter off" },
  { id: "color", label: "Color not as shown" },
  { id: "spool", label: "Spool problem (fit, cardboard dust)" },
  { id: "feed", label: "Feeding problem (AMS, buffer)" },
  { id: "other", label: "Other" },
];
export const issueLabel = (i?: JournalIssue) => ISSUES.find((x) => x.id === i)?.label ?? "";
export const SEVERITY = ["", "Minor", "Failed a print", "Ruined or unusable"];

/** A new Journal entry's record, with a fresh id unless given one. */
export function journalRecord(e: { text?: string; issue?: JournalIssue; severity?: 1 | 2 | 3; links: JournalEntry["links"]; at?: string }, id?: string): JournalEntry {
  const at = e.at ?? today();
  const rec: JournalEntry = { ...e, links: { ...e.links }, id: id ?? `${at}-${Math.random().toString(36).slice(2, 8)}`, at };
  if (!rec.text?.trim()) delete rec.text;
  for (const k of Object.keys(rec.links) as (keyof JournalEntry["links"])[]) if (!rec.links[k]) delete rec.links[k];
  return rec;
}

export async function addJournal(e: { text?: string; issue?: JournalIssue; severity?: 1 | 2 | 3; links: JournalEntry["links"]; at?: string }): Promise<{ path: string; version: string }> {
  const at = e.at ?? today();
  for (let tries = 0; ; tries++) {
    const id = `${at}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      return await api.saveRecord("journal", journalRecord(e, id));
    } catch (err) {
      if (tries > 3 || !String(err).includes("exist")) throw err;
    }
  }
}

export type JournalFilter = Partial<JournalEntry["links"]>;
export const journalFor = (all: StoredRecord<JournalEntry>[], f: JournalFilter) =>
  all.filter((j) => (Object.keys(f) as (keyof JournalFilter)[]).every((k) => !f[k] || j.record.links[k] === f[k]));

/** Issues grouped by a link, e.g. by printer for a filament: [["a1-combo", 3], ...]. */
export function issuesBy(entries: StoredRecord<JournalEntry>[], key: keyof JournalEntry["links"]): [string, number][] {
  const m = new Map<string, number>();
  for (const j of entries) if (j.record.issue) m.set(j.record.links[key] ?? "", (m.get(j.record.links[key] ?? "") ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

/**
 * A warning when a price looks wrong, like 836 typed for 8.36: compared per kg with
 * your other spools of the same filament, else with all your priced spools.
 */
export function priceCheck(ws: Pick<Workshop, "spools" | "currency">, price: number | undefined, grams: number | undefined, reagentId?: string, self?: string): string | undefined {
  const kg = perKg(price, grams ?? 1000);
  if (!kg || !Number.isFinite(kg)) return undefined;
  const others = (same: boolean) =>
    ws.spools
      .filter((s) => s.record.id !== self && (!same || s.record.reagent_id === reagentId))
      .map((s) => perKg(s.record.price, s.record.weight_g ?? 1000))
      .filter((v): v is number => !!v && Number.isFinite(v))
      .sort((a, b) => a - b);
  const list = reagentId && others(true).length ? others(true) : others(false);
  if (!list.length) return kg > 250 ? `${money(kg, ws.currency)} per kg is a lot for filament. Missing a decimal point?` : undefined;
  const mid = list[Math.floor(list.length / 2)];
  if (kg > mid * 5) return `That's ${money(kg, ws.currency)} per kg, far more than your other spools (about ${money(mid, ws.currency)}). Missing a decimal point?`;
  if (kg < mid / 5) return `That's only ${money(kg, ws.currency)} per kg, far less than your other spools (about ${money(mid, ws.currency)}). Is it right?`;
  return undefined;
}

// ---- typed weights ------------------------------------------------------------

/**
 * Grams from what someone typed: "1130", "1130 g", "1.13 kg", "2.5 lb", "40 oz".
 * NaN when it isn't a weight; blank is NaN too.
 */
export function parseGrams(text: string): number {
  const m = text.trim().toLowerCase().replace(",", ".").match(/^(\d+(?:\.\d*)?|\.\d+)\s*(kg|g|lbs?|oz)?$/);
  if (!m) return NaN;
  const n = Number(m[1]);
  const per: Record<string, number> = { kg: 1000, g: 1, lb: 453.592, lbs: 453.592, oz: 28.3495 };
  return Math.round(n * per[m[2] ?? "g"] * 100) / 100;
}

/**
 * A reading that looks like kilograms typed into a grams box: a spool on the
 * scale weighs more than 10 g, and an empty spool more than 5 g. Returns the
 * grams it probably meant, or undefined when it looks fine.
 */
export function looksLikeKg(g: number, kind: "gross" | "tare", tare?: number): number | undefined {
  if (!Number.isFinite(g) || g <= 0) return undefined;
  const small = kind === "tare" ? g < 5 : g < 10 && (tare === undefined || g < tare);
  return small ? Math.round(g * 1000) : undefined;
}
