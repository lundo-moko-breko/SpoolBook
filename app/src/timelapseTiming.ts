import type { EaseCurve, TimelapseFrameMeta, VideoQuality } from "./types";

export const DEFAULT_EASE_SECS = 3;
export const DEFAULT_EASE_CURVE: EaseCurve = "normal";
export const DEFAULT_HOLD_SECS = 1.5;
export const QUALITY_OPTIONS: readonly { id: VideoQuality; label: string }[] = [
  { id: "small", label: "Small" },
  { id: "standard", label: "Standard" },
  { id: "high", label: "High" },
];

function easeExponent(curve: EaseCurve): number {
  if (curve === "gentle") return 1.8;
  if (curve === "sharp") return 5.0;
  return 3.0;
}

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
 * the finish ramp eases smoothly from `1000 / fps` ms toward 1000 ms (1:1 real time)
 * using the configured ease duration (`easeSecs`) and curve (`easeCurve`).
 */
export function frameDelayMs(
  index: number,
  totalFrames: number,
  finishStart: number,
  fps: number,
  easeEnd: boolean,
  easeSecs: number = DEFAULT_EASE_SECS,
  easeCurve: EaseCurve = DEFAULT_EASE_CURVE,
): number {
  const safeFps = Math.max(1, fps);
  const baseMs = 1000 / safeFps;
  if (!easeEnd || finishStart >= totalFrames || index < finishStart) {
    return Math.max(16, Math.round(baseMs));
  }
  const finishCount = totalFrames - finishStart;
  const k = index - finishStart;
  const avgSpan = (1 + safeFps) * 0.5;
  const rampLen = Math.min(
    Math.max(1, finishCount - 1),
    Math.max(1, (Math.max(1, easeSecs) * safeFps) / avgSpan),
  );
  const u = Math.min(1, (k + 1) / rampLen);
  const eased = 1 - Math.pow(1 - u, easeExponent(easeCurve));
  const targetMs = Math.max(baseMs, 1000);
  return Math.max(16, Math.round(baseMs + (targetMs - baseMs) * eased));
}

/** Total playback duration (seconds) accounting for ease-out finish frames. */
export function estimatePlaybackSecs(
  totalFrames: number,
  finishStart: number,
  fps: number,
  easeEnd: boolean,
  easeSecs: number = DEFAULT_EASE_SECS,
  easeCurve: EaseCurve = DEFAULT_EASE_CURVE,
): number {
  if (totalFrames <= 0) return 0;
  let totalMs = 0;
  for (let i = 0; i < totalFrames; i++) {
    totalMs += frameDelayMs(i, totalFrames, finishStart, fps, easeEnd, easeSecs, easeCurve);
  }
  return totalMs / 1000;
}

/**
 * Estimates output video frame count matching `plan_frames_with_ease` in `timelapse_export.rs`.
 * In fit-to-length mode (`targetSecs !== null`), only the main section is fitted to `targetSecs`;
 * the finish section eases according to `easeSecs` / `easeCurve` and is capped to `easeSecs + holdSecs`.
 */
export function estimateEasedExportFrames(
  mainCount: number,
  finishCount: number,
  fps: number,
  targetSecs: number | null,
  easeEnd: boolean,
  easeSecs: number = DEFAULT_EASE_SECS,
  easeCurve: EaseCurve = DEFAULT_EASE_CURVE,
  holdSecs: number = DEFAULT_HOLD_SECS,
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
  const exp = easeExponent(easeCurve);
  const avgSpan = (1 + safeFps) * 0.5;
  const rampLen = Math.min(
    Math.max(1, finishCount - 1),
    Math.max(1, (Math.max(1, easeSecs) * safeFps) / avgSpan),
  );
  const maxFinishOut = Math.max(1, Math.round((Math.max(1, easeSecs) + Math.max(0, holdSecs)) * safeFps));
  let finishOut = 0;
  for (let k = 0; k < finishCount; k++) {
    if (k + 1 === finishCount) {
      finishOut += 1;
      break;
    }
    const u = Math.min(1, (k + 1) / rampLen);
    const eased = 1 - Math.pow(1 - u, exp);
    const span = Math.max(1, Math.round(1 + (safeFps - 1) * eased));
    finishOut += span;
  }
  return mainOut + Math.min(finishOut, maxFinishOut);
}
