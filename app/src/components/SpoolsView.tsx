import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api } from "../api";
import { portal } from "./portal";
import type { SpoolRecord } from "../types";
import { useWorkshop } from "../workshop";
import { money, spoolPrice } from "../ledger";
import { showCode } from "../labels";
import { defaultShelf } from "../sites";
import { bulkChanged, deleteSpool, placeUse, today, type BulkChange, type SpoolRec } from "../spools";
import { bySpoolColumn, columnsFor, togglePick, type SortKeys, type SpoolColumn, type SpoolSort } from "../spoolFilter.pure";
import { spoolAlerts } from "../notices";
import CloseX from "./CloseX";
import LabelPrinter from "./LabelPrinter";
import Spool from "./Spool";
import SpoolDetail from "./SpoolDetail";
import { StoreInput } from "./StoreInput";

export interface SpoolRow {
  s: SpoolRec;
  /** Brand and name of the filament. */
  filament: string;
  color: { name: string; hex?: string; hexes?: string[] };
  traits?: string[];
  no: string;
  code?: string;
  where: string;
  low: boolean;
}

const HEADS: Record<SpoolColumn, string> = { where: "Where", left: "Left", opened: "Opened", price: "Price", store: "Store", purchased: "Bought", lot: "Lot" };
const TRACKS: Record<SpoolColumn, string> = { where: "minmax(90px, 170px)", left: "64px", opened: "88px", price: "68px", store: "minmax(70px, 120px)", purchased: "88px", lot: "80px" };
const ROWS_KEY = "spoolbook.myFilaments.rows";

type Draft = { price: string; store: string; purchased: string; lot: string; opened: string; dried: string; put: string; usedUp: boolean };
const NONE: Draft = { price: "", store: "", purchased: "", lot: "", opened: "", dried: "", put: "", usedUp: false };
const plural = (n: number) => `${n} spool${n === 1 ? "" : "s"}`;
const plain = (e: unknown) => String(e).replace(/^Error: /, "");
const leftText = (r: SpoolRecord) => (r.emptied ? "Used up" : r.remaining_g !== undefined ? `${Math.round(r.remaining_g)} g` : r.opened ? "Open" : "Sealed");
/** "In Dry box 1" and "Loaded in A1, slot 2" without the words the column already says. */
const shortWhere = (w: string) => w.replace(/^(In|Loaded in) /, "").replace(/^On the shelf$/, "Shelf");

/**
 * Every spool as one line: tick several to change them together. Columns come
 * and go with the room there is; on a phone each line is just the essentials,
 * and Select brings out the tick boxes.
 */
export default function SpoolsView(props: {
  rows: SpoolRow[];
  /** Spools that are only counted, not tracked one by one. */
  counted: number;
  /** Shown above the list, and scrolls away with it. */
  above?: ReactNode;
  openSpool?: string;
}) {
  const ws = useWorkshop();
  const noLibrary = !ws.status?.library;
  const box = useRef<HTMLDivElement>(null);
  const listEl = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => (typeof window === "undefined" ? 1000 : window.innerWidth));
  const [listWidth, setListWidth] = useState(width);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const look = () => {
      if (box.current) setWidth(box.current.clientWidth);
      if (listEl.current) setListWidth(listEl.current.clientWidth);
    };
    const ro = new ResizeObserver(look);
    if (box.current) ro.observe(box.current);
    if (listEl.current) ro.observe(listEl.current);
    look();
    return () => ro.disconnect();
  }, []);
  const cols = columnsFor(listWidth);
  const phone = cols.length === 0;
  // Room for the change panel beside the list; otherwise the actions sit in a bar below it.
  const beside = width >= 880 && !document.documentElement.classList.contains("dock");

  const [large, setLargeState] = useState(() => {
    try {
      return localStorage.getItem(ROWS_KEY) === "large";
    } catch {
      return false;
    }
  });
  const setLarge = (v: boolean) => {
    setLargeState(v);
    try {
      localStorage.setItem(ROWS_KEY, v ? "large" : "compact");
    } catch {
      /* storage unavailable */
    }
  };
  const [sort, setSort] = useState<{ by: SpoolSort; down: boolean }>({ by: "name", down: false });
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const last = useRef<string | null>(null);
  const [detail, setDetail] = useState<string | null>(props.openSpool ?? null);
  useEffect(() => {
    if (props.openSpool) setDetail(props.openSpool);
  }, [props.openSpool]);
  const [sheet, setSheet] = useState<"change" | "move" | null>(null);
  const [draft, setDraft] = useState<Draft>(NONE);
  const [asking, setAsking] = useState(false);
  const [labels, setLabels] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; undo?: { before: SpoolRecord; version: string }[] } | null>(null);

  const rows = useMemo(() => {
    const keyed = props.rows.map((x) => {
      const r = x.s.record;
      const k: SortKeys = {
        name: `${x.filament} ${r.color} ${x.no}`,
        where: x.where,
        left: r.emptied ? 0 : r.remaining_g ?? (r.opened ? undefined : r.weight_g ?? 1000),
        opened: r.opened,
        price: spoolPrice(ws, r).price,
        store: r.store,
        purchased: r.purchased,
        lot: r.lot,
      };
      return { x, k };
    });
    const by = bySpoolColumn(sort.by, sort.down);
    return keyed.sort((a, b) => by(a.k, b.k)).map((y) => y.x);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.rows, sort, ws.stash, ws.spools]);
  const ids = rows.map((x) => x.s.record.id);
  const targets = ws.spools.filter((s) => picked.has(s.record.id));
  const n = targets.length;
  const hidden = targets.filter((s) => !ids.includes(s.record.id)).length;
  const allPicked = ids.length > 0 && ids.every((id) => picked.has(id));
  const ticks = !phone || selecting;

  const toggle = (id: string, shift: boolean) => {
    setPicked(togglePick(picked, ids, id, shift ? last.current : null));
    last.current = id;
  };
  const toggleAll = () => {
    const next = new Set(picked);
    for (const id of ids) allPicked ? next.delete(id) : next.add(id);
    setPicked(next);
  };
  const clear = () => {
    setPicked(new Set());
    setSheet(null);
    setAsking(false);
  };

  const change = async (c: BulkChange, what: string) => {
    if (!n || busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    const list = targets;
    try {
      const out = await api.saveRecords(list.map((s) => bulkChanged(ws.places, s, c)));
      const saved = out.flatMap((o, i) => ("error" in o ? [] : [{ before: list[i].record, version: o.version }]));
      const bad = out.find((o): o is { error: string } => "error" in o);
      if (saved.length) setDone({ text: `${what}: ${plural(saved.length)}.`, undo: saved });
      if (bad) setError(`${list.length - saved.length} of ${plural(list.length)} didn't save: ${plain(bad.error)}`);
      else {
        setDraft(NONE);
        setSheet(null);
        if (c.usedUp) clear();
      }
    } catch (e) {
      setError(plain(e));
    } finally {
      await ws.reload().catch(() => {});
      setBusy(false);
    }
  };

  const apply = (e?: FormEvent) => {
    e?.preventDefault();
    const price = draft.price.trim() ? Number(draft.price) : undefined;
    if (price !== undefined && (!Number.isFinite(price) || price < 0)) return setError("The price needs to be a number, 0 or more.");
    void change(
      {
        price,
        store: draft.store.trim(),
        purchased: draft.purchased,
        lot: draft.lot.trim(),
        opened: draft.opened,
        dried: draft.dried,
        ...(draft.usedUp ? { usedUp: true } : draft.put ? { put: draft.put === "shelf" ? null : draft.put.slice(6) } : {}),
      },
      "Changed",
    );
  };

  /** Puts back what the last change replaced, except on spools that have changed again since. */
  const undo = async () => {
    if (!done?.undo) return;
    setBusy(true);
    setError(null);
    try {
      const now = (await api.listRecords<SpoolRecord>("spool")).records;
      const back = done.undo.flatMap((u) => {
        const cur = now.find((x) => x.record.id === u.before.id);
        return cur && cur.version === u.version ? [{ kind: "spool" as const, record: u.before, path: cur.path, version: cur.version }] : [];
      });
      const out = await api.saveRecords(back);
      const ok = out.filter((o) => !("error" in o)).length;
      const missed = done.undo.length - ok;
      setDone({ text: missed ? `Put back ${plural(ok)}. ${plural(missed)} changed again since, so ${missed === 1 ? "it was" : "they were"} left alone.` : "Put back." });
    } catch (e) {
      setError(plain(e));
    } finally {
      await ws.reload().catch(() => {});
      setBusy(false);
    }
  };

  /** Added by mistake: removes them completely, as if never added. */
  const remove = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    let gone = 0;
    try {
      const now = (await api.listRecords<SpoolRecord>("spool")).records;
      for (const s of targets) {
        const cur = now.find((x) => x.record.id === s.record.id);
        if (cur) await deleteSpool(cur);
        gone++;
      }
      setDone({ text: `Deleted ${plural(gone)}.` });
      clear();
    } catch (e) {
      setError(`${plain(e)}${gone ? ` (${gone} deleted before this)` : ""}`);
    } finally {
      await ws.reload().catch(() => {});
      setBusy(false);
    }
  };

  const home = defaultShelf(ws.places);
  const putOptions = [
    ...(home ? [] : [{ id: "shelf", label: "On the shelf", full: false }]),
    ...ws.places.map((p) => {
      const coming = targets.filter((s) => s.record.location?.place !== p.record.id).length;
      const { used } = placeUse(ws.spools, p.record);
      return {
        id: `place:${p.record.id}`,
        label: p.record.id === home?.id ? `${p.record.name} (default shelf)` : p.record.name,
        full: !!p.record.slots && coming > 0 && used + coming > p.record.slots,
      };
    }),
  ];
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft({ ...draft, [k]: v });
  const off = busy || !n || noLibrary;

  const notes = (error || done) && (
    <div className="sv-notes" role="status">
      {error && <div className="notice error">{error}</div>}
      {done && (
        <div className="notice sv-done">
          <span>{done.text}</span>
          {done.undo && <button className="btn small-btn" disabled={busy} onClick={undo}>Undo</button>}
          <button className="linkish small" onClick={() => setDone(null)}>Dismiss</button>
        </div>
      )}
    </div>
  );

  const form = (
    <form className="sv-form" onSubmit={apply}>
      <div className="muted small">Only what you fill in changes. Blank fields are left as they are.</div>
      <div className="edit-fields">
        <label className="field">
          Put them
          <select value={draft.put} onChange={(e) => set("put", e.target.value)} disabled={draft.usedUp}>
            <option value="">Where they are</option>
            {putOptions.map((p) => <option key={p.id} value={p.id} disabled={p.full}>{p.label}{p.full ? " (not enough room)" : ""}</option>)}
          </select>
        </label>
        <label className="field">Dried on<input type="date" value={draft.dried} onChange={(e) => set("dried", e.target.value)} /></label>
        <label className="field">Opened on<input type="date" value={draft.opened} onChange={(e) => set("opened", e.target.value)} /></label>
        <label className="field">Price paid ({ws.currency})<input type="number" inputMode="decimal" min={0} step="any" value={draft.price} onChange={(e) => set("price", e.target.value)} /></label>
        <label className="field">Bought from<StoreInput value={draft.store} onChange={(x) => set("store", x)} /></label>
        <label className="field">Bought on<input type="date" value={draft.purchased} onChange={(e) => set("purchased", e.target.value)} /></label>
        <label className="field">Lot or batch<input value={draft.lot} onChange={(e) => set("lot", e.target.value)} /></label>
        <label className="check sv-usedup"><input type="checkbox" checked={draft.usedUp} onChange={(e) => set("usedUp", e.target.checked)} /> Mark used up</label>
      </div>
      <div className="edit-actions">
        <button className="btn primary" type="submit" disabled={off || JSON.stringify(draft) === JSON.stringify(NONE)}>{busy ? "Saving…" : `Apply to ${plural(n)}`}</button>
        {asking ? (
          <div className="edit-delete-ask">
            <span className="small">
              Delete {n === 1 ? "this spool" : `these ${n} spools`} as if never added? {hidden > 0 && <b>{hidden === n ? (n === 1 ? "It isn't" : "None of them are") : `${hidden} of them ${hidden === 1 ? "isn't" : "aren't"}`} in the list right now, because of your search or filters. </b>}Their labels go back to blank. This can't be undone. (Finished with them? Use Used up instead.)
            </span>
            <span className="edit-actions">
              <button type="button" className="btn danger" disabled={off} onClick={remove}>Delete</button>
              <button type="button" className="btn" disabled={busy} onClick={() => setAsking(false)}>Keep</button>
            </span>
          </div>
        ) : (
          <button type="button" className="btn danger edit-delete" disabled={off} onClick={() => setAsking(true)} title="Added by mistake: remove them completely">Delete…</button>
        )}
      </div>
    </form>
  );
  const quick = {
    dried: <button key="d" className="btn" disabled={off} onClick={() => change({ driedNow: true }, "Marked dried today")}>{beside ? "Dried today" : "Dried"}</button>,
    opened: <button key="o" className="btn" disabled={off} onClick={() => change({ opened: today() }, "Marked opened today")}>{beside ? "Opened today" : "Opened"}</button>,
    used: <button key="u" className="btn" disabled={off} onClick={() => change({ usedUp: true }, "Marked used up")}>Used up</button>,
    labels: <button key="l" className="btn" disabled={off} onClick={() => setLabels(targets.map((s) => s.record.id))}>Labels…</button>,
  };

  const head = (c: SpoolSort, label: string) => (
    <button
      key={c}
      type="button"
      role="columnheader"
      aria-sort={sort.by === c ? (sort.down ? "descending" : "ascending") : "none"}
      className={sort.by === c ? "on" : ""}
      onClick={() => setSort({ by: c, down: sort.by === c && !sort.down })}
    >
      {label}{sort.by === c ? (sort.down ? " ▾" : " ▴") : ""}
    </button>
  );
  const cell = (c: SpoolColumn, x: SpoolRow) => {
    const r = x.s.record;
    if (c === "where") return <span key={c} title={x.where}>{r.emptied ? "" : shortWhere(x.where)}</span>;
    if (c === "left") return <span key={c} className={x.low ? "warn-text" : ""}>{leftText(r)}</span>;
    if (c === "price") {
      const p = spoolPrice(ws, r);
      return <span key={c} className={p.usual ? "muted" : ""} title={p.usual ? p.seen ?? "The filament's usual price" : undefined}>{p.price !== undefined ? money(p.price, ws.currency) : ""}</span>;
    }
    return <span key={c} title={r[c]}>{r[c] ?? ""}</span>;
  };
  const template = ["30px 24px minmax(0, 1fr)", ...cols.map((c) => TRACKS[c])].join(" ");

  return (
    <div className="sv" ref={box}>
      <div className="sv-main">
        <div className="sv-scroll" ref={listEl}>
          {props.above}
          <div className="sv-count small">
            {n > 0 ? (
              <>
                <b>{n} selected</b>
                {hidden > 0 && <span className="muted">({hidden} not shown here)</span>}
                <button className="linkish small" onClick={clear}>Clear</button>
              </>
            ) : (
              <span className="muted">{plural(rows.length)}</span>
            )}
            {phone && selecting && !allPicked && ids.length > 0 && <button className="linkish small" onClick={toggleAll}>All</button>}
            <i />
            {phone && !selecting && (
              <select className="sv-sort" aria-label="Sort by" value={sort.by} onChange={(e) => setSort({ by: e.target.value as SpoolSort, down: false })}>
                <option value="name">By name</option>
                <option value="left">Least left</option>
                <option value="where">By place</option>
              </select>
            )}
            {phone && !selecting && (
              <button className="btn small-btn" aria-pressed={large} onClick={() => setLarge(!large)} title="Bigger rows with the label code, or one line each">{large ? "Compact" : "Large"}</button>
            )}
            {phone && (
              <button className="btn small-btn" onClick={() => { if (selecting) clear(); setSelecting(!selecting); }}>{selecting ? "Done" : "Select"}</button>
            )}
          </div>
          {notes}
          <div role="table" aria-label="Spools">
            {!phone && (
              <div className="sv-row sv-head" role="row" style={{ gridTemplateColumns: template }}>
                <label className="sv-tick"><input type="checkbox" aria-label="Select all shown" checked={allPicked} onChange={toggleAll} /></label>
                <span />
                {head("name", "Spool")}
                {cols.map((c) => head(c, HEADS[c]))}
              </div>
            )}
            {rows.map((x) => {
              const r = x.s.record;
              const on = picked.has(r.id);
              const alerts = r.emptied ? null : spoolAlerts(ws.notices, r.id);
              const act = (shift: boolean) => (phone && selecting ? toggle(r.id, shift) : setDetail(r.id));
              return (
                <div
                  key={r.id}
                  role="row"
                  data-spool={r.id}
                  className={`sv-row${phone ? " ph" : ""}${phone && large ? " large" : ""}${ticks ? "" : " noticks"}${on ? " on" : ""}${r.emptied ? " used" : ""}`}
                  style={phone ? undefined : { gridTemplateColumns: template }}
                  onClick={(e) => act(e.shiftKey)}
                >
                  {ticks && (
                    <label className="sv-tick" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={on} aria-label={`Select ${r.color} ${x.filament} #${x.no}`} onChange={(e) => toggle(r.id, (e.nativeEvent as MouseEvent).shiftKey)} />
                    </label>
                  )}
                  <Spool color={x.color} size={phone && large ? 34 : 22} traits={x.traits} />
                  <span className="sv-name">
                    <button type="button" className="sv-open" onClick={(e) => { e.stopPropagation(); act(e.shiftKey); }}>
                      <b>{r.color}</b> <span className="muted">{x.filament} {x.code && (!phone || large) ? showCode(x.code) : `#${x.no}`}</span>
                    </button>
                    {alerts && <span className={`sv-alert ${alerts.level}`} title={alerts.tooltip} aria-label={alerts.tooltip} role="img" />}
                  </span>
                  {phone ? (
                    <>
                      <span className="sv-where muted">{r.emptied ? "" : shortWhere(x.where).replace(/, (slot )?/, " ")}</span>
                      <span className={`sv-left ${x.low ? "warn-text" : ""}`}>{leftText(r)}</span>
                    </>
                  ) : (
                    cols.map((c) => cell(c, x))
                  )}
                </div>
              );
            })}
          </div>
          {rows.length === 0 && <div className="empty">{ws.spools.length ? "No spool matches. Try another word, or clear the filters." : "No spools yet. Add a filament to start."}</div>}
          {props.counted > 0 && (
            <div className="muted small sv-counted">
              {plural(props.counted)} {props.counted === 1 ? "is" : "are"} only counted, so {props.counted === 1 ? "it isn't" : "they aren't"} listed here. Open the filament under Filaments to track {props.counted === 1 ? "it" : "them"} one by one.
            </div>
          )}
        </div>
        {n > 0 && !beside && (
          <div className="sv-bar" role="toolbar" aria-label={`Change ${plural(n)}`}>
            <button className="btn" disabled={off} onClick={() => setSheet("move")}>Move…</button>
            {quick.dried}
            {!phone && quick.opened}
            {quick.used}
            {!phone && quick.labels}
            <button className="btn primary" onClick={() => setSheet("change")}>More…</button>
          </div>
        )}
      </div>
      {n > 0 && beside && (
        <aside className="sv-side" aria-label="Change the ticked spools">
          <h3>Change {plural(n)}</h3>
          <div className="sv-quick">{quick.dried}{quick.opened}{quick.labels}{quick.used}</div>
          {form}
        </aside>
      )}
      {sheet && !beside && n > 0 &&
        portal(
          <div className="overlay center" onClick={() => !busy && setSheet(null)}>
            <div className="modal sv-sheet" role="dialog" aria-label={sheet === "move" ? "Move spools" : "Change spools"} onClick={(e) => e.stopPropagation()}>
              <CloseX />
              <h2>{sheet === "move" ? `Move ${plural(n)}` : `Change ${plural(n)}`}</h2>
              {error && <div className="notice error">{error}</div>}
              {sheet === "move" ? (
                <div className="sv-places">
                  {putOptions.map((p) => (
                    <button key={p.id} className="btn" disabled={off || p.full} onClick={() => change({ put: p.id === "shelf" ? null : p.id.slice(6) }, `Moved to ${p.label}`)}>
                      {p.label}{p.full ? " (not enough room)" : ""}
                    </button>
                  ))}
                  <p className="muted small">To load a spool into a printer, open that spool.</p>
                </div>
              ) : (
                <>
                  {phone && <div className="sv-quick">{quick.opened}{quick.labels}</div>}
                  {form}
                </>
              )}
            </div>
          </div>,
        )}
      {labels && <LabelPrinter job={{ kind: "spools", ids: labels }} onClose={() => setLabels(null)} />}
      {detail && <SpoolDetail id={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}
