import { exposure, inDryer, whereIs, type SpoolRec } from "../spools";
import type { LabelTarget, LiveEntry } from "../types";
import type { Workshop } from "../workshop";
import type { Dest } from "./Flow";
import type { Found } from "./resolve";

/**
 * Smart Scan: after a scan, what you'd most likely do next. The first two
 * actions are the big buttons (most likely on the left); the rest sit under
 * More options. Spec §6e, "Smart Scan".
 */
export type ActId =
  // spools
  | "move" | "move-here" | "unload" | "weigh" | "use-up" | "dried" | "opened" | "load" | "open-load" | "to-dryer" | "restore" | "details"
  // printers and slots
  | "monitor" | "info" | "load-slot" | "swap" | "unload-slot"
  // places
  | "move-in" | "dry-all"
  // unknown codes
  | "add" | "link-spool" | "link-place" | "link-chip" | "teach" | "web" | "filament" | "bulk" | "read-label";

export interface Act {
  id: ActId;
  label: string;
  /** The destination for move-here, load-slot and the like. */
  dest?: Dest;
}

export interface Smart {
  /** One line on why these are suggested: "In Kobra, ACE slot 2 · 640 g left (64%) · opened 12 days ago". */
  why: string;
  /** Something to know before acting, e.g. printing with it now. */
  warn?: string;
  /** Most likely first; the first two are the big buttons. */
  acts: Act[];
}

/** Defaults; Hub Settings › Library can change the cutoff. */
export const LOW_PCT = 15;
/** How long a scanned place stays "where it goes" for the next spool. */
export const CHAIN_MS = 60_000;
/** This device's chain window (Device Settings › Scanning and labels), in ms; 0 = off. */
export const chainMs = (s: number | undefined) => (s === undefined ? CHAIN_MS : Math.max(0, s) * 1000);

const daysAgo = (d: string) => Math.max(0, Math.floor((Date.now() - new Date(d.length <= 10 ? `${d}T00:00:00` : d).getTime()) / 86400000));
const ago = (d: string) => {
  const n = daysAgo(d);
  return n === 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`;
};

/** Grams left and the share of a full spool, when known. */
export function amountLeft(s: SpoolRec["record"]): { g?: number; pct?: number } {
  const g = s.remaining_g;
  if (g === undefined) return {};
  const full = s.weight_g;
  return { g, pct: full ? Math.round((g / full) * 100) : undefined };
}

export const lowPct = (ws: Workshop): number => ws.workflow?.low_pct ?? LOW_PCT;

/** Leaves out actions for features this library has turned off (Workflow preferences). */
function allowed(ws: Workshop, s: Smart): Smart {
  const wf = ws.workflow;
  if (!wf) return s;
  const off = new Set<ActId>();
  if (wf.weigh === "off") off.add("weigh");
  if (!wf.drying) ["dried", "to-dryer", "dry-all"].forEach((x) => off.add(x as ActId));
  if (!wf.opened) off.add("opened");
  if (!wf.nfc) off.add("link-chip");
  return { ...s, acts: s.acts.filter((a) => !off.has(a.id)).map((a) => (a.id === "open-load" && !wf.opened ? { ...a, label: "Load into a printer" } : a)) };
}

/** Whether the printer is printing from this spool's slot right now. */
function printingWith(s: SpoolRec["record"], live: LiveEntry[]): LiveEntry | undefined {
  const id = s.location?.companion;
  const e = id ? live.find((x) => x.id === id) : undefined;
  if (!e || (e.live.state !== "printing" && e.live.state !== "paused")) return undefined;
  // Without slot data, any print on that printer counts; with it, only the active slot.
  if (e.live.active_slot === undefined || !e.live.slots.length) return e;
  return e.live.active_slot + 1 === (s.location?.slot ?? 1) ? e : undefined;
}

const dryerPlace = (ws: Workshop) => ws.places.find((p) => p.record.kind === "dryer");

/** The next steps for one spool. `recent` is a place scanned a moment ago (scan where it goes, then the spool). */
export function spoolSmart(ws: Workshop, sp: SpoolRec, live: LiveEntry[], recent?: Dest | null): Smart {
  const s = sp.record;
  const r = ws.reagentById.get(s.reagent_id)?.reagent;
  const { g, pct } = amountLeft(s);
  const low = pct !== undefined ? pct <= lowPct(ws) : false;
  const why: string[] = [whereIs(s, ws.companions, ws.places)];
  if (g !== undefined) why.push(`${Math.round(g)} g left${pct !== undefined ? ` (${pct}%)` : ""}`);
  else if (ws.workflow?.weigh !== "off") why.push("never weighed");
  if (ws.workflow?.opened !== false) why.push(s.opened ? `opened ${ago(s.opened)}` : "sealed");
  const wet = ws.workflow?.drying === false ? null : exposure(s, r, ws.companions, ws.places);
  const weighs = ws.workflow?.weigh !== "off";

  const acts: Act[] = [];
  const add = (...a: Act[]) => a.forEach((x) => acts.some((y) => y.id === x.id) || acts.push(x));
  let warn: string | undefined;

  // A place scanned a moment ago: moving there is the likely job.
  const here = recent?.target;
  const already = here && ((here.kind === "place" && s.location?.place === here.id) || (here.kind === "slot" && s.location?.companion === here.id && (s.location?.feed ?? "") === (here.feed ?? "") && (s.location?.slot ?? 1) === (here.slot ?? 1)));
  if (recent && here && !already && !s.emptied) add({ id: "move-here", label: `Move to ${recent.title}${recent.sub && recent.sub !== "Location" ? `, ${recent.sub}` : ""}`, dest: recent });

  if (s.emptied) {
    add({ id: "restore", label: "Not used up: restore" }, { id: "details", label: "Details" });
  } else if (s.location?.companion) {
    const printing = printingWith(s, live);
    if (printing) {
      warn = `${printing.nickname} is printing${printing.live.active_slot !== undefined ? " from this spool" : ""} right now. Don't unload it mid-print.`;
      add({ id: "monitor", label: "Monitor" }, { id: "details", label: "Details" }, { id: "weigh", label: "Weigh" }, { id: "unload", label: "Unload and move" });
    } else if (low) {
      add({ id: "use-up", label: "Used up" }, { id: "weigh", label: "Weigh" }, { id: "unload", label: "Unload and move" });
    } else if (g === undefined && weighs) {
      add({ id: "weigh", label: "Weigh" }, { id: "unload", label: "Unload and move" }, { id: "use-up", label: "Used up" });
    } else {
      add({ id: "unload", label: "Unload and move" }, { id: "weigh", label: "Weigh" }, { id: "use-up", label: "Used up" });
    }
    if (ws.companions.find((c) => c.record.id === s.location?.companion)?.record.scrying) add({ id: "monitor", label: "Monitor the printer" });
  } else if (inDryer(s, ws.places)) {
    add({ id: "move", label: "Done drying? Move it" }, { id: "dried", label: "Mark dried" }, { id: "weigh", label: "Weigh" });
  } else if (!s.opened && ws.workflow?.opened !== false) {
    add({ id: "open-load", label: "Open and load" }, { id: "move", label: "Move" }, { id: "opened", label: "Mark opened" });
  } else if (low) {
    add({ id: "use-up", label: "Used up" }, { id: "weigh", label: "Weigh" }, { id: "load", label: "Load into a printer" });
  } else if (g === undefined && weighs) {
    add({ id: "weigh", label: "Weigh" }, { id: "load", label: "Load into a printer" });
  } else if (wet) {
    add({ id: dryerPlace(ws) ? "to-dryer" : "move", label: dryerPlace(ws) ? `Move to ${dryerPlace(ws)!.record.name}` : "Move to a dryer" }, { id: "load", label: "Load into a printer" });
    if (!inDryer(s, ws.places)) add({ id: "dried", label: "Mark dried" });
  } else {
    add({ id: "load", label: "Load into a printer" }, { id: "weigh", label: "Weigh" });
  }
  if (!s.emptied) {
    add({ id: "move", label: "Move" }, { id: "weigh", label: "Weigh" });
    if (!s.opened) add({ id: "opened", label: "Mark opened" });
    add({ id: "dried", label: "Mark dried today" }, { id: "use-up", label: "Used up" });
  }
  add({ id: "details", label: "Details" });
  return allowed(ws, { why: why.join(" · "), warn: warn ?? (wet && !s.location?.companion ? wet : undefined), acts });
}

/** The next steps for a scanned place, slot or printer. */
export function placeSmart(ws: Workshop, f: Extract<Found, { kind: "dest" | "printer" }>, live: LiveEntry[]): Smart {
  if (f.kind === "printer") {
    const c = ws.companions.find((x) => x.record.id === f.id)?.record;
    const e = live.find((x) => x.id === f.id);
    const st = e?.live.state;
    const why = [c?.nickname ?? "Printer", e ? (st === "printing" && e.live.progress !== undefined ? `printing ${Math.round(e.live.progress * 100)}%` : st) : undefined, `${f.spools.length} spool${f.spools.length === 1 ? "" : "s"} loaded`].filter(Boolean).join(" · ");
    const acts: Act[] = [];
    if (c?.scrying && (st === "printing" || st === "paused" || st === "error")) acts.push({ id: "monitor", label: "Monitor" }, { id: "info", label: "Printer info" });
    else acts.push({ id: "info", label: "Printer info" }, ...(c?.scrying ? [{ id: "monitor" as const, label: "Monitor" }] : []));
    if (f.dests.length) acts.push({ id: "load-slot", label: f.dests.length === 1 ? "Load filament" : "Load a slot", dest: f.dests.length === 1 ? f.dests[0] : undefined });
    if (f.spools.length) acts.push({ id: "unload-slot", label: "Unload and move" });
    return allowed(ws, { why, warn: st === "error" ? `${c?.nickname} reports a problem${e?.live.message ? `: ${e.live.message}` : ""}.` : undefined, acts });
  }
  const t = f.dest.target as LabelTarget;
  if (t.kind === "slot") {
    const c = ws.companions.find((x) => x.record.id === t.id)?.record;
    const acts: Act[] = f.spools.length
      ? [{ id: "swap", label: "Swap", dest: f.dest }, { id: "unload-slot", label: "Unload and move" }]
      : [{ id: "load-slot", label: "Load filament", dest: f.dest }];
    if (c?.scrying) acts.push({ id: "monitor", label: "Monitor the printer" });
    acts.push({ id: "info", label: "Printer info" });
    return allowed(ws, { why: `${f.dest.title}, ${f.dest.sub} · ${f.spools.length ? "loaded" : "empty"}`, acts });
  }
  const p = ws.places.find((x) => x.record.id === t.id)?.record;
  const n = f.spools.length;
  const why = `${p?.name ?? f.dest.title} · ${n ? `${n} spool${n === 1 ? "" : "s"}` : "empty"}`;
  const acts: Act[] =
    p?.kind === "dryer" && n
      ? [{ id: "dry-all", label: `Mark ${n === 1 ? "it" : `all ${n}`} dried` }, { id: "move-in", label: "Place things here", dest: f.dest }]
      : [{ id: "move-in", label: "Place things here", dest: f.dest }];
  if (n) acts.splice(p?.kind === "dryer" ? 2 : 1, 0, { id: "unload-slot", label: "Move its contents" });
  return allowed(ws, { why, acts });
}

/** Next steps for a code SpoolBook doesn't know, or a spool that was used up. */
export function unknownSmart(f: Extract<Found, { kind: "none" }>): Smart | null {
  switch (f.reason) {
    case "chip":
      return { why: f.message, acts: [{ id: "add", label: "Add spool" }, { id: "link-chip", label: f.otherSide?.length ? "Another spool" : "Link to a spool I have" }] };
    case "chip-unread":
      return { why: f.message, acts: [] };
    case "blank-chip":
      return { why: f.message, acts: [{ id: "link-chip", label: "Link to a spool" }, { id: "add", label: "Add a new spool" }] };
    case "blank-label":
      return { why: f.message, acts: [{ id: "link-spool", label: "Link to a spool" }, { id: "link-place", label: "Link to a place or slot" }, { id: "add", label: "Add a new spool" }] };
    case "unknown-code":
      return { why: f.message, acts: [{ id: "teach", label: "Teach it" }, { id: "web", label: "Search the web" }] };
    case "none-owned":
      return { why: f.message, acts: [{ id: "add", label: "Add spool" }, { id: "filament", label: "See the filament" }] };
    case "web-link":
      // A maker's box: its label says which filament it is.
      return f.brand ? { why: f.message, acts: [{ id: "read-label", label: "Read the label" }] } : null;
    case "unknown-label":
      return { why: f.message, acts: [{ id: "add", label: "Add spool" }] };
    case "used-up":
      return f.spool ? { why: f.message, acts: [{ id: "restore", label: "Not used up: restore" }, { id: "details", label: "Details" }] } : null;
    case "foreign":
      return { why: f.message, acts: [] };
    default:
      return null;
  }
}
