// Pure helpers for resolving print end times when closing a print run.
// Kept free of Tauri/DOM imports so `node --test` can exercise them directly.

import type { LiveEntry, WatchPrinterState } from "./types";

export interface EndTimeInput {
  start: string;
  last_seen_printing?: string;
}

export interface ResolvedEndTime {
  end: string;
  end_estimated: boolean;
}

const LIVE_OBSERVE_WINDOW_MS = 2 * 60_000;
const ACTIVE_WATCH_STATES = new Set(["watching", "starting", "alert", "paused"]);

function validIsoAtOrAfter(iso: string | undefined, startMs: number): string | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  if (Number.isFinite(startMs) && ms < startMs) return undefined;
  return new Date(ms).toISOString();
}

/**
 * Resolves the end timestamp for a print run when it transitions out of printing.
 *
 * Precedence:
 * 1. Printer's own `last_job.end` (unix seconds) when present and >= start.
 * 2. Current time (`nowMs`) if this run was actively observed printing within the
 *    last 2 minutes (i.e. live close during an open session).
 * 3. Printer's `elapsed_s` added to `start` when present and > 0 (late close;
 *    marked `end_estimated: true` since `elapsed_s` omits heating and pauses on
 *    Moonraker). Some printers (Rinkhals on the Kobra S1 Max) never stop that
 *    clock, so when it says "just now", a sighting from 4 goes first.
 * 4. Late-close estimate (never `nowMs`):
 *    - watcher's `last_printing_at`
 *    - print record's `last_seen_printing`
 *    - watcher's `at` if its last recorded state was active (`watching`/`starting`/`alert`/`paused`)
 *    - print record's `start`
 *    Marked with `end_estimated: true`.
 */
export function resolveEndTime(
  r: EndTimeInput,
  e: Pick<LiveEntry, "live">,
  watchState?: Pick<WatchPrinterState, "state" | "at" | "last_printing_at">,
  nowMs = Date.now(),
): ResolvedEndTime {
  const startMs = Date.parse(r.start);

  // 1. Printer's own reported end time.
  const lastEnd = e.live.last_job?.end;
  if (typeof lastEnd === "number" && Number.isFinite(lastEnd) && lastEnd > 0) {
    const endMs = lastEnd * 1000;
    if (!Number.isFinite(startMs) || endMs >= startMs) {
      return { end: new Date(endMs).toISOString(), end_estimated: false };
    }
  }

  // 2. Live-observed close in the current session.
  const seenMs = r.last_seen_printing ? Date.parse(r.last_seen_printing) : NaN;
  if (Number.isFinite(seenMs) && nowMs >= seenMs && nowMs - seenMs <= LIVE_OBSERVE_WINDOW_MS) {
    return { end: new Date(nowMs).toISOString(), end_estimated: false };
  }

  // 3. Printer's reported elapsed time + start (late close; omits heating/pauses on Moonraker).
  const elapsed = e.live.elapsed_s;
  if (typeof elapsed === "number" && Number.isFinite(elapsed) && elapsed > 0 && Number.isFinite(startMs)) {
    const endMs = startMs + elapsed * 1000;
    const stillCounting = endMs >= nowMs - LIVE_OBSERVE_WINDOW_MS * 5;
    const seen = stillCounting ? validIsoAtOrAfter(watchState?.last_printing_at, startMs) ?? validIsoAtOrAfter(r.last_seen_printing, startMs) : undefined;
    return { end: seen ?? new Date(Math.min(endMs, nowMs)).toISOString(), end_estimated: true };
  }

  // 4. Late close: never use "now". Pick best sighting, else start, and mark estimated.
  const watcherLast = validIsoAtOrAfter(watchState?.last_printing_at, startMs);
  if (watcherLast) return { end: watcherLast, end_estimated: true };

  const recordLast = validIsoAtOrAfter(r.last_seen_printing, startMs);
  if (recordLast) return { end: recordLast, end_estimated: true };

  if (watchState && ACTIVE_WATCH_STATES.has(watchState.state)) {
    const watchAt = validIsoAtOrAfter(watchState.at, startMs);
    if (watchAt) return { end: watchAt, end_estimated: true };
  }

  return { end: r.start, end_estimated: true };
}
