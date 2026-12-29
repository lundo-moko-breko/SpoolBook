import PageHelpLink from "../components/PageHelpLink";
import { useMemo, useState } from "react";
import { api } from "../api";
import type { SpoolRecord } from "../types";
import { AreaFilter, useAreaFilter } from "../components/HerePicker";
import { defaultShelf, placeIn, spoolPlace } from "../sites";
import { useWorkshop } from "../workshop";
import Spool from "../components/Spool";
import SpoolDetail from "../components/SpoolDetail";
import { money, spoolPrice } from "../ledger";
import { deleteSpool, feedOf, spoolColor, spoolNo, spoolState, storeSpool, today, updateSpool } from "../spools";
import { StoreInput } from "../components/StoreInput";

type Change = {
  price: string;
  store: string;
  purchased: string;
  lot: string;
  opened: string;
  dried: string;
  /** "" = leave, "shelf", or "place:<id>". */
  put: string;
  usedUp: boolean;
};
const NONE: Change = { price: "", store: "", purchased: "", lot: "", opened: "", dried: "", put: "", usedUp: false };

/**
 * Many spools at once: filter, tick, and set the same price, store, date,
 * lot or place on all of them. Every change can be undone.
 */
export default function EditSpoolsPage(props: { from?: string }) {
  const ws = useWorkshop();
  const [q, setQ] = useState("");
  const [where, setWhere] = useState("");
  const [showUsed, setShowUsed] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [change, setChange] = useState<Change>(NONE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; before: SpoolRecord[] } | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Opened from Home's activity with a spool's id: show that spool.
  const [detail, setDetail] = useState<string | null>(() => (props.from && ws.spools.some((x) => x.record.id === props.from) ? props.from : null));
  // Narrow screens: the change panel opens at the top from the toolbar instead of sitting under the list.
  const [panelOpen, setPanelOpen] = useState(false);
  const [deleted, setDeleted] = useState<string | null>(null);

  const name = (s: SpoolRecord) => {
    const r = ws.reagentById.get(s.reagent_id)?.reagent;
    return r ? `${r.brand} ${r.name}` : s.reagent_id;
  };
  const whereKey = (s: SpoolRecord) => (s.location?.place ? `place:${s.location.place}` : s.location?.companion ? `printer:${s.location.companion}` : "shelf");

  const [area, setArea] = useAreaFilter();
  // Spools never put anywhere are on the default shelf, once there is one.
  const shelfName = defaultShelf(ws.places) ? `${defaultShelf(ws.places)!.name} (default shelf)` : "On the shelf";
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return ws.spools
      .filter((s) => showUsed || !s.record.emptied)
      .filter((s) => !where || whereKey(s.record) === where)
      .filter((s) => !area || placeIn(ws.places, spoolPlace(ws.places, ws.companions, s.record), area))
      .filter((s) => {
        if (!words.length) return true;
        const r = s.record;
        const hay = `${name(r)} ${r.color} ${r.store ?? ""} ${r.lot ?? ""} ${ws.reagentById.get(r.reagent_id)?.reagent.material ?? ""}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => name(a.record).localeCompare(name(b.record)) || a.record.color.localeCompare(b.record.color) || Number(spoolNo(a.record)) - Number(spoolNo(b.record)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.spools, ws.reagentById, q, where, showUsed, area, ws.places, ws.companions]);

  const allPicked = shown.length > 0 && shown.every((s) => picked.has(s.record.id));
  const toggle = (id: string) => {
    const n = new Set(picked);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setPicked(n);
  };
  const set = <K extends keyof Change>(k: K, v: Change[K]) => setChange({ ...change, [k]: v });
  const anyChange = JSON.stringify(change) !== JSON.stringify(NONE);
  const targets = ws.spools.filter((s) => picked.has(s.record.id));

  const apply = async () => {
    setBusy(true);
    setError(null);
    const before: SpoolRecord[] = [];
    try {
      const price = change.price.trim() ? Number(change.price) : undefined;
      if (price !== undefined && (!Number.isFinite(price) || price < 0)) throw new Error("The price needs to be a number, 0 or more.");
      for (const s of targets) {
        before.push(s.record);
        const patch: Partial<SpoolRecord> = {};
        if (price !== undefined) patch.price = price;
        if (change.store.trim()) patch.store = change.store.trim();
        if (change.purchased) patch.purchased = change.purchased;
        if (change.lot.trim()) patch.lot = change.lot.trim();
        if (change.opened) patch.opened = change.opened;
        if (change.dried) patch.dried = change.dried;
        let cur = s;
        if (Object.keys(patch).length) {
          await updateSpool(cur, patch);
          cur = (await api.listRecords<SpoolRecord>("spool")).records.find((x) => x.record.id === s.record.id) ?? cur;
        }
        if (change.usedUp && !cur.record.emptied) {
          await updateSpool(cur, { emptied: today(), remaining_g: 0, opened: cur.record.opened ?? today() }, ["location"]);
        } else if (change.put && !cur.record.emptied) {
          await storeSpool(ws.places, cur, change.put === "shelf" ? null : change.put.slice(6));
        }
      }
      await ws.reload();
      setDone({ text: `Changed ${targets.length} spool${targets.length === 1 ? "" : "s"}.`, before });
      setChange(NONE);
    } catch (e) {
      setError(`${String(e).replace(/^Error: /, "")}${before.length > 1 ? ` (${before.length - 1} changed before this; Undo puts them back)` : ""}`);
      if (before.length > 1) setDone({ text: "Stopped part way.", before: before.slice(0, -1) });
      await ws.reload();
    } finally {
      setBusy(false);
    }
  };

  /** Added by mistake: remove the picked spools completely, as if never added. */
  const removePicked = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    let n = 0;
    try {
      for (const s of targets) {
        const cur = (await api.listRecords<SpoolRecord>("spool")).records.find((x) => x.record.id === s.record.id);
        if (cur) await deleteSpool(cur);
        n++;
      }
      setDeleted(`Deleted ${n} spool${n === 1 ? "" : "s"}.`);
      setPicked(new Set());
    } catch (e) {
      setError(`${String(e).replace(/^Error: /, "")}${n ? ` (${n} deleted before this)` : ""}`);
    } finally {
      setDeleting(false);
      await ws.reload();
      setBusy(false);
    }
  };

  const undo = async () => {
    if (!done) return;
    setBusy(true);
    try {
      const now = (await api.listRecords<SpoolRecord>("spool")).records;
      for (const b of done.before) {
        const cur = now.find((x) => x.record.id === b.id);
        if (cur) {
          const saved = await api.saveRecord("spool", b, cur.path, cur.version);
          ws.patchRecord("spool", saved);
        }
      }
      setDone(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const places = ws.places;
  const printers = ws.companions.filter((c) => ws.spools.some((s) => s.record.location?.companion === c.record.id));

  return (
    <>
      <div className="page-head">
        {props.from === "my-filaments" && (
          <button className="btn" onClick={() => ws.go("my-filaments")}>← My filaments</button>
        )}
        <h1>Edit spools</h1>
        <PageHelpLink slug="filaments-and-spools" heading="edit-spools" />
        <span className="muted small">Pick several and change them together</span>
      </div>
      <div className="edit-spools">
        <div className="edit-filters">
          <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter: brand, name, color, store, lot" />
          <AreaFilter value={area} onChange={setArea} />
          <select className="select" value={where} onChange={(e) => setWhere(e.target.value)} aria-label="Where">
            <option value="">Anywhere</option>
            <option value="shelf">{shelfName}</option>
            {places.map((p) => (
              <option key={p.record.id} value={`place:${p.record.id}`}>{p.record.name}</option>
            ))}
            {printers.map((c) => (
              <option key={c.record.id} value={`printer:${c.record.id}`}>In {c.record.nickname}</option>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" checked={showUsed} onChange={(e) => setShowUsed(e.target.checked)} /> Include used up
          </label>
        </div>

        <div className="edit-table-wrap">
          <table className="edit-table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="Select all shown"
                    checked={allPicked}
                    onChange={() => {
                      const n = new Set(picked);
                      for (const s of shown) allPicked ? n.delete(s.record.id) : n.add(s.record.id);
                      setPicked(n);
                    }}
                  />
                </th>
                <th>Spool</th>
                <th>Where</th>
                <th>Price</th>
                <th>Store</th>
                <th>Bought</th>
                <th>Lot</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => {
                const r = s.record;
                const p = spoolPrice(ws, r);
                const c = ws.companions.find((x) => x.record.id === r.location?.companion)?.record;
                return (
                  <tr key={r.id} className={picked.has(r.id) ? "on" : ""} onClick={() => toggle(r.id)}>
                    <td><input type="checkbox" checked={picked.has(r.id)} onChange={() => toggle(r.id)} onClick={(e) => e.stopPropagation()} aria-label={`Select ${name(r)} ${r.color}`} /></td>
                    <td>
                      <span className="edit-spool">
                        <Spool color={spoolColor(ws.stash, r)} size={22} />
                        <button className="linkish" title="Open its details" onClick={(e) => { e.stopPropagation(); setDetail(r.id); }}>
                          {name(r)} <b>{r.color}</b> <span className="muted">#{spoolNo(r)}</span>
                        </button>
                      </span>
                    </td>
                    <td className="small">{r.emptied ? "Used up" : c ? `${c.nickname}, ${feedOf(c, r.location?.feed).name}` : spoolState(r, ws.companions, ws.places).split(" · ").pop()}</td>
                    <td className="small">{p.price !== undefined ? <span className={p.usual ? "muted" : ""} title={p.usual ? (p.seen ?? "The filament's usual price") : undefined}>{money(p.price, ws.currency)}</span> : ""}</td>
                    <td className="small">{r.store ?? ""}</td>
                    <td className="small">{r.purchased ?? ""}</td>
                    <td className="small">{r.lot ?? ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {shown.length === 0 && <div className="empty">No spools match.</div>}
        </div>

        {/* Narrow screens: what to do with the ticked spools stays at the top while you scroll. */}
        <div className="edit-toolbar">
          <span className="edit-toolbar-count">{picked.size ? `${picked.size} picked` : "Tick spools to change them"}</span>
          <button className="btn primary" disabled={!picked.size} onClick={() => { setDeleting(false); setPanelOpen(!panelOpen || deleting); }}>
            {panelOpen && !deleting ? "Hide changes" : "Change…"}
          </button>
          <button className="btn danger" disabled={!picked.size || !ws.status?.library} onClick={() => { setDeleted(null); setDeleting(true); setPanelOpen(true); }}>Delete…</button>
          {picked.size > 0 && <button className="linkish small" onClick={() => { setPicked(new Set()); setPanelOpen(false); }}>Clear</button>}
        </div>
        <div className={`edit-panel ${picked.size ? "" : "idle"} ${panelOpen || done || deleted ? "" : "shut"}`}>
          <h3>
            {picked.size ? `Change ${picked.size} spool${picked.size === 1 ? "" : "s"}` : "Tick spools to change them"}
            {picked.size > 0 && (
              <button className="linkish small" style={{ marginLeft: 10 }} onClick={() => setPicked(new Set())}>Clear</button>
            )}
          </h3>
          <div className="muted small" style={{ marginBottom: 8 }}>Only what you fill in changes. Blank fields are left as they are.</div>
          <div className="edit-fields">
            <label className="field">Price paid ({ws.currency})<input type="number" min={0} step="any" value={change.price} onChange={(e) => set("price", e.target.value)} /></label>
            <label className="field">Bought from<StoreInput value={change.store} onChange={(x) => set("store", x)} /></label>
            <label className="field">Bought on<input type="date" value={change.purchased} onChange={(e) => set("purchased", e.target.value)} /></label>
            <label className="field">Lot or batch<input value={change.lot} onChange={(e) => set("lot", e.target.value)} /></label>
            <label className="field">Opened on<input type="date" value={change.opened} onChange={(e) => set("opened", e.target.value)} /></label>
            <label className="field">Dried on<input type="date" value={change.dried} onChange={(e) => set("dried", e.target.value)} /></label>
            <label className="field">
              Put them
              <select value={change.put} onChange={(e) => set("put", e.target.value)} disabled={change.usedUp}>
                <option value="">Where they are</option>
                <option value="shelf">{shelfName}</option>
                {places.map((p) => (
                  <option key={p.record.id} value={`place:${p.record.id}`}>In {p.record.name}</option>
                ))}
              </select>
            </label>
            <label className="check" style={{ alignSelf: "end", marginBottom: 12 }}>
              <input type="checkbox" checked={change.usedUp} onChange={(e) => set("usedUp", e.target.checked)} /> Mark used up
            </label>
          </div>
          {error && <div className="notice error">{error}</div>}
          {deleted && <div className="notice">{deleted}</div>}
          {done && (
            <div className="notice">
              {done.text}{" "}
              <button className="btn small-btn" disabled={busy} onClick={undo}>Undo</button>
            </div>
          )}
          <div className="edit-actions">
          <button className="btn primary" disabled={busy || !picked.size || !anyChange || !ws.status?.library} onClick={apply}>
            {busy ? "Saving…" : `Apply to ${picked.size || ""} spool${picked.size === 1 ? "" : "s"}`}
          </button>
          {deleting ? (
            <div className="edit-delete-ask">
              <span className="small">
                Delete {picked.size === 1 ? "this spool" : `these ${picked.size} spools`} as if never added? Their labels go back to blank. This can't be undone. (Finished with them? Use Mark used up instead.)
              </span>
              <span className="edit-actions">
                <button className="btn danger" disabled={busy} onClick={removePicked}>Delete</button>
                <button className="btn" disabled={busy} onClick={() => setDeleting(false)}>Keep</button>
              </span>
            </div>
          ) : (
            <button className="btn danger edit-delete" disabled={busy || !picked.size || !ws.status?.library} onClick={() => { setDeleted(null); setDeleting(true); }} title="Added by mistake: remove them completely">
              Delete selected…
            </button>
          )}
          </div>
        </div>
      </div>
      {detail && <SpoolDetail id={detail} onClose={() => setDetail(null)} />}
    </>
  );
}
