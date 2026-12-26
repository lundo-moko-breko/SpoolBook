import { defaultShelf } from "../sites";
import { dumpTag } from "../components/ChipDump";
import { identify, isWebLink, makerBoxMessage, makerFromWebLink, type Candidate } from "../identify";
import { describeTag, tagClues } from "../runeSpool";
import { findChipLabel, rankSpoolsForTag } from "../twoSidedTags.pure";
import type { NativeTag } from "../native";
import { findBarcode, parseScan, showCode } from "../labels";
import { feedSlots, isAt, slotLabel, type SpoolRec } from "../spools";
import type { LabelTarget } from "../types";
import type { Workshop } from "../workshop";
import type { Dest, Scanned } from "./Flow";

/** What a scan in a guided tool turned out to be. */
export type Found =
  | { kind: "spools"; spools: SpoolRec[]; why: string }
  | { kind: "dest"; dest: Dest; spools: SpoolRec[] }
  /** A whole printer: pick one of its slots. */
  | { kind: "printer"; id: string; dests: Dest[]; spools: SpoolRec[] }
  | {
      kind: "none";
      message: string;
      dump?: string;
      /** Why, for Look up's next steps. */
      reason?: "chip" | "blank-chip" | "chip-unread" | "blank-label" | "foreign" | "unknown-code" | "unknown-label" | "web-link" | "none-owned" | "used-up" | "gone";
      /** The chip's serial (chip, blank-chip, chip-unread). */
      uid?: string;
      /** Spools this maker's tag may be the other side of (chip). */
      otherSide?: SpoolRec[];
      /** The label (blank-label, used-up). */
      code?: string;
      /** The code as read (unknown-code, web-link). */
      text?: string;
      /** Maker brand recognized from a box QR web link (for this scan only). */
      brand?: string;
      /** The filament a barcode stands for (none-owned). */
      reagent?: string;
      color?: string;
      /** The used-up spool. */
      spool?: SpoolRec;
    };

/** Your spools a maker's tag may belong to: only when it names a filament and color for sure. */
export function otherSideSpools(ws: Workshop, tag: NativeTag): { spools: SpoolRec[]; best?: Candidate; codes: string[] } {
  const clues = tagClues(tag);
  if (!clues.codes.length && !clues.lines.length) return { spools: [], codes: [] };
  const id = identify(ws, clues.codes, clues.lines, clues.hex);
  const best = id.candidates.find((c) => c.sure);
  if (!best) return { spools: [], codes: id.productCodes };
  return { spools: rankSpoolsForTag(ws.spools, ws.labels, best.r.id, best.color).map((x) => x.item), best, codes: id.productCodes };
}

/** The spools at a place, a slot, or the shelf. */
export function spoolsAt(ws: Workshop, t: LabelTarget | null): SpoolRec[] {
  const live = ws.spools.filter((s) => !s.record.emptied);
  // Spools never put anywhere are on the default shelf.
  const home = defaultShelf(ws.places)?.id;
  if (!t) return live.filter((s) => !s.record.location);
  if (t.kind === "place") return live.filter((s) => s.record.location?.place === t.id || (t.id === home && !s.record.location));
  if (t.kind === "companion") return live.filter((s) => s.record.location?.companion === t.id);
  if (t.kind === "slot") {
    const c = ws.companions.find((x) => x.record.id === t.id);
    return c ? live.filter((s) => isAt(s.record, c.record, t.feed ?? "", t.slot ?? 1)) : [];
  }
  return [];
}

/** A label target as a destination. */
export function destOf(ws: Workshop, t: LabelTarget): Dest | null {
  if (t.kind === "place") {
    const p = ws.places.find((x) => x.record.id === t.id);
    return p ? { target: t, title: p.record.name, sub: "Location" } : null;
  }
  if (t.kind === "slot") {
    const c = ws.companions.find((x) => x.record.id === t.id);
    return c ? { target: t, title: c.record.nickname, sub: slotLabel(c.record, t.feed, t.slot) || "Spool holder" } : null;
  }
  return null;
}

/** Where a spool is now, as a destination (so Undo can put it back). */
export function destOfSpool(ws: Workshop, s: SpoolRec): Dest {
  const l = s.record.location;
  if (l?.place) return destOf(ws, { kind: "place", id: l.place }) ?? { target: null, title: "Shelf" };
  if (l?.companion) return destOf(ws, { kind: "slot", id: l.companion, feed: l.feed, slot: l.slot ?? 1 }) ?? { target: null, title: "Shelf" };
  return { target: null, title: "Shelf", sub: "No particular place" };
}

const labelText = (s: Scanned) => (s.kind === "code" ? s.text : s.kind === "label" ? (s.codes.find((c) => parseScan(c.text).kind === "label")?.text ?? s.codes[0]?.text ?? "") : "");

/**
 * Works out what a scan points at: a SpoolBook label (on a spool, a place,
 * a printer or one of its slots), a code or chip that stands for a label,
 * a maker's barcode (your spools of that filament and color), or a full
 * label reading matched by brand/material/color.
 */
export function resolveScan(ws: Workshop, s: Scanned): Found {
  const live = ws.spools.filter((x) => !x.record.emptied);
  let code = "";
  let shown = "";
  if (s.kind === "chip") {
    const l = findChipLabel(ws.labels, s.uid);
    // A chip taken off its spool is as good as never linked.
    if (!l?.record.target) {
      // Say what the chip holds (a maker's Anycubic tag, OpenSpool...), so it isn't mistaken for a blank.
      const says = describeTag(s.tag);
      if (says.unread) {
        return { kind: "none", message: says.summary, dump: dumpTag(s.tag), reason: "chip-unread", uid: s.uid };
      }
      const chip = s.tag.model ?? s.tag.kind ?? "NFC";
      const what = says.empty ? "It's blank." : says.closed ? "SpoolBook can't look inside this kind, but you can still link it." : `It says: ${says.summary}.`;
      return { kind: "none", message: `This ${chip} chip isn't linked to a spool yet. ${what}`, dump: dumpTag(s.tag), reason: says.empty ? "blank-chip" : "chip", uid: s.uid, otherSide: otherSideSpools(ws, s.tag).spools };
    }
    code = l.record.id;
    shown = "that chip";
  } else {
    const text = labelText(s).trim();
    if (s.kind === "code" && isWebLink(text)) {
      const brand = makerFromWebLink(text);
      return {
        kind: "none",
        message: brand ? makerBoxMessage(brand) : "That's a web link, not a filament code.",
        reason: "web-link",
        text,
        ...(brand ? { brand } : {}),
      };
    }
    const p = text ? parseScan(text) : null;
    if (p?.kind === "label") {
      code = p.code;
      shown = `label ${showCode(p.code)}`;
    } else if (text) {
      const alias = ws.labels.find((x) => x.record.aliases?.some((a) => a.toLowerCase() === text.toLowerCase()));
      if (alias) {
        code = alias.record.id;
        shown = `"${text}"`;
      } else {
        // A maker's barcode or a taught SKU: your spools of that filament and color.
        const hit = findBarcode(ws, text);
        if (hit) {
          const spools = live.filter((x) => x.record.reagent_id === hit.r.id && x.record.color.toLowerCase() === hit.color.toLowerCase());
          if (!spools.length) return { kind: "none", message: `That's ${hit.r.reagent.brand} ${hit.r.reagent.name} ${hit.color}, but you have no spools of it.`, reason: "none-owned", reagent: hit.r.id, color: hit.color };
          return { kind: "spools", spools, why: `${hit.r.reagent.brand} ${hit.r.reagent.name} ${hit.color}` };
        }
        if (s.kind !== "label") {
          return { kind: "none", message: `SpoolBook doesn't know "${text}".`, reason: "unknown-code", text };
        }
      }
    }
    if (!code && s.kind === "label") {
      // Check any other codes read on the label before falling back to printed text.
      const extraCodes = s.codes.map((c) => c.text.trim()).filter((c) => c && !isWebLink(c));
      for (const ec of extraCodes) {
        const ep = parseScan(ec);
        if (ep.kind === "label") {
          code = ep.code;
          shown = `label ${showCode(ep.code)}`;
          break;
        }
        const alias = ws.labels.find((x) => x.record.aliases?.some((a) => a.toLowerCase() === ec.toLowerCase()));
        if (alias) {
          code = alias.record.id;
          shown = `"${ec}"`;
          break;
        }
      }
    }
    if (!code && s.kind === "label") {
      const id = identify(ws, s.codes.map((c) => c.text), s.lines);
      const sure = id.candidates.filter((c) => c.sure);
      if (sure.length === 1) {
        const c = sure[0];
        const spools = live.filter((x) => x.record.reagent_id === c.r.id && x.record.color.toLowerCase() === c.color.toLowerCase());
        if (!spools.length) {
          return { kind: "none", message: `That's ${c.r.reagent.brand} ${c.r.reagent.name} ${c.color}, but you have no spools of it.`, reason: "none-owned", reagent: c.r.id, color: c.color };
        }
        return { kind: "spools", spools, why: `${c.r.reagent.brand} ${c.r.reagent.name} ${c.color}` };
      }
      if (id.candidates.length) {
        const seen = new Set<string>();
        const spools: SpoolRec[] = [];
        for (const c of id.candidates) {
          for (const sp of live) {
            if (seen.has(sp.record.id)) continue;
            if (sp.record.reagent_id === c.r.id && sp.record.color.toLowerCase() === c.color.toLowerCase()) {
              seen.add(sp.record.id);
              spools.push(sp);
            }
          }
        }
        if (spools.length) {
          const best = id.candidates[0];
          const why = id.candidates.length === 1
            ? `${best.r.reagent.brand} ${best.r.reagent.name} ${best.color}`
            : "matches from the label";
          return { kind: "spools", spools, why };
        }
        const { r, color } = id.candidates[0];
        return { kind: "none", message: `That looks like ${r.reagent.brand} ${r.reagent.name} ${color}. You have no spools of it.`, reason: "none-owned", reagent: r.id, color };
      }
      const preview = s.lines.map((l) => l.trim()).filter(Boolean).slice(0, 3).join(" · ");
      if (preview) {
        return {
          kind: "none",
          message: `SpoolBook read the label but doesn't know this filament (${preview}).`,
          reason: "unknown-label",
          text: preview,
        };
      }
      return { kind: "none", message: "Nothing readable there. Try the barcode or the QR label." };
    }
    if (!code) {
      return { kind: "none", message: "Nothing readable there. Try the barcode or the QR label." };
    }
  }
  const l = ws.labels.find((x) => x.record.id === code);
  if (!l) return { kind: "none", message: `${shown} isn't from this library. It may belong to someone else's SpoolBook.`, reason: "foreign" };
  const t = l.record.target;
  if (!t) return { kind: "none", message: `${shown} is blank: it isn't on anything yet.`, reason: "blank-label", code };
  if (t.kind === "spool") {
    const sp = ws.spools.find((x) => x.record.id === t.id);
    if (!sp) return { kind: "none", message: `${shown} was on a spool that's gone.` };
    if (sp.record.emptied) return { kind: "none", message: `${shown} is on a spool that was used up ${sp.record.emptied}.`, reason: "used-up", code, spool: sp };
    return { kind: "spools", spools: [sp], why: shown };
  }
  if (t.kind === "companion") {
    const c = ws.companions.find((x) => x.record.id === t.id);
    if (!c) return { kind: "none", message: `${shown} was on a printer that's gone.` };
    const dests = feedSlots(c.record).map((x) => ({ target: { kind: "slot" as const, id: c.record.id, feed: x.feed.id, slot: x.slot }, title: c.record.nickname, sub: slotLabel(c.record, x.feed.id, x.slot) || "Spool holder" }));
    return { kind: "printer", id: c.record.id, dests, spools: spoolsAt(ws, t) };
  }
  const d = destOf(ws, t);
  if (!d) return { kind: "none", message: `${shown} is on something that's gone.` };
  return { kind: "dest", dest: d, spools: spoolsAt(ws, t) };
}
