/**
 * Pure helpers for the "Keep the Hub running" background Hub card and
 * Setup Wizard step (desktop Hub computer only).
 */
import type { BackgroundHub } from "./types";

export interface BackgroundHubEnv {
  onComputer: boolean;
  inHub: boolean;
  inDemo: boolean;
  isPhone: boolean;
  joined: boolean;
}

/**
 * Only shown on the Hub's own computer in the desktop app.
 * Never in the demo, on phones, in a browser, or on a joined computer.
 */
export function canShowBackgroundHubCard(env: BackgroundHubEnv): boolean {
  return env.onComputer && !env.inHub && !env.inDemo && !env.isPhone && !env.joined;
}

export type BackgroundHubKind =
  | "hidden"
  | "unsupported"
  | "off"
  | "running"
  | "keychain"
  | "needs_restart"
  | "error";

export interface BackgroundHubView {
  kind: BackgroundHubKind;
  pillLabel: string;
  pillTone: "ok" | "blocked" | "unknown" | "not_needed";
  heading: string;
  body: string;
  extraNote?: string;
  version?: string;
  log?: string;
  error?: string;
  showInstall: boolean;
  installLabel: string;
  showRestart: boolean;
  restartLabel: string;
  showRemove: boolean;
}

/**
 * Maps a `BackgroundHub` status snapshot to UI state.
 * Priority when fields combine:
 *   1. `null` or `!supported` without `why_not` -> hidden
 *   2. `!supported` with `why_not` -> unsupported
 *   3. `!installed` -> off
 *   4. `waiting === "keychain"` -> keychain (even if `needs_restart` or `error` is also set; surfaced as extraNote)
 *   5. `error` (when not running, or explicit error string) -> error
 *   6. `needs_restart` -> needs_restart
 *   7. `running` -> running
 *   8. fallback (installed, not running, no error) -> error/stopped
 */
export function describeBackgroundHub(
  status: BackgroundHub | null,
  hubOn = true,
): BackgroundHubView {
  if (!status) {
    return {
      kind: "hidden",
      pillLabel: "",
      pillTone: "not_needed",
      heading: "",
      body: "",
      showInstall: false,
      installLabel: "",
      showRestart: false,
      restartLabel: "",
      showRemove: false,
    };
  }

  if (!status.supported) {
    if (!status.why_not?.trim()) {
      return {
        kind: "hidden",
        pillLabel: "",
        pillTone: "not_needed",
        heading: "",
        body: "",
        showInstall: false,
        installLabel: "",
        showRestart: false,
        restartLabel: "",
        showRemove: false,
      };
    }
    return {
      kind: "unsupported",
      pillLabel: "Unavailable",
      pillTone: "not_needed",
      heading: "Keep the Hub running",
      body: status.why_not.trim(),
      showInstall: false,
      installLabel: "",
      showRestart: false,
      restartLabel: "",
      showRemove: false,
    };
  }

  if (!status.installed) {
    return {
      kind: "off",
      pillLabel: "Off",
      pillTone: "not_needed",
      heading: "Keep the Hub running",
      body: "Keep the Hub working when SpoolBook's window is closed. It starts when you sign in to this computer.",
      extraNote: hubOn ? undefined : "This also turns the Hub on.",
      showInstall: true,
      installLabel: "Keep the Hub running",
      showRestart: false,
      restartLabel: "",
      showRemove: false,
    };
  }

  if (status.waiting === "keychain") {
    return {
      kind: "keychain",
      pillLabel: "Waiting",
      pillTone: "unknown",
      heading: "Keep the Hub running",
      body: "This computer is asking for permission to read SpoolBook's saved keys. Look for that question on this computer's screen.",
      extraNote: status.needs_restart
        ? "SpoolBook is newer than the running Hub. After answering the permission question, restart the Hub to update it."
        : undefined,
      version: status.version,
      log: status.log,
      showInstall: false,
      installLabel: "",
      showRestart: true,
      restartLabel: status.needs_restart ? "Restart now" : "Restart",
      showRemove: true,
    };
  }

  if (status.error && status.error.trim()) {
    return {
      kind: "error",
      pillLabel: "Stopped",
      pillTone: "blocked",
      heading: "Keep the Hub running",
      body: "The background Hub isn't running right now.",
      error: status.error.trim(),
      extraNote: status.needs_restart
        ? "SpoolBook is newer than the previous Hub; restarting also updates it."
        : undefined,
      version: status.version,
      log: status.log,
      showInstall: false,
      installLabel: "",
      showRestart: true,
      restartLabel: "Try again",
      showRemove: true,
    };
  }

  if (status.needs_restart) {
    return {
      kind: "needs_restart",
      pillLabel: "Update ready",
      pillTone: "unknown",
      heading: "Keep the Hub running",
      body: "SpoolBook is newer than the running Hub. Restart to update it. Phones lose the connection for a moment.",
      version: status.version,
      log: status.log,
      showInstall: false,
      installLabel: "",
      showRestart: true,
      restartLabel: "Restart now",
      showRemove: true,
    };
  }

  if (status.running) {
    return {
      kind: "running",
      pillLabel: "Running",
      pillTone: "ok",
      heading: "Keep the Hub running",
      body: "The Hub keeps working when SpoolBook's window is closed, and starts when you sign in to this computer.",
      version: status.version,
      log: status.log,
      showInstall: false,
      installLabel: "",
      showRestart: true,
      restartLabel: "Restart",
      showRemove: true,
    };
  }

  return {
    kind: "error",
    pillLabel: "Stopped",
    pillTone: "blocked",
    heading: "Keep the Hub running",
    body: "The background Hub is set up, but it isn't running right now.",
    version: status.version,
    log: status.log,
    showInstall: false,
    installLabel: "",
    showRestart: true,
    restartLabel: "Try again",
    showRemove: true,
  };
}

/**
 * Poll every 2 seconds while something is changing or waiting; otherwise every 15 seconds.
 */
export function backgroundHubPollMs(
  status: BackgroundHub | null,
  busy = false,
): number {
  if (busy) return 2000;
  if (!status || !status.supported) return 15000;
  if (status.waiting) return 2000;
  if (status.installed && !status.running && !status.error) return 2000;
  return 15000;
}

/** Strips a leading `Error:` prefix for display. */
export function cleanBackgroundHubError(raw: unknown): string {
  return String(raw).replace(/^\w*Error:\s*/, "").trim() || "Something went wrong.";
}

/**
 * Copy for the "Stop and remove" confirmation dialog.
 */
export function removeBackgroundHubCopy() {
  return {
    title: "Stop and remove background Hub?",
    stays: "Your library, paired phones, and paired computers stay as they are.",
    changes: "After removing it, the Hub only works while SpoolBook is open.",
    confirmBtn: "Stop and remove",
    cancelBtn: "Cancel",
  };
}

/**
 * Runs the background Hub install step after the Setup Wizard finishes turning on
 * the Hub. Never fails the wizard overall — returns a quiet note on failure so
 * the user can try again from Hub Settings › Overview.
 */
export async function runWizardBackgroundHubInstall(
  wantInstall: boolean,
  installFn: () => Promise<unknown>,
): Promise<{ installed: boolean; warning?: string }> {
  if (!wantInstall) return { installed: false };
  try {
    await installFn();
    return { installed: true };
  } catch (e) {
    return {
      installed: false,
      warning: `Couldn't keep the Hub running in the background (${cleanBackgroundHubError(e)}). You can try again in Hub Settings › Overview.`,
    };
  }
}
