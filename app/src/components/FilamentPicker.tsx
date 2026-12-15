import { portal } from "./portal";
import { useDeferredValue, useMemo, useState } from "react";
import type { ResolvedReagent } from "../types";
import { familyColor } from "../util";
import { useWorkshop } from "../workshop";
import CloseX from "./CloseX";

/** Search the filament catalog and pick one. */
export default function FilamentPicker(props: {
  title: string;
  onPick: (r: ResolvedReagent) => void;
  onClose: () => void;
  onCreate?: () => void;
}) {
  const ws = useWorkshop();
  const [query, setQuery] = useState("");
  const [showUpcoming, setShowUpcoming] = useState(false);
  const q = useDeferredValue(query);
  const matches = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return (ws.loaded?.reagents ?? [])
      .filter((r) => {
        const x = r.reagent;
        const hay = `${x.brand} ${x.name} ${x.material ?? ""} ${(x.traits ?? []).join(" ")}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => a.reagent.brand.localeCompare(b.reagent.brand) || a.reagent.name.localeCompare(b.reagent.name))
      .slice(0, 60);
  }, [q, ws.loaded]);
  // Lines a store lists but doesn't sell yet stay out of the way unless asked for.
  const upcoming = matches.filter((r) => r.reagent.status === "upcoming");
  const wantsUpcoming = showUpcoming || /upcoming/i.test(q);
  const results = wantsUpcoming ? matches : matches.filter((r) => r.reagent.status !== "upcoming");

  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>{props.title}</h2>
        <input
          className="search wide-input"
          autoFocus
          placeholder="Brand and type, e.g. sunlu petg, overture tpu, inland silk"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="pick-list">
          {results.map((r) => (
            <button key={r.id} className="pick-row" onClick={() => props.onPick(r)}>
              <span className="swatch" style={{ background: familyColor(r.reagent.family) }} />
              <span style={{ flex: 1 }}>
                <strong>{r.reagent.brand}</strong> {r.reagent.name}
              </span>
              {ws.stashById.has(r.id) && <span className="tag">owned</span>}
              {r.reagent.status === "upcoming" && <span className="tag" title="Listed by the store but not on sale yet">upcoming</span>}
              <span className="muted small">{r.reagent.material ?? r.reagent.family}</span>
            </button>
          ))}
          {q && results.length === 0 && <div className="empty">No match in the catalog.</div>}
          {!wantsUpcoming && upcoming.length > 0 && (
            <button className="linkish small" onClick={() => setShowUpcoming(true)}>
              Show {upcoming.length} upcoming line{upcoming.length === 1 ? "" : "s"} (not on sale yet)
            </button>
          )}
        </div>
        <div className="modal-foot">
          {props.onCreate && (
            <button className="btn" onClick={props.onCreate} style={{ marginRight: "auto" }}>
              Not listed? Create a filament
            </button>
          )}
          <button className="btn" onClick={props.onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
