import type { Companion, Live, LiveNeeds, LiveSlot, PlateWatch, PrinterWatchInfo, QueuedJob, SlicedFilament } from "./types.ts";
import { fitOf } from "./printFit.ts";
import { printerNeedsMessage } from "./printerNeeds.pure.ts";

/** Material names compared loosely: "PLA+" and "PLA" match, "PETG" and "PLA" don't. */
export function sameMaterial(a?: string, b?: string): boolean {
  const n = (m?: string) => (m ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  const x = n(a);
  const y = n(b);
  return !x || !y || x.startsWith(y) || y.startsWith(x);
}

/** Whether a slot looks like the requested filament: same material and close colour. */
export function slotMatchesFilament(slot: LiveSlot, material: string | undefined, hex: string | undefined): boolean {
  const norm = (m?: string) => (m ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  const a = norm(slot.material);
  const b = norm(material);
  if (a && b && !(a.startsWith(b) || b.startsWith(a))) return false;
  const rgb = (h?: string) =>
    h && /^#?[0-9a-f]{6}/i.test(h)
      ? [0, 2, 4].map((i) => parseInt(h.replace("#", "").slice(i, i + 2), 16))
      : undefined;
  const x = rgb(slot.color);
  const y = rgb(hex);
  if (!x || !y) return !!(a && b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 90;
}

export interface TimelapseBoxState {
  enabled: boolean;
  hint?: string;
}

export interface TimelapseBoxOpts {
  online?: boolean;
  needs?: LiveNeeds;
  nickname?: string;
  inHub?: boolean;
}

/**
 * State of the SpoolBook timelapse checkbox in StartPrint (desktop, Hub, phone, or slicer page).
 * The checkbox is always selectable when the printer has a camera; `printer_watch_info` only
 * drives the hint next to it. SpoolBook decides whether to record when the print starts.
 * Only says "This printer has no camera" when the printer is online and has no camera.
 */
export function timelapseCheckboxState(
  hasCamera: boolean,
  info: PrinterWatchInfo | null,
  infoError: boolean,
  opts?: TimelapseBoxOpts,
): TimelapseBoxState {
  const needs = opts?.needs ?? info?.needs;
  if (needs) {
    return { enabled: false, hint: printerNeedsMessage(opts?.nickname ?? "This printer", needs, opts?.inHub) };
  }
  const online = opts?.online ?? info?.online;
  if (online === false) {
    return { enabled: false, hint: "Not connected" };
  }
  if (!hasCamera || (info && !info.has_camera)) {
    return { enabled: false, hint: "This printer has no camera" };
  }
  if (infoError) {
    return { enabled: true, hint: "Couldn't check from the slicer" };
  }
  if (!info) {
    return { enabled: true };
  }
  if (!info.watching_on) {
    return { enabled: true, hint: "Camera watching is off: SpoolBook won't record" };
  }
  if (!info.printer_watch_on) {
    return { enabled: true, hint: "Camera watching is off for this printer: SpoolBook won't record" };
  }
  return { enabled: true };
}

export interface AutoMapResult {
  map: Record<number, number>;
  exact: boolean;
  reason?: string;
}

/**
 * Maps a sliced file's filaments to loaded usable slots.
 * `exact` is true only when every filament maps unambiguously by material and colour
 * to a distinct loaded slot (with no empty slots or colour/material mismatches).
 */
export function autoMapFilaments(filaments: SlicedFilament[], usableSlots: LiveSlot[]): AutoMapResult {
  const map: Record<number, number> = {};
  if (filaments.length === 0) {
    return { map, exact: false, reason: "The sliced file lists no filaments" };
  }
  const taken = new Set<number>();
  let exact = true;
  let reason: string | undefined;

  for (const fil of filaments) {
    const same = usableSlots.find((s) => s.index === fil.index);
    const sameLoaded = same && same.status === "loaded" ? same : undefined;
    const matching = usableSlots.filter(
      (s) => s.status === "loaded" && !taken.has(s.index) && slotMatchesFilament(s, fil.material, fil.color),
    );

    if (sameLoaded && !taken.has(sameLoaded.index) && slotMatchesFilament(sameLoaded, fil.material, fil.color)) {
      map[fil.index] = sameLoaded.index;
      taken.add(sameLoaded.index);
      continue;
    }
    if (matching.length === 1) {
      map[fil.index] = matching[0].index;
      taken.add(matching[0].index);
      continue;
    }

    exact = false;
    if (matching.length > 1) {
      reason ??= `More than one slot matches ${fil.material || `filament ${fil.index + 1}`}`;
      map[fil.index] = matching[0].index;
      taken.add(matching[0].index);
      continue;
    }

    if (same && same.status !== "loaded") {
      reason ??= `Slot ${fil.index + 1} is empty`;
    } else if (!usableSlots.some((s) => s.status === "loaded")) {
      reason ??= "No loaded slots available";
    } else {
      reason ??= `No loaded slot matches ${fil.material || `filament ${fil.index + 1}`}`;
    }

    const fallback =
      (sameLoaded && !taken.has(sameLoaded.index) ? sameLoaded : undefined) ??
      usableSlots.find((s) => s.status === "loaded" && !taken.has(s.index));
    if (fallback) {
      map[fil.index] = fallback.index;
      taken.add(fallback.index);
    }
  }

  if (Object.keys(map).length !== filaments.length) {
    exact = false;
    reason ??= "Not enough loaded slots for this file";
  }

  return { map, exact, reason };
}

export function usableSlotsFor(live: Pick<Live, "control" | "slots">): LiveSlot[] {
  const bambu = live.control === "bambu";
  return live.slots.filter((s) => bambu || s.unit !== "External spool");
}

export function isPlateClearForPrint(live: Pick<Live, "state" | "plate_watch" | "ended">): { clear: boolean; reason?: string } {
  if (live.state === "printing" || live.state === "paused") {
    return { clear: false, reason: "The printer is busy" };
  }
  if (live.state === "offline") {
    return { clear: false, reason: "The printer is offline" };
  }
  if (live.state === "error") {
    return { clear: false, reason: "The printer has an error" };
  }
  if (live.state === "complete" || live.state === "cancelled") {
    if (live.plate_watch?.state === "clear") {
      return { clear: true };
    }
    return { clear: false, reason: "The plate may not be clear" };
  }
  // Idle only because time passed: the print can still be on the plate.
  if (live.plate_watch?.state === "objects" || (live.ended && !live.ended.cleared)) {
    return { clear: false, reason: "The plate may not be clear" };
  }
  return { clear: true };
}

export interface SlicerPrintDecision {
  action: "auto_start" | "open_sheet";
  focusStart: boolean;
  reason?: string;
  map: Record<number, number>;
}

/**
 * Decides what to do when a fresh job arrives from a slicer in the Device tab.
 * - Upload (`job.print === false`): opens the Start print sheet without auto-starting.
 * - Print (`job.print === true`):
 *   - If the plate is clear (idle, and the last print was cleared or the plate check says so), fits the printer, online, not in maintenance,
 *     and every filament maps unambiguously:
 *       - mode === "auto": start immediately without showing the sheet.
 *       - mode === "ask": open the sheet immediately with "Start print" focused.
 *   - Otherwise: open the sheet with the reason it couldn't start automatically.
 */
export function evaluateSlicerPrint(opts: {
  job: QueuedJob;
  live: Live;
  printer: Companion;
  mode: "ask" | "auto";
  maint?: boolean;
}): SlicerPrintDecision {
  const { job, live, printer, mode, maint } = opts;
  const usable = usableSlotsFor(live);
  const mapped = autoMapFilaments(job.file.filaments, usable);

  if (!job.print) {
    return { action: "open_sheet", focusStart: false, map: mapped.map };
  }
  if (maint) {
    return { action: "open_sheet", focusStart: false, reason: "This printer is under maintenance", map: mapped.map };
  }
  if (!live.online) {
    return { action: "open_sheet", focusStart: false, reason: "The printer is offline", map: mapped.map };
  }
  const fit = fitOf(job.file, printer);
  if (!fit.ok) {
    return { action: "open_sheet", focusStart: false, reason: fit.text, map: mapped.map };
  }
  const plate = isPlateClearForPrint(live);
  if (!plate.clear) {
    return { action: "open_sheet", focusStart: false, reason: plate.reason, map: mapped.map };
  }
  if (!mapped.exact) {
    return { action: "open_sheet", focusStart: false, reason: mapped.reason, map: mapped.map };
  }
  if (mode === "auto") {
    return { action: "auto_start", focusStart: false, map: mapped.map };
  }
  return { action: "open_sheet", focusStart: true, map: mapped.map };
}

/**
 * The sent file whose Start print card should open on the slicer's Device page, if any.
 * The slicer often opens this page only after sending, so the file can already be waiting
 * at the first look (`before` is null): the newest one whose card hasn't been
 * closed on this device yet counts too. `justOpened` says so; such a file is never started by itself.
 */
export function sentJobToShow(
  queue: QueuedJob[],
  before: ReadonlySet<string> | null,
  shown: ReadonlySet<string>,
): { job: QueuedJob; justOpened: boolean } | undefined {
  const open = queue.filter((j) => !j.choices);
  const job = before ? open.find((j) => !before.has(j.job)) : open.filter((j) => !shown.has(j.job)).at(-1);
  return job && { job, justOpened: !before };
}

export type NextQueuedStep =
  | { action: "start" }
  | { action: "open_sheet"; focusStart: boolean; reason?: string };

/**
 * What the queue's start button does with a waiting file. Only a file whose slots and
 * options were chosen on the Start print card starts straight away. Any other file shows
 * the card first, even when every filament matches a loaded slot.
 */
export function nextQueuedStep(job: QueuedJob, live: Live, printer: Companion): NextQueuedStep {
  if (job.choices) {
    const empty = job.choices.args.map.find((m) => !live.slots.some((s) => s.index === m.slot && s.status === "loaded"));
    // A slot it needs is empty now: check it on the card.
    return empty ? { action: "open_sheet", focusStart: false, reason: `Slot ${empty.slot + 1} is empty` } : { action: "start" };
  }
  const fit = fitOf(job.file, printer);
  if (!fit.ok) return { action: "open_sheet", focusStart: false, reason: fit.text };
  const mapped = autoMapFilaments(job.file.filaments, usableSlotsFor(live));
  return { action: "open_sheet", focusStart: mapped.exact, reason: mapped.reason };
}

/** Queue row status: "ready" only once the Start print card's choices are saved and their slots are loaded. */
export function queueStatusLabel(job: QueuedJob, usableSlots: LiveSlot[]): "ready" | "needs slots" | "not set up" {
  if (!job.choices) return "not set up";
  const allLoaded =
    job.choices.args.map.length > 0 &&
    job.choices.args.map.every((m) => usableSlots.some((s) => s.index === m.slot && s.status === "loaded"));
  return allLoaded ? "ready" : "needs slots";
}

/** Label for the queue's primary start button, honouring camera plate_watch === "clear". */
export function nextPrintButtonLabel(opts: {
  queueBusy: boolean;
  state: Live["state"];
  plateWatchState?: PlateWatch["state"];
  hasReadyNext: boolean;
}): string {
  if (opts.queueBusy) return "Starting…";
  if (opts.state === "complete" || opts.state === "cancelled") {
    if (opts.plateWatchState === "clear") {
      return opts.hasReadyNext ? "Start next" : "Set up next…";
    }
    return opts.hasReadyNext ? "Plate cleared, start next" : "Plate cleared, set up next…";
  }
  return opts.hasReadyNext ? "Start next" : "Set up next…";
}
