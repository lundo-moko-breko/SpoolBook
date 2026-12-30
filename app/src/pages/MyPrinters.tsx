import PageHelpLink from "../components/PageHelpLink";
import { useEffect, useRef, useState } from "react";
import LabelChip from "../components/LinkLabel";
import JournalPanel from "../components/Journal";
import { api, inHub } from "../api";
import type { Companion, StoredRecord } from "../types";
import { controlTier, fmt } from "../util";
import { useWorkshop } from "../workshop";
import PrinterForm from "../components/PrinterForm";
import LoadedSpools, { LoadedStrip } from "../components/LoadedSpools";
import SuggestedMixes from "../components/SuggestedMixes";
import LabelPrinter from "../components/LabelPrinter";
import PrinterPicture, { PictureControls } from "../components/PrinterPicture";
import { FavStar } from "../components/PrinterPick";
import GearCard from "../components/GearCard";
import PrinterSlicersCard from "../components/PrinterSlicers";
import AttunementCard from "../components/Attunement";
import { gearLabel, gearOf, installedNozzles, installedPlate } from "../gear";
import { enclosureLabel, enclosureOf, feedsOf, placeParents } from "../spools";
import { AreaFilter, useAreaFilter } from "../components/HerePicker";
import { placeIn } from "../sites";
import { isLinked, useNetworkFinds } from "../components/NetworkFinds";
import { MaintenanceBadge, NewTicketModal } from "../components/lore/Tickets";
import { PrinterMaintenanceCard } from "../components/lore/Maintenance";
import { RecordNotesSection } from "../components/lore/Notes";
import { sortTickets, TICKET_KIND_LABEL, underMaintenance } from "../tickets";
import { printerCode } from "../printerCode";
import { buildPrinterReport } from "../reports.pure";
import { useLoreContext } from "../loreContext";
import { capabilities, isOnOrder } from "../places.pure";
import { printerLogSummary } from "../homeMonitor.pure";
import AccessCodeLine from "../components/AccessCodeLine";
import { ModelFolderHomeLine } from "../components/ModelFolderPrompt";

type PrinterView = "tiles" | "list" | "tree";
const VIEW_KEY = "spoolbook.printersView";
const GROUP_KEY = "spoolbook.printersGroup";
const BRAND_KEY = "spoolbook.printersBrand";
function lsGet(k: string): string { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } }
function lsSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

const FRAMES: Record<string, string> = { i3: "Bed slinger", corexy: "CoreXY", hbot: "H-bot", delta: "Delta" };

// ---- the printer page's sections: order and which show, per device ----------

type PageSection = "loaded" | "gear" | "slicers" | "attunements" | "journal";
const PAGE_SECTIONS: { id: PageSection; label: string }[] = [
  { id: "loaded", label: "Filaments (what's loaded)" },
  { id: "gear", label: "Nozzles and plates" },
  { id: "slicers", label: "Slicers" },
  { id: "attunements", label: "Attunements" },
  { id: "journal", label: "Journal" },
];
type PageLayout = { order: PageSection[]; hidden: PageSection[] };
const LAYOUT_KEY = "spoolbook.printerPage.layout";
const DEFAULT_LAYOUT: PageLayout = { order: PAGE_SECTIONS.map((x) => x.id), hidden: [] };

function readLayout(): PageLayout {
  try {
    const v = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "null") as Partial<PageLayout> | null;
    if (!v?.order) return DEFAULT_LAYOUT;
    const known = PAGE_SECTIONS.map((x) => x.id);
    const order = v.order.filter((x) => known.includes(x));
    // Sections added later go at the end.
    return { order: [...order, ...known.filter((x) => !order.includes(x))], hidden: (v.hidden ?? []).filter((x) => known.includes(x)) };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** Show, hide and reorder the printer page's sections (this device). */
function PageArrange(props: { layout: PageLayout; onChange: (l: PageLayout) => void; onClose: () => void }) {
  const { layout } = props;
  const move = (id: PageSection, by: number) => {
    const order = [...layout.order];
    const i = order.indexOf(id);
    const j = i + by;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    props.onChange({ ...layout, order });
  };
  return (
    <div className="mon-arrange">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <b>Printer page on this device</b>
        <span>
          <button className="btn small-btn" onClick={() => props.onChange(DEFAULT_LAYOUT)}>Reset</button>{" "}
          <button className="btn small-btn" onClick={props.onClose}>Done</button>
        </span>
      </div>
      {layout.order.map((id, i) => {
        const s = PAGE_SECTIONS.find((x) => x.id === id)!;
        return (
          <div key={id} className="mon-arrange-row">
            <label className="check">
              <input type="checkbox" checked={!layout.hidden.includes(id)} onChange={(e) => props.onChange({ ...layout, hidden: e.target.checked ? layout.hidden.filter((x) => x !== id) : [...layout.hidden, id] })} /> {s.label}
            </label>
            <span className="mon-arrange-move">
              <button className="btn small-btn" disabled={i === 0} aria-label={`Move ${s.label} up`} onClick={() => move(id, -1)}>↑</button>
              <button className="btn small-btn" disabled={i === layout.order.length - 1} aria-label={`Move ${s.label} down`} onClick={() => move(id, 1)}>↓</button>
            </span>
          </div>
        );
      })}
    </div>
  );
}

export default function MyPrintersPage(props: { focus?: string }) {
  const [layout, setLayoutState] = useState<PageLayout>(readLayout);
  const [arranging, setArranging] = useState(false);
  const setLayout = (l: PageLayout) => {
    setLayoutState(l);
    try {
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(l));
    } catch {
      /* kept for this visit only */
    }
  };
  const ws = useWorkshop();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<StoredRecord<Companion> | null>(null);
  const [activateOnEdit, setActivateOnEdit] = useState(false);
  const [focusLiveOnEdit, setFocusLiveOnEdit] = useState(false);
  const initialFocusId = props.focus?.endsWith(":live") ? props.focus.slice(0, -5) : props.focus;
  const [openId, setOpenId] = useState<string | undefined>(initialFocusId);
  // Each request once: the printers load again after a save, and that must not open the form again.
  const handledFocus = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!props.focus || handledFocus.current === props.focus) return;
    const wantsLive = props.focus.endsWith(":live");
    const id = wantsLive ? props.focus.slice(0, -5) : props.focus;
    const rec = ws.companions.find((c) => c.record.id === id);
    if (wantsLive && !rec) return; // Still loading.
    handledFocus.current = props.focus;
    setOpenId(id);
    if (wantsLive && rec) {
      setActivateOnEdit(false);
      setFocusLiveOnEdit(true);
      setEditing(rec);
    }
  }, [props.focus, ws.companions]);
  const [labelsFor, setLabelsFor] = useState<string | null>(null);
  const [ticketFor, setTicketFor] = useState<string | null>(null);
  const net = useNetworkFinds();
  const finds = net.finds;
  const [addFromNetwork, setAddFromNetwork] = useState(false);
  const byCatalog = new Map((ws.catalog?.printers ?? []).map((p) => [p.id, p]));
  const open = ws.companions.find((c) => c.record.id === openId);
  useLoreContext(open ? { kind: "companion", id: open.record.id, label: open.record.nickname } : null);
  const noLibrary = !ws.status?.library;
  const [area, setArea] = useAreaFilter();
  const [brand, setBrandRaw] = useState(() => lsGet(BRAND_KEY));
  const setBrand = (b: string) => { setBrandRaw(b); lsSet(BRAND_KEY, b); };
  const [view, setViewRaw] = useState<PrinterView>(() => (["tiles", "list", "tree"].includes(lsGet(VIEW_KEY)) ? (lsGet(VIEW_KEY) as PrinterView) : "tiles"));
  const setView = (v: PrinterView) => { setViewRaw(v); lsSet(VIEW_KEY, v); };
  const [groupBy, setGroupByRaw] = useState<"location" | "brand">(() => (lsGet(GROUP_KEY) === "brand" ? "brand" : "location"));
  const setGroupBy = (g: "location" | "brand") => { setGroupByRaw(g); lsSet(GROUP_KEY, g); };
  const brands = [...new Set(ws.companions.map((c) => c.record.brand).filter(Boolean))].sort();
  const listed = ws.companions
    .filter(({ record: c }) => !area || placeIn(ws.places, c.in, area) || feedsOf(c).some((f) => placeIn(ws.places, f.in, area)))
    .filter(({ record: c }) => !brand || !brands.includes(brand) || c.brand === brand)
    .sort((a, b) => a.record.nickname.localeCompare(b.record.nickname));
  /** "0.4 mm hardened steel · Textured PEI": what's on it now, else the nozzle sizes it has. */
  const onNow = (c: Companion) => {
    const g = gearOf(c, byCatalog.get(c.catalog_id ?? ""));
    const n = installedNozzles(c, g).map((id) => g.find((x) => x.id === id)).filter((x) => !!x).map((x) => gearLabel(x!));
    const p = g.find((x) => x.id === installedPlate(c, g));
    const bits = [...new Set(n), p ? gearLabel(p) : ""].filter(Boolean);
    return bits.length ? bits.join(" · ") : (c.nozzles ?? []).map((x) => `${x} mm`).join(", ");
  };
  /** "Garage › Rack", or Not in a location. */
  const whereOf = (c: Companion) => {
    const p = c.in ? ws.places.find((x) => x.record.id === c.in) : undefined;
    if (!p) return "Not in a location";
    return [...placeParents(ws.places, p.record.id).map((x) => x.name), p.record.name].join(" › ");
  };
  const groups = (list: Companion[]): [string, Companion[]][] => {
    const m = new Map<string, Companion[]>();
    for (const c of list) {
      const k = groupBy === "brand" ? c.brand || "Other" : whereOf(c);
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  };
  // On a phone the details replace the list, so opening one is plain to see.
  const openOne = (id: string | undefined) => {
    setOpenId(id);
    document.querySelector(".main")?.scrollTo({ top: 0 });
  };

  return (
    <>
      <div className={`page-head ${open ? "has-open" : ""}`}>
        <h1>My printers</h1>
        <PageHelpLink slug="printers-and-monitor" heading="my-printers" />
        <AreaFilter value={area} onChange={setArea} />
        {brands.length > 1 && (
          <select className="area-filter" aria-label="Brand" value={brands.includes(brand) ? brand : ""} onChange={(e) => setBrand(e.target.value)}>
            <option value="">All brands</option>
            {brands.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        )}
        <div className="seg printer-views" role="tablist" aria-label="View">
          {([["tiles", "Tiles"], ["list", "List"], ["tree", "Tree"]] as const).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={view === id} className={view === id ? "on" : ""} onClick={() => setView(id)}>{label}</button>
          ))}
        </div>
        <button className="btn primary" disabled={noLibrary} onClick={() => { setAddFromNetwork(net.fresh.length > 0); setAdding(true); }}>
          + Add printer
          {net.fresh.length > 0 && <span className="btn-badge" title={`${net.fresh.length} printer${net.fresh.length === 1 ? "" : "s"} found on your network`}>{net.fresh.length}</span>}
        </button>
      </div>
      <div className={`grid-wrap ${open ? "has-open" : ""}`}>
        {noLibrary && (
          <div className="notice">
            First choose where SpoolBook keeps your things.{" "}
            <button className="linkish" onClick={() => ws.go("library")}>Choose a library folder</button>
          </div>
        )}
        {!noLibrary && <ModelFolderHomeLine />}
        {!noLibrary && (
          <AccessCodeLine
            refresh={editing}
            onOpen={(id) => {
              const rec = ws.companions.find((c) => c.record.id === id);
              if (!rec) return;
              setActivateOnEdit(false);
              setFocusLiveOnEdit(true);
              setEditing(rec);
            }}
          />
        )}
        {!noLibrary && ws.companions.length === 0 && (
          <div className="hero">
            <div className="hero-title">Add your first printer</div>
            <div className="muted">Pick it from the catalog, give it a nickname, and tell SpoolBook which nozzles you have.</div>
            <button className="btn primary" onClick={() => setAdding(true)}>+ Add printer</button>
          </div>
        )}
        {(area || brand) && !listed.length && ws.companions.length > 0 && <div className="muted small">No printers match. <button className="linkish" onClick={() => { setArea(""); setBrand(""); }}>Show all</button></div>}
        {view === "list" && listed.length > 0 && (
          <table className="printer-list">
            <thead><tr><th /><th>Printer</th><th>Model</th><th>Where</th><th>Nozzle and plate</th><th>Feeds</th><th>Loaded</th></tr></thead>
            <tbody>
              {listed.map(({ record: c }) => (
                <tr key={c.id} className={openId === c.id ? "sel" : ""} onClick={() => openOne(c.id)}>
                  <td><PrinterPicture c={c} size={36} /></td>
                  <td><b>{c.nickname}</b> {isOnOrder(c) && <span className="tag on-order">On order</span>} {underMaintenance(c.id, ws.tickets) && <MaintenanceBadge />}</td>
                  <td className="muted">{c.model}</td>
                  <td className="muted">{whereOf(c)}</td>
                  <td>{onNow(c)}</td>
                  <td className="muted">{feedsOf(c).map((f) => f.name).join(", ")}</td>
                  <td>{!ws.colorsOnly && <LoadedStrip companion={c.id} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {view === "tree" && listed.length > 0 && (
          <div className="printer-tree">
            <div className="seg" style={{ marginBottom: 8 }}>
              <button className={groupBy === "location" ? "on" : ""} onClick={() => setGroupBy("location")}>By location</button>
              <button className={groupBy === "brand" ? "on" : ""} onClick={() => setGroupBy("brand")}>By brand</button>
            </div>
            {groups(listed.map((x) => x.record)).map(([g, list]) => (
              <details key={g} open className="printer-group">
                <summary><b>{g}</b> <span className="muted small">{list.length}</span></summary>
                {list.map((c) => (
                  <button key={c.id} className={`printer-tree-row ${openId === c.id ? "sel" : ""}`} onClick={() => openOne(c.id)}>
                    <PrinterPicture c={c} size={28} />
                    <b>{c.nickname}</b>
                    {isOnOrder(c) && <span className="tag on-order">On order</span>}
                    {underMaintenance(c.id, ws.tickets) && <MaintenanceBadge />}
                    <span className="muted small">{c.model}</span>
                    {!ws.colorsOnly && <LoadedStrip companion={c.id} />}
                  </button>
                ))}
              </details>
            ))}
          </div>
        )}
        <div className="pgrid" hidden={view !== "tiles"}>
          {listed.map((rec) => {
            const c = rec.record;
            const cat = c.catalog_id ? byCatalog.get(c.catalog_id) : undefined;
            return (
              <button key={c.id} className={`pcard companion ${openId === c.id ? "sel" : ""}`} onClick={() => openOne(c.id)}>
                <PrinterPicture c={c} size={88} className="pcard-pic" />
                <span className="pm big-name">{c.nickname} {rec && <FavStar rec={rec} onSaved={ws.reload} />}</span>
                {isOnOrder(c) && <span className="tag on-order">On order</span>}
                {underMaintenance(c.id, ws.tickets) && <MaintenanceBadge />}
                <span className="pb">{c.model} <span className="printer-code">{printerCode(c.brand, c.model)}</span></span>
                <span className="small muted">
                  {cat?.build_volume ? `${cat.build_volume.x} × ${cat.build_volume.y} × ${cat.build_volume.z} mm` : ""}
                </span>
                <span className="chips">
                  {(c.nozzles ?? []).map((n) => (
                    <span key={n} className="tag">{n} mm</span>
                  ))}
                  {c.unit && <span className="tag">{c.unit}</span>}
                </span>
                {!ws.colorsOnly && <LoadedStrip companion={c.id} />}
                {c.scrying && !isOnOrder(c) && (
                  <span
                    role="button"
                    tabIndex={0}
                    className="btn small-btn pcard-monitor"
                    onClick={(e) => { e.stopPropagation(); ws.go("monitor", c.id); }}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); ws.go("monitor", c.id); } }}
                  >
                    Monitor
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {open && (() => {
          const c = open.record;
          const cat = c.catalog_id ? byCatalog.get(c.catalog_id) : undefined;
          return (
            <div className="panel">
              <button className="btn phone-back" onClick={() => openOne(undefined)}>‹ All printers</button>
              <div className="panel-head">
                <div className="printer-head">
                  <PrinterPicture c={c} size={120} />
                  <div>
                    <h2 style={{ margin: 0 }}>{c.nickname} {isOnOrder(c) && <span className="tag on-order">On order</span>} {underMaintenance(c.id, ws.tickets) && <MaintenanceBadge />} <LabelChip target={{ kind: "companion", id: c.id }} /></h2>
                    <div className="muted">{c.brand} · {c.model} <span className="printer-code" title="Short code for this printer model, used in file names">{printerCode(c.brand, c.model)}</span></div>
                    <PictureControls rec={open} onSaved={() => ws.reload()} />
                  </div>
                </div>
                <div className="actions" style={{ margin: 0 }}>
                  {isOnOrder(c) ? (
                    <button className="btn primary" onClick={() => { setActivateOnEdit(true); setEditing(open); }}>Set up connection</button>
                  ) : (
                    c.scrying && <button className="btn primary" onClick={() => ws.go("monitor", c.id)}>Monitor</button>
                  )}
                  <button className="btn" onClick={() => setTicketFor(c.id)}>Mark down for repair…</button>
                  <button className="btn" onClick={() => { setActivateOnEdit(false); setEditing(open); }}>Edit</button>
                  <button className="btn" onClick={() => setLabelsFor(c.id)} title="QR labels for this printer's slots">Slot labels…</button>
                  <button
                    className="btn danger"
                    onClick={async () => {
                      await api.deleteRecord(open.path, open.version);
                      setOpenId(undefined);
                      await ws.reload();
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>
              {(() => {
                const rep = buildPrinterReport(
                  {
                    companions: [c],
                    prints: ws.prints.map((p) => p.record),
                    tickets: ws.tickets.map((t) => t.record),
                    spools: ws.spools.map((s) => s.record),
                    stash: ws.stash.map((s) => s.record),
                    journal: ws.journal.map((j) => j.record),
                    maintenance: ws.maintenance.map((m) => m.record),
                  },
                  "30d",
                ).printers[0];
                if (!rep) return null;
                const hrs = rep.printHours >= 10 ? `${Math.round(rep.printHours)} h` : `${rep.printHours.toFixed(1)} h`;
                const okPct = rep.successRate !== null ? `${Math.round(rep.successRate * 100)}% success` : "no prints yet";
                const upPct = rep.uptimePct !== null ? `${Math.round(rep.uptimePct)}% uptime` : "—";
                const logSum = printerLogSummary(ws.prints.map((p) => p.record), c.id);
                return (
                  <div className="printer-report-strip small">
                    <span>
                      <b>Last 30 days:</b> {rep.totalPrints} print{rep.totalPrints === 1 ? "" : "s"} ({okPct}) · {hrs} · {upPct}
                      {logSum.lastResult ? ` · last: ${logSum.lastResult}` : ""}
                    </span>
                    <span style={{ display: "flex", gap: 12 }}>
                      <button className="linkish" onClick={() => ws.go("prints", c.id)}>
                        Print log ({logSum.count30d})
                      </button>
                      <button className="linkish" onClick={() => ws.go("reports", c.id)}>
                        Full report →
                      </button>
                    </span>
                  </div>
                );
              })()}
              <div className="cards">
                <div className="card">
                  <h3>Build volume</h3>
                  <div className="big">{cat?.build_volume ? `${cat.build_volume.x}×${cat.build_volume.y}×${cat.build_volume.z}` : "–"}</div>
                  <div className="muted small">mm</div>
                </div>
                <div className="card">
                  <h3>Machine</h3>
                  <div className="kv"><span className="k">Firmware</span><span className="v">{cat?.firmware ?? "–"}</span></div>
                  <div className="kv"><span className="k">Max speed</span><span className="v">{fmt(cat?.max_speed, "mm/s")}</span></div>
                  <div className="kv"><span className="k">Multi-material</span><span className="v">{c.unit ?? "None"}</span></div>
                  <div className="kv"><span className="k">Enclosure</span><span className="v">{enclosureOf(c, ws.catalog) ? enclosureLabel(enclosureOf(c, ws.catalog)!).split(" (")[0] : "Not set"}</span></div>
                  {cat?.structure && <div className="kv"><span className="k">Frame</span><span className="v">{FRAMES[cat.structure] ?? cat.structure}</span></div>}
                  {(c.heads ?? 1) > 1 && <div className="kv"><span className="k">Nozzles that print</span><span className="v">{c.heads}</span></div>}
                </div>
                {isOnOrder(c) ? (
                  <div className="card">
                    <h3>On order</h3>
                    <div className="muted small" style={{ marginBottom: 8 }}>This printer hasn't arrived yet. Set up feeds, gear, presets, and planned spools now, then connect it when it's here.</div>
                    <button className="btn small-btn primary" onClick={() => { setActivateOnEdit(true); setEditing(open); }}>Set up connection</button>
                  </div>
                ) : (
                  <div className="card">
                    <h3>Network</h3>
                    {(() => {
                      const n = c.network;
                      const seen = finds.find((f) => isLinked(c, f));
                      if (!n) return <div className="muted small">Not linked. Use Add printer, Find on my network to link it and follow its address.</div>;
                      return (
                        <>
                          <div className="kv"><span className="k">Address</span><span className="v">{seen?.ip ?? n.ip ?? "–"}</span></div>
                          {n.mac && <div className="kv"><span className="k">MAC</span><span className="v">{n.mac}</span></div>}
                          {n.serial && <div className="kv"><span className="k">Serial</span><span className="v">{n.serial}</span></div>}
                          {n.name && <div className="kv"><span className="k">Calls itself</span><span className="v">{n.name}</span></div>}
                          <div className="kv"><span className="k">Last seen</span><span className="v">{seen ? new Date(seen.t).toLocaleString() : n.last_seen ? new Date(n.last_seen).toLocaleString() : "–"}</span></div>
                          <button className="linkish small" onClick={async () => { const { network: _n, ...rest } = c; void _n; const updated = rest as Companion; const saved = await api.saveRecord("companion", updated, open.path, open.version); ws.patchRecord("companion", saved); }}>Unlink</button>
                        </>
                      );
                    })()}
                  </div>
                )}
                <div className="card">
                  <h3>Connect (later)</h3>
                  {(cat?.control ?? []).map((r) => (
                    <div key={r} className="small" style={{ marginBottom: 4 }}>
                      <span className={`tier ${controlTier(r)}`}>{controlTier(r)}</span> {r.split(":")[0]}
                    </div>
                  ))}
                  {!cat?.control?.length && <div className="muted small">Not researched yet</div>}
                </div>
              </div>
              <div className="printer-arrange-bar">
                {arranging ? (
                  <PageArrange layout={layout} onChange={setLayout} onClose={() => setArranging(false)} />
                ) : (
                  <button className="btn small-btn" onClick={() => setArranging(true)}>Arrange…</button>
                )}
              </div>
              {layout.order.filter((id) => !layout.hidden.includes(id)).map((id) => {
                switch (id) {
                  case "loaded":
                    return ws.colorsOnly ? null : (
                      <div key={id}>
                        <LoadedSpools companion={c} />
                        <SuggestedMixes companion={c} />
                      </div>
                    );
                  case "gear":
                    return <GearCard key={id} rec={open} cat={cat} onSaved={(saved) => ws.patchRecord("companion", saved)} />;
                  case "slicers":
                    return <PrinterSlicersCard key={id} rec={open} onSaved={(saved) => ws.patchRecord("companion", saved)} />;
                  case "attunements":
                    return <AttunementCard key={id} companion={c.id} />;
                  case "journal":
                    return (
                      <div key={id} className="card">
                        <JournalPanel title="Journal for this printer" filter={{ companion: c.id }} links={{ companion: c.id }} askPrinter={false} />
                      </div>
                    );
                }
              })}
              <PrinterMaintenanceCard companion={c} catalogPrinter={cat} />
              {(() => {
                const unitIds = new Set(feedsOf(c).map((f) => f.unit?.id).filter((id): id is string => !!id));
                const pt = sortTickets(ws.tickets.filter((t) => t.record.companion === c.id || (t.record.unit_id && unitIds.has(t.record.unit_id))));
                const disabledNotes = feedsOf(c).flatMap((f) =>
                  capabilities(c, f, { tickets: ws.tickets.map((x) => x.record), storageUnits: ws.catalog?.storage_units }).disabled_list.map((d) => `${f.name}: ${d.reason}`),
                );
                return (
                  <div className="card">
                    <div className="card-head" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <h3 style={{ margin: 0 }}>Tickets {pt.length > 0 && <span className="muted small">({pt.length})</span>}</h3>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button className="btn small" onClick={() => setTicketFor(c.id)}>Mark down for repair…</button>
                        <button className="btn small" onClick={() => ws.go("lore", "tickets")}>All tickets</button>
                      </div>
                    </div>
                    {disabledNotes.length > 0 && (
                      <div className="small warn-text" style={{ marginTop: 6 }}>{[...new Set(disabledNotes)].join(" · ")}</div>
                    )}
                    {pt.length === 0 ? (
                      <p className="muted small" style={{ margin: "8px 0 0" }}>No tickets for {c.nickname} yet.</p>
                    ) : (
                      <ul className="printer-tickets-list">
                        {pt.map((rec) => {
                          const t = rec.record;
                          return (
                            <li key={t.id}>
                              <button className="ticket-row" onClick={() => ws.go("lore", "tickets")}>
                                <span className="ticket-row-top">
                                  <b>{t.title}</b>
                                  <span className="chips">
                                    {t.status === "open" && t.down && <MaintenanceBadge />}
                                    {t.status === "open" && (t.disables ?? []).map((d) => <span key={d} className="tag">no {d}</span>)}
                                    <span className="tag">{TICKET_KIND_LABEL[t.kind] ?? t.kind}</span>
                                    <span className={`tag ${t.status === "open" ? "on" : ""}`}>{t.status}</span>
                                  </span>
                                </span>
                                <span className="muted small">Opened {t.opened_at.slice(0, 10)}{t.resolved_at ? ` · Resolved ${t.resolved_at.slice(0, 10)}` : ""}</span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })()}
              <RecordNotesSection kind="companion" id={c.id} label={c.nickname} />
              {c.notes && <div className="notice">{c.notes}</div>}
            </div>
          );
        })()}
      </div>
      {labelsFor && <LabelPrinter job={{ kind: "printer", companion: labelsFor }} onClose={() => setLabelsFor(null)} />}
      {ticketFor && (
        <NewTicketModal
          initialCompanion={ticketFor}
          initialDown
          onClose={() => setTicketFor(null)}
          onCreated={() => setTicketFor(null)}
        />
      )}
      {(adding || editing) && (
        <PrinterForm
          existing={editing ?? undefined}
          initialStatus={activateOnEdit ? "active" : undefined}
          focusLive={focusLiveOnEdit}
          network={inHub ? undefined : net}
          startOnNetwork={addFromNetwork}
          onClose={() => {
            setAdding(false);
            setEditing(null);
            setActivateOnEdit(false);
            setFocusLiveOnEdit(false);
            net.refresh();
          }}
          onSaved={(id) => {
            setAdding(false);
            setEditing(null);
            setActivateOnEdit(false);
            setFocusLiveOnEdit(false);
            setOpenId(id);
            net.refresh();
          }}
        />
      )}
    </>
  );
}
