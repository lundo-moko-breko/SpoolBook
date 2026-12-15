import { portal } from "./portal";
import { asksWeight } from "../workflow";
import { useDeferredValue, useState } from "react";
import LabelChip from "./LinkLabel";
import SpoolDetail, { UsedUpDialog } from "./SpoolDetail";
import WeighDialog from "./Weigh";
import type { Companion, Feed } from "../types";
import { useWorkshop } from "../workshop";
import Spool from "./Spool";
import QuickCast from "./QuickCast";
import { inHub } from "../api";
import { labelOf, showCode } from "../labels";
import { enclosureNote, exposure, feedActive, feedHeads, feedsOf, feedStorage, headOf, headOfSlot, headsOf, isAt, sharedFeed, slotActive, wiringLabel, pausedBy, switchManual, slotLabel, storageLabel, loadSpool, spoolColor, spoolNo, trackUntracked, unloadSpool, whereIs, type SpoolRec } from "../spools";
import CloseX from "./CloseX";

/** Touch screens open with a tap; mice with a double-click. */
const touch = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

export const left = (s: SpoolRec) =>
  s.record.remaining_g !== undefined ? `${Math.round(s.record.remaining_g)} g left` : s.record.opened ? "not weighed" : "full";

/** Small row of a printer's slots for its card: one dot per slot, in slot order, empty ones as rings. */
export function LoadedStrip(props: { companion: string }) {
  const ws = useWorkshop();
  const c = ws.companions.find((x) => x.record.id === props.companion)?.record;
  const loaded = ws.spools.filter((s) => s.record.location?.companion === props.companion && !s.record.emptied);
  if (!c || !loaded.length) return null;
  const feeds = feedsOf(c);
  return (
    <span className="spool-row">
      {feeds.map((f) => (
        <span key={f.id} className="spool-row-feed" title={f.name}>
          {Array.from({ length: f.slots }, (_, i) => {
            const s = loaded.find((x) => isAt(x.record, c, f.id, i + 1));
            const col = s && spoolColor(ws.stash, s.record);
            return s && col
              ? <Spool key={i} color={col} size={22} title={`${f.slots > 1 ? `Slot ${i + 1}: ` : ""}${col.name}`} />
              : <span key={i} className="spool-empty-dot" title={`Slot ${i + 1}: empty`} />;
          })}
        </span>
      ))}
    </span>
  );
}

/** What's loaded in each filament slot of a printer, with load, unload and used up. */
export default function LoadedSpools(props: { companion: Companion }) {
  const c = props.companion;
  const ws = useWorkshop();
  const [picking, setPicking] = useState<{ feed: Feed; slot: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [usingUp, setUsingUp] = useState<SpoolRec | null>(null);
  const [weighId, setWeighId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const feeds = feedsOf(c);
  const stored = ws.companions.find((x) => x.record.id === c.id);
  /** The spool's QR label code, else its number. */
  const codeOf = (s: SpoolRec) => {
    const l = labelOf(ws.labels, { kind: "spool", id: s.record.id });
    return l ? showCode(l.record.id) : `#${spoolNo(s.record)}`;
  };
  const inSlot = (feed: string, slot: number) => ws.spools.find((s) => !s.record.emptied && isAt(s.record, c, feed, slot));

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

  const feedCard = (f: Feed) => {
    const shared = sharedFeed(f);
    return (
        <div key={f.id} className={`feed ${shared ? "shared" : ""} ${feedActive(c, f) ? "" : "paused"}`}>
          <div className="feed-head">
            <strong>{f.name}</strong>{" "}
            <span className="muted small">
              · {f.slots === 1 ? "1 slot" : `${f.slots} slots`}
              {shared ? ` · feeds nozzles ${feedHeads(f).join(" and ")}, ${wiringLabel(f)}` : ""} · {storageLabel(feedStorage(f)).toLowerCase()}
            </span>
            {f.manual && <span className="tag">Switched by hand</span>}
            {f.manual && stored && (
              <button className="btn small-btn" disabled={busy} onClick={() => run(() => switchManual(stored, f, !feedActive(c, f)))}>
                {feedActive(c, f) ? "Switch back" : "Switch to this"}
              </button>
            )}
            {f.manual && feedActive(c, f) && <span className="small in-use">In use</span>}
            {pausedBy(c, f) && <span className="small muted">{pausedBy(c, f)}</span>}
          </div>
          <div className="slots">
            {Array.from({ length: f.slots }, (_, i) => {
              const slot = i + 1;
              const s = inSlot(f.id, slot);
              const r = s ? ws.reagentById.get(s.record.reagent_id)?.reagent : undefined;
              const note = s ? exposure(s.record, r, ws.companions, ws.places) : null;
              const encl = s ? enclosureNote(r, c, ws.catalog) : null;
              return (
                <div key={slot} className={`slot ${s ? "" : "empty"} ${shared && !slotActive(c, f, slot) ? "paused" : ""}`}>
                  {f.slots > 1 && <div className="slot-no">{slot}</div>}
                  {shared && <div className="slot-nozzle">→ Nozzle {headOfSlot(f, slot)}</div>}
                  <div className="slot-label"><LabelChip target={{ kind: "slot", id: c.id, feed: f.id, slot }} compact /></div>
                  {s ? (
                    <>
                      <button
                        className="slot-open"
                        onClick={() => touch() && setDetail(s.record.id)}
                        onDoubleClick={() => setDetail(s.record.id)}
                        title={`${r ? `${r.brand} ${r.name} ` : ""}${s.record.color} · ${codeOf(s)} · ${left(s)}\n${touch() ? "Tap" : "Double-click"} to open this spool`}
                      >
                        <Spool color={spoolColor(ws.stash, s.record)} size={56} traits={r?.traits} />
                        <span className="slot-code">{codeOf(s)}</span>
                      </button>
                      <button className="slot-name linkish" onClick={() => setDetail(s.record.id)} title="Details, notes and edits">{s.record.color}</button>
                      <div className="small muted">{r ? `${r.brand} ${r.name}` : s.record.reagent_id}</div>
                      <div className="small muted">{left(s)}</div>
                      {note && (
                        <div className="exposure small" title={note}>
                          💧 {note.split(".")[0]}
                        </div>
                      )}
                      {encl && (
                        <div className="exposure small" title={encl}>
                          🔥 {encl}
                        </div>
                      )}
                      <div className="slot-actions">
                        <button className="btn" disabled={busy} onClick={() => setPicking({ feed: f, slot })}>Swap</button>
                        <button className="btn" disabled={busy} onClick={() => run(() => unloadSpool(s)).then(() => asksWeight(ws.workflow, "stored") && setWeighId(s.record.id))}>Unload</button>
                        <button className="btn" disabled={busy} onClick={() => setUsingUp(s)} title="Ran out: mark it used up">Used up…</button>
                      </div>
                    </>
                  ) : (
                    <>
                      <button className="slot-open" disabled={busy || !ws.status?.library} onClick={() => touch() && setPicking({ feed: f, slot })} onDoubleClick={() => setPicking({ feed: f, slot })} title="Empty: double-click to load a spool">
                        <div className="slot-ring" />
                      </button>
                      <div className="small muted">Empty</div>
                      <div className="slot-actions">
                        <button className="btn" disabled={busy || !ws.status?.library} onClick={() => setPicking({ feed: f, slot })}>Load…</button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
    );
  };

  return (
    <div className="card loaded-card">
      <h3>Loaded</h3>
      {!inHub && <QuickCast printer={c} />}
      {detail && <SpoolDetail id={detail} onClose={() => setDetail(null)} />}
      {usingUp && <UsedUpDialog spool={usingUp} onClose={() => setUsingUp(null)} />}
      {weighId && ws.spools.some((x) => x.record.id === weighId) && (
        <WeighDialog spool={ws.spools.find((x) => x.record.id === weighId)!} step="stored" skippable onClose={() => setWeighId(null)} />
      )}
      {Array.from({ length: headsOf(c) }, (_, h) => h + 1).map((head) => (
        <div key={head} className={headsOf(c) > 1 ? "nozzle-group" : ""}>
          {headsOf(c) > 1 && <div className="nozzle-head">Nozzle {head}</div>}
          {feeds.filter((f) => !sharedFeed(f) && headOf(f) === head).map((f) => feedCard(f))}
        </div>
      ))}
      {feeds.some(sharedFeed) && (
        <div className="nozzle-group shared">
          <div className="nozzle-head">Boxes that feed more than one nozzle</div>
          {feeds.filter(sharedFeed).map((f) => feedCard(f))}
        </div>
      )}
      {feeds.length === 1 && (
        <div className="muted small">Other ways you feed this printer, like a side port or a spool holder, can be added with Edit.</div>
      )}
      {error && <div className="notice error">{error}</div>}
      {picking !== null && (
        <SpoolPicker
          title={`Load ${c.nickname}${slotLabel(c, picking.feed.id, picking.slot) ? `, ${slotLabel(c, picking.feed.id, picking.slot)}` : ""}`}
          exclude={inSlot(picking.feed.id, picking.slot)?.record.id}
          onClose={() => setPicking(null)}
          onPick={(s) => {
            const at = picking;
            setPicking(null);
            run(() => loadSpool(ws.spools, ws.places, s, c, at.feed.id, at.slot));
          }}
        />
      )}
    </div>
  );
}

/** Pick one of your spools: shelf first, then ones loaded elsewhere. */
function SpoolPicker(props: { title: string; exclude?: string; onClose: () => void; onPick: (s: SpoolRec) => void }) {
  const ws = useWorkshop();
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query).toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const rows = ws.spools
    .filter((s) => !s.record.emptied && s.record.id !== props.exclude)
    .map((s) => {
      const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
      return { s, r, text: `${r?.brand ?? ""} ${r?.name ?? s.record.reagent_id} ${s.record.color}` };
    })
    .filter((x) => words.every((w) => x.text.toLowerCase().includes(w)))
    .sort((a, b) => Number(!!a.s.record.location?.companion) - Number(!!b.s.record.location?.companion) || a.text.localeCompare(b.text));
  const untracked = ws.stash.reduce((n, f) => n + f.record.colors.reduce((m, c) => m + (c.spools || 0), 0), 0);
  const [tracking, setTracking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trackAll = async () => {
    setTracking(true);
    setError(null);
    try {
      for (const f of ws.stash) await trackUntracked(ws.spools, f, ws.reagentById.get(f.record.reagent_id));
      await ws.reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setTracking(false);
    }
  };
  const where = (s: SpoolRec) => {
    const w = whereIs(s.record, ws.companions, ws.places);
    return `${s.record.opened ? "open" : "sealed"}, ${w.charAt(0).toLowerCase()}${w.slice(1)}${s.record.location?.companion ? " (moves here)" : ""}`;
  };
  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>{props.title}</h2>
        <input className="search wide-input" autoFocus placeholder="e.g. PETG black" value={query} onChange={(e) => setQuery(e.target.value)} />
        {untracked > 0 && (
          <div className="notice small">
            {untracked} of your spools were added before SpoolBook kept each spool on its own, so they can't be loaded yet.{" "}
            <button className="linkish" disabled={tracking} onClick={trackAll}>
              {tracking ? "Tracking…" : "Track them all now"}
            </button>
          </div>
        )}
        {error && <div className="notice error">{error}</div>}
        <div className="pick-list">
          {rows.map(({ s, r, text }) => (
            <button key={s.record.id} className="pick-row spool-pick" onClick={() => props.onPick(s)}>
              <Spool color={spoolColor(ws.stash, s.record)} size={30} traits={r?.traits} />
              <span>
                <strong>{text}</strong> <span className="muted">#{spoolNo(s.record)}</span>
                <span className="muted small" style={{ display: "block" }}>
                  {where(s)} · {left(s)}
                </span>
              </span>
            </button>
          ))}
          {rows.length === 0 && (
            <div className="empty">
              {ws.spools.length === 0
                ? "No spools yet. Add filaments under My filaments."
                : "No spool matches."}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={props.onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
