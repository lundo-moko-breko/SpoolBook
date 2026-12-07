// Sites, rooms and default shelves, and "where I am now" on this device.
//
// A site is a building or address (Home, Workshop A). Rooms, shelves and boxes
// sit inside it. Any shelf, cabinet or rack can be the default for its site or
// room: new spools go there when you don't say. Spools that have never been put
// anywhere count as on the library's default shelf (the default site's).
import { useEffect, useState } from "react";
import { feedsOf, placeParents } from "./spools";
import type { Companion, Place, SpoolRecord, StoredRecord } from "./types";

type Places = StoredRecord<Place>[];

/** Kinds that are areas, not storage: they hold shelves but aren't a default shelf. */
export const AREA_KINDS = new Set(["site", "room"]);
/** Kinds a printer (or a feed) can sit in. A dryer or a dry box is for spools. */
export const STANDS = new Set(["site", "room", "shelf", "cabinet", "other"]);

const rec = (places: Places, id?: string) => (id ? places.find((p) => p.record.id === id)?.record : undefined);

/** The site a place is in (itself when it is one). */
export function siteOf(places: Places, id?: string): Place | undefined {
  const p = rec(places, id);
  if (!p) return undefined;
  if (p.kind === "site") return p;
  return placeParents(places, p.id).find((x) => x.kind === "site");
}

/** The nearest site or room around a place: what it is the default for. */
export function areaOf(places: Places, id: string): Place | undefined {
  return [...placeParents(places, id)].reverse().find((x) => AREA_KINDS.has(x.kind));
}

/** The site new things go to when nothing else says: the one marked default, else the only one. */
export function defaultSite(places: Places): Place | undefined {
  const sites = places.filter((p) => p.record.kind === "site");
  return (sites.find((p) => p.record.default) ?? (sites.length === 1 ? sites[0] : undefined))?.record;
}

/**
 * The default shelf for a site or room (or the whole library): the nearest
 * place inside it marked default. A room with none uses its site's.
 */
export function defaultShelf(places: Places, at?: string): Place | undefined {
  const marked = places.filter((p) => p.record.default && !AREA_KINDS.has(p.record.kind)).map((p) => p.record);
  if (!marked.length) return undefined;
  const scope = at ?? defaultSite(places)?.id;
  if (!scope) return marked.find((p) => !siteOf(places, p.id)) ?? marked[0];
  const inScope = marked
    .map((p) => ({ p, depth: placeParents(places, p.id).map((x) => x.id).reverse().indexOf(scope) }))
    .filter((x) => x.depth >= 0)
    .sort((a, b) => a.depth - b.depth);
  if (inScope.length) return inScope[0].p;
  const up = rec(places, scope);
  if (up?.kind === "room") {
    const site = siteOf(places, up.id);
    if (site) return defaultShelf(places, site.id);
  }
  return at ? undefined : marked[0];
}

/** Whether a place is a site or room's own (or sits anywhere inside it). */
export function placeIn(places: Places, id: string | undefined, scope: string): boolean {
  if (!id) return false;
  return id === scope || placeParents(places, id).some((p) => p.id === scope);
}

/** The place a spool is in, counting printers' places and the default shelf. */
export function spoolPlace(places: Places, companions: StoredRecord<Companion>[], s: SpoolRecord): string | undefined {
  const l = s.location;
  if (!l) return defaultShelf(places)?.id;
  if (l.place) return l.place;
  if (l.box) return l.box;
  const c = companions.find((x) => x.record.id === l.companion)?.record;
  if (!c) return undefined;
  return feedsOf(c).find((f) => f.id === l.feed)?.in ?? c.in;
}

/** Sites and rooms to filter by, sites first with their rooms under them. */
export function areas(places: Places): { id: string; label: string }[] {
  const all = places.filter((p) => AREA_KINDS.has(p.record.kind)).map((p) => p.record);
  const depth = (p: Place) => placeParents(places, p.id).filter((x) => AREA_KINDS.has(x.kind)).length;
  const path = (p: Place) => [...placeParents(places, p.id).filter((x) => AREA_KINDS.has(x.kind)).map((x) => x.name), p.name].join("/").toLowerCase();
  return all.sort((a, b) => path(a).localeCompare(path(b))).map((p) => ({ id: p.id, label: `${"  ".repeat(depth(p))}${p.name}` }));
}

// ---- where I am now: a per-device choice, like the time zone ----

const KEY = "spoolbook.here";
const EVENT = "spoolbook-here";

/** The site or room this device is in now ("" = not set). */
export function here(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function setHere(id: string) {
  try {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: it lasts until the page reloads */
  }
  window.dispatchEvent(new Event(EVENT));
}

/** Where this device is now, kept up to date across the app. Drops a place that was removed. */
export function useHere(places: Places): [string, (id: string) => void] {
  const [id, setId] = useState(here);
  useEffect(() => {
    const on = () => setId(here());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  const valid = id && places.some((p) => p.record.id === id) ? id : "";
  return [valid, setHere];
}

/** Lists show this area first: on a phone, where you are; on a computer, everything. */
export const phoneWidth = () => typeof window !== "undefined" && window.matchMedia?.("(max-width: 599px)").matches;
