import { portal } from "./portal";
import { useEffect, useState } from "react";
import type { Workshop } from "../workshop";
import { assignLabel, labelOf, showCode } from "../labels";
import LabelChip from "./LinkLabel";
import { api, onComputer } from "../api";
import type { BleHeardResponse, BleHeardSensor, Place, StoredRecord } from "../types";
import { slugify } from "../util";
import { useWorkshop } from "../workshop";
import { kindLabel, PLACE_KINDS, placeName, placesWithin, placeStorage, placeUse, STORAGE, storageLabel, storeSpool, updateSpool } from "../spools";
import { applyUnitToPlace, isContainer, searchStorageUnits, storageUnitLabel } from "../places.pure";
import { BREATH_HINT, detectBreath, planSensorMove, recordBreathSamples, rssiDistanceLabel, sensorLast4, sortHeardByRssi, type RhSample } from "../sensors.pure";
import type { Storage, StorageUnit } from "../types";
import { AREA_KINDS, areaOf, defaultShelf } from "../sites";
import CloseX from "./CloseX";

/** Your storage places: shelves, dry boxes, dryers, humidity-controlled bins. */
export default function PlacesEditor(props: { onClose: () => void }) {
  const ws = useWorkshop();
  const [editing, setEditing] = useState<StoredRecord<Place> | "new" | null>(ws.places.length ? null : "new");
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const countIn = (id: string) => ws.spools.filter((s) => s.record.location?.place === id && !s.record.emptied).length;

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

  const remove = (p: StoredRecord<Place>) =>
    run(async () => {
      await removePlace(ws, p, p.record.in ?? null);
      setRemoving(null);
    });

  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Locations</h2>
        <div className="muted small">
          Where you keep spools besides the shelf: racks, dry boxes, a filament dryer, humidity-controlled bins. Spools taken out of a dryer get today's
          date as their dried date.
        </div>
        <div className="place-list">
          {ws.places.map((p) => (
            <div key={p.record.id} className="place-row">
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row-title spool-title"><span className="ellip">{placeName(ws.places, p.record.id, ws.companions)}</span> <LabelChip target={{ kind: "place", id: p.record.id }} compact /></div>
                <div className="row-sub">
                  {kindLabel(p.record.kind)} · {storageLabel(placeStorage(p.record))}
                  {p.record.humidity_pct !== undefined ? ` · ${p.record.humidity_pct}% RH` : ""} ·{" "}
                  {p.record.slots ? `${placeUse(ws.spools, p.record).used} of ${p.record.slots} slots used` : `${countIn(p.record.id)} ${countIn(p.record.id) === 1 ? "spool" : "spools"}`}
                </div>
              </div>
              {removing === p.record.id ? (
                <>
                  <span className="small">{p.record.default ? "It's a default. Mark another one default first." : countIn(p.record.id) ? "What's inside moves up a level." : "Remove it?"}</span>
                  <button className="btn danger" disabled={busy || !!p.record.default} onClick={() => remove(p)}>Remove</button>
                  <button className="btn" onClick={() => setRemoving(null)}>Keep</button>
                </>
              ) : (
                <>
                  <button className="btn" onClick={() => setEditing(p)}>Edit</button>
                  <button className="btn danger" onClick={() => setRemoving(p.record.id)} aria-label={`Remove ${p.record.name}`}>✕</button>
                </>
              )}
            </div>
          ))}
        </div>
        {editing ? (
          <PlaceForm key={editing === "new" ? "new" : editing.record.id} existing={editing === "new" ? undefined : editing} busy={busy} run={run} onDone={() => setEditing(null)} />
        ) : (
          <button className="btn" onClick={() => setEditing("new")}>+ Add a location</button>
        )}
        {error && <div className="notice error">{error}</div>}
        <div className="modal-foot">
          <button className="btn primary" onClick={props.onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

/** What sits directly in a place: spools, places, printers and printer feeds. */
export function placeContents(ws: Pick<Workshop, "spools" | "places" | "companions">, id: string) {
  const spools = ws.spools.filter((s) => !s.record.emptied && (s.record.location?.place === id || s.record.location?.box === id));
  const places = ws.places.filter((c) => c.record.in === id);
  const printers = ws.companions.filter((c) => c.record.in === id || c.record.feeds?.some((f) => f.in === id));
  return { spools, places, printers, count: spools.length + places.length + printers.length };
}

/**
 * Deletes a place. Spools, places, printers and feeds in it move to `moveTo`
 * (null: spools go to the default shelf, the rest to the top level). Spools
 * loaded from it as a docked box stay loaded. Its label is freed for reuse.
 */
export async function removePlace(ws: Pick<Workshop, "spools" | "places" | "companions" | "labels">, p: StoredRecord<Place>, moveTo: string | null): Promise<void> {
  const id = p.record.id;
  const { spools, places, printers } = placeContents(ws, id);
  for (const s of spools) {
    const l = s.record.location!;
    if (l.companion) await updateSpool(s, { location: { companion: l.companion, feed: l.feed, slot: l.slot } });
    else await storeSpool(ws.places, s, moveTo, false);
  }
  for (const c of places) {
    const rec = { ...c.record };
    if (moveTo) rec.in = moveTo;
    else delete rec.in;
    await api.saveRecord("place", rec, c.path, c.version);
  }
  for (const c of printers) {
    const rec = { ...c.record };
    if (rec.in === id) {
      if (moveTo) rec.in = moveTo;
      else delete rec.in;
    }
    if (rec.feeds) rec.feeds = rec.feeds.map((f) => (f.in === id ? { ...f, in: moveTo ?? undefined } : f));
    await api.saveRecord("companion", rec, c.path, c.version);
  }
  const label = labelOf(ws.labels, { kind: "place", id });
  if (label) await assignLabel(label, undefined);
  await api.deleteRecord(p.path, p.version);
}

export function PlaceForm(props: {
  existing?: StoredRecord<Place>;
  /** For a new place: what it's inside, and its kind to start with. */
  parent?: string;
  defaultKind?: string;
  busy: boolean;
  run: (f: () => Promise<void>) => Promise<void>;
  onDone: () => void;
  /** After a delete, e.g. to show where its things went. */
  onDeleted?: (movedTo: string | null) => void;
  /** Open with the delete question showing. */
  startDeleting?: boolean;
}) {
  const ws = useWorkshop();
  const p = props.existing?.record;
  const [name, setName] = useState(p?.name ?? "");
  const [kind, setKind] = useState(p?.kind ?? props.defaultKind ?? "dry_box");
  const [humidity, setHumidity] = useState(p?.humidity_pct !== undefined ? String(p.humidity_pct) : "");
  const [slots, setSlots] = useState(p?.slots ? String(p.slots) : "");
  const [storage, setStorage] = useState<Storage | "">(p?.storage ?? "");
  const usual = placeStorage({ id: "", name: "", kind });
  const [notes, setNotes] = useState(p?.notes ?? "");
  const usualDesiccant = (storage || usual) === "desiccant";
  const [desiccant, setDesiccant] = useState(p?.desiccant?.has ?? usualDesiccant);
  const [canDry, setCanDry] = useState(!!p?.can_dry);
  const [feedPort, setFeedPort] = useState<"" | "ptfe" | "none">(p?.feed_port ?? "");
  const [catalogId, setCatalogId] = useState<string | undefined>(p?.catalog_id);
  const [dryTempsC, setDryTempsC] = useState<number[] | undefined>(p?.dry_temps_c);
  const [maxDryC, setMaxDryC] = useState<number | undefined>(p?.max_dry_c);
  const [unitQuery, setUnitQuery] = useState("");
  const [inside, setInside] = useState(p?.in ?? props.parent ?? "");
  const [isDefault, setDefault] = useState(!!p?.default);
  const [address, setAddress] = useState(p?.address ?? "");
  const site = kind === "site";
  const container = isContainer(kind);
  const catalogMatches = !p && unitQuery.trim()
    ? searchStorageUnits(ws.catalog?.storage_units, unitQuery, ["dryer", "inline_dryer", "drying_cabinet", "dry_box", "feeder_box", "dehumidifier_cabinet", "storage_rack", "vacuum_bag"]).slice(0, 6)
    : [];
  const pickCatalogUnit = (u: StorageUnit) => {
    const applied = applyUnitToPlace(u);
    setName(applied.name ?? storageUnitLabel(u));
    if (applied.kind) setKind(applied.kind);
    if (applied.slots != null) setSlots(String(applied.slots));
    if (applied.storage) setStorage(applied.storage);
    setCanDry(!!applied.can_dry);
    if (applied.feed_port) setFeedPort(applied.feed_port);
    setDryTempsC(applied.dry_temps_c);
    setMaxDryC(applied.max_dry_c);
    setCatalogId(applied.catalog_id);
    setUnitQuery("");
  };
  // What "default" means for it: the default site, or the default shelf of the site or room it's in.
  const areaName = (() => {
    if (!inside) return "";
    const tmp = [...ws.places.filter((x) => x.record.id !== p?.id), { record: { id: "__new", name, kind, in: inside } as Place, path: "", version: "" }];
    return areaOf(tmp as typeof ws.places, "__new")?.name ?? "";
  })();
  const within = p ? placesWithin(ws.places, p.id) : new Set<string>();
  const parents = ws.places.filter((x) => x.record.id !== p?.id && !within.has(x.record.id));
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(!!props.startDeleting);
  const inside_ = p ? placeContents(ws, p.id) : { count: 0, spools: [], places: [], printers: [] };
  const shelf = defaultShelf(ws.places);
  const [moveTo, setMoveTo] = useState(p?.in ?? (shelf && shelf.id !== p?.id ? shelf.id : ""));
  const label = p ? labelOf(ws.labels, { kind: "place", id: p.id }) : undefined;
  const remove = () =>
    props.existing &&
    props.run(async () => {
      await removePlace(ws, props.existing!, moveTo || null);
      props.onDone();
      props.onDeleted?.(moveTo || p?.in || null);
    });

  const save = () => {
    const n = name.trim();
    if (!n) return setError("Give it a name, like “Dry box 1” or “Garage rack”.");
    let id = p?.id ?? (slugify(n) || "place");
    if (!p) {
      const taken = new Set(ws.places.map((x) => x.record.id));
      for (let i = 2; taken.has(id); i++) id = `${slugify(n) || "place"}-${i}`;
    }
    const record: Place = {
      ...(p ?? {}),
      id,
      name: n,
      kind,
      slots: Number(slots) >= 1 ? Math.round(Number(slots)) : undefined,
      storage: storage || undefined,
      humidity_pct: humidity.trim() && Number.isFinite(Number(humidity)) ? Number(humidity) : undefined,
      notes: notes.trim() || undefined,
      can_dry: kind !== "dryer" && canDry ? true : undefined,
      feed_port: container && feedPort ? feedPort : undefined,
      catalog_id: catalogId || undefined,
      dry_temps_c: dryTempsC?.length ? dryTempsC : undefined,
      max_dry_c: maxDryC ?? undefined,
      in: inside || undefined,
      default: isDefault ? true : undefined,
      address: site && address.trim() ? address.trim() : undefined,
    };
    if (site) {
      delete record.slots;
      delete record.storage;
      delete record.humidity_pct;
      delete record.can_dry;
    }
    // Desiccant: keep its history; only note "has" when it differs from the usual for this kind.
    const des = { ...(p?.desiccant ?? {}), has: desiccant === ((storage || placeStorage({ id: "", name: "", kind })) === "desiccant") ? undefined : desiccant };
    if (Object.values(des).some((v) => v !== undefined)) record.desiccant = des;
    else delete record.desiccant;
    props.run(async () => {
      await api.saveRecord("place", record, props.existing?.path, props.existing?.version);
      // Only one default per site or room (and one default site).
      if (record.default) {
        const tmp = [...ws.places.filter((x) => x.record.id !== id), { record, path: "", version: "" }] as typeof ws.places;
        const mine = site ? "site" : areaOf(tmp, id)?.id ?? "";
        for (const o of ws.places) {
          if (o.record.id === id || !o.record.default) continue;
          const theirs = o.record.kind === "site" ? "site" : AREA_KINDS.has(o.record.kind) ? null : areaOf(tmp, o.record.id)?.id ?? "";
          if (theirs !== mine) continue;
          const r = { ...o.record };
          delete r.default;
          await api.saveRecord("place", r, o.path, o.version);
        }
      }
      // A new site comes with a shelf to put things on, its default.
      if (site && !p) {
        let sid = `${id}-shelf`;
        for (let i = 2; ws.places.some((x) => x.record.id === sid); i++) sid = `${id}-shelf-${i}`;
        await api.saveRecord("place", { id: sid, name: "Shelf", kind: "shelf", in: id, default: true } as Place);
      }
      props.onDone();
    });
  };

  return (
    <div className="place-form">
      {!p && (ws.catalog?.storage_units?.length ?? 0) > 0 && (
        <div className="unit-picker">
          <label className="field wide">
            Pick a dryer, dry box, or cabinet from catalog (or fill manually below)
            <div className="unit-picker-row">
              <input
                type="search"
                value={unitQuery}
                placeholder="Search e.g. Sovol SH01, Sunlu S4, PolyDryer, Cereal box…"
                onChange={(e) => setUnitQuery(e.target.value)}
              />
              {catalogId && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setCatalogId(undefined);
                    setDryTempsC(undefined);
                    setMaxDryC(undefined);
                  }}
                >
                  Custom
                </button>
              )}
            </div>
          </label>
          {catalogMatches.length > 0 && (
            <div className="unit-picker-list">
              {catalogMatches.map((u) => (
                <button key={u.id} type="button" className="unit-picker-item" onClick={() => pickCatalogUnit(u)}>
                  <b>{storageUnitLabel(u)}</b>
                  <span className="small muted">
                    {[u.slots ? `${u.slots} slots` : null, u.note].filter(Boolean).join(" · ")}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="form-grid">
        <label className="field">
          Name
          <input autoFocus value={name} placeholder="e.g. Dry box 1" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
        </label>
        <label className="field">
          Kind
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            {PLACE_KINDS.map((k) => (
              <option key={k.id} value={k.id}>{k.label}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Inside
          <select value={inside} onChange={(e) => setInside(e.target.value)}>
            <option value="">Nothing (top level)</option>
            {parents.map((x) => (
              <option key={x.record.id} value={x.record.id}>{placeName(ws.places, x.record.id)}</option>
            ))}
          </select>
          <span className="from">A room, a shelf… so labels read “Garage › Shelf 2 › Dry box 1”.</span>
        </label>
        {site && (
          <label className="field">
            Address (optional)
            <input value={address} placeholder="e.g. 12 Main St" autoComplete="street-address" onChange={(e) => setAddress(e.target.value)} />
          </label>
        )}
        {!site && <label className="field">
          Slots
          <input type="number" min={1} value={slots} placeholder="No limit" onChange={(e) => setSlots(e.target.value)} />
          <span className="from">How many spools fit. Empty for an open shelf.</span>
        </label>}
        {!site && <label className="field">
          Keeps moisture out
          <select value={storage} onChange={(e) => setStorage(e.target.value as Storage | "")}>
            <option value="">Usual: {storageLabel(usual).toLowerCase()}</option>
            {STORAGE.map((x) => (
              <option key={x.id} value={x.id}>{x.label}</option>
            ))}
          </select>
        </label>}
        {!site && <label className="field">
          Humidity (optional)
          <input type="number" min={0} max={100} value={humidity} placeholder="% RH" onChange={(e) => setHumidity(e.target.value)} />
        </label>}
        {container && (
          <label className="field">
            Feed port when docked
            <select value={feedPort} onChange={(e) => setFeedPort(e.target.value as "" | "ptfe" | "none")}>
              <option value="">Default (PTFE / sealed)</option>
              <option value="ptfe">PTFE / spigot (stays sealed while feeding)</option>
              <option value="none">None (lid open — counts as room air)</option>
            </select>
          </label>
        )}
      </div>
      <div className="place-checks">
        {site ? (
          <label className="check"><input type="checkbox" checked={isDefault} onChange={(e) => setDefault(e.target.checked)} /> Default site (things go here when you don't say where)</label>
        ) : kind !== "room" && (
          <label className="check"><input type="checkbox" checked={isDefault} onChange={(e) => setDefault(e.target.checked)} /> Default shelf{areaName ? ` for ${areaName}` : ""} (new spools go here when you don't say where)</label>
        )}
        {!site && <label className="check"><input type="checkbox" checked={desiccant} onChange={(e) => setDesiccant(e.target.checked)} /> Holds desiccant (track when it's changed)</label>}
        {kind !== "dryer" && !site && <label className="check"><input type="checkbox" checked={canDry} onChange={(e) => setCanDry(e.target.checked)} /> Can dry spools (offer "Mark dried" when one comes out)</label>}
      </div>
      <label className="field wide">
        Notes
        <input value={notes} placeholder="e.g. Desiccant changed 2026-11-20" onChange={(e) => setNotes(e.target.value)} />
      </label>
      {!site && p && onComputer && <PlaceSensorRow place={p} />}
      {error && <div className="notice error">{error}</div>}
      {deleting && p && (
        <div className="notice place-delete">
          {p.default ? (
            <span>{p.name} is the default {site ? "site" : "shelf"}. Mark another {site ? "site" : "shelf or cabinet"} as the default first, then delete this one.</span>
          ) : (
            <>
              <b>Delete {p.name}?</b>
              {inside_.count > 0 && (
                <label className="field">
                  Move what's in it ({[inside_.spools.length && `${inside_.spools.length} ${inside_.spools.length === 1 ? "spool" : "spools"}`, inside_.places.length && `${inside_.places.length} ${inside_.places.length === 1 ? "location" : "locations"}`, inside_.printers.length && `${inside_.printers.length} ${inside_.printers.length === 1 ? "printer" : "printers"}`].filter(Boolean).join(", ")}) to
                  <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)}>
                    <option value="">{shelf && shelf.id !== p.id ? `Default shelf (${shelf.name}); locations to the top level` : "Top level (spools to no location)"}</option>
                    {parents.map((x) => (
                      <option key={x.record.id} value={x.record.id}>{placeName(ws.places, x.record.id)}{x.record.id === p.in ? " (where it is now)" : ""}</option>
                    ))}
                  </select>
                </label>
              )}
              {label && <span className="small">Its label {showCode(label.record.id)} becomes free to stick on something else.</span>}
              <div className="actions">
                <button className="btn" onClick={() => setDeleting(false)}>Keep it</button>
                <button className="btn danger" disabled={props.busy} onClick={remove}>Delete</button>
              </div>
            </>
          )}
        </div>
      )}
      <div className="actions">
        {p && !deleting && <button className="btn danger" style={{ marginRight: "auto" }} onClick={() => setDeleting(true)}>Delete…</button>}
        <button className="btn" onClick={props.onDone}>Cancel</button>
        <button className="btn primary" disabled={props.busy} onClick={save}>{p ? "Save" : "Add location"}</button>
      </div>
    </div>
  );
}

/** Sensor row inside PlaceForm: shows current link and opens a nearby BLE picker. */
function PlaceSensorRow(props: { place: Place }) {
  const ws = useWorkshop();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<BleHeardResponse | null>(null);
  const [history, setHistory] = useState<Record<string, RhSample[]>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const livePlace = ws.places.find((x) => x.record.id === props.place.id)?.record ?? props.place;
  const linked = livePlace.sensor;
  const last4 = linked ? sensorLast4(linked.id) : null;

  const refresh = () =>
    api
      .bleHeard()
      .then((res) => {
        setData(res);
        setHistory((prev) => recordBreathSamples(prev, res.heard, Date.now()));
      })
      .catch((e) => setErr(String(e).replace(/^Error: /, "")));

  useEffect(() => {
    if (!open) return;
    refresh();
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [open]);

  const sortedHeard = sortHeardByRssi(data?.heard ?? []);

  const pick = async (h: BleHeardSensor) => {
    setBusy(true);
    setErr(null);
    try {
      const suffix = h.short_id ?? h.radio_id.slice(-5);
      const name = h.name?.trim() || `${h.model} (${suffix})`;
      if (!h.added) {
        await api.bleSensorAdd(h.id, name, h.model, { radioId: h.radio_id });
      }
      const sensor = { source: "ble" as const, id: h.added_id ?? h.id, name, ...(h.model ? { model: h.model } : {}) };
      const changes = planSensorMove(
        ws.places.map((x) => x.record),
        sensor,
        props.place.id,
      );
      for (const ch of changes) {
        const cur = ws.places.find((x) => x.record.id === ch.place.id);
        if (!cur) continue;
        const saved = await api.saveRecord("place", ch.place, cur.path, cur.version);
        ws.patchRecord("place", saved);
      }
      setOpen(false);
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const unlink = async () => {
    if (!linked) return;
    setBusy(true);
    setErr(null);
    try {
      const changes = planSensorMove(ws.places.map((x) => x.record), linked, "");
      for (const ch of changes) {
        const cur = ws.places.find((x) => x.record.id === ch.place.id);
        if (!cur) continue;
        const saved = await api.saveRecord("place", ch.place, cur.path, cur.version);
        ws.patchRecord("place", saved);
      }
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="field wide">
      <span>Sensor</span>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 4 }}>
        {linked ? (
          <>
            <b>{linked.name}</b>
            {last4 && <span className="ble-short-id" title="Last 4 characters of address">{last4}</span>}
            <button type="button" className="btn" disabled={busy} onClick={() => setOpen((v) => !v)}>
              {open ? "Close" : "Change sensor…"}
            </button>
            <button type="button" className="linkish small" disabled={busy} onClick={unlink}>
              Unlink
            </button>
          </>
        ) : (
          <button type="button" className="btn" disabled={busy} onClick={() => setOpen((v) => !v)}>
            {open ? "Close" : "Add nearby sensor…"}
          </button>
        )}
      </div>
      {open && (
        <div className="ble-section" style={{ marginTop: 8 }}>
          <div className="small muted" style={{ marginBottom: 6 }}>
            {BREATH_HINT} Sorted strongest signal first.
          </div>
          {err && <div className="notice error">{err}</div>}
          {!data?.listening && sortedHeard.length === 0 ? (
            <div className="small muted">
              Bluetooth listening is off.{" "}
              <button
                type="button"
                className="linkish small"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api.bleSetListening(true);
                    await refresh();
                  } catch (e) {
                    setErr(String(e).replace(/^Error: /, ""));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Turn on Bluetooth listening
              </button>
            </div>
          ) : sortedHeard.length === 0 ? (
            <div className="small muted">No nearby Bluetooth hygrometers heard yet. Keep one close; most broadcast every few seconds.</div>
          ) : (
            sortedHeard.map((h) => {
              const dist = rssiDistanceLabel(h.rssi);
              const breathed = detectBreath(history[h.id] ?? history[h.radio_id], Date.now());
              const sid = sensorLast4(h.id) ?? h.short_id;
              return (
                <div
                  key={h.radio_id}
                  className="ble-row"
                  style={breathed ? { borderColor: "var(--accent, #2e7d32)", background: "rgba(46, 125, 50, 0.08)" } : undefined}
                >
                  <div className="ble-row-info">
                    <div className="ble-row-title">
                      <b>{h.name?.trim() || h.model}</b>
                      {sid && <span className="ble-short-id">{sid}</span>}
                      {dist && <span className="ble-badge">{dist}</span>}
                      {breathed && <span className="ble-badge warn">just breathed on</span>}
                    </div>
                    <span className="small muted">
                      {[
                        h.rh !== null && h.rh !== undefined ? `${Math.round(h.rh)}% RH` : null,
                        h.temp_c !== null && h.temp_c !== undefined ? `${h.temp_c.toFixed(1)}°C` : null,
                        h.rssi !== null && h.rssi !== undefined ? `${h.rssi} dBm` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </div>
                  <div className="ble-row-actions">
                    <button type="button" className="btn primary" disabled={busy} onClick={() => pick(h)}>
                      {h.added ? "Link" : "Add & link"}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
