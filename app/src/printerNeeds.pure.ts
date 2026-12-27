import type { LiveEntry, LiveNeeds, PrinterWatchInfo } from "./types";

/** Minimal live printer shape used by pure status/camera wording helpers. */
export type LiveStatusLike = Pick<LiveEntry, "id" | "nickname" | "kind" | "needs"> & {
  live: Pick<LiveEntry["live"], "online" | "camera" | "problem">;
};

/**
 * Human-readable message for a structured `LiveNeeds` reason.
 * On phones/browsers (`inHub = true`), directs the user to the Hub's computer.
 */
export function printerNeedsMessage(nickname: string, needs: LiveNeeds, inHub = false): string {
  const name = nickname.trim() || "This printer";
  switch (needs) {
    case "needs_access_code":
      return inHub
        ? `${name} needs its access code on the Hub's computer`
        : `${name} needs its access code on this computer`;
    case "needs_address":
      return inHub
        ? `${name} needs its address on the Hub's computer`
        : `${name} needs its address in Live status settings`;
    case "needs_serial":
      return inHub
        ? `${name} needs its serial number on the Hub's computer`
        : `${name} needs its serial number in Live status settings`;
  }
}

/**
 * One-line Home reminder when any Bambu printer needs its access code here
 * (e.g. opening an existing library on a new computer).
 */
export function homeAccessCodeReminder(
  entries: readonly Pick<LiveEntry, "id" | "nickname" | "kind" | "needs">[],
  inHub = false,
): { printers: Pick<LiveEntry, "id" | "nickname">[]; text: string } | null {
  const missing = entries.filter((e) => e.needs === "needs_access_code");
  if (missing.length === 0) return null;
  const where = inHub ? "on the Hub's computer" : "on this computer";
  let text: string;
  if (missing.length === 1) {
    text = `${missing[0].nickname} needs its access code ${where}.`;
  } else if (missing.length === 2) {
    text = `${missing[0].nickname} and ${missing[1].nickname} need their access codes ${where}.`;
  } else {
    text = `${missing.length} printers need their access codes ${where}: ${missing.map((p) => p.nickname).join(", ")}.`;
  }
  return {
    printers: missing.map((p) => ({ id: p.id, nickname: p.nickname })),
    text,
  };
}

/**
 * Partition Monitor Wall printers that don't currently have a camera tile into:
 * - `needsSetup`: missing access code / address / serial (structured `needs`)
 * - `offline`: not connected for another reason
 * - `noCamera`: online and genuinely has no camera
 */
export function partitionWallNoCamera<T extends LiveStatusLike>(entries: readonly T[]): {
  needsSetup: T[];
  offline: T[];
  noCamera: T[];
} {
  const needsSetup: T[] = [];
  const offline: T[] = [];
  const noCamera: T[] = [];
  for (const e of entries) {
    if (e.live.camera) continue;
    if (e.needs) {
      needsSetup.push(e);
    } else if (!e.live.online) {
      offline.push(e);
    } else {
      noCamera.push(e);
    }
  }
  return { needsSetup, offline, noCamera };
}

/**
 * Placeholder message for the Monitor Detail camera box when `view === "off"`.
 * Never says "No camera" unless the printer is online and has no camera.
 */
export function detailCameraNote(entry: LiveStatusLike, inHub = false): string {
  if (entry.live.camera) return "Camera off";
  if (entry.needs) return printerNeedsMessage(entry.nickname, entry.needs, inHub);
  if (!entry.live.online) return "Not connected";
  if (entry.kind === "anycubic") return "LAN Mode's camera isn't supported yet. With Rinkhals on the printer, SpoolBook shows its camera instead.";
  return "No camera found on this printer";
}

/**
 * Problem/status notice for a printer that isn't online (Detail notice & CompactCard).
 */
export function offlineStatusNote(entry: LiveStatusLike, inHub = false): string | null {
  if (entry.needs) return printerNeedsMessage(entry.nickname, entry.needs, inHub);
  if (!entry.live.online) return entry.live.problem ?? "Not connected";
  return entry.live.problem ?? null;
}

/**
 * Skip/unavailable reason for SpoolBook timelapse derived from `PrinterWatchInfo`.
 * Only says "This printer has no camera" when the printer is online without a camera.
 */
export function watchInfoSkipReason(
  info: PrinterWatchInfo,
  nickname: string,
  inHub = false,
): string | null {
  if (info.needs) return printerNeedsMessage(nickname, info.needs, inHub);
  if (info.online === false) return "Not connected";
  if (!info.has_camera) return "This printer has no camera";
  if (!info.watching_on) return "Camera watching is off";
  if (!info.printer_watch_on) return "Camera watching is off for this printer";
  return null;
}

/**
 * Monitor Detail timelapse unavailable/cannot-start wording.
 * Respects structured `entry.needs` and `!entry.live.online` before any "no camera" reason.
 */
export function timelapseUnavailableText(
  entry: LiveStatusLike,
  reason: string | null | undefined,
  cannotStartReason: string | null | undefined,
  inHub = false,
): string | null {
  if (entry.needs) return printerNeedsMessage(entry.nickname, entry.needs, inHub);
  if (!entry.live.online) return "Not connected";
  if (cannotStartReason) return cannotStartReason;
  if (reason === "no_camera") return "no camera";
  if (reason === "watching_off") return "camera watching is off";
  if (reason === "printer_off") return "off for this printer";
  return reason ?? null;
}

/**
 * Camera Watch status wording for a printer row or summary.
 * Overrides stale `"no_camera"` / `"offline"` with structured `needs` or `"Not connected"`.
 */
export function cameraWatchStatusText(
  watchState: string | undefined,
  entry: LiveStatusLike | undefined,
  inHub = false,
): { text: string; needsSetup: boolean } {
  if (entry?.needs) {
    return { text: printerNeedsMessage(entry.nickname, entry.needs, inHub), needsSetup: true };
  }
  if (entry && !entry.live.online) {
    return { text: "Not connected", needsSetup: false };
  }
  switch (watchState) {
    case "watching":
      return { text: "Watching", needsSetup: false };
    case "idle":
      return { text: "Waiting for a print", needsSetup: false };
    case "no_camera":
      return { text: "No camera SpoolBook can read", needsSetup: false };
    case "offline":
      return { text: "Not connected", needsSetup: false };
    case "paused":
      return { text: "Paused", needsSetup: false };
    case "off":
      return { text: "Off", needsSetup: false };
    default:
      return { text: watchState ?? "Off", needsSetup: false };
  }
}

/**
 * Print log "no picture" note: if the recorded reason was `no_camera` (or the printer
 * currently needs its access code / is offline), avoid falsely saying "this printer has no camera".
 */
export function printLogNoPictureText(
  reason: string | undefined,
  entry: LiveStatusLike | undefined,
  inHub = false,
): { text: string; needsSetup: boolean } {
  if (reason === "no_camera") {
    if (entry?.needs) {
      return { text: `No picture: ${printerNeedsMessage(entry.nickname, entry.needs, inHub)}.`, needsSetup: true };
    }
    // Being offline now says nothing about then, and older versions wrote this for offline printers too.
    if (entry && !entry.live.online) {
      return { text: "No picture: SpoolBook couldn't see a camera.", needsSetup: false };
    }
    return { text: "No picture: this printer has no camera.", needsSetup: false };
  }
  if (reason === "watching_off") return { text: "No picture: camera watching is off.", needsSetup: false };
  if (reason === "printer_off") return { text: "No picture: camera watching is off for this printer.", needsSetup: false };
  if (reason === "not_reached") return { text: "No picture: the print ended before the camera took one.", needsSetup: false };
  if (reason === "camera_offline") return { text: "No picture: the camera wasn't answering.", needsSetup: false };
  return { text: "No picture.", needsSetup: false };
}

/**
 * Print log timelapse-skipped note: avoids showing a stale/generic "no camera"
 * message when the printer is missing its access code here.
 */
export function printLogTimelapseSkippedText(
  skipped: string,
  entry: LiveStatusLike | undefined,
  inHub = false,
): { text: string; needsSetup: boolean } {
  const looksNoCamera = /no camera/i.test(skipped);
  if (looksNoCamera && entry?.needs) {
    return { text: printerNeedsMessage(entry.nickname, entry.needs, inHub), needsSetup: true };
  }
  return { text: skipped, needsSetup: false };
}
