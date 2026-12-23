import { defaultShelf } from "../sites";
import { asksWeight } from "../workflow";
import { useEffect, useRef, useState } from "react";
import LabelChip from "./LinkLabel";
import { spoolAlerts } from "../notices";
import SpoolDetail, { UsedUpDialog } from "./SpoolDetail";
import WeighDialog from "./Weigh";
import type { WeighStep } from "../types";
import type { ResolvedReagent, SpoolRecord, StashFilament, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";
import Spool from "./Spool";
import PlacesEditor from "./PlacesEditor";
import { useLatestSensors } from "./Sensors";
import { conditionsFor, formatConditionsLine, spoolFeedWarnings } from "../places.pure";
import {
  activeSpools,
  addSpools,
  exposure,
  placeUse,
  loadSpool,
  driedNow,
  feedOf,
  feedSlots,
  isAt,
  slotLabel,
  spoolNo,
  spoolState,
  storeSpool,
  today,
  trackUntracked,
  updateSpool,
  type SpoolRec,
} from "../spools";

/** Your individual spools of one filament: weight left, where they are, used up. */
export default function SpoolList(props: { stash: StoredRecord<StashFilament>; reagent: ResolvedReagent; focusSpool?: string }) {
  const { stash, reagent, focusSpool } = props;
  const ws = useWorkshop();
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusSpool || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-spool-id="${focusSpool.replace(/"/g, '\\"')}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [focusSpool]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [weighing, setWeighing] = useState<{ id: string; step: WeighStep; asked?: boolean } | null>(null);
  /** After opening or putting a spool away, ask for a weight if Workflow says so. */
  const thenWeigh = (id: string, step: WeighStep) => (step === "opened" || step === "stored" || step === "used_up") && asksWeight(ws.workflow, step) && setWeighing({ id, step, asked: true });
  const [showEmpty, setShowEmpty] = useState(false);
  const [placesOpen, setPlacesOpen] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [usingUp, setUsingUp] = useState<SpoolRec | null>(null);
  const latestSensors = useLatestSensors();
  const allPlaces = ws.places.map((p) => p.record);
  const allComps = ws.companions.map((c) => c.record);
  const allTickets = ws.tickets.map((t) => t.record);
  const storageUnits = ws.catalog?.storage_units;
  const home = defaultShelf(ws.places);
  const locKey = (r: SpoolRecord) => {
    const l = r.location;
    if (!l && home) return `place:${home.id}`;
    if (l?.place) return `place:${l.place}`;
    if (!l?.companion) return "";
    const c = ws.companions.find((x) => x.record.id === l.companion)?.record;
    return `slot:${l.companion}#${feedOf(c, l.feed).id}#${l.slot ?? 1}`;
  };
  const traits = reagent.reagent.traits;
  const hexOf = (name: string) => stash.record.colors.find((c) => c.name.toLowerCase() === name.toLowerCase())?.hex;

  const untracked = stash.record.colors.reduce((n, c) => n + (c.spools || 0), 0);
  const mine = ws.spools.filter((s) => s.record.reagent_id === stash.record.reagent_id);
  const empty = mine.filter((s) => s.record.emptied).sort((a, b) => (b.record.emptied ?? "").localeCompare(a.record.emptied ?? ""));

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      await ws.reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  // Slots on your printers, for the "Load into" menu.
  const slots = ws.companions.flatMap(({ record: c }) =>
    feedSlots(c).map(({ feed, slot, key }) => {
      const inIt = ws.spools.find((s) => !s.record.emptied && isAt(s.record, c, feed.id, slot));
      const occupant = inIt ? ws.reagentById.get(inIt.record.reagent_id)?.reagent : undefined;
      const at = slotLabel(c, feed.id, slot);
      const label = `${c.nickname}${at ? `, ${at}` : ""}`;
      return { key, companion: c, feed: feed.id, slot, label: inIt ? `${label} (swap out ${occupant?.name ?? ""} ${inIt.record.color})` : label };
    }),
  );

  const row = (s: SpoolRec) => {
    const r = s.record;
    const left = r.remaining_g;
    const full = r.weight_g ?? 1000;
    const pct = left === undefined ? null : Math.max(0, Math.min(100, (left / full) * 100));
    const alerts = spoolAlerts(ws.notices, r.id);
    const cond = !r.emptied
      ? conditionsFor(r, { places: allPlaces, companions: allComps, sensors: latestSensors, tickets: allTickets, storageUnits })
      : null;
    const loadedComp = r.location?.companion ? allComps.find((c) => c.id === r.location!.companion) : undefined;
    const feedWarns = loadedComp ? spoolFeedWarnings(r, feedOf(loadedComp, r.location?.feed), storageUnits) : [];
    return (
      <div
        key={r.id}
        data-spool-id={r.id}
        className={`spool-item ${r.emptied ? "used" : ""} ${focusSpool === r.id ? "focused" : ""}`}
        onDoubleClick={() => setDetail(r.id)}
      >
        <Spool color={{ ...(stash.record.colors.find((c) => c.name.toLowerCase() === r.color.toLowerCase()) ?? {}), name: r.color, hex: r.hex ?? hexOf(r.color) }} size={36} traits={traits} />
        <div className="spool-main">
          <div className="row-title spool-title">
            <button className="spool-name" onClick={() => setDetail(r.id)} title="Details, notes and edits">
              {r.color} <span className="muted">#{spoolNo(r)}</span>
            </button>
            {cond && cond.source !== "unknown" && (
              <span className={`tag cond-chip ${cond.source}`} title={formatConditionsLine(cond)}>
                {cond.rh != null ? `${cond.source === "estimate" ? "~" : ""}${Math.round(cond.rh)}%` : "sealed"}
              </span>
            )}
            {alerts && (
              <button
                type="button"
                className={`alert-marker ${alerts.level}`}
                title={alerts.tooltip}
                aria-label={alerts.tooltip}
                onClick={() => ws.go("notices", `spool:${r.id}`)}
              >
                <span className="alert-marker-dot" aria-hidden="true" />
                {alerts.count > 1 && <span>{alerts.count}</span>}
              </button>
            )}
            {!r.emptied && <LabelChip target={{ kind: "spool", id: r.id }} compact />}
          </div>
          <div className="row-sub">{spoolState(r, ws.companions, ws.places)}</div>
          {pct !== null ? (
            <div className="gauge" title={`${Math.round(left!)} g of ${full} g left`}>
              <span style={{ width: `${pct}%` }} />
            </div>
          ) : null}
          <div className="small muted">
            {left !== undefined ? `${Math.round(left)} g left of ${full} g` : r.opened ? "Not weighed yet" : `${full} g, full`}
          </div>
          {exposure(r, reagent.reagent, ws.companions, ws.places) && (
            <div className="exposure">💧 {exposure(r, reagent.reagent, ws.companions, ws.places)}</div>
          )}
          {feedWarns.map((w) => (
            <div key={w} className="small warn-text">⚠ {w}</div>
          ))}
        </div>
        {!r.emptied ? (
          <div className="spool-actions">
            <select
              className="btn"
              disabled={busy}
              value={locKey(r)}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "new-place") return setPlacesOpen(true);
                const fromPrinter = !!r.location?.companion;
                if (v === "") return run(() => storeSpool(ws.places, s, null)).then(() => fromPrinter && thenWeigh(r.id, "stored"));
                if (v.startsWith("place:")) return run(() => storeSpool(ws.places, s, v.slice(6))).then(() => fromPrinter && thenWeigh(r.id, "stored"));
                const t = slots.find((x) => x.key === v)!;
                return run(() => loadSpool(ws.spools, ws.places, s, t.companion, t.feed, t.slot));
              }}
              aria-label="Where it is"
            >
              {!home && <option value="">On the shelf</option>}
              {ws.places.length > 0 && (
                <optgroup label="Your locations">
                  {ws.places.map((p) => {
                    const full = placeUse(ws.spools, p.record).full && r.location?.place !== p.record.id;
                    return (
                      <option key={p.record.id} value={`place:${p.record.id}`} disabled={full}>
                        {p.record.name}
                        {full ? " (full)" : ""}
                      </option>
                    );
                  })}
                </optgroup>
              )}
              {slots.length > 0 && (
                <optgroup label="Printers">
                  {slots.map((t) => (
                    <option key={t.key} value={t.key}>
                      {locKey(r) === t.key ? t.label.replace(/ \(swap out.*\)$/, "") : `Load into ${t.label}`}
                    </option>
                  ))}
                </optgroup>
              )}
              <option value="new-place">+ New location…</option>
            </select>
            <button className="btn" disabled={busy} onClick={() => setWeighing({ id: r.id, step: r.opened ? "check" : "added" })}>
              Weigh…
            </button>
            {!r.opened && !r.location?.companion && (
              <button className="btn" disabled={busy} onClick={() => run(() => updateSpool(s, { opened: today() })).then(() => thenWeigh(r.id, "opened"))}>
                Opened
              </button>
            )}
            <button className="btn" disabled={busy} onClick={() => run(() => updateSpool(s, driedNow()))} title="Dried it today">
              Dried
            </button>
            <button className="btn" disabled={busy} onClick={() => setUsingUp(s)}>
              Used up…
            </button>
          </div>
        ) : (
          <div className="spool-actions">
            <button className="btn" disabled={busy} onClick={() => run(() => updateSpool(s, {}, ["emptied"]))} title="Marked used up by mistake">
              Put back
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="spool-list" ref={listRef}>
      <div className="section-title">
        Your spools <span className="muted">· {mine.length - empty.length + untracked}</span>
      </div>
      {untracked > 0 && (
        <div className="notice small">
          {untracked === 1 ? "1 spool was" : `${untracked} spools were`} added before SpoolBook kept each spool on its own.{" "}
          <button className="linkish" disabled={busy} onClick={() => run(() => trackUntracked(ws.spools, stash, reagent))}>
            Track {untracked === 1 ? "it" : "them"} one by one
          </button>{" "}
          to weigh them and load them into printers.
        </div>
      )}
      {stash.record.colors.map((c) => {
        const list = activeSpools(ws.spools, stash.record.reagent_id, c.name);
        return (
          <div key={c.name}>
            {list.map(row)}
            {list.length === 0 && !c.spools && (
              <div className="spool-item used">
                <Spool color={c} size={36} traits={traits} />
                <div className="spool-main">
                  <div className="row-title">{c.name}</div>
                  <div className="row-sub">None left</div>
                </div>
                <div className="spool-actions">
                  <button className="btn" disabled={busy} onClick={() => run(() => addSpools(ws.spools, reagent, stash.record.reagent_id, c, 1))}>
                    + Add a spool
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      {empty.length > 0 && (
        <button className="linkish small" onClick={() => setShowEmpty(!showEmpty)}>
          {showEmpty ? "Hide" : "Show"} used up spools ({empty.length})
        </button>
      )}
      {showEmpty && empty.map(row)}
      {error && <div className="notice error">{error}</div>}
      {placesOpen && <PlacesEditor onClose={() => setPlacesOpen(false)} />}
      {weighing && ws.spools.some((x) => x.record.id === weighing.id) && (
        <WeighDialog spool={ws.spools.find((x) => x.record.id === weighing.id)!} step={weighing.step} skippable={weighing.asked} onClose={() => setWeighing(null)} />
      )}
      {detail && <SpoolDetail id={detail} onClose={() => setDetail(null)} />}
      {usingUp && <UsedUpDialog spool={usingUp} onClose={() => setUsingUp(null)} />}
    </div>
  );
}
