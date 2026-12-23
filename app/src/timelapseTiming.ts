import type { TimelapseFrameMeta } from "./types";

/**
 * Returns the index where the trailing `phase === "finish"` section begins,
 * or `frames.length` if there are no finish frames.
 */
export function splitFinishIndex(
  frames: readonly string[],
  meta: readonly TimelapseFrameMeta[],
): number {
  if (frames.length === 0 || meta.length === 0) return frames.length;
  const byFile = new Map<string, TimelapseFrameMeta>();
  for (const m of meta) byFile.set(m.file, m);
  let idx = frames.length;
  while (idx > 0) {
    const path = frames[idx - 1];
    const file = path.split("/").pop() || path;
    if (byFile.get(file)?.phase === "finish") {
      idx--;
    } else {
      break;
    }
  }
  return idx;
}

/**
 * Computes the playback delay (ms) for `index` in the in-app timelapse player.
 * Main frames play at `1000 / fps` ms. When `easeEnd` is enabled and finish frames exist,
 * the first ~60% of finish frames ease out quadratically toward 1000 ms (1:1 real time),
 * and the remaining finish frames play at 1000 ms.
 */
export function frameDelayMs(
  index: number,
  totalFrames: number,
  finishStart: number,
  fps: number,
  easeEnd: boolean,
): number {
  const safeFps = Math.max(1, fps);
  const baseMs = 1000 / safeFps;
  if (!easeEnd || finishStart >= totalFrames || index < finishStart) {
    return Math.max(16, Math.round(baseMs));
  }
  const finishCount = totalFrames - finishStart;
  const k = index - finishStart;
  const rampLen = Math.max(1, Math.round(finishCount * 0.6));
  const t = k < rampLen ? (k + 1) / rampLen : 1;
  const eased = 1 - (1 - t) * (1 - t);
  const targetMs = Math.max(baseMs, 1000);
  return Math.max(16, Math.round(baseMs + (targetMs - baseMs) * eased));
}

/** Total playback duration (seconds) accounting for ease-out finish frames. */
export function estimatePlaybackSecs(
  totalFrames: number,
  finishStart: number,
  fps: number,
  easeEnd: boolean,
): number {
  if (totalFrames <= 0) return 0;
  let totalMs = 0;
  for (let i = 0; i < totalFrames; i++) {
    totalMs += frameDelayMs(i, totalFrames, finishStart, fps, easeEnd);
  }
  return totalMs / 1000;
}

/**
 * Estimates output video frame count matching `plan_frames_with_ease` in `timelapse_export.rs`.
 * In fit-to-length mode (`targetSecs !== null`), only the main section is fitted to `targetSecs`;
 * the finish section keeps its natural eased length.
 */
export function estimateEasedExportFrames(
  mainCount: number,
  finishCount: number,
  fps: number,
  targetSecs: number | null,
  easeEnd: boolean,
): number {
  const safeFps = Math.max(1, fps);
  if (!easeEnd || finishCount <= 0) {
    const total = mainCount + finishCount;
    if (total <= 0) return 0;
    return targetSecs !== null ? Math.max(1, Math.round(targetSecs * safeFps)) : total;
  }
  const mainOut =
    mainCount <= 0
      ? 0
      : targetSecs !== null
        ? Math.max(1, Math.round(targetSecs * safeFps))
        : mainCount;
  const rampLen = Math.max(1, Math.round(finishCount * 0.6));
  let finishOut = 0;
  for (let k = 0; k < finishCount; k++) {
    const t = k < rampLen ? (k + 1) / rampLen : 1;
    const eased = 1 - (1 - t) * (1 - t);
    const outPerCap = Math.max(1, Math.round(1 + (safeFps - 1) * eased));
    finishOut += outPerCap;
  }
  return mainOut + finishOut;
}
