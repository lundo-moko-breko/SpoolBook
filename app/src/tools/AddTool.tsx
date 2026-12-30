import { useRef, useState } from "react";
import { api } from "../api";
import Spool from "../components/Spool";
import LabelPrinter from "../components/LabelPrinter";
import { priceCheck } from "../ledger";
import { identify, isWebLink, makerBoxMessage, makerFromWebLink, type Candidate, type Identified } from "../identify";
import { assignLabel, findBarcode, isSpent, newLabels, parseScan, showCode } from "../labels";
import { native } from "../native";
import { addPack, findPack, newPackId, packCount, packSummary } from "../packs";
import {
  applyAllSameColor,
  canApplyAllSameColor,
  canConfirmPack,
  draftRowsFromLabel,
  packCodesLabel,
  packDraftTotal,
  stepPackRowCount,
  type DraftPackRow,
} from "../packDraft.pure";
import { chipLabel, tagClues, tagFacts } from "../runeSpool";
import { checkSecondChip, chipLast4, findChipLabel, normalizeUid, type TagFacts } from "../twoSidedTags.pure";
import { addFromBarcode, blankSticky, stickyExtra, stickySummary, type Sticky } from "../pages/Scan";
import { sameColor, updateSpool } from "../spools";
import type { ColorPattern, PackItem, PackRecord, ResolvedReagent, StoredRecord } from "../types";
import { ColorInputs } from "../components/OwnColors";
import { AREA_KINDS, defaultShelf, here } from "../sites";
import { useWorkshop, type Workshop } from "../workshop";
import { Flow, ScanWindow, type Scanned } from "./Flow";
import DateInput from "../components/DateInput";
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
  chips: string[];
  chipFacts?: TagFacts;
  label?: string;
  details: Sticky;
  place: string;
}

/** What was scanned, while it's being confirmed. */
interface Pending {
  id: Identified;
  read: string;
  codes: string[];
  chips: string[];
  chipFacts?: TagFacts;
  /** True when we arrived from an unknown barcode scan without label text. */
  unknownBarcode?: boolean;
  /** Brand clue from a maker box QR web link (used only for this scan, never taught). */
  makerBrand?: string;
}

/** A scan another tool already made, for Add spools to start with. Only for a minute, so an old one never comes back. */
let handed: { s: Scanned; at: number } | null = null;
export const addFrom = (s: Scanned) => {
  handed = { s, at: Date.now() };
};

/** Look up a known hex swatch for a color on the selected filament. */
function findPackColorHex(ws: Workshop, r: ResolvedReagent | null | undefined, name: string): string | undefined {
  if (!r || !name.trim()) return undefined;
  return (
    r.reagent.colors?.find((c) => sameColor(c.name, name))?.hex ??
    ws.stashById.get(r.id)?.record.colors.find((c) => sameColor(c.name, name))?.hex
  );
}

/** One already-saved spool from a pack, waiting for its own label, chip, and place step. */
interface PackQueueItem {
  id: string;
  reagent: ResolvedReagent;
  color: string;
  hex?: string;
  label?: string;
  chips: string[];
  chipFacts?: TagFacts;
  place: string;
}

type Step =
  | "setup"
  | "scan"
  | "read-label"
  | "confirm"
  | "second-chip"
  | "pack-confirm"
  | "pack-known"
  | "pack-spool-label"
  | "pack-spool-second-chip"
  | "pack-spool-place"
  | "extra"
  | "label"
  | "details"
  | "place"
  | "added"
  | "review"
  | "saving"
  | "saved";

/** Distinct catalog + stash colors for quick-picking on a pack row. */
function packCatalogColors(ws: Workshop, r: ResolvedReagent | null): { name: string; hex?: string }[] {
  if (!r) return [];
  return [
    ...(ws.stashById.get(r.id)?.record.colors.map((c) => ({ name: c.name, hex: c.hex })) ?? []),
    ...(r.reagent.colors ?? []).map((c) => ({ name: c.name, hex: c.hex })),
  ].filter((c, i, a) => a.findIndex((x) => sameColor(x.name, c.name)) === i);
}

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
  const [first] = useState(() => (handed && Date.now() - handed.at < 60_000 ? handed.s : null));
  const [items, setItems] = useState<Item[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [keptCodes, setKeptCodes] = useState<string[]>([]);
  const [brandLink, setBrandLink] = useState<string | null>(null);
  const [matchedPack, setMatchedPack] = useState<{ pack: StoredRecord<PackRecord>; code: string } | null>(null);
  const [packReagent, setPackReagent] = useState<ResolvedReagent | null>(null);
  const [packRows, setPackRows] = useState<DraftPackRow[]>([]);
  const [packEditing, setPackEditing] = useState(false);
  const [packChangingFilament, setPackChangingFilament] = useState(false);
  const [packFocusRow, setPackFocusRow] = useState<number | null>(null);
  const [packQueue, setPackQueue] = useState<PackQueueItem[]>([]);
  const [packIndex, setPackIndex] = useState(0);
  const [current, setCurrent] = useState<Item | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [diffConfirm, setDiffConfirm] = useState<{ message: string; onYes: () => void } | null>(null);
  /** Each read needs a fresh scan window: one takes a single answer. */
  const [sideTry, setSideTry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string[]>([]);
  const [printing, setPrinting] = useState(false);
  const seq = useRef(0);
  const colorsOnly = ws.colorsOnly;
  const counter = items.length ? ` · ${items.length} in this batch` : "";

  const cleanCodes = (list: string[]) =>
    [...new Set(list.map((c) => c.trim()).filter((c) => c && !isWebLink(c) && parseScan(c).kind !== "label"))];

  /** A spool read earlier in this round and not saved yet already has this chip. */
  const inThisRound = (uid: string) => items.find((x) => x.chips.some((c) => normalizeUid(c) === normalizeUid(uid)));
  const roundMessage = (it: Item) => `That tag is already on the ${it.r.reagent.brand} ${it.r.reagent.name} ${it.color} you just added.`;

  const spoolOwnerName = (w: Workshop, spoolId: string) => {
    const sp = w.spools.find((x) => x.record.id === spoolId)?.record;
    if (!sp) return `spool ${spoolId}`;
    const r = w.reagentById.get(sp.reagent_id)?.reagent;
    const no = sp.id.match(/-(\d+)$/)?.[1];
    return `${r ? `${r.brand} ${r.name}` : sp.reagent_id} ${sp.color}${no ? ` #${no}` : ""}`;
  };

  // ---- scanning a box or spool ----
  const onScan = async (s: Scanned, extraKept: string[] = keptCodes) => {
    setSideTry((n) => n + 1);
    setMessage(null);
    setDiffConfirm(null);
    const w = wsRef.current;
    let codes: string[] = [];
    let lines: string[] = [];
    let chips: string[] = [];
    let chipFacts: TagFacts | undefined;
    let hex: string | undefined;
    let read = "";
    // The maker's link on the box, read just before or together with the label.
    let maker = brandLink;
    if (s.kind === "chip") {
      const owner = findChipLabel(w.labels, s.uid);
      if (owner?.record.target?.kind === "spool") {
        setMessage(`That tag is already on ${spoolOwnerName(w, owner.record.target.id)}. Scan the next box.`);
        return setStep("scan");
      }
      const earlier = inThisRound(s.uid);
      if (earlier) {
        setMessage(`${roundMessage(earlier)} Scan the next box.`);
        return setStep("scan");
      }
      chips = [s.uid];
      chipFacts = tagFacts(s.tag);
      read = `chip ${s.uid}`;
      // A maker's tag (Anycubic ACE, OpenSpool) says what's on the spool.
      ({ codes, lines, hex } = tagClues(s.tag));
      if (lines.length) read = `chip: ${lines[0]}`;
    } else if (s.kind === "label") {
      codes = s.codes.map((c) => c.text).filter((c) => !isWebLink(c));
      maker = s.codes.find((c) => makerFromWebLink(c.text))?.text ?? maker;
      lines = s.lines;
      read = codes[0] ?? "the label";
    } else {
      if (isWebLink(s.text)) {
        const brand = makerFromWebLink(s.text);
        if (brand) {
          setBrandLink(s.text.trim());
          setPending({
            id: { label: {}, productCodes: [], candidates: [] },
            read: s.text.trim(),
            codes: [],
            chips: [],
            makerBrand: brand,
          });
          return setStep("confirm");
        }
        setMessage("That's a web link, not a filament code.");
        return setStep("scan");
      }
      const p = parseScan(s.text);
      if (p.kind === "label") {
        setMessage(`${showCode(p.code)} is a SpoolBook label. Scan the box or spool's own barcode first${opt.qr ? "; you'll scan the sticker next" : ""}.`);
        return setStep("scan");
      }
      codes = [s.text];
      lines = s.lines ?? [];
      read = s.text;
    }

    // Check saved packs first for any scanned barcode or printed code.
    const combinedCodes = cleanCodes([...extraKept, ...codes]);
    for (const c of combinedCodes) {
      const hitPack = findPack(w, c);
      if (hitPack) {
        setKeptCodes([]);
        setBrandLink(null);
        setMatchedPack({ pack: hitPack, code: c });
        return setStep("pack-known");
      }
    }

    let id = identify(w, maker ? [maker, ...combinedCodes] : combinedCodes, lines, hex);
    if (brandLink) setBrandLink(null);
    // Also check if a parsed SKU matches a saved pack.
    if (id.label.sku) {
      const hitPack = findPack(w, id.label.sku);
      if (hitPack) {
        setKeptCodes([]);
        setMatchedPack({ pack: hitPack, code: id.label.sku });
        return setStep("pack-known");
      }
    }

    const rememberCodes = cleanCodes([...extraKept, ...id.productCodes, ...codes.filter((c) => parseScan(c).kind === "gtin")]);

    // Multi-roll box: ask to confirm/edit the pack and NEVER teach its code to one single color.
    if (id.isPack) {
      const bestReagent = id.candidates[0]?.r ?? null;
      setKeptCodes(rememberCodes);
      setPending({ id, read, codes: rememberCodes, chips, chipFacts });
      setPackReagent(bestReagent);
      setPackRows(draftRowsFromLabel(id.label, (name) => findPackColorHex(w, bestReagent, name)));
      setPackEditing(false);
      setPackChangingFilament(false);
      setPackFocusRow(null);
      return setStep("pack-confirm");
    }

    // Unknown barcode without label text: prompt "Read the label" in Label mode while keeping the code.
    const isCodeOnly = s.kind === "code" && !id.candidates.length;
    if (isCodeOnly && codes.length === 1) {
      const hit = findBarcode(w, codes[0]);
      if (hit) {
        id = { ...id, candidates: [{ r: hit.r, color: hit.color, hex: hit.hex, score: 100, why: ["known code"], sure: true }] };
      } else {
        setKeptCodes(rememberCodes);
        setPending({ id, read, codes: rememberCodes, chips, chipFacts, unknownBarcode: true });
        return setStep("confirm");
      }
    }

    setKeptCodes([]);
    setPending({ id, read, codes: id.productCodes.length ? id.productCodes : rememberCodes, chips, chipFacts });
    setStep("confirm");
  };

  // ---- confirmed: on to the optional steps ----
  const accept = (r: ResolvedReagent, color: string, hex?: string, look?: Item["look"]) => {
    if (!pending) return;
    // Never teach a pack's code to one single color.
    const teachCodes = pending.id.isPack ? [] : cleanCodes([...keptCodes, ...pending.codes]);
    const it: Item = {
      n: ++seq.current,
      r,
      color,
      hex,
      look,
      codes: teachCodes,
      chips: pending.chips,
      chipFacts: pending.chipFacts,
      details: opt.sameDetails ? opt.details : blankSticky(),
      place: opt.place || homeShelf(ws)?.id || "",
    };
    setKeptCodes([]);
    setCurrent(it);
    next(it, "confirm");
  };

  // ---- pack confirmed: save pack (with all codes) and add each spool with its own steps ----
  // The ids come in the pack's own order; the page's list of spools may not have caught up yet.
  const beginPackSpools = (newIds: string[], pack: PackRecord, w: Workshop) => {
    const queue: PackQueueItem[] = [];
    const rolls = pack.items.flatMap((it) => Array.from({ length: Math.max(0, it.count) }, () => it));
    newIds.forEach((id, i) => {
      const it = rolls[i];
      const r = it && w.reagentById.get(it.reagent_id);
      if (r) queue.push({ id, reagent: r, color: it.color, hex: it.hex, chips: [], place: opt.place || homeShelf(w)?.id || "" });
    });
    setSaved((prev) => [...prev, ...newIds]);
    setMatchedPack(null);
    setPending(null);
    setKeptCodes([]);
    if (!queue.length || colorsOnly) {
      return setStep("saved");
    }
    setPackQueue(queue);
    setPackIndex(0);
    if (opt.qr) return setStep("pack-spool-label");
    if (!opt.samePlace) return setStep("pack-spool-place");
    setStep("saved");
  };

  const confirmKnownPack = async (packRec: StoredRecord<PackRecord>) => {
    setBusy(true);
    setMessage(null);
    try {
      const w = wsRef.current;
      const extra = stickyExtra({ ...opt.details, put: opt.samePlace ? opt.place : "" }, w);
      const ids = await addPack(w, packRec.record, extra);
      await w.reload();
      nat?.haptic("success").catch(() => {});
      beginPackSpools(ids, packRec.record, w);
    } catch (e) {
      setMessage(`Could not add pack: ${String(e).replace(/^Error: /, "")}`);
    } finally {
      setBusy(false);
    }
  };

  const confirmNewPack = async () => {
    if (!packReagent) {
      setMessage("Pick a filament for this box first.");
      return;
    }
    if (!canConfirmPack(true, packRows)) {
      setMessage("Name every color in this box first.");
      return;
    }
    const validRows = packRows.filter((row) => row.color.trim() && row.count > 0);
    setBusy(true);
    setMessage(null);
    try {
      const w = wsRef.current;
      const allCodes = cleanCodes([...keptCodes, ...(pending?.codes ?? [])]);
      const itemsToSave: PackItem[] = validRows.map((row) => ({
        reagent_id: packReagent.id,
        color: row.color.trim(),
        ...(row.hex ? { hex: row.hex } : {}),
        count: Math.max(1, Math.round(row.count)),
        ...(row.weight_g ? { weight_g: row.weight_g } : {}),
      }));
      const totalRolls = itemsToSave.reduce((n, it) => n + it.count, 0);
      const packName = `${packReagent.reagent.brand} ${packReagent.reagent.name} ${itemsToSave.map((x) => x.color).join(" / ")} ${totalRolls}-pack`;
      const pack: PackRecord = {
        id: newPackId(w, packName),
        name: packName,
        codes: allCodes,
        items: itemsToSave,
      };
      await api.saveRecord("pack", pack);
      const extra = stickyExtra({ ...opt.details, put: opt.samePlace ? opt.place : "" }, w);
      const ids = await addPack(w, pack, extra);
      await w.reload();
      nat?.haptic("success").catch(() => {});
      beginPackSpools(ids, pack, w);
    } catch (e) {
      setMessage(`Could not save pack: ${String(e).replace(/^Error: /, "")}`);
    } finally {
      setBusy(false);
    }
  };

  const advancePackQueue = (from: "label" | "place") => {
    if (from === "label" && !opt.samePlace) {
      return setStep("pack-spool-place");
    }
    const nextIdx = packIndex + 1;
    if (nextIdx < packQueue.length) {
      setPackIndex(nextIdx);
      if (opt.qr) return setStep("pack-spool-label");
      if (!opt.samePlace) return setStep("pack-spool-place");
    }
    setStep("saved");
  };

  const linkPackChip = async (pq: PackQueueItem, uid: string, facts?: TagFacts) => {
    const w = wsRef.current;
    const have = chipLabel(w, uid);
    if (have) await assignLabel(have, { kind: "spool", id: pq.id });
    else await newLabels([{ kind: "spool", id: pq.id }], { aliases: [`nfc:${uid}`] });
    await w.reload();
    setPackQueue((q) =>
      q.map((x, i) =>
        i === packIndex ? { ...x, chips: [...x.chips, uid], chipFacts: x.chipFacts ?? facts } : x,
      ),
    );
  };

  const linkSide = async (pq: PackQueueItem, uid: string, facts?: TagFacts) => {
    try {
      await linkPackChip(pq, uid, facts);
      advancePackQueue("label");
    } catch (e) {
      setMessage(String(e).replace(/^Error: /, ""));
    }
  };

  const onPackSpoolLabel = async (s: Scanned) => {
    const pq = packQueue[packIndex];
    if (!pq) return;
    setSideTry((n) => n + 1);
    setMessage(null);
    setDiffConfirm(null);
    const w = wsRef.current;
    if (s.kind === "chip") {
      try {
        const owner = findChipLabel(w.labels, s.uid);
        if (owner?.record.target?.kind === "spool" && owner.record.target.id !== pq.id) {
          setMessage(`That tag is already on ${spoolOwnerName(w, owner.record.target.id)}.`);
          return;
        }
        const facts = tagFacts(s.tag);
        await linkPackChip(pq, s.uid, facts);
        if (nat && pq.chips.length === 0) {
          return setStep("pack-spool-second-chip");
        }
        return advancePackQueue("label");
      } catch (e) {
        setMessage(String(e).replace(/^Error: /, ""));
        return;
      }
    }
    const text = s.kind === "code" ? s.text : s.kind === "label" ? (s.codes[0]?.text ?? "") : "";
    const p = parseScan(text);
    if (p.kind !== "label") {
      setMessage("That isn't a SpoolBook label. Scan the QR sticker you just put on it, or tap its chip, or skip.");
      return;
    }
    const l = w.labels.find((x) => x.record.id === p.code);
    if (!l) {
      setMessage(`Label ${showCode(p.code)} isn't from this library.`);
      return;
    }
    if (l.record.target && !isSpent(w, l)) {
      setMessage(`Label ${showCode(p.code)} is already in use. Use a fresh sticker, or skip.`);
      return;
    }
    await assignLabel(l, { kind: "spool", id: pq.id });
    await w.reload();
    setPackQueue((q) => q.map((x, i) => (i === packIndex ? { ...x, label: p.code } : x)));
    advancePackQueue("label");
  };

  const onPackSpoolPlace = async (placeId: string) => {
    const pq = packQueue[packIndex];
    if (!pq) return;
    setBusy(true);
    try {
      const w = wsRef.current;
      const sp = w.spools.find((x) => x.record.id === pq.id);
      if (sp && placeId) {
        await updateSpool(sp, { location: { place: placeId } });
        await w.reload();
      }
      setPackQueue((q) => q.map((x, i) => (i === packIndex ? { ...x, place: placeId } : x)));
      advancePackQueue("place");
    } catch (e) {
      setMessage(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const ORDER: Step[] = ["confirm", "second-chip", "label", "details", "place", "added"];
  const next = (it: Item, from: Step) => {
    const i = ORDER.indexOf(from);
    for (const st of ORDER.slice(i + 1)) {
      if (st === "second-chip" && (it.chips.length !== 1 || !nat || colorsOnly)) continue;
      if (st === "label" && (!opt.qr || colorsOnly)) continue;
      if (st === "details" && (opt.sameDetails || colorsOnly)) continue;
      if (st === "place" && (opt.samePlace || colorsOnly)) continue;
      if (st === "added") {
        setItems((x) => [...x, it]);
        setCurrent(null);
        setPending(null);
        setDiffConfirm(null);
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
          for (const uid of it.chips) {
            // One label per chip: reuse (and move) the one it already has, never a second.
            const have = chipLabel(wsRef.current, uid);
            if (have) await assignLabel(have, { kind: "spool", id });
            else await newLabels([{ kind: "spool", id }], { aliases: [`nfc:${uid}`] });
          }
          if (it.label || it.chips.length) await wsRef.current.reload();
        }
      }
      setSaved((prev) => [...prev, ...ids]);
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
        footer={<button className="btn primary big wide" onClick={() => {
          handed = null;
          if (first) onScan(first, []);
          else setStep("scan");
        }}>{first ? "Start with what you scanned" : "Start scanning"}</button>}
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
        <ScanWindow key={`scan-${seq.current}-${items.length}-${sideTry}`} prompt="Scan the barcode, read the label, or read its chip." onScan={(s) => onScan(s, [])} />
      </Flow>
    );
  }

  if (step === "read-label") {
    return (
      <Flow
        title={title}
        step="Read the box label"
        onClose={() => setStep("scan")}
      >
        {keptCodes.length > 0 && <div className="small muted">Keeping barcode: {keptCodes.join(", ")}</div>}
        {message && <div className="notice">{message}</div>}
        <ScanWindow
          key={`read-label-${keptCodes.join(",")}`}
          prompt="Aim at the main filament label and tap Read this label."
          startMode="label"
          autoOpen={!!nat}
          chip={false}
          onScan={(s) => onScan(s, keptCodes)}
        />
      </Flow>
    );
  }

  if (step === "pack-known" && matchedPack) {
    const p = matchedPack.pack.record;
    const count = packCount(p);
    return (
      <Flow
        title={title}
        step={`Known pack${counter}`}
        onClose={close}
        footer={
          <>
            <button className="btn primary big wide" disabled={busy} onClick={() => confirmKnownPack(matchedPack.pack)}>
              {busy ? "Adding…" : `Yes, add ${count} spool${count === 1 ? "" : "s"}`}
            </button>
            <button className="btn big wide" disabled={busy} onClick={() => { setMatchedPack(null); setStep("scan"); }}>
              Scan again
            </button>
          </>
        }
      >
        {message && <div className="notice error">{message}</div>}
        <div className="flow-card column">
          <b>{p.name}</b>
          <span>This box has {packSummary(ws, p)}. Right?</span>
          <span className="small muted">Matched code: {matchedPack.code}</span>
        </div>
      </Flow>
    );
  }

  if (step === "pack-confirm" && pending) {
    const allCodes = cleanCodes([...keptCodes, ...pending.codes]);
    const totalSpools = packDraftTotal(packRows);
    const codesLine = packCodesLabel(allCodes);
    const ready = canConfirmPack(!!packReagent, packRows);
    const showAllSame = canApplyAllSameColor(packRows);
    const catalogColors = packEditing && packReagent ? packCatalogColors(ws, packReagent) : [];
    return (
      <Flow
        title={title}
        step={`Multi-roll box${counter}`}
        onClose={close}
        footer={
          <div className="pack-confirm-foot">
            <button className="btn primary big wide pack-confirm-btn" disabled={busy || !ready} onClick={confirmNewPack}>
              {busy ? "Saving…" : "Yes, add these spools"}
            </button>
            <button
              className="linkish small pack-rescan-btn"
              disabled={busy}
              onClick={() => {
                setPending(null);
                setKeptCodes([]);
                setPackChangingFilament(false);
                setPackFocusRow(null);
                setStep("scan");
              }}
            >
              Scan again
            </button>
          </div>
        }
      >
        {message && <div className="notice error">{message}</div>}
        <div className="flow-card column pack-head-card">
          <div className="pack-filament-row">
            {packReagent ? (
              <>
                <b className="pack-filament-name">{packReagent.reagent.brand} {packReagent.reagent.name}</b>
                <button
                  className="btn small-btn pack-change-btn"
                  disabled={busy}
                  onClick={() => setPackChangingFilament((v) => !v)}
                >
                  {packChangingFilament ? "Done" : "Change filament"}
                </button>
              </>
            ) : (
              <span className="small warn-text">Pick which filament this box is below.</span>
            )}
          </div>
          {codesLine && <span className="small muted pack-codes">{codesLine}</span>}
          {(!packReagent || packChangingFilament) && (
            <FilamentSearch
              ws={ws}
              filamentOnly
              onPick={(r) => {
                setPackReagent(r);
                setPackChangingFilament(false);
                setPackRows((rows) =>
                  rows.map((row) => ({
                    ...row,
                    hex: row.hex ?? findPackColorHex(ws, r, row.color),
                  })),
                );
              }}
            />
          )}
        </div>
        <div className="flow-card column pack-rows-card">
          <div className="pack-list-head">
            <b>{totalSpools} spool{totalSpools === 1 ? "" : "s"} in this box</b>
            <button
              className="btn small-btn pack-edit-btn"
              disabled={busy}
              onClick={() => {
                setPackEditing((v) => !v);
                setPackFocusRow(null);
              }}
            >
              {packEditing ? "Done editing" : "Change colors or counts"}
            </button>
          </div>
          <div className="pack-draft-list">
            {packRows.map((row, i) => {
              const name = row.color.trim();
              const hasColor = name.length > 0;
              const dotHex = row.hex ?? (hasColor ? findPackColorHex(ws, packReagent, name) : undefined);
              const suggestions =
                packEditing && packFocusRow === i && catalogColors.length > 0
                  ? catalogColors
                      .filter((c) => !name || c.name.toLowerCase().includes(name.toLowerCase()))
                      .slice(0, 12)
                  : [];
              return (
                <div key={i} className={`pack-draft-item${hasColor ? "" : " missing"}`}>
                  <div className="pack-draft-row">
                    <span
                      className={`pack-dot${hasColor ? "" : " missing"}`}
                      style={hasColor ? { background: dotHex ?? "var(--ink-3)" } : undefined}
                      aria-hidden="true"
                    />
                    <div className="pack-row-main">
                      {packEditing ? (
                        <input
                          className="pack-color-input"
                          value={row.color}
                          autoFocus={packFocusRow === i}
                          onFocus={() => setPackFocusRow(i)}
                          onChange={(e) => {
                            const val = e.target.value;
                            setPackRows((rows) =>
                              rows.map((x, j) =>
                                j === i ? { ...x, color: val, hex: findPackColorHex(ws, packReagent, val) } : x,
                              ),
                            );
                          }}
                          placeholder="Color not read"
                          aria-label={`Color ${i + 1}`}
                        />
                      ) : hasColor ? (
                        <span className="pack-color-name">{name}</span>
                      ) : (
                        <button
                          className="pack-missing-btn"
                          disabled={busy}
                          onClick={() => {
                            setPackEditing(true);
                            setPackFocusRow(i);
                          }}
                        >
                          Color not read
                        </button>
                      )}
                    </div>
                    <div className="pack-stepper">
                      <button
                        className="btn pack-step-btn"
                        disabled={busy || row.count <= 1}
                        onClick={() => setPackRows((rows) => stepPackRowCount(rows, i, -1))}
                        aria-label={`Fewer ${name || `color ${i + 1}`}`}
                      >
                        −
                      </button>
                      <span className="pack-count-val" aria-live="polite">{row.count}</span>
                      <button
                        className="btn pack-step-btn"
                        disabled={busy || row.count >= 20}
                        onClick={() => setPackRows((rows) => stepPackRowCount(rows, i, 1))}
                        aria-label={`More ${name || `color ${i + 1}`}`}
                      >
                        +
                      </button>
                    </div>
                    {packEditing && packRows.length > 1 && (
                      <button
                        className="btn pack-remove-btn"
                        disabled={busy}
                        onClick={() => {
                          setPackRows((rows) => rows.filter((_, j) => j !== i));
                          setPackFocusRow(null);
                        }}
                        aria-label={`Remove ${name || `color ${i + 1}`}`}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  {suggestions.length > 0 && (
                    <div className="pack-color-picks">
                      {suggestions.map((c) => (
                        <button
                          key={c.name}
                          className="chip"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setPackRows((rows) =>
                              rows.map((x, j) => (j === i ? { ...x, color: c.name, hex: c.hex } : x)),
                            );
                            setPackFocusRow(null);
                          }}
                        >
                          <span className="label-swatch" style={{ background: c.hex ?? "#ccc" }} />
                          {c.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {showAllSame && (
            <button
              className="btn pack-same-btn"
              disabled={busy}
              onClick={() => {
                setPackRows((rows) => applyAllSameColor(rows));
                setPackFocusRow(null);
              }}
            >
              All the same color
            </button>
          )}
          {packEditing && (
            <button
              className="btn pack-add-btn"
              disabled={busy}
              onClick={() => {
                const nextIdx = packRows.length;
                setPackRows((rows) => [...rows, { color: "", count: 1, weight_g: pending.id.label.weight_g }]);
                setPackFocusRow(nextIdx);
              }}
            >
              + Add color
            </button>
          )}
        </div>
      </Flow>
    );
  }

  if (step === "pack-spool-label" && packQueue[packIndex]) {
    const pq = packQueue[packIndex];
    return (
      <Flow
        title={title}
        step={`Spool ${packIndex + 1} of ${packQueue.length}: label or chip`}
        onClose={close}
        footer={<button className="btn big wide" onClick={() => advancePackQueue("label")}>Skip, no label for this one</button>}
      >
        <div className="flow-card">
          <Spool color={{ name: pq.color, hex: pq.hex }} size={40} traits={pq.reagent.reagent.traits} />
          <div className="flow-card-text">
            <b>{pq.reagent.reagent.brand} {pq.reagent.reagent.name} {pq.color}</b>
            <span className="small muted">Spool {packIndex + 1} of {packQueue.length} from the box</span>
          </div>
        </div>
        {message && <div className="notice">{message}</div>}
        <ScanWindow key={`pack-${packIndex}-${sideTry}`} prompt="Stick a SpoolBook QR label on this spool and scan it, or tap its NFC chip." onScan={onPackSpoolLabel} />
      </Flow>
    );
  }

  if (step === "pack-spool-second-chip" && packQueue[packIndex]) {
    const pq = packQueue[packIndex];
    return (
      <Flow
        title={title}
        step={`Spool ${packIndex + 1} of ${packQueue.length}: other side`}
        onClose={close}
        footer={<button className="btn big wide" onClick={() => { setDiffConfirm(null); setMessage(null); advancePackQueue("label"); }}>Skip</button>}
      >
        <div className="flow-card">
          <Spool color={{ name: pq.color, hex: pq.hex }} size={40} traits={pq.reagent.reagent.traits} />
          <div className="flow-card-text">
            <b>{pq.reagent.reagent.brand} {pq.reagent.reagent.name} {pq.color}</b>
            <span className="small muted">First tag: ···{chipLast4(pq.chips[0] ?? "")}</span>
          </div>
        </div>
        {message && <div className="notice">{message}</div>}
        {diffConfirm ? (
          <div className="flow-card column warn">
            <b>{diffConfirm.message}</b>
            <div className="flow-foot-row">
              <button className="btn primary big" onClick={diffConfirm.onYes}>Yes, same spool</button>
              <button className="btn big" onClick={() => setDiffConfirm(null)}>No, tap another</button>
            </div>
          </div>
        ) : (
          <ScanWindow
            key={`side-${sideTry}`}
            chipOnly
            prompt="Tap the tag on the other side"
            onScan={async (s) => {
              setSideTry((n) => n + 1);
              if (s.kind !== "chip") return;
              setMessage(null);
              const w = wsRef.current;
              const owner = findChipLabel(w.labels, s.uid);
              const ownerSpoolId = owner?.record.target?.kind === "spool" ? owner.record.target.id : undefined;
              const check = checkSecondChip({
                firstUids: pq.chips,
                newUid: s.uid,
                firstFacts: pq.chipFacts,
                newFacts: tagFacts(s.tag),
                ownerSpoolId,
                ownerName: ownerSpoolId ? spoolOwnerName(w, ownerSpoolId) : undefined,
                currentSpoolId: pq.id,
              });
              if (check.kind === "same_tag" || check.kind === "other_spool") {
                setMessage(check.message);
                return;
              }
              const facts = tagFacts(s.tag);
              if (check.kind === "diff_facts") {
                setDiffConfirm({
                  message: check.message,
                  onYes: async () => {
                    setDiffConfirm(null);
                    await linkSide(pq, s.uid, facts);
                  },
                });
                return;
              }
              await linkSide(pq, s.uid, facts);
            }}
          />
        )}
      </Flow>
    );
  }

  if (step === "pack-spool-place" && packQueue[packIndex]) {
    const pq = packQueue[packIndex];
    return (
      <Flow
        title={title}
        step={`Spool ${packIndex + 1} of ${packQueue.length}: where does it go?`}
        onClose={close}
      >
        <div className="flow-card">
          <Spool color={{ name: pq.color, hex: pq.hex }} size={40} traits={pq.reagent.reagent.traits} />
          <div className="flow-card-text">
            <b>{pq.reagent.reagent.brand} {pq.reagent.reagent.name} {pq.color}</b>
            <span className="small muted">
              {[pq.label && `label ${showCode(pq.label)}`, pq.chips.length > 0 && (pq.chips.length === 1 ? "chip" : `${pq.chips.length} chips`)].filter(Boolean).join(" · ") || `Spool ${packIndex + 1} of ${packQueue.length}`}
            </span>
          </div>
        </div>
        {message && <div className="notice error">{message}</div>}
        <PlaceStep ws={ws} value={pq.place} onDone={(p) => onPackSpoolPlace(p)} />
      </Flow>
    );
  }

  if (step === "second-chip" && current) {
    return (
      <Flow
        title={title}
        step="Tap the tag on the other side"
        onClose={close}
        footer={<button className="btn big wide" onClick={() => { setDiffConfirm(null); setMessage(null); next(current, "second-chip"); }}>Skip</button>}
      >
        <ItemLine ws={ws} it={current} />
        {message && <div className="notice">{message}</div>}
        {diffConfirm ? (
          <div className="flow-card column warn">
            <b>{diffConfirm.message}</b>
            <div className="flow-foot-row">
              <button className="btn primary big" onClick={diffConfirm.onYes}>Yes, same spool</button>
              <button className="btn big" onClick={() => setDiffConfirm(null)}>No, tap another</button>
            </div>
          </div>
        ) : (
          <ScanWindow
            key={`side-${sideTry}`}
            chipOnly
            prompt="Tap the tag on the other side"
            onScan={(s) => {
              setSideTry((n) => n + 1);
              if (s.kind !== "chip") return;
              setMessage(null);
              const w = wsRef.current;
              const owner = findChipLabel(w.labels, s.uid);
              const ownerSpoolId = owner?.record.target?.kind === "spool" ? owner.record.target.id : undefined;
              const check = checkSecondChip({
                firstUids: current.chips,
                newUid: s.uid,
                firstFacts: current.chipFacts,
                newFacts: tagFacts(s.tag),
                ownerSpoolId,
                ownerName: ownerSpoolId ? spoolOwnerName(w, ownerSpoolId) : undefined,
              });
              if (check.kind === "same_tag" || check.kind === "other_spool") {
                setMessage(check.message);
                return;
              }
              const earlier = inThisRound(s.uid);
              if (earlier) return setMessage(roundMessage(earlier));
              if (check.kind === "diff_facts") {
                setDiffConfirm({
                  message: check.message,
                  onYes: () => {
                    setDiffConfirm(null);
                    next({ ...current, chips: [...current.chips, s.uid] }, "second-chip");
                  },
                });
                return;
              }
              next({ ...current, chips: [...current.chips, s.uid] }, "second-chip");
            }}
          />
        )}
      </Flow>
    );
  }

  if (step === "confirm" && pending) {
    return (
      <Flow title={title} step={`Is this correct?${counter}`} onClose={close}>
        {message && <div className="notice">{message}</div>}
        <Confirm
          ws={ws}
          pending={pending}
          nat={!!nat}
          onPick={accept}
          onReadLabel={() => { setMessage(null); setStep("read-label"); }}
          onRescan={() => { setKeptCodes([]); setBrandLink(null); setStep("scan"); }}
          onChip={async () => {
            try {
              const tag = await nat!.readTag();
              if (!tag.uid) return;
              const earlier = inThisRound(tag.uid);
              if (earlier) return setMessage(roundMessage(earlier));
              const w = wsRef.current;
              const owner = findChipLabel(w.labels, tag.uid);
              const ownerSpoolId = owner?.record.target?.kind === "spool" ? owner.record.target.id : undefined;
              const check = checkSecondChip({
                firstUids: pending.chips,
                newUid: tag.uid,
                firstFacts: pending.chipFacts,
                newFacts: tagFacts(tag),
                ownerSpoolId,
                ownerName: ownerSpoolId ? spoolOwnerName(w, ownerSpoolId) : undefined,
              });
              if (check.kind === "same_tag" || check.kind === "other_spool") {
                setMessage(check.message);
                return;
              }
              setMessage(null);
              setPending({ ...pending, chips: [...pending.chips, tag.uid], chipFacts: pending.chipFacts ?? tagFacts(tag) });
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
            const nextCodes = cleanCodes([...pending.codes, ...t]);
            setPending({ ...pending, codes: nextCodes });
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
      <label>Bought on<DateInput value={v.purchased} onChange={(x) => set("purchased", x)} /></label>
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
  const bits = [ws.colorsOnly ? "" : place, it.label && `label ${showCode(it.label)}`, it.chips.length > 0 && (it.chips.length === 1 ? "chip" : `${it.chips.length} chips`), stickySummary({ ...it.details, put: "" }, ws)].filter(Boolean);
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

/** "Is this correct?": the best guess and why, other guesses, Read the label, or search. */
function Confirm(props: {
  ws: Workshop;
  pending: Pending;
  nat: boolean;
  onPick: (r: ResolvedReagent, color: string, hex?: string, look?: Item["look"]) => void;
  onReadLabel: () => void;
  onRescan: () => void;
  onChip: () => void;
  onBarcode: () => void;
}) {
  const { ws, pending } = props;
  const c = pending.id.candidates;
  const [searching, setSearching] = useState(!c.length && !pending.unknownBarcode && !pending.makerBrand);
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
      {!c.length && pending.makerBrand && (
        <div className="flow-card column">
          <b>{makerBoxMessage(pending.makerBrand)}</b>
          <button className="btn primary big wide" onClick={props.onReadLabel}>Read the label</button>
        </div>
      )}
      {!c.length && pending.unknownBarcode && (
        <div className="flow-card column">
          <b>SpoolBook doesn't know this barcode yet</b>
          <span className="small muted">Code {pending.read} will be kept when you read the main label.</span>
          <button className="btn primary big wide" onClick={props.onReadLabel}>Read the label</button>
        </div>
      )}
      {!c.length && !pending.unknownBarcode && !pending.makerBrand && (
        <div className="notice">SpoolBook doesn't know {pending.read} yet. Find it below and it'll be remembered.</div>
      )}
      <div className="flow-foot-row">
        <button className="btn big" onClick={() => setSearching(!searching)}>{searching ? "Hide search" : "Something else…"}</button>
        <button className="btn big" onClick={props.onRescan}>Scan again</button>
      </div>
      {searching && <FilamentSearch ws={ws} onPick={props.onPick} />}
      {props.nat && (
        <div className="flow-extra">
          {pending.chips.length > 0 ? <span className="small">✓ {pending.chips.length === 1 ? "Chip" : `${pending.chips.length} chips`} read: {pending.chips.length === 1 ? "it'll" : "they'll"} find this spool too.</span> : <button className="btn" onClick={props.onChip}>Read its chip too</button>}
          {pending.codes.length ? <span className="small">✓ Code {pending.codes.join(", ")} will be remembered.</span> : <button className="btn" onClick={props.onBarcode}>Scan its barcode too</button>}
        </div>
      )}
    </>
  );
}

/** Pick a filament and color from the catalog (or just the filament when filamentOnly is set). */
function FilamentSearch(props: {
  ws: Workshop;
  filamentOnly?: boolean;
  onPick: (r: ResolvedReagent, color: string, hex?: string, look?: Item["look"]) => void;
}) {
  const { ws, filamentOnly } = props;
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
  const r = filamentOnly ? undefined : ws.reagentById.get(rid);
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
          <button
            key={x.id}
            className="flow-row"
            onClick={() => (filamentOnly ? props.onPick(x, "") : setRid(x.id))}
          >
            <div className="flow-card-text"><b>{x.reagent.brand} {x.reagent.name}</b>{mine.has(x.id) && <span className="small muted">Yours</span>}</div>
          </button>
        ))}
      </div>
    </div>
  );
}
