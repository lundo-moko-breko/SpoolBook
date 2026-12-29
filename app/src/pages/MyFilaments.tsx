import PageHelpLink from "../components/PageHelpLink";
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import type { OwnedColor, ResolvedReagent, StashFilament, StoredRecord } from "../types";
import { familyColor } from "../util";
import { COLOR_GROUPS, colorGroup, colorGroups, GROUP_SWATCH, hueKey, type ColorGroup } from "../colors";
import Spool from "../components/Spool";
import { money, shelfValue } from "../ledger";
import { AreaFilter, useAreaFilter } from "../components/HerePicker";
import { defaultShelf, placeIn, spoolPlace } from "../sites";
import { useWorkshop } from "../workshop";
import { activeSpools, feedsOf, kindLabel, slotLabel, spoolColor } from "../spools";
import { colorAlerts, filamentAlerts, spoolAlerts } from "../notices";
import PlacesEditor from "../components/PlacesEditor";
import ReagentDetail from "../components/ReagentDetail";
import FilamentPicker from "../components/FilamentPicker";
import OwnColors from "../components/OwnColors";
import ReagentEditor from "../components/ReagentEditor";
import ProductPageDialog from "../components/ProductPage";
import PhoneFilaments from "../components/PhoneFilaments";
import { useLoreContext } from "../loreContext";

type View = "material" | "brand" | "color" | "where";
const VIEWS: { id: View; label: string }[] = [
  { id: "material", label: "Material" },
  { id: "brand", label: "Brand" },
  { id: "color", label: "Color" },
  { id: "where", label: "Where" },
];
const VIEW_KEY = "spoolbook.myFilaments.view";
const ORDER_KEY = "spoolbook.myFilaments.whereOrder";
const HEAD_COLLAPSED_KEY = "sb.myFilaments.headCollapsed";

/** Order of the groups in the Where view. */
const WHERE_ORDERS = {
  printers: { label: "Printers first", order: ["printers", "places", "shelf"] },
  places: { label: "Locations first", order: ["places", "shelf", "printers"] },
  shelf: { label: "Shelf first", order: ["shelf", "places", "printers"] },
} as const;
type WhereOrder = keyof typeof WHERE_ORDERS;

function savedOrder(): WhereOrder {
  try {
    const v = localStorage.getItem(ORDER_KEY);
    if (v && v in WHERE_ORDERS) return v as WhereOrder;
  } catch {
    /* storage unavailable */
  }
  return "printers";
}

function savedView(): View {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (v === "material" || v === "brand" || v === "color" || v === "where") return v;
  } catch {
    /* storage unavailable */
  }
  return "material";
}

type Owned = { s: StoredRecord<StashFilament>; r: ResolvedReagent | undefined };

const plural = (n: number, w: string) => `${n} ${n === 1 ? w : w + "s"}`;

function groupBy<T>(items: T[], key: (t: T) => string): [string, T[]][] {
  const m = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    if (!m.has(k)) m.set(k, []);
    m.get(k)!.push(it);
  }
  return [...m.entries()];
}

function parseFocus(f?: string): [string | undefined, string | undefined] {
  if (!f) return [undefined, undefined];
  const i = f.indexOf("#");
  return i === -1 ? [f, undefined] : [f.slice(0, i) || undefined, f.slice(i + 1) || undefined];
}

export default function MyFilamentsPage(props: { focus?: string }) {
  const ws = useWorkshop();
  const shelf = shelfValue(ws);
  const [selected, setSelected] = useState<string | undefined>(() => parseFocus(props.focus)[0]);
  const [focusSpool, setFocusSpool] = useState<string | undefined>(() => parseFocus(props.focus)[1]);
  useEffect(() => {
    if (!props.focus) return;
    const [st, sp] = parseFocus(props.focus);
    if (st) setSelected(st);
    setFocusSpool(sp);
  }, [props.focus]);
  const selectFilament = (id: string) => {
    setSelected(id);
    setFocusSpool(undefined);
  };
  const [picking, setPicking] = useState(false);
  // Width of the left list/shelf panel: drag the divider; remembered on this device; double-tap/click resets.
  const [shelfW, setShelfW] = useState<number>(() => {
    try {
      return Number(localStorage.getItem("sb.shelfW")) || 0;
    } catch {
      return 0;
    }
  });
  const [draggingShelf, setDraggingShelf] = useState(false);
  const lastDividerTap = useRef<number>(0);
  const resetShelfW = () => {
    setShelfW(0);
    try {
      localStorage.removeItem("sb.shelfW");
    } catch {
      /* storage unavailable */
    }
  };
  const dragShelf = (e: RPointerEvent<HTMLDivElement>) => {
    const handle = e.currentTarget;
    const el = handle.previousElementSibling as HTMLElement | null;
    if (!el) return;
    e.preventDefault();
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      /* capture unavailable */
    }
    const max = Math.max(240, (el.parentElement?.clientWidth ?? 800) - 240);
    const x0 = e.clientX;
    const w0 = el.getBoundingClientRect().width;
    let moved = 0;
    setDraggingShelf(true);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const dx = ev.clientX - x0;
      moved = Math.max(moved, Math.abs(dx));
      if (moved >= 3) {
        setShelfW(Math.round(Math.min(max, Math.max(200, w0 + dx))));
      }
    };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      try {
        if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      setDraggingShelf(false);
      if (ev.type === "pointerup" && moved < 6) {
        const now = Date.now();
        if (now - lastDividerTap.current < 350) {
          lastDividerTap.current = 0;
          resetShelfW();
        } else {
          lastDividerTap.current = now;
        }
      }
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };
  useEffect(() => {
    try {
      if (shelfW) localStorage.setItem("sb.shelfW", String(shelfW));
      else localStorage.removeItem("sb.shelfW");
    } catch {
      /* storage unavailable */
    }
  }, [shelfW]);
  const [fromPage, setFromPage] = useState(false);
  const [owning, setOwning] = useState<ResolvedReagent | null>(null);
  const [creating, setCreating] = useState(false);
  const [placesOpen, setPlacesOpen] = useState(false);
  const [colorPick, setColorPick] = useState<ColorGroup | null>(null);
  const [colorQuery, setColorQuery] = useState("");
  const [whereOrder, setWhereOrderState] = useState<WhereOrder>(savedOrder);
  const setWhereOrder = (o: WhereOrder) => {
    setWhereOrderState(o);
    try {
      localStorage.setItem(ORDER_KEY, o);
    } catch {
      /* storage unavailable */
    }
  };
  const [family, setFamily] = useState<string | null>(null);
  const [savedViewState, setViewState] = useState<View>(savedView);
  // "Just brands and colors": every color you list is simply something you have.
  const co = ws.colorsOnly;
  const view: View = co && savedViewState === "where" ? "material" : savedViewState;
  // Show what's at one site or room (on a phone, where you are).
  const [area, setArea] = useAreaFilter();
  const home = defaultShelf(ws.places);
  const shelfHere = !area || placeIn(ws.places, home?.id, area);
  const spools = useMemo(
    () => (area ? ws.spools.filter((s) => placeIn(ws.places, spoolPlace(ws.places, ws.companions, s.record), area)) : ws.spools),
    [area, ws.spools, ws.places, ws.companions],
  );
  const colorN = (id: string, c: OwnedColor) => (shelfHere ? c.spools || 0 : 0) + activeSpools(spools, id, c.name).length;
  const filN = (r: { reagent_id: string; colors: OwnedColor[] }) => r.colors.reduce((n, c) => n + colorN(r.reagent_id, c), 0);
  const count = (id: string, c: OwnedColor) => (co ? 1 : colorN(id, c));
  const amount = (o: Owned) => (co ? plural(o.s.record.colors.length, "color") : plural(filN(o.s.record), "spool"));
  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* storage unavailable */
    }
  };
  const noLibrary = !ws.status?.library;
  const [narrow, setNarrow] = useState(() => typeof matchMedia === "function" && matchMedia("(max-width: 599px)").matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const m = matchMedia("(max-width: 599px)");
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  const [compactHead, setCompactHead] = useState(
    () => typeof matchMedia === "function" && matchMedia("(max-width: 1180px), (pointer: coarse)").matches,
  );
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const m = matchMedia("(max-width: 1180px), (pointer: coarse)");
    const on = () => setCompactHead(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  const [headCollapsed, setHeadCollapsedState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(HEAD_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const setHeadCollapsed = (v: boolean) => {
    setHeadCollapsedState(v);
    try {
      localStorage.setItem(HEAD_COLLAPSED_KEY, v ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  };
  const [filtersOpen, setFiltersOpen] = useState(false);
  useEffect(() => {
    if (!filtersOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFiltersOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filtersOpen]);
  const [listAll, setListAll] = useState(false);
  // A filament just created here: ask for its colors once it has loaded.
  const [pendingOwn, setPendingOwn] = useState<string | null>(null);
  useEffect(() => {
    const r = pendingOwn ? ws.reagentById.get(pendingOwn) : undefined;
    if (r) {
      setPendingOwn(null);
      setOwning(r);
    }
  }, [pendingOwn, ws.reagentById]);

  const owned: Owned[] = useMemo(
    () => ws.stash.map((s) => ({ s, r: ws.reagentById.get(s.record.reagent_id) })),
    [ws.stash, ws.reagentById],
  );
  const families = [...new Set(owned.map((o) => o.r?.reagent.family ?? "?"))].sort();
  const brandOf = (o: Owned) => o.r?.reagent.brand ?? "Not in the catalog";
  const famOf = (o: Owned) => o.r?.reagent.family ?? "?";
  const nameOf = (o: Owned) => o.r?.reagent.name ?? o.s.record.reagent_id;
  const queryWords = colorQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const matchesQuery = (o: Owned) => {
    if (queryWords.length === 0 || view === "color") return true;
    const hay = `${brandOf(o)} ${nameOf(o)} ${famOf(o)} ${o.r?.reagent.material ?? ""} ${o.s.record.colors.map((c) => c.name).join(" ")}`.toLowerCase();
    return queryWords.every((w) => hay.includes(w));
  };
  const shown = owned.filter(
    (o) => (!family || o.r?.reagent.family === family) && (co || !area || filN(o.s.record) > 0) && matchesQuery(o),
  );
  const activeFilterCount = (family ? 1 : 0) + (area ? 1 : 0) + (view === "color" && colorPick ? 1 : 0);
  const groups: [string, Owned[]][] = useMemo(() => {
    const byFirst = (a: string, b: string) => a.localeCompare(b);
    if (view === "brand") {
      const sorted = [...shown].sort((a, b) => byFirst(brandOf(a), brandOf(b)) || byFirst(famOf(a), famOf(b)) || byFirst(nameOf(a), nameOf(b)));
      return groupBy(sorted, brandOf);
    }
    const sorted = [...shown].sort((a, b) => byFirst(famOf(a), famOf(b)) || byFirst(brandOf(a), brandOf(b)) || byFirst(nameOf(a), nameOf(b)));
    return groupBy(sorted, famOf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, view]);
  // Color view: one tile per color you own, shelved by color.
  const shelves = useMemo(() => {
    const tiles = shown.flatMap((o) => o.s.record.colors.map((c) => ({ o, c, n: count(o.s.record.reagent_id, c) }))).filter((t) => t.n > 0);
    tiles.sort((a, b) => hueKey(a.c) - hueKey(b.c) || a.c.name.localeCompare(b.c.name));
    const words = colorQuery.toLowerCase().split(/\s+/).filter(Boolean);
    const m = groupBy(
      tiles.filter((t) => words.every((w) => `${t.c.name} ${brandOf(t.o)} ${nameOf(t.o)}`.toLowerCase().includes(w))),
      (t) => (colorPick && colorGroups(t.c).includes(colorPick) ? colorPick : colorGroup(t.c)),
    );
    return COLOR_GROUPS.filter((g) => (!colorPick || g === colorPick) && m.some(([k]) => k === g)).map((g) => [g, m.find(([k]) => k === g)![1]] as const);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, spools, colorPick, colorQuery, co]);
  // Color groups you own, for the filter chips.
  const ownedGroups = useMemo(() => {
    const have = new Set(shown.flatMap((o) => o.s.record.colors.filter((c) => count(o.s.record.reagent_id, c) > 0).flatMap((c) => colorGroups(c))));
    return COLOR_GROUPS.filter((g) => have.has(g));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, spools, co]);
  // Where view: spools by where they are. Older counted spools sit on the shelf.
  const locations = useMemo(() => {
    type Tile = { o: Owned; color: { name: string; hex?: string }; n: number; key: string; sub?: string };
    const groups: { key: string; title: string; sub?: string; tiles: Tile[] }[] = [{ key: "", title: "On the shelf", tiles: [] }];
    for (const p of ws.places) {
      const r = p.record;
      groups.push({ key: `place:${r.id}`, title: r.name, sub: kindLabel(r.kind) + (r.humidity_pct !== undefined ? ` · ${r.humidity_pct}% RH` : ""), tiles: [] });
    }
    for (const c of ws.companions) groups.push({ key: `printer:${c.record.id}`, title: c.record.nickname, sub: "Loaded", tiles: [] });
    const byKey = new Map(groups.map((g) => [g.key, g]));
    for (const o of shown) {
      for (const c of o.s.record.colors) {
        if (c.spools > 0 && shelfHere) (byKey.get(home ? `place:${home.id}` : "") ?? byKey.get("")!).tiles.push({ o, color: c, n: c.spools, key: `${o.s.record.id}-${c.name}-old` });
        for (const sp of activeSpools(spools, o.s.record.reagent_id, c.name)) {
          const l = sp.record.location;
          const k = l?.place ? `place:${l.place}` : l?.companion ? `printer:${l.companion}` : home ? `place:${home.id}` : "";
          const g = byKey.get(k) ?? byKey.get("")!;
          const comp = l?.companion ? ws.companions.find((x) => x.record.id === l.companion)?.record : undefined;
          g.tiles.push({
            o,
            color: spoolColor(ws.stash, sp.record),
            n: 1,
            key: sp.record.id,
            sub: comp && slotLabel(comp, l?.feed, l?.slot) ? slotLabel(comp, l?.feed, l?.slot) : sp.record.remaining_g !== undefined ? `${Math.round(sp.record.remaining_g)} g` : undefined,
          });
        }
      }
    }
    // Group same filament and color on the shelf and in places into one tile with a count.
    for (const g of groups) {
      if (g.key.startsWith("printer:")) continue;
      const m = new Map<string, Tile>();
      for (const t of g.tiles) {
        const k = `${t.o.s.record.id}|${t.color.name.toLowerCase()}`;
        const had = m.get(k);
        if (had) had.n += t.n;
        else m.set(k, { ...t, sub: undefined });
      }
      g.tiles = [...m.values()];
    }
    const rank = (k: string) => {
      const type = k.startsWith("printer:") ? "printers" : k.startsWith("place:") ? "places" : "shelf";
      return WHERE_ORDERS[whereOrder].order.indexOf(type);
    };
    const inArea = (k: string) => {
      if (!area) return true;
      if (k.startsWith("place:")) return placeIn(ws.places, k.slice(6), area);
      if (k.startsWith("printer:")) {
        const c = ws.companions.find((x) => x.record.id === k.slice(8))?.record;
        return !!c && (placeIn(ws.places, c.in, area) || feedsOf(c).some((f) => placeIn(ws.places, f.in, area)));
      }
      return shelfHere;
    };
    return groups
      .filter((g) => (g.tiles.length || g.key !== "") && inArea(g.key))
      .map((g, i) => ({ g, i }))
      .sort((a, b) => rank(a.g.key) - rank(b.g.key) || a.i - b.i)
      .map((x) => x.g);
  }, [shown, spools, ws.places, ws.companions, ws.stash, whereOrder, home, shelfHere]);
  const current = shown.find((o) => o.s.record.id === selected) ?? shown[0];
  useLoreContext(
    current
      ? {
          kind: "stash_filament",
          id: current.s.record.id,
          reagentId: current.s.record.reagent_id,
          label: current.r ? `${current.r.reagent.brand} ${current.r.reagent.name}` : current.s.record.reagent_id,
        }
      : null,
  );
  const totalSpools = shown.reduce((n, o) => n + filN(o.s.record), 0);

  const dialogs = (
    <>
      {fromPage && <ProductPageDialog onClose={() => setFromPage(false)} onDone={(id) => setSelected(id)} />}
      {picking && (
        <FilamentPicker
          title="Add a filament you own"
          onClose={() => setPicking(false)}
          onPick={(r) => {
            setPicking(false);
            setOwning(r);
          }}
          onCreate={() => {
            setPicking(false);
            setCreating(true);
          }}
        />
      )}
      {owning && (
        <OwnColors
          reagent={owning}
          existing={ws.stashById.get(owning.id)}
          onClose={() => setOwning(null)}
          onSaved={() => setSelected(owning.id)}
        />
      )}
      {placesOpen && <PlacesEditor onClose={() => setPlacesOpen(false)} />}
      {creating && (
        <ReagentEditor
          editor={{ mode: "new" }}
          existingIds={new Set(ws.reagentById.keys())}
          onClose={() => setCreating(false)}
          onSaved={async (id) => {
            setCreating(false);
            await ws.reload();
            setPendingOwn(id);
          }}
        />
      )}
    </>
  );
  // A phone gets one plain list of spools (desktop and tablet keep the full page).
  if (narrow && !co && !listAll) {
    return (
      <>
        <PhoneFilaments onAdd={() => setPicking(true)} noLibrary={noLibrary} />
        <button className="linkish small pf-full" onClick={() => setListAll(true)}>Show the full page (by filament, colors, locations)</button>
        {dialogs}
      </>
    );
  }
  return (
    <>
      {narrow && !co && <button className="linkish small pf-full" onClick={() => setListAll(false)}>‹ Back to the spool list</button>}
      {compactHead ? (
        <div className={`page-head mf-compact ${headCollapsed ? "collapsed" : ""}`}>
          {headCollapsed ? (
            <div className="mf-compact-row">
              <span className="mf-compact-summary">
                <strong>My filaments</strong>
                {plural(owned.length, "filament")} · {co ? plural(owned.reduce((n, o) => n + o.s.record.colors.length, 0), "color") : plural(totalSpools, "spool")}
                {activeFilterCount > 0 && <> · {activeFilterCount} active</>} 
              </span>
              <button
                type="button"
                className="btn mf-collapse-btn"
                aria-expanded={false}
                aria-label="Expand search and filters"
                title="Expand search and filters"
                onClick={() => setHeadCollapsed(false)}
              >
                ▾
              </button>
            </div>
          ) : (
            <div className="mf-compact-row">
              <input
                type="search"
                className="search"
                placeholder={view === "color" ? "Find a color, e.g. galaxy" : "Search filaments or colors…"}
                value={colorQuery}
                onChange={(e) => setColorQuery(e.target.value)}
                aria-label="Search filaments"
              />
              <button
                type="button"
                className={`btn mf-filter-btn ${activeFilterCount > 0 ? "primary" : ""}`}
                aria-expanded={filtersOpen}
                onClick={() => setFiltersOpen(true)}
              >
                Filters
                {activeFilterCount > 0 && <span className="mf-filter-count">{activeFilterCount}</span>}
              </button>
              <button className="btn primary" disabled={noLibrary} onClick={() => setPicking(true)}>
                + Add
              </button>
              <button
                type="button"
                className="btn mf-collapse-btn"
                aria-expanded={true}
                aria-label="Collapse top bar"
                title="Collapse top bar"
                onClick={() => setHeadCollapsed(true)}
              >
                ▴
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="page-head">
          <h1>My filaments</h1>
        <PageHelpLink slug="filaments-and-spools" />
          <span className="muted small">
            {plural(owned.length, "filament")} · {co ? plural(owned.reduce((n, o) => n + o.s.record.colors.length, 0), "color") : plural(totalSpools, "spool")}
            {!co && shelf.priced > 0 && <> · {money(shelf.value, ws.currency)} on the shelf</>}
          </span>
          {!co && <AreaFilter value={area} onChange={setArea} />}
          <button className="btn primary" disabled={noLibrary} onClick={() => setPicking(true)}>
            + Add filament
          </button>
          <button className="btn" disabled={noLibrary} onClick={() => setFromPage(true)} title="Paste a store's product page: SpoolBook keeps its codes, temperatures and spool size">
            From a product page…
          </button>
          <button className="btn" disabled={noLibrary} onClick={() => ws.go("bulk-add")} title="Scan barcodes to add many spools at once, with or without QR labels">
            Bulk add…
          </button>
          {!co && (
            <button className="btn" disabled={noLibrary} onClick={() => ws.go("edit-spools", "my-filaments")} title="Pick several spools and change them together">
              Edit several…
            </button>
          )}
          {!co && (
            <button className="btn" disabled={noLibrary} onClick={() => setPlacesOpen(true)} title="Shelves, dry boxes, dryers and bins where you keep spools">
              Locations
            </button>
          )}
          {owned.length > 0 && (
            <div className="seg" role="tablist" aria-label="Group by">
              {VIEWS.filter((v) => !co || v.id !== "where").map((v) => (
                <button key={v.id} role="tab" aria-selected={view === v.id} className={view === v.id ? "on" : ""} onClick={() => setView(v.id)}>
                  {v.label}
                </button>
              ))}
            </div>
          )}
          {owned.length > 0 && view === "where" && (
            <label className="where-order small muted">
              Order
              <select value={whereOrder} onChange={(e) => setWhereOrder(e.target.value as WhereOrder)}>
                {Object.entries(WHERE_ORDERS).map(([k, v]) => (
                  <option key={k} value={k}>{v.label}</option>
                ))}
              </select>
            </label>
          )}

          {owned.length > 0 && view === "color" && (
            <div className="chips color-filter" style={{ width: "100%" }}>
              <input className="search" placeholder="Find a color, e.g. galaxy" value={colorQuery} onChange={(e) => setColorQuery(e.target.value)} />
              {ownedGroups.map((g) => (
                <button key={g} className={`chip color-chip ${colorPick === g ? "on" : ""}`} onClick={() => setColorPick(colorPick === g ? null : g)}>
                  <span className="cdot" style={{ background: GROUP_SWATCH[g] }} />
                  {g}
                </button>
              ))}
              {(colorPick || colorQuery) && (
                <button className="linkish small" onClick={() => { setColorPick(null); setColorQuery(""); }}>Clear</button>
              )}
            </div>
          )}
          {families.length > 1 && (
            <div className="chips" style={{ width: "100%" }}>
              {families.map((f) => (
                <button key={f} className={`chip ${family === f ? "on" : ""}`} onClick={() => setFamily(family === f ? null : f)}>
                  {f}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {compactHead && filtersOpen && (
        <div className="mf-filters-backdrop" onClick={() => setFiltersOpen(false)}>
          <div className="mf-filters-sheet" role="dialog" aria-label="Filters and view options" onClick={(e) => e.stopPropagation()}>
            <div className="mf-filters-head">
              <h3>View &amp; filters</h3>
              <span className="muted small">
                {plural(owned.length, "filament")} · {co ? plural(owned.reduce((n, o) => n + o.s.record.colors.length, 0), "color") : plural(totalSpools, "spool")}
                {!co && shelf.priced > 0 && <> · {money(shelf.value, ws.currency)}</>}
              </span>
            </div>
            {owned.length > 0 && (
              <div className="mf-filters-sec">
                <span className="mf-filters-label">Group by</span>
                <div className="seg" role="tablist" aria-label="Group by">
                  {VIEWS.filter((v) => !co || v.id !== "where").map((v) => (
                    <button key={v.id} role="tab" aria-selected={view === v.id} className={view === v.id ? "on" : ""} onClick={() => setView(v.id)}>
                      {v.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {owned.length > 0 && view === "where" && (
              <div className="mf-filters-sec">
                <span className="mf-filters-label">Order</span>
                <label className="where-order small muted">
                  <select value={whereOrder} onChange={(e) => setWhereOrder(e.target.value as WhereOrder)}>
                    {Object.entries(WHERE_ORDERS).map(([k, v]) => (
                      <option key={k} value={k}>{v.label}</option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {!co && (
              <div className="mf-filters-sec">
                <span className="mf-filters-label">Area</span>
                <AreaFilter value={area} onChange={setArea} />
              </div>
            )}
            {families.length > 1 && (
              <div className="mf-filters-sec">
                <span className="mf-filters-label">Material</span>
                <div className="chips">
                  {families.map((f) => (
                    <button key={f} className={`chip ${family === f ? "on" : ""}`} onClick={() => setFamily(family === f ? null : f)}>
                      {f}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {owned.length > 0 && view === "color" && ownedGroups.length > 0 && (
              <div className="mf-filters-sec">
                <span className="mf-filters-label">Color</span>
                <div className="chips">
                  {ownedGroups.map((g) => (
                    <button key={g} className={`chip color-chip ${colorPick === g ? "on" : ""}`} onClick={() => setColorPick(colorPick === g ? null : g)}>
                      <span className="cdot" style={{ background: GROUP_SWATCH[g] }} />
                      {g}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="mf-filters-sec">
              <span className="mf-filters-label">Tools</span>
              <div className="mf-filters-actions">
                <button className="btn" disabled={noLibrary} onClick={() => { setFiltersOpen(false); setFromPage(true); }}>
                  From a product page…
                </button>
                <button className="btn" disabled={noLibrary} onClick={() => { setFiltersOpen(false); ws.go("bulk-add"); }}>
                  Bulk add…
                </button>
                {!co && (
                  <button className="btn" disabled={noLibrary} onClick={() => { setFiltersOpen(false); ws.go("edit-spools", "my-filaments"); }}>
                    Edit several…
                  </button>
                )}
                {!co && (
                  <button className="btn" disabled={noLibrary} onClick={() => { setFiltersOpen(false); setPlacesOpen(true); }}>
                    Locations
                  </button>
                )}
              </div>
            </div>
            <div className="mf-filters-foot">
              {(activeFilterCount > 0 || colorQuery) ? (
                <button
                  type="button"
                  className="linkish small"
                  onClick={() => {
                    setFamily(null);
                    setArea("");
                    setColorPick(null);
                    setColorQuery("");
                  }}
                >
                  Clear filters
                </button>
              ) : <span />}
              <button type="button" className="btn primary" onClick={() => setFiltersOpen(false)}>Done</button>
            </div>
          </div>
        </div>
      )}
      {owned.length === 0 ? (
        <div className="grid-wrap">
          {noLibrary ? (
            <div className="notice">
              First choose where SpoolBook keeps your things.{" "}
              <button className="linkish" onClick={() => ws.go("library")}>Choose a library folder</button>
            </div>
          ) : (
            <div className="hero">
              <div className="hero-title">What's on your shelf?</div>
              <div className="muted">
                Find a filament, like SUNLU PETG, then tick the colors you have: Black, White, Light Green, Red… SpoolBook already knows its settings.
              </div>
              <button className="btn primary" onClick={() => setPicking(true)}>+ Add filament</button>
            </div>
          )}
        </div>
      ) : (
        <div className="page-body">
          {view === "where" ? (
            <div className="list wide" style={shelfW ? { width: shelfW } : undefined}>
              {locations.map((g) => (
                <div key={g.key}>
                  <div className="group-head">
                    {g.title}{" "}
                    <span className="muted">
                      {g.sub ? `· ${g.sub} ` : ""}· {plural(g.tiles.reduce((n, t) => n + t.n, 0), "spool")}
                    </span>
                  </div>
                  <div className="shelf">
                    {g.tiles.length === 0 && (
                      <div className="muted small" style={{ padding: "8px 4px" }}>
                        {g.key.startsWith("printer:") ? "Nothing loaded." : "Nothing here yet. Move a spool here from its filament."}
                      </div>
                    )}
                    {g.tiles.map((t) => {
                      const isPrinterSpool = g.key.startsWith("printer:");
                      const alerts = co
                        ? null
                        : isPrinterSpool
                          ? spoolAlerts(ws.notices, t.key)
                          : colorAlerts(ws.notices, ws.spools, t.o.s.record.reagent_id, t.color.name);
                      const openAlert = () =>
                        ws.go("notices", isPrinterSpool ? `spool:${t.key}` : `filament:${t.o.s.record.reagent_id}`);
                      return (
                        <button
                          key={t.key}
                          className={`shelf-tile ${current?.s.record.id === t.o.s.record.id ? "sel" : ""}`}
                          onClick={() => selectFilament(t.o.s.record.id)}
                          title={`${brandOf(t.o)} ${nameOf(t.o)}: ${t.color.name}`}
                        >
                          <Spool color={t.color} size={64} traits={t.o.r?.reagent.traits} />
                          {t.n > 1 && <span className="spool-count">×{t.n}</span>}
                          {alerts && (
                            <span
                              role="button"
                              tabIndex={0}
                              className={`alert-marker tile-alert ${alerts.level}`}
                              title={alerts.tooltip}
                              aria-label={alerts.tooltip}
                              onClick={(e) => { e.stopPropagation(); openAlert(); }}
                              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openAlert(); } }}
                            >
                              <span className="alert-marker-dot" aria-hidden="true" />
                              {alerts.count > 1 && <span>{alerts.count}</span>}
                            </span>
                          )}
                          <span className="tile-name">{t.color.name}</span>
                          <span className="tile-sub">{brandOf(t.o)} {nameOf(t.o)}{t.sub ? ` · ${t.sub}` : ""}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : view === "color" ? (
            <div className="list wide" style={shelfW ? { width: shelfW } : undefined}>
              {shelves.length === 0 && <div className="empty">No color matches. Try another word or clear the filter.</div>}
              {shelves.map(([g, tiles]) => (
                <div key={g}>
                  <div className="group-head">
                    {g} <span className="muted">· {co ? plural(tiles.length, "color") : plural(tiles.reduce((n, t) => n + t.n, 0), "spool")}</span>
                  </div>
                  <div className="shelf">
                    {tiles.map(({ o, c, n }) => {
                      const alerts = co ? null : colorAlerts(ws.notices, ws.spools, o.s.record.reagent_id, c.name);
                      const openAlert = () => ws.go("notices", `filament:${o.s.record.reagent_id}`);
                      return (
                        <button
                          key={o.s.record.id + c.name}
                          className={`shelf-tile ${current?.s.record.id === o.s.record.id ? "sel" : ""}`}
                          onClick={() => selectFilament(o.s.record.id)}
                          title={`${brandOf(o)} ${nameOf(o)}: ${c.name}`}
                        >
                          <Spool color={c} size={64} traits={o.r?.reagent.traits} />
                          {n > 1 && <span className="spool-count">×{n}</span>}
                          {alerts && (
                            <span
                              role="button"
                              tabIndex={0}
                              className={`alert-marker tile-alert ${alerts.level}`}
                              title={alerts.tooltip}
                              aria-label={alerts.tooltip}
                              onClick={(e) => { e.stopPropagation(); openAlert(); }}
                              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); openAlert(); } }}
                            >
                              <span className="alert-marker-dot" aria-hidden="true" />
                              {alerts.count > 1 && <span>{alerts.count}</span>}
                            </span>
                          )}
                          <span className="tile-name">{c.name}</span>
                          <span className="tile-sub">{brandOf(o)} {nameOf(o)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="list" style={shelfW ? { width: shelfW, minWidth: 200, maxWidth: "80%" } : undefined}>
              {groups.map(([g, items]) => (
                <div key={g}>
                  <div className="group-head">
                    {view === "material" && <span className="swatch-dot" style={{ background: familyColor(g) }} />}
                    {g}{" "}
                    <span className="muted">
                      · {plural(items.length, "filament")} ·{" "}
                      {co
                        ? plural(items.reduce((n, o) => n + o.s.record.colors.length, 0), "color")
                        : plural(items.reduce((n, o) => n + filN(o.s.record), 0), "spool")}
                    </span>
                  </div>
                  {items.map(({ s, r }) => {
                    const alerts = co ? null : filamentAlerts(ws.notices, ws.spools, s.record.reagent_id);
                    return (
                      <div
                        key={s.record.id}
                        className={`list-row owned ${current?.s.record.id === s.record.id ? "sel" : ""}`}
                        onClick={() => selectFilament(s.record.id)}
                      >
                        <span className="swatch" style={{ background: familyColor(r?.reagent.family ?? "") }} />
                        <div style={{ minWidth: 0 }}>
                          <div className="row-title">{r ? r.reagent.name : s.record.reagent_id}</div>
                          <div className="row-sub">
                            {view === "brand" ? r?.reagent.material ?? r?.reagent.family : r?.reagent.brand ?? "Not in the catalog any more"}
                            {view === "material" && r?.reagent.material && r.reagent.material !== r.reagent.family ? ` · ${r.reagent.material}` : ""}
                          </div>
                          <div className="spool-row">
                            {s.record.colors.map((c) => (
                              <Spool key={c.name} color={c} size={24} traits={r?.reagent.traits} title={co ? c.name : `${c.name} ×${colorN(s.record.reagent_id, c)}`} />
                            ))}
                          </div>
                        </div>
                        <div className="row-right">
                          {alerts && (
                            <button
                              type="button"
                              className={`alert-marker ${alerts.level}`}
                              title={alerts.tooltip}
                              aria-label={alerts.tooltip}
                              onClick={(e) => {
                                e.stopPropagation();
                                ws.go("notices", `filament:${s.record.reagent_id}`);
                              }}
                            >
                              <span className="alert-marker-dot" aria-hidden="true" />
                              {alerts.count > 1 && <span>{alerts.count}</span>}
                            </button>
                          )}
                          {amount({ s, r })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
          <div
            className={`shelf-resize ${draggingShelf ? "dragging" : ""}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize filament list"
            title="Drag to resize; double-tap to reset"
            onPointerDown={dragShelf}
            onDoubleClick={resetShelfW}
          >
            <span className="shelf-resize-grip" aria-hidden="true"><i /><i /><i /></span>
          </div>
          <div className="detail">
            {current?.r ? (
              <ReagentDetail item={current.r} focusSpool={focusSpool} />
            ) : (
              current && <div className="notice">This filament ({current.s.record.reagent_id}) isn't in the catalog any more.</div>
            )}
          </div>
        </div>
      )}
      {dialogs}
    </>
  );
}
