import PageHelpLink from "../components/PageHelpLink";
import { chipLabel, describeTag, linkChip } from "../runeSpool";
import { otherSideSpools } from "../tools/resolve";
import { chipLast4, liveChipUids } from "../twoSidedTags.pure";
import { ChipDump, dumpTag } from "../components/ChipDump";
import { useEffect, useRef, useState } from "react";
import { api, inDemo } from "../api";
import { priceCheck } from "../ledger";
import type { ColorPattern, Companion, LabelRecord, LabelTarget, ResolvedReagent, SpoolRecord, StashFilament, StoredRecord } from "../types";
import { useWorkshop, type Workshop } from "../workshop";
import Spool from "../components/Spool";
import LabelPrinter, { type LabelJob } from "../components/LabelPrinter";
import CameraScanner, { beep, FORMAT_NAME } from "../components/CameraScanner";
import {
  addSpools,
  feedSlots,
  isAt,
  loadSpool,
  sameColor,
  spoolColor,
  spoolState,
  storeSpool,
  today,
  updateSpool,
  useUpSpool,
  whereIs,
  type SpoolRec,
} from "../spools";
import { native, visionFormat, type NativeScanEvent } from "../native";
import { identify, isWebLink, makerBoxMessage, makerFromWebLink, type Candidate, type Identified } from "../identify";
import { addPack, findPack, packSummary } from "../packs";
import { PackCard, PackEditor } from "../components/Packs";
import { assignLabel, describeTarget, findBarcode, isSpent, labelOf, newLabels, parseLabelText, parseScan, showCode } from "../labels";
import { planSensorMove, sensorLast4 } from "../sensors.pure";
import DateInput from "../components/DateInput";
import { StoreInput } from "../components/StoreInput";


export type Mode = "move" | "dried" | "opened" | "used" | "look" | "add";
const MODES: { id: Mode; label: string; hint: string }[] = [
  { id: "move", label: "Move", hint: "Scan a spool, then where it goes. Or scan a location or slot first, then spools to put there." },
  { id: "dried", label: "Dried today", hint: "Scan spools to mark them dried today." },
  { id: "opened", label: "Opened today", hint: "Scan spools to mark them opened today." },
  { id: "used", label: "Used up", hint: "Scan spools that ran out." },
  { id: "look", label: "Look up", hint: "Scan anything to see what it is." },
];

/** What the last scan is waiting on. */
type Held =
  | { kind: "spool"; id: string; /** More spools from the same scan, waiting for their labels. */ rest?: string[] }
  | { kind: "dest"; target: LabelTarget }
  | { kind: "sensor"; id: string; name?: string; model?: string; targetPlaceId?: string }
  | { kind: "blank"; code: string }
  | { kind: "gtin"; gtin: string }
  /** A box of several spools (a pack you taught it). */
  | { kind: "pack"; id: string; code: string }
  /** Teaching or changing a pack. */
  | { kind: "packEdit"; code?: string; id?: string }
  /** What the computer worked out from everything on a label: the user confirms. */
  | { kind: "guess"; id: Identified; code: string }
  /** A label that's already on something, scanned for a new spool: the user picks. */
  | { kind: "conflict"; code: string; spool: { id: string; rest?: string[] } }
  /** An unlinked maker's tag matching a filament the user owns (sure match only). */
  | { kind: "makerTag"; uid: string; summary: string; candidate: Candidate; spools: string[]; codes: string[] }
  | null;

interface LogEntry {
  n: number;
  text: string;
  ok: boolean;
  undo?: () => Promise<void>;
  /** The same message again: counted, not repeated. */
  times?: number;
}

/**
 * Scan station: a USB or Bluetooth barcode scanner (they type like a keyboard),
 * the webcam, or typing a code. Moves spools, marks them dried, adds new ones
 * from their barcode, and links blank labels.
 */
const touch = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
const phoneNow = () => typeof matchMedia !== "undefined" && matchMedia("(max-width: 599px)").matches;

export default function ScanPage(props: { bulk?: boolean; initial?: string; startMode?: Mode }) {
  const ws = useWorkshop();
  const wsRef = useRef(ws);
  wsRef.current = ws;
  const bulk = !!props.bulk;
  // A label link opened on a phone (/L/<code>) starts by looking it up.
  const [mode, setMode] = useState<Mode>(bulk ? "add" : props.initial ? "look" : (props.startMode ?? "move"));
  const [perScan, setPerScan] = useState(1);
  const [labelEach, setLabelEach] = useState(true);
  const [batch, setBatch] = useState<string[]>([]);
  // Values that apply to every spool added, kept between scans (and visits) until changed.
  const [sticky, setStickyState] = useState<Sticky>(loadSticky);
  const clearSticky = () => {
    setStickyState(blankSticky());
    try {
      localStorage.removeItem(STICKY_KEY);
    } catch {
      /* nothing saved */
    }
  };
  const setSticky = (k: keyof Sticky, v: string) => {
    const n = { ...sticky, [k]: v };
    setStickyState(n);
    try {
      localStorage.setItem(STICKY_KEY, JSON.stringify(n));
    } catch {
      /* private window: just not remembered */
    }
  };
  const [text, setText] = useState("");
  const [held, setHeld] = useState<Held>(null);
  const [chipDump, setChipDump] = useState("");
  const [log, setLog] = useState<LogEntry[]>([]);
  const [busy, setBusy] = useState(false);
  // On a phone the camera is the scanner: start with it open.
  const [camera, setCamera] = useState(() => typeof matchMedia !== "undefined" && matchMedia("(max-width: 599px) and (pointer: coarse)").matches);
  const [printing, setPrinting] = useState<LabelJob | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // On a touch screen, focusing the box pops up the keyboard over the camera: only a scanner gun needs it.
  const focusInput = () => {
    if (!touch) input.current?.focus();
  };
  const seq = useRef(0);

  const say = (t: string, ok = true, undo?: () => Promise<void>) => {
    setLog((l) =>
      l[0] && l[0].text === t && l[0].ok === ok && !undo && !l[0].undo
        ? [{ ...l[0], times: (l[0].times ?? 1) + 1 }, ...l.slice(1)]
        : [{ n: ++seq.current, text: t, ok, undo }, ...l].slice(0, 30),
    );
    beep(ok);
  };

  // Fresh records at the time of an action (the list reloads after every change).
  const spoolById = (id: string) => wsRef.current.spools.find((s) => s.record.id === id);
  const nameOf = (s: SpoolRecord) => {
    const r = wsRef.current.reagentById.get(s.reagent_id)?.reagent;
    return `${r ? `${r.brand} ${r.name}` : s.reagent_id} ${s.color}`;
  };

  /** Puts a spool somewhere, with an undo that puts it back. */
  const move = async (s: SpoolRec, t: LabelTarget): Promise<string> => {
    const w = wsRef.current;
    const before = s.record;
    if (t.kind === "place") {
      await storeSpool(w.places, s, t.id);
    } else {
      const c = w.companions.find((x) => x.record.id === t.id)?.record;
      if (!c) throw new Error("That printer isn't in your library any more.");
      let feed = t.feed;
      let slot = t.slot;
      if (t.kind === "companion") {
        // A printer's own label: the first empty slot.
        const free = feedSlots(c).find((x) => !w.spools.some((o) => !o.record.emptied && isAt(o.record, c, x.feed.id, x.slot)));
        if (!free) throw new Error(`${c.nickname} has no empty slot. Scan the slot's own label to swap.`);
        feed = free.feed.id;
        slot = free.slot;
      }
      await loadSpool(w.spools, w.places, s, c, feed!, slot ?? 1);
    }
    await w.reload();
    const undo = async () => {
      const now = spoolById(before.id);
      if (now) {
        const saved = await api.saveRecord("spool", before, now.path, now.version);
        wsRef.current.patchRecord("spool", saved);
      }
    };
    const d = describe(t);
    say(`${nameOf(before)} → ${d.title}${d.sub && t.kind !== "place" ? `, ${d.sub}` : ""}`, true, undo);
    return "";
  };
  const describe = (t: LabelTarget) => describeTarget(wsRef.current, t);

  const stamp = async (s: SpoolRec, m: Mode) => {
    const before = s.record;
    if (m === "used") await useUpSpool(s);
    else await updateSpool(s, m === "dried" ? { dried: today() } : { opened: today() });
    await wsRef.current.reload();
    say(`${nameOf(before)}: ${m === "used" ? "used up" : m === "dried" ? "dried today" : "opened today"}`, true, async () => {
      const now = spoolById(before.id);
      if (now) {
        const saved = await api.saveRecord("spool", before, now.path, now.version);
        wsRef.current.patchRecord("spool", saved);
      }
    });
  };

  /** Adds spools for a scanned (or just taught) barcode. */
  const addScanned = async (r: ResolvedReagent, color: string, hex?: string, teach?: string | string[]) => {
    const w = wsRef.current;
    const n = bulk ? perScan : 1;
    const name = `${r.reagent.brand} ${r.reagent.name} ${color}`;
    // A spool still waiting for its label is fine: print one for it later.
    const skipped = bulk && labelEach && held?.kind === "spool" ? 1 + (held.rest?.length ?? 0) : 0;
    const ids = await addFromBarcode(w, r, color, hex, n, teach, bulk ? stickyExtra(sticky, w) : {});
    await w.reload();
    if (w.colorsOnly) return say(`${name} is on your list.`);
    setBatch((b) => [...b, ...ids]);
    setHeld(ids.length ? { kind: "spool", id: ids[0], rest: ids.slice(1) } : null);
    const what = n > 1 ? `${n} spools of ${name}` : name;
    const next = bulk
      ? labelEach
        ? n > 1
          ? `Scan ${n} blank labels, one for each, or the next barcode.`
          : "Scan a blank label for it, or the next barcode."
        : "Scan the next barcode."
      : "Scan a blank label to stick on it, or where it goes.";
    return say(`Added ${what}.${skipped ? ` (The last one${skipped > 1 ? "s" : ""} went without a label.)` : ""} ${next}`, true, async () => {
      for (const id of ids) {
        const now = spoolById(id);
        if (now) await api.deleteRecord(now.path, now.version);
      }
      setBatch((b) => b.filter((x) => !ids.includes(x)));
      await wsRef.current.reload();
    });
  };

  /** Adds a spool for each roll in a pack, ready for a label each. */
  const addPackScanned = async (id: string, total?: number) => {
    const w = wsRef.current;
    const p = w.packs.find((x) => x.record.id === id);
    if (!p) return say("That pack isn't in your library any more.", false);
    const extra = bulk ? stickyExtra(sticky, w) : {};
    const ids = await addPack(w, p.record, extra, total);
    await w.reload();
    if (w.colorsOnly) {
      setHeld(null);
      return say(`${p.record.name}: its colors are on your list.`);
    }
    setBatch((b) => [...b, ...ids]);
    setHeld(ids.length ? { kind: "spool", id: ids[0], rest: ids.slice(1) } : null);
    const next = bulk && !labelEach ? "Scan the next barcode." : `Scan ${ids.length} blank labels, one for each roll, or the next barcode.`;
    return say(`Added ${ids.length} spool${ids.length === 1 ? "" : "s"} from ${p.record.name}. ${next}`, true, async () => {
      for (const sid of ids) {
        const now = spoolById(sid);
        if (now) await api.deleteRecord(now.path, now.version);
      }
      setBatch((b) => b.filter((x) => !ids.includes(x)));
      await wsRef.current.reload();
    });
  };

  const handle = async (raw: string, format?: string) => {
    const w = wsRef.current;
    // Already asking about this code: the camera just read it again.
    if ((held?.kind === "guess" && held.code === raw.trim()) || (held?.kind === "gtin" && held.gtin === raw.trim()) || ((held?.kind === "pack" || held?.kind === "packEdit") && held.code === raw.trim())) return;
    let scan = parseScan(raw);
    if (scan.kind === "unknown" && isWebLink(scan.text)) {
      const brand = makerFromWebLink(scan.text);
      return say(brand ? makerBoxMessage(brand) : "That's a web link, not a filament code.", false);
    }
    // A pack's box: several spools under one code.
    const boxCode = scan.kind === "gtin" ? scan.gtin : scan.kind === "unknown" ? scan.text : "";
    const pack = boxCode ? findPack(w, boxCode) : undefined;
    if (pack) {
      setHeld({ kind: "pack", id: pack.record.id, code: boxCode });
      const what = `${boxCode} is the pack ${pack.record.name} (${packSummary(w, pack.record)})`;
      return say(mode === "look" ? `${what}.` : `${what}. Check it below, then add them.`);
    }
    // A product code you taught it (like Anycubic's SKU AHPLCY-107) works like a barcode.
    if (scan.kind === "unknown" && findBarcode(w, scan.text)) scan = { kind: "gtin", gtin: scan.text };
    let code = scan.kind === "label" ? scan.code : "";
    if (scan.kind === "unknown") {
      // Someone else's code, like the serial on a filament box's sticker. It
      // can stand in for a label: scanning it then finds that spool.
      const key = scan.text.toLowerCase();
      const known = w.labels.find((l) => l.record.aliases?.some((a) => a.toLowerCase() === key));
      const what = `${format && FORMAT_NAME[format] ? `${FORMAT_NAME[format]} ` : ""}"${scan.text}"`;
      if (known) code = known.record.id;
      else if (held?.kind === "spool" && spoolById(held.id)) {
        // Waiting for a label: this code becomes that spool's label.
        const s = spoolById(held.id)!;
        const [made] = await newLabels([{ kind: "spool", id: s.record.id }], { aliases: [scan.text] });
        await w.reload();
        const rest = held.rest ?? [];
        if (rest.length) setHeld({ kind: "spool", id: rest[0], rest: rest.slice(1) });
        else setHeld(mode === "move" ? held : null);
        const no = s.record.id.match(/-(\d+)$/)?.[1];
        return say(`${what} is now the label for ${nameOf(s.record)}${no ? ` #${no}` : ""}: scanning it finds this spool.${rest.length ? ` ${rest.length} more to label.` : ""}`, true, async () => {
          const rec = (await api.listRecords<LabelRecord>("label")).records.find((r) => r.record.id === made.id);
          if (rec) await api.deleteRecord(rec.path, rec.version);
          await wsRef.current.reload();
        });
      } else {
        if (await tryIdentify(scan.text)) return;
        // Maybe a maker's product code: offer to teach it, like an unknown barcode.
        if (/^[a-z0-9][a-z0-9._/-]{3,31}$/i.test(scan.text)) setHeld({ kind: "gtin", gtin: scan.text });
        return say(
          `Read ${what}. It isn't a SpoolBook label or a product barcode (UPC/EAN). If it's the maker's product code (SKU), pick the filament below and SpoolBook will know it next time. If it's unique to one box or spool (a serial number), add or scan that spool first, then scan this code to make it the spool's label.`,
          false,
        );
      }
    }

    if (scan.kind === "sensor") {
      const existingPlace = w.places.find((p) => p.record.sensor?.id === scan.id);
      let sName = existingPlace?.record.sensor?.name;
      let sModel = existingPlace?.record.sensor?.model;
      if (!sName && api.bleHeard) {
        try {
          const ble = await api.bleHeard();
          const added = ble.added.find((a) => a.id === scan.id);
          const heard = ble.heard.find((h) => h.id === scan.id || h.added_id === scan.id);
          sName = added?.name ?? heard?.name ?? undefined;
          sModel = added?.model ?? heard?.model ?? undefined;
        } catch {
          // Offline or BLE unavailable; fall back to ID.
        }
      }
      const last4 = sensorLast4(scan.id);
      const label = sName || (last4 ? `Sensor ${last4}` : scan.id);
      setHeld({ kind: "sensor", id: scan.id, name: label, model: sModel });
      return say(
        existingPlace
          ? `${label} (in ${existingPlace.record.name}). Scan a box label to move it.`
          : `${label}. Scan a box label to put it in.`,
      );
    }

    if (scan.kind === "gtin") {
      const hit = findBarcode(w, scan.gtin);
      if (!hit) {
        if (await tryIdentify(scan.gtin)) return;
        setHeld({ kind: "gtin", gtin: scan.gtin });
        return say(`Barcode ${scan.gtin} isn't in the catalog yet. Pick what it is below and SpoolBook will remember it.`, false);
      }
      if (mode === "look") {
        const have = w.spools.filter((s) => s.record.reagent_id === hit.r.id && !s.record.emptied && s.record.color.toLowerCase() === hit.color.toLowerCase()).length;
        return say(`${scan.gtin}: ${hit.r.reagent.brand} ${hit.r.reagent.name} ${hit.color}. ${have ? `You have ${have === 1 ? "1 spool" : `${have} spools`}.` : "You have none yet."}`);
      }
      return addScanned(hit.r, hit.color, hit.hex);
    }

    const l = w.labels.find((x) => x.record.id === code);
    if (!l) return say(`Label ${showCode(code)} isn't from this library.`, false);
    // A label left on a used-up spool counts as blank: it's free to reuse.
    const t = isSpent(w, l) ? undefined : l.record.target;

    if (!t) {
      // A blank label: link it to the spool just scanned or added, or ask.
      if (held?.kind === "spool") {
        const s = spoolById(held.id);
        if (s) {
          await assignLabel(l, { kind: "spool", id: s.record.id });
          await w.reload();
          const rest = held.rest ?? [];
          if (rest.length) setHeld({ kind: "spool", id: rest[0], rest: rest.slice(1) });
          else setHeld(mode === "move" ? held : null);
          const no = s.record.id.match(/-(\d+)$/)?.[1];
          const called = l.record.aliases?.[0] ? `The code ${l.record.aliases[0]}` : `Label ${showCode(l.record.id)}`;
          return say(`${called} is now on ${nameOf(s.record)}${no ? ` #${no}` : ""}.${rest.length ? ` ${rest.length} more to label.` : ""}`);
        }
      }
      setHeld({ kind: "blank", code: l.record.id });
      return say(`Label ${showCode(l.record.id)} is blank. Pick what it's stuck on below.`);
    }

    // Bulk add, waiting for a label for the new spool, and this one is in use: ask.
    if (mode === "add" && held?.kind === "spool" && !(t.kind === "spool" && t.id === held.id)) {
      const d = describe(t);
      setHeld({ kind: "conflict", code: l.record.id, spool: { id: held.id, rest: held.rest } });
      return say(`Label ${showCode(l.record.id)} is already on ${d.title}${d.sub ? `, ${d.sub}` : ""}. Choose where it belongs below.`, false);
    }

    if (mode === "look" || mode === "add") {
      const d = describe(t);
      setHeld(t.kind === "spool" ? { kind: "spool", id: t.id } : { kind: "dest", target: t });
      return say(`${scan.kind === "unknown" ? scan.text : showCode(l.record.id)}: ${d.title}${d.sub ? `, ${d.sub}` : ""}`);
    }

    if (t.kind === "spool") {
      const s = spoolById(t.id);
      if (!s) return say("That spool isn't in your library any more.", false);
      if (mode !== "move") return stamp(s, mode);
      if (held?.kind === "dest") return move(s, held.target); // destination first: keep it for the next spool
      setHeld({ kind: "spool", id: s.record.id });
      return say(`${nameOf(s.record)}: now scan where it goes.`);
    }
    // A place, slot or printer.
    if (held?.kind === "sensor" && t.kind === "place") {
      const place = w.places.find((p) => p.record.id === t.id);
      const last4 = sensorLast4(held.id);
      const label = held.name || (last4 ? `Sensor ${last4}` : held.id);
      setHeld({ ...held, targetPlaceId: t.id });
      return say(`Put ${label} in ${place?.record.name ?? t.id}? Confirm below.`);
    }
    if (mode === "move" && held?.kind === "spool") {
      const s = spoolById(held.id);
      setHeld(null);
      if (s) return move(s, t);
    }
    setHeld({ kind: "dest", target: t });
    const d = describe(t);
    return say(`${d.title}${d.sub ? `, ${d.sub}` : ""}: scan spools to put here.`);
  };

  /** A still of the camera's whole picture, when the camera is open. */
  const grab = useRef<(() => Promise<Blob>) | null>(null);
  const skipIdentify = useRef(false);
  /** What the iPhone app's scanner saw with the last code. */
  const phoneSaw = useRef<{ codes: string[]; lines: string[]; at: number } | null>(null);
  const nat = native();

  // In the iPhone app, the phone's own scanner sits above the page while the camera is on.
  useEffect(() => {
    if (!nat || !camera) return;
    const onScan = (e: Event) => {
      const d = (e as CustomEvent<NativeScanEvent>).detail;
      phoneSaw.current = { codes: d.codes.map((c) => c.text), lines: d.lines, at: Date.now() };
      if (d.kind === "label") {
        applyReadingRef.current({ codes: d.codes.map((c) => visionFormat(c.format, c.text)), lines: d.lines }).catch((x) => say(String(x).replace(/^Error: /, ""), false));
      } else if (d.codes[0]) {
        const c = visionFormat(d.codes[0].format, d.codes[0].text);
        submitRef.current(c.text, c.format);
      }
    };
    const onStop = () => setCamera(false);
    window.addEventListener("spoolbook-scan", onScan);
    window.addEventListener("spoolbook-scan-stop", onStop);
    nat.startScanning("codes").catch((x) => {
      say(String(x).replace(/^Error: /, ""), false);
      setCamera(false);
    });
    return () => {
      window.removeEventListener("spoolbook-scan", onScan);
      window.removeEventListener("spoolbook-scan-stop", onStop);
      nat.stopScanning().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera]);

  /** The iPhone app reads a spool's NFC chip: its ID can stand in for a label. */
  const readChip = async () => {
    if (!nat) return;
    try {
      const tag = await nat.readTag();
      if (tag.cancelled || !tag.uid) return;
      setChipDump(dumpTag(tag));
      const link = tag.records?.find((r) => r.uri && parseScan(r.uri).kind === "label")?.uri;
      if (link) return submitRef.current(link);
      const code = `nfc:${tag.uid}`;
      const w = wsRef.current;
      const known = w.labels.some((l) => l.record.aliases?.some((a) => a.toLowerCase() === code.toLowerCase()));
      const opt = tag.records?.some((r) => /openprinttag/i.test(r.type)) ? " It carries OpenPrintTag data (reading that comes later)." : "";
      if (known || held?.kind === "spool") {
        skipIdentify.current = true;
        await submitRef.current(code).finally(() => (skipIdentify.current = false));
        if (opt) say(opt.trim());
        return;
      }
      // What the chip says about its filament (OpenSpool, Anycubic ACE), to help pick it.
      const says = describeTag(tag);
      if (says.unread) {
        say(says.summary, false);
        return;
      }
      const what = says.empty || says.closed ? "" : ` It says: ${says.summary}.`;
      if (!says.empty && !says.closed) {
        const { spools, best, codes } = otherSideSpools(w, tag);
        if (best) {
          if (spools.length > 0) {
            setHeld({
              kind: "makerTag",
              uid: tag.uid,
              summary: says.summary,
              candidate: best,
              spools: spools.map((x) => x.record.id),
              codes,
            });
            say(`Read tag ···${chipLast4(tag.uid)}.${what} Link it to the other side of a spool you have, or add a new spool.`);
            return;
          }
        }
      }
      say(`Read the ${tag.model ?? tag.kind ?? "NFC"} chip ${tag.uid}.${what} It isn't linked to a spool yet: scan or add the spool, then read the chip again to link it.${opt}`, false);
    } catch (x) {
      say(String(x).replace(/^Error: /, ""), false);
    }
  };

  /**
   * An unknown code: the computer reads everything on the label in view (all
   * codes and the printed words) and works out what it is. True when it
   * found something to offer.
   */
  const tryIdentify = async (code: string, image?: Blob): Promise<boolean> => {
    if (skipIdentify.current) return false;
    // The iPhone app's scanner already read the text around the code: no need to ask the computer.
    const seen = phoneSaw.current;
    if (!image && seen && Date.now() - seen.at < 5000 && seen.lines.length) {
      return offer(code, identify(wsRef.current, [code, ...seen.codes], seen.lines));
    }
    if (!api.canReadLabels || (!image && !grab.current)) return false;
    try {
      const r = await api.readLabel(image ?? (await grab.current!()));
      return offer(code, identify(wsRef.current, [code, ...r.codes.map((c) => c.text)], r.lines));
    } catch {
      return false;
    }
  };
  const offer = (code: string, id: Identified): boolean => {
    if (!id.candidates.length) return false;
    const best = id.candidates[0];
    setHeld({ kind: "guess", id, code });
    say(`Read ${code}. It looks like ${best.r.reagent.brand} ${best.r.reagent.name} ${best.color} (${best.why.join(", ")}). Check it below.`);
    return true;
  };

  /** The user confirmed a guess: remember its codes (unless it's a multi-roll box), and add the spools. */
  const confirm = async (c: Candidate, id: Identified) => {
    const w = wsRef.current;
    if (id.isPack) {
      const code = id.productCodes.find((x) => !isWebLink(x));
      setHeld({ kind: "packEdit", code });
      return say(`This looks like a multi-roll box${id.label.colors?.length ? ` (${id.label.colors.join(", ")})` : ""}. Save it as a pack so its code isn't tied to one color.`);
    }
    const codes = id.productCodes.filter((x) => !isWebLink(x) && !findBarcode(w, x));
    setHeld(null);
    if (mode === "look") {
      await addFromBarcode(w, c.r, c.color, c.hex, 0, codes);
      await w.reload();
      return say(`Got it: ${c.r.reagent.brand} ${c.r.reagent.name} ${c.color}.${codes.length ? ` SpoolBook will know ${codes.join(" and ")} next time.` : ""}`);
    }
    await addScanned(c.r, c.color, c.hex, codes);
    if (id.serial && !(bulk && labelEach)) say(`Tip: scan ${id.serial} (the box's own code) to make it this spool's label.`);
  };

  const submit = async (raw: string, format?: string) => {
    if (!raw.trim() || busy) return;
    setBusy(true);
    try {
      await handle(raw, format);
    } catch (e) {
      say(String(e).replace(/^Error: /, ""), false);
    } finally {
      setBusy(false);
      setText("");
      focusInput();
    }
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const applyReadingRef = useRef<(r: { codes: { text: string; format: string }[]; lines: string[] }) => Promise<void>>(async () => {});

  /** The computer reads the aiming box when the phone's own reader can't (Apple Vision, through the Hub). */
  const assistRead = async (image: Blob) => {
    const r = await api.readLabel(image);
    const c = r.codes[0];
    return c ? visionFormat(c.format, c.text) : null;
  };

  /** A photo of a maker's label, read by the computer: says what it reads, then acts on the best code in it. */
  const readLabel = async (image: Blob) => applyReading(await api.readLabel(image));
  const applyReading = async (r: { codes: { text: string; format: string }[]; lines: string[] }) => {
    const t = parseLabelText(r.lines);
    const kg = t.weight_g ? (t.weight_g >= 1000 ? `${t.weight_g / 1000} kg` : `${t.weight_g} g`) : "";
    const parts = [
      t.sku && `SKU ${t.sku}`,
      t.material,
      t.color,
      kg,
      t.diameter && `${t.diameter} mm`,
      t.temps && `${t.temps[0]}–${t.temps[1]} °C`,
      t.sn && `S/N ${t.sn}`,
      ...r.codes.map((c) => `${c.format.replace(/^VNBarcodeSymbology/, "")} ${c.text}`),
    ].filter(Boolean);
    if (!parts.length) {
      return say(r.lines.length ? `No code in the label's text ("${r.lines.slice(0, 3).join(" / ")}").` : "No text or codes found. Get closer, keep it sharp and avoid glare.", false);
    }
    say(`The label reads: ${parts.join(" · ")}`);
    const w = wsRef.current;
    const id = identify(w, r.codes.map((c) => c.text), r.lines);
    const known = (x?: string) => !!x && (parseScan(x).kind !== "unknown" || !!findBarcode(w, x) || w.labels.some((l) => l.record.aliases?.some((a) => a.toLowerCase() === x.toLowerCase())));
    const codes = r.codes.map((c) => c.text);
    // Something that already means a spool or a filament; else a serial for a spool waiting
    // for its label; else the product code (taught once if new).
    const pick =
      [...codes, t.sn].find(known) ??
      (held?.kind === "spool" ? (t.sn ?? codes.find((c) => parseScan(c).kind === "unknown")) : undefined) ??
      t.sku;
    if (pick && (known(pick) || held?.kind === "spool")) return submitRef.current(pick);
    // Not a code SpoolBook knows: work it out from everything on the label.
    if (offer(t.sku ?? codes[0] ?? "the label", id)) return;
    const fallback = pick ?? codes[0];
    if (fallback) {
      skipIdentify.current = true;
      await submitRef.current(fallback).finally(() => (skipIdentify.current = false));
    }
  };

  applyReadingRef.current = applyReading;

  const linkBlank = async (target: LabelTarget) => {
    if (held?.kind !== "blank") return;
    const l = ws.labels.find((x) => x.record.id === held.code);
    if (!l) return;
    const other = labelOf(ws.labels, target);
    await assignLabel(l, target);
    await ws.reload();
    const d = describe(target);
    say(`Label ${showCode(l.record.id)} is now on ${d.title}${d.sub ? `, ${d.sub}` : ""}${other ? ` (it already had ${showCode(other.record.id)}; both work)` : ""}.`);
    setHeld(null);
    focusInput();
  };

  /** Settles a label conflict: move the label to the new spool, or leave it. */
  const settle = async (move: boolean) => {
    if (held?.kind !== "conflict") return;
    const { code, spool } = held;
    const l = ws.labels.find((x) => x.record.id === code);
    const s = spoolById(spool.id);
    if (move && l && s) {
      await assignLabel(l, { kind: "spool", id: s.record.id });
      await ws.reload();
      const rest = spool.rest ?? [];
      setHeld(rest.length ? { kind: "spool", id: rest[0], rest: rest.slice(1) } : null);
      say(`Label ${showCode(code)} moved to ${nameOf(s.record)}.`);
    } else {
      setHeld({ kind: "spool", ...spool });
      say(`Label ${showCode(code)} stays where it was. Scan another label for the new spool, or the next barcode.`);
    }
    focusInput();
  };

  const heldCard = heldView(ws, held);

  // Look up the label a phone's camera app opened, once the library has loaded.
  const ranInitial = useRef(false);
  useEffect(() => {
    if (!props.initial || ranInitial.current || !ws.labels.length) return;
    ranInitial.current = true;
    handle(props.initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.initial, ws.labels.length]);

  return (
    <>
      <div className="page-head">
        <h1>{bulk ? (ws.colorsOnly ? "Bulk add colors" : "Bulk add spools") : "Scan station"}</h1>
        <PageHelpLink slug="filaments-and-spools" heading={bulk ? "adding-filaments-and-spools" : "scan-station"} />
        <span className="muted small">USB or Bluetooth scanner, webcam, or type a code</span>
        <button className="btn phone-hide" onClick={() => setPrinting({ kind: "blank" })} disabled={!ws.status?.library}>Print labels…</button>
      </div>
      <div className="scan-page">
        <div className="scan-main">
          {bulk ? (
            <>
              <div className="muted small scan-about" style={{ marginBottom: 8 }}>
                {ws.colorsOnly
                  ? "Scan the barcode on each box or spool to add its filament and color to your list."
                  : labelEach
                    ? "Scan a spool's barcode, then a blank label to stick on it. Then the next barcode. Skip the label any time."
                    : "Scan the barcode on each box or spool. Each scan adds a spool."}
              </div>
              {!ws.colorsOnly && (
                <div className="bulk-opts">
                  <label className="check">
                    <input type="checkbox" checked={labelEach} onChange={(e) => setLabelEach(e.target.checked)} /> Link a QR label to each
                  </label>
                  <label className="check">
                    Spools per scan
                    <input type="number" min={1} max={20} value={perScan} onChange={(e) => setPerScan(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} style={{ width: 56 }} />
                  </label>
                </div>
              )}
              {!ws.colorsOnly && (
                <details className="sticky-bar" open={!phoneNow()}>
                  <summary className="sticky-title">
                    Applies to every scan{" "}
                    <span className="muted small">· {stickySummary(sticky, ws) || "stays set until you change it"}</span>
                    {Object.values(sticky).some(Boolean) && (
                      <button className="linkish small" style={{ marginLeft: 8 }} onClick={(e) => { e.preventDefault(); clearSticky(); }}>Clear all</button>
                    )}
                  </summary>
                  <div className="sticky-fields">
                    <label>Price each ({ws.currency})<input type="number" min={0} step="any" value={sticky.price} onChange={(e) => setSticky("price", e.target.value)} placeholder="–" /></label>
                    {sticky.price && priceCheck(ws, Number(sticky.price), 1000) && <span className="small warn-text">{priceCheck(ws, Number(sticky.price), 1000)}</span>}
                    <label>Bought from<StoreInput value={sticky.store} onChange={(x) => setSticky("store", x)} placeholder="–" /></label>
                    <label>
                      Bought on
                      <DateInput value={sticky.purchased} onChange={(x) => setSticky("purchased", x)} />
                    </label>
                    <label>Lot or batch<input value={sticky.lot} onChange={(e) => setSticky("lot", e.target.value)} placeholder="–" /></label>
                    <label>
                      Put them
                      <select value={sticky.put} onChange={(e) => setSticky("put", e.target.value)}>
                        <option value="">On the shelf</option>
                        {ws.places.map((p) => (
                          <option key={p.record.id} value={p.record.id}>In {p.record.name}</option>
                        ))}
                      </select>
                    </label>
                  </div>
                </details>
              )}
            </>
          ) : (
            <>
              <div className="seg" role="tablist" aria-label="What a scan does">
                {MODES.filter((m) => !ws.colorsOnly || m.id === "look").map((m) => (
                  <button key={m.id} className={mode === m.id ? "on" : ""} onClick={() => { setMode(m.id); setHeld(null); focusInput(); }}>
                    {m.label}
                  </button>
                ))}
              </div>
              <div className="muted small scan-about" style={{ margin: "6px 0 10px" }}>{MODES.find((m) => m.id === mode)?.hint}</div>
            </>
          )}
          <form
            className="scan-input"
            onSubmit={(e) => {
              e.preventDefault();
              submit(text);
            }}
          >
            <input
              ref={input}
              autoFocus={!touch}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Scan now, or type a label code like K7Q2MX"
              aria-label="Scan or type a code"
              disabled={!ws.status?.library}
            />
            <button className="btn primary" disabled={busy || !text.trim()}>Go</button>
            <button type="button" className={`btn ${camera ? "on" : ""}`} onClick={() => setCamera(!camera)}>
              {camera ? "Stop camera" : "Use camera"}
            </button>
          </form>
          {nat && (
            <div className="scan-tools native-tools">
              <button className="btn" onClick={readChip}>Read a spool's chip</button>
              {chipDump && <ChipDump text={chipDump} />}
              {camera && <span className="small muted">The scanner is above. Use Barcode to scan a code, or switch to Label and tap Read this label.</span>}
            </div>
          )}
          {camera && !nat && <CameraScanner grab={grab} onScan={(t, f) => submitRef.current(t, f)} onLabel={api.canReadLabels ? readLabel : undefined} assist={api.canReadLabels ? assistRead : undefined} />}

          {heldCard && (
            <div className="scan-held">
              {heldCard}
              {held?.kind === "sensor" && held.targetPlaceId && (() => {
                const targetPlace = ws.places.find((p) => p.record.id === held.targetPlaceId);
                const last4 = sensorLast4(held.id);
                const label = held.name || (last4 ? `Sensor ${last4}` : held.id);
                if (!targetPlace) return null;
                return (
                  <button
                    className="btn primary"
                    disabled={busy}
                    onClick={() => {
                      setBusy(true);
                      (async () => {
                        const rawPlaces = ws.places.map((p) => p.record);
                        const changes = planSensorMove(
                          rawPlaces,
                          { source: "ble", id: held.id, name: label, ...(held.model ? { model: held.model } : {}) },
                          targetPlace.record.id,
                        );
                        for (const ch of changes) {
                          const existing = ws.places.find((p) => p.record.id === ch.place.id);
                          if (!existing) continue;
                          const saved = await api.saveRecord("place", ch.place, existing.path, existing.version);
                          ws.patchRecord("place", saved);
                        }
                        await ws.reload();
                        say(`${label} is now in ${targetPlace.record.name}.`);
                        setHeld(null);
                      })()
                        .catch((e) => say(String(e).replace(/^Error: /, ""), false))
                        .finally(() => { setBusy(false); focusInput(); });
                    }}
                  >
                    Put this sensor in {targetPlace.record.name}
                  </button>
                );
              })()}
              {held?.kind === "blank" && <BlankLinker ws={ws} onPick={linkBlank} />}
              {held?.kind === "conflict" && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button className="btn primary" disabled={busy} onClick={() => settle(true)}>Move it to the new spool</button>
                  <button className="btn" disabled={busy} onClick={() => settle(false)}>Keep it where it is</button>
                </div>
              )}
              {held?.kind === "pack" && (() => {
                const p = ws.packs.find((x) => x.record.id === held.id);
                return p ? (
                  <PackCard
                    ws={ws}
                    pack={p}
                    busy={busy}
                    lookOnly={mode === "look"}
                    onEdit={() => setHeld({ kind: "packEdit", id: held.id, code: held.code })}
                    onAdd={(total) => {
                      setBusy(true);
                      addPackScanned(held.id, total)
                        .catch((e) => say(String(e).replace(/^Error: /, ""), false))
                        .finally(() => { setBusy(false); focusInput(); });
                    }}
                  />
                ) : null;
              })()}
              {held?.kind === "packEdit" && (
                <PackEditor
                  ws={ws}
                  code={held.code}
                  existing={held.id ? ws.packs.find((x) => x.record.id === held.id) : undefined}
                  canAdd={mode !== "look"}
                  onCancel={() => { setHeld(null); focusInput(); }}
                  onSaved={(p, add) => {
                    setBusy(true);
                    (async () => {
                      await ws.reload();
                      say(`Saved the pack ${p.record.name}${p.record.codes.length ? `: scanning ${p.record.codes.join(" or ")} adds ${packSummary(ws, p.record)}` : ""}.`);
                      if (add) {
                        // The reload above hasn't reached this render yet: add from the record just saved.
                        wsRef.current = { ...wsRef.current, packs: [...wsRef.current.packs.filter((x) => x.record.id !== p.record.id), p] };
                        await addPackScanned(p.record.id, p.record.price);
                      } else setHeld({ kind: "pack", id: p.record.id, code: held.code ?? p.record.codes[0] ?? "" });
                    })()
                      .catch((e) => say(String(e).replace(/^Error: /, ""), false))
                      .finally(() => { setBusy(false); focusInput(); });
                  }}
                />
              )}
              {held?.kind === "gtin" && (
                <TeachBarcode
                  ws={ws}
                  gtin={held.gtin}
                  onPack={() => setHeld({ kind: "packEdit", code: held.gtin })}
                  onPick={(r, color, hex) => {
                    const gtin = held.gtin;
                    setBusy(true);
                    addScanned(r, color, hex, gtin)
                      .catch((e) => say(String(e).replace(/^Error: /, ""), false))
                      .finally(() => { setBusy(false); focusInput(); });
                  }}
                />
              )}
              {held?.kind === "makerTag" && (
                <MakerTagCard
                  ws={ws}
                  held={held}
                  busy={busy}
                  onLinkSpool={(spoolId) => {
                    const uid = held.uid;
                    const s = spoolById(spoolId);
                    if (!s) return;
                    setBusy(true);
                    (async () => {
                      const w = wsRef.current;
                      const prevLabel = chipLabel(w, uid);
                      const prevTarget = prevLabel?.record.target;
                      await linkChip(w, s.record, uid);
                      await w.reload();
                      setHeld(null);
                      say(`Linked tag ···${chipLast4(uid)} to ${nameOf(s.record)} #${s.record.id.match(/-(\d+)$/)?.[1] ?? ""}.`, true, async () => {
                        const lbl = chipLabel(wsRef.current, uid);
                        if (lbl) {
                          await assignLabel(lbl, prevTarget);
                          await wsRef.current.reload();
                        }
                      });
                    })()
                      .catch((e) => say(String(e).replace(/^Error: /, ""), false))
                      .finally(() => { setBusy(false); focusInput(); });
                  }}
                  onAddSpool={() => {
                    const { candidate, uid, codes } = held;
                    setBusy(true);
                    (async () => {
                      const w = wsRef.current;
                      const ids = await addFromBarcode(w, candidate.r, candidate.color, candidate.hex, 1, codes);
                      await w.reload();
                      if (ids[0]) {
                        const s = spoolById(ids[0]);
                        if (s) await linkChip(wsRef.current, s.record, uid);
                        await wsRef.current.reload();
                      }
                      setHeld(null);
                      say(`Added ${candidate.r.reagent.brand} ${candidate.r.reagent.name} ${candidate.color} and linked tag ···${chipLast4(uid)}.`);
                    })()
                      .catch((e) => say(String(e).replace(/^Error: /, ""), false))
                      .finally(() => { setBusy(false); focusInput(); });
                  }}
                />
              )}
              {held?.kind === "guess" && (
                <GuessCard
                  ws={ws}
                  guess={held}
                  busy={busy}
                  onPick={(c) => {
                    const id = held.id;
                    setBusy(true);
                    confirm(c, id)
                      .catch((e) => say(String(e).replace(/^Error: /, ""), false))
                      .finally(() => { setBusy(false); focusInput(); });
                  }}
                  onOther={() => setHeld({ kind: "gtin", gtin: held.id.productCodes[0] ?? held.code })}
                />
              )}
              <button className="btn small-btn" onClick={() => setHeld(null)}>Clear</button>
            </div>
          )}

          <div className="scan-log">
            {log.length === 0 && <div className="muted small">Scans show up here, newest first. Each one can be undone.</div>}
            {log.map((e) => (
              <div key={e.n} className={`scan-line ${e.ok ? "" : "bad"}`}>
                <span>{e.ok ? "✓" : "!"}</span>
                <span style={{ flex: 1 }}>{e.text}{e.times ? <b className="muted"> ×{e.times}</b> : null}</span>
                {e.undo && (
                  <button
                    className="btn small-btn"
                    onClick={async () => {
                      const u = e.undo!;
                      setLog((l) => l.map((x) => (x.n === e.n ? { ...x, undo: undefined, text: `${x.text} (undone)` } : x)));
                      await u();
                    }}
                  >
                    Undo
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
        <div className="scan-side">
          {bulk && !ws.colorsOnly && <BatchSummary ws={ws} ids={batch} onPrint={(ids) => setPrinting({ kind: "spools", ids })} onClear={() => { setBatch([]); setHeld(null); }} />}
          <h3>Getting started</h3>
          {bulk ? (
            <ol className="small">
              <li>Scan the product barcode (UPC/EAN) on a box or spool. Each scan adds a spool to My filaments.</li>
              <li>Want QR labels? Print a sheet of blanks first, then scan one right after each barcode. Or skip them and print labels for the batch at the end.</li>
              <li>A barcode SpoolBook doesn't know yet? Pick the filament and color once, and it's remembered for next time.</li>
              <li>Bought several of the same? Set spools per scan, then scan that many labels.</li>
            </ol>
          ) : (
          <ol className="small">
            <li>Print a sheet of blank labels (<b>Print labels…</b>), or labels for your printer slots and locations.</li>
            <li>Stick one on a spool and scan it. SpoolBook asks what it's on, once.</li>
            <li>After that, scan a spool then a slot or location to move it.</li>
          </ol>
          )}
          <div className="small muted">
            A USB or Bluetooth barcode scanner types what it reads, so just keep this box focused. Product barcodes (UPC/EAN) add new spools from the catalog.
            A phone scanner comes with the SpoolBook Hub.
          </div>
          <div className="small muted" style={{ marginTop: 8 }}>
            {ws.labels.length} label{ws.labels.length === 1 ? "" : "s"} in this library, {ws.labels.filter((l) => !l.record.target).length} still blank.
          </div>
        </div>
      </div>
      {printing && <LabelPrinter job={printing} onClose={() => setPrinting(null)} />}
    </>
  );
}

export interface Sticky {
  price: string;
  store: string;
  purchased: string;
  lot: string;
  /** A place id, or "" for the shelf. */
  put: string;
}
const STICKY_KEY = "spoolbook.bulkAdd.sticky";
export const blankSticky = (): Sticky => ({ price: "", store: "", purchased: "", lot: "", put: "" });
function loadSticky(): Sticky {
  const blank = blankSticky();
  try {
    return { ...blank, ...JSON.parse(localStorage.getItem(STICKY_KEY) ?? "{}") };
  } catch {
    return blank;
  }
}
/** The sticky values as fields for a new spool. */
/** The values set, in a few words: "24 each · Amazon · in Dry box". */
export function stickySummary(st: Sticky, ws: Workshop): string {
  const place = ws.places.find((x) => x.record.id === st.put)?.record.name;
  return [
    st.price.trim() && `${st.price.trim()} ${ws.currency} each`,
    st.store.trim(),
    st.purchased,
    st.lot.trim() && `lot ${st.lot.trim()}`,
    place && `in ${place}`,
  ].filter(Boolean).join(" · ");
}

export function stickyExtra(st: Sticky, ws: Workshop): Partial<SpoolRecord> {
  const out: Partial<SpoolRecord> = {};
  const p = Number(st.price);
  if (st.price.trim() && Number.isFinite(p) && p >= 0) out.price = p;
  if (st.store.trim()) out.store = st.store.trim();
  if (st.purchased) out.purchased = st.purchased;
  if (st.lot.trim()) out.lot = st.lot.trim();
  if (st.put && ws.places.some((x) => x.record.id === st.put)) {
    out.location = { place: st.put };
    out.moved = today();
  }
  return out;
}

/**
 * Adds spools (and the filament and color to your list) from a product
 * barcode. `teach` is a barcode the catalog doesn't know, remembered on the
 * color. Returns the new spools' ids.
 */
/** Adds n spools (0: just remember the filament and color), teaching it the codes read off the box. */
export async function addFromBarcode(ws: Workshop, r: ResolvedReagent, color: string, hex?: string, n = 1, teachCodes?: string | string[], extra: Partial<SpoolRecord> = {}, look?: { hexes?: string[]; pattern?: ColorPattern }): Promise<string[]> {
  // Read it fresh: the page's copy can be out of date (changed on another device), and
  // trusting it could skip the save and leave the new spool with no filament to show under.
  const st: StoredRecord<StashFilament> | undefined = (await api.listRecords<StashFilament>("stash_filament")).records.find((x) => x.record.id === r.id || x.record.reagent_id === r.id);
  const has = st?.record.colors.find((c) => sameColor(c.name, color));
  const codes = (typeof teachCodes === "string" ? [teachCodes] : (teachCodes ?? [])).filter(Boolean);
  const teach = codes[0];
  const fresh = codes.filter((t) => !has?.gtins?.includes(t));
  if (!has || fresh.length) {
    const colors = has
      ? st!.record.colors.map((c) => (c === has ? { ...c, gtins: [...(c.gtins ?? []), ...fresh] } : c))
      : [...(st?.record.colors ?? []), { name: color, hex, ...(look?.hexes && look.hexes.length > 1 ? { hexes: look.hexes, pattern: look.pattern ?? "split" } : {}), spools: 0, ...(codes.length ? { gtins: codes } : {}) }];
    const record: StashFilament = st ? { ...st.record, colors } : { id: r.id, reagent_id: r.id, colors };
    await api.saveRecord("stash_filament", record, st?.path, st?.version);
  }
  if (ws.colorsOnly || n < 1) return [];
  const before = new Set(ws.spools.map((s) => s.record.id));
  await addSpools(ws.spools, r, r.id, { name: color }, n, { ...(teach ? { gtin: teach } : {}), ...extra });
  const after = (await api.listRecords<SpoolRecord>("spool")).records;
  return after.filter((s) => !before.has(s.record.id)).map((s) => s.record.id).sort((a, b) => spoolNum(a) - spoolNum(b));
}
const spoolNum = (id: string) => Number(id.match(/-(\d+)$/)?.[1] ?? 0);

/** Says what an unknown barcode is: pick the filament and color once, and it's remembered. */
function TeachBarcode(props: { ws: Workshop; gtin: string; onPick: (r: ResolvedReagent, color: string, hex?: string) => void; onPack: () => void }) {
  const { ws } = props;
  const [q, setQ] = useState("");
  const [rid, setRid] = useState("");
  const [color, setColor] = useState("");
  const mine = new Set(ws.stash.map((s) => s.record.reagent_id));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = ws.loaded?.reagents ?? [];
  const found = words.length
    ? all.filter((r) => words.every((w) => `${r.reagent.brand} ${r.reagent.name} ${r.reagent.material}`.toLowerCase().includes(w))).slice(0, 40)
    : all.filter((r) => mine.has(r.id));
  const r = ws.reagentById.get(rid);
  const colors = [
    ...(ws.stashById.get(rid)?.record.colors.map((c) => ({ name: c.name, hex: c.hex })) ?? []),
    ...(r?.reagent.colors ?? []).map((c) => ({ name: c.name, hex: c.hex })),
  ].filter((c, i, a) => a.findIndex((x) => sameColor(x.name, c.name)) === i);
  const pick = colors.find((c) => sameColor(c.name, color));
  return (
    <div className="teach">
      <div className="small">
        {!inDemo && (
          <>
            Not sure what it is?{" "}
            <a href={`https://www.google.com/search?q=${encodeURIComponent(props.gtin)}`} target="_blank" rel="noreferrer">Search the web for {props.gtin}</a>
            , then pick it here.{" "}
          </>
        )}
        <button className="linkish small" onClick={props.onPack}>It's a box with several spools…</button>
      </div>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search filaments, e.g. sunlu petg" aria-label="Search filaments" />
      <select value={rid} onChange={(e) => { setRid(e.target.value); setColor(""); }} aria-label="Filament" size={Math.min(6, Math.max(2, found.length))}>
        {found.map((x) => (
          <option key={x.id} value={x.id}>{x.reagent.brand} {x.reagent.name}{mine.has(x.id) ? " (yours)" : ""}</option>
        ))}
      </select>
      {r && (
        <div style={{ display: "flex", gap: 8 }}>
          <input list="teach-colors" value={color} onChange={(e) => setColor(e.target.value)} placeholder="Color" aria-label="Color" style={{ flex: 1 }} />
          <datalist id="teach-colors">
            {colors.map((c) => <option key={c.name} value={c.name} />)}
          </datalist>
          <button className="btn primary" disabled={!color.trim()} onClick={() => props.onPick(r, pick?.name ?? color.trim(), pick?.hex)}>Add</button>
        </div>
      )}
    </div>
  );
}

/** What the label in view looks like it is: the best guesses, each with its reasons. */
function GuessCard(props: { ws: Workshop; guess: Extract<Held, { kind: "guess" }>; busy: boolean; onPick: (c: Candidate) => void; onOther: () => void }) {
  const { id } = props.guess;
  const read = [id.label.sku && `SKU ${id.label.sku}`, id.label.material, id.label.color, id.serial && `serial ${id.serial}`].filter(Boolean);
  return (
    <div className="guess">
      {read.length > 0 && <div className="small muted">Read on the label: {read.join(" · ")}</div>}
      {id.candidates.map((c, i) => (
        <button key={`${c.r.id}|${c.color}`} className={`guess-row ${i === 0 ? "best" : ""}`} disabled={props.busy} onClick={() => props.onPick(c)}>
          <Spool color={{ name: c.color, hex: c.hex }} size={36} traits={c.r.reagent.traits} />
          <span className="guess-text">
            <b>{c.r.reagent.brand} {c.r.reagent.name} {c.color}</b>
            <span className="small muted">{c.sure ? "Known code. " : ""}{c.why.join(" · ")}</span>
          </span>
          <span className={`btn small-btn ${i === 0 ? "primary" : ""}`}>{i === 0 ? "Yes, this" : "This one"}</span>
        </button>
      ))}
      <button className="linkish small" onClick={props.onOther}>Something else…</button>
      {id.productCodes.length > 0 && <div className="small muted">SpoolBook will remember {id.productCodes.join(" and ")} for next time.</div>}
    </div>
  );
}

/** What this batch added, and labels for the ones that went without. */
function BatchSummary(props: { ws: Workshop; ids: string[]; onPrint: (ids: string[]) => void; onClear: () => void }) {
  const { ws, ids } = props;
  const here = ids.filter((id) => ws.spools.some((s) => s.record.id === id));
  const bare = here.filter((id) => !labelOf(ws.labels, { kind: "spool", id }));
  return (
    <div className="batch-summary">
      <h3>This batch</h3>
      {here.length === 0 ? (
        <div className="small muted">Nothing added yet.</div>
      ) : (
        <>
          <div className="small">
            {here.length} spool{here.length === 1 ? "" : "s"} added, {here.length - bare.length} with a label.
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
            {bare.length > 0 && (
              <button className="btn" onClick={() => props.onPrint(bare)}>Print {bare.length} label{bare.length === 1 ? "" : "s"}…</button>
            )}
            <button className="btn" onClick={props.onClear}>New batch</button>
          </div>
        </>
      )}
    </div>
  );
}

function heldView(ws: Workshop, held: Held) {
  if (!held) return null;
  if (held.kind === "sensor") {
    const last4 = sensorLast4(held.id);
    const label = held.name || (last4 ? `Sensor ${last4}` : held.id);
    const currentPlace = ws.places.find((p) => p.record.sensor?.id === held.id);
    const targetPlace = held.targetPlaceId ? ws.places.find((p) => p.record.id === held.targetPlaceId) : undefined;
    return (
      <div className="scan-card">
        <div>
          <b>{label}</b>
          {last4 && <span className="muted small"> · {last4}</span>}
          <div className="small muted">
            {targetPlace
              ? `Put this sensor in ${targetPlace.record.name}?`
              : currentPlace
                ? `Currently in ${currentPlace.record.name}. Scan a box label to move it.`
                : "Not linked to a place yet. Scan a box label to put it in."}
          </div>
        </div>
      </div>
    );
  }
  if (held.kind === "blank") return <div><b>Blank label {showCode(held.code)}</b>: what is it stuck on?</div>;
  if (held.kind === "conflict") {
    const l = ws.labels.find((x) => x.record.id === held.code);
    const d = describeTarget(ws, l?.record.target);
    const s = ws.spools.find((x) => x.record.id === held.spool.id)?.record;
    const r = s ? ws.reagentById.get(s.reagent_id)?.reagent : undefined;
    return (
      <div>
        <b>Label {showCode(held.code)}</b> is on {d.title}{d.sub ? `, ${d.sub}` : ""}. Should it go on the new{" "}
        {s ? `${r ? `${r.brand} ${r.name}` : s.reagent_id} ${s.color}` : "spool"} instead?
      </div>
    );
  }
  if (held.kind === "pack") {
    const p = ws.packs.find((x) => x.record.id === held.id)?.record;
    return <div style={{ flex: "1 1 100%" }}><b>{p?.name ?? "Pack"}</b> <span className="muted small">· {held.code}</span></div>;
  }
  if (held.kind === "packEdit") return <div style={{ flex: "1 1 100%" }}><b>{held.id ? "Edit pack" : `What's in the box${held.code ? ` ${held.code}` : ""}?`}</b></div>;
  if (held.kind === "makerTag") return <div style={{ flex: "1 1 100%" }}><b>Tag ···{chipLast4(held.uid)}</b> <span className="muted small">· {held.summary}</span></div>;
  if (held.kind === "guess") return <div style={{ flex: "1 1 100%" }}><b>Is this it?</b></div>;
  if (held.kind === "gtin") return <div><b>{/^\d+$/.test(held.gtin) ? "Barcode" : "Code"} {held.gtin}</b>: which filament and color is it?</div>;
  if (held.kind === "spool") {
    const s = ws.spools.find((x) => x.record.id === held.id)?.record;
    if (!s) return null;
    const r = ws.reagentById.get(s.reagent_id)?.reagent;
    return (
      <div className="scan-card">
        <Spool color={spoolColor(ws.stash, s)} size={44} traits={r?.traits} />
        <div>
          <b>{r ? `${r.brand} ${r.name}` : s.reagent_id} {s.color}</b>
          <div className="small muted">{spoolState(s, ws.companions, ws.places)}</div>
          <div className="small muted">{whereIs(s, ws.companions, ws.places)}</div>
          {held.rest?.length ? <div className="small">Scan a blank label for #{s.id.match(/-(\d+)$/)?.[1]}, then {held.rest.length} more.</div> : null}
        </div>
      </div>
    );
  }
  const d = describeTarget(ws, held.target);
  return (
    <div className="scan-card">
      <div>
        <b>{d.title}</b>
        {d.sub && <span className="muted"> · {d.sub}</span>}
        <div className="small muted">Scan spools to put them here.</div>
      </div>
    </div>
  );
}

/** Pick what a blank label is stuck on. */
function BlankLinker(props: { ws: Workshop; onPick: (t: LabelTarget) => void }) {
  const { ws } = props;
  const [v, setV] = useState("");
  const spools = ws.spools.filter((s) => !s.record.emptied);
  const opts: { key: string; label: string; t: LabelTarget }[] = [
    ...spools.map((s) => {
      const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
      return { key: `spool:${s.record.id}`, label: `${r ? `${r.brand} ${r.name}` : s.record.reagent_id} ${s.record.color} #${s.record.id.match(/-(\d+)$/)?.[1] ?? ""}`, t: { kind: "spool" as const, id: s.record.id } };
    }),
    ...ws.places.map((p) => ({ key: `place:${p.record.id}`, label: p.record.name, t: { kind: "place" as const, id: p.record.id } })),
    ...ws.companions.flatMap(({ record: c }: { record: Companion }) => [
      { key: `companion:${c.id}`, label: `${c.nickname} (the printer)`, t: { kind: "companion" as const, id: c.id } },
      ...feedSlots(c).map(({ feed, slot }) => {
        const d = describeTarget(ws, { kind: "slot", id: c.id, feed: feed.id, slot });
        return { key: `slot:${c.id}#${feed.id}#${slot}`, label: `${d.title}, ${d.sub}`, t: { kind: "slot" as const, id: c.id, feed: feed.id, slot } };
      }),
    ]),
  ];
  const groups: [string, typeof opts][] = [
    ["Spools", opts.filter((o) => o.t.kind === "spool")],
    ["Locations", opts.filter((o) => o.t.kind === "place")],
    ["Printers and slots", opts.filter((o) => o.t.kind === "companion" || o.t.kind === "slot")],
  ];
  return (
    <div className="blank-linker">
      <select value={v} onChange={(e) => setV(e.target.value)} aria-label="What the label is on">
        <option value="">Choose…</option>
        {groups.filter(([, o]) => o.length).map(([g, o]) => (
          <optgroup key={g} label={g}>
            {o.map((x) => (
              <option key={x.key} value={x.key}>{x.label}</option>
            ))}
          </optgroup>
        ))}
      </select>
      <button className="btn primary" disabled={!v} onClick={() => props.onPick(opts.find((o) => o.key === v)!.t)}>Link</button>
    </div>
  );
}

/** Offers linking an unlinked maker's tag to an existing active spool (1-chip first, then 0-chip) or adding a new spool. */
function MakerTagCard(props: {
  ws: Workshop;
  held: Extract<Held, { kind: "makerTag" }>;
  busy: boolean;
  onLinkSpool: (spoolId: string) => void;
  onAddSpool: () => void;
}) {
  const { ws, held } = props;
  const c = held.candidate;
  return (
    <div className="guess">
      <div className="small">
        <b>Other side of a spool I have</b>
      </div>
      {held.spools.map((id) => {
        const s = ws.spools.find((x) => x.record.id === id)?.record;
        if (!s) return null;
        const r = ws.reagentById.get(s.reagent_id)?.reagent;
        const chips = liveChipUids(s, ws.labels);
        const no = s.id.match(/-(\d+)$/)?.[1];
        return (
          <button key={id} className={`guess-row ${chips.length === 1 ? "best" : ""}`} disabled={props.busy} onClick={() => props.onLinkSpool(id)}>
            <Spool color={spoolColor(ws.stash, s)} size={36} traits={r?.traits} />
            <span className="guess-text">
              <b>{r ? `${r.brand} ${r.name}` : s.reagent_id} {s.color}{no ? ` #${no}` : ""}</b>
              <span className="small muted">
                {chips.length === 1 ? `1 chip linked (···${chipLast4(chips[0])})` : chips.length === 0 ? "No chip linked yet" : `${chips.length} chips linked`} · {whereIs(s, ws.companions, ws.places)}
              </span>
            </span>
            <span className="btn small-btn primary">Link</span>
          </button>
        );
      })}
      <button className="btn" disabled={props.busy} onClick={props.onAddSpool}>
        Add spool ({c.r.reagent.brand} {c.r.reagent.name} {c.color})
      </button>
    </div>
  );
}


