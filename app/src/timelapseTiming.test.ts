import assert from "node:assert/strict";
import test from "node:test";
import {
  estimateEasedExportFrames,
  estimatePlaybackSecs,
  frameDelayMs,
  splitFinishIndex,
} from "./timelapseTiming.ts";

test("splitFinishIndex finds trailing finish phase frames", () => {
  const frames = ["a/00001.jpg", "a/00002.jpg", "a/00003.jpg", "a/00004.jpg"];
  const meta = [
    { file: "00003.jpg", phase: "finish", steady: false },
    { file: "00004.jpg", phase: "finish", steady: false },
  ];
  assert.equal(splitFinishIndex(frames, meta), 2);
  assert.equal(splitFinishIndex(frames, []), 4);
});

test("frameDelayMs ramps smoothly from fps speed to 1000 ms real time", () => {
  const fps = 24;
  const base = Math.round(1000 / fps);
  assert.equal(frameDelayMs(0, 20, 10, fps, true), base);
  assert.equal(frameDelayMs(9, 20, 10, fps, true), base);

  const firstFinish = frameDelayMs(10, 20, 10, fps, true);
  const midFinish = frameDelayMs(13, 20, 10, fps, true);
  const lastFinish = frameDelayMs(19, 20, 10, fps, true);
  assert.ok(firstFinish > base, `expected ${firstFinish} > ${base}`);
  assert.ok(midFinish > firstFinish, `expected ${midFinish} > ${firstFinish}`);
  assert.equal(lastFinish, 1000);

  // Disabled easeEnd keeps uniform speed.
  assert.equal(frameDelayMs(19, 20, 10, fps, false), base);
});

test("estimateEasedExportFrames keeps finish section out of fit-to-length budget and caps burst", () => {
  const easedAll = estimateEasedExportFrames(60, 10, 24, null, true, 3, "normal", 1.5);
  const easedFit10 = estimateEasedExportFrames(60, 10, 24, 10, true, 3, "normal", 1.5);
  // Fit 10s @ 24fps = 240 main frames, plus the same finish frames as easedAll - 60.
  assert.equal(easedFit10 - 240, easedAll - 60);
  assert.ok(easedAll - 60 > 10 * 5, "finish frames expand toward 1:1 real time");
  assert.ok(estimatePlaybackSecs(20, 10, 15, true) > estimatePlaybackSecs(20, 10, 15, false));

  // Long finish burst is capped to (easeSecs + holdSecs) * fps.
  const longBurst = estimateEasedExportFrames(50, 40, 24, null, true, 3, "normal", 1.5);
  assert.equal(longBurst - 50, Math.round((3 + 1.5) * 24));

  // Sharp curve reaches high delay faster than gentle curve on early finish frames.
  const sharpEarly = frameDelayMs(11, 25, 10, 24, true, 5, "sharp");
  const gentleEarly = frameDelayMs(11, 25, 10, 24, true, 5, "gentle");
  assert.ok(sharpEarly > gentleEarly, `expected sharp ${sharpEarly} > gentle ${gentleEarly}`);
});
