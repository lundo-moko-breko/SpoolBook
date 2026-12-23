// Pure helpers for BLE sensor picking, breath detection, optional QR labels,
// sensor move history, and rated temperature warnings.
// Zero DOM/API imports so `node --test` can execute directly.

import { appendMove } from "./places.pure.ts";
import type { BleHeardSensor, MoveRecord, Place } from "./types.ts";

export const BREATH_HINT = "Breathe on the sensor to find it.";
export const BREATH_RH_DELTA = 5;
export const BREATH_WINDOW_MS = 30_000;
export const SENSOR_QR_PREFIX = "spoolbook:sensor/";

export interface RhSample {
  t: number;
  rh: number;
}

/** Last 4 hex/alphanumeric characters of a sensor's address or ID (for marker pen & compact label). */
export function sensorLast4(id: string): string | null {
  if (id.startsWith("ble:govee:")) {
    const last = id.split(":").pop()?.trim();
    if (!last) return null;
    return last.slice(-4).toUpperCase();
  }
  if (id.startsWith("ble:mac:")) {
    const hex = id.slice("ble:mac:".length).replace(/[^0-9a-fA-F]/g, "").toUpperCase();
    if (!hex) return null;
    return hex.slice(-4);
  }
  const clean = id.replace(/[^0-9a-zA-Z]/g, "").toUpperCase();
  return clean.length ? clean.slice(-4) : null;
}

/**
 * Sorts heard BLE sensors strongest RSSI first (closest/loudest at top).
 * Sensors without an RSSI reading go last, keeping relative order stable.
 */
export function sortHeardByRssi<T extends Pick<BleHeardSensor, "rssi" | "id">>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const ra = typeof a.rssi === "number" && Number.isFinite(a.rssi) ? a.rssi : -Infinity;
    const rb = typeof b.rssi === "number" && Number.isFinite(b.rssi) ? b.rssi : -Infinity;
    if (rb !== ra) return rb - ra;
    return a.id.localeCompare(b.id);
  });
}

/** Human-readable proximity label from RSSI ("near" or "far"). */
export function rssiDistanceLabel(rssi?: number | null): "near" | "far" | "" {
  if (typeof rssi !== "number" || !Number.isFinite(rssi)) return "";
  return rssi >= -68 ? "near" : "far";
}

/** Appends latest RH readings into a rolling sample history (retaining ~60 s). */
export function recordBreathSamples(
  prev: Record<string, RhSample[]>,
  heard: Pick<BleHeardSensor, "id" | "radio_id" | "rh">[],
  nowMs = Date.now(),
  keepMs = BREATH_WINDOW_MS * 2,
): Record<string, RhSample[]> {
  const cutoff = nowMs - keepMs;
  const next: Record<string, RhSample[]> = {};
  for (const [k, samples] of Object.entries(prev)) {
    const kept = samples.filter((s) => s.t >= cutoff);
    if (kept.length) next[k] = kept;
  }
  for (const h of heard) {
    if (typeof h.rh !== "number" || !Number.isFinite(h.rh)) continue;
    const keys = new Set([h.id, h.radio_id].filter(Boolean));
    for (const k of keys) {
      const existing = next[k] ?? [];
      const last = existing[existing.length - 1];
      if (last && last.t === nowMs && last.rh === h.rh) continue;
      next[k] = [...existing, { t: nowMs, rh: h.rh }];
    }
  }
  return next;
}

/**
 * Returns true when a sensor's RH jumped sharply (default: >= +5 points within 30 s).
 * Slow drift over a longer period does not trigger.
 */
export function detectBreath(
  samples: RhSample[] | undefined,
  nowMs?: number,
  thresholdRh = BREATH_RH_DELTA,
  windowMs = BREATH_WINDOW_MS,
): boolean {
  if (!samples || samples.length < 2) return false;
  const latest = samples[samples.length - 1];
  const refNow = nowMs ?? latest.t;
  if (refNow - latest.t > windowMs) return false;
  const windowStart = latest.t - windowMs;
  let minRh = Infinity;
  for (let i = 0; i < samples.length - 1; i++) {
    const s = samples[i];
    if (s.t >= windowStart && s.t <= latest.t) {
      if (s.rh < minRh) minRh = s.rh;
    }
  }
  if (!Number.isFinite(minRh)) return false;
  return latest.rh - minRh >= thresholdRh;
}

/** Optional QR payload for a sensor label: `spoolbook:sensor/<ble id>`. */
export function sensorQrPayload(bleId: string): string {
  return `${SENSOR_QR_PREFIX}${bleId.trim()}`;
}

/** Parses a `spoolbook:sensor/<ble id>` QR payload; returns the `ble:...` id or null. */
export function parseSensorQr(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.toLowerCase().startsWith(SENSOR_QR_PREFIX)) return null;
  const id = trimmed.slice(SENSOR_QR_PREFIX.length).trim();
  if (!/^ble:[a-zA-Z0-9:._-]+$/.test(id)) return null;
  return id;
}

export interface PlannedPlaceChange {
  place: Place;
  action: "removed" | "linked";
}

/**
 * Computes the updated Place records for linking/moving a sensor to `targetPlaceId`
 * (or unlinking when `targetPlaceId` is empty).
 * Moves the link off any previous place and records a MoveRecord in `Place.moves`
 * on both the old and new places.
 */
export function planSensorMove(
  places: Place[],
  sensor: { source: "homebridge" | "familiar" | "ble"; id: string; name: string; maker?: string; model?: string },
  targetPlaceId: string,
  nowIso = new Date().toISOString(),
  by?: string,
): PlannedPlaceChange[] {
  const oldPlace = places.find((p) => p.sensor?.id === sensor.id);
  const targetPlace = targetPlaceId ? places.find((p) => p.id === targetPlaceId) : undefined;
  const changes: PlannedPlaceChange[] = [];

  if (oldPlace && oldPlace.id === targetPlace?.id) {
    // Already linked here; update metadata if changed without recording a move.
    const same =
      oldPlace.sensor?.name === sensor.name &&
      oldPlace.sensor?.model === sensor.model &&
      oldPlace.sensor?.source === sensor.source;
    if (!same) {
      changes.push({
        place: { ...oldPlace, sensor: { ...sensor } },
        action: "linked",
      });
    }
    return changes;
  }

  if (oldPlace) {
    const move: MoveRecord = {
      at: nowIso,
      from: oldPlace.id,
      to: targetPlace ? targetPlace.id : "unlinked",
      ...(by ? { by } : {}),
    };
    const nextOld: Place = { ...oldPlace, moves: appendMove(oldPlace.moves, move) };
    delete nextOld.sensor;
    changes.push({ place: nextOld, action: "removed" });
  }

  if (targetPlace) {
    const move: MoveRecord = {
      at: nowIso,
      ...(oldPlace ? { from: oldPlace.id } : {}),
      to: targetPlace.id,
      ...(by ? { by } : {}),
    };
    const nextTarget: Place = {
      ...targetPlace,
      sensor: {
        source: sensor.source,
        id: sensor.id,
        name: sensor.name,
        ...(sensor.maker ? { maker: sensor.maker } : {}),
        ...(sensor.model ? { model: sensor.model } : {}),
      },
      moves: appendMove(targetPlace.moves, move),
    };
    changes.push({ place: nextTarget, action: "linked" });
  }

  return changes;
}

/**
 * Rated operating temperature range `[min_c, max_c]` from the maker's spec.
 * Mirrors `model_rated_c` in `crates/spoolbook-sensors/src/ble.rs`.
 */
export function sensorRatedC(model?: string | null): [number, number] | null {
  if (!model) return null;
  const norm = model.trim().toLowerCase();
  if (norm === "govee h5074" || norm === "h5074") return [-20, 60];
  return null;
}

export interface SensorTempWarning {
  level: "soft" | "strong";
  message: string;
}

/**
 * Warns when a sensor is inside a dryer running near or above its rated maximum temperature:
 * - strong warning when the sensor itself reports `>= rated_c[1]`
 * - soft warning ("at the sensor limit") when the dryer's set temp is within 5 °C of `rated_c[1]`
 */
export function sensorTempWarning(
  ratedC: [number, number] | null,
  opts: { setTempC?: number | null; measuredC?: number | null; isDryer?: boolean },
): SensorTempWarning | null {
  if (!ratedC) return null;
  const maxC = ratedC[1];
  const measured = opts.measuredC;
  const setTemp = opts.setTempC;

  if (typeof measured === "number" && Number.isFinite(measured) && measured >= maxC) {
    return {
      level: "strong",
      message: `Sensor reading ${Math.round(measured * 10) / 10} °C is at or above its rated max (${maxC} °C).`,
    };
  }

  if (opts.isDryer && typeof setTemp === "number" && Number.isFinite(setTemp) && setTemp >= maxC - 5) {
    if (setTemp > maxC) {
      return {
        level: "soft",
        message: `Dryer is set to ${setTemp} °C, above this sensor's rated max (${maxC} °C) — at the sensor limit.`,
      };
    }
    return {
      level: "soft",
      message: `Dryer is set to ${setTemp} °C — at the sensor limit (rated max ${maxC} °C).`,
    };
  }

  return null;
}
