import { portal } from "./portal";
import PrinterCheck from "./PrinterCheck";
import { isTested } from "../tester.pure";
import SlicerSend, { WatchFolder } from "./SlicerSend";
import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { api, inDemo, inHub } from "../api";
import type { CatalogPrinter, Companion, CompanionStatus, Live, NetFind, ScryingRoute, StorageUnit, StoredRecord } from "../types";
import NetworkFinder, { networkOfFind } from "./NetworkFinds";
import { slugify } from "../util";
import { useWorkshop } from "../workshop";
import { HELP_LINK_TARGETS } from "../guides";
import HelpSheet from "./HelpSheet";
import { STANDS } from "../sites";
import { canDry, placeName, ENCLOSURES, enclosureLabel, stockEnclosure, FEED_KINDS, feedsOf, feedStorage, STORAGE, storageLabel, unloadSpool } from "../spools";
import type { Enclosure, Feed, Storage } from "../types";
import CloseX from "./CloseX";
import { channelsOf, gearOf, gearForHeads, installedNozzles, withGear, HEAD_KINDS, NOZZLE_SIZES, NOZZLE_TYPES } from "../gear";
import type { HeadKind } from "../types";
import { applyUnitToFeed, searchStorageUnits, storageUnitCanDry, storageUnitDryRange, storageUnitLabel } from "../places.pure";
import { ensureFeedUnitIds, moveFeedUnit } from "../boxes";

const UNITS = ["None", "Bambu AMS", "Bambu AMS Lite", "Bambu AMS 2 Pro", "Anycubic ACE Pro", "Creality CFS", "Creality QuarTeks", "Other"];

type HeadPick = { size: number; type: string; high_flow?: boolean };

/** "Left" and "Right" for two side-by-side heads, else "Head 2", "Tool 3"... */
function headName(i: number, heads: number, kind: HeadKind): string {
  if (heads <= 1) return kind === "channels" ? "The nozzle" : "Nozzle";
  if (heads === 2 && kind === "dual") return i === 0 ? "Left nozzle" : "Right nozzle";
  if (heads === 2 && kind === "independent") return i === 0 ? "Left head" : "Right head";
  return `${kind === "toolchanger" || kind === "indx" ? "Tool" : "Head"} ${i + 1}`;
}

/**
 * Add a printer (pick a catalog model, then name it) or edit one you have.
 */
export default function PrinterForm(props: {
  start?: CatalogPrinter;
  /** Printers seen on the network, for the "Find on my network" choice (computer only). */
  network?: { finds: NetFind[]; fresh: NetFind[]; refresh: () => Promise<void> };
  /** Open on "Find on my network". */
  startOnNetwork?: boolean;
  existing?: StoredRecord<Companion>;
  /** Optional override for initial status (e.g. "active" when clicking Set up connection). */
  initialStatus?: CompanionStatus;
  /** Scroll to Live status (and focus Bambu access code when present). */
  focusLive?: boolean;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const { existing, onClose, onSaved } = props;
  const ws = useWorkshop();
  const catalogById = useMemo(() => new Map((ws.catalog?.printers ?? []).map((p) => [p.id, p])), [ws.catalog]);
  const [model, setModel] = useState<CatalogPrinter | undefined>(
    props.start ?? (existing?.record.catalog_id ? catalogById.get(existing.record.catalog_id) : undefined),
  );
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query);

  const c = existing?.record;
  const [nickname, setNickname] = useState(c?.nickname ?? "");
  const [tab, setTab] = useState<"catalog" | "network">(props.startOnNetwork && props.network ? "network" : "catalog");
  const [fromFind, setFromFind] = useState<NetFind | undefined>();
  const [modelName, setModelName] = useState(c?.model ?? model?.model ?? "");
  const [nozzles, setNozzles] = useState<string[]>(c?.nozzles ?? []);
  const [unit, setUnit] = useState(c?.unit ?? "None");
  const [feeds, setFeeds] = useState<Feed[]>(() => feedsOf(c));
  const [heads, setHeads] = useState(c?.heads ?? 1);
  const [headKind, setHeadKindState] = useState<HeadKind>(
    c?.head_kind ?? ((c?.heads ?? 1) > 1 ? (/\b[HX]2D\b/i.test(c?.model ?? "") ? "dual" : "independent") : c && channelsOf(c) ? "channels" : "single"),
  );
  const [channels, setChannels] = useState(c?.nozzle_channels ?? (c ? channelsOf(c) : undefined) ?? 4);
  // What sits on each head now: size, type, high flow.
  const [headNozzles, setHeadNozzles] = useState<HeadPick[]>(() => {
    const cat = c?.catalog_id ? catalogById.get(c.catalog_id) : props.start;
    const gear = c ? gearOf(c, cat) : [];
    const on = c ? installedNozzles(c, gear) : [];
    return Array.from({ length: Math.max(1, c?.heads ?? 1) }, (_, i) => {
      const g = gear.find((x) => x.id === on[i]);
      return g?.size
        ? { size: g.size, type: g.type ?? cat?.nozzle_type ?? "brass", high_flow: g.high_flow }
        : { size: Number(c?.nozzles?.[0]) || 0.4, type: cat?.nozzle_type ?? "brass" };
    });
  });
  const setHeadKind = (k: HeadKind) => {
    setHeadKindState(k);
    if (k === "single" || k === "channels" || (k === "changer" && headKind !== "changer")) setHeads(1);
    else if (k === "dual") setHeads(2);
    else if (k !== "changer" && heads < 2) setHeads(2);
  };
  // Keep one nozzle pick per head, copying the last one onto new heads.
  useEffect(() => {
    setHeadNozzles((hs) => (hs.length === heads ? hs : Array.from({ length: heads }, (_, i) => hs[i] ?? hs[hs.length - 1] ?? { size: 0.4, type: "brass" })));
  }, [heads]);
  const setHeadNozzle = (i: number, patch: Partial<HeadPick>) => setHeadNozzles((hs) => hs.map((h, j) => (j === i ? { ...h, ...patch } : h)));
  const route = c?.scrying as ScryingRoute | undefined;
  const [liveKind, setLiveKind] = useState<"" | "moonraker" | "bambu" | "anycubic">(route?.kind ?? "");
  const [liveHost, setLiveHost] = useState(route?.host ?? "");
  const [helpSlug, setHelpSlug] = useState<string | null>(null);
  const [liveTest, setLiveTest] = useState<{ busy?: boolean; live?: Live; error?: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const linkedIp = (fromFind ? networkOfFind(fromFind).ip : c?.network?.ip) ?? "";
  // Bambu: serial (else the linked one), access code (typed now; the saved one stays in the keychain), trusted certificate.
  const linkedSerial = (fromFind ? networkOfFind(fromFind).serial : c?.network?.serial) ?? "";
  const [bambuSerial, setBambuSerial] = useState(route?.serial ?? "");
  const [bambuCode, setBambuCode] = useState("");
  const [bambuPin, setBambuPin] = useState(route?.pin ?? "");
  const [hasCode, setHasCode] = useState(false);
  const liveSectionRef = useRef<HTMLDivElement>(null);
  const bambuCodeRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (c?.id && route?.kind === "bambu" && !inHub) api.printerBambuHasCode(c.id).then(setHasCode).catch(() => {});
  }, [c?.id]);
  useEffect(() => {
    if (!props.focusLive) return;
    liveSectionRef.current?.scrollIntoView({ block: "center" });
    bambuCodeRef.current?.focus();
  }, [props.focusLive]);
  const testLive = async () => {
    setLiveTest({ busy: true });
    try {
      if (liveKind === "bambu") {
        const r = await api.printerBambuTest(c?.id, liveHost.trim() || linkedIp, bambuSerial.trim() || linkedSerial, bambuCode.trim() || undefined);
        setBambuPin(r.pin);
        setLiveTest({ live: r.live });
      } else {
        setLiveTest({ live: await api.printerTest(liveKind || "moonraker", liveHost.trim() || linkedIp) });
      }
    } catch (e) {
      setLiveTest({ error: String(e).replace(/^Error: /, "") });
    }
  };
  const [enclosure, setEnclosure] = useState<Enclosure | "">(c?.enclosure ?? "");
  const stock = stockEnclosure(modelName || model?.model, model ?? ws.catalog?.printers.find((p) => p.id === c?.catalog_id));
  // Tool changers: one spool straight to each nozzle; units can be added per nozzle after.
  const onePerNozzle = () =>
    setFeeds(Array.from({ length: heads }, (_, i) => ({ id: i === 0 ? "main" : `nozzle-${i + 1}`, name: `Spool ${i + 1}`, kind: "holder", slots: 1, head: i + 1 })));
  const changeUnit = (u: string) => {
    setUnit(u);
    // The first feed follows the unit you pick.
    setFeeds((fs) => [
      { ...fs[0], name: u === "None" ? "Spool holder" : u, kind: u === "None" ? "holder" : "unit", slots: u === "None" ? 1 : 4, storage: undefined },
      ...fs.slice(1),
    ]);
  };
  // Slot n goes to nozzle n, wrapping round when the box has more slots than there are nozzles.
  const oneToOne = (slots: number) => Array.from({ length: slots }, (_, k) => (k % heads) + 1);
  const setFeedField = (i: number, patch: Partial<Feed>) => setFeeds((fs) => fs.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const addFeed = (kind: string, name: string) =>
    setFeeds((fs) => {
      let id = slugify(name) || "feed";
      for (let n = 2; fs.some((f) => f.id === id); n++) id = `${slugify(name) || "feed"}-${n}`;
      // A holder or direct mount on a printer with a unit is usually switched over by hand.
      const manual = (kind === "holder" || kind === "direct") && fs.some((f) => f.kind === "unit") ? true : undefined;
      return [...fs, { id, name, kind, slots: FEED_KINDS.find((k) => k.id === kind)?.slots ?? 1, manual }];
    });
  const addSharedBox = () =>
    setFeeds((fs) => {
      let id = "box";
      for (let n = 2; fs.some((f) => f.id === id); n++) id = `box-${n}`;
      return [...fs, { id, name: "Filament box", kind: "unit", slots: heads, storage: "enclosed", slot_heads: oneToOne(heads) }];
    });
  const [status, setStatus] = useState<CompanionStatus | "">(props.initialStatus ?? c?.status ?? "");
  const [pickingUnit, setPickingUnit] = useState(false);
  const [unitQuery, setUnitQuery] = useState("");
  const [movingFeedId, setMovingFeedId] = useState<string | null>(null);
  const [moveTargetId, setMoveTargetId] = useState("");
  const [moveBusy, setMoveBusy] = useState(false);
  const otherPrinters = useMemo(
    () => ws.companions.filter((x) => x.record.id !== existing?.record.id).sort((a, b) => a.record.nickname.localeCompare(b.record.nickname)),
    [ws.companions, existing?.record.id],
  );
  const unitCatalogResults = useMemo(
    () => searchStorageUnits(ws.catalog?.storage_units, unitQuery, ["feed_unit", "add_on"]).slice(0, 20),
    [ws.catalog?.storage_units, unitQuery],
  );
  const addCatalogUnit = (u: StorageUnit) => {
    const patch = applyUnitToFeed(u);
    const label = patch.name ?? storageUnitLabel(u);
    setFeeds((fs) => {
      let id = slugify(label) || "unit";
      for (let n = 2; fs.some((f) => f.id === id); n++) id = `${slugify(label) || "unit"}-${n}`;
      return [...fs, { id, name: label, kind: patch.kind ?? "unit", slots: patch.slots ?? 4, ...patch }];
    });
    setPickingUnit(false);
    setUnitQuery("");
  };
  const doMoveFeedUnit = async (feedId: string) => {
    if (!existing || !moveTargetId || moveBusy) return;
    const target = ws.companions.find((x) => x.record.id === moveTargetId);
    if (!target) return;
    setMoveBusy(true);
    setError(null);
    try {
      await moveFeedUnit(ws, existing, feedId, target);
      setFeeds((fs) => fs.filter((f) => f.id !== feedId));
      setMovingFeedId(null);
      setMoveTargetId("");
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setMoveBusy(false);
    }
  };
  const [slicerPrintMode, setSlicerPrintMode] = useState<"ask" | "auto">(c?.slicer_print_mode ?? "ask");
  const [notes, setNotes] = useState(c?.notes ?? "");
  const [place, setPlace] = useState(c?.in ?? "");
  // Where a printer or a feed can sit: sites, rooms, shelves. Not a dryer or a dry box (plus whatever it's set to now).
  const stands = (now?: string) => ws.places.filter((p) => STANDS.has(p.record.kind) || p.record.id === now);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const results = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return (ws.catalog?.printers ?? [])
      .filter((p) => words.every((w) => `${p.brand} ${p.model}`.toLowerCase().includes(w)))
      .slice(0, 40);
  }, [q, ws.catalog]);

  const pick = (p: CatalogPrinter) => {
    setModel(p);
    setModelName(p.model);
    if (!nozzles.length && p.nozzles?.includes(0.4)) setNozzles(["0.4"]);
    if (!existing) setHeadNozzles((hs) => hs.map((h) => ({ ...h, type: p.nozzle_type ?? h.type })));
  };

  /** "Add as new" from a printer found on the network. */
  const addFound = (f: NetFind, guess?: CatalogPrinter) => {
    setFromFind(f);
    if (f.name) setNickname(f.name);
    // A Bambu printer found on the network: its live status needs only the access code.
    if (f.kind === "bambu" && !liveKind) setLiveKind("bambu");
    if (guess) pick(guess);
    else setQuery([f.maker, f.model].filter(Boolean).join(" ") || "");
    setTab("catalog");
  };

  const toggleNozzle = (n: string) =>
    setNozzles((s) => (s.includes(n) ? s.filter((x) => x !== n) : [...s, n].sort()));

  const save = async () => {
    setError(null);
    const name = nickname.trim() || modelName.trim();
    if (!name) return setError("Give it a name.");
    const id = c?.id ?? slugify(name);
    if (!c && ws.companions.some((x) => x.record.id === id)) {
      return setError(`You already have a printer called "${name}". Pick another name.`);
    }
    const normalizedFeeds = ensureFeedUnitIds(
      feeds.map((f) => ({
        ...f,
        name: f.name.trim() || "Feed",
        slots: Math.max(1, Math.round(f.slots || 1)),
        ...feedNozzles(f, heads),
        manual: f.manual || undefined,
        ext_port: (liveKind === "bambu" && f.kind !== "unit" && f.ext_port) || undefined,
      })),
    );
    const record: Companion = {
      ...(c ?? {}),
      id,
      nickname: name,
      catalog_id: model?.id,
      brand: model?.brand ?? c?.brand ?? "",
      model: modelName.trim() || model?.model || "",
      status: status || undefined,
      nozzles,
      unit: unit === "None" ? undefined : unit,
      feeds: normalizedFeeds,
      heads: heads > 1 ? heads : undefined,
      head_kind: headKind,
      nozzle_channels: headKind === "channels" ? Math.max(2, Math.min(8, Math.round(channels || 2))) : undefined,
      enclosure: enclosure || undefined,
      ext_feed: feeds.some((f) => f.id === c?.ext_feed && f.ext_port) ? c?.ext_feed : undefined,
      manual_in_use: (c?.manual_in_use ?? []).filter((id) => feeds.some((f) => f.id === id && f.manual)),
      slots: undefined,
      feed_storage: undefined,
      slicer_print_mode: slicerPrintMode === "ask" ? undefined : slicerPrintMode,
      notes: notes.trim() || undefined,
      in: place || undefined,
      scrying: status === "on_order"
        ? undefined
        : liveKind
          ? liveKind === "bambu"
            ? { kind: "bambu", host: liveHost.trim() || undefined, serial: bambuSerial.trim() || undefined, pin: bambuPin || undefined }
            : { kind: liveKind, host: liveHost.trim() || undefined }
          : undefined,
      ...(fromFind ? { network: networkOfFind(fromFind) } : {}),
    };
    // The nozzles you own: the sizes ticked below, plus what sits on each head.
    const picks = headNozzles.slice(0, Math.max(1, heads));
    const owned = gearOf(c ?? record, model).filter(
      (g) => g.kind !== "nozzle" || nozzles.includes(String(g.size)) || picks.some((p) => p.size === g.size),
    );
    for (const n of nozzles) {
      if (!owned.some((g) => g.kind === "nozzle" && String(g.size) === n)) {
        owned.push({ id: `nozzle-${n}-${owned.length + 1}`, kind: "nozzle", size: Number(n), type: model?.nozzle_type, count: 1 });
      }
    }
    const { gear, ids } = gearForHeads(owned, picks);
    const geared = withGear(record, gear, { ...(c?.installed ?? {}), nozzles: ids });
    // Sizes on the heads count as owned too; keep any you ticked that have no gear yet.
    geared.nozzles = [...new Set([...geared.nozzles!, ...nozzles])].sort((a, b) => Number(a) - Number(b));
    setBusy(true);
    try {
      await api.saveRecord("companion", geared, existing?.path, existing?.version);
      if (liveKind === "bambu" && bambuCode.trim()) await api.printerBambuCode(id, bambuCode.trim());
      // Spools in a feed or slot that no longer exists go back on the shelf.
      for (const sp of ws.spools) {
        const l = sp.record.location;
        if (!l || l.companion !== id || sp.record.emptied) continue;
        const f = geared.feeds!.find((x) => x.id === (l.feed ?? geared.feeds![0].id)) ?? (l.feed ? undefined : geared.feeds![0]);
        if (!f || (l.slot ?? 1) > f.slots) await unloadSpool(sp);
      }
      await ws.reload();
      onSaved(id);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return portal(
    <div className="overlay center" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>{existing ? `Edit ${c?.nickname}` : "Add a printer"}</h2>
        {!model && !existing && props.network && (
          <div className="seg add-tabs" role="tablist">
            <button role="tab" aria-selected={tab === "catalog"} className={tab === "catalog" ? "on" : ""} onClick={() => setTab("catalog")}>Pick a model</button>
            <button role="tab" aria-selected={tab === "network"} className={tab === "network" ? "on" : ""} onClick={() => setTab("network")}>
              Find on my network{props.network.fresh.length ? ` (${props.network.fresh.length})` : ""}
            </button>
          </div>
        )}
        {!model && !existing && tab === "network" && props.network ? (
          <NetworkFinder finds={props.network.finds} refresh={props.network.refresh} onAdd={addFound} />
        ) : !model && !existing ? (
          <>
            {fromFind && <div className="notice small">Adding the printer found at {fromFind.ip}. Pick its model.</div>}
            <div className="muted small">Search the catalog of 458 printers. If yours isn't there yet, pick the closest one and rename the model.</div>
            <input
              className="search wide-input"
              autoFocus
              placeholder="e.g. A1, Kobra S1 Max, SPARKX"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="pick-list">
              {results.map((p) => (
                <button key={p.id} className="pick-row" onClick={() => pick(p)}>
                  <strong>{p.model}</strong>
                  <span className="muted small">
                    {p.build_volume ? `${p.build_volume.x}×${p.build_volume.y}×${p.build_volume.z} mm` : ""}
                  </span>
                </button>
              ))}
              {q && results.length === 0 && <div className="empty">No match. Try fewer words.</div>}
            </div>
          </>
        ) : (
          <>
            <div className="muted small">
              {model ? (
                <>
                  Based on <strong>{model.model}</strong>{" "}
                  {!existing && (
                    <button className="linkish" onClick={() => setModel(undefined)}>change</button>
                  )}
                </>
              ) : (
                "Not linked to a catalog model."
              )}
              {fromFind && <> · found on your network at {fromFind.ip}, linked when you save</>}
            </div>
            <div className="form-grid">
              <label className="field">
                Nickname
                <input autoFocus={!props.focusLive} value={nickname} placeholder={model?.model} onChange={(e) => setNickname(e.target.value)} />
              </label>
              <label className="field">
                Model
                <input value={modelName} onChange={(e) => setModelName(e.target.value)} />
                <span className="from">Change this if yours is newer, e.g. SPARKX i8 based on the i7</span>
              </label>
              <label className="field">
                Location
                <select value={place} onChange={(e) => setPlace(e.target.value)}>
                  <option value="">Not set</option>
                  {stands(place).map((p) => (
                    <option key={p.record.id} value={p.record.id}>{placeName(ws.places, p.record.id)}</option>
                  ))}
                </select>
                <span className="from">The site, room or shelf it's on. Set them up under Locations.</span>
              </label>
              <label className="field">
                Multi-material unit
                <select value={unit} onChange={(e) => changeUnit(e.target.value)}>
                  {[...new Set([...UNITS, unit])].map((u) => (
                    <option key={u}>{u}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="form-grid">
              <label className="field">
                Status
                <select value={status} onChange={(e) => setStatus(e.target.value as CompanionStatus | "")}>
                  <option value="">Active</option>
                  <option value="on_order">On order (not here yet)</option>
                  <option value="retired">Retired</option>
                </select>
                <span className="from">Mark as On order to plan feeds, gear, presets, and spools before it arrives.</span>
              </label>
              <label className="field">
                Enclosure
                <select value={enclosure} onChange={(e) => setEnclosure(e.target.value as Enclosure | "")}>
                  <option value="">{stock ? `As it comes: ${enclosureLabel(stock).toLowerCase()}` : "Not set"}</option>
                  {ENCLOSURES.map((x) => (
                    <option key={x.id} value={x.id}>{x.label}</option>
                  ))}
                </select>
                <span className="from">Added an enclosure or a chamber heater yourself? Set it here.</span>
              </label>
            </div>
            <div className="field">Heads and nozzles</div>
            <div className="feed-edit heads-edit">
              <div className="form-grid">
                <label className="field">
                  How it prints
                  <select value={headKind} onChange={(e) => setHeadKind(e.target.value as HeadKind)}>
                    {HEAD_KINDS.map((k) => (
                      <option key={k.id} value={k.id}>{k.label}</option>
                    ))}
                  </select>
                  <span className="from">{HEAD_KINDS.find((k) => k.id === headKind)?.hint}</span>
                </label>
                {headKind === "channels" ? (
                  <label className="field">
                    Channels in the nozzle
                    <input type="number" min={2} max={8} value={channels} onChange={(e) => setChannels(Math.max(2, Math.min(8, Math.round(Number(e.target.value) || 2))))} />
                    <span className="from">One per filament. They meet in the tip and share its temperature.</span>
                  </label>
                ) : headKind !== "single" && headKind !== "dual" ? (
                  <label className="field">
                    {headKind === "indx" ? "Tools" : "Heads"}
                    <input type="number" min={headKind === "changer" ? 1 : 2} max={9} value={heads} onChange={(e) => setHeads(Math.max(headKind === "changer" ? 1 : 2, Math.min(9, Math.round(Number(e.target.value) || 1))))} />
                    <span className="from">{headKind === "indx" ? "Tools in the dock. Each tool has its own nozzle and filament; each feed then picks its tool." : headKind === "changer" ? "Heads the nozzles are swapped onto: usually 1." : "2 for an IDEX printer, 4 for a Snapmaker U1, 8 for an InfiMech MX Pro. Each feed then picks its head."}</span>
                  </label>
                ) : null}
              </div>
              {headNozzles.slice(0, heads).map((h, i) => {
                const fedBy = feeds.flatMap((f) => {
                  const w = feedNozzles(f, heads);
                  if (heads <= 1 || w.head === i + 1) return [f.name];
                  const mine = (w.slot_heads ?? []).map((x, k) => (x === i + 1 ? k + 1 : 0)).filter(Boolean);
                  return mine.length ? [`${f.name} (slot${mine.length > 1 ? "s" : ""} ${mine.join(", ")})`] : [];
                });
                const sizes = [...new Set([...(model?.nozzles ?? []), ...NOZZLE_SIZES, h.size])].sort((x, y) => x - y);
                return (
                  <div key={i} className="feed-card head-card">
                    <div className="feed-card-top">
                      <b>{headName(i, heads, headKind)}</b>
                      <span className="muted small head-fed">{fedBy.length ? `Fed by ${fedBy.join(", ")}` : "Nothing feeds it yet"}</span>
                    </div>
                    <div className="feed-fields">
                      <label>
                        Nozzle size
                        <select value={h.size} onChange={(e) => setHeadNozzle(i, { size: Number(e.target.value) })}>
                          {sizes.map((n) => (
                            <option key={n} value={n}>{n} mm</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Nozzle type
                        <select value={h.type} onChange={(e) => setHeadNozzle(i, { type: e.target.value })}>
                          {NOZZLE_TYPES.map(([id, label]) => (
                            <option key={id} value={id}>{label}</option>
                          ))}
                        </select>
                      </label>
                      <label className="check head-flow">
                        <input type="checkbox" checked={!!h.high_flow} onChange={(e) => setHeadNozzle(i, { high_flow: e.target.checked || undefined })} />
                        High flow
                      </label>
                    </div>
                  </div>
                );
              })}
              {headKind === "changer" && (
                <div className="small muted">Spare nozzles for the rack go on the printer's Nozzles and plates card. Pick here the one on each head now.</div>
              )}
              <div className="small muted">Other nozzle sizes you own for it</div>
              <div className="chips">
                {(model?.nozzles ?? [0.2, 0.4, 0.6, 0.8]).map((n) => {
                  const s = String(n);
                  const onHead = headNozzles.slice(0, heads).some((h) => h.size === n);
                  return (
                    <button key={s} className={`chip ${nozzles.includes(s) || onHead ? "on" : ""}`} disabled={onHead} title={onHead ? "On a head now" : undefined} onClick={() => toggleNozzle(s)}>
                      {s} mm
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="field">Filament feeds</div>
            <div className="muted small">Every way filament reaches the head: the unit, the spool holder, a side port or hub fed from a dry box, a mount that feeds soft TPU straight to the head.</div>
            <div className="feed-edit">
              <div className="small muted">A feed listed here feeds this printer wherever it sits, like an AMS on the shelf above.</div>
              {feeds.map((f, i) => (
                <Fragment key={f.id}>
                <div className="feed-card">
                  <div className="feed-card-top">
                    <input className="feed-name" value={f.name} onChange={(e) => setFeedField(i, { name: e.target.value })} aria-label="Feed name" />
                    {existing && f.kind === "unit" && otherPrinters.length > 0 && (
                      <button
                        type="button"
                        className="btn small-btn"
                        onClick={() => {
                          setMovingFeedId(movingFeedId === f.id ? null : f.id);
                          setMoveTargetId(otherPrinters[0]?.record.id ?? "");
                        }}
                      >
                        Move unit…
                      </button>
                    )}
                    {feeds.length > 1 && (
                      <button className="btn danger small-btn" onClick={() => setFeeds((fs) => fs.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`}>Remove</button>
                    )}
                  </div>
                  {movingFeedId === f.id && (
                    <div className="move-picker small">
                      <label>
                        Move unit to:
                        <select value={moveTargetId} onChange={(e) => setMoveTargetId(e.target.value)} disabled={moveBusy}>
                          {otherPrinters.map((p) => (
                            <option key={p.record.id} value={p.record.id}>{p.record.nickname} ({p.record.model})</option>
                          ))}
                        </select>
                      </label>
                      <button type="button" className="btn primary small-btn" disabled={moveBusy || !moveTargetId} onClick={() => doMoveFeedUnit(f.id)}>
                        {moveBusy ? "Moving…" : "Move unit"}
                      </button>
                      <button type="button" className="btn small-btn" disabled={moveBusy} onClick={() => setMovingFeedId(null)}>Cancel</button>
                    </div>
                  )}
                  <div className="feed-fields">
                    <label>
                      Kind
                      <select value={f.kind} onChange={(e) => setFeedField(i, { kind: e.target.value })}>
                        {FEED_KINDS.map((k) => (
                          <option key={k.id} value={k.id}>{k.label}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Slots
                      <input type="number" inputMode="numeric" min={1} max={32} value={f.slots} onChange={(e) => setFeedField(i, { slots: Number(e.target.value) })} />
                    </label>
                    <label>
                      Keeps moisture out
                      <select value={f.storage ?? ""} onChange={(e) => setFeedField(i, { storage: (e.target.value || undefined) as Storage | undefined })}>
                        <option value="">Usual: {storageLabel(feedStorage({ ...f, storage: undefined })).toLowerCase()}</option>
                        {STORAGE.map((x) => (
                          <option key={x.id} value={x.id}>{x.label}</option>
                        ))}
                      </select>
                    </label>
                    {heads > 1 && (
                      <label>
                        Nozzle
                        <select
                          value={f.slot_heads ? "split" : f.head ?? 1}
                          onChange={(e) =>
                            e.target.value === "split"
                              ? setFeedField(i, { slot_heads: oneToOne(f.slots), head: undefined })
                              : setFeedField(i, { head: Number(e.target.value), slot_heads: undefined })
                          }
                        >
                          {Array.from({ length: heads }, (_, h) => (
                            <option key={h} value={h + 1}>Nozzle {h + 1}</option>
                          ))}
                          {f.slots > 1 && <option value="split">Per slot</option>}
                        </select>
                      </label>
                    )}
                    <label>
                      Sits in
                      <select value={f.in ?? ""} onChange={(e) => setFeedField(i, { in: e.target.value || undefined })}>
                        <option value="">On the printer</option>
                        {stands(f.in).map((p) => (
                          <option key={p.record.id} value={p.record.id}>{placeName(ws.places, p.record.id)}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="feed-checks">
                    <label title="Holds desiccant packs: SpoolBook tracks when they were changed">
                      <input type="checkbox" checked={!!f.desiccant?.has} onChange={(e) => setFeedField(i, { desiccant: { ...(f.desiccant ?? {}), has: e.target.checked } })} /> Desiccant
                    </label>
                    <label title="Can dry what's in it, like an ACE 2 Pro or AMS 2 Pro: Move offers Mark dried when a spool comes out">
                      <input type="checkbox" checked={canDry(f)} onChange={(e) => setFeedField(i, { can_dry: e.target.checked })} /> Dries
                    </label>
                    <label title="You switch over to it by hand, and the units on its nozzle can't feed until you switch back">
                      <input type="checkbox" checked={!!f.manual} onChange={(e) => setFeedField(i, { manual: e.target.checked || undefined })} /> By hand
                    </label>
                    {liveKind === "bambu" && f.kind !== "unit" && (
                      <label title="Goes into the printer's External spool input. Tick it on several feeds that share that input through a Y splitter, and the Monitor works out which one is feeding.">
                        <input type="checkbox" checked={!!f.ext_port} onChange={(e) => setFeedField(i, { ext_port: e.target.checked || undefined })} /> External port
                      </label>
                    )}
                  </div>
                {heads > 1 && f.slot_heads && (
                  <div className="feed-wiring small">
                    {Array.from({ length: f.slots }, (_, k) => (
                      <label key={k}>
                        Slot {k + 1} →{" "}
                        <select
                          value={Math.min(heads, f.slot_heads?.[k] ?? 1)}
                          onChange={(e) => setFeedField(i, { slot_heads: Array.from({ length: f.slots }, (_, j) => (j === k ? Number(e.target.value) : f.slot_heads?.[j] ?? 1)) })}
                          aria-label={`Slot ${k + 1} nozzle`}
                        >
                          {Array.from({ length: heads }, (_, h) => (
                            <option key={h} value={h + 1}>Nozzle {h + 1}</option>
                          ))}
                        </select>
                      </label>
                    ))}
                    <button className="btn small-btn" onClick={() => setFeedField(i, { slot_heads: oneToOne(f.slots) })}>1 to 1</button>
                  </div>
                )}
                </div>
                </Fragment>
              ))}
            </div>
            <div className="chips" style={{ margin: "6px 0 4px" }}>
              <button className="chip" onClick={() => setPickingUnit((v) => !v)}>+ Unit from catalog…</button>
              <button className="chip" onClick={() => addFeed("port", "Side port")}>+ Side port or hub</button>
              <button className="chip" onClick={() => addFeed("holder", "Spool holder")}>+ Spool holder</button>
              <button className="chip" onClick={() => addFeed("direct", "Direct to head")}>+ Direct to the head</button>
              <button className="chip" onClick={() => addFeed("unit", "Second unit")}>+ Custom unit</button>
              {heads > 1 && (
                <button className="chip" onClick={addSharedBox} title="One box whose slots go to different nozzles: 1 to 1, or several into one through a hub">
                  + Box for several nozzles
                </button>
              )}
              {heads > 1 && (
                <button className="chip" onClick={onePerNozzle} title="Replaces the feeds above with one spool per nozzle">
                  Tool changer: one spool per nozzle
                </button>
              )}
            </div>
            {pickingUnit && (
              <div className="unit-picker">
                <div className="unit-picker-head">
                  <input
                    className="search"
                    autoFocus
                    placeholder="Search AMS, ACE, CFS, QIDI Box, InfiMech…"
                    value={unitQuery}
                    onChange={(e) => setUnitQuery(e.target.value)}
                  />
                  <button type="button" className="btn small-btn" onClick={() => { addFeed("unit", unitQuery.trim() || "Custom unit"); setPickingUnit(false); setUnitQuery(""); }}>
                    Custom
                  </button>
                  <button type="button" className="btn small-btn" onClick={() => setPickingUnit(false)}>Close</button>
                </div>
                <div className="unit-picker-list">
                  {unitCatalogResults.map((u) => {
                    const { max_dry_c } = storageUnitDryRange(u);
                    const dries = storageUnitCanDry(u);
                    return (
                      <button key={u.id} type="button" className="pick-row" onClick={() => addCatalogUnit(u)}>
                        <strong>{storageUnitLabel(u)}</strong>
                        <span className="muted small">
                          {[u.slots ? `${u.slots} slots` : null, dries ? (max_dry_c ? `dries to ${max_dry_c} °C` : "dries") : null].filter(Boolean).join(" · ")}
                        </span>
                      </button>
                    );
                  })}
                  {unitCatalogResults.length === 0 && <div className="muted small">No matching unit. Use Custom to add it manually.</div>}
                </div>
              </div>
            )}
            <div className="muted small" style={{ marginBottom: 12 }}>
              Several units feed at the same time (two AMS units = 8 colors). {liveKind === "bambu" && <>Tick <b>External port</b> on each feed that goes into the printer's External spool input (two through a Y splitter is fine). </>}Tick <b>By hand</b> for a feed you switch over to yourself, like the A1's spool holder
              or a top TPU mount: while it's in use, the units on that nozzle pause. Added an enclosure, like SUNLU's for the AMS Lite? Set that feed to
              "Enclosed with desiccant".
            </div>
            {status === "on_order" ? (
              <div className="notice small" style={{ marginBottom: 12 }}>
                Connection settings are hidden while this printer is <b>On order</b>. You can set up feeds, gear, presets, and planned spools now, and connect it when it arrives.
              </div>
            ) : (
              <>
                <div className="field" ref={liveSectionRef}>Live status</div>
                <div className="form-grid">
                  <label className="field">
                    Read it from the printer
                    <select value={liveKind} onChange={(e) => { setLiveKind(e.target.value as "" | "moonraker" | "bambu" | "anycubic"); setLiveTest(null); }}>
                      <option value="">Off</option>
                      <option value="moonraker">Klipper (Moonraker), including Rinkhals</option>
                      <option value="bambu">Bambu Lab (local network, access code)</option>
                      <option value="anycubic">Anycubic LAN Mode (Kobra S1, S1 Max, Kobra X, 3, 4)</option>
                    </select>
                    <span className="from">Shows its print, temperatures and loaded slots in Printer monitor, on this computer and paired phones. Printing, pause and stop from SpoolBook always ask you first. <button type="button" className="linkish" onClick={() => setHelpSlug(HELP_LINK_TARGETS.connectPrinter.slug)}>How to set this up</button></span>
                  </label>
                  {liveKind && (
                    <label className="field">
                      Address
                      <input value={liveHost} onChange={(e) => { setLiveHost(e.target.value); setLiveTest(null); }} placeholder={linkedIp ? `${linkedIp} (from Find on my network)` : "192.168.1.50 or printer.local"} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
                      <span className="from">Leave blank to follow the address Find on my network linked.{liveKind === "moonraker" && <> Add <b>:port</b> if it isn't 7125.</>}</span>
                    </label>
                  )}
                  {liveKind === "bambu" && (
                    <>
                      <label className="field">
                        Serial number
                        <input value={bambuSerial} onChange={(e) => { setBambuSerial(e.target.value); setLiveTest(null); }} placeholder={linkedSerial ? `${linkedSerial} (from Find on my network)` : "On the printer: Settings › Device"} autoCapitalize="characters" autoCorrect="off" spellCheck={false} />
                      </label>
                      <label className="field">
                        Access code
                        {inHub ? (
                          <span className="from">Set this on the computer running the Hub. It stays in that computer's keychain and never goes to phones.</span>
                        ) : (
                          <>
                            <input ref={bambuCodeRef} type="password" value={bambuCode} onChange={(e) => { setBambuCode(e.target.value); setLiveTest(null); }} placeholder={hasCode ? "Saved in the keychain (type to replace)" : "8 characters, on the printer's screen"} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
                            <span className="from">On the printer: Settings › Network (WLAN), "Access Code". Kept in this computer's keychain, never in your library. It changes when LAN mode is switched.</span>
                          </>
                        )}
                      </label>
                    </>
                  )}
                </div>
                {liveKind === "bambu" && (
                  <div className="muted small" style={{ marginBottom: 8 }}>
                    Reads status, AMS slots and the camera straight from the printer, no Bambu account needed, and works with cloud mode on. Printing from SpoolBook needs LAN Only Mode and Developer Mode on (printer: Settings › Network), and a sliced .gcode.3mf.
                    {bambuPin && <> Trusted certificate <code>{bambuPin.slice(0, 12)}…</code>{" "}<button className="btn" style={{ padding: "0 6px" }} onClick={() => { setBambuPin(""); setLiveTest(null); }}>Trust again</button></>}
                  </div>
                )}
                {liveKind === "anycubic" && (
                  <div className="muted small" style={{ marginBottom: 8 }}>
                    Turn on LAN Mode at the printer (Settings › Network › LAN Mode). It disconnects the printer from Anycubic's cloud and app until you turn it off. SpoolBook needs no Anycubic account: the printer hands out a login that's only kept in memory. Prints, pause and stop work from SpoolBook; the camera's video stream can't be shown yet.
                  </div>
                )}
                {liveKind === "moonraker" && (
                  <div className="muted small" style={{ marginBottom: 8 }}>
                    An Anycubic printer with Rinkhals and LAN Mode both on: status and the camera come from Rinkhals, and printing goes through LAN Mode.
                  </div>
                )}
                {liveKind && (
                  <div className="live-test">
                    <button className="btn" disabled={liveTest?.busy || (!liveHost.trim() && !linkedIp) || (liveKind === "bambu" && (inHub || (!bambuSerial.trim() && !linkedSerial)))} onClick={testLive}>{liveTest?.busy ? "Asking the printer…" : "Test"}</button>
                    {liveTest?.error && <span className="small bad-text">{liveTest.error}</span>}
                    {liveTest?.live && (
                      <span className="small">
                        {liveTest.live.online
                          ? `Found ${liveTest.live.model ?? (liveKind === "moonraker" ? "a Klipper printer" : "the printer")}: ${liveTest.live.state}${liveTest.live.slots.length ? `, ${liveTest.live.slots.length} slots` : ""}.${liveKind === "bambu" && bambuCode.trim() ? " Save to keep the access code in the keychain." : ""}`
                          : liveTest.live.problem}
                      </span>
                    )}
                  </div>
                )}
                {!inHub && !inDemo && (() => {
                  const maker = model?.brand ?? c?.brand ?? "";
                  const name = modelName || model?.model || "printer";
                  const tested = isTested(maker, name, liveKind || undefined);
                  return (
                    <div className="check-offer small">
                      <span>{tested ? "Something not showing right? Check the printer and send a report." : `Nobody has told us yet how SpoolBook works with ${/^printer$/.test(name) ? "this printer" : `the ${name}`}. Try it, and help get it working.`}</span>
                      <button type="button" className="btn" onClick={() => setChecking(true)}>Check my printer…</button>
                      {checking && (
                        <PrinterCheck
                          id={c?.id}
                          maker={maker}
                          model={name}
                          nickname={c?.nickname}
                          kind={liveKind}
                          host={liveHost.trim() || linkedIp}
                          serial={liveKind === "bambu" ? bambuSerial.trim() || linkedSerial : linkedSerial}
                          code={bambuCode.trim() || undefined}
                          onClose={() => setChecking(false)}
                        />
                      )}
                    </div>
                  );
                })()}
                {existing && c && !inHub && (liveKind === "anycubic" || liveKind === "bambu" || liveKind === "moonraker") && (
                  <>
                    <SlicerSend id={c.id} nickname={c.nickname} onOpenHelp={setHelpSlug} />
                    <label className="field wide">
                      When the slicer says Print
                      <select value={slicerPrintMode} onChange={(e) => setSlicerPrintMode(e.target.value as "ask" | "auto")}>
                        <option value="ask">Ask me (show the sheet)</option>
                        <option value="auto">Start right away if everything matches</option>
                      </select>
                      <span className="small muted">Only starts right away when the printer is idle, the plate is clear, and every filament matches a loaded slot. A print that waits in the queue shows the sheet first.</span>
                    </label>
                    <WatchFolder id={c.id} />
                  </>
                )}
              </>
            )}
            <label className="field wide">
              Notes
              <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
            </label>
          </>
        )}
        {error && <div className="notice error">{error}</div>}
        {helpSlug && <HelpSheet slug={helpSlug} onClose={() => setHelpSlug(null)} />}
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          {(model || existing) && (
            <button className="btn primary" disabled={busy} onClick={save}>
              {busy ? "Saving…" : existing ? "Save" : "Add printer"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Which nozzle(s) a feed goes to, tidied for saving: one nozzle as `head`; a box
 * whose slots go to different nozzles as `slot_heads`, one per slot.
 */
function feedNozzles(f: Feed, heads: number): Pick<Feed, "head" | "slot_heads"> {
  if (heads <= 1) return { head: undefined, slot_heads: undefined };
  const slots = Math.max(1, Math.round(f.slots || 1));
  if (!f.slot_heads) return { head: Math.min(heads, f.head ?? 1), slot_heads: undefined };
  const per = Array.from({ length: slots }, (_, k) => Math.min(heads, Math.max(1, f.slot_heads?.[k] ?? 1)));
  if (per.every((h) => h === per[0])) return { head: per[0], slot_heads: undefined };
  return { head: undefined, slot_heads: per };
}
