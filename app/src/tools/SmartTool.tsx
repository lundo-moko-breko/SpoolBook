import { useRef, useState } from "react";
import { inDemo } from "../api";
import { ChipDump } from "../components/ChipDump";
import DesiccantCard from "../components/DesiccantCard";
import { portal } from "../components/portal";
import SpoolDetail, { UsedUpDialog } from "../components/SpoolDetail";
import WeighDialog from "../components/Weigh";
import { holdersAt } from "../desiccant";
import { assignLabel, labelOf, showCode } from "../labels";
import { chipLabel, linkChip } from "../runeSpool";
import { liveChipUids } from "../twoSidedTags.pure";
import { driedNow, patched, saveAll, spoolState, today, updateSpool, type SpoolRec } from "../spools";
import type { LabelTarget } from "../types";
import { useWorkshop } from "../workshop";
import { useLive } from "../pages/Monitor";
import { useDeviceWorkflow } from "../workflow";
import { DestSearch, Flow, ScanWindow, SpoolCard, SpoolSearch, type Dest, type Scanned } from "./Flow";
import { journalStep, restoreSpools, snap, spoolLinks, spoolShort, TrailSlot, useTrail } from "./trail";
import MoveTool from "./MoveTool";
import { destOf, resolveScan, type Found } from "./resolve";
import { chainMs, placeSmart, spoolSmart, unknownSmart, type Act, type Smart } from "./smart";
import CloseX from "../components/CloseX";
import { native } from "../native";
import { addFrom } from "./AddTool";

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
  /** A move in progress; `several` keeps placing things into `to`, one after another. */
  const [moveWith, setMoveWith] = useState<{ start?: SpoolRec[]; to?: Dest; several?: number } | null>(null);
  const trail = useTrail(() => wsRef.current);
  const [bulk, setBulk] = useState(false);
  const [weigh, setWeigh] = useState<SpoolRec | null>(null);
  const [usedUp, setUsedUp] = useState<SpoolRec | null>(null);
  const usedUpWas = useRef<ReturnType<typeof snap>>([]);
  const [detail, setDetail] = useState<string | null>(null);
  const [link, setLink] = useState<"spool" | "place" | "chip" | null>(null);
  const [more, setMore] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const scans = useRef(0);
  const lastScan = useRef<Scanned | null>(null);
  /** The maker's link just read from a box: the next scan starts on its label, with the maker as a clue. */
  const [boxLink, setBoxLink] = useState<string | null>(null);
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
    lastScan.current = s;
    setBoxLink(null);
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
    /** Saves a change to some spools, as one step on the trail with its own Undo. */
    const save = async (what: string, spools: SpoolRec[], fn: () => Promise<void>) => {
      setBusy(true);
      const was = snap(spools);
      try {
        await fn();
        await w.reload();
        const now = (x: SpoolRec) => wsRef.current.spools.find((y) => y.record.id === x.record.id) ?? x;
        const each = (x: SpoolRec) => `${spoolShort(w, x)} ${what}`;
        trail.add(await journalStep(spools.length === 1 ? each(spools[0]) : `${spools.length} spools ${what}`, spools.map((x) => ({ text: each(x), links: spoolLinks(now(x).record) })), (fresh) => restoreSpools(fresh, was)));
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
        await save("opened", [sp], () => updateSpool(sp, { opened: today() }));
        return setMoveWith({ start: [w.spools.find((x) => x.record.id === sp.record.id) ?? sp] });
      case "weigh": return sp && setWeigh(sp);
      case "use-up":
        if (!sp) return;
        usedUpWas.current = snap([sp]);
        return setUsedUp(sp);
      case "dried": return sp && save("marked dried", [sp], () => updateSpool(sp, driedNow()));
      case "opened": return sp && save("opened", [sp], () => updateSpool(sp, { opened: today() }));
      case "restore":
        if (!sp) return;
        await save("restored: not used up", [sp], () => updateSpool(sp, {}, ["emptied"]));
        return setView({ kind: "spool", id: sp.record.id });
      case "details": return sp && setDetail(sp.record.id);
      case "monitor": return companion && w.go("monitor", companion);
      case "info": return companion && w.go("my-printers", companion);
      case "load-slot": case "swap":
        return setMoveWith({ to: a.dest });
      case "move-in":
        return setMoveWith({ to: a.dest, several: 1 });
      case "unload-slot":
        return view.kind === "place" && setMoveWith({ start: view.f.spools });
      case "dry-all":
        return view.kind === "place" && save("marked dried", view.f.spools, () => saveAll(view.f.spools.map((x) => patched(x, driedNow()))));
      case "add":
        // A label already read: Add spools starts from it.
        if (view.kind === "none" && (view.f.reason === "none-owned" || view.f.reason === "unknown-label" || view.f.reason === "chip") && lastScan.current) addFrom(lastScan.current);
        return w.go("tool", "add");
      case "teach": return w.go("bulk-add");
      case "filament": return view.kind === "none" && w.go("filaments", view.f.reagent);
      case "web":
        if (!inDemo && view.kind === "none" && view.f.text) window.open(`https://www.google.com/search?q=${encodeURIComponent(view.f.text)}`, "_blank", "noopener");
        return;
      case "read-label":
        if (view.kind !== "none" || !view.f.text) return;
        setBoxLink(view.f.text);
        return setView({ kind: "scan" });
      case "link-spool": return setLink("spool");
      case "link-place": return setLink("place");
      case "link-chip": return setLink("chip");
    }
  };

  /** Undo for a linked chip: it wasn't on anything before. */
  const unlink = (uid: string) => async (fresh: typeof ws) => {
    const l = chipLabel(fresh, uid);
    if (l) await assignLabel(l, undefined);
    setNote(null);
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
      trail.add(await journalStep(`${f.uid ? "Chip" : `Label ${showCode(f.code ?? "")}`} linked to ${what}`, [{ text: `${f.uid ? "Chip" : `Label ${showCode(f.code ?? "")}`} linked to ${what}`, links: target.kind === "spool" ? { spool: target.id } : {} }], f.uid ? unlink(f.uid) : undefined));
      setNote(`Scanning it now opens ${what}.`);
      if (target.kind === "spool") setView({ kind: "spool", id: target.id });
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  if (moveWith) {
    return (
      <TrailSlot.Provider value={trail.view}>
        <MoveTool
          key={moveWith.several ?? 0}
          start={moveWith.start}
          to={moveWith.to}
          onClose={() => setMoveWith(null)}
          onDone={(st) => {
            trail.add(st);
            setNote(null);
            // Placing several things here: straight on to the next one.
            setMoveWith(moveWith.several ? { ...moveWith, several: moveWith.several + 1 } : null);
          }}
        />
      </TrailSlot.Provider>
    );
  }

  const footer = <button className="btn primary big wide" onClick={reset}>Scan another</button>;

  if (link && view.kind === "none") {
    return (
      <TrailSlot.Provider value={trail.view}>
      <Flow title="Link" step={link === "place" ? "Which place, printer or slot?" : "Which spool?"} onClose={props.onClose} footer={<button className="btn big wide" onClick={() => setLink(null)}>Back</button>}>
        {error && <div className="notice error">{error}</div>}
        {link === "place" ? (
          <DestSearch ws={ws} onPick={(d) => d.target && linkTo(d.target, d.title)} />
        ) : (
          <SpoolSearch ws={ws} onPick={(s) => linkTo({ kind: "spool", id: s.record.id }, `${s.record.color} #${s.record.id.match(/-(\d+)$/)?.[1] ?? ""}`)} />
        )}
      </Flow>
      </TrailSlot.Provider>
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
        {!!view.f.otherSide?.length && (
          <div className="flow-list">
            <div className="small muted">Other side of a spool I have? Tap it to link this tag too.</div>
            {view.f.otherSide.map((s) => {
              const n = liveChipUids(s.record, ws.labels).length;
              return (
                <button key={s.record.id} className="flow-row" disabled={busy} onClick={() => linkTo({ kind: "spool", id: s.record.id }, `${s.record.color} #${s.record.id.match(/-(\d+)$/)?.[1] ?? ""}`)}>
                  <SpoolCard ws={ws} s={s.record} note={<span className="small muted">{n === 0 ? "No tag linked yet" : `${n} tag${n === 1 ? "" : "s"} linked`}</span>} />
                </button>
              );
            })}
          </div>
        )}
        {view.f.dump && <ChipDump text={view.f.dump} />}
      </>
    );
  }

  if (view.kind === "scan") {
    return (
      <TrailSlot.Provider value={trail.view}>
      <Flow
        title="Scan"
        step={r ? `A spool scanned now can go to ${r.title}` : trail.count ? "Scan the next thing" : "Scan anything"}
        onClose={props.onClose}
        footer={<button className="btn big wide" onClick={() => setBulk(true)}>More: bulk jobs…</button>}
      >
        <ScanWindow
          key={`smart-${scans.current}`}
          prompt="Scan a spool, a shelf or box, a printer or slot, a chip or a barcode."
          onScan={onScan}
          startMode={boxLink ? "label" : undefined}
          autoOpen={!!boxLink && !!native()}
          boxLink={boxLink ?? undefined}
          search={(q) => <SpoolSearch ws={ws} q={q} onPick={(s) => setView({ kind: "spool", id: s.record.id })} />}
          searchLabel="Search my spools"
        />
        {bulk && <BulkSheet onClose={() => setBulk(false)} />}
      </Flow>
      </TrailSlot.Provider>
    );
  }

  return (
    <TrailSlot.Provider value={trail.view}>
    <Flow title="Scan" step={step} onClose={props.onClose} footer={footer}>
      {note && <div className="notice">✓ {note}</div>}
      {error && <div className="notice error">{error}</div>}
      {view.kind !== "place" && body}
      {smart && <SmartCard smart={smart} busy={busy} onRun={run} more={more} setMore={setMore} />}
      {view.kind === "place" && body}
      {weigh && <WeighDialog spool={weigh} step="check" onClose={() => setWeigh(null)} />}
      {usedUp && (
        <UsedUpDialog
          spool={usedUp}
          onClose={async (done) => {
            const sp = usedUp;
            setUsedUp(null);
            if (!done) return;
            const was = usedUpWas.current;
            trail.add(await journalStep(`${spoolShort(ws, sp)} used up`, [{ text: `${spoolShort(ws, sp)} used up`, links: spoolLinks(sp.record) }], (fresh) => restoreSpools(fresh, was)));
          }}
        />
      )}
      {detail && <SpoolDetail id={detail} onClose={() => setDetail(null)} />}
    </Flow>
    </TrailSlot.Provider>
  );
}

/** Scan › More: the jobs made for doing many at once. */
function BulkSheet(props: { onClose: () => void }) {
  const ws = useWorkshop();
  const jobs: { label: string; sub: string; go: () => void }[] = [
    { label: "Bulk move", sub: "Scan many spools, then where they all go.", go: () => ws.go("tool", "move") },
    { label: "Bulk add to inventory", sub: "New spools one after another: labels, chips and weighing as you go.", go: () => ws.go("tool", "add") },
    { label: "Mark several opened", sub: "Scan each one.", go: () => ws.go("tool", "opened") },
    { label: "Mark several dried", sub: "Scan each one.", go: () => ws.go("tool", "dried") },
    { label: "Mark several used up", sub: "Scan each one.", go: () => ws.go("tool", "used") },
    { label: "Fresh desiccant", sub: "Scan the dry boxes you refilled.", go: () => ws.go("tool", "desiccant") },
  ];
  return portal(
    <div className="overlay smart-sheet-wrap" onClick={props.onClose}>
      <div className="smart-sheet" role="dialog" aria-label="Bulk jobs" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <div className="smart-why">Bulk jobs</div>
        {jobs.map((j) => (
          <button key={j.label} className="btn big wide bulk-job" onClick={j.go}>
            <b>{j.label}</b>
            <span className="small muted">{j.sub}</span>
          </button>
        ))}
        <button className="btn big wide linkish" onClick={props.onClose}>Cancel</button>
      </div>
    </div>,
  );
}

/** Why, then the two likeliest actions, then More options for the rest. */
function SmartCard(props: { smart: Smart; busy: boolean; onRun: (a: Act) => void; more: boolean; setMore: (on: boolean) => void }) {
  const { smart } = props;
  const acts = inDemo ? smart.acts.filter((x) => x.id !== "web") : smart.acts;
  const [a, b, ...rest] = acts;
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
              <CloseX />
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
