/**
 * Pure state machine, copy, validation, summary builders, and multi-step write
 * executors for the 0.5.0 Setup Wizard (desktop computers only).
 *
 * Rules:
 * - Never shown in the demo, on phones, or in a browser opened from a Hub.
 * - One question per step, Back always works, nothing is written before the
 *   final step.
 * - If a write step fails on finish, report which step failed, keep what
 *   already succeeded, and retry only the remaining steps on "Try again".
 * - Leave room for a future Familiar hosting step ("familiar"), showing nothing.
 */

import {
  canShowDesktopHubConnect,
  classifyHubConnectError,
  defaultComputerName,
  stripPairingSecret,
  validateComputerName,
  type DesktopHubEnv,
  type HubLink,
  type HubLinkPreview,
} from "./hubLink.pure.ts";
import {
  applyLevelToStash,
  DEFAULT_GUIDE_ANSWERS,
  getLevel,
  suggestLevel,
  type GuideAnswers,
  type LevelId,
} from "./level.pure.ts";
import type { Inventory, StashSettings, Status } from "./types";
import type { LibraryWorkflow } from "./workflow";

export type WizardPath = "choose" | "new" | "join";

export type NewSystemStepId =
  | "new-folder"
  | "new-vault"
  | "new-level"
  | "new-features"
  | "new-share"
  // Future step slot: "new-familiar" (hosting a Familiar) — reserved, not shown in UI.
  | "new-finish";

export type JoinSystemStepId =
  | "join-connect"
  | "join-library"
  | "join-vault"
  | "join-cache"
  // Future step slot: "join-familiar" (hosting a Familiar) — reserved, not shown in UI.
  | "join-done";

export type WizardStepId = "choose" | NewSystemStepId | JoinSystemStepId;

export interface HubLinkFoldersInput {
  library_folder?: string;
  vault_folder?: string;
  cache_folder?: string;
}

export interface SetupWizardState {
  path: WizardPath;
  step: WizardStepId;

  // ---- New system ----
  folderKind: "new" | "existing";
  libraryFolder: string;
  /** Set when the chosen folder already holds a library (skips level & features steps). */
  existingLibraryName: string | null;
  vaultLocation: "library" | "elsewhere";
  vaultFolder: string;
  levelPickMode: "guided" | "manual";
  guideAnswers: GuideAnswers;
  selectedLevel: LevelId;
  inventory: Inventory;
  workflow: LibraryWorkflow;
  enableHub: boolean;

  // ---- Join an existing system ----
  pairingLink: string;
  pairingPreview: HubLinkPreview | null;
  computerName: string;
  joinLibraryDirect: boolean;
  joinLibraryFolder: string;
  joinVaultDirect: boolean;
  joinVaultFolder: string;
  joinCacheMode: "default" | "custom";
  joinCacheFolder: string;
}

export function createInitialWizardState(computerNameHint?: string | null): SetupWizardState {
  const initialLevel = getLevel("simple");
  return {
    path: "choose",
    step: "choose",

    folderKind: "new",
    libraryFolder: "",
    existingLibraryName: null,
    vaultLocation: "library",
    vaultFolder: "",
    levelPickMode: "guided",
    guideAnswers: { ...DEFAULT_GUIDE_ANSWERS },
    selectedLevel: "simple",
    inventory: initialLevel.inventory,
    workflow: { ...initialLevel.workflow! },
    enableHub: true,

    pairingLink: "",
    pairingPreview: null,
    computerName: defaultComputerName(computerNameHint),
    joinLibraryDirect: false,
    joinLibraryFolder: "",
    joinVaultDirect: false,
    joinVaultFolder: "",
    joinCacheMode: "default",
    joinCacheFolder: "",
  };
}

/**
 * Full-window wizard visibility gate: computers only, never in demo, on phones,
 * or in a browser opened from a Hub.
 */
export function shouldShowSetupWizard(opts: {
  env: DesktopHubEnv;
  hasLibrary: boolean;
  dismissed: boolean;
  forceOpen: boolean;
}): boolean {
  if (!canShowDesktopHubConnect(opts.env)) return false;
  if (opts.forceOpen) return true;
  if (opts.hasLibrary) return false;
  return !opts.dismissed;
}

/** Derives a human-readable library display name from a folder path. */
export function folderDisplayName(path: string): string {
  const cleaned = path.trim().replace(/[\\/]+$/, "");
  if (!cleaned) return "";
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || cleaned;
}

/** Returns the ordered steps for the current path, omitting skipped conditional steps. */
export function activeWizardSteps(state: SetupWizardState): WizardStepId[] {
  if (state.path === "choose") return ["choose"];
  if (state.path === "new") {
    const steps: NewSystemStepId[] = ["new-folder", "new-vault"];
    if (!state.existingLibraryName) {
      steps.push("new-level", "new-features");
    }
    steps.push("new-share", "new-finish");
    return steps;
  }
  const steps: JoinSystemStepId[] = ["join-connect", "join-library", "join-vault"];
  if (!state.joinLibraryDirect || !state.joinVaultDirect) {
    steps.push("join-cache");
  }
  steps.push("join-done");
  return steps;
}

/** 1-based step index and total count for the progress indicator (null on entry screen). */
export function wizardStepProgress(state: SetupWizardState): { index: number; total: number } | null {
  if (state.path === "choose") return null;
  const steps = activeWizardSteps(state);
  const idx = steps.indexOf(state.step);
  if (idx < 0) return { index: 1, total: steps.length };
  return { index: idx + 1, total: steps.length };
}

/** Moves forward to the next step in the active path, if any. */
export function nextWizardStep(state: SetupWizardState): WizardStepId | null {
  const steps = activeWizardSteps(state);
  const idx = steps.indexOf(state.step);
  if (idx < 0 || idx >= steps.length - 1) return null;
  return steps[idx + 1];
}

/** Moves backward one step; going back from the first step of a path returns to `"choose"`. */
export function prevWizardStep(state: SetupWizardState): { path: WizardPath; step: WizardStepId } | null {
  if (state.path === "choose" || state.step === "choose") return null;
  const steps = activeWizardSteps(state);
  const idx = steps.indexOf(state.step);
  if (idx <= 0) {
    return { path: "choose", step: "choose" };
  }
  return { path: state.path, step: steps[idx - 1] };
}

/** Applies a chosen level (from guided suggestion or manual pick) to the wizard's feature defaults. */
export function applyWizardLevelSelection(state: SetupWizardState, levelId: LevelId): SetupWizardState {
  const def = getLevel(levelId);
  return {
    ...state,
    selectedLevel: levelId,
    inventory: def.inventory,
    workflow: def.workflow ? { ...def.workflow } : { ...state.workflow },
  };
}

/** Updates one guided answer and immediately syncs the suggested level & feature defaults. */
export function updateWizardGuideAnswers(state: SetupWizardState, patch: Partial<GuideAnswers>): SetupWizardState {
  const guideAnswers: GuideAnswers = { ...state.guideAnswers, ...patch };
  const suggested = suggestLevel(guideAnswers);
  return applyWizardLevelSelection({ ...state, guideAnswers }, suggested.level);
}

/** Validates whether the user can advance from the current step. Returns an error message or null. */
export function validateWizardStep(state: SetupWizardState): string | null {
  switch (state.step) {
    case "choose":
      return null;
    case "new-folder":
      if (!state.libraryFolder.trim()) {
        return "Choose a folder for your SpoolBook library first.";
      }
      return null;
    case "new-vault":
      if (state.vaultLocation === "elsewhere" && !state.vaultFolder.trim()) {
        return "Choose the folder where your models should live, or keep them in the library folder.";
      }
      return null;
    case "new-level":
    case "new-features":
    case "new-share":
    case "new-finish":
      return null;
    case "join-connect":
      if (!state.pairingPreview) {
        return "Check a pairing link from the Hub's computer first.";
      }
      if (state.pairingPreview.already_connected) {
        return "This computer is already connected to this Hub.";
      }
      return validateComputerName(state.computerName);
    case "join-library":
      if (state.joinLibraryDirect && !state.joinLibraryFolder.trim()) {
        return "Choose the library folder on this computer, or select No.";
      }
      return null;
    case "join-vault":
      if (state.joinVaultDirect && !state.joinVaultFolder.trim()) {
        return "Choose the Vault folder on this computer, or select No.";
      }
      return null;
    case "join-cache":
      if (state.joinCacheMode === "custom" && !state.joinCacheFolder.trim()) {
        return "Choose a folder for working copies, or use the default place.";
      }
      return null;
    case "join-done":
      return null;
  }
}

// ---- Copy ------------------------------------------------------------------

export function wizardCopy() {
  return {
    title: "Set up SpoolBook",
    laterBtn: "I'll do this later",
    backBtn: "Back",
    nextBtn: "Next",
    choose: {
      heading: "How do you want to set up this computer?",
      subtitle: "You can change any of this later in Settings › Library.",
      newTitle: "New system",
      newText: "Start a new library on this computer, or open a library folder you already have.",
      newBtn: "Set up a new system",
      joinTitle: "Join an existing system",
      joinText: "Connect this computer to a SpoolBook Hub already running on another computer.",
      joinBtn: "Join an existing system",
    },
    newFolder: {
      heading: "Where should your library live?",
      subtitle: "Pick an empty folder to start fresh, or pick a folder that already holds a SpoolBook library.",
      newModeLabel: "Start in a new folder",
      newModeHint: "An empty folder on this computer, or inside iCloud Drive, OneDrive, or Google Drive.",
      existingModeLabel: "Open a folder that already holds a library",
      existingModeHint: "Your existing SpoolBook_Library folder. We'll keep its saved settings and skip choosing a level.",
      pickBtn: "Choose folder…",
      changeBtn: "Change folder…",
      existingFound: (name: string) =>
        `This folder already holds “${name}”. We'll keep its existing settings and skip the level step.`,
      nothingWrittenNote: "Nothing is written to disk until the final step.",
    },
    newVault: {
      heading: "Where should your Vault models live?",
      subtitle: "Models (.3mf, .stl, .step) can be large. Keep them inside your library folder or put them on a separate drive or NAS.",
      libraryLabel: "Keep models in the library folder",
      libraryHint: "Everything stays in one place (default). Best for most setups.",
      elsewhereLabel: "Somewhere else",
      elsewhereHint: "Store large model files on another drive or network share while keeping records in your library.",
      pickBtn: "Choose models folder…",
      changeBtn: "Change folder…",
    },
    newLevel: {
      heading: "How do you want to keep track?",
      subtitle: "Answer a few quick questions and we'll suggest a starting point, or pick one yourself. You can tweak every switch next.",
      guidedBtn: "Help me choose",
      manualBtn: "I'll choose myself",
      suggestedBadge: "Suggested for you",
    },
    newFeatures: {
      heading: "Fine-tune your features",
      subtitle: "These start from your chosen option. Change any switch now or later in Settings › Workflow — nothing is hidden.",
      colorsOnlyNote: "You chose Just brands and colors, so spool weighing, labels, and drying are off. Switch to tracking individual spools below if you want them.",
      switchToSpoolsBtn: "Track individual spools instead",
      switchToColorsBtn: "Keep just brands and colors",
    },
    newShare: {
      heading: "Share this library on your network?",
      toggleLabel: "Make this computer the Hub",
      toggleLine: "Other computers, phones, and Familiars on your network can connect to this library without syncing files.",
      offNote: "You can turn the Hub on or off anytime in Settings › Devices.",
    },
    newFinish: {
      heading: "Check and finish",
      subtitle: "Review your choices below. Nothing has been written yet.",
      createBtn: "Create",
      openExistingBtn: "Open library",
      creatingBtn: "Setting up…",
      retryBtn: "Try again",
      stepDone: "Done",
      stepFailed: "Failed",
      stepPending: "Waiting",
    },
    joinConnect: {
      heading: "Connect to a Hub",
      subtitle: "On the Hub's computer, open Settings › Devices and copy a pairing link.",
      nextBtn: "Next",
    },
    joinLibrary: {
      heading: "Can this computer open the Library folder itself?",
      subtitle: "Only choose Yes if this computer has direct file access to the exact same library folder (for example, on a mounted NAS share). The Hub's library_id must match.",
      noLabel: "No (default)",
      noHint: "Read and write through the Hub over your network.",
      yesLabel: "Yes, choose the folder",
      yesHint: "Faster for large files when both computers see the same shared folder.",
      pickBtn: "Choose library folder…",
      changeBtn: "Change folder…",
    },
    joinVault: {
      heading: "Can this computer open the Vault folder itself?",
      subtitle: "If this computer can reach the model store directly (such as a mounted NAS folder), SpoolBook can open models without copying them over the Hub.",
      noLabel: "No (default)",
      noHint: "Fetch models through the Hub as needed.",
      yesLabel: "Yes, choose the folder",
      yesHint: "Open models directly from the shared Vault folder.",
      pickBtn: "Choose Vault folder…",
      changeBtn: "Change folder…",
    },
    joinCache: {
      heading: "Where should this computer keep working copies?",
      subtitle: "When opening models or files from the Hub, SpoolBook keeps temporary working copies locally on this computer.",
      defaultLabel: "Default place",
      defaultHint: "Keep working copies in SpoolBook's standard local cache folder on this computer.",
      customLabel: "Choose a folder",
      customHint: "Pick another drive or folder for temporary working copies.",
      pickBtn: "Choose folder…",
      changeBtn: "Change folder…",
    },
    joinDone: {
      heading: "Ready to connect",
      subtitle: "Review your choices below, then connect this computer to the Hub.",
      connectBtn: "Connect",
      connectingBtn: "Connecting…",
      retryBtn: "Try again",
      skipDirectLibraryBtn: "Continue without direct library folder",
      doneHeading: "Connected",
      finishBtn: "Open SpoolBook",
    },
  };
}

// ---- Summary rows ----------------------------------------------------------

export interface WizardSummaryRow {
  label: string;
  value: string;
}

export function buildNewSystemSummary(state: SetupWizardState): WizardSummaryRow[] {
  const rows: WizardSummaryRow[] = [
    {
      label: state.existingLibraryName ? "Existing library" : "Library folder",
      value: state.existingLibraryName
        ? `${state.existingLibraryName} (${state.libraryFolder})`
        : state.libraryFolder || "Not chosen",
    },
    {
      label: "Vault models",
      value:
        state.vaultLocation === "elsewhere" && state.vaultFolder
          ? state.vaultFolder
          : "Inside the library folder",
    },
  ];
  if (!state.existingLibraryName) {
    const levelDef = getLevel(state.selectedLevel);
    rows.push({
      label: "How you keep track",
      value: state.inventory === "colors" ? getLevel("colors").label : levelDef.label,
    });
    if (state.inventory === "spools") {
      const enabled: string[] = [];
      if (state.workflow.weigh !== "off") enabled.push(`Weighing (${state.workflow.weigh})`);
      if (state.workflow.qr) enabled.push("QR labels");
      if (state.workflow.nfc) enabled.push("NFC chips");
      if (state.workflow.opened) enabled.push("Opened dates");
      if (state.workflow.drying) enabled.push("Drying");
      if (state.workflow.desiccant) enabled.push("Desiccant");
      rows.push({
        label: "Features",
        value: enabled.length ? enabled.join(", ") : "Spool counts and locations only",
      });
    }
  } else {
    rows.push({
      label: "Settings",
      value: "Kept from the existing library",
    });
  }
  rows.push({
    label: "Hub",
    value: state.enableHub ? "On — this computer will be the Hub" : "Off — local to this computer only",
  });
  return rows;
}

export function buildJoinSummary(state: SetupWizardState): WizardSummaryRow[] {
  const rows: WizardSummaryRow[] = [
    {
      label: "Hub library",
      value: state.pairingPreview?.library_name || "Unknown",
    },
    {
      label: "Address",
      value: state.pairingPreview?.address || "Unknown",
    },
    {
      label: "This computer",
      value: state.computerName.trim() || "This computer",
    },
    {
      label: "Library folder",
      value: state.joinLibraryDirect && state.joinLibraryFolder
        ? `Direct: ${state.joinLibraryFolder}`
        : "Through the Hub",
    },
    {
      label: "Vault folder",
      value: state.joinVaultDirect && state.joinVaultFolder
        ? `Direct: ${state.joinVaultFolder}`
        : "Through the Hub",
    },
  ];
  if (!state.joinLibraryDirect || !state.joinVaultDirect) {
    rows.push({
      label: "Working copies",
      value:
        state.joinCacheMode === "custom" && state.joinCacheFolder
          ? state.joinCacheFolder
          : "Default place on this computer",
    });
  }
  return rows;
}

// ---- Multi-step write executors with partial-failure retry -----------------

export type NewSystemWriteStep = "library" | "vault" | "workflow" | "hub";

export interface NewSystemWriteDeps {
  setLibrary: (path: string) => Promise<Status>;
  vaultStoreSet: (location: "library" | "elsewhere", path?: string | null) => Promise<unknown>;
  saveStashSettings: (record: StashSettings) => Promise<unknown>;
  hubSetEnabled: (enabled: boolean) => Promise<unknown>;
}

export interface NewSystemWriteResult {
  ok: boolean;
  status?: Status;
  completedSteps: NewSystemWriteStep[];
  failedStep?: NewSystemWriteStep;
  failedStepLabel?: string;
  error?: string;
}

export const NEW_SYSTEM_STEP_LABELS: Record<NewSystemWriteStep, string> = {
  library: "Open library folder",
  vault: "Set Vault models folder",
  workflow: "Save tracking options",
  hub: "Turn on the Hub",
};

export function plannedNewSystemWriteSteps(state: SetupWizardState): NewSystemWriteStep[] {
  const steps: NewSystemWriteStep[] = ["library"];
  if (state.vaultLocation === "elsewhere" && state.vaultFolder.trim()) {
    steps.push("vault");
  }
  if (!state.existingLibraryName) {
    steps.push("workflow");
  }
  if (state.enableHub) {
    steps.push("hub");
  }
  return steps;
}

export function buildWizardStashSettings(state: SetupWizardState): StashSettings {
  if (state.inventory === "colors") {
    return applyLevelToStash({ id: "stash" }, "colors");
  }
  return {
    id: "stash",
    inventory: "spools",
    workflow: { ...state.workflow },
  };
}

function cleanError(raw: unknown): string {
  if (raw && typeof raw === "object" && "message" in raw && typeof (raw as { message?: unknown }).message === "string") {
    return stripPairingSecret((raw as { message: string }).message).replace(/^Error:\s*/i, "").trim() || "Something went wrong.";
  }
  return stripPairingSecret(String(raw)).replace(/^Error:\s*/i, "").trim() || "Something went wrong.";
}

/**
 * Runs the New System write steps in order, skipping any step already completed
 * on a previous attempt. Never mutates `alreadyCompleted`.
 */
export async function runNewSystemSetup(
  state: SetupWizardState,
  deps: NewSystemWriteDeps,
  alreadyCompleted: readonly NewSystemWriteStep[] = [],
): Promise<NewSystemWriteResult> {
  const completed: NewSystemWriteStep[] = [...alreadyCompleted];
  const done = new Set<NewSystemWriteStep>(completed);
  const steps = plannedNewSystemWriteSteps(state);
  let status: Status | undefined;

  for (const step of steps) {
    if (done.has(step)) continue;
    try {
      if (step === "library") {
        status = await deps.setLibrary(state.libraryFolder.trim());
      } else if (step === "vault") {
        await deps.vaultStoreSet("elsewhere", state.vaultFolder.trim());
      } else if (step === "workflow") {
        await deps.saveStashSettings(buildWizardStashSettings(state));
      } else if (step === "hub") {
        await deps.hubSetEnabled(true);
      }
      completed.push(step);
      done.add(step);
    } catch (e) {
      return {
        ok: false,
        status,
        completedSteps: completed,
        failedStep: step,
        failedStepLabel: NEW_SYSTEM_STEP_LABELS[step],
        error: cleanError(e),
      };
    }
  }

  return { ok: true, status, completedSteps: completed };
}

export type JoinWriteStep = "connect" | "folders";

export interface JoinWriteDeps {
  hubLinkConnect: (link: string, computerName: string) => Promise<HubLink>;
  hubLinkFolders: (folders: HubLinkFoldersInput) => Promise<HubLink>;
}

export interface JoinWriteResult {
  ok: boolean;
  link?: HubLink;
  completedSteps: JoinWriteStep[];
  failedStep?: JoinWriteStep;
  failedStepLabel?: string;
  error?: string;
  canRetry: boolean;
  /** True when the chosen direct Library folder has a different `library_id` than the Hub. */
  isDifferentLibrary?: boolean;
}

export const JOIN_STEP_LABELS: Record<JoinWriteStep, string> = {
  connect: "Connect to the Hub",
  folders: "Save folder paths",
};

export function buildJoinFoldersPayload(state: SetupWizardState): HubLinkFoldersInput | null {
  const payload: HubLinkFoldersInput = {};
  if (state.joinLibraryDirect && state.joinLibraryFolder.trim()) {
    payload.library_folder = state.joinLibraryFolder.trim();
  }
  if (state.joinVaultDirect && state.joinVaultFolder.trim()) {
    payload.vault_folder = state.joinVaultFolder.trim();
  }
  if ((!state.joinLibraryDirect || !state.joinVaultDirect) && state.joinCacheMode === "custom" && state.joinCacheFolder.trim()) {
    payload.cache_folder = state.joinCacheFolder.trim();
  }
  return Object.keys(payload).length > 0 ? payload : null;
}

export function isDifferentLibraryError(raw: unknown): boolean {
  const msg = cleanError(raw).toLowerCase();
  return (
    msg.includes("different library") ||
    msg.includes("library_id") ||
    msg.includes("library id") ||
    msg.includes("doesn't match") ||
    msg.includes("does not match") ||
    msg.includes("mismatch")
  );
}

/**
 * Runs the Join write steps in order (`connect`, then `folders` if any direct or
 * custom cache folder was chosen), skipping steps already completed on retry.
 */
export async function runJoinSystemSetup(
  state: SetupWizardState,
  deps: JoinWriteDeps,
  alreadyCompleted: readonly JoinWriteStep[] = [],
): Promise<JoinWriteResult> {
  const completed: JoinWriteStep[] = [...alreadyCompleted];
  const done = new Set<JoinWriteStep>(completed);
  let link: HubLink | undefined;

  if (!done.has("connect")) {
    try {
      link = await deps.hubLinkConnect(state.pairingLink.trim(), state.computerName.trim());
      completed.push("connect");
      done.add("connect");
    } catch (e) {
      const classified = classifyHubConnectError(e);
      return {
        ok: false,
        completedSteps: completed,
        failedStep: "connect",
        failedStepLabel: JOIN_STEP_LABELS.connect,
        error: classified.message,
        canRetry: classified.canRetry,
      };
    }
  }

  const folders = buildJoinFoldersPayload(state);
  if (folders && !done.has("folders")) {
    try {
      link = await deps.hubLinkFolders(folders);
      completed.push("folders");
      done.add("folders");
    } catch (e) {
      const diffLib = isDifferentLibraryError(e);
      return {
        ok: false,
        link,
        completedSteps: completed,
        failedStep: "folders",
        failedStepLabel: JOIN_STEP_LABELS.folders,
        error: diffLib
          ? "That folder belongs to a different library than this Hub. Choose the Hub's library folder, or continue without direct folder access."
          : cleanError(e),
        canRetry: true,
        isDifferentLibrary: diffLib,
      };
    }
  }

  return { ok: true, link, completedSteps: completed, canRetry: true };
}
