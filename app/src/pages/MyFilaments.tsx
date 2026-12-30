import PageHelpLink from "../components/PageHelpLink";
import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import type { OwnedColor, ResolvedReagent, StashFilament, StoredRecord } from "../types";
import { familyColor } from "../util";
import { COLOR_GROUPS, colorGroup, colorGroups, hueKey, type ColorGroup } from "../colors";
import Spool from "../components/Spool";
import { money, shelfValue } from "../ledger";
import { useAreaFilter } from "../components/HerePicker";
import { defaultShelf, placeIn, spoolPlace } from "../sites";
import { useWorkshop } from "../workshop";
import { feedsOf, kindLabel, slotLabel, spoolColor, spoolNo, whereIs, type SpoolRec } from "../spools";
import { labelOf } from "../labels";
import { activeFilters, isLow, matchesFilter, NO_FILTER, parseMyFilamentsFocus, QUICK_FILTERS, type FilterEntry, type QuickFilter, type SpoolFilter } from "../spoolFilter.pure";
import { colorAlerts, filamentAlerts, spoolAlerts } from "../notices";
import PlacesEditor from "../components/PlacesEditor";
import ReagentDetail from "../components/ReagentDetail";
import FilamentPicker from "../components/FilamentPicker";
import OwnColors from "../components/OwnColors";
import ReagentEditor from "../components/ReagentEditor";
import ProductPageDialog from "../components/ProductPage";
import SidePanel from "../components/SidePanel";
import { FilamentFilters, FilamentTools } from "../components/FilamentSide";
import SpoolsView, { type SpoolRow } from "../components/SpoolsView";
import LabelPrinter from "../components/LabelPrinter";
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
const SHOW_KEY = "spoolbook.myFilaments.show";
const SIDE_KEY = "spoolbook.myFilaments.side";

/** The page's two views: by filament, or every spool as a line. */
type Show = "filaments" | "spools";
type SideTab = "filters" | "tools";
const SIDE_TABS: { id: SideTab; label: string }[] = [
  { id: "filters", label: "Filters" },
  { id: "tools", label: "Tools" },
];
const keep = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable */
  }
};
const kept = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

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

/** A spool, a counted color, or a color you have none of: what the filters and the shelves go by. */
type Entry = FilterEntry & { o?: Owned; color: OwnedColor; spool?: SpoolRec };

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

export default function MyFilamentsPage(props: { focus?: string }) {
  const ws = useWorkshop();
  const shelf = shelfValue(ws);
  const [focused] = useState(() => parseMyFilamentsFocus(props.focus));
  const [selected, setSelected] = useState<string | undefined>(focused.filament);
  const [focusSpool, setFocusSpool] = useState<string | undefined>(focused.view === "filaments" ? focused.spool : undefined);
  const [openSpool, setOpenSpool] = useState<string | undefined>(focused.view === "spools" ? focused.spool : undefined);
  // The view asked for by a link, else the one last used here. A phone starts with the spools.
  const [showPick, setShowPick] = useState<Show>(() => {
    const last = kept(SHOW_KEY);
    return focused.view ?? (last === "filaments" || last === "spools" ? last : typeof window !== "undefined" && window.innerWidth < 600 ? "spools" : "filaments");
  });
  const setShow = (v: Show) => {
    setShowPick(v);
    keep(SHOW_KEY, v);
  };
  // On a phone the filament you tapped fills the page, with a way back to the list.
  const [detailOpen, setDetailOpen] = useState(!!focused.filament);
  useEffect(() => {
    if (!props.focus) return;
    const f = parseMyFilamentsFocus(props.focus);
    if (f.view) setShowPick(f.view);
    if (f.filament) {
      setSelected(f.filament);
      setDetailOpen(true);
    }
    setFocusSpool(f.view === "filaments" ? f.spool : undefined);
    setOpenSpool(f.view === "spools" ? f.spool : undefined);
  }, [props.focus]);
  const selectFilament = (id: string) => {
    setSelected(id);
    setFocusSpool(undefined);
    setDetailOpen(true);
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
  const [filter, setFilter] = useState<SpoolFilter>(NO_FILTER);
  const [whereOrder, setWhereOrderState] = useState<WhereOrder>(savedOrder);
  const setWhereOrder = (o: WhereOrder) => {
    setWhereOrderState(o);
    try {
      localStorage.setItem(ORDER_KEY, o);
    } catch {
      /* storage unavailable */
    }
  };
  const [savedViewState, setViewState] = useState<View>(savedView);
  // "Just brands and colors": every color you list is simply something you have.
  const co = ws.colorsOnly;
  const view: View = co && savedViewState === "where" ? "material" : savedViewState;
  // Show what's at one site or room (on a phone, where you are).
  const [area, setArea] = useAreaFilter();
  const home = defaultShelf(ws.places);
  const shelfHere = !area || placeIn(ws.places, home?.id, area);
  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* storage unavailable */
    }
  };
  const noLibrary = !ws.status?.library;
  const page = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => (typeof window === "undefined" ? 1200 : window.innerWidth));
  useEffect(() => {
    const el = page.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const look = () => setWidth(el.clientWidth);
    const ro = new ResizeObserver(look);
    ro.observe(el);
    look();
    return () => ro.disconnect();
  }, []);
  /** Room for the side panel beside the list; otherwise it slides out. */
  const roomy = width >= 900;
  const phone = width < 560;
  const [sideTab, setSideTab] = useState<SideTab>("filters");
  const [sideOpen, setSideOpenState] = useState(() => kept(SIDE_KEY) !== "0");
  const setSideOpen = (v: boolean) => {
    setSideOpenState(v);
    keep(SIDE_KEY, v ? "1" : "0");
  };
  const [drawer, setDrawer] = useState(false);
  useEffect(() => {
    if (roomy) setDrawer(false);
  }, [roomy]);
  useEffect(() => {
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawer(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);
  const [labelIds, setLabelIds] = useState<string[] | null>(null);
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
  const brandOf = (o: Owned) => o.r?.reagent.brand ?? "Not in the catalog";
  const famOf = (o: Owned) => o.r?.reagent.family ?? "?";
  const nameOf = (o: Owned) => o.r?.reagent.name ?? o.s.record.reagent_id;
  const show: Show = co ? "filaments" : showPick;

  // Everything the filters go by: each spool, and each color that is only counted or listed.
  const entries = useMemo(() => {
    const out: Entry[] = [];
    const colorKey = (id: string, name: string) => `${id}|${name.trim().toLowerCase()}`;
    const tracked = new Set(ws.spools.filter((s) => !s.record.emptied).map((s) => colorKey(s.record.reagent_id, s.record.color)));
    const ownedById = new Map(owned.map((o) => [o.s.record.reagent_id, o]));
    const words = (o: Owned | undefined, r: ResolvedReagent | undefined, id: string, color: string) =>
      `${r ? `${r.reagent.brand} ${r.reagent.name} ${r.reagent.family} ${r.reagent.material ?? ""}` : o?.s.record.reagent_id ?? id} ${color}`;
    if (!co) {
      for (const s of ws.spools) {
        const rec = s.record;
        if (area && !placeIn(ws.places, spoolPlace(ws.places, ws.companions, rec), area)) continue;
        const o = ownedById.get(rec.reagent_id);
        const r = o?.r ?? ws.reagentById.get(rec.reagent_id);
        const color = spoolColor(ws.stash, rec) as OwnedColor;
        const code = labelOf(ws.labels, { kind: "spool", id: rec.id })?.record.id;
        out.push({
          o, spool: s, color, n: 1,
          family: r?.reagent.family ?? "?",
          text: `${words(o, r, rec.reagent_id, rec.color)} ${rec.store ?? ""} ${rec.lot ?? ""} ${code ?? ""} #${spoolNo(rec)} ${rec.emptied ? "" : whereIs(rec, ws.companions, ws.places)}`.toLowerCase(),
          colorGroups: colorGroups(color),
          where: rec.location?.companion ? `printer:${rec.location.companion}` : rec.location?.place ? `place:${rec.location.place}` : home ? `place:${home.id}` : "shelf",
          loaded: !!rec.location?.companion,
          low: isLow(rec.remaining_g, rec.weight_g, ws.workflow.low_pct),
          opened: !!rec.opened,
          emptied: !!rec.emptied,
        });
      }
    }
    for (const o of owned) {
      const id = o.s.record.reagent_id;
      const base = { o, family: o.r?.reagent.family ?? "?" };
      for (const c of o.s.record.colors) {
        const n = co ? 1 : shelfHere ? c.spools || 0 : 0;
        // A color you list but have none of here still finds its filament, unless you're looking at one place.
        if (!n && (area || tracked.has(colorKey(id, c.name)))) continue;
        out.push({ ...base, color: c, n, text: words(o, o.r, id, c.name).toLowerCase(), colorGroups: colorGroups(c), where: n ? (home ? `place:${home.id}` : "shelf") : "" });
      }
      if (!o.s.record.colors.length && !area) out.push({ ...base, color: { name: "", spools: 0 }, n: 0, text: words(o, o.r, id, "").toLowerCase(), colorGroups: [], where: "" });
    }
    return out;
  }, [ws.spools, ws.places, ws.companions, ws.stash, ws.labels, ws.reagentById, ws.workflow.low_pct, owned, area, home, shelfHere, co]);
  // Used up is about finished spools, which only the Spools view lists.
  const quicks = QUICK_FILTERS.map((x) => x.id).filter(
    (id: QuickFilter) => !co ? !(id === "used" && show !== "spools") && !(id === "low" && ws.workflow.weigh === "off") && !(id === "sealed" && !ws.workflow.opened) : id === "all",
  );
  const live: SpoolFilter = { ...filter, quick: quicks.includes(filter.quick) ? filter.quick : "all", where: co ? null : filter.where };
  const passing = useMemo(
    () => entries.filter((e) => matchesFilter(e, live)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entries, live.quick, live.family, live.where, live.color, live.query],
  );
  const nBy = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of passing) if (e.o) m.set(e.o.s.record.id, (m.get(e.o.s.record.id) ?? 0) + e.n);
    return m;
  }, [passing]);
  const filN = (o: Owned) => nBy.get(o.s.record.id) ?? 0;
  const colorN = (id: string, name: string) => passing.reduce((n, e) => n + (e.o?.s.record.reagent_id === id && e.color.name.toLowerCase() === name.toLowerCase() ? e.n : 0), 0);
  const amount = (o: Owned) => plural(filN(o), co ? "color" : "spool");
  const shown = owned.filter((o) => nBy.has(o.s.record.id));
  /** What's listed in the view that's open, for the counts beside each filter. */
  const countable = show === "spools" ? entries.filter((e) => e.spool) : entries;
  const alive = entries.filter((e) => !e.emptied);
  const families = [...new Set(alive.map((e) => e.family))].sort();
  const ownedGroups = COLOR_GROUPS.filter((g) => alive.some((e) => e.n && e.colorGroups.includes(g)));
  const spots = [
    ...ws.companions.map((c) => ({ id: `printer:${c.record.id}`, label: c.record.nickname })),
    ...ws.places.map((p) => ({ id: `place:${p.record.id}`, label: p.record.name })),
    { id: "shelf", label: "On the shelf" },
  ].filter((s) => s.id === filter.where || alive.some((e) => e.n && e.where === s.id));
  const active = activeFilters(live) + (area ? 1 : 0);
  const clearFilters = () => {
    setFilter(NO_FILTER);
    setArea("");
  };
  const spoolRows: SpoolRow[] = useMemo(
    () =>
      passing.flatMap((e) => {
        if (!e.spool) return [];
        const rec = e.spool.record;
        const r = ws.reagentById.get(rec.reagent_id)?.reagent;
        return [{
          s: e.spool,
          filament: r ? `${r.brand} ${r.name}` : rec.reagent_id,
          color: e.color,
          traits: r?.traits,
          no: spoolNo(rec),
          code: labelOf(ws.labels, { kind: "spool", id: rec.id })?.record.id,
          where: whereIs(rec, ws.companions, ws.places),
          low: !!e.low && !e.emptied,
        }];
      }),
    [passing, ws.reagentById, ws.labels, ws.companions, ws.places],
  );
  const counted = passing.reduce((n, e) => n + (e.spool ? 0 : e.n), 0);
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
    const byColor = new Map<string, { o: Owned; c: OwnedColor; n: number }>();
    for (const e of passing) {
      if (!e.n || !e.o) continue;
      const k = `${e.o.s.record.id}|${e.color.name.toLowerCase()}`;
      const had = byColor.get(k);
      if (had) had.n += e.n;
      else byColor.set(k, { o: e.o, c: e.color, n: e.n });
    }
    const tiles = [...byColor.values()].sort((a, b) => hueKey(a.c) - hueKey(b.c) || a.c.name.localeCompare(b.c.name));
    const pick = live.color as ColorGroup | null;
    const m = groupBy(tiles, (t) => pick ?? colorGroup(t.c));
    return COLOR_GROUPS.filter((g) => m.some(([k]) => k === g)).map((g) => [g, m.find(([k]) => k === g)![1]] as const);
  }, [passing, live.color]);
  // Where view: spools by where they are. Older counted spools sit on the shelf.
  const narrowed = activeFilters(live) > 0 || !!live.query.trim();
  const locations = useMemo(() => {
    type Tile = { o: Owned; color: { name: string; hex?: string }; n: number; key: string; sub?: string };
    const groups: { key: string; title: string; sub?: string; tiles: Tile[] }[] = [{ key: "", title: "On the shelf", tiles: [] }];
    for (const p of ws.places) {
      const r = p.record;
      groups.push({ key: `place:${r.id}`, title: r.name, sub: kindLabel(r.kind) + (r.humidity_pct !== undefined ? ` · ${r.humidity_pct}% RH` : ""), tiles: [] });
    }
    for (const c of ws.companions) groups.push({ key: `printer:${c.record.id}`, title: c.record.nickname, sub: "Loaded", tiles: [] });
    const byKey = new Map(groups.map((g) => [g.key, g]));
    for (const e of passing) {
      if (!e.n || !e.o) continue;
      const g = byKey.get(e.where) ?? byKey.get("")!;
      const l = e.spool?.record.location;
      const comp = l?.companion ? ws.companions.find((x) => x.record.id === l.companion)?.record : undefined;
      const left = e.spool?.record.remaining_g;
      g.tiles.push({
        o: e.o,
        color: e.color,
        n: e.n,
        key: e.spool?.record.id ?? `${e.o.s.record.id}-${e.color.name}-old`,
        sub: (comp && slotLabel(comp, l?.feed, l?.slot)) || (left !== undefined ? `${Math.round(left)} g` : undefined),
      });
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
      .filter((g) => g.tiles.length || (g.key !== "" && !narrowed && inArea(g.key)))
      .map((g, i) => ({ g, i }))
      .sort((a, b) => rank(a.g.key) - rank(b.g.key) || a.i - b.i)
      .map((x) => x.g);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passing, ws.places, ws.companions, whereOrder, shelfHere, area, narrowed]);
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
  const have = alive.reduce((n, e) => n + e.n, 0);
  const summary = `${plural(owned.length, "filament")} · ${plural(have, co ? "color" : "spool")}${!co && shelf.priced > 0 ? ` · ${money(shelf.value, ws.currency)}` : ""}`;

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
      {labelIds && <LabelPrinter job={{ kind: "spools", ids: labelIds }} onClose={() => setLabelIds(null)} />}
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
  const viewSwitch = !co && (
    <div className="seg" role="group" aria-label="Show">
      {(["filaments", "spools"] as const).map((v) => (
        <button key={v} aria-pressed={show === v} className={show === v ? "on" : ""} onClick={() => { setShow(v); setDetailOpen(false); setDrawer(false); }}>
          {v === "filaments" ? "Filaments" : "Spools"}
        </button>
      ))}
    </div>
  );
  const side = (
    <SidePanel<SideTab>
      name="My filaments"
      id="mf"
      className="mf-side"
      tabs={SIDE_TABS}
      tab={sideTab}
      onTab={(t) => {
        setSideTab(t);
        if (roomy) setSideOpen(true);
      }}
      onHide={() => setSideOpen(false)}
      desktopOpen={roomy && sideOpen}
      mobileOpen={drawer}
      onCloseMobile={() => setDrawer(false)}
    >
      {sideTab === "filters" ? (
        <FilamentFilters
          filter={live}
          onFilter={setFilter}
          entries={countable}
          families={families}
          spots={spots}
          colors={ownedGroups}
          quick={quicks}
          colorsOnly={co}
          area={area}
          onArea={setArea}
          viewSwitch={phone && viewSwitch ? <section>{viewSwitch}</section> : undefined}
        />
      ) : (
        <FilamentTools
          colorsOnly={co}
          noLibrary={noLibrary}
          onBulkAdd={() => ws.go("bulk-add")}
          onProductPage={() => { setDrawer(false); setFromPage(true); }}
          onPlaces={() => { setDrawer(false); setPlacesOpen(true); }}
          onLabels={ws.workflow.qr ? () => { setDrawer(false); setLabelIds(spoolRows.filter((x) => !x.s.record.emptied).map((x) => x.s.record.id)); } : undefined}
          labelCount={spoolRows.filter((x) => !x.s.record.emptied).length}
          summary={summary}
          group={
            <>
              <label className="field">
                Group filaments by
                <select value={view} onChange={(e) => { setView(e.target.value as View); if (!co) setShow("filaments"); }}>
                  {VIEWS.filter((v) => !co || v.id !== "where").map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                </select>
              </label>
              {view === "where" && (
                <label className="field">
                  Order
                  <select value={whereOrder} onChange={(e) => setWhereOrder(e.target.value as WhereOrder)}>
                    {Object.entries(WHERE_ORDERS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                  </select>
                </label>
              )}
            </>
          }
        />
      )}
    </SidePanel>
  );
  /** What's narrowing the list, each with a way to drop it. */
  const chips: [string, () => void][] = [
    ...(live.quick !== "all" ? [[QUICK_FILTERS.find((x) => x.id === live.quick)!.label, () => setFilter({ ...live, quick: "all" })] as [string, () => void]] : []),
    ...(live.family ? [[live.family, () => setFilter({ ...live, family: null })] as [string, () => void]] : []),
    ...(live.where ? [[spots.find((x) => x.id === live.where)?.label ?? "Place", () => setFilter({ ...live, where: null })] as [string, () => void]] : []),
    ...(live.color ? [[live.color, () => setFilter({ ...live, color: null })] as [string, () => void]] : []),
    ...(area ? [[ws.places.find((p) => p.record.id === area)?.record.name ?? "Area", () => setArea("")] as [string, () => void]] : []),
  ];
  const activeChips = chips.length > 0 && (
    <div className="mf-chips">
      {chips.map(([label, drop]) => (
        <button key={label} className="chip on" onClick={drop} aria-label={`Stop filtering by ${label}`}>{label} ×</button>
      ))}
      <button className="linkish small" onClick={clearFilters}>Clear all</button>
    </div>
  );
  // Without the panel in sight: the filters used most, one tap away.
  const quickChips = !roomy && show === "spools" && (
    <div className="mf-chips scroll">
      {QUICK_FILTERS.filter((x) => quicks.includes(x.id)).map((x) => (
        <button key={x.id} className={`chip ${live.quick === x.id ? "on" : ""}`} aria-pressed={live.quick === x.id} onClick={() => setFilter({ ...live, quick: x.id })}>{x.short}</button>
      ))}
      {families.length > 1 && families.map((x) => (
        <button key={x} className={`chip ${live.family === x ? "on" : ""}`} aria-pressed={live.family === x} onClick={() => setFilter({ ...live, family: live.family === x ? null : x })}>{x}</button>
      ))}
    </div>
  );
  const list = !(phone && detailOpen && current);
  return (
    <div className={`mf${phone ? " phone" : ""}`} ref={page}>
      <div className="page-head mf-head">
        <h1>My filaments</h1>
        {width >= 1000 && <PageHelpLink slug="filaments-and-spools" />}
        {!phone && owned.length > 0 && viewSwitch}
        {owned.length > 0 && (
          <input
            type="search"
            className="search"
            placeholder={show === "filaments" ? "Search filaments or colors" : phone ? "Search spools" : "Search name, color, store, lot, code"}
            value={filter.query}
            onChange={(e) => setFilter({ ...filter, query: e.target.value })}
            aria-label="Search filaments and spools"
          />
        )}
        {!roomy && owned.length > 0 && (
          <button type="button" className="btn mf-filter-btn" aria-expanded={drawer} onClick={() => setDrawer(true)}>
            Filters
            {active > 0 && <span className="mf-filter-count">{active}</span>}
          </button>
        )}
        <button className="btn primary" disabled={noLibrary} onClick={() => setPicking(true)}>{roomy ? "+ Add filament" : "+ Add"}</button>
      </div>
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
              <div className="mf-start">
                <button className="linkish" onClick={() => ws.go("bulk-add")}>{co ? "Bulk add colors" : "Bulk add spools"}</button>
                <button className="linkish" onClick={() => setFromPage(true)}>Add from a product page</button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="vault-layout mf-layout">
          {(roomy || drawer) && side}
          {show === "spools" ? (
            <SpoolsView
              rows={spoolRows}
              counted={live.quick === "used" ? 0 : counted}
              openSpool={openSpool}
              above={<>{quickChips}{roomy || live.where || live.color || area ? activeChips : null}</>}
            />
          ) : (
        <div className="page-body mf-body">
          {!list ? null : shown.length === 0 ? (
            <div className="list"><div className="empty">Nothing matches. <button className="linkish" onClick={clearFilters}>Clear the search and filters</button></div></div>
          ) : view === "where" ? (
            <div className="list wide" style={shelfW && !phone ? { width: shelfW } : undefined}>
              {activeChips}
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
            <div className="list wide" style={shelfW && !phone ? { width: shelfW } : undefined}>
              {activeChips}
              {shelves.length === 0 && <div className="empty">No spools of these yet.</div>}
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
            <div className="list" style={shelfW && !phone ? { width: shelfW, minWidth: 200, maxWidth: "80%" } : undefined}>
              {activeChips}
              {groups.map(([g, items]) => (
                <div key={g}>
                  <div className="group-head">
                    {view === "material" && <span className="swatch-dot" style={{ background: familyColor(g) }} />}
                    {g}{" "}
                    <span className="muted">
                      · {plural(items.length, "filament")} ·{" "}
                      {co
                        ? plural(items.reduce((n, o) => n + o.s.record.colors.length, 0), "color")
                        : plural(items.reduce((n, o) => n + filN(o), 0), "spool")}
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
                              <Spool key={c.name} color={c} size={24} traits={r?.reagent.traits} title={co ? c.name : `${c.name} ×${colorN(s.record.reagent_id, c.name)}`} />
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
          {!phone && (<div
            className={`shelf-resize ${draggingShelf ? "dragging" : ""}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize filament list"
            title="Drag to resize; double-tap to reset"
            onPointerDown={dragShelf}
            onDoubleClick={resetShelfW}
          >
            <span className="shelf-resize-grip" aria-hidden="true"><i /><i /><i /></span>
          </div>)}
          {(!phone || !list) && (<div className="detail">
            {phone && <button className="btn mf-back" onClick={() => setDetailOpen(false)}>‹ All filaments</button>}
            {current?.r ? (
              <ReagentDetail item={current.r} focusSpool={focusSpool} />
            ) : (
              current && <div className="notice">This filament ({current.s.record.reagent_id}) isn't in the catalog any more.</div>
            )}
          </div>)}
        </div>
          )}
        </div>
      )}
      {dialogs}
    </div>
  );
}
