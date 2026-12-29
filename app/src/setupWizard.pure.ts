/**
 * Pure state machine, copy, validation, summary builders, and multi-step write
 * executors for the 0.5.0 Setup Wizard (desktop computers only).
 *
 * Rules:
 * - Never shown in the demo, on phones, or in a browser opened from a Hub.
 * - One question per step, Back always works (except back to pairing once
 *   already connected to a Hub), nothing is written before the final step.
 * - If a write step fails on finish, report which step failed, keep what
 *   already succeeded (unless an earlier choice changed), and retry only the
 *   remaining steps on "Try again".
 * - Leave room for a future Familiar hosting step ("familiar"), showing nothing.
 */

import { runWizardBackgroundHubInstall } from "./backgroundHub.pure.ts";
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
  detectCurrentLevel,
  getLevel,
  suggestLevel,
  workflowFromGuideAnswers,
  type GuideAnswers,
  type LevelId,
} from "./level.pure.ts";
import type { Inventory, LibraryLook, StashSettings, Status } from "./types";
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
  libraryFolder: string;
  /** Result of `library_look` for `libraryFolder`, or null before checking. */
  libraryLook: LibraryLook | null;
  /** Set when `library_look` found an existing library (skips Vault, level & features steps). */
  existingLibraryName: string | null;
  vaultLocation: "library" | "elsewhere";
  vaultFolder: string;
  levelPickMode: "guided" | "manual";
  guideAnswers: GuideAnswers;
  selectedLevel: LevelId;
  inventory: Inventory;
  workflow: LibraryWorkflow;
  enableHub: boolean;
  keepHubRunning: boolean;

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

    libraryFolder: "",
    libraryLook: null,
    existingLibraryName: null,
    vaultLocation: "library",
    vaultFolder: "",
    levelPickMode: "guided",
    guideAnswers: { ...DEFAULT_GUIDE_ANSWERS },
    selectedLevel: "simple",
    inventory: initialLevel.inventory,
    workflow: { ...initialLevel.workflow! },
    enableHub: true,
    keepHubRunning: false,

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
 *
 * Also stays closed when:
 * - `hasLibraryError` is true (a saved library folder is temporarily away: show
 *   today's error page instead of the wizard), or
 * - `hubLinkResolved` is false or `hubLinkFailed` is true (never flash the
 *   wizard before `hubLinkStatus` answers, or if checking it failed).
 */
export function shouldShowSetupWizard(opts: {
  env: DesktopHubEnv;
  hasLibrary: boolean;
  hasLibraryError?: boolean;
  hubLinkResolved: boolean;
  hubLinkFailed?: boolean;
  dismissed: boolean;
  forceOpen: boolean;
}): boolean {
  if (!canShowDesktopHubConnect(opts.env)) return false;
  if (opts.forceOpen) return true;
  if (opts.hasLibraryError) return false;
  if (!opts.hubLinkResolved || opts.hubLinkFailed) return false;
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

/**
 * Applies the read-only `library_look` result for a picked folder.
 * - Existing library found: records its real name and turns the Hub switch off
 *   by default (the library may already have a Hub on another computer).
 * - Fresh empty folder after an existing library: resets the Hub switch to on.
 */
export function applyLibraryLook(
  state: SetupWizardState,
  path: string,
  look: LibraryLook,
): SetupWizardState {
  if (look.readable && look.library) {
    return {
      ...state,
      libraryFolder: path,
      libraryLook: look,
      existingLibraryName: look.library.name,
      enableHub: false,
      keepHubRunning: false,
    };
  }
  const wasExisting = state.existingLibraryName !== null;
  return {
    ...state,
    libraryFolder: path,
    libraryLook: look,
    existingLibraryName: null,
    enableHub: wasExisting && look.readable && look.empty ? true : state.enableHub,
  };
}

/** Returns a blocking message when a folder cannot be used for a library, or null if usable. */
export function libraryLookError(look: LibraryLook | null): string | null {
  if (!look) return null;
  if (!look.readable) {
    return "SpoolBook can't read that folder. Check its permissions or pick another folder.";
  }
  if (look.moved) {
    return `The library that was here was moved to ${look.moved.to}. Pick that folder, or connect to its Hub.`;
  }
  if (!look.library && !look.empty) {
    return "This folder already has other files in it. Pick an empty one.";
  }
  return null;
}

/** Returns the ordered steps for the current path, omitting skipped conditional steps. */
export function activeWizardSteps(state: SetupWizardState): WizardStepId[] {
  if (state.path === "choose") return ["choose"];
  if (state.path === "new") {
    if (state.existingLibraryName) {
      return ["new-folder", "new-share", "new-finish"];
    }
    return ["new-folder", "new-vault", "new-level", "new-features", "new-share", "new-finish"];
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

/**
 * Moves backward one step; going back from the first step of a path returns to `"choose"`.
 * Once `joinConnected` is true (the pairing step already succeeded), Back can only
 * reach the folder steps (`join-library`, `join-vault`, `join-cache`), never
 * `join-connect` or `choose`.
 */
export function prevWizardStep(
  state: SetupWizardState,
  opts?: { joinConnected?: boolean },
): { path: WizardPath; step: WizardStepId } | null {
  if (state.path === "choose" || state.step === "choose") return null;
  if (state.path === "join" && opts?.joinConnected) {
    if (state.step === "join-library" || state.step === "join-connect") return null;
  }
  const steps = activeWizardSteps(state);
  const idx = steps.indexOf(state.step);
  if (idx <= 0) {
    return { path: "choose", step: "choose" };
  }
  return { path: state.path, step: steps[idx - 1] };
}

/** Applies a chosen level (from manual pick) to the wizard's feature defaults. */
export function applyWizardLevelSelection(state: SetupWizardState, levelId: LevelId): SetupWizardState {
  const def = getLevel(levelId);
  return {
    ...state,
    selectedLevel: levelId,
    inventory: def.inventory,
    workflow: def.workflow ? { ...def.workflow } : { ...state.workflow },
  };
}

/**
 * Updates one guided answer, picks the suggested level, and overlays the user's
 * explicit answers so step 4 starts from what they actually said.
 */
export function updateWizardGuideAnswers(state: SetupWizardState, patch: Partial<GuideAnswers>): SetupWizardState {
  const guideAnswers: GuideAnswers = { ...state.guideAnswers, ...patch };
  const suggested = suggestLevel(guideAnswers);
  const def = getLevel(suggested.level);
  const wf = workflowFromGuideAnswers(suggested.level, guideAnswers);
  return {
    ...state,
    guideAnswers,
    selectedLevel: suggested.level,
    inventory: def.inventory,
    workflow: wf ? { ...wf } : { ...state.workflow },
  };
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
      if (!state.libraryLook) {
        return "Wait for SpoolBook to check this folder, or choose it again.";
      }
      return libraryLookError(state.libraryLook);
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
      subtitle: "You can change any of this later in Hub Settings › Library.",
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
      pickBtn: "Choose folder…",
      changeBtn: "Change folder…",
      checkingText: "Checking folder…",
      existingFound: (name: string) =>
        `This folder already holds “${name}”. We'll keep its existing settings and skip the Vault and level steps.`,
      emptyFound: "This folder is empty and ready for a new library.",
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
      subtitle: "These start from your chosen option. Change any switch now or later in Hub Settings › What to track. Nothing is hidden.",
      colorsOnlyNote: "You chose Just brands and colors, so spool weighing, labels, and drying are off. Switch to tracking individual spools below if you want them.",
      switchToSpoolsBtn: "Track individual spools instead",
      switchToColorsBtn: "Keep just brands and colors",
    },
    newShare: {
      heading: "Share this library on your network?",
      toggleLabel: "Make this computer the Hub",
      toggleLine: "Other computers, phones, and Familiars on your network can connect to this library without syncing files.",
      existingOffHint: "Left off by default for an existing library, in case another computer is already hosting the Hub.",
      offNote: "You can turn the Hub on or off anytime in Hub Settings › Overview.",
      keepHubRunningLabel: "Keep the Hub running when SpoolBook is closed",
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
      subtitle: "On the Hub's computer, open Hub Settings › Paired devices and copy a pairing link.",
      nextBtn: "Next",
    },
    joinLibrary: {
      heading: "Can this computer open the Library folder itself?",
      subtitle: "Only choose Yes if this computer has direct file access to the exact same library folder (for example, on a mounted NAS share). It must be the same library the Hub uses.",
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
  if (state.existingLibraryName) {
    return [
      {
        label: "Existing library",
        value: `${state.existingLibraryName} (${state.libraryFolder})`,
      },
      {
        label: "Settings",
        value: "Kept from the existing library",
      },
      {
        label: "Hub",
        value: state.enableHub
          ? state.keepHubRunning
            ? "On (keeps running when SpoolBook is closed)"
            : "On (this computer will be the Hub)"
          : "Off (local to this computer only)",
      },
    ];
  }

  const rows: WizardSummaryRow[] = [
    {
      label: "Library folder",
      value: state.libraryFolder || "Not chosen",
    },
    {
      label: "Vault models",
      value:
        state.vaultLocation === "elsewhere" && state.vaultFolder
          ? state.vaultFolder
          : "Inside the library folder",
    },
  ];

  const detected = detectCurrentLevel(buildWizardStashSettings(state));
  const selectedDef = getLevel(state.selectedLevel);
  const trackValue =
    state.inventory === "colors"
      ? getLevel("colors").label
      : detected.isCustom
        ? `Your own mix, from ${selectedDef.label}`
        : detected.label;

  rows.push({
    label: "How you keep track",
    value: trackValue,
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

  rows.push({
    label: "Hub",
    value: state.enableHub
      ? state.keepHubRunning
        ? "On (keeps running when SpoolBook is closed)"
        : "On (this computer will be the Hub)"
      : "Off (local to this computer only)",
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

export type NewSystemWriteStep = "library" | "vault" | "workflow" | "hub" | "background_hub";

export const NEW_SYSTEM_WRITE_ORDER: readonly NewSystemWriteStep[] = [
  "library",
  "vault",
  "workflow",
  "hub",
  "background_hub",
];

/**
 * Drops `changedFrom` and every write step after it when the user goes back
 * after a partial failure and changes an earlier choice.
 */
export function invalidateNewCompletedFrom(
  completed: readonly NewSystemWriteStep[],
  changedFrom: NewSystemWriteStep,
): NewSystemWriteStep[] {
  const cutoff = NEW_SYSTEM_WRITE_ORDER.indexOf(changedFrom);
  if (cutoff < 0) return [...completed];
  return completed.filter((step) => {
    const idx = NEW_SYSTEM_WRITE_ORDER.indexOf(step);
    return idx >= 0 && idx < cutoff;
  });
}

export interface NewSystemWriteDeps {
  libraryLook: (path: string) => Promise<LibraryLook>;
  setLibrary: (path: string) => Promise<Status>;
  vaultStoreSet: (location: "library" | "elsewhere", path?: string | null) => Promise<unknown>;
  saveStashSettings: (record: StashSettings) => Promise<unknown>;
  hubSetEnabled: (enabled: boolean) => Promise<unknown>;
  backgroundHubInstall?: () => Promise<unknown>;
}

export interface NewSystemWriteResult {
  ok: boolean;
  status?: Status;
  completedSteps: NewSystemWriteStep[];
  failedStep?: NewSystemWriteStep;
  failedStepLabel?: string;
  error?: string;
  /** Non-fatal warning when installing the background Hub fails at the end of setup. */
  backgroundHubWarning?: string;
  /** Folder that this wizard run itself created, so retrying doesn't treat it as an existing library. */
  createdLibraryFolder?: string | null;
}

export const NEW_SYSTEM_STEP_LABELS: Record<NewSystemWriteStep, string> = {
  library: "Open library folder",
  vault: "Set Vault models folder",
  workflow: "Save tracking options",
  hub: "Turn on the Hub",
  background_hub: "Keep the Hub running in the background",
};

export function plannedNewSystemWriteSteps(state: SetupWizardState): NewSystemWriteStep[] {
  const steps: NewSystemWriteStep[] = ["library"];
  if (!state.existingLibraryName) {
    if (state.vaultLocation === "elsewhere" && state.vaultFolder.trim()) {
      steps.push("vault");
    }
    steps.push("workflow");
  }
  if (state.enableHub) {
    steps.push("hub");
    if (state.keepHubRunning) {
      steps.push("background_hub");
    }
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
 * on a previous attempt. Re-checks the library folder with `libraryLook` right
 * before the first write so an existing library is never overwritten and an
 * unreadable or non-empty folder is never touched. Never mutates `alreadyCompleted`.
 */
export async function runNewSystemSetup(
  state: SetupWizardState,
  deps: NewSystemWriteDeps,
  alreadyCompleted: readonly NewSystemWriteStep[] = [],
  createdLibraryFolder?: string | null,
): Promise<NewSystemWriteResult> {
  const completed: NewSystemWriteStep[] = [...alreadyCompleted];
  const done = new Set<NewSystemWriteStep>(completed);
  let effectiveState = state;
  let status: Status | undefined;
  let createdFolder: string | null = createdLibraryFolder ?? null;
  const folder = state.libraryFolder.trim();

  if (!done.has("library") && !(createdFolder && createdFolder === folder)) {
    let look: LibraryLook;
    try {
      look = await deps.libraryLook(folder);
    } catch (e) {
      return {
        ok: false,
        completedSteps: completed,
        failedStep: "library",
        failedStepLabel: NEW_SYSTEM_STEP_LABELS.library,
        error: cleanError(e),
        createdLibraryFolder: createdFolder,
      };
    }
    const lookErr = libraryLookError(look);
    if (lookErr) {
      return {
        ok: false,
        completedSteps: completed,
        failedStep: "library",
        failedStepLabel: NEW_SYSTEM_STEP_LABELS.library,
        error: lookErr,
        createdLibraryFolder: createdFolder,
      };
    }
    if (look.readable && look.library) {
      effectiveState = {
        ...state,
        libraryLook: look,
        existingLibraryName: look.library.name,
      };
    }
  }

  const steps = plannedNewSystemWriteSteps(effectiveState);

  for (const step of steps) {
    if (done.has(step)) continue;
    try {
      if (step === "library") {
        status = await deps.setLibrary(folder);
        if (!effectiveState.existingLibraryName) createdFolder = folder;
      } else if (step === "vault") {
        await deps.vaultStoreSet("elsewhere", effectiveState.vaultFolder.trim());
      } else if (step === "workflow") {
        await deps.saveStashSettings(buildWizardStashSettings(effectiveState));
      } else if (step === "hub") {
        await deps.hubSetEnabled(true);
      } else if (step === "background_hub") {
        if (deps.backgroundHubInstall) {
          const { warning } = await runWizardBackgroundHubInstall(true, deps.backgroundHubInstall);
          if (warning) {
            return {
              ok: true,
              status,
              completedSteps: completed,
              backgroundHubWarning: warning,
              createdLibraryFolder: createdFolder,
            };
          }
        }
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
        createdLibraryFolder: createdFolder,
      };
    }
  }

  return { ok: true, status, completedSteps: completed, createdLibraryFolder: createdFolder };
}

export type JoinWriteStep = "connect" | "folders";

export const JOIN_WRITE_ORDER: readonly JoinWriteStep[] = ["connect", "folders"];

/** Drops `changedFrom` and every join write step after it when a choice changes. */
export function invalidateJoinCompletedFrom(
  completed: readonly JoinWriteStep[],
  changedFrom: JoinWriteStep,
): JoinWriteStep[] {
  const cutoff = JOIN_WRITE_ORDER.indexOf(changedFrom);
  if (cutoff < 0) return [...completed];
  return completed.filter((step) => {
    const idx = JOIN_WRITE_ORDER.indexOf(step);
    return idx >= 0 && idx < cutoff;
  });
}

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
  /** True when the chosen direct Library folder has code `wrong_library`. */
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
  return classifyHubConnectError(raw).kind === "wrong_library";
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
      const classified = classifyHubConnectError(e);
      const diffLib = classified.kind === "wrong_library";
      return {
        ok: false,
        link,
        completedSteps: completed,
        failedStep: "folders",
        failedStepLabel: JOIN_STEP_LABELS.folders,
        error: diffLib ? classified.message : cleanError(e),
        canRetry: true,
        isDifferentLibrary: diffLib,
      };
    }
  }

  return { ok: true, link, completedSteps: completed, canRetry: true };
}
