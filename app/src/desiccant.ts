import { api } from "./api";
import { feedsOf, placeStorage } from "./spools";
import { daysSince, now, showWhen } from "./time";
import type { Companion, Desiccant, Feed, LabelTarget, Place, StoredRecord } from "./types";
import type { Workshop } from "./workshop";

/** Something that holds desiccant: one of your places, or a printer's feed (an AMS, an ACE). */
export interface Holder {
  key: string;
  title: string;
  sub?: string;
  d: Desiccant | undefined;
  /** Change it every this many days. */
  every: number;
  /** Days since it was last changed; null = never recorded. */
  age: number | null;
  due: boolean;
  save: (d: Desiccant) => Promise<void>;
}

export const DEFAULT_EVERY = 30;

/** Dry boxes and vacuum bags start ticked; everything else (printer feeds included) only when you tick it. */
const hasPlace = (p: Place) => p.desiccant?.has ?? placeStorage(p) === "desiccant";
const hasFeed = (f: Feed) => f.desiccant?.has ?? false;

function holder(key: string, title: string, sub: string | undefined, d: Desiccant | undefined, save: (d: Desiccant) => Promise<void>): Holder {
  const every = d?.every_days && d.every_days > 0 ? d.every_days : DEFAULT_EVERY;
  const age = d?.changed ? daysSince(d.changed) : null;
  return { key, title, sub, d, every, age, due: age !== null && age >= every, save };
}

export function placeHolder(p: StoredRecord<Place>, all = false): Holder | null {
  if (!all && !hasPlace(p.record)) return null;
  return holder(`place:${p.record.id}`, p.record.name, undefined, p.record.desiccant, (d) => api.saveRecord("place", { ...p.record, desiccant: d } as Place, p.path, p.version).then(() => {}));
}

export function feedHolder(c: StoredRecord<Companion>, f: Feed, all = false): Holder | null {
  if (!all && !hasFeed(f)) return null;
  return holder(`feed:${c.record.id}:${f.id}`, c.record.nickname, f.name, f.desiccant, (d) =>
    api
      .saveRecord("companion", { ...c.record, feeds: feedsOf(c.record).map((x) => (x.id === f.id ? { ...x, desiccant: d } : x)) } as Companion, c.path, c.version)
      .then(() => {}),
  );
}

/** Everything that holds desiccant, due first. */
export function holders(ws: Workshop): Holder[] {
  const out: Holder[] = [];
  for (const p of ws.places) {
    const h = placeHolder(p);
    if (h) out.push(h);
  }
  for (const c of ws.companions) for (const f of feedsOf(c.record)) {
    const h = feedHolder(c, f);
    if (h) out.push(h);
  }
  return out.sort((a, b) => Number(b.due) - Number(a.due) || (b.age ?? -1) - (a.age ?? -1));
}

/** The holders behind a scanned label: a place, a slot's feed, or every feed of a printer. */
export function holdersAt(ws: Workshop, t: LabelTarget | null): Holder[] {
  if (!t) return [];
  if (t.kind === "place") {
    const p = ws.places.find((x) => x.record.id === t.id);
    const h = p && placeHolder(p);
    return h ? [h] : [];
  }
  const c = ws.companions.find((x) => x.record.id === t.id);
  if (!c || (t.kind !== "slot" && t.kind !== "companion")) return [];
  return feedsOf(c.record)
    .filter((f) => t.kind === "companion" || f.id === (t.feed ?? feedsOf(c.record)[0]?.id))
    .map((f) => feedHolder(c, f))
    .filter((h): h is Holder => !!h);
}

/** "Changed 12 days ago", "Due: 41 days since it was changed", "Not recorded yet". */
export function desiccantText(h: Holder): string {
  if (h.age === null) return "When it was last changed isn't recorded yet.";
  const when = showWhen(h.d!.changed);
  const days = h.age <= 1 ? when : `${h.age} days ago (${when})`;
  return h.due ? `Due: changed ${days}. You change it every ${h.every} days.` : `Changed ${days}. Next in ${h.every - h.age} days.`;
}

/** Fresh or recharged desiccant just went in, with an optional humidity reading. */
export function freshDesiccant(h: Holder, pct?: number): Promise<void> {
  const at = now();
  const readings = [...(h.d?.readings ?? []), ...(pct !== undefined && Number.isFinite(pct) ? [{ at, pct }] : [])].slice(-20);
  return h.save({ ...(h.d ?? {}), changed: at, ...(readings.length ? { readings } : {}) });
}

