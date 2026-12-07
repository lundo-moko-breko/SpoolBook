import { ChipDump } from "../components/ChipDump";
import { useRef, useState } from "react";
import { showCode, labelOf } from "../labels";
import { native } from "../native";
import { driedNow, spoolState, today, updateSpool, useUpSpool, type SpoolRec } from "../spools";
import type { SpoolRecord } from "../types";
import { useWorkshop } from "../workshop";
import { Flow, ScanWindow, SpoolCard, SpoolSearch, type Scanned } from "./Flow";
import { destOf, resolveScan } from "./resolve";
import MoveTool from "./MoveTool";
import type { Dest } from "./Flow";
import { inDryer } from "../spools";
import DesiccantCard from "../components/DesiccantCard";
import { holders, holdersAt } from "../desiccant";
import { boxSpools } from "../boxes";
import type { LabelTarget } from "../types";

export type Mark = "opened" | "dried" | "used";
const MARK: Record<Mark, { title: string; verb: string; done: string }> = {
  opened: { title: "Opened", verb: "Mark opened today", done: "Marked opened" },
  dried: { title: "Dried", verb: "Mark dried today", done: "Marked dried" },
  used: { title: "Used up", verb: "Mark used up", done: "Marked used up" },
};

/**
 * Look up, guided: scan anything to see what it is and where it lives, with
 * Opened, Dried and Used up right there. Started from one of those tiles, it
 * marks each spool you scan, one after another.
 */
export default function FindTool(props: { mark?: Mark; desiccant?: boolean; onClose: () => void }) {
  const ws = useWorkshop();
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const nat = native();
  const [found, setFound] = useState<SpoolRec[] | null>(null);
  const [heading, setHeading] = useState("");
  /** The place, slot or printer that was scanned, for its desiccant. */
  const [at, setAt] = useState<LabelTarget | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [dump, setDump] = useState("");
  const [done, setDone] = useState<{ id: string; mark: Mark; before: SpoolRecord }[]>([]);
  const [busy, setBusy] = useState(false);
  const scans = useRef(0);
  /** Look up's next steps: moving what was found, or loading the scanned slot. */
  const [moveWith, setMoveWith] = useState<{ start?: SpoolRec[]; to?: Dest } | null>(null);
  /** A whole printer was scanned: its id, for Monitor and Info. */
  const [printer, setPrinter] = useState<string | null>(null);
  const title = props.mark ? MARK[props.mark].title : props.desiccant ? "Desiccant" : "Look up";

  const onScan = (s: Scanned) => {
    scans.current++;
    setMessage(null);
    const f = resolveScan(wsRef.current, s);
    if (f.kind === "none") return (setDump(f.dump ?? ""), setMessage(f.message));
    if (f.kind === "spools") {
      if (props.desiccant) return setMessage("That's a spool. Scan the dry box, place or printer the desiccant is in.");
      setAt(null);
      setPrinter(null);
      setHeading(f.spools.length > 1 ? `You have ${f.spools.length} spools of ${f.why}.` : "");
      return setFound(f.spools);
    }
    const where = f.kind === "dest" ? f.dest.title + (f.dest.sub && f.dest.sub !== "Location" ? `, ${f.dest.sub}` : "") : (ws.companions.find((c) => c.record.id === f.id)?.record.nickname ?? "");
    const t: LabelTarget | null = f.kind === "dest" ? f.dest.target : { kind: "companion", id: f.id };
    if (props.desiccant && !holdersAt(wsRef.current, t).length) return setMessage(`${where} isn't set up as holding desiccant. Turn it on where you edit it (Locations, or the printer's feeds).`);
    setAt(t);
    setPrinter(f.kind === "printer" ? f.id : null);
    setHeading(props.desiccant ? where : f.spools.length ? `In ${where}:` : `${where} is empty.`);
    setFound(f.spools);
  };

  const mark = async (s: SpoolRec, m: Mark) => {
    setBusy(true);
    try {
      const before = { ...s.record };
      if (m === "used") await useUpSpool(s);
      else if (m === "opened") await updateSpool(s, { opened: today() });
      else await updateSpool(s, driedNow());
      await wsRef.current.reload();
      setDone((d) => [...d, { id: s.record.id, mark: m, before }]);
      nat?.haptic("success").catch(() => {});
      if (props.mark) setFound(null);
    } catch (e) {
      setMessage(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const undo = async (i: number) => {
    const d = done[i];
    const s = wsRef.current.spools.find((x) => x.record.id === d.id);
    if (!s) return;
    const keys: (keyof SpoolRecord)[] = ["opened", "dried", "dried_at", "emptied", "remaining_g", "location", "notes"];
    const patch: Partial<SpoolRecord> = {};
    const drop: (keyof SpoolRecord)[] = [];
    for (const k of keys) {
      if (d.before[k] === undefined) drop.push(k);
      else (patch as Record<string, unknown>)[k] = d.before[k];
    }
    await updateSpool(s, patch, drop);
    await wsRef.current.reload();
    setDone((x) => x.filter((_, j) => j !== i));
  };

  const fresh = (s: SpoolRec) => ws.spools.find((x) => x.record.id === s.record.id) ?? s;
  const log = done.length > 0 && (
    <div className="flow-log">
      <div className="small muted">Done this time</div>
      {done.map((d, i) => {
        const s = ws.spools.find((x) => x.record.id === d.id);
        return s ? (
          <div key={i} className="flow-row static">
            <SpoolCard ws={ws} s={s.record} note={<span className="small">✓ {MARK[d.mark].done}</span>} />
            <button className="btn small-btn" onClick={() => undo(i)}>Undo</button>
          </div>
        ) : null;
      })}
    </div>
  );

  if (moveWith) return <MoveTool start={moveWith.start} to={moveWith.to} onClose={props.onClose} />;

  // What you'd most likely do next with what was scanned, first and biggest (Look up only).
  const look = !props.mark && !props.desiccant;
  const slotDest = look && at?.kind === "slot" ? destOf(ws, at) : null;
  const pc = printer ? ws.companions.find((c) => c.record.id === printer)?.record : undefined;
  const one = found?.length === 1 ? fresh(found[0]) : null;
  const next = look && found && (
    <div className="smart-actions">
      {one && !one.record.emptied && inDryer(one.record, ws.places) && (
        <button className="btn primary big wide" onClick={() => setMoveWith({ start: [one] })}>Done drying? Move it</button>
      )}
      {slotDest && <button className={`btn big wide ${found.length ? "" : "primary"}`} onClick={() => setMoveWith({ to: slotDest })}>{found.length ? "Load a different spool" : "Load filament"}</button>}
      {pc && (
        <div className="smart-row">
          {pc.scrying && <button className="btn primary big" onClick={() => ws.go("monitor", pc.id)}>Monitor</button>}
          <button className="btn big" onClick={() => ws.go("my-printers", pc.id)}>Printer info</button>
        </div>
      )}
      {one && !one.record.emptied && !inDryer(one.record, ws.places) && <button className="btn big wide" onClick={() => setMoveWith({ start: [one] })}>Move it</button>}
      {found.length > 1 && !slotDest && !pc && <button className="btn big wide" onClick={() => setMoveWith({ start: found.map(fresh) })}>Move some of these</button>}
    </div>
  );

  if (found) {
    return (
      <Flow
        title={title}
        step={found.length === 1 ? "Found it" : heading || "Found"}
        onClose={props.onClose}
        footer={<button className="btn primary big wide" onClick={() => { setFound(null); setAt(null); }}>Scan another</button>}
      >
        {message && <div className="notice error">{message}</div>}
        {message && dump && <ChipDump text={dump} />}
        {found.length === 1 && heading && <p>{heading}</p>}
        {next}
        {holdersAt(ws, at).map((h) => <DesiccantCard key={h.key} h={h} onSaved={() => wsRef.current.reload()} />)}
        {!props.desiccant && at?.kind === "place" && ws.places.some((p) => p.record.in === at.id) && (
          <div className="small">Also inside: {ws.places.filter((p) => p.record.in === at.id).map((p) => `${p.record.name}${boxSpools(ws, p.record.id).length ? ` (${boxSpools(ws, p.record.id).length} spools)` : ""}`).join(", ")}</div>
        )}
        {!props.desiccant && <div className="flow-list">
          {found.map((x) => {
            const s = fresh(x);
            const l = labelOf(ws.labels, { kind: "spool", id: s.record.id });
            return (
              <div key={s.record.id} className="flow-card column">
                <SpoolCard ws={ws} s={s.record} note={<span className="small muted">{spoolState(s.record, ws.companions, ws.places)}{l ? ` · label ${showCode(l.record.id)}` : ""}</span>} />
                {!s.record.emptied && (
                  <div className="flow-chips">
                    {(props.mark ? [props.mark] : (["opened", "dried", "used"] as Mark[])).map((m) => (
                      <button key={m} className={`chip ${props.mark ? "on" : ""}`} disabled={busy || (m === "opened" && !!s.record.opened)} onClick={() => mark(s, m)}>
                        {m === "opened" && s.record.opened ? `Opened ${s.record.opened}` : MARK[m].verb}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>}
        {log}
      </Flow>
    );
  }

  return (
    <Flow title={title} step={props.mark ? `Scan each spool to mark it${done.length ? ` · ${done.length} done` : ""}` : props.desiccant ? "Scan the dry box or printer" : "Scan anything"} onClose={props.onClose}>
      {message && <div className="notice">{message}</div>}
      {message && dump && <ChipDump text={dump} />}
      <ScanWindow
        key={`find-${scans.current}-${done.length}`}
        prompt={props.mark ? "Scan the spool's label, chip or barcode." : props.desiccant ? "Scan the label on the dry box, location or printer you just put fresh desiccant in." : "Scan a spool, a location, a printer or a box's barcode."}
        onScan={onScan}
        search={props.desiccant ? <DesiccantList /> : <SpoolSearch ws={ws} onPick={(s) => { setHeading(""); setAt(null); setFound([s]); }} />}
        searchLabel={props.desiccant ? "Pick from the list" : "Search my spools"}
      />
      {log}
    </Flow>
  );
}

/** Every place and feed holding desiccant, due first, each one tap. */
export function DesiccantList() {
  const ws = useWorkshop();
  const list = holders(ws);
  if (!list.length) return <div className="muted small">Nothing is set up as holding desiccant yet. Dry boxes and filament units with packs count by default; turn others on where you edit them.</div>;
  return (
    <div className="flow-list">
      {list.map((h) => <DesiccantCard key={h.key} h={h} compact onSaved={() => ws.reload()} />)}
    </div>
  );
}
