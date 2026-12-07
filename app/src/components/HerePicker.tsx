import { useEffect, useState } from "react";
import { areas, phoneWidth, useHere } from "../sites";
import { useWorkshop } from "../workshop";

/**
 * Where this device is now: a site or room. Scans and new spools start at its
 * default shelf, and on a phone the lists show what's there. Shown only once
 * there are sites or rooms to pick.
 */
export default function HerePicker(props: { compact?: boolean }) {
  const ws = useWorkshop();
  const [here, setHere] = useHere(ws.places);
  const list = areas(ws.places);
  if (!list.length) return props.compact ? null : <div className="small muted">Add a site or a room under Locations to pick where this device is.</div>;
  const name = ws.places.find((p) => p.record.id === here)?.record.name;
  return (
    <label className={props.compact ? "here-chip" : "here-pick"} title="Where you are now">
      {props.compact ? <span aria-hidden="true">📍{name && <span className="here-name"> {name}</span>}</span> : null}
      <select aria-label="Where you are now" value={here} onChange={(e) => setHere(e.target.value)}>
        <option value="">{props.compact ? "Anywhere (show everything)" : "Not set (show everything)"}</option>
        {list.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
      </select>
    </label>
  );
}

/**
 * A site/room filter for a list. On a phone it starts at where you are; on a
 * computer, at everything.
 */
export function useAreaFilter(): [string, (id: string) => void] {
  const ws = useWorkshop();
  const [here] = useHere(ws.places);
  const [area, setArea] = useState(() => (phoneWidth() ? here : ""));
  useEffect(() => {
    if (phoneWidth()) setArea(here);
  }, [here]);
  const valid = area && ws.places.some((p) => p.record.id === area) ? area : "";
  return [valid, setArea];
}

export function AreaFilter(props: { value: string; onChange: (id: string) => void }) {
  const ws = useWorkshop();
  const list = areas(ws.places);
  if (!list.length) return null;
  return (
    <select className="area-filter" aria-label="Show what's in" value={props.value} onChange={(e) => props.onChange(e.target.value)}>
      <option value="">All locations</option>
      {list.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
    </select>
  );
}
