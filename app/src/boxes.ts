import { api } from "./api";
import { loadSpool, placesWithin, today, updateSpool, type SpoolRec } from "./spools";
import type { LabelTarget, Place, StoredRecord } from "./types";
import type { Workshop } from "./workshop";

export type PlaceRec = StoredRecord<Place>;

/** Spools kept in a box, and the one feeding a printer from it while docked. */
export function boxSpools(ws: Workshop, id: string): SpoolRec[] {
  return ws.spools.filter((s) => !s.record.emptied && (s.record.location?.place === id || s.record.location?.box === id));
}

/** Whether a box may go to a target: not into itself or anything inside it. */
export function canHold(ws: Workshop, box: string, t: LabelTarget | null): boolean {
  if (!t || t.kind !== "place") return true;
  return t.id !== box && !placesWithin(ws.places, box).has(t.id);
}

const savePlace = (p: PlaceRec, rec: Place) => api.saveRecord("place", rec, p.path, p.version).then(() => {});

/**
 * Moves a box (a dry box, a cereal-box dry box, a shelf...) with everything
 * in it. To a place or the shelf: it sits there (and undocks). To a printer
 * slot: it docks there, and `feeding` (one of its spools) loads into the slot,
 * going back into the box when the box moves on.
 */
export async function moveBox(ws: Workshop, box: PlaceRec, t: LabelTarget | null, feeding?: SpoolRec): Promise<void> {
  const id = box.record.id;
  // Leaving a dock: the spool that was feeding goes back into the box.
  for (const s of ws.spools) {
    if (s.record.location?.box === id && s.record.location.companion && !s.record.emptied) {
      await updateSpool(s, { location: { place: id }, moved: today() });
    }
  }
  const rec: Place = { ...box.record };
  delete rec.docked;
  if (!t) delete rec.in;
  else if (t.kind === "place") rec.in = t.id;
  else if (t.kind === "slot") rec.docked = { companion: t.id, feed: t.feed, slot: t.slot ?? 1 };
  await savePlace(box, rec);
  if (t?.kind === "slot" && feeding) {
    await ws.reload();
    const c = ws.companions.find((x) => x.record.id === t.id);
    const s = ws.spools.find((x) => x.record.id === feeding.record.id);
    if (c && s) await loadSpool(ws.spools, ws.places, s, c.record, t.feed ?? "", t.slot ?? 1, false, id);
  }
}

/** Puts a box back as it was (for Undo): where it sat or was docked, and its spools' places. */
export async function restoreBox(ws: Workshop, before: Place, spools: { id: string; location?: SpoolRec["record"]["location"] }[]) {
  const p = ws.places.find((x) => x.record.id === before.id);
  if (p) await savePlace(p, before);
  for (const b of spools) {
    const s = ws.spools.find((x) => x.record.id === b.id);
    if (!s) continue;
    if (b.location) await updateSpool(s, { location: b.location });
    else await updateSpool(s, {}, ["location"]);
  }
}
