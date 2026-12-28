/**
 * Pure helpers for the cloud-folder-vs-Hub choice and the Move library flow.
 */

import type { LibraryMoveStatus } from "./types";

export const CLOUD_HUB_NOTICE_DISMISSED_KEY = "spoolbook.cloudHubNoticeDismissed";

/** Normalizes a cloud drive label (e.g. "iCloud Drive", "OneDrive", "a cloud drive"). */
export function normalizeCloudName(cloud?: string | null): string | null {
  const trimmed = cloud?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Plain-word copy for the Setup Wizard sharing step when the picked folder is
 * inside a cloud drive. Every sentence reads naturally both with a named drive
 * ("iCloud Drive", "OneDrive", ...) and with "a cloud drive".
 */
export function cloudChoiceCopy(cloud: string) {
  return {
    intro: `This folder is in ${cloud}. Choose how you want to use it:`,
    sharedTitle: "Shared folder",
    sharedBody: `One or two computers open the same folder in ${cloud}. No Hub, nothing has to stay on.`,
    hubTitle: "Hub",
    hubBody:
      "This computer looks after the library; phones and other computers join it. Better in a folder on this computer or on a NAS.",
    hubInCloudNote:
      "Fine for one computer and its phones; other computers should join the Hub and not open the folder.",
    pickAnotherBtn: "Pick another folder",
    keepInCloudBtn: `Keep it in ${cloud}`,
  };
}

/** Quiet notice copy in Hub Settings › Library when Hub is on and library is in a cloud drive. */
export function cloudHubNoticeCopy(cloud: string) {
  return {
    heading: `This library is in ${cloud} while the Hub is on`,
    body: `That's fine for one computer and its phones; other computers should join the Hub and not open the folder in ${cloud}. For a Hub with several computers, a folder on this computer or on a NAS is better.`,
    moveBtn: "Move library…",
    dismissBtn: "Fine as it is",
  };
}

/** Warning shown in Move library when the chosen destination is in a cloud drive and Hub is on. */
export function moveDestinationCloudWarning(cloud: string): string {
  return `This destination is in ${cloud}. With the Hub on, a folder on this computer or on a NAS is better. Keeping it in ${cloud} is fine for one computer and its phones, as long as other computers join the Hub and do not open the folder.`;
}

export interface CloudHubNoticeGate {
  hubOn: boolean;
  cloud?: string | null;
  joined: boolean;
  inHub: boolean;
  inDemo: boolean;
  isPhone: boolean;
  dismissed: boolean;
}

/**
 * Quiet notice in Hub Settings › Library: shown only when the Hub is on and the
 * library lives in a cloud drive. Never shown without a Hub, in the demo, on
 * phones, on joined computers, or once dismissed on this device.
 */
export function shouldShowCloudHubNotice(gate: CloudHubNoticeGate): boolean {
  if (!gate.hubOn) return false;
  if (!normalizeCloudName(gate.cloud)) return false;
  if (gate.joined || gate.inHub || gate.inDemo || gate.isPhone) return false;
  if (gate.dismissed) return false;
  return true;
}

export function readCloudHubNoticeDismissed(storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    return storage?.getItem(CLOUD_HUB_NOTICE_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeCloudHubNoticeDismissed(
  storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined,
  dismissed: boolean,
): void {
  try {
    if (!storage) return;
    if (dismissed) {
      storage.setItem(CLOUD_HUB_NOTICE_DISMISSED_KEY, "1");
    } else {
      storage.removeItem(CLOUD_HUB_NOTICE_DISMISSED_KEY);
    }
  } catch {
    /* private mode */
  }
}

/**
 * Move library… button visibility: desktop computer with a local library only.
 * Never shown on joined computers, in the demo, or in a browser opened from a Hub.
 */
export function canShowMoveLibrary(opts: {
  onComputer: boolean;
  inHub: boolean;
  inDemo: boolean;
  joined: boolean;
  hasLibrary: boolean;
}): boolean {
  return opts.onComputer && !opts.inHub && !opts.inDemo && !opts.joined && opts.hasLibrary;
}

/** Formats byte counts using decimal SI units (KB, MB, GB, TB) to match macOS/disk dialogs. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1000 && idx < units.length - 1) {
    value /= 1000;
    idx++;
  }
  if (idx === 0) return `${Math.round(value)} B`;
  const rounded = value >= 100 ? Math.round(value).toString() : value.toFixed(1).replace(/\.0$/, "");
  return `${rounded} ${units[idx]}`;
}

export function isMoveActive(state: LibraryMoveStatus["state"]): boolean {
  return state === "copying" || state === "switching" || state === "finishing";
}

/** Names a finished move, to tell a result that was already read from a new one. Null while it runs. */
export function moveResultKey(s: Pick<LibraryMoveStatus, "state" | "from" | "to">): string | null {
  return s.state === "none" || isMoveActive(s.state) ? null : `${s.state}|${s.from}|${s.to}`;
}

export function canStopMove(state: LibraryMoveStatus["state"]): boolean {
  return state === "copying";
}

export function moveProgressPercent(
  status: Pick<LibraryMoveStatus, "state" | "files" | "files_total" | "bytes" | "bytes_total">,
): number {
  if (status.state === "done") return 100;
  if (status.state === "switching" || status.state === "finishing") return 99;
  if (status.bytes_total > 0) {
    return Math.max(0, Math.min(100, Math.round((status.bytes / status.bytes_total) * 100)));
  }
  if (status.files_total > 0) {
    return Math.max(0, Math.min(100, Math.round((status.files / status.files_total) * 100)));
  }
  return 0;
}

export interface MoveStateView {
  phase: "idle" | "running" | "done" | "failed" | "stopped";
  heading: string;
  detail: string;
  canStop: boolean;
  canClose: boolean;
  pct: number;
}

/** Maps a backend LibraryMoveStatus into user-facing copy and control gates. */
export function describeMoveState(status: LibraryMoveStatus): MoveStateView {
  const pct = moveProgressPercent(status);
  switch (status.state) {
    case "none":
      return {
        phase: "idle",
        heading: "Move library",
        detail: "Choose a new folder for your library. Everything will be copied and checked before switching.",
        canStop: false,
        canClose: true,
        pct: 0,
      };
    case "copying":
      return {
        phase: "running",
        heading: "Copying and checking files…",
        detail: "Your library is still in the old folder until every file is verified.",
        canStop: true,
        canClose: true,
        pct,
      };
    case "switching":
      return {
        phase: "running",
        heading: "Switching to the new folder…",
        detail: "Copying the last changes and switching this computer over. Hang on a moment.",
        canStop: false,
        canClose: false,
        pct,
      };
    case "finishing":
      return {
        phase: "running",
        heading: "Finishing up…",
        detail: "Your library is in the new folder now. SpoolBook checks the old one a little longer for late changes.",
        canStop: false,
        canClose: true,
        pct,
      };
    case "done":
      return {
        phase: "done",
        heading: "Library moved",
        detail:
          "Your old folder is still there as a backup. Once everything looks right, you can delete the old folder by hand.",
        canStop: false,
        canClose: true,
        pct: 100,
      };
    case "failed":
      return {
        phase: "failed",
        heading: "Could not move library",
        detail: "Nothing changed. Your library is still in its original folder.",
        canStop: false,
        canClose: true,
        pct,
      };
    case "stopped":
      return {
        phase: "stopped",
        heading: "Move stopped",
        detail: "Nothing changed. Your library is still in its original folder.",
        canStop: false,
        canClose: true,
        pct,
      };
  }
}

export interface MoveAnnouncementState {
  state: LibraryMoveStatus["state"];
  bucket: number;
  atMs: number;
}

/**
 * Throttles screen-reader progress announcements so assistive tech is not
 * flooded every second: announce on first update, state change, each 10% step,
 * or after at least 5 seconds.
 */
export function shouldAnnounceMoveProgress(
  prev: MoveAnnouncementState | null,
  next: { state: LibraryMoveStatus["state"]; pct: number; nowMs: number },
): boolean {
  if (!prev) return true;
  if (prev.state !== next.state) return true;
  const nextBucket = Math.floor(next.pct / 10);
  if (nextBucket !== prev.bucket) return true;
  if (next.nowMs - prev.atMs >= 5000) return true;
  return false;
}

export function moveProgressAnnouncement(status: LibraryMoveStatus): string {
  const view = describeMoveState(status);
  if (status.state === "copying") {
    return `${view.heading} ${view.pct}%, ${status.files.toLocaleString()} of ${status.files_total.toLocaleString()} files, ${formatBytes(status.bytes)} of ${formatBytes(status.bytes_total)}.`;
  }
  return `${view.heading} ${view.detail}`;
}
