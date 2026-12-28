import PageHelpLink from "../components/PageHelpLink";
import { useState, type ReactNode } from "react";
import { api } from "../api";
import { canHold, moveBox } from "../boxes";
import DesiccantCard from "../components/DesiccantCard";
import LabelChip from "../components/LinkLabel";
import { PlaceForm } from "../components/PlacesEditor";
import { SensorCard, SensorLine, useLatestSensors } from "../components/Sensors";
import Spool from "../components/Spool";
import PrinterPicture from "../components/PrinterPicture";
import { holdersAt } from "../desiccant";
import { conditionsFor, effectivePlaceStorage, formatConditionsLine, isActiveCompanion, isContainer, placeCapabilities, rhWarningFor } from "../places.pure";
import { feedSlots, feedsOf, kindLabel, placeName, placeParents, slotLabel, spoolColor, spoolState, storageLabel, storeSpool, type SpoolRec } from "../spools";
import type { Companion, LabelTarget, Place, StoredRecord } from "../types";
import { useWorkshop, type Workshop } from "../workshop";
import { AREA_KINDS, defaultShelf, defaultSite, useHere } from "../sites";

type PlaceRec = StoredRecord<Place>;

const KIND_GLYPH: Record<string, string> = { site: "◈", room: "⌂", shelf: "☰", dry_box: "▣", feeder_box: "▣", humidity_bin: "▤", dryer: "♨", vacuum_bag: "◫", cabinet: "▥", other: "□" };
const glyph = (k: string) => KIND_GLYPH[k] ?? "□";

/**
 * What's directly in a place: places, printers, spools (and spools in places
 * below it, counted). Spools never put anywhere are on the default shelf.
 */
function contents(ws: Workshop, id: string | null) {
  const places = ws.places.filter((p) => (p.record.in ?? null) === id && !(id === null && p.record.docked));
  const printers = ws.companions.filter((c) => (c.record.in ?? null) === id);
  const home = defaultShelf(ws.places)?.id ?? null;
  const spools = ws.spools.filter((s) => !s.record.emptied && (!s.record.location ? id === home : s.record.location.place === id));
  // Printer feeds that sit here (an AMS on a shelf), with what's loaded in them.
  const feeds = id === null ? [] : ws.companions.flatMap((c) => feedsOf(c.record).filter((f) => f.in === id).map((f) => ({ c, f, loaded: ws.spools.filter((s) => !s.record.emptied && s.record.location?.companion === c.record.id && (s.record.location.feed ?? feedsOf(c.record)[0]?.id) === f.id) })));
  return { places, printers, spools, feeds };
}

function deepCount(ws: Workshop, id: string, seen = new Set<string>()): number {
  if (seen.has(id)) return 0;
  seen.add(id);
  const c = contents(ws, id);
  return c.spools.length + c.feeds.reduce((n, f) => n + f.loaded.length, 0) + c.places.reduce((n, p) => n + deepCount(ws, p.record.id, seen), 0);
}

/**
 * Locations: where everything lives, site by site and room by room. The top shows your rooms
 * (and anything not in one); open a place to see what's in it, its desiccant,
 * its label, and its settings.
 */
type LocView = "boxes" | "tree" | "map";
const VIEW_KEY = "spoolbook.locationsView";
const SHUT_KEY = "spoolbook.locationsTreeShut";
function lsGet(k: string): string { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } }
function lsSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

export default function PlacesPage(props: { focus?: string }) {
  const ws = useWorkshop();
  const [at, setAt] = useState<string | null>(props.focus && ws.places.some((p) => p.record.id === props.focus) ? props.focus : null);
  const [view, setViewRaw] = useState<LocView>(() => (["boxes", "tree", "map"].includes(lsGet(VIEW_KEY)) ? (lsGet(VIEW_KEY) as LocView) : "boxes"));
  const setView = (v: LocView) => { setViewRaw(v); lsSet(VIEW_KEY, v); };
  const place = at ? ws.places.find((p) => p.record.id === at) : undefined;
  const trail = place ? placeParents(ws.places, place.record.id) : [];
  const detail = place ? <PlaceView key={place.record.id} p={place} open={setAt} /> : <TopView open={setAt} />;
  return (
    <>
      <div className="page-head">
        <h1>Locations</h1>
        <PageHelpLink slug="places-and-shopping" heading="locations" />
        <nav className="places-trail" aria-label="Where you are">
          <button className="linkish" onClick={() => setAt(null)}>All locations</button>
          {trail.map((p) => (
            <span key={p.id}> › <button className="linkish" onClick={() => setAt(p.id)}>{p.name}</button></span>
          ))}
          {place && <span> › <b>{place.record.name}</b></span>}
        </nav>
        <div className="seg places-views" role="tablist" aria-label="View">
          {([["boxes", "Boxes"], ["tree", "Tree"], ["map", "Map"]] as const).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={view === id} className={view === id ? "on" : ""} onClick={() => setView(id)}>{label}</button>
          ))}
        </div>
      </div>
      {view === "tree" ? (
        <div className="places-split">
          <TreeView at={at} open={setAt} />
          <div className="places-page">{detail}</div>
        </div>
      ) : (
        <div className="places-page">
          {view === "map" ? <MapView root={place ?? null} open={setAt} /> : detail}
        </div>
      )}
    </>
  );
}

function TopView(props: { open: (id: string) => void }) {
  const ws = useWorkshop();
  const top = contents(ws, null);
  const [adding, setAdding] = useState(false);
  const [here] = useHere(ws.places);
  const noDefault = !defaultShelf(ws.places);
  const hasSite = ws.places.some((p) => p.record.kind === "site");
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    try {
      await f();
      await ws.reload();
    } finally {
      setBusy(false);
    }
  };
  // A starting site and its shelf, both defaults the person can rename.
  const setUp = () =>
    run(async () => {
      const taken = new Set(ws.places.map((p) => p.record.id));
      let site = "home";
      for (let i = 2; taken.has(site); i++) site = `home-${i}`;
      let shelf = `${site}-shelf`;
      for (let i = 2; taken.has(shelf); i++) shelf = `${site}-shelf-${i}`;
      await api.saveRecord("place", { id: site, name: "Home", kind: "site", default: true } as Place);
      await api.saveRecord("place", { id: shelf, name: "Shelf", kind: "shelf", in: site, default: true } as Place);
      // Rooms already set up at the top level move into it.
      for (const p of ws.places) {
        if (p.record.in || p.record.docked || p.record.kind === "site") continue;
        await api.saveRecord("place", { ...p.record, in: site } as Place, p.path, p.version);
      }
    });
  const sorted = [...top.places].sort((a, b) => Number(b.record.id === here) - Number(a.record.id === here));
  return (
    <>
      {noDefault && (
        <div className="notice">
          Spools you haven't put anywhere sit on <b>the shelf</b>. Make it a real location you can rename and move: SpoolBook adds a site called Home with a Shelf in it{ws.places.some((p) => !p.record.in && !p.record.docked && p.record.kind !== "site") ? ", and moves the locations you have into it" : ""}.{" "}
          <button className="btn small-btn" disabled={busy} onClick={setUp}>{hasSite ? "Add Home and its shelf" : "Set up Home and its shelf"}</button>
          {hasSite && <div className="small muted">Or open one of your sites and tick “Default shelf” on a shelf in it.</div>}
        </div>
      )}
      <div className="places-grid">
        {sorted.map((p) => (
          <PlaceBox key={p.record.id} ws={ws} p={p} open={props.open} big />
        ))}
        {(top.printers.length > 0 || top.spools.length > 0) && (
          <div className="place-box loose">
            <div className="place-box-head"><span className="place-glyph">□</span><b>Not in a location</b></div>
            {top.printers.map((c) => <PrinterChip key={c.record.id} c={c} />)}
            {top.spools.length > 0 && <span className="place-chip muted">{top.spools.length} spool{top.spools.length === 1 ? "" : "s"} on the shelf</span>}
          </div>
        )}
      </div>
      {!ws.places.length && <p className="muted">No locations yet. Start with a site (your home, a workshop), then its rooms, shelves and boxes.</p>}
      {adding ? (
        <div className="place-card"><PlaceForm busy={busy} run={run} onDone={() => setAdding(false)} defaultKind={hasSite ? "room" : "site"} parent={hasSite ? defaultSite(ws.places)?.id : undefined} /></div>
      ) : (
        <button className="btn" onClick={() => setAdding(true)}>+ Add a location</button>
      )}
    </>
  );
}

/** A place as a box: its name, kind, what's inside at a glance. Rooms show their shelves and boxes inside. */
function PlaceBox(props: { ws: Workshop; p: PlaceRec; open: (id: string) => void; big?: boolean }) {
  const { ws, p } = props;
  const c = contents(ws, p.record.id);
  const n = deepCount(ws, p.record.id);
  const [here] = useHere(ws.places);
  const due = holdersAt(ws, { kind: "place", id: p.record.id }).some((h) => h.due);
  return (
    <div className={`place-box ${props.big ? "roomy" : ""}`} role="button" tabIndex={0} onClick={() => props.open(p.record.id)} onKeyDown={(e) => e.key === "Enter" && props.open(p.record.id)}>
      <div className="place-box-head">
        <span className="place-glyph">{glyph(p.record.kind)}</span>
        <b>{p.record.name}</b>
        {isContainer(p.record.kind) && <span className="tag portable">Portable</span>}
        {p.record.default && <span className="tag">Default</span>}
        {here === p.record.id && <span className="tag here">You're here</span>}
        {due && <span className="place-due" title="Desiccant due">◍</span>}
      </div>
      <span className="small muted">{kindLabel(p.record.kind).split(" (")[0]} · {n} spool{n === 1 ? "" : "s"}{p.record.docked ? " · docked at a printer" : ""}</span>
      <SensorLine p={p.record} />
      {props.big && (c.places.length > 0 || c.printers.length > 0 || c.feeds.length > 0) && (
        <div className="place-kids">
          {c.places.map((k) => (
            <button key={k.record.id} className="place-chip" onClick={(e) => { e.stopPropagation(); props.open(k.record.id); }}>
              {glyph(k.record.kind)} {k.record.name} <span className="muted">{deepCount(ws, k.record.id)}</span>
            </button>
          ))}
          {c.printers.map((x) => <PrinterChip key={x.record.id} c={x} />)}
          {c.feeds.map((x) => <button key={`${x.c.record.id}-${x.f.id}`} className="place-chip printer" onClick={(e) => { e.stopPropagation(); ws.go("my-printers", x.c.record.id); }}>⎔ {x.f.name} <span className="muted">({x.c.record.nickname})</span></button>)}
        </div>
      )}
    </div>
  );
}

function PrinterChip(props: { c: StoredRecord<Companion> }) {
  const ws = useWorkshop();
  return (
    <button className="place-chip printer" onClick={(e) => { e.stopPropagation(); ws.go("my-printers", props.c.record.id); }}>
      ⎔ {props.c.record.nickname}
    </button>
  );
}

function PlaceView(props: { p: PlaceRec; open: (id: string | null) => void }) {
  const ws = useWorkshop();
  const { p } = props;
  const c = contents(ws, p.record.id);
  const docked = ws.spools.filter((s) => !s.record.emptied && s.record.location?.box === p.record.id && s.record.location.companion);
  const [editing, setEditing] = useState<false | "edit" | "delete">(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
  const placePrinter = (id: string, here: boolean) =>
    run(async () => {
      const x = ws.companions.find((k) => k.record.id === id);
      if (!x) return;
      const rec: Companion = { ...x.record };
      if (here) rec.in = p.record.id;
      else delete rec.in;
      await api.saveRecord("companion", rec, x.path, x.version);
    });
  const others = ws.companions.filter((k) => k.record.in !== p.record.id);
  const [here, setHere] = useHere(ws.places);
  const area = AREA_KINDS.has(p.record.kind);
  const portable = isContainer(p.record.kind);
  const [moving, setMoving] = useState(false);
  const latestSensors = useLatestSensors();
  const tickets = ws.tickets.map((t) => t.record);
  const storageUnits = ws.catalog?.storage_units;
  const effStorage = effectivePlaceStorage(p.record, { tickets, storageUnits });
  const caps = placeCapabilities(p.record, { tickets, storageUnits });
  const cond = conditionsFor(p.record, {
    places: ws.places.map((x) => x.record),
    companions: ws.companions.map((x) => x.record),
    sensors: latestSensors,
    tickets,
    storageUnits,
  });
  const moveTargets = ws.places.filter((x) => canHold(ws, p.record.id, { kind: "place", id: x.record.id }));
  const dockPrinters = ws.companions.filter((k) => isActiveCompanion(k.record));
  const handleMove = (val: string) => {
    if (!val) return;
    let target: LabelTarget | null = null;
    if (val === "__top") target = null;
    else if (val.startsWith("place:")) target = { kind: "place", id: val.slice(6) };
    else if (val.startsWith("slot:")) {
      const [compId, feedId, slotStr] = val.slice(5).split("#");
      target = { kind: "slot", id: compId, feed: feedId || undefined, slot: Number(slotStr) || 1 };
    }
    run(async () => {
      await moveBox(ws, p, target, c.spools[0]);
      setMoving(false);
    });
  };
  return (
    <div className="place-view">
      <div className="place-card">
        <div className="place-box-head">
          <span className="place-glyph large">{glyph(p.record.kind)}</span>
          <div className="flow-card-text">
            <div className="place-title-row">
              <b className="place-title">{p.record.name}</b>
              {portable && <span className="tag portable">Portable</span>}
            </div>
            <span className="small muted">
              {kindLabel(p.record.kind).split(" (")[0]}{p.record.default ? (p.record.kind === "site" ? " · default site" : " · default shelf") : ""}{area ? "" : ` · ${storageLabel(effStorage)}`}
              {p.record.feed_port ? ` · ${p.record.feed_port === "ptfe" ? "PTFE port" : "no feed port"}` : ""}
              {p.record.docked ? ` · docked at ${ws.companions.find((k) => k.record.id === p.record.docked!.companion)?.record.nickname ?? p.record.docked.companion}` : ""}
              {p.record.address ? ` · ${p.record.address}` : ""}
              {p.record.humidity_pct !== undefined ? ` · ${p.record.humidity_pct}% RH` : ""}
              {p.record.slots ? ` · ${c.spools.length} of ${p.record.slots} slots used` : ""}
            </span>
            {!area && <span className="small conditions-line">{formatConditionsLine(cond)}</span>}
          </div>
          <LabelChip target={{ kind: "place", id: p.record.id }} compact />
        </div>
        {caps.disabled.dry && <div className="notice warn">{caps.disabled.dry.reason}</div>}
        {(() => {
          if (area || cond.rh == null) return null;
          const warns = [...new Set(
            [...c.spools, ...docked]
              .map((sp) => rhWarningFor(cond, ws.reagentById.get(sp.record.reagent_id)?.reagent))
              .filter((w): w is string => !!w),
          )];
          return warns.map((w) => <div key={w} className="notice warn small">⚠ {w}</div>);
        })()}
        <div className="actions">
          <button className="btn" onClick={() => setEditing(editing ? false : "edit")}>{editing ? "Close settings" : "Settings…"}</button>
          {portable && (
            <button className="btn" onClick={() => setMoving(!moving)} disabled={busy}>{moving ? "Cancel move" : "Move…"}</button>
          )}
          <button className="btn" onClick={() => setAdding(!adding)}>+ Add a location inside</button>
          {area && (here === p.record.id
            ? <button className="btn" onClick={() => setHere("")}>📍 You're here · Clear</button>
            : <button className="btn" onClick={() => setHere(p.record.id)} title="This device starts scans and lists here">📍 I'm here</button>)}
          {others.length > 0 && (
            <select className="btn" value="" onChange={(e) => e.target.value && placePrinter(e.target.value, true)} disabled={busy}>
              <option value="">Put a printer here…</option>
              {others.map((k) => <option key={k.record.id} value={k.record.id}>{k.record.nickname}</option>)}
            </select>
          )}
          {!editing && <button className="btn danger" onClick={() => setEditing("delete")}>Delete…</button>}
        </div>
        {moving && portable && (
          <div className="move-picker">
            <label className="field wide">
              Move {p.record.name} to a place or dock it to a printer feed
              <select defaultValue="" disabled={busy} onChange={(e) => handleMove(e.target.value)}>
                <option value="">Choose destination…</option>
                <option value="__top">Top level (undock / no parent)</option>
                <optgroup label="Locations">
                  {moveTargets.map((x) => (
                    <option key={x.record.id} value={`place:${x.record.id}`}>
                      {placeName(ws.places, x.record.id)}{x.record.id === p.record.in ? " (current)" : ""}
                    </option>
                  ))}
                </optgroup>
                {dockPrinters.length > 0 && (
                  <optgroup label="Dock to a printer">
                    {dockPrinters.flatMap((k) =>
                      feedSlots(k.record).map((fs) => (
                        <option key={fs.key} value={fs.key}>
                          {k.record.nickname} — {slotLabel(k.record, fs.feed.id, fs.slot) || fs.feed.name}
                        </option>
                      )),
                    )}
                  </optgroup>
                )}
              </select>
            </label>
          </div>
        )}
        {editing && <PlaceForm key={`${p.version}-${editing}`} existing={p} busy={busy} run={run} startDeleting={editing === "delete"} onDone={() => setEditing(false)} onDeleted={(to) => props.open(to)} />}
        {adding && <PlaceForm parent={p.record.id} defaultKind={p.record.kind === "site" ? "room" : p.record.kind === "room" ? "shelf" : "dry_box"} busy={busy} run={run} onDone={() => setAdding(false)} />}
        {error && <div className="notice error">{error}</div>}
      </div>

      <SensorCard p={p.record} />
      {holdersAt(ws, { kind: "place", id: p.record.id }).map((h) => <DesiccantCard key={h.key} h={h} onSaved={() => ws.reload()} />)}

      {(c.places.length > 0 || c.printers.length > 0 || c.feeds.length > 0) && (
        <>
          <h3>Inside</h3>
          <div className="places-grid">
            {c.places.map((k) => <PlaceBox key={k.record.id} ws={ws} p={k} open={props.open} big />)}
            {c.printers.map((k) => (
              <div key={k.record.id} className="place-box" role="button" tabIndex={0} onClick={() => ws.go("my-printers", k.record.id)}>
                <div className="place-box-head"><span className="place-glyph">⎔</span><b>{k.record.nickname}</b></div>
                <span className="small muted">{k.record.brand} {k.record.model}</span>
                <button className="linkish small" onClick={(e) => { e.stopPropagation(); placePrinter(k.record.id, false); }}>Not here any more</button>
              </div>
            ))}
            {c.feeds.map((x) => (
              <div key={`${x.c.record.id}-${x.f.id}`} className="place-box" role="button" tabIndex={0} onClick={() => ws.go("my-printers", x.c.record.id)}>
                <div className="place-box-head"><span className="place-glyph">⎔</span><b>{x.f.name}</b></div>
                <span className="small muted">Feeds {x.c.record.nickname} · {x.loaded.length} loaded</span>
                {x.loaded.map((s) => <span key={s.record.id} className="small">{nameOf(ws, s)}</span>)}
              </div>
            ))}
          </div>
        </>
      )}

      <h3>Filament here{c.spools.length ? ` (${c.spools.length})` : ""}</h3>
      {docked.length > 0 && <div className="small muted">Feeding a printer from this box: {docked.map((s) => nameOf(ws, s)).join(", ")}</div>}
      <div className="place-spools">
        {c.spools.map((s) => <SpoolLine key={s.record.id} ws={ws} s={s} />)}
        {!c.spools.length && <div className="muted small">No spools kept here. Use Move on your phone to put some here.</div>}
      </div>
    </div>
  );
}

const nameOf = (ws: Workshop, s: SpoolRec) => {
  const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
  return `${r ? `${r.brand} ${r.name}` : s.record.reagent_id} ${s.record.color}`;
};

function SpoolLine(props: { ws: Workshop; s: SpoolRec }) {
  const { ws, s } = props;
  const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
  const no = s.record.id.match(/-(\d+)$/)?.[1];
  return (
    <button className="place-spool" onClick={() => ws.go("my-filaments", ws.stash.find((x) => x.record.reagent_id === s.record.reagent_id)?.record.id)}>
      <Spool color={spoolColor(ws.stash, s.record)} size={34} traits={r?.traits} />
      <span className="flow-card-text">
        <b>{nameOf(ws, s)}{no ? ` #${no}` : ""}</b>
        <span className="small muted">{spoolState(s.record, ws.companions, ws.places)}</span>
      </span>
    </button>
  );
}

/** Loaded spools of a printer (any feed). */
const loadedIn = (ws: Workshop, companion: string) => ws.spools.filter((s) => !s.record.emptied && s.record.location?.companion === companion);
const spoolName = (ws: Workshop, s: SpoolRec) => {
  const no = s.record.id.match(/-(\d+)$/)?.[1];
  return `${nameOf(ws, s)}${no ? ` #${no}` : ""}`;
};

/**
 * Tree: every location as a folder, with printers and spools inside. Drag a
 * spool or a location onto another location to move it there.
 */
function TreeView(props: { at: string | null; open: (id: string | null) => void }) {
  const ws = useWorkshop();
  const [q, setQ] = useState("");
  const [shut, setShut] = useState<Set<string>>(() => new Set(lsGet(SHUT_KEY).split(",").filter(Boolean)));
  const [drag, setDrag] = useState<{ kind: "place" | "spool"; id: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = (id: string) => {
    const next = new Set(shut);
    if (next.has(id)) next.delete(id); else next.add(id);
    setShut(next);
    lsSet(SHUT_KEY, [...next].join(","));
  };
  const needle = q.trim().toLowerCase();
  // Whether a place, or anything in it, matches the search.
  const memo = new Map<string, boolean>();
  const hits = (id: string): boolean => {
    if (!needle) return true;
    if (memo.has(id)) return memo.get(id)!;
    memo.set(id, false);
    const p = ws.places.find((x) => x.record.id === id);
    const c = contents(ws, id);
    const yes = (p?.record.name.toLowerCase().includes(needle) ?? false)
      || c.spools.some((s) => spoolName(ws, s).toLowerCase().includes(needle))
      || c.printers.some((k) => k.record.nickname.toLowerCase().includes(needle) || loadedIn(ws, k.record.id).some((s) => spoolName(ws, s).toLowerCase().includes(needle)))
      || c.feeds.some((f) => f.loaded.some((s) => spoolName(ws, s).toLowerCase().includes(needle)))
      || c.places.some((k) => hits(k.record.id));
    memo.set(id, yes);
    return yes;
  };
  const drop = async (target: string) => {
    const d = drag;
    setDrag(null);
    setOver(null);
    if (!d) return;
    setError(null);
    try {
      if (d.kind === "place") {
        if (d.id === target || placeParents(ws.places, target).some((x) => x.id === d.id)) return setError("A location can't go inside itself.");
        const p = ws.places.find((x) => x.record.id === d.id);
        if (!p || p.record.in === target) return;
        await api.saveRecord("place", { ...p.record, in: target } as Place, p.path, p.version);
      } else {
        const sp = ws.spools.find((x) => x.record.id === d.id);
        if (!sp || sp.record.location?.place === target) return;
        await storeSpool(ws.places, sp, target);
      }
      await ws.reload();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };
  const spoolRow = (s: SpoolRec, depth: number, movable = true) => {
    const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
    const name = spoolName(ws, s);
    if (needle && !name.toLowerCase().includes(needle)) return null;
    return (
      <div key={s.record.id} className="tree-row leaf" style={{ paddingLeft: 8 + depth * 16 }} draggable={movable} onDragStart={() => setDrag({ kind: "spool", id: s.record.id })} onDragEnd={() => { setDrag(null); setOver(null); }}>
        <span className="tree-caret" />
        <Spool color={spoolColor(ws.stash, s.record)} size={16} traits={r?.traits} />
        <button className="linkish tree-name" onClick={() => ws.go("my-filaments", ws.stash.find((x) => x.record.reagent_id === s.record.reagent_id)?.record.id)}>{name}</button>
      </div>
    );
  };
  const printerRow = (k: StoredRecord<Companion>, depth: number) => {
    const loaded = loadedIn(ws, k.record.id);
    const key = `printer:${k.record.id}`;
    const open = !!needle || !shut.has(key);
    return (
      <div key={key}>
        <div className="tree-row" style={{ paddingLeft: 8 + depth * 16 }}>
          <button className="tree-caret" onClick={() => toggle(key)} aria-label={open ? "Collapse" : "Expand"}>{loaded.length ? (open ? "▾" : "▸") : ""}</button>
          <span className="tree-glyph">⎔</span>
          <button className="linkish tree-name" onClick={() => ws.go("my-printers", k.record.id)}>{k.record.nickname}</button>
          <span className="tree-count">{loaded.length ? `${loaded.length} loaded` : ""}</span>
        </div>
        {open && loaded.map((s) => spoolRow(s, depth + 1, false))}
      </div>
    );
  };
  const node = (p: PlaceRec, depth: number): ReactNode => {
    const id = p.record.id;
    if (!hits(id)) return null;
    const c = contents(ws, id);
    const kids = c.places.length + c.printers.length + c.feeds.length + c.spools.length;
    const open = !!needle || !shut.has(id);
    const n = deepCount(ws, id);
    return (
      <div key={id}>
        <div
          className={`tree-row ${props.at === id ? "sel" : ""} ${over === id ? "drop" : ""}`}
          style={{ paddingLeft: 8 + depth * 16 }}
          draggable
          onDragStart={(e) => { e.stopPropagation(); setDrag({ kind: "place", id }); }}
          onDragEnd={() => { setDrag(null); setOver(null); }}
          onDragOver={(e) => { if (drag && drag.id !== id) { e.preventDefault(); setOver(id); } }}
          onDragLeave={() => over === id && setOver(null)}
          onDrop={(e) => { e.preventDefault(); drop(id); }}
        >
          <button className="tree-caret" onClick={() => toggle(id)} aria-label={open ? "Collapse" : "Expand"}>{kids ? (open ? "▾" : "▸") : ""}</button>
          <span className="tree-glyph">{glyph(p.record.kind)}</span>
          <button className="linkish tree-name" onClick={() => props.open(id)}>{p.record.name}</button>
          {p.record.default && <span className="tag">Default</span>}
          <span className="tree-count">{n || ""}</span>
        </div>
        {open && (
          <>
            {c.places.map((k) => node(k, depth + 1))}
            {c.printers.map((k) => printerRow(k, depth + 1))}
            {c.feeds.map((x) => (
              <div key={`${x.c.record.id}-${x.f.id}`}>
                <div className="tree-row" style={{ paddingLeft: 8 + (depth + 1) * 16 }}>
                  <span className="tree-caret" />
                  <span className="tree-glyph">⎔</span>
                  <button className="linkish tree-name" onClick={() => ws.go("my-printers", x.c.record.id)}>{x.f.name} <span className="muted">({x.c.record.nickname})</span></button>
                  <span className="tree-count">{x.loaded.length || ""}</span>
                </div>
                {x.loaded.map((s) => spoolRow(s, depth + 2, false))}
              </div>
            ))}
            {c.spools.map((s) => spoolRow(s, depth + 1))}
          </>
        )}
      </div>
    );
  };
  const top = contents(ws, null);
  return (
    <aside className="places-tree">
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a location, printer or spool…" />
      {error && <div className="notice error small">{error}</div>}
      <div className={`tree-row ${props.at === null ? "sel" : ""}`}>
        <span className="tree-caret" />
        <span className="tree-glyph">✦</span>
        <button className="linkish tree-name" onClick={() => props.open(null)}>All locations</button>
      </div>
      {top.places.map((p) => node(p, 0))}
      {(top.printers.length > 0 || top.spools.length > 0) && (
        <>
          <div className="tree-row muted small" style={{ paddingLeft: 8 }}><span className="tree-caret" /><span className="tree-glyph">□</span>Not in a location</div>
          {top.printers.map((k) => printerRow(k, 1))}
          {top.spools.map((s) => spoolRow(s, 1))}
        </>
      )}
      <div className="small muted" style={{ padding: "8px 4px" }}>Drag a spool or a location onto another location to move it.</div>
    </aside>
  );
}

/** Map: everything as nested containers across the whole page, with spools as little spools. */
function MapView(props: { root: PlaceRec | null; open: (id: string | null) => void }) {
  const ws = useWorkshop();
  if (props.root) return <div className="map"><MapBox p={props.root} depth={0} open={props.open} /></div>;
  const top = contents(ws, null);
  // Sites and rooms get the whole width; loose shelves and boxes share a row.
  const wide = top.places.filter((p) => AREA_KINDS.has(p.record.kind));
  const small = top.places.filter((p) => !AREA_KINDS.has(p.record.kind));
  return (
    <div className="map">
      {wide.map((p) => <MapBox key={p.record.id} p={p} depth={0} open={props.open} />)}
      {small.length > 0 && <div className="map-kids">{small.map((p) => <MapBox key={p.record.id} p={p} depth={1} open={props.open} />)}</div>}
      {(top.printers.length > 0 || top.spools.length > 0) && (
        <div className="map-box depth-0 loose">
          <div className="map-head"><span className="map-glyph">□</span><b>Not in a location</b></div>
          <div className="map-kids">{top.printers.map((k) => <MapPrinter key={k.record.id} c={k} />)}</div>
          {top.spools.length > 0 && <MapSpools spools={top.spools} size={26} />}
        </div>
      )}
      {!ws.places.length && <p className="muted">No locations yet. Add one in the Boxes view.</p>}
    </div>
  );
}

function MapSpools(props: { spools: SpoolRec[]; size: number }) {
  const ws = useWorkshop();
  return (
    <div className="map-spools">
      {props.spools.map((s) => {
        const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
        return (
          <button key={s.record.id} className="map-spool" title={`${spoolName(ws, s)}\n${spoolState(s.record, ws.companions, ws.places)}`} onClick={() => ws.go("my-filaments", ws.stash.find((x) => x.record.reagent_id === s.record.reagent_id)?.record.id)}>
            <Spool color={spoolColor(ws.stash, s.record)} size={props.size} traits={r?.traits} />
          </button>
        );
      })}
    </div>
  );
}

function MapBox(props: { p: PlaceRec; depth: number; open: (id: string | null) => void }) {
  const ws = useWorkshop();
  const { p, depth } = props;
  const c = contents(ws, p.record.id);
  const n = deepCount(ws, p.record.id);
  const [here] = useHere(ws.places);
  const due = holdersAt(ws, { kind: "place", id: p.record.id }).some((h) => h.due);
  const hasKids = c.places.length + c.printers.length + c.feeds.length > 0;
  return (
    <div className={`map-box depth-${Math.min(depth, 3)} kind-${p.record.kind}`}>
      <button className="map-head" onClick={() => props.open(p.record.id)} title="Open this location">
        <span className="map-glyph">{glyph(p.record.kind)}</span>
        <b>{p.record.name}</b>
        <span className="small muted">{kindLabel(p.record.kind).split(" (")[0]}{n ? ` · ${n} spool${n === 1 ? "" : "s"}` : ""}</span>
        {p.record.default && <span className="tag">Default</span>}
        {here === p.record.id && <span className="tag here">You're here</span>}
        {due && <span className="place-due" title="Desiccant due">◍</span>}
      </button>
      <SensorLine p={p.record} />
      {c.spools.length > 0 && <MapSpools spools={c.spools} size={depth < 2 ? 30 : 24} />}
      {hasKids && (
        <div className="map-kids">
          {c.places.map((k) => <MapBox key={k.record.id} p={k} depth={depth + 1} open={props.open} />)}
          {c.printers.map((k) => <MapPrinter key={k.record.id} c={k} />)}
          {c.feeds.map((x) => (
            <div key={`${x.c.record.id}-${x.f.id}`} className="map-box map-printer">
              <button className="map-head" onClick={() => ws.go("my-printers", x.c.record.id)}><span className="map-glyph">⎔</span><b>{x.f.name}</b><span className="small muted">feeds {x.c.record.nickname}</span></button>
              {x.loaded.length > 0 ? <MapSpools spools={x.loaded} size={28} /> : <span className="small muted">Empty</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MapPrinter(props: { c: StoredRecord<Companion> }) {
  const ws = useWorkshop();
  const loaded = loadedIn(ws, props.c.record.id);
  return (
    <div className="map-box map-printer">
      <button className="map-head" onClick={() => ws.go("my-printers", props.c.record.id)}>
        <PrinterPicture c={props.c.record} size={56} />
        <b>{props.c.record.nickname}</b>
        <span className="small muted">{props.c.record.model.toLowerCase().startsWith(props.c.record.brand.toLowerCase()) ? props.c.record.model : `${props.c.record.brand} ${props.c.record.model}`}</span>
      </button>
      {loaded.length > 0 ? <MapSpools spools={loaded} size={28} /> : <span className="small muted">Nothing loaded</span>}
    </div>
  );
}
