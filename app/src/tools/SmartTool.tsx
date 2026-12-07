import { useRef, useState } from "react";
import { ChipDump } from "../components/ChipDump";
import DesiccantCard from "../components/DesiccantCard";
import { portal } from "../components/portal";
import SpoolDetail, { UsedUpDialog } from "../components/SpoolDetail";
import WeighDialog from "../components/Weigh";
import { holdersAt } from "../desiccant";
import { assignLabel, labelOf, showCode } from "../labels";
import { linkChip } from "../runeSpool";
import { driedNow, spoolState, today, updateSpool, type SpoolRec } from "../spools";
import type { LabelTarget } from "../types";
import { useWorkshop } from "../workshop";
import { useLive } from "../pages/Monitor";
import { useDeviceWorkflow } from "../workflow";
import { DestSearch, Flow, ScanWindow, SpoolCard, SpoolSearch, type Dest, type Scanned } from "./Flow";
import MoveTool from "./MoveTool";
import { destOf, resolveScan, type Found } from "./resolve";
import { chainMs, placeSmart, spoolSmart, unknownSmart, type Act, type Smart } from "./smart";

type View =
  | { kind: "scan" }
  | { kind: "spool"; id: string }
  | { kind: "many"; spools: SpoolRec[]; why: string }
  | { kind: "place"; f: Extract<Found, { kind: "dest" | "printer" }> }
  | { kind: "none"; f: Extract<Found, { kind: "none" }> };

/**
 * Scan, smart: scan anything (label, chip, barcode) and get what you'd most
 * likely do next as two big buttons, everything else under More options.
 * A place scanned just before a spool counts as where it goes (spec §6e).
 */
export default function SmartTool(props: { onClose: () => void }) {
  const ws = useWorkshop();
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const [view, setView] = useState<View>({ kind: "scan" });
  const [moveWith, setMoveWith] = useState<{ start?: SpoolRec[]; to?: Dest } | null>(null);
  const [weigh, setWeigh] = useState<SpoolRec | null>(null);
  const [usedUp, setUsedUp] = useState<SpoolRec | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [link, setLink] = useState<"spool" | "place" | "chip" | null>(null);
  const [more, setMore] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const scans = useRef(0);
  const dev = useDeviceWorkflow();
  /** The last place or slot scanned, and when: the next spool may be going there. */
  const recent = useRef<{ dest: Dest; at: number } | null>(null);

  // Live printer state only while something on a watched printer is on screen.
  const watchedIds = new Set(ws.companions.filter((c) => c.record.scrying).map((c) => c.record.id));
  const spoolNow = view.kind === "spool" ? ws.spools.find((x) => x.record.id === view.id) : undefined;
  const liveOn =
    (spoolNow && watchedIds.has(spoolNow.record.location?.companion ?? "")) ||
    (view.kind === "place" && (view.f.kind === "printer" ? watchedIds.has(view.f.id) : view.f.dest.target?.kind === "slot" && watchedIds.has(view.f.dest.target.id)));
  const { list } = useLive(!!liveOn);
  const live = list ?? [];

  const reset = () => {
    setView({ kind: "scan" });
    setNote(null);
    setError(null);
    setLink(null);
    setMore(false);
  };

  const onScan = (s: Scanned) => {
    scans.current++;
    setNote(null);
    setError(null);
    setMore(false);
    const f = resolveScan(wsRef.current, s);
    if (f.kind === "none") return setView({ kind: "none", f });
    if (f.kind === "spools") return setView(f.spools.length === 1 ? { kind: "spool", id: f.spools[0].record.id } : { kind: "many", spools: f.spools, why: f.why });
    if (f.kind === "dest") recent.current = { dest: f.dest, at: Date.now() };
    setView({ kind: "place", f });
  };

  /** Runs one action: most open a guided step, a few save right away. */
  const run = async (a: Act) => {
    setMore(false);
    setError(null);
    const w = wsRef.current;
    const sp = view.kind === "spool" ? w.spools.find((x) => x.record.id === view.id) : view.kind === "none" ? view.f.spool : undefined;
    const companion = sp?.record.location?.companion ?? (view.kind === "place" ? (view.f.kind === "printer" ? view.f.id : view.f.dest.target?.kind === "slot" ? view.f.dest.target.id : undefined) : undefined);
    const save = async (what: string, fn: () => Promise<void>) => {
      setBusy(true);
      try {
        await fn();
        await w.reload();
        setNote(what);
      } catch (e) {
        setError(String(e).replace(/^Error: /, ""));
      } finally {
        setBusy(false);
      }
    };
    switch (a.id) {
      case "move": case "load": case "unload":
        return sp && setMoveWith({ start: [sp] });
      case "move-here":
        return sp && setMoveWith({ start: [sp], to: a.dest });
      case "to-dryer": {
        const d = w.places.find((p) => p.record.kind === "dryer");
        const to = d ? destOf(w, { kind: "place", id: d.record.id }) ?? undefined : undefined;
        return sp && setMoveWith({ start: [sp], to });
      }
      case "open-load":
        if (!sp) return;
        await save("Marked opened today.", () => updateSpool(sp, { opened: today() }));
        return setMoveWith({ start: [w.spools.find((x) => x.record.id === sp.record.id) ?? sp] });
      case "weigh": return sp && setWeigh(sp);
      case "use-up": return sp && setUsedUp(sp);
      case "dried": return sp && save("Marked dried today.", () => updateSpool(sp, driedNow()));
      case "opened": return sp && save("Marked opened today.", () => updateSpool(sp, { opened: today() }));
      case "restore":
        if (!sp) return;
        await save("Restored: it's back in your spools.", () => updateSpool(sp, {}, ["emptied"]));
        return setView({ kind: "spool", id: sp.record.id });
      case "details": return sp && setDetail(sp.record.id);
      case "monitor": return companion && w.go("monitor", companion);
      case "info": return companion && w.go("my-printers", companion);
      case "load-slot": case "swap": case "move-in":
        return setMoveWith({ to: a.dest });
      case "unload-slot":
        return view.kind === "place" && setMoveWith({ start: view.f.spools });
      case "dry-all":
        return view.kind === "place" && save(`Marked ${view.f.spools.length} dried today.`, async () => { for (const x of view.f.spools) await updateSpool(x, driedNow()); });
      case "add": return w.go("tool", "add");
      case "teach": return w.go("bulk-add");
      case "filament": return view.kind === "none" && w.go("filaments", view.f.reagent);
      case "web":
        if (view.kind === "none" && view.f.text) window.open(`https://www.google.com/search?q=${encodeURIComponent(view.f.text)}`, "_blank", "noopener");
        return;
      case "link-spool": return setLink("spool");
      case "link-place": return setLink("place");
      case "link-chip": return setLink("chip");
    }
  };

  /** Links the scanned blank label or chip to what was picked. */
  const linkTo = async (target: LabelTarget, what: string) => {
    if (view.kind !== "none") return;
    const f = view.f;
    setBusy(true);
    try {
      const w = wsRef.current;
      if (f.uid) {
        const sp = target.kind === "spool" ? w.spools.find((x) => x.record.id === target.id) : undefined;
        if (sp) await linkChip(w, sp.record, f.uid);
      } else if (f.code) {
        const l = w.labels.find((x) => x.record.id === f.code);
        if (l) await assignLabel(l, target);
      }
      await w.reload();
      setLink(null);
      setNote(`Linked to ${what}. Scanning it now opens that.`);
      if (target.kind === "spool") setView({ kind: "spool", id: target.id });
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  if (moveWith) return <MoveTool start={moveWith.start} to={moveWith.to} onClose={props.onClose} />;

  const footer = <button className="btn primary big wide" onClick={reset}>Scan another</button>;

  if (link && view.kind === "none") {
    return (
      <Flow title="Link" step={link === "place" ? "Which place, printer or slot?" : "Which spool?"} onClose={props.onClose} footer={<button className="btn big wide" onClick={() => setLink(null)}>Back</button>}>
        {error && <div className="notice error">{error}</div>}
        {link === "place" ? (
          <DestSearch ws={ws} onPick={(d) => d.target && linkTo(d.target, d.title)} />
        ) : (
          <SpoolSearch ws={ws} onPick={(s) => linkTo({ kind: "spool", id: s.record.id }, `${s.record.color} #${s.record.id.match(/-(\d+)$/)?.[1] ?? ""}`)} />
        )}
      </Flow>
    );
  }

  let body: React.ReactNode = null;
  let smart: Smart | null = null;
  let step = "Found it";
  const r = recent.current && Date.now() - recent.current.at < chainMs(dev.chain_s) ? recent.current.dest : null;

  if (view.kind === "spool") {
    const sp = spoolNow;
    if (!sp) {
      body = <div className="muted">That spool is gone.</div>;
    } else {
      smart = spoolSmart(ws, sp, live, r);
      const l = labelOf(ws.labels, { kind: "spool", id: sp.record.id });
      body = <SpoolCard ws={ws} s={sp.record} note={<span className="small muted">{spoolState(sp.record, ws.companions, ws.places)}{l ? ` · label ${showCode(l.record.id)}` : ""}</span>} />;
    }
  } else if (view.kind === "many") {
    step = `You have ${view.spools.length} spools of ${view.why}`;
    body = (
      <div className="flow-list">
        <div className="small muted">Which one is in your hand?</div>
        {view.spools.map((s) => (
          <button key={s.record.id} className="flow-row" onClick={() => setView({ kind: "spool", id: s.record.id })}>
            <SpoolCard ws={ws} s={s.record} />
          </button>
        ))}
      </div>
    );
  } else if (view.kind === "place") {
    const f = view.f;
    // Spools may have moved since the scan: read them again.
    const spools = f.spools.map((x) => ws.spools.find((y) => y.record.id === x.record.id) ?? x).filter((x) => !x.record.emptied);
    smart = placeSmart(ws, { ...f, spools }, live);
    step = f.kind === "printer" ? "Printer" : f.dest.target?.kind === "slot" ? "Slot" : "Location";
    const at: LabelTarget | null = f.kind === "dest" ? f.dest.target : { kind: "companion", id: f.id };
    body = (
      <>
        {holdersAt(ws, at).map((h) => <DesiccantCard key={h.key} h={h} onSaved={() => wsRef.current.reload()} />)}
        {spools.length > 0 && (
          <div className="flow-list">
            <div className="small muted">{f.kind === "printer" ? "Loaded:" : "In here:"} tap one for its own actions.</div>
            {spools.map((s) => (
              <button key={s.record.id} className="flow-row" onClick={() => setView({ kind: "spool", id: s.record.id })}>
                <SpoolCard ws={ws} s={s.record} />
              </button>
            ))}
          </div>
        )}
      </>
    );
  } else if (view.kind === "none") {
    smart = unknownSmart(view.f);
    step = view.f.reason === "used-up" ? "Used up" : view.f.reason === "foreign" ? "Not from this library" : "Not linked yet";
    body = (
      <>
        {view.f.spool && <SpoolCard ws={ws} s={view.f.spool.record} />}
        {!smart && <div className="notice">{view.f.message}</div>}
        {view.f.dump && <ChipDump text={view.f.dump} />}
      </>
    );
  }

  if (view.kind === "scan") {
    return (
      <Flow title="Scan" step={r ? `A spool scanned now can go to ${r.title}` : "Scan anything"} onClose={props.onClose}>
        <ScanWindow
          key={`smart-${scans.current}`}
          prompt="Scan a spool, a shelf or box, a printer or slot, a chip or a barcode."
          onScan={onScan}
          search={<SpoolSearch ws={ws} onPick={(s) => setView({ kind: "spool", id: s.record.id })} />}
          searchLabel="Search my spools"
        />
      </Flow>
    );
  }

  return (
    <Flow title="Scan" step={step} onClose={props.onClose} footer={footer}>
      {note && <div className="notice">✓ {note}</div>}
      {error && <div className="notice error">{error}</div>}
      {view.kind !== "place" && body}
      {smart && <SmartCard smart={smart} busy={busy} onRun={run} more={more} setMore={setMore} />}
      {view.kind === "place" && body}
      {weigh && <WeighDialog spool={weigh} step="check" onClose={() => setWeigh(null)} />}
      {usedUp && <UsedUpDialog spool={usedUp} onClose={(done) => { setUsedUp(null); if (done) setNote("Marked used up."); }} />}
      {detail && <SpoolDetail id={detail} onClose={() => setDetail(null)} />}
    </Flow>
  );
}

/** Why, then the two likeliest actions, then More options for the rest. */
function SmartCard(props: { smart: Smart; busy: boolean; onRun: (a: Act) => void; more: boolean; setMore: (on: boolean) => void }) {
  const { smart } = props;
  const [a, b, ...rest] = smart.acts;
  return (
    <div className="smart-card">
      <div className="smart-why">{smart.why}</div>
      {smart.warn && <div className="smart-warn">⚠ {smart.warn}</div>}
      {a && (
        <div className="smart-row">
          <button className="btn primary big" disabled={props.busy} onClick={() => props.onRun(a)}>{a.label}</button>
          {b && <button className="btn big" disabled={props.busy} onClick={() => props.onRun(b)}>{b.label}</button>}
        </div>
      )}
      {rest.length > 0 && <button className="btn big wide smart-more" disabled={props.busy} onClick={() => props.setMore(true)}>More options…</button>}
      {props.more &&
        portal(
          <div className="overlay smart-sheet-wrap" onClick={() => props.setMore(false)}>
            <div className="smart-sheet" role="dialog" aria-label="More options" onClick={(e) => e.stopPropagation()}>
              <div className="smart-why">{smart.why}</div>
              {rest.map((x) => (
                <button key={x.id} className="btn big wide" onClick={() => props.onRun(x)}>{x.label}</button>
              ))}
              <button className="btn big wide linkish" onClick={() => props.setMore(false)}>Cancel</button>
            </div>
          </div>,
        )}
    </div>
  );
}
