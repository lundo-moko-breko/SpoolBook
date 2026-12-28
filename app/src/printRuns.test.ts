import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveEndTime } from "./printRuns.pure.ts";
import type { LiveEntry } from "./types.ts";

function live(overrides: Partial<LiveEntry["live"]> = {}): { live: LiveEntry["live"] } {
  return {
    live: {
      online: true,
      state: "idle",
      temps: [],
      slots: [],
      camera: true,
      thumbnail: false,
      ...overrides,
    },
  };
}

describe("resolveEndTime", () => {
  const start = "2026-12-22T10:00:00.000Z";
  const nowMs = Date.parse("2026-12-23T08:00:00.000Z"); // next morning

  it("prefers the printer's own last_job.end and marks exact", () => {
    const endSec = Date.parse("2026-12-22T11:25:00.000Z") / 1000;
    const res = resolveEndTime(
      { start },
      live({ last_job: { id: "1", file: "a.gcode", status: "completed", end: endSec } }),
      undefined,
      nowMs,
    );
    assert.deepEqual(res, { end: "2026-12-22T11:25:00.000Z", end_estimated: false });
  });

  it("uses start + elapsed_s on late close and marks estimated", () => {
    const res = resolveEndTime({ start }, live({ elapsed_s: 3600 }), undefined, nowMs);
    assert.deepEqual(res, { end: "2026-12-22T11:00:00.000Z", end_estimated: true });
  });

  it("doesn't trust a print clock that never stopped", () => {
    const seen = new Date(Date.parse(start) + 1_800_000).toISOString();
    const elapsed_s = (nowMs - Date.parse(start)) / 1000 - 200;
    const res = resolveEndTime({ start }, live({ elapsed_s }), { state: "idle", at: seen, last_printing_at: seen }, nowMs);
    assert.deepEqual(res, { end: seen, end_estimated: true });
  });

  it("uses now (exact) when observed printing within the last 2 minutes, even if elapsed_s is present", () => {
    const liveNow = Date.parse("2026-12-22T11:15:00.000Z");
    const res = resolveEndTime(
      { start, last_seen_printing: "2026-12-22T11:14:15.000Z" },
      live({ elapsed_s: 3600 }),
      undefined,
      liveNow,
    );
    assert.deepEqual(res, { end: "2026-12-22T11:15:00.000Z", end_estimated: false });
  });

  it("uses watcher last_printing_at on late close and never uses now", () => {
    const res = resolveEndTime(
      { start, last_seen_printing: "2026-12-22T10:40:00.000Z" },
      live(),
      { state: "idle", at: "2026-12-23T08:00:00.000Z", last_printing_at: "2026-12-22T11:12:00.000Z" },
      nowMs,
    );
    assert.deepEqual(res, { end: "2026-12-22T11:12:00.000Z", end_estimated: true });
  });

  it("falls back to record last_seen_printing when watcher has no last_printing_at", () => {
    const res = resolveEndTime(
      { start, last_seen_printing: "2026-12-22T10:45:00.000Z" },
      live(),
      { state: "idle", at: "2026-12-23T08:00:00.000Z" },
      nowMs,
    );
    assert.deepEqual(res, { end: "2026-12-22T10:45:00.000Z", end_estimated: true });
  });

  it("uses watcher at when watcher was still in an active state", () => {
    const res = resolveEndTime(
      { start },
      live(),
      { state: "watching", at: "2026-12-22T11:30:00.000Z" },
      nowMs,
    );
    assert.deepEqual(res, { end: "2026-12-22T11:30:00.000Z", end_estimated: true });
  });

  it("falls back to print start (never now) when no sightings exist", () => {
    const res = resolveEndTime(
      { start },
      live(),
      { state: "idle", at: "2026-12-23T08:00:00.000Z" },
      nowMs,
    );
    assert.deepEqual(res, { end: start, end_estimated: true });
    assert.notEqual(res.end, new Date(nowMs).toISOString());
  });
});
