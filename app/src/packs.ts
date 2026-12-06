import { api } from "./api";
import { gtinKey } from "./labels";
import { addFromBarcode } from "./pages/Scan";
import { packageFor } from "./spools";
import type { PackItem, PackRecord, SpoolRecord, StashFilament, StoredRecord } from "./types";
import { slugify } from "./util";
import type { Workshop } from "./workshop";

/** The pack a box's barcode or product code belongs to, if you've taught it one. */
export function findPack(ws: Pick<Workshop, "packs">, code: string): StoredRecord<PackRecord> | undefined {
  const key = gtinKey(code);
  if (!key) return undefined;
  return ws.packs.find((p) => p.record.codes.some((c) => gtinKey(c) === key));
}

/** Rolls in a pack, all together. */
export const packCount = (p: Pick<PackRecord, "items">) => p.items.reduce((n, it) => n + Math.max(0, it.count), 0);

/** Filament on one roll of an item: what it says, else the catalog's usual spool, else 1 kg. */
export function itemWeight(ws: Pick<Workshop, "reagentById">, it: PackItem): number {
  return it.weight_g ?? packageFor(ws.reagentById.get(it.reagent_id), it.color)?.weight_g ?? 1000;
}

/**
 * The pack's price split over its rolls by how much filament each holds, in
 * cents, so the parts add back up to the whole. One entry per item: the
 * price of one roll of it (the last roll takes the rounding).
 */
export function splitPrice(ws: Pick<Workshop, "reagentById">, p: Pick<PackRecord, "items">, total: number): number[][] {
  const cents = Math.round(total * 100);
  const grams = p.items.map((it) => itemWeight(ws, it));
  const all = p.items.reduce((n, it, i) => n + grams[i] * it.count, 0) || 1;
  let left = cents;
  const out = p.items.map((it, i) =>
    Array.from({ length: it.count }, () => {
      const c = Math.floor((cents * grams[i]) / all);
      left -= c;
      return c;
    }),
  );
  // Hand out the leftover cents one at a time, first rolls first.
  for (const row of out) for (let j = 0; j < row.length && left > 0; j++, left--) row[j]++;
  return out.map((row) => row.map((c) => c / 100));
}

/** A new pack id from its name, not clashing with the ones you have. */
export function newPackId(ws: Pick<Workshop, "packs">, name: string): string {
  const base = slugify(name) || "pack";
  const taken = new Set(ws.packs.map((p) => p.record.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * Adds a spool for every roll in the pack (and each filament and color to
 * your list, with the roll's own barcode when known). `total` is what you
 * paid for the whole pack: split across the rolls. Returns the new spools' ids.
 */
export async function addPack(ws: Workshop, pack: PackRecord, extra: Partial<SpoolRecord> = {}, total?: number): Promise<string[]> {
  const prices = total != null && Number.isFinite(total) && total >= 0 ? splitPrice(ws, pack, total) : null;
  const ids: string[] = [];
  for (let i = 0; i < pack.items.length; i++) {
    const it = pack.items[i];
    const r = ws.reagentById.get(it.reagent_id);
    if (!r) throw new Error(`${it.reagent_id} isn't in the catalog any more. Edit the pack to pick its filament again.`);
    const look = it.hexes && it.hexes.length > 1 ? { hexes: it.hexes, pattern: it.pattern } : undefined;
    const base: Partial<SpoolRecord> = { ...extra, pack: pack.id, ...(it.weight_g ? { weight_g: it.weight_g } : {}) };
    // Same price for every roll of an item? Add them in one go; else one at a time.
    const row = prices?.[i];
    const groups: [number, number | undefined][] = row
      ? row.reduce<[number, number | undefined][]>((g, p) => {
          const last = g[g.length - 1];
          if (last && last[1] === p) last[0]++;
          else g.push([1, p]);
          return g;
        }, [])
      : [[it.count, undefined]];
    for (const [n, price] of groups) {
      const made = await addFromBarcode(await fresh(ws), r, it.color, it.hex, n, it.gtin ? [it.gtin] : [], price != null ? { ...base, price } : base, look);
      ids.push(...made);
    }
  }
  return ids;
}

/** Each add saves the stash and spools: read them fresh so the next one doesn't trip over the last. */
async function fresh(ws: Workshop): Promise<Workshop> {
  const [st, sp] = await Promise.all([api.listRecords<StashFilament>("stash_filament"), api.listRecords<SpoolRecord>("spool")]);
  return { ...ws, stash: st.records, stashById: new Map(st.records.map((s) => [s.record.id, s])), spools: sp.records };
}

/** "4 spools: Cyan, Magenta, Yellow, Black" */
export function packSummary(ws: Pick<Workshop, "reagentById">, p: Pick<PackRecord, "items">): string {
  const n = packCount(p);
  const brands = new Set(p.items.map((it) => it.reagent_id));
  const parts = p.items.map((it) => {
    const r = ws.reagentById.get(it.reagent_id)?.reagent;
    const name = brands.size > 1 && r ? `${r.name} ${it.color}` : it.color;
    return it.count > 1 ? `${it.count}× ${name}` : name;
  });
  return `${n} spool${n === 1 ? "" : "s"}: ${parts.join(", ")}`;
}
