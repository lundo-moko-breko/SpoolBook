import { api } from "./api";
import { appendMove, newUnitId } from "./places.pure";
import { feedsOf, isAt, loadSpool, placesWithin, today, updateSpool, type SpoolRec } from "./spools";
import { now } from "./time";
import type { Companion, Feed, LabelTarget, Place, StoredRecord } from "./types";
import type { Workshop } from "./workshop";

export type PlaceRec = StoredRecord<Place>;
export type CompanionRec = StoredRecord<Companion>;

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

function placeSpotKey(p: Pick<Place, "in" | "docked">): string | undefined {
  if (p.docked) return `slot:${p.docked.companion}#${p.docked.feed ?? ""}#${p.docked.slot ?? 1}`;
  if (p.in) return `place:${p.in}`;
  return undefined;
}

/** Ensures every powered feed unit has a stable `unit.id` before saving. */
export function ensureFeedUnitIds(feeds: Feed[], nowIso = now()): Feed[] {
  return feeds.map((f) => {
    if (f.kind !== "unit" && !f.unit) return f;
    if (f.unit?.id) return f;
    return {
      ...f,
      unit: {
        id: newUnitId(f.name || f.id),
        model: f.unit?.model ?? f.name,
        added_at: f.unit?.added_at ?? nowIso,
        ...(f.unit?.serial ? { serial: f.unit.serial } : {}),
        ...(f.unit?.catalog_id ? { catalog_id: f.unit.catalog_id } : {}),
        ...(f.unit?.moves ? { moves: f.unit.moves } : {}),
      },
    };
  });
}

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
  const prevSpot = placeSpotKey(box.record);
  const rec: Place = { ...box.record };
  delete rec.docked;
  if (!t) delete rec.in;
  else if (t.kind === "place") rec.in = t.id;
  else if (t.kind === "slot") rec.docked = { companion: t.id, feed: t.feed, slot: t.slot ?? 1 };
  const nextSpot = placeSpotKey(rec) ?? "top";
  if (prevSpot !== nextSpot) {
    rec.moves = appendMove(rec.moves, {
      at: now(),
      ...(prevSpot ? { from: prevSpot } : {}),
      to: nextSpot,
    });
  }
  await savePlace(box, rec);
  if (t?.kind === "slot" && feeding) {
    await ws.reload();
    const c = ws.companions.find((x) => x.record.id === t.id);
    const s = ws.spools.find((x) => x.record.id === feeding.record.id);
    if (c && s) await loadSpool(ws.spools, ws.places, s, c.record, t.feed ?? "", t.slot ?? 1, false, id);
  }
}

/**
 * Moves a powered feed unit (AMS, ACE, CFS...) from one printer to another,
 * carrying its slots, desiccant, `unit` identity + move history, and all
 * active spools loaded in its slots. Open tickets & maintenance follow `unit.id`.
 */
export async function moveFeedUnit(
  ws: Workshop,
  fromComp: CompanionRec,
  feedId: string,
  toComp: CompanionRec,
): Promise<void> {
  if (fromComp.record.id === toComp.record.id) return;
  const fromFeeds = ensureFeedUnitIds(feedsOf(fromComp.record));
  const idx = fromFeeds.findIndex((f) => f.id === feedId);
  if (idx < 0) return;

  const moving = fromFeeds[idx];
  const at = now();
  const unitId = moving.unit?.id ?? newUnitId(moving.name || moving.id);
  const movedUnit = {
    ...moving.unit,
    id: unitId,
    model: moving.unit?.model ?? moving.name,
    added_at: moving.unit?.added_at ?? at,
    moves: appendMove(moving.unit?.moves, {
      at,
      from: fromComp.record.id,
      to: toComp.record.id,
    }),
  };

  const toFeeds = ensureFeedUnitIds(feedsOf(toComp.record));
  const usedIds = new Set(toFeeds.map((f) => f.id));
  let nextFeedId = moving.id;
  if (usedIds.has(nextFeedId)) {
    let n = 2;
    while (usedIds.has(`${moving.id}-${n}`)) n++;
    nextFeedId = `${moving.id}-${n}`;
  }

  const movedFeed: Feed = { ...moving, id: nextFeedId, unit: movedUnit };
  const remainingFrom = fromFeeds.filter((_, i) => i !== idx);
  const nextFromFeeds: Feed[] = remainingFrom.length
    ? remainingFrom
    : [{ id: "main", name: "Spool holder", kind: "holder", slots: 1 }];

  const nextFromComp: Companion = {
    ...fromComp.record,
    feeds: nextFromFeeds,
    slots: nextFromFeeds.reduce((n, f) => n + f.slots, 0),
    ...(fromComp.record.ext_feed === feedId ? { ext_feed: undefined } : {}),
    ...(fromComp.record.manual_in_use ? { manual_in_use: fromComp.record.manual_in_use.filter((x) => x !== feedId) } : {}),
  };
  const nextToFeeds = [...toFeeds, movedFeed];
  const nextToComp: Companion = {
    ...toComp.record,
    feeds: nextToFeeds,
    slots: nextToFeeds.reduce((n, f) => n + f.slots, 0),
  };

  await api.saveRecord("companion", nextFromComp, fromComp.path, fromComp.version);
  await api.saveRecord("companion", nextToComp, toComp.path, toComp.version);

  // Move every active spool currently in this feed's slots to the target printer.
  for (const s of ws.spools) {
    if (s.record.emptied) continue;
    const slot = s.record.location?.slot ?? 1;
    if (isAt(s.record, fromComp.record, feedId, slot)) {
      await updateSpool(s, {
        location: {
          ...s.record.location,
          companion: toComp.record.id,
          feed: nextFeedId,
          slot,
        },
        moved: today(),
      });
    }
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
