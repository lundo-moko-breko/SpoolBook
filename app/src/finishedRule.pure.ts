// When a print that ended goes back to Idle. The computer that reads the
// printers works it out (finished.rs); this shows it, and stands in for an
// older Hub and the demo, which don't.

import type { EndedPrint, FinishedRule, LiveEntry, PlateWatch, StashSettings } from "./types";

export const FINISHED_DEFAULT: FinishedRule = { rule: "picture", minutes: 30 };

export function finishedRule(s?: StashSettings): FinishedRule {
  const f = s?.finished;
  const m = Number(f?.minutes ?? NaN);
  return {
    rule: f?.rule === "time" || f?.rule === "either" ? f.rule : "picture",
    minutes: Number.isInteger(m) && m >= 0 && m <= 7 * 24 * 60 ? m : FINISHED_DEFAULT.minutes,
  };
}

/** What this device noted by itself: when it first saw each print end, and "Bed cleared". */
export type SeenEnds = Record<string, { key: string; at: string; ack?: boolean }>;

const keyOf = (e: LiveEntry) => (e.ended ? `${e.ended.state}|${e.ended.file ?? ""}|${e.ended.at}` : `${e.live.state}|${e.live.file ?? ""}`);

/** The list as the monitor shows it, and this device's notes (the same object when nothing changed). */
export function settleEnds(
  list: LiveEntry[],
  before: SeenEnds,
  rule: FinishedRule,
  now: number,
  plates: Record<string, PlateWatch | null> = {},
): { list: LiveEntry[]; seen: SeenEnds } {
  let seen = before;
  const out = list.map((e) => {
    const st = e.live.state;
    if (st !== "complete" && st !== "cancelled") {
      if ((st === "printing" || st === "paused") && seen[e.id]) {
        seen = { ...seen };
        delete seen[e.id];
      }
      return e;
    }
    const key = keyOf(e);
    if (seen[e.id]?.key !== key) seen = { ...seen, [e.id]: { key, at: e.at || new Date(now).toISOString() } };
    const mine = seen[e.id];
    const pw = e.plate_watch ?? plates[e.id] ?? undefined;
    let ended: EndedPrint;
    if (e.ended) {
      ended = { ...e.ended, over: e.ended.over || !!mine.ack, cleared: e.ended.cleared || !!mine.ack };
    } else {
      const at = pw?.ended_at ?? mine.at;
      const byTime = rule.minutes > 0 && now - Date.parse(at) > rule.minutes * 60000;
      const clear = pw?.state === "clear";
      const waits = pw?.state === "objects" || pw?.state === "waiting";
      const over = rule.rule === "time" ? byTime : clear || (rule.rule === "picture" && waits ? false : byTime);
      ended = { state: st, at, file: e.live.file, over: !!mine.ack || over, cleared: !!mine.ack || clear };
    }
    return { ...e, live: { ...e.live, ended, plate_watch: pw, ...(ended.over ? { state: "idle" as const } : {}) } };
  });
  return { list: out, seen };
}

/** Notes "Bed cleared" on this device, so its screen changes at once. */
export function noteCleared(seen: SeenEnds, id: string): SeenEnds {
  return seen[id] ? { ...seen, [id]: { ...seen[id], ack: true } } : seen;
}

/** The time this computer had before the rule was the library's, when that has none yet. Null: nothing to carry over. */
export function carriedRule(s: StashSettings | undefined, minutes: number): FinishedRule | null {
  return s?.finished || minutes === FINISHED_DEFAULT.minutes ? null : { ...FINISHED_DEFAULT, minutes };
}
