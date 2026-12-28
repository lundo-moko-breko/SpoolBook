import type { VaultStore, VaultStoreCheck } from "./types.ts";

export interface ModelFolderEnv {
  onComputer: boolean;
  inHub: boolean;
  inDemo: boolean;
  wallLink: boolean;
  bridgePrinter: string | null;
  isPhone: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const DISMISS_PREFIX = "spoolbook.modelFolderReminder.dismissed.";

export function modelFolderDismissKey(libraryId: string): string {
  return `${DISMISS_PREFIX}${libraryId}`;
}

/**
 * Only the desktop app on a computer (including the Hub's own computer)
 * can set this computer's local model folder. Phones, remote Hub browsers,
 * demo builds, wall viewers, and slicer bridge views never see the prompt.
 */
export function canPromptModelFolder(env: ModelFolderEnv): boolean {
  return (
    env.onComputer &&
    !env.inHub &&
    !env.inDemo &&
    !env.wallLink &&
    !env.bridgePrinter &&
    !env.isPhone
  );
}

/**
 * Right after opening an existing library, ask where the models folder is
 * only when the store is not ready specifically because this computer has
 * no path set yet (`not_set_here`). `not_reachable` gets no prompt.
 */
export function shouldPromptAfterOpenLibrary(
  env: ModelFolderEnv,
  store: Pick<VaultStore, "ready" | "reason"> | null | undefined,
): boolean {
  if (!canPromptModelFolder(env)) return false;
  if (!store || store.ready) return false;
  return store.reason === "not_set_here";
}

export function isModelFolderReminderDismissed(
  storage: StorageLike | null | undefined,
  libraryId: string | null | undefined,
): boolean {
  if (!storage || !libraryId) return false;
  try {
    return storage.getItem(modelFolderDismissKey(libraryId)) === "1";
  } catch {
    return false;
  }
}

export function dismissModelFolderReminder(
  storage: StorageLike | null | undefined,
  libraryId: string | null | undefined,
): void {
  if (!storage || !libraryId) return;
  try {
    storage.setItem(modelFolderDismissKey(libraryId), "1");
  } catch {
    /* private window or storage disabled */
  }
}

export function clearModelFolderReminderDismissed(
  storage: StorageLike | null | undefined,
  libraryId: string | null | undefined,
): void {
  if (!storage || !libraryId) return;
  try {
    storage.removeItem(modelFolderDismissKey(libraryId));
  } catch {
    /* ignore */
  }
}

/**
 * Shows one quiet line on Home when this computer still hasn't set its model
 * folder (`not_set_here`) and the user hasn't chosen "Don't remind me on this
 * computer" for this library.
 */
export function shouldShowModelFolderHomeLine(
  env: ModelFolderEnv,
  store: Pick<VaultStore, "ready" | "reason"> | null | undefined,
  libraryId: string | null | undefined,
  storage: StorageLike | null | undefined,
): boolean {
  if (!libraryId) return false;
  if (!shouldPromptAfterOpenLibrary(env, store)) return false;
  return !isModelFolderReminderDismissed(storage, libraryId);
}

/**
 * True when the library has models and none of their folders exist inside the
 * chosen directory. Empty libraries (`total === 0`) never warn.
 */
export function needsFolderMismatchWarning(check: VaultStoreCheck): boolean {
  return check.total > 0 && !check.matched;
}

export function formatModelFolderMismatch(total: number): string {
  if (total === 1) return "This library's 1 model isn't in that folder";
  return `None of this library's ${total.toLocaleString("en-US")} models are in that folder`;
}

/**
 * In Hub Settings › Vault, switching to "In the library" on a computer whose
 * external folder isn't set yet would change the shared setting for every
 * computer: ask first.
 */
export function needsInLibraryConfirm(
  store: Pick<VaultStore, "location" | "reason"> | null | undefined,
): boolean {
  return store?.location === "elsewhere" && store?.reason === "not_set_here";
}
