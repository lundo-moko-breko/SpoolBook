import { useRef, useState } from "react";
import Spool from "../components/Spool";
import LabelPrinter from "../components/LabelPrinter";
import { priceCheck } from "../ledger";
import { identify, type Candidate, type Identified } from "../identify";
import { assignLabel, findBarcode, isSpent, newLabels, parseScan, showCode } from "../labels";
import { native } from "../native";
import { chipLabel, tagClues } from "../runeSpool";
import { addFromBarcode, blankSticky, stickyExtra, stickySummary, type Sticky } from "../pages/Scan";
import { sameColor } from "../spools";
import type { ColorPattern, ResolvedReagent } from "../types";
import { ColorInputs } from "../components/OwnColors";
import { AREA_KINDS, defaultShelf, here } from "../sites";
import { useWorkshop, type Workshop } from "../workshop";
import { Flow, ScanWindow, type Scanned } from "./Flow";
import { StoreInput } from "../components/StoreInput";

/** Batch options, remembered for next time. */
interface Options {
  sameDetails: boolean;
  details: Sticky;
  samePlace: boolean;
  place: string;
  qr: boolean;
}
const KEY = "spoolbook.addTool";
function loadOptions(): Options {
  const blank: Options = { sameDetails: true, details: blankSticky(), samePlace: true, place: "", qr: false };
  try {
    return { ...blank, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return blank;
  }
}
function saveOptions(o: Options) {
  try {
    localStorage.setItem(KEY, JSON.stringify(o));
  } catch {
    /* not remembered */
  }
}

/** One spool waiting in the batch; nothing is saved until the batch is. */
interface Item {
  n: number;
  r: ResolvedReagent;
  color: string;
  hex?: string;
  /** A multicolor filament's colors, when you made the color yourself. */
  look?: { hexes?: string[]; pattern?: ColorPattern };
  /** Product codes to remember (barcode, SKU). */
  codes: string[];
  chip?: string;
  label?: string;
  details: Sticky;
  place: string;
}

/** What was scanned, while it's being confirmed. */
interface Pending {
  id: Identified;
  read: string;
  codes: string[];
  chip?: string;
}

type Step = "setup" | "scan" | "confirm" | "extra" | "label" | "details" | "place" | "added" | "review" | "saving" | "saved";

/**
 * Add spools, guided: set the batch options, then scan, confirm, (sticker,
 * details, place), next. Review the batch at the end, then save it.
 */
export default function AddTool(props: { onClose: () => void }) {
  const ws = useWorkshop();
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const nat = native();
  const [opt, setOptState] = useState<Options>(loadOptions);
  const setOpt = (o: Partial<Options>) => {
    const n = { ...opt, ...o };
    setOptState(n);
    saveOptions(n);
  };
  const [step, setStep] = useState<Step>("setup");
  const [items, setItems] = useState<Item[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [current, setCurrent] = useState<Item | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string[]>([]);
  const [printing, setPrinting] = useState(false);
  const seq = useRef(0);
  const colorsOnly = ws.colorsOnly;
  const counter = items.length ? ` · ${items.length} in this batch` : "";

  // ---- scanning a box or spool ----
  const onScan = async (s: Scanned) => {
    setMessage(null);
    const w = wsRef.current;
    let codes: string[] = [];
    let lines: string[] = [];
    let chip: string | undefined;
    let hex: string | undefined;
    let read = "";
    if (s.kind === "chip") {
      chip = s.uid;
      read = `chip ${s.uid}`;
      const owner = w.labels.find((l) => l.record.aliases?.some((a) => a.toLowerCase() === `nfc:${s.uid}`.toLowerCase()));
      if (owner?.record.target?.kind === "spool") {
        setMessage("That chip is already on one of your spools. Scan the next box.");
        return setStep("scan");
      }
      // A maker's tag (Anycubic ACE, OpenSpool) says what's on the spool.
      ({ codes, lines, hex } = tagClues(s.tag));
      if (lines.length) read = `chip: ${lines[0]}`;
    } else if (s.kind === "label") {
      codes = s.codes.map((c) => c.text);
      lines = s.lines;
      read = codes[0] ?? "the label";
    } else {
      const p = parseScan(s.text);
      if (p.kind === "label") {
        setMessage(`${showCode(p.code)} is a SpoolBook label. Scan the box or spool's own barcode first${opt.qr ? "; you'll scan the sticker next" : ""}.`);
        return setStep("scan");
      }
      codes = [s.text];
      lines = s.lines ?? [];
      read = s.text;
    }
    let id = identify(w, codes, lines, hex);
    // A code nobody taught yet, read without the text around it: ask the computer to read the frame isn't possible here, so offer search.
    if (!id.candidates.length && codes.length === 1) {
      const hit = findBarcode(w, codes[0]);
      if (hit) id = { ...id, candidates: [{ r: hit.r, color: hit.color, hex: hit.hex, score: 100, why: ["known code"], sure: true }] };
    }
    setPending({ id, read, codes: id.productCodes.length ? id.productCodes : codes.filter((c) => parseScan(c).kind === "gtin"), chip });
    setStep("confirm");
  };

  // ---- confirmed: on to the optional steps ----
  const accept = (r: ResolvedReagent, color: string, hex?: string, look?: Item["look"]) => {
    if (!pending) return;
    const it: Item = {
      n: ++seq.current,
      r,
      color,
      hex,
      look,
      codes: pending.codes,
      chip: pending.chip,
      details: opt.sameDetails ? opt.details : blankSticky(),
      place: opt.place || homeShelf(ws)?.id || "",
    };
    setCurrent(it);
    next(it, "confirm");
  };

  const ORDER: Step[] = ["confirm", "label", "details", "place", "added"];
  const next = (it: Item, from: Step) => {
    const i = ORDER.indexOf(from);
    for (const st of ORDER.slice(i + 1)) {
      if (st === "label" && (!opt.qr || colorsOnly)) continue;
      if (st === "details" && (opt.sameDetails || colorsOnly)) continue;
      if (st === "place" && (opt.samePlace || colorsOnly)) continue;
      if (st === "added") {
        setItems((x) => [...x, it]);
        setCurrent(null);
        setPending(null);
        nat?.haptic("success").catch(() => {});
      }
      setCurrent(it);
      return setStep(st);
    }
  };

  // ---- the sticker just put on it ----
  const onLabel = (s: Scanned) => {
    if (!current) return;
    setMessage(null);
    const w = wsRef.current;
    const text = s.kind === "code" ? s.text : s.kind === "label" ? (s.codes[0]?.text ?? "") : "";
    const p = parseScan(text);
    if (p.kind !== "label") {
      setMessage("That isn't a SpoolBook label. Scan the QR sticker you just put on it, or skip.");
      return setStep("label");
    }
    const l = w.labels.find((x) => x.record.id === p.code);
    if (!l) {
      setMessage(`Label ${showCode(p.code)} isn't from this library.`);
      return setStep("label");
    }
    if ((l.record.target && !isSpent(w, l)) || items.some((x) => x.label === p.code)) {
      setMessage(`Label ${showCode(p.code)} is already in use. Use a fresh sticker, or skip.`);
      return setStep("label");
    }
    const it = { ...current, label: p.code };
    next(it, "label");
  };

  // ---- save the batch ----
  const save = async () => {
    setStep("saving");
    setBusy(true);
    const ids: string[] = [];
    try {
      for (const it of items) {
        const w = wsRef.current;
        const extra = stickyExtra({ ...it.details, put: it.place }, w);
        const made = await addFromBarcode(w, it.r, it.color, it.hex, colorsOnly ? 0 : 1, it.codes, extra, it.look);
        await w.reload();
        const id = made[0];
        if (id) {
          ids.push(id);
          if (it.label) {
            const l = wsRef.current.labels.find((x) => x.record.id === it.label);
            if (l) await assignLabel(l, { kind: "spool", id });
          }
          if (it.chip) {
            // One label per chip: reuse (and move) the one it already has, never a second.
            const have = chipLabel(wsRef.current, it.chip);
            if (have) await assignLabel(have, { kind: "spool", id });
            else await newLabels([{ kind: "spool", id }], { aliases: [`nfc:${it.chip}`] });
          }
          if (it.label || it.chip) await wsRef.current.reload();
        }
      }
      setSaved(ids);
      setItems([]);
      setStep("saved");
    } catch (e) {
      setMessage(`Saving stopped: ${String(e).replace(/^Error: /, "")}. ${ids.length} saved; the rest are still in the list.`);
      setItems((x) => x.slice(ids.length));
      setStep("review");
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    if (items.length && step !== "saved" && !confirmLeave) return setConfirmLeave(true);
    props.onClose();
  };
  const [confirmLeave, setConfirmLeave] = useState(false);
  const title = colorsOnly ? "Add colors" : "Add spools";

  // ---- screens ----
  if (step === "setup") {
    return (
      <Flow
        title={title}
        step="Batch options"
        onClose={props.onClose}
        footer={<button className="btn primary big wide" onClick={() => setStep("scan")}>Start scanning</button>}
      >
        {!colorsOnly && (
          <>
            <Option
              checked={opt.sameDetails}
              onChange={(v) => setOpt({ sameDetails: v })}
              title="Same details for every spool"
              text={opt.sameDetails ? stickySummary(opt.details, ws) || "None set: price, store and so on stay blank." : "You'll be asked for price, store and date after each scan."}
            >
              {opt.sameDetails && <DetailsForm ws={ws} value={opt.details} onChange={(d) => setOpt({ details: d })} />}
            </Option>
            <Option
              checked={opt.samePlace}
              onChange={(v) => setOpt({ samePlace: v })}
              title="Same location for every spool"
              text={opt.samePlace ? `They go: ${opt.place ? (ws.places.find((p) => p.record.id === opt.place)?.record.name ?? shelfName(ws)) : shelfName(ws)}` : "You'll pick where each one goes."}
            >
              {opt.samePlace && <PlacePicker ws={ws} value={opt.place} onChange={(p) => setOpt({ place: p })} />}
            </Option>
            <Option
              checked={opt.qr}
              onChange={(v) => setOpt({ qr: v })}
              title="Add a SpoolBook QR label"
              text={opt.qr ? "Have a sheet of printed labels ready. After each spool, stick one on and scan it." : "No stickers now. You can print labels for the batch at the end."}
            />
          </>
        )}
        {colorsOnly && <p>Scan each box or spool to add its filament and color to your list.</p>}
      </Flow>
    );
  }

  if (step === "scan") {
    return (
      <Flow
        title={title}
        step={`Scan the box or spool${counter}`}
        onClose={close}
        footer={
          <>
            {items.length > 0 && <button className="btn primary big wide" onClick={() => setStep("review")}>End batch ({items.length})</button>}
            {confirmLeave && <LeaveConfirm n={items.length} onLeave={props.onClose} onStay={() => setConfirmLeave(false)} />}
          </>
        }
      >
        {message && <div className="notice">{message}</div>}
        <ScanWindow key={`scan-${seq.current}-${items.length}`} prompt="Scan the barcode, read the label, or read its chip." onScan={onScan} />
      </Flow>
    );
  }

  if (step === "confirm" && pending) {
    return (
      <Flow title={title} step={`Is this correct?${counter}`} onClose={close}>
        <Confirm
          ws={ws}
          pending={pending}
          nat={!!nat}
          onPick={accept}
          onRescan={() => setStep("scan")}
          onChip={async () => {
            try {
              const tag = await nat!.readTag();
              if (tag.uid) setPending({ ...pending, chip: tag.uid });
            } catch (e) {
              setMessage(String(e));
            }
          }}
          onBarcode={() => setStep("extra")}
        />
      </Flow>
    );
  }

  if (step === "extra" && pending) {
    return (
      <Flow title={title} step="Scan its barcode too" onClose={() => setStep("confirm")}>
        <ScanWindow
          prompt="Scan the box or spool's barcode, so either one finds it next time."
          chip={false}
          onScan={(s) => {
            const t = s.kind === "code" ? [s.text] : s.kind === "label" ? s.codes.map((c) => c.text) : [];
            setPending({ ...pending, codes: [...new Set([...pending.codes, ...t.filter((c) => parseScan(c).kind !== "label")])] });
            setStep("confirm");
          }}
        />
      </Flow>
    );
  }

  if (step === "label" && current) {
    return (
      <Flow
        title={title}
        step="Stick on a label and scan it"
        onClose={close}
        footer={<button className="btn big wide" onClick={() => next(current, "label")}>Skip, no label for this one</button>}
      >
        <ItemLine ws={ws} it={current} />
        {message && <div className="notice">{message}</div>}
        <ScanWindow prompt="Stick a SpoolBook QR label on it, then scan that label." chip={false} onScan={onLabel} />
      </Flow>
    );
  }

  if (step === "details" && current) {
    return (
      <DetailsStep
        ws={ws}
        title={title}
        it={current}
        onDone={(d, forRest) => {
          if (forRest) setOpt({ sameDetails: true, details: d });
          next({ ...current, details: d }, "details");
        }}
      />
    );
  }

  if (step === "place" && current) {
    return (
      <Flow title={title} step="Where does it go?" onClose={close}>
        <ItemLine ws={ws} it={current} />
        <PlaceStep
          ws={ws}
          value={current.place}
          onDone={(p, forRest) => {
            if (forRest) setOpt({ samePlace: true, place: p });
            next({ ...current, place: p }, "place");
          }}
        />
      </Flow>
    );
  }

  if (step === "added") {
    const last = items[items.length - 1];
    return (
      <Flow
        title={title}
        step={`${items.length} in this batch`}
        onClose={close}
        footer={
          <>
            <button className="btn primary big wide" onClick={() => setStep("scan")}>Scan the next one</button>
            <button className="btn big wide" onClick={() => setStep("review")}>End batch</button>
          </>
        }
      >
        <div className="flow-done">✓ Added to the batch</div>
        {last && <ItemLine ws={ws} it={last} />}
        <p className="small muted">Nothing is saved until you end the batch.</p>
      </Flow>
    );
  }

  if (step === "review" || step === "saving") {
    return (
      <Flow
        title={title}
        step={`Check the batch: ${items.length} ${colorsOnly ? "colors" : items.length === 1 ? "spool" : "spools"}`}
        onClose={close}
        footer={
          <>
            <button className="btn primary big wide" disabled={busy || !items.length} onClick={save}>{busy ? "Saving…" : `Save ${items.length}`}</button>
            <div className="flow-foot-row">
              <button className="btn big" disabled={busy} onClick={() => setStep("scan")}>Keep scanning</button>
              <button className="btn big" disabled={busy} onClick={() => setConfirmLeave(true)}>Cancel batch</button>
            </div>
            {confirmLeave && <LeaveConfirm n={items.length} onLeave={() => { setItems([]); setConfirmLeave(false); setStep("setup"); }} onStay={() => setConfirmLeave(false)} />}
          </>
        }
      >
        {message && <div className="notice error">{message}</div>}
        <div className="flow-list">
          {items.map((it) => (
            <div key={it.n} className="flow-row static">
              <ItemLine ws={ws} it={it} />
              <button className="btn small-btn" disabled={busy} onClick={() => setItems((x) => x.filter((y) => y.n !== it.n))} aria-label="Remove">✕</button>
            </div>
          ))}
          {!items.length && <div className="muted">The batch is empty.</div>}
        </div>
      </Flow>
    );
  }

  // saved
  const labelsOf = (id: string) => ws.labels.filter((l) => l.record.target?.kind === "spool" && l.record.target.id === id);
  // A spool whose chip is linked can already be tapped, so it isn't counted as needing a QR label (one can still be printed later).
  const unlabeled = saved.filter((id) => !labelsOf(id).length);
  return (
    <Flow
      title={title}
      step="Saved"
      onClose={props.onClose}
      footer={
        <>
          <button className="btn primary big wide" onClick={() => { setSaved([]); setStep("setup"); }}>Start a new batch</button>
          <button className="btn big wide" onClick={props.onClose}>Done</button>
        </>
      }
    >
      <div className="flow-done">✓ Saved {colorsOnly ? "" : `${saved.length} ${saved.length === 1 ? "spool" : "spools"}`}</div>
      {!colorsOnly && unlabeled.length > 0 && (
        <div className="flow-card column">
          <b>{unlabeled.length} without a QR label or chip</b>
          <span className="small muted">Labels are optional. Print them now, later from Print labels, or skip them.</span>
          <button className="btn big" onClick={() => setPrinting(true)}>Print {unlabeled.length} label{unlabeled.length === 1 ? "" : "s"}…</button>
        </div>
      )}
      {printing && <LabelPrinter job={{ kind: "spools", ids: unlabeled }} onClose={() => setPrinting(false)} />}
    </Flow>
  );
}

function Option(props: { checked: boolean; onChange: (v: boolean) => void; title: string; text: string; children?: React.ReactNode }) {
  return (
    <div className={`flow-option ${props.checked ? "on" : ""}`}>
      <label className="flow-option-head">
        <input type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
        <span>
          <b>{props.title}</b>
          <span className="small muted">{props.text}</span>
        </span>
      </label>
      {props.children && <div className="flow-option-body">{props.children}</div>}
    </div>
  );
}

function DetailsForm(props: { ws: Workshop; value: Sticky; onChange: (s: Sticky) => void }) {
  const v = props.value;
  const set = (k: keyof Sticky, x: string) => props.onChange({ ...v, [k]: x });
  return (
    <div className="flow-fields">
      <label>Price each ({props.ws.currency})<input type="number" inputMode="decimal" min={0} step="any" value={v.price} onChange={(e) => set("price", e.target.value)} placeholder="–" /></label>
      {v.price && priceCheck(props.ws, Number(v.price), 1000) && <span className="small warn-text">{priceCheck(props.ws, Number(v.price), 1000)}</span>}
      <label>Bought from<StoreInput value={v.store} onChange={(x) => set("store", x)} placeholder="–" /></label>
      <label>Bought on<input type="date" value={v.purchased} onChange={(e) => set("purchased", e.target.value)} /></label>
      <label>Lot or batch<input value={v.lot} onChange={(e) => set("lot", e.target.value)} placeholder="–" /></label>
    </div>
  );
}

/** The default shelf where this device is (or the library's). */
const homeShelf = (ws: Workshop) => defaultShelf(ws.places, here() || undefined) ?? defaultShelf(ws.places);
const shelfName = (ws: Workshop) => homeShelf(ws)?.name ?? "Shelf";
/** Where new spools can go: the default shelf first, then every location that holds spools. */
function placeChoices(ws: Workshop) {
  const home = homeShelf(ws);
  const rest = ws.places.filter((p) => p.record.id !== home?.id && !AREA_KINDS.has(p.record.kind)).map((p) => ({ id: p.record.id, name: p.record.name }));
  return [{ id: home?.id ?? "", name: `${home?.name ?? "Shelf"} (default)` }, ...rest];
}

function PlacePicker(props: { ws: Workshop; value: string; onChange: (p: string) => void }) {
  return (
    <div className="flow-chips">
      {placeChoices(props.ws).map((p) => (
        <button key={p.id} className={`chip ${(props.value || homeShelf(props.ws)?.id || "") === p.id ? "on" : ""}`} onClick={() => props.onChange(p.id)}>{p.name}</button>
      ))}
    </div>
  );
}

function DetailsStep(props: { ws: Workshop; title: string; it: Item; onDone: (d: Sticky, forRest: boolean) => void }) {
  const [d, setD] = useState(props.it.details);
  const [rest, setRest] = useState(false);
  return (
    <Flow
      title={props.title}
      step="Details (all optional)"
      footer={<button className="btn primary big wide" onClick={() => props.onDone(d, rest)}>Next</button>}
    >
      <ItemLine ws={props.ws} it={props.it} />
      <DetailsForm ws={props.ws} value={d} onChange={setD} />
      <label className="check flow-rest"><input type="checkbox" checked={rest} onChange={(e) => setRest(e.target.checked)} /> Use these for the rest of the batch</label>
    </Flow>
  );
}

function PlaceStep(props: { ws: Workshop; value: string; onDone: (p: string, forRest: boolean) => void }) {
  const [rest, setRest] = useState(false);
  return (
    <>
      <div className="flow-list">
        {placeChoices(props.ws).map((p) => (
          <button key={p.id} className={`flow-row ${(props.value || homeShelf(props.ws)?.id || "") === p.id ? "on" : ""}`} onClick={() => props.onDone(p.id, rest)}>
            <div className="flow-card"><span className="flow-dest-icon">{p.id ? "▤" : "▭"}</span><b>{p.name}</b></div>
          </button>
        ))}
      </div>
      <label className="check flow-rest"><input type="checkbox" checked={rest} onChange={(e) => setRest(e.target.checked)} /> Same location for the rest of the batch</label>
    </>
  );
}

function ItemLine(props: { ws: Workshop; it: Item }) {
  const { it, ws } = props;
  const place = it.place ? ws.places.find((p) => p.record.id === it.place)?.record.name : shelfName(ws);
  const bits = [ws.colorsOnly ? "" : place, it.label && `label ${showCode(it.label)}`, it.chip && "chip", stickySummary({ ...it.details, put: "" }, ws)].filter(Boolean);
  return (
    <div className="flow-card">
      <Spool color={{ name: it.color, hex: it.hex, ...it.look }} size={40} traits={it.r.reagent.traits} />
      <div className="flow-card-text">
        <b>{it.r.reagent.brand} {it.r.reagent.name} {it.color}</b>
        {bits.length > 0 && <span className="small muted">{bits.join(" · ")}</span>}
      </div>
    </div>
  );
}

function LeaveConfirm(props: { n: number; onLeave: () => void; onStay: () => void }) {
  return (
    <div className="flow-card column warn">
      <b>Drop the {props.n} in this batch?</b>
      <span className="small muted">They haven't been saved.</span>
      <div className="flow-foot-row">
        <button className="btn big" onClick={props.onStay}>Keep them</button>
        <button className="btn big danger" onClick={props.onLeave}>Drop them</button>
      </div>
    </div>
  );
}

/** "Is this correct?": the best guess and why, other guesses, or search. */
function Confirm(props: {
  ws: Workshop;
  pending: Pending;
  nat: boolean;
  onPick: (r: ResolvedReagent, color: string, hex?: string, look?: Item["look"]) => void;
  onRescan: () => void;
  onChip: () => void;
  onBarcode: () => void;
}) {
  const { ws, pending } = props;
  const c = pending.id.candidates;
  const [searching, setSearching] = useState(!c.length);
  const lab = pending.id.label;
  const read = [lab.sku && `SKU ${lab.sku}`, lab.material, lab.color, pending.read && !lab.sku ? pending.read : ""].filter(Boolean);
  return (
    <>
      {read.length > 0 && <div className="small muted">Read: {read.join(" · ")}</div>}
      {c.map((x: Candidate, i) => (
        <button key={`${x.r.id}|${x.color}`} className={`guess-row ${i === 0 ? "best" : ""}`} onClick={() => props.onPick(x.r, x.color, x.hex)}>
          <Spool color={{ name: x.color, hex: x.hex }} size={44} traits={x.r.reagent.traits} />
          <span className="guess-text">
            <b>{x.r.reagent.brand} {x.r.reagent.name} {x.color}</b>
            <span className="small muted">{x.why.join(" · ")}</span>
          </span>
          <span className={`btn small-btn ${i === 0 ? "primary" : ""}`}>{i === 0 ? "Yes" : "This one"}</span>
        </button>
      ))}
      {!c.length && <div className="notice">SpoolBook doesn't know {pending.read} yet. Find it below and it'll be remembered.</div>}
      <div className="flow-foot-row">
        <button className="btn big" onClick={() => setSearching(!searching)}>{searching ? "Hide search" : "Something else…"}</button>
        <button className="btn big" onClick={props.onRescan}>Scan again</button>
      </div>
      {searching && <FilamentSearch ws={ws} onPick={props.onPick} />}
      {props.nat && (
        <div className="flow-extra">
          {pending.chip ? <span className="small">✓ Chip read: it'll find this spool too.</span> : <button className="btn" onClick={props.onChip}>Read its chip too</button>}
          {pending.codes.length ? <span className="small">✓ Code {pending.codes.join(", ")} will be remembered.</span> : <button className="btn" onClick={props.onBarcode}>Scan its barcode too</button>}
        </div>
      )}
    </>
  );
}

/** Pick a filament and color from the catalog. */
function FilamentSearch(props: { ws: Workshop; onPick: (r: ResolvedReagent, color: string, hex?: string, look?: Item["look"]) => void }) {
  const { ws } = props;
  const [q, setQ] = useState("");
  const [rid, setRid] = useState("");
  const [color, setColor] = useState("");
  const [made, setMade] = useState<{ hex?: string; hexes?: string[]; pattern?: ColorPattern }>({ hex: "#888888" });
  const mine = new Set(ws.stash.map((s) => s.record.reagent_id));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = ws.loaded?.reagents ?? [];
  const found = words.length
    ? all.filter((r) => words.every((w) => `${r.reagent.brand} ${r.reagent.name} ${r.reagent.material}`.toLowerCase().includes(w))).slice(0, 30)
    : all.filter((r) => mine.has(r.id)).slice(0, 30);
  const r = ws.reagentById.get(rid);
  const colors = [
    ...(ws.stashById.get(rid)?.record.colors.map((c) => ({ name: c.name, hex: c.hex })) ?? []),
    ...(r?.reagent.colors ?? []).map((c) => ({ name: c.name, hex: c.hex })),
  ].filter((c, i, a) => a.findIndex((x) => sameColor(x.name, c.name)) === i);
  if (r) {
    const shown = colors.filter((c) => !color || c.name.toLowerCase().includes(color.toLowerCase())).slice(0, 40);
    return (
      <div className="flow-search">
        <div className="flow-card"><b>{r.reagent.brand} {r.reagent.name}</b><button className="linkish small" onClick={() => setRid("")}>Change</button></div>
        <input value={color} onChange={(e) => setColor(e.target.value)} placeholder="Color" autoFocus />
        <div className="flow-chips">
          {shown.map((c) => (
            <button key={c.name} className="chip" onClick={() => props.onPick(r, c.name, c.hex)}>
              <span className="label-swatch" style={{ background: c.hex ?? "#ccc" }} />{c.name}
            </button>
          ))}
          {color.trim() && !colors.some((c) => sameColor(c.name, color)) && (
            <div className="flow-newcolor">
              <ColorInputs c={{ name: color, ...made }} onChange={(p) => setMade({ ...made, ...p })} />
              <button className="chip on" onClick={() => props.onPick(r, color.trim(), made.hex, made.hexes ? { hexes: made.hexes, pattern: made.pattern } : undefined)}>Use "{color.trim()}"</button>
            </div>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="flow-search">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search filaments, e.g. anycubic pla" />
      <div className="flow-list">
        {found.map((x) => (
          <button key={x.id} className="flow-row" onClick={() => setRid(x.id)}>
            <div className="flow-card-text"><b>{x.reagent.brand} {x.reagent.name}</b>{mine.has(x.id) && <span className="small muted">Yours</span>}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

