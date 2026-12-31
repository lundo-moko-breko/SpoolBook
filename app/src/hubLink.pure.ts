/**
 * Pure types, validation, error classification, and copy for connecting a
 * desktop computer to a SpoolBook Hub (0.5.0).
 *
 * Every user-facing string for the no-library chooser, Connect to a Hub panel,
 * Device Settings › Hub connection mode display, Disconnect confirmation, and Hub-away banner
 * lives here so components stay logic- and copy-free.
 */

export type LibraryMode = "none" | "folder" | "hub";

export interface HubLink {
  mode: LibraryMode;
  library_name?: string; // the Hub's library
  library_id?: string; // the Hub's library id (when known)
  library_folder?: string; // optional direct path to the library folder on this computer
  vault_folder?: string; // optional direct path to the Vault folder on this computer
  cache_folder?: string; // optional local working-copy cache folder
  hub_name?: string; // the computer it runs on, when known
  address?: string; // the one that answered last
  state?: "online" | "offline" | "not_paired";
  last_seen?: string; // UTC
  kept_folder?: string; // the folder this computer goes back to
}

export interface HubLinkPreview {
  library_name: string;
  address: string;
  already_connected: boolean;
}

export interface DesktopHubEnv {
  inHub: boolean;
  inDemo: boolean;
  isPhone: boolean;
}

export type HubConnectErrorCode =
  | "not_a_link"
  | "expired_or_used"
  | "unreachable"
  | "wrong_certificate"
  | "already_connected"
  | "not_paired"
  | "hub_too_old"
  | "wrong_library"
  | "other";

export interface HubLinkErrorPayload {
  code: HubConnectErrorCode;
  message: string;
}

export interface HubConnectError {
  kind: HubConnectErrorCode;
  message: string;
  /** False when the user must not retry the same link (e.g. wrong_certificate). */
  canRetry: boolean;
}

export interface HubAwayBannerState {
  kind: "offline" | "not_paired";
  text: string;
  actionLabel: string;
  busyLabel: string;
}

const KNOWN_ERROR_CODES = new Set<string>([
  "not_a_link",
  "expired_or_used",
  "unreachable",
  "wrong_certificate",
  "already_connected",
  "not_paired",
  "hub_too_old",
  "wrong_library",
  "other",
]);

/**
 * Connecting a computer to a Hub is desktop-only: never shown in a browser
 * opened from a Hub, on a phone, or in the standalone demo.
 */
export function canShowDesktopHubConnect(env: DesktopHubEnv): boolean {
  return !env.inHub && !env.inDemo && !env.isPhone;
}

/**
 * Strips any `#...` fragment (which carries the pairing secret) from a string
 * so the secret is never echoed in errors, logs, or UI text.
 */
export function stripPairingSecret(text: string): string {
  return text.replace(/(https?:\/\/[^\s#]+)#[^\s]+/gi, "$1");
}

/**
 * Checks whether pasted input looks like a SpoolBook Hub pairing link before
 * sending it to the backend. Matches `parse_link` in `spoolbook-familiar`:
 * - `https://` only with a non-empty host
 * - path ending in `/pair` or `/pair/`
 * - fragment `#<code>` (optionally followed by `&alt=...&ca=...`) where `<code>`
 *   is non-empty ASCII letters and digits.
 *
 * Never returns or echoes the `#...` secret in error messages.
 */
export function validatePairingLink(raw: string): { ok: true; link: string } | { ok: false; error: HubConnectError } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: {
        kind: "not_a_link",
        message: "Paste the pairing link from Hub Settings › Paired devices on the Hub's computer.",
        canRetry: true,
      },
    };
  }
  const notALink = {
    ok: false as const,
    error: {
      kind: "not_a_link" as const,
      message: "That doesn't look like a SpoolBook pairing link. Copy the full link from Hub Settings › Paired devices on the Hub's computer.",
      canRetry: true,
    },
  };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return notALink;
  }
  if (parsed.protocol !== "https:" || !parsed.hostname) {
    return notALink;
  }
  if (!/\/pair\/?$/i.test(parsed.pathname)) {
    return notALink;
  }
  const fragment = parsed.hash.replace(/^#/, "");
  if (!fragment || /\s/.test(fragment)) {
    return notALink;
  }
  const code = fragment.split("&")[0] ?? "";
  if (!code || !/^[A-Za-z0-9]+$/.test(code)) {
    return notALink;
  }
  return { ok: true, link: trimmed };
}

function extractErrorObject(raw: unknown): { code?: string; message?: string } | null {
  if (raw && typeof raw === "object") {
    const obj = raw as { code?: unknown; message?: unknown };
    return {
      code: typeof obj.code === "string" ? obj.code : undefined,
      message: typeof obj.message === "string" ? obj.message : undefined,
    };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed) as { code?: unknown; message?: unknown };
        if (parsed && typeof parsed === "object") {
          return {
            code: typeof parsed.code === "string" ? parsed.code : undefined,
            message: typeof parsed.message === "string" ? parsed.message : undefined,
          };
        }
      } catch {
        // Not valid JSON; treat as opaque fallback text.
      }
    }
  }
  return null;
}

/**
 * Turns a `{ code, message }` rejection from `hub_link_*` into a user-facing
 * error. Chooses words strictly by `code` (never by searching `message`) so a
 * security warning like `wrong_certificate` can never be misread as a network
 * error. Anything without a known `code` becomes `other`.
 */
export function classifyHubConnectError(raw: unknown): HubConnectError {
  const obj = extractErrorObject(raw);
  const code: HubConnectErrorCode =
    obj?.code && KNOWN_ERROR_CODES.has(obj.code) ? (obj.code as HubConnectErrorCode) : "other";

  switch (code) {
    case "not_a_link":
      return {
        kind: "not_a_link",
        message: "That doesn't look like a SpoolBook pairing link. Copy the full link from Hub Settings › Paired devices on the Hub's computer.",
        canRetry: true,
      };
    case "expired_or_used":
      return {
        kind: "expired_or_used",
        message: "This pairing link has expired or was already used. Create a fresh one in Hub Settings › Paired devices on the Hub's computer.",
        canRetry: true,
      };
    case "unreachable":
      return {
        kind: "unreachable",
        message: "Can't reach that Hub right now. Check that the Hub's computer is on and both computers are on the same network.",
        canRetry: true,
      };
    case "wrong_certificate":
      return {
        kind: "wrong_certificate",
        message: "This Hub's certificate doesn't match the pairing link. Don't connect. Copy a new link on the Hub's computer.",
        canRetry: false,
      };
    case "already_connected":
      return {
        kind: "already_connected",
        message: "This computer is already connected to this Hub.",
        canRetry: true,
      };
    case "not_paired":
      return {
        kind: "not_paired",
        message: "This computer is no longer paired with the Hub. Copy a new pairing link in Hub Settings › Paired devices on the Hub's computer.",
        canRetry: true,
      };
    case "hub_too_old":
      return {
        kind: "hub_too_old",
        message: "That Hub is running an older version of SpoolBook. Update SpoolBook on the Hub's computer first.",
        canRetry: true,
      };
    case "wrong_library":
      return {
        kind: "wrong_library",
        message: "That folder belongs to a different library than this Hub. Choose the Hub's library folder, or continue without direct folder access.",
        canRetry: true,
      };
    case "other": {
      const rawMsg = obj?.message ?? (typeof raw === "string" ? raw : "");
      const clean = stripPairingSecret(rawMsg.replace(/^Error:\s*/i, "")).trim();
      return {
        kind: "other",
        message: clean || "Couldn't connect to that Hub right now.",
        canRetry: true,
      };
    }
  }
}

/** Suggests a clean default name for this computer when connecting to a Hub. */
export function defaultComputerName(hint?: string | null): string {
  const trimmed = (hint ?? "").trim();
  if (trimmed && trimmed.toLowerCase() !== "preview") return trimmed;
  return "This computer";
}

/** Validates the computer name field before submitting Connect. */
export function validateComputerName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Give this computer a name so you can recognize it in Hub Settings › Paired devices.";
  if (trimmed.length > 60) return "Keep this computer's name under 60 characters.";
  return null;
}

/** Copy for the two equal choices on the no-library-yet screen (desktop only). */
export function noLibraryChoicesCopy() {
  return {
    intro: "Choose how this computer keeps its SpoolBook library.",
    folderTitle: "Use a folder on this computer",
    folderText:
      "Keep your filaments, printers and calibration in a folder you choose. Put it in iCloud Drive, OneDrive or Google Drive if you prefer file sync.",
    existingFolderBtn: "Use my existing library…",
    existingFolderHint: "The SpoolBook_Library folder on your NAS or cloud drive, the same one your other computers use.",
    newFolderBtn: "Start a new library…",
    newFolderHint: "An empty folder.",
    hubTitle: "Connect to a Hub",
    hubText:
      "Use the library on another computer running SpoolBook Hub over your network. No synced folder needed on this computer.",
    hubBtn: "Connect to a Hub…",
    hubHint: "You'll paste a pairing link from Hub Settings › Paired devices on the Hub's computer.",
    previewFolderNotice: "Folder picking works in the desktop app (npm run tauri dev).",
  };
}

/** Copy for the Connect to a Hub panel (both from no-library and Device Settings › Hub connection). */
export function connectPanelCopy() {
  return {
    title: "Connect to a Hub",
    whereToFind: "On the Hub's computer, open Hub Settings › Paired devices and copy a pairing link.",
    linkLabel: "Pairing link",
    linkPlaceholder: "https://workshop.local:7130/pair#…",
    checkBtn: "Check link",
    checkingBtn: "Checking…",
    changeLinkBtn: "Use a different link",
    foundHeading: "Hub found",
    libraryLabel: "Library",
    addressLabel: "Address",
    computerNameLabel: "Name for this computer",
    computerNameHint: "Shown under Hub Settings › Paired devices on the Hub so you know which computer is connected.",
    connectBtn: "Connect",
    connectingBtn: "Connecting…",
    cancelBtn: "Back",
    alreadyConnectedMessage: "This computer is already connected to this Hub.",
  };
}

/** Copy for Device Settings › Hub connection mode banner and folder-to-Hub switch button. */
export function libraryModeCopy(link: HubLink | null | undefined, hasLocalFolder: boolean) {
  const mode: LibraryMode = link?.mode ?? (hasLocalFolder ? "folder" : "none");
  if (mode === "hub") {
    return {
      mode,
      badge: "Connected to a Hub",
      summary: "This computer uses a library hosted by a SpoolBook Hub on your network.",
    };
  }
  if (mode === "folder") {
    return {
      mode,
      badge: "Folder on this computer",
      summary: "This computer reads and writes its library directly from a folder.",
      switchToHubBtn: "Connect to a Hub instead",
      switchToHubHint: "Your current folder stays untouched if you ever disconnect later.",
    };
  }
  return {
    mode,
    badge: "No library yet",
    summary: "Choose a folder on this computer or connect to a Hub.",
  };
}

/** Copy for the Device Settings › Hub connection card when this computer is in Hub mode. */
export function hubModeDetailsCopy(link: HubLink, formatWhen: (iso?: string) => string) {
  const libraryName = link.library_name?.trim() || "SpoolBook Hub";
  const hubName = link.hub_name?.trim() || null;
  const address = link.address?.trim() || "Unknown address";
  const seen = link.last_seen ? formatWhen(link.last_seen) : "";

  let statusLabel: string;
  let statusTone: "ok" | "warn" | "error";
  if (link.state === "not_paired") {
    statusLabel = "Not paired. Pair this computer again.";
    statusTone = "error";
  } else if (link.state === "offline") {
    statusLabel = seen ? `Offline · last seen ${seen}` : "Offline · can't reach the Hub";
    statusTone = "warn";
  } else {
    statusLabel = seen ? `Online · last seen ${seen}` : "Online";
    statusTone = "ok";
  }

  return {
    libraryLabel: "Library",
    libraryName,
    hubNameLabel: "Hosted on",
    hubName,
    addressLabel: "Address",
    address,
    statusLabel,
    statusTone,
    retryBtn: "Check again",
    retryingBtn: "Checking…",
    pairAgainBtn: "Pair again…",
    disconnectBtn: "Disconnect",
    keptFolderHint: link.kept_folder
      ? `Disconnecting returns to your local folder (${link.kept_folder}).`
      : "Disconnecting does not delete anything on the Hub or on this computer.",
  };
}

/** Copy for the Disconnect confirmation modal in Device Settings › Hub connection. */
export function disconnectConfirmCopy(link: HubLink) {
  const libraryName = link.library_name?.trim() || "this Hub";
  const returnLine = link.kept_folder
    ? `This computer will go back to its previous folder (${link.kept_folder}).`
    : "This computer will return to the library chooser until you pick a folder or connect to a Hub again.";

  return {
    title: `Disconnect from ${libraryName}?`,
    body: `${returnLine} Nothing is deleted on the Hub or on this computer.`,
    confirmBtn: "Disconnect",
    disconnectingBtn: "Disconnecting…",
    cancelBtn: "Stay connected",
  };
}

/**
 * Quiet top-of-window banner shown in desktop Hub mode when the Hub is away
 * (`offline`) or when this computer was revoked (`not_paired`).
 */
export function hubAwayBannerModel(
  link: HubLink | null | undefined,
  env: DesktopHubEnv,
  formatWhen: (iso?: string) => string,
): HubAwayBannerState | null {
  if (!canShowDesktopHubConnect(env)) return null;
  if (!link || link.mode !== "hub") return null;

  if (link.state === "offline") {
    const seen = link.last_seen ? formatWhen(link.last_seen) : "";
    const name = link.library_name?.trim() ? ` (${link.library_name.trim()})` : "";
    const text = seen
      ? `Can't reach the Hub${name} right now. Last seen ${seen}.`
      : `Can't reach the Hub${name} right now.`;
    return {
      kind: "offline",
      text,
      actionLabel: "Try again",
      busyLabel: "Trying…",
    };
  }

  if (link.state === "not_paired") {
    const name = link.library_name?.trim() ? ` (${link.library_name.trim()})` : "";
    return {
      kind: "not_paired",
      text: `This computer is no longer paired with the Hub${name}. Pair it again to keep using this library.`,
      actionLabel: "Pair again",
      busyLabel: "Opening…",
    };
  }

  return null;
}

/** Short sidebar footer label when a desktop computer is connected to a Hub. */
export function desktopHubFooterCopy(link: HubLink | null | undefined): { label: string; title: string; online: boolean } | null {
  if (!link || link.mode !== "hub") return null;
  const name = link.library_name?.trim() || "SpoolBook Hub";
  const online = link.state !== "offline" && link.state !== "not_paired";
  return {
    label: name,
    title: online ? "Connected to a SpoolBook Hub. Manage in Device Settings › Hub connection." : "Hub connection needs attention. Manage in Device Settings › Hub connection.",
    online,
  };
}

/**
 * How often a joined desktop computer checks its Hub's status in the background.
 * Runs even while a field has focus so removed pairings and Hub reconnects are
 * noticed right away without waiting for focus to leave the field.
 */
export function hubStatusPollMs(state: HubLink["state"] | undefined): number | null {
  if (state === "not_paired") return null;
  if (state === "offline") return 10_000;
  return 20_000;
}

/**
 * Reflects a live Hub link signal (`offline`, `not_paired`, `online`) on the
 * desktop `HubLink` state immediately so banners update before the next status
 * round-trip finishes.
 */
export function applyHubLinkSignal(
  prev: HubLink | null,
  signal: "checking" | "online" | "offline" | "not_paired",
): HubLink | null {
  if (!prev || prev.mode !== "hub") return prev;
  if (signal === "checking" || prev.state === signal) return prev;
  return { ...prev, state: signal };
}

/**
 * True while focus is inside an editable field, so a background library reload
 * after the Hub comes back waits until the field loses focus instead of
 * risking typed text.
 */
export function shouldDeferHubReload(
  activeElement: { matches?: (selector: string) => boolean } | null | undefined,
): boolean {
  return Boolean(activeElement?.matches?.("input, textarea, select, [contenteditable]"));
}

/**
 * Interprets a `/api/hub` ping response on a phone/browser client:
 * 401 or `{ paired: false }` means this device's pairing was removed.
 */
export function classifyHubPingResponse(
  status: number,
  body: { paired?: boolean; error?: string } | null | undefined,
): "online" | "not_paired" | "offline" {
  if (status === 401) return "not_paired";
  if (status >= 200 && status < 300) {
    return body?.paired === false ? "not_paired" : "online";
  }
  return "offline";
}
