import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { carriedRule, FINISHED_DEFAULT, finishedRule, noteCleared, settleEnds } from "./finishedRule.pure.ts";
import type { LiveEntry, PlateWatch } from "./types.ts";

const T = Date.parse("2026-12-28T12:00:00Z");
const MIN = 60000;
const entry = (state: string, more: Partial<LiveEntry> = {}) =>
  ({ id: "a1", nickname: "Desk A1", kind: "bambu", at: new Date(T).toISOString(), live: { online: true, state, file: "vase.3mf", temps: [], slots: [] }, ...more }) as unknown as LiveEntry;
const plate = (state: PlateWatch["state"]) => ({ a1: { state, ended_at: null, checked_at: null, cleared_at: null, finished_picture: null } });

describe("finished rule", () => {
  it("reads the library's rule, and falls back on odd values", () => {
    assert.deepEqual(finishedRule(undefined), FINISHED_DEFAULT);
    assert.deepEqual(finishedRule({ id: "stash", finished: { rule: "either", minutes: 0 } }), { rule: "either", minutes: 0 });
    assert.deepEqual(finishedRule({ id: "stash", finished: { rule: "moon" as never, minutes: -3 } }), FINISHED_DEFAULT);
  });

  it("shows what the Hub worked out, whatever this device noted", () => {
    const ended = { state: "complete" as const, at: "2026-12-28T11:59:00Z", over: true, cleared: false };
    const r = settleEnds([entry("complete", { ended })], {}, { rule: "time", minutes: 0 }, T);
    assert.equal(r.list[0].live.state, "idle");
    assert.equal(r.list[0].live.ended?.cleared, false);
    const open = settleEnds([entry("complete", { ended: { ...ended, over: false } })], {}, { rule: "time", minutes: 1 }, T + 90 * MIN);
    assert.equal(open.list[0].live.state, "complete");
  });

  it("clears here at once, for this print only", () => {
    const ended = { state: "complete" as const, at: "2026-12-28T12:00:00Z", over: false };
    const first = settleEnds([entry("complete", { ended })], {}, FINISHED_DEFAULT, T);
    const seen = noteCleared(first.seen, "a1");
    const after = settleEnds([entry("complete", { ended })], seen, FINISHED_DEFAULT, T).list[0].live;
    assert.deepEqual([after.state, after.ended?.cleared], ["idle", true]);
    const next = settleEnds([entry("complete", { ended: { ...ended, at: "2026-12-28T15:00:00Z" } })], seen, FINISHED_DEFAULT, T);
    assert.equal(next.list[0].live.state, "complete");
  });

  it("works it out itself with an older Hub", () => {
    const { seen } = settleEnds([entry("complete")], {}, FINISHED_DEFAULT, T);
    const state = (mins: number, p?: PlateWatch["state"], rule = FINISHED_DEFAULT) => settleEnds([entry("complete")], seen, rule, T + mins * MIN, p ? plate(p) : {}).list[0].live.state;
    assert.equal(state(29), "complete");
    assert.equal(state(31), "idle");
    assert.equal(state(31, "objects"), "complete");
    assert.equal(state(1, "clear"), "idle");
    assert.equal(state(31, "objects", { rule: "either", minutes: 30 }), "idle");
    assert.equal(state(1, "clear", { rule: "time", minutes: 30 }), "complete");
    // Nothing changed: nothing to save.
    assert.equal(settleEnds([entry("complete")], seen, FINISHED_DEFAULT, T).seen, seen);
    assert.deepEqual(settleEnds([entry("printing")], seen, FINISHED_DEFAULT, T).seen, {});
  });

  it("carries this computer's old time over once", () => {
    assert.deepEqual(carriedRule({ id: "stash" }, 60), { rule: "picture", minutes: 60 });
    assert.equal(carriedRule({ id: "stash", finished: { rule: "time" } }, 60), null);
    assert.equal(carriedRule(undefined, 30), null);
  });
});
