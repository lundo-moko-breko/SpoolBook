import { useMemo, useState } from "react";
import { api } from "../api";
import { placeName } from "../spools";
import type { Companion, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";
import { underMaintenance } from "../tickets";
import { MaintenanceBadge } from "./lore/Tickets";
import PrinterPicture from "./PrinterPicture";
import { portal } from "./portal";
import { isActiveCompanion } from "../places.pure";

const RECENT_KEY = "spoolbook.print.recent";
const INLINE = 4;
function recent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
function remember(id: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recent().filter((x) => x !== id)].slice(0, 20)));
  } catch {
    /* not remembered */
  }
}

/** A star that marks a printer as a favorite, saved on the printer so every device sees it. */
export function FavStar({ rec, onSaved }: { rec: StoredRecord<Companion>; onSaved: () => Promise<void> | void }) {
  const on = !!rec.record.favorite;
  const [busy, setBusy] = useState(false);
  return (
    <span
      role="button"
      tabIndex={0}
      className={`fav-star ${on ? "on" : ""}`}
      aria-label={on ? `Remove ${rec.record.nickname} from favorites` : `Add ${rec.record.nickname} to favorites`}
      title={on ? "Favorite" : "Mark as favorite"}
      aria-pressed={on}
      onClick={async (e) => {
        e.stopPropagation();
        if (busy) return;
        setBusy(true);
        try {
          const record: Companion = { ...rec.record, favorite: !on };
          await api.saveRecord("companion", record, rec.path, rec.version);
          await onSaved();
        } finally {
          setBusy(false);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          (e.currentTarget as HTMLElement).click();
        }
      }}
    >
      {on ? "★" : "☆"}
    </span>
  );
}

function Tile({ rec, on, onPick, star }: { rec: StoredRecord<Companion>; on: boolean; onPick: () => void; star?: boolean }) {
  const ws = useWorkshop();
  const c = rec.record;
  const maint = underMaintenance(c.id, ws.tickets);
  return (
    <button
      className={`printer-tile ${on && !maint ? "on" : ""} ${maint ? "maint" : ""}`}
      aria-pressed={on && !maint}
      disabled={maint}
      title={maint ? "Under Maintenance — resolve its open ticket in Lore › Tickets to print" : undefined}
      onClick={() => { if (!maint) onPick(); }}
    >
      <PrinterPicture c={c} size={52} />
      <span className="printer-tile-text">
        <b>{c.nickname}</b>
        {maint && <MaintenanceBadge />}
        <span className="small muted">{c.model}</span>
      </span>
      {star ? <FavStar rec={rec} onSaved={ws.reload} /> : c.favorite ? <span className="fav-star on" aria-hidden="true">★</span> : null}
    </button>
  );
}

/**
 * Pick the printer for a print: favorites first, then recently used, in one
 * row, and More for a full-screen picker with search, location and
 * favorites filters (for big print farms).
 */
export default function PrinterPick({ value, onPick }: { value: string; onPick: (id: string) => void }) {
  const ws = useWorkshop();
  const [open, setOpen] = useState(false);
  const pick = (id: string) => {
    remember(id);
    onPick(id);
    setOpen(false);
  };
  const ordered = useMemo(() => {
    const r = recent();
    const down = (x: StoredRecord<Companion>) => (underMaintenance(x.record.id, ws.tickets) ? 1 : 0);
    const rank = (x: StoredRecord<Companion>) => (x.record.favorite ? 0 : 1) * 1000 + (r.includes(x.record.id) ? r.indexOf(x.record.id) : 999);
    return ws.companions
      .filter((x) => isActiveCompanion(x.record))
      .sort((a, b) => down(a) - down(b) || rank(a) - rank(b) || a.record.nickname.localeCompare(b.record.nickname));
  }, [ws.companions, ws.tickets]);
  let inline = ordered.slice(0, INLINE);
  const sel = ws.companions.find((x) => x.record.id === value);
  if (sel && !inline.includes(sel)) inline = [sel, ...inline.slice(0, INLINE - 1)];
  return (
    <>
      <div className="printer-pick">
        <div className="printer-tiles">
          {inline.map((x) => (
            <Tile key={x.record.id} rec={x} on={x.record.id === value} onPick={() => pick(x.record.id)} />
          ))}
        </div>
        <button className="btn printer-more" onClick={() => setOpen(true)} title="Pick from all printers, with search, location and favorites">
          <span>All printers</span>
          {ws.companions.length > inline.length && <span className="small muted">{ws.companions.length}</span>}
        </button>
      </div>
      {open && <Picker value={value} onPick={pick} onClose={() => setOpen(false)} list={ordered} />}
    </>
  );
}

function Picker({ value, onPick, onClose, list }: { value: string; onPick: (id: string) => void; onClose: () => void; list: StoredRecord<Companion>[] }) {
  const ws = useWorkshop();
  const [q, setQ] = useState("");
  const [where, setWhere] = useState("");
  const [favs, setFavs] = useState(false);
  const places = [...new Set(ws.companions.map((x) => x.record.in).filter((x): x is string => !!x))].map((id) => ({ id, name: placeName(ws.places, id) })).sort((a, b) => a.name.localeCompare(b.name));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  // Live list (stars change records), in the picker's order.
  const live = list.map((x) => ws.companions.find((y) => y.record.id === x.record.id) ?? x);
  const shown = live.filter((x) => {
    const c = x.record;
    if (favs && !c.favorite) return false;
    if (where && c.in !== where) return false;
    const hay = `${c.nickname} ${c.brand} ${c.model}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  return portal(
    <div className="printer-picker" role="dialog" aria-modal="true" aria-label="Pick a printer" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="printer-picker-head">
        <h2>Pick a printer</h2>
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="printer-picker-filters">
        <input type="search" autoFocus placeholder="Search by name or model…" value={q} onChange={(e) => setQ(e.target.value)} />
        {places.length > 0 && (
          <select aria-label="Location" value={where} onChange={(e) => setWhere(e.target.value)}>
            <option value="">Every location</option>
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <button className={`chip ${favs ? "on" : ""}`} aria-pressed={favs} onClick={() => setFavs(!favs)}>
          ★ Favorites
        </button>
        <span className="small muted">
          {shown.length} of {ws.companions.length}
        </span>
      </div>
      <div className="printer-picker-grid">
        {shown.map((x) => (
          <Tile key={x.record.id} rec={x} on={x.record.id === value} onPick={() => onPick(x.record.id)} star />
        ))}
        {!shown.length && <div className="muted">No printers match. {favs && "Star a printer to make it a favorite."}</div>}
      </div>
    </div>,
  );
}
