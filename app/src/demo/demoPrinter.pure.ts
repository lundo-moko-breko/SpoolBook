// Pure state machine for the pretend printer in the standalone SpoolBook demo.
// Computes all printer state deterministically from start time, pauses, stop
// time, and `nowMs` so backgrounding or clock jumps stay accurate.

export interface DemoPause {
  startMs: number;
  endMs?: number;
}

export interface DemoPrintJob {
  id: string;
  printId: string;
  modelId: string;
  file: string;
  color: string;
  material: string;
  slotIndex: number;
  spoolId?: string;
  startMs: number;
  pauses: DemoPause[];
  stoppedAtMs?: number;
  /** Heating phase duration in ms (default 15_000). */
  heatingMs: number;
  /** Total print duration in ms including heating (default 120_000). */
  durationMs: number;
  totalLayers: number;
  totalGrams: number;
  nozzleTarget: number;
  bedTarget: number;
  ambientTemp?: number;
}

export type DemoPrinterPhase = "heating" | "printing" | "paused" | "complete" | "cancelled";

export interface DemoPrinterSnapshot {
  phase: DemoPrinterPhase;
  liveState: "printing" | "paused" | "complete" | "cancelled";
  stage: string;
  progress: number;
  layer: number;
  layers: number;
  elapsedS: number;
  remainingS: number;
  nozzleActual: number;
  nozzleTarget: number;
  bedActual: number;
  bedTarget: number;
  usedG: number;
  totalG: number;
  shareUsed: number;
  finishedAtMs?: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Total paused milliseconds overlapping `[job.startMs, untilMs]`. */
export function pausedMsUntil(job: DemoPrintJob, untilMs: number): number {
  let total = 0;
  for (const p of job.pauses) {
    const start = Math.max(job.startMs, p.startMs);
    const end = Math.min(untilMs, p.endMs ?? untilMs);
    if (end > start) total += end - start;
  }
  return total;
}

/** Active (non-paused) elapsed milliseconds up to `nowMs` (or `stoppedAtMs`). */
export function activeElapsedMs(job: DemoPrintJob, nowMs: number): number {
  const effectiveNow = job.stoppedAtMs !== undefined ? Math.min(nowMs, job.stoppedAtMs) : nowMs;
  if (effectiveNow <= job.startMs) return 0;
  const wall = effectiveNow - job.startMs;
  const paused = pausedMsUntil(job, effectiveNow);
  return Math.max(0, wall - paused);
}

/** Exact timestamp when an unstopped job reaches `job.durationMs` of active time. */
export function completionTimestampMs(job: DemoPrintJob): number {
  let target = job.startMs + job.durationMs;
  const sorted = [...job.pauses].sort((a, b) => a.startMs - b.startMs);
  for (const p of sorted) {
    const start = Math.max(job.startMs, p.startMs);
    if (start >= target) break;
    if (p.endMs === undefined) {
      // Currently paused before completion; completion time is not yet reached.
      return Number.POSITIVE_INFINITY;
    }
    const end = Math.max(start, p.endMs);
    target += end - start;
  }
  return target;
}

export function isDemoJobPaused(job: DemoPrintJob): boolean {
  return job.stoppedAtMs === undefined && job.pauses.some((p) => p.endMs === undefined);
}

export function pauseDemoJob(job: DemoPrintJob, nowMs: number): DemoPrintJob {
  if (job.stoppedAtMs !== undefined) return job;
  if (isDemoJobPaused(job)) return job;
  if (activeElapsedMs(job, nowMs) >= job.durationMs) return job;
  return {
    ...job,
    pauses: [...job.pauses, { startMs: Math.max(job.startMs, nowMs) }],
  };
}

export function resumeDemoJob(job: DemoPrintJob, nowMs: number): DemoPrintJob {
  if (job.stoppedAtMs !== undefined) return job;
  if (!isDemoJobPaused(job)) return job;
  return {
    ...job,
    pauses: job.pauses.map((p) =>
      p.endMs === undefined ? { ...p, endMs: Math.max(p.startMs, nowMs) } : p,
    ),
  };
}

export function stopDemoJob(job: DemoPrintJob, nowMs: number): DemoPrintJob {
  if (job.stoppedAtMs !== undefined) return job;
  if (activeElapsedMs(job, nowMs) >= job.durationMs) return job;
  const stopAt = Math.max(job.startMs, nowMs);
  return {
    ...job,
    pauses: job.pauses.map((p) =>
      p.endMs === undefined ? { ...p, endMs: Math.max(p.startMs, stopAt) } : p,
    ),
    stoppedAtMs: stopAt,
  };
}

export function computeDemoSnapshot(job: DemoPrintJob, nowMs: number): DemoPrinterSnapshot {
  const ambient = job.ambientTemp ?? 24;
  const heatingMs = Math.max(0, Math.min(job.heatingMs, job.durationMs));
  const printingDurationMs = Math.max(1, job.durationMs - heatingMs);
  const activeMs = activeElapsedMs(job, nowMs);
  const paused = isDemoJobPaused(job);
  const cancelled = job.stoppedAtMs !== undefined;
  const complete = !cancelled && activeMs >= job.durationMs;

  let printFrac = 0;
  let layer = 0;
  if (complete) {
    printFrac = 1;
    layer = job.totalLayers;
  } else if (activeMs >= heatingMs) {
    printFrac = Math.max(0, Math.min(1, (activeMs - heatingMs) / printingDurationMs));
    layer = Math.min(job.totalLayers, Math.max(1, Math.floor(printFrac * job.totalLayers) + 1));
  }

  const shareUsed = complete ? 1 : printFrac;
  const usedG = round1(job.totalGrams * shareUsed);
  const elapsedS = Math.floor(Math.min(activeMs, job.durationMs) / 1000);
  const remainingS = complete || cancelled ? 0 : Math.max(0, Math.ceil((job.durationMs - activeMs) / 1000));

  if (complete) {
    const finishedAtMs = completionTimestampMs(job);
    const sinceFinishMs = Math.max(0, nowMs - finishedAtMs);
    const coolFrac = Math.min(1, sinceFinishMs / 60_000);
    return {
      phase: "complete",
      liveState: "complete",
      stage: "Finished",
      progress: 1,
      layer: job.totalLayers,
      layers: job.totalLayers,
      elapsedS: Math.floor(job.durationMs / 1000),
      remainingS: 0,
      nozzleActual: round1(job.nozzleTarget - (job.nozzleTarget - ambient) * coolFrac),
      nozzleTarget: 0,
      bedActual: round1(job.bedTarget - (job.bedTarget - ambient) * coolFrac * 0.7),
      bedTarget: 0,
      usedG: round1(job.totalGrams),
      totalG: round1(job.totalGrams),
      shareUsed: 1,
      finishedAtMs,
    };
  }

  if (cancelled) {
    const heatAtStop = heatingMs > 0 ? Math.min(1, activeMs / heatingMs) : 1;
    const nozzleAtStop = ambient + (job.nozzleTarget - ambient) * heatAtStop;
    const bedAtStop = ambient + (job.bedTarget - ambient) * Math.min(1, heatAtStop * 1.15);
    const sinceStopMs = Math.max(0, nowMs - (job.stoppedAtMs ?? nowMs));
    const coolFrac = Math.min(1, sinceStopMs / 60_000);
    return {
      phase: "cancelled",
      liveState: "cancelled",
      stage: "Stopped",
      progress: printFrac,
      layer,
      layers: job.totalLayers,
      elapsedS,
      remainingS: 0,
      nozzleActual: round1(nozzleAtStop - (nozzleAtStop - ambient) * coolFrac),
      nozzleTarget: 0,
      bedActual: round1(bedAtStop - (bedAtStop - ambient) * coolFrac * 0.7),
      bedTarget: 0,
      usedG,
      totalG: round1(job.totalGrams),
      shareUsed,
      finishedAtMs: job.stoppedAtMs,
    };
  }

  if (activeMs < heatingMs) {
    const heatFrac = heatingMs > 0 ? Math.max(0, Math.min(1, activeMs / heatingMs)) : 1;
    const nozzleActual = round1(ambient + (job.nozzleTarget - ambient) * heatFrac);
    const bedActual = round1(ambient + (job.bedTarget - ambient) * Math.min(1, heatFrac * 1.15));
    return {
      phase: paused ? "paused" : "heating",
      liveState: paused ? "paused" : "printing",
      stage: paused ? "Paused" : "Heating nozzle & bed",
      progress: 0,
      layer: 0,
      layers: job.totalLayers,
      elapsedS,
      remainingS,
      nozzleActual,
      nozzleTarget: job.nozzleTarget,
      bedActual,
      bedTarget: job.bedTarget,
      usedG: 0,
      totalG: round1(job.totalGrams),
      shareUsed: 0,
    };
  }

  const nozzleActual = paused
    ? round1(Math.max(ambient, job.nozzleTarget - 5))
    : round1(job.nozzleTarget + Math.sin(activeMs / 3500) * 0.4);
  const bedActual = round1(job.bedTarget + Math.cos(activeMs / 5000) * 0.2);

  return {
    phase: paused ? "paused" : "printing",
    liveState: paused ? "paused" : "printing",
    stage: paused ? "Paused" : "Printing",
    progress: printFrac,
    layer,
    layers: job.totalLayers,
    elapsedS,
    remainingS,
    nozzleActual,
    nozzleTarget: job.nozzleTarget,
    bedActual,
    bedTarget: job.bedTarget,
    usedG,
    totalG: round1(job.totalGrams),
    shareUsed,
  };
}

/**
 * Pure helper for idempotent spool deduction on print completion/stop.
 * Returns the updated `remaining_g` and how many grams were deducted this call.
 */
export function settleDemoSpool(
  remainingG: number | undefined,
  weightG: number | undefined,
  usedG: number,
  alreadySettled: boolean,
): { nextRemainingG: number | undefined; deductedG: number } {
  if (alreadySettled || usedG <= 0) {
    return { nextRemainingG: remainingG, deductedG: 0 };
  }
  const base = remainingG ?? weightG;
  if (base === undefined) {
    return { nextRemainingG: undefined, deductedG: round1(usedG) };
  }
  const deductedG = round1(Math.min(base, usedG));
  const nextRemainingG = Math.max(0, round1(base - usedG));
  return { nextRemainingG, deductedG };
}
