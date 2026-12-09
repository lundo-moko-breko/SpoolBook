import { ChipDump } from "../components/ChipDump";
import { useEffect, useRef, useState } from "react";
import Spool from "../components/Spool";
import { native } from "../native";
import { dryOffer, exposure, loadSpool, saveAll, spoolColor, storeSpool, stored, type SpoolRec } from "../spools";
import { boxSpools, canHold, moveBox, restoreBox, type PlaceRec } from "../boxes";
import { placeName } from "../spools";
import { useWorkshop, type Workshop } from "../workshop";
import { DestSearch, Flow, ScanWindow, SpoolCard, SpoolSearch, type Dest, type Scanned } from "./Flow";
import { journalStep, restoreSpools, snap, spoolLinks, spoolShort, type TrailStep } from "./trail";

/** A destination in words: "Dryer 1", "A1 Combo, AMS Lite slot 2", "the shelf". */
const where = (d: Dest) => (d.target ? `${d.title}${d.sub && d.target.kind === "slot" ? `, ${d.sub}` : ""}` : "the shelf");
import { destOfSpool, resolveScan, spoolsAt, type Found } from "./resolve";

type Step = "what" | "pick" | "where" | "slot" | "feeding" | "confirm" | "moving" | "done";

/** Puts a spool at a destination: the shelf, a place, or a printer slot. */
export async function moveTo(ws: Workshop, s: SpoolRec, d: Dest, dried?: boolean) {
  const t = d.target;
  if (!t) return storeSpool(ws.places, s, null, dried);
  if (t.kind === "place") return storeSpool(ws.places, s, t.id, dried);
  const c = ws.companions.find((x) => x.record.id === t.id);
  if (!c) throw new Error("That printer is gone.");
  return loadSpool(ws.spools, ws.places, s, c.record, t.feed ?? "", t.slot ?? 1, dried);
}

/**
 * Move, guided: scan (or search) what's moving, scan (or search) where it
 * goes, see the move, then Move or Cancel. A location scanned first shows
 * what's in it, to pick from.
 */
export default function MoveTool(props: {
  onClose: () => void;
  /** Already know what's moving (from a scan in Look up): start at "where". */
  start?: SpoolRec[];
  /** Already know where it goes (Load filament into a scanned slot): ask only what. */
  to?: Dest;
  /** From Scan: hand the finished move back (for its trail) instead of showing Moved here. */
  onDone?: (step: TrailStep) => void;
}) {
  const ws = useWorkshop();
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const nat = native();
  const [step, setStep] = useState<Step>(props.start?.length ? "where" : "what");
  const [moving, setMoving] = useState<SpoolRec[]>(props.start ?? []);
  const [among, setAmong] = useState<{ title: string; spools: SpoolRec[] } | null>(null);
  const [dest, setDest] = useState<Dest | null>(null);
  const [slots, setSlots] = useState<Dest[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [dump, setDump] = useState("");
  const [last, setLast] = useState<TrailStep | null>(null);
  const [undone, setUndone] = useState(false);
  /** "Mark dried today", asked when a spool leaves a dryer or other drying storage. null = not asked. */
  const [dried, setDried] = useState<boolean | null>(null);
  /** Moving a whole box (a place) with what's in it, instead of spools. */
  const [box, setBox] = useState<PlaceRec | null>(null);
  /** The place scanned as "what", so its box can be moved itself. */
  const [scannedPlace, setScannedPlace] = useState<PlaceRec | null>(null);
  /** Docking a box into a slot: the spool of it that feeds. */
  const [feeding, setFeeding] = useState<SpoolRec | null>(null);
  const scans = useRef(0);
  // Both known (a spool scanned right after the place it goes): straight to the move.
  const autoDest = useRef(false);
  useEffect(() => {
    if (autoDest.current || !props.start?.length || !props.to) return;
    autoDest.current = true;
    chooseDest(props.to);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const fresh = (s: SpoolRec) => wsRef.current.spools.find((x) => x.record.id === s.record.id) ?? s;

  const addSpools = (list: SpoolRec[]) => {
    setMoving((m) => [...m, ...list.filter((s) => !m.some((x) => x.record.id === s.record.id))]);
    setAmong(null);
    setMessage(null);
    setStep("where");
    if (props.to) chooseDest(props.to);
  };

  // ---- what's moving ----
  const onWhat = (s: Scanned) => {
    scans.current++;
    const f: Found = resolveScan(wsRef.current, s);
    if (f.kind === "none") {
      setDump(f.dump ?? "");
      setMessage(f.message);
      return setStep("what");
    }
    if (f.kind === "spools") {
      if (f.spools.length === 1) return addSpools(f.spools);
      setAmong({ title: `You have ${f.spools.length} spools of ${f.why}. Which one?`, spools: f.spools });
      return setStep("pick");
    }
    // A place, slot or printer: show what's in it (and, for a place, offer to move the place itself).
    const place = f.kind === "dest" && f.dest.target?.kind === "place" ? wsRef.current.places.find((p) => p.record.id === f.dest.target!.id) ?? null : null;
    setScannedPlace(place);
    if (place) {
      setAmong({ title: f.spools.length ? `In ${place.record.name}:` : `Nothing loose in ${place.record.name}.`, spools: f.spools });
      return setStep("pick");
    }
    const where = f.kind === "dest" ? `${f.dest.title}${f.dest.sub && f.dest.sub !== "Location" ? `, ${f.dest.sub}` : ""}` : (wsRef.current.companions.find((c) => c.record.id === f.id)?.record.nickname ?? "that printer");
    if (!f.spools.length) {
      setMessage(`Nothing is in ${where}. Scan the spool you're moving instead.`);
      return setStep("what");
    }
    if (f.spools.length === 1) {
      setAmong({ title: `In ${where}:`, spools: f.spools });
      return setStep("pick");
    }
    setAmong({ title: `${f.spools.length} spools in ${where}. Which ones are moving?`, spools: f.spools });
    setStep("pick");
  };

  // ---- where it goes ----
  const onWhere = (s: Scanned) => {
    scans.current++;
    const f = resolveScan(wsRef.current, s);
    if (f.kind === "none") return (setDump(f.dump ?? ""), setMessage(f.message));
    if (f.kind === "spools") return setMessage("That's a spool. Scan where it's going: a location, a dry box or a printer slot.");
    if (f.kind === "printer") {
      if (f.dests.length === 1) return chooseDest(f.dests[0]);
      setSlots(f.dests);
      return setStep("slot");
    }
    chooseDest(f.dest);
  };
  const chooseDest = (d: Dest) => {
    setMessage(null);
    if (box) {
      const w = wsRef.current;
      if (!canHold(w, box.record.id, d.target)) return setMessage(`${box.record.name} can't go inside itself or something that's in it.`);
      setDest(d);
      setDried(null);
      setFeeding(null);
      if (d.target?.kind === "slot") {
        const inside = boxSpools(w, box.record.id);
        if (inside.length > 1) return setStep("feeding");
        setFeeding(inside[0] ?? null);
      }
      return setStep("confirm");
    }
    if (d.target?.kind === "slot" && moving.length > 1) {
      return setMessage("A printer slot holds one spool. Move one spool at a time into a slot.");
    }
    setDest(d);
    const w = wsRef.current;
    // On when it's leaving a dryer, offered (off) when leaving something that can dry, else not asked.
    const offers = moving.map((s) => dryOffer(fresh(s).record, w.companions, w.places));
    setDried(offers.includes("on") ? true : offers.includes("off") ? false : null);
    setStep("confirm");
  };

  const go = async () => {
    if (!dest) return;
    setStep("moving");
    setMessage(null);
    const w = wsRef.current;
    if (box) {
      try {
        const place = { ...(w.places.find((p) => p.record.id === box.record.id)?.record ?? box.record) };
        const spools = boxSpools(w, box.record.id).map((s) => ({ id: s.record.id, location: s.record.location }));
        await moveBox(w, w.places.find((p) => p.record.id === box.record.id) ?? box, dest.target, feeding ?? undefined);
        await w.reload();
        const text = dest.target?.kind === "slot" ? `${box.record.name} docked at ${where(dest)}` : `${box.record.name} moved to ${where(dest)}`;
        const st = await journalStep(text, [{ text, links: {} }], async (now) => {
          await restoreBox(now, place, spools);
        });
        nat?.haptic("success").catch(() => {});
        if (props.onDone) return props.onDone(st);
        setLast(st);
        setUndone(false);
        setStep("done");
      } catch (e) {
        await w.reload();
        setMessage(`The move stopped: ${String(e).replace(/^Error: /, "")}`);
        setStep("confirm");
      }
      return;
    }
    // Whatever is in the slot now goes back to the shelf: Undo puts that back too.
    const bumped = dest.target?.kind === "slot" ? spoolsAt(w, dest.target).filter((s) => !moving.some((m) => m.record.id === s.record.id)) : [];
    const was = snap([...moving.map(fresh), ...bumped]);
    const froms = moving.map((s) => destOfSpool(w, fresh(s)));
    try {
      const t = dest.target;
      if (t?.kind === "slot") {
        // Into a printer: one at a time, since each can bump what's loaded.
        for (const s of moving) {
          await moveTo(wsRef.current, fresh(s), dest, dried ?? undefined);
          await wsRef.current.reload();
        }
      } else {
        // To a place or the shelf: every spool in one save, then one reload.
        await saveAll(moving.map((s) => stored(w.places, fresh(s), t ? t.id : null, dried ?? undefined)));
        await wsRef.current.reload();
      }
      const said = (s: SpoolRec, i: number) => `${spoolShort(w, s)} moved from ${where(froms[i])} to ${where(dest)}${dried ? ", marked dried" : ""}`;
      const entries = moving.map((s, i) => ({ text: said(fresh(s), i), links: spoolLinks(fresh(s).record) }));
      const text = moving.length === 1 ? entries[0].text : `${moving.length} spools moved to ${where(dest)}${dried ? ", marked dried" : ""}`;
      const st = await journalStep(text, entries, (now) => restoreSpools(now, was));
      nat?.haptic("success").catch(() => {});
      if (props.onDone) return props.onDone(st);
      setLast(st);
      setUndone(false);
      setStep("done");
    } catch (e) {
      await w.reload();
      setMessage(`The move stopped: ${String(e).replace(/^Error: /, "")}`);
      setStep("confirm");
    }
  };

  const undo = async () => {
    if (!last?.undo) return;
    await last.undo(wsRef.current);
    await wsRef.current.reload();
    setUndone(true);
  };

  const restart = () => {
    setBox(null);
    setScannedPlace(null);
    setFeeding(null);
    setMoving([]);
    setDest(null);
    setAmong(null);
    setMessage(null);
    setStep("what");
  };

  const title = "Move";
  const boxCard = box && (
    <div className="flow-card">
      <span className="flow-dest-icon">▤</span>
      <div className="flow-card-text">
        <b>{box.record.name}</b>
        <span className="small muted">{placeName(ws.places, box.record.id, ws.companions)} · {(() => { const n = boxSpools(ws, box.record.id).length; return `${n} spool${n === 1 ? "" : "s"} in it`; })()}</span>
      </div>
    </div>
  );
  const list = box ? boxCard : moving.length > 0 && (
    <div className="flow-list">
      {moving.map((s) => (
        <div key={s.record.id} className="flow-row static">
          <SpoolCard ws={ws} s={fresh(s).record} />
          {step === "where" && (
            <button className="btn small-btn" onClick={() => setMoving((m) => m.filter((x) => x.record.id !== s.record.id))} aria-label="Remove">✕</button>
          )}
        </div>
      ))}
    </div>
  );

  if (step === "what" || (step === "where" && !moving.length && !box)) {
    return (
      <Flow title={title} step={moving.length ? "Scan another spool" : props.to ? `What goes into ${props.to.title}${props.to.sub && props.to.sub !== "Location" ? `, ${props.to.sub}` : ""}?` : "What's moving?"}
        onClose={props.onClose}
        footer={moving.length > 0 ? <button className="btn big wide" onClick={() => setStep("where")}>Back</button> : props.onDone && props.to ? <button className="btn big wide" onClick={props.onClose}>Done here</button> : undefined}
      >
        {message && <div className="notice">{message}</div>}
        {message && dump && <ChipDump text={dump} />}
        <ScanWindow
          key={`what-${scans.current}`}
          prompt="Scan the spool's label, chip or barcode. Or scan a location or slot to see what's in it."
          onScan={onWhat}
          search={(q) => <SpoolSearch ws={ws} q={q} onPick={(s) => addSpools([s])} />}
          searchLabel="Search my spools"
        />
      </Flow>
    );
  }

  if (step === "pick" && among) {
    return (
      <Flow title={title} step="Which spool?" onClose={props.onClose} footer={<button className="btn big wide" onClick={() => setStep("what")}>Scan something else</button>}>
        <p>{among.title}</p>
        {among.spools.length > 0 && <PickMany spools={among.spools} ws={ws} onDone={addSpools} />}
        {scannedPlace && (
          <button className="btn big wide" onClick={() => { setBox(scannedPlace); setMoving([]); setStep("where"); }}>
            Move {scannedPlace.record.name} itself{(() => { const n = boxSpools(ws, scannedPlace.record.id).length; return n ? `, with ${n === 1 ? "its spool" : `its ${n} spools`}` : ""; })()}
          </button>
        )}
      </Flow>
    );
  }

  if (step === "where") {
    return (
      <Flow title={title} step="Where is it going?" onClose={props.onClose} footer={!box && <button className="btn big wide" onClick={() => { setMessage(null); setStep("what"); }}>+ Also move another spool</button>}>
        {list}
        {message && <div className="notice">{message}</div>}
        {message && dump && <ChipDump text={dump} />}
        <ScanWindow
          key={`where-${scans.current}`}
          prompt={box ? "Scan where it's going: a room, a shelf, or a printer slot to feed from it." : "Scan the label on the shelf, dry box, printer or slot it's going to."}
          chip={false}
          onScan={onWhere}
          search={(q) => <DestSearch ws={ws} q={q} onPick={chooseDest} noPrinters={moving.length > 1} exclude={box ? box.record.id : undefined} />}
          searchLabel="Search locations and printers"
        />
      </Flow>
    );
  }

  if (step === "slot") {
    return (
      <Flow title={title} step="Which slot?" onClose={props.onClose} footer={<button className="btn big wide" onClick={() => setStep("where")}>Back</button>}>
        {list}
        <div className="flow-list">
          {slots.map((d, i) => {
            const there = d.target ? spoolsAt(ws, d.target)[0] : undefined;
            return (
              <button key={i} className="flow-row" onClick={() => chooseDest(d)}>
                <div className="flow-card">
                  <span className="flow-dest-icon">⎔</span>
                  <div className="flow-card-text">
                    <b>{d.sub}</b>
                    <span className="small muted">{there ? `Has ${nameOf(ws, there)}` : "Empty"}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </Flow>
    );
  }

  if (step === "feeding" && box) {
    return (
      <Flow title={title} step="Which spool feeds the printer?" onClose={props.onClose} footer={<button className="btn big wide" onClick={() => setStep("where")}>Back</button>}>
        {boxCard}
        <div className="flow-list">
          {boxSpools(ws, box.record.id).map((s) => (
            <button key={s.record.id} className="flow-row" onClick={() => { setFeeding(s); setStep("confirm"); }}>
              <SpoolCard ws={ws} s={s.record} />
            </button>
          ))}
        </div>
      </Flow>
    );
  }

  if ((step === "confirm" || step === "moving") && dest && box) {
    const busy = step === "moving";
    return (
      <Flow
        title={title}
        step="Check the move"
        onClose={props.onClose}
        footer={
          <div className="flow-foot-row">
            <button className="btn big" disabled={busy} onClick={restart}>Cancel</button>
            <button className="btn primary big" disabled={busy} onClick={go}>{busy ? "Moving…" : dest.target?.kind === "slot" ? "Dock it" : "Move"}</button>
          </div>
        }
      >
        {message && <div className="notice error">{message}</div>}
        {message && dump && <ChipDump text={dump} />}
        <BoxPicture ws={ws} box={box} dest={dest} feeding={feeding} />
        {!busy && <button className="linkish small" onClick={() => setStep("where")}>Change where it's going</button>}
      </Flow>
    );
  }

  if ((step === "confirm" || step === "moving") && dest) {
    const busy = step === "moving";
    const bumped = dest.target?.kind === "slot" ? spoolsAt(ws, dest.target).filter((s) => !moving.some((m) => m.record.id === s.record.id)) : [];
    return (
      <Flow
        title={title}
        step="Check the move"
        onClose={props.onClose}
        footer={
          <div className="flow-foot-row">
            <button className="btn big" disabled={busy} onClick={restart}>Cancel</button>
            <button className="btn primary big" disabled={busy} onClick={go}>{busy ? "Moving…" : "Move"}</button>
          </div>
        }
      >
        {message && <div className="notice error">{message}</div>}
        {message && dump && <ChipDump text={dump} />}
        <MovePicture ws={ws} spools={moving.map(fresh)} dest={dest} />
        {dried !== null && (
          <label className="flow-option on flow-option-head">
            <input type="checkbox" checked={dried} disabled={busy} onChange={(e) => setDried(e.target.checked)} />
            <span>
              <b>Mark dried today</b>
              <span className="small muted">{dried ? "It counts as freshly dried, as of now." : "Tick it if it ran a drying cycle. Otherwise the last dried date stays."}</span>
            </span>
          </label>
        )}
        {dest.target?.kind === "slot" && !dried && moving.map((m) => {
          const s = fresh(m).record;
          const note = exposure(s, ws.reagentById.get(s.reagent_id)?.reagent, ws.companions, ws.places);
          return note ? <div key={s.id} className="notice">Dry it first? {note}</div> : null;
        })}
        {bumped.length > 0 && <div className="notice">{nameOf(ws, bumped[0])} is in that slot now. It goes back on the shelf.</div>}
        {!busy && <button className="linkish small" onClick={() => setStep("where")}>Change where it's going</button>}
      </Flow>
    );
  }

  // done
  return (
    <Flow
      title={title}
      step={undone ? "Undone" : "Moved"}
      onClose={props.onClose}
      footer={
        <>
          <button className="btn primary big wide" onClick={restart}>Move another</button>
          <button className="btn big wide" onClick={props.onClose}>Done</button>
        </>
      }
    >
      <div className="flow-done">{undone ? "↶ Put back where it was" : box && dest?.target?.kind === "slot" ? `✓ Docked at ${dest.title}${dest.sub ? `, ${dest.sub}` : ""}` : `✓ Moved to ${dest?.title ?? "the shelf"}${dest?.sub && dest.sub !== "Location" && dest.sub !== "No particular place" ? `, ${dest.sub}` : ""}`}</div>
      {list}
      {!undone && <button className="btn big" onClick={undo}>Undo</button>}
    </Flow>
  );
}

const nameOf = (ws: Workshop, s: SpoolRec) => {
  const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
  const no = s.record.id.match(/-(\d+)$/)?.[1];
  return `${r ? `${r.brand} ${r.name}` : s.record.reagent_id} ${s.record.color}${no ? ` #${no}` : ""}`;
};

/** From → to, as a picture: the spools, an arrow, where they're going. */
function MovePicture(props: { ws: Workshop; spools: SpoolRec[]; dest: Dest }) {
  const { ws, spools, dest } = props;
  const from = destOfSpool(ws, spools[0]);
  const sameFrom = spools.every((s) => destOfSpool(ws, s).title === from.title && destOfSpool(ws, s).sub === from.sub);
  const icon = (d: Dest) => (d.target?.kind === "slot" ? "⎔" : d.target ? "▤" : "▭");
  return (
    <div className="move-pic">
      <div className="move-spools">
        {spools.slice(0, 6).map((s) => {
          const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
          return <Spool key={s.record.id} color={spoolColor(ws.stash, s.record)} size={spools.length > 1 ? 44 : 72} traits={r?.traits} />;
        })}
        {spools.length > 6 && <span className="muted">+{spools.length - 6}</span>}
      </div>
      <div className="move-what">{spools.length === 1 ? nameOf(ws, spools[0]) : `${spools.length} spools`}</div>
      <div className="move-path">
        <div className="move-end">
          <span className="move-icon">{sameFrom ? icon(from) : "…"}</span>
          <b>{sameFrom ? from.title : "Different locations"}</b>
          {sameFrom && from.target?.kind === "slot" && <span className="small muted">{from.sub}</span>}
        </div>
        <div className="move-arrow" aria-hidden>➜</div>
        <div className="move-end to">
          <span className="move-icon">{icon(dest)}</span>
          <b>{dest.title}</b>
          {dest.target?.kind === "slot" && <span className="small muted">{dest.sub}</span>}
        </div>
      </div>
    </div>
  );
}

/** Tick the spools that are moving (one tap when there's just one). */
function PickMany(props: { ws: Workshop; spools: SpoolRec[]; onDone: (s: SpoolRec[]) => void }) {
  const [on, setOn] = useState<Set<string>>(new Set());
  if (props.spools.length === 1) {
    return (
      <button className="flow-row" onClick={() => props.onDone(props.spools)}>
        <SpoolCard ws={props.ws} s={props.spools[0].record} note={<span className="btn small-btn primary">Move this one</span>} />
      </button>
    );
  }
  const picked = props.spools.filter((s) => on.has(s.record.id));
  return (
    <>
      <div className="flow-list">
        {props.spools.map((s) => (
          <label key={s.record.id} className={`flow-row ${on.has(s.record.id) ? "on" : ""}`}>
            <input
              type="checkbox"
              checked={on.has(s.record.id)}
              onChange={(e) => {
                const n = new Set(on);
                if (e.target.checked) n.add(s.record.id);
                else n.delete(s.record.id);
                setOn(n);
              }}
            />
            <SpoolCard ws={props.ws} s={s.record} />
          </label>
        ))}
      </div>
      <button className="btn primary big wide" disabled={!picked.length} onClick={() => props.onDone(picked)}>
        {picked.length ? `Move ${picked.length}` : "Tick the ones that are moving"}
      </button>
    </>
  );
}

/** A box moving: the box, an arrow, where it's going, and which spool feeds when it docks. */
function BoxPicture(props: { ws: Workshop; box: PlaceRec; dest: Dest; feeding: SpoolRec | null }) {
  const { ws, box, dest, feeding } = props;
  const n = boxSpools(ws, box.record.id).length;
  const from = box.record.docked ? "Docked" : box.record.in ? ws.places.find((p) => p.record.id === box.record.in)?.record.name ?? "Shelf" : "Shelf";
  return (
    <div className="move-pic">
      <div className="move-icon" style={{ fontSize: 44 }}>▤</div>
      <div className="move-what">{box.record.name}{n ? ` with ${n} spool${n === 1 ? "" : "s"}` : ""}</div>
      <div className="move-path">
        <div className="move-end"><b>{from}</b></div>
        <div className="move-arrow" aria-hidden>➜</div>
        <div className="move-end to">
          <b>{dest.title}</b>
          {dest.target?.kind === "slot" && <span className="small muted">{dest.sub}</span>}
        </div>
      </div>
      {feeding && <div className="small">Feeds from it: <b>{nameOf(ws, feeding)}</b>. It goes back in the box when the box moves on.</div>}
      {dest.target?.kind === "slot" && !feeding && <div className="small muted">The box is empty: it docks, with nothing loaded.</div>}
    </div>
  );
}
