import test from "node:test";
import assert from "node:assert/strict";
import {
  canPromptModelFolder,
  clearModelFolderReminderDismissed,
  dismissModelFolderReminder,
  formatModelFolderMismatch,
  isModelFolderReminderDismissed,
  needsFolderMismatchWarning,
  needsInLibraryConfirm,
  shouldPromptAfterOpenLibrary,
  shouldShowModelFolderHomeLine,
  type ModelFolderEnv,
  type StorageLike,
} from "./modelFolderReminder.pure.ts";

function memoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

const DESKTOP: ModelFolderEnv = {
  onComputer: true,
  inHub: false,
  inDemo: false,
  wallLink: false,
  bridgePrinter: null,
  isPhone: false,
};

test("canPromptModelFolder allows only desktop computer (including Hub host)", () => {
  assert.equal(canPromptModelFolder(DESKTOP), true);
  // Phone via Hub
  assert.equal(canPromptModelFolder({ ...DESKTOP, onComputer: false, inHub: true, isPhone: true }), false);
  // Desktop browser via Hub
  assert.equal(canPromptModelFolder({ ...DESKTOP, onComputer: false, inHub: true }), false);
  // Wall viewer
  assert.equal(canPromptModelFolder({ ...DESKTOP, wallLink: true }), false);
  // Slicer bridge viewer
  assert.equal(canPromptModelFolder({ ...DESKTOP, bridgePrinter: "kobra-1" }), false);
  // Standalone demo
  assert.equal(canPromptModelFolder({ ...DESKTOP, onComputer: false, inDemo: true }), false);
  // Narrow phone viewport
  assert.equal(canPromptModelFolder({ ...DESKTOP, isPhone: true }), false);
});

test("shouldPromptAfterOpenLibrary triggers only for not_set_here on desktop", () => {
  assert.equal(shouldPromptAfterOpenLibrary(DESKTOP, { ready: false, reason: "not_set_here" }), true);
  assert.equal(shouldPromptAfterOpenLibrary(DESKTOP, { ready: false, reason: "not_reachable" }), false);
  assert.equal(shouldPromptAfterOpenLibrary(DESKTOP, { ready: true, reason: null }), false);
  assert.equal(shouldPromptAfterOpenLibrary(DESKTOP, { ready: false, reason: null }), false);
  assert.equal(shouldPromptAfterOpenLibrary(DESKTOP, null), false);
  // Remote Hub browser never gets the question
  assert.equal(
    shouldPromptAfterOpenLibrary({ ...DESKTOP, onComputer: false, inHub: true }, { ready: false, reason: "not_set_here" }),
    false,
  );
});

test("Home line shows for not_set_here and respects per-library dismissal on this computer", () => {
  const storage = memoryStorage();
  const notSet = { ready: false, reason: "not_set_here" as const };
  const notReachable = { ready: false, reason: "not_reachable" as const };
  const ready = { ready: true, reason: null };

  assert.equal(shouldShowModelFolderHomeLine(DESKTOP, notSet, "lib-a", storage), true);
  assert.equal(shouldShowModelFolderHomeLine(DESKTOP, notReachable, "lib-a", storage), false);
  assert.equal(shouldShowModelFolderHomeLine(DESKTOP, ready, "lib-a", storage), false);
  assert.equal(shouldShowModelFolderHomeLine(DESKTOP, notSet, null, storage), false);

  // Dismissing for lib-a hides it for lib-a, but NOT for lib-b
  dismissModelFolderReminder(storage, "lib-a");
  assert.equal(isModelFolderReminderDismissed(storage, "lib-a"), true);
  assert.equal(shouldShowModelFolderHomeLine(DESKTOP, notSet, "lib-a", storage), false);
  assert.equal(shouldShowModelFolderHomeLine(DESKTOP, notSet, "lib-b", storage), true);

  // Clearing dismissal restores it
  clearModelFolderReminderDismissed(storage, "lib-a");
  assert.equal(shouldShowModelFolderHomeLine(DESKTOP, notSet, "lib-a", storage), true);

  // Never shows on phones, Hub browsers, or viewers
  assert.equal(
    shouldShowModelFolderHomeLine({ ...DESKTOP, onComputer: false, inHub: true }, notSet, "lib-a", storage),
    false,
  );
  assert.equal(
    shouldShowModelFolderHomeLine({ ...DESKTOP, wallLink: true }, notSet, "lib-a", storage),
    false,
  );
});

test("folder mismatch warning and wording", () => {
  assert.equal(needsFolderMismatchWarning({ total: 0, matched: false }), false);
  assert.equal(needsFolderMismatchWarning({ total: 212, matched: true }), false);
  assert.equal(needsFolderMismatchWarning({ total: 212, matched: false }), true);
  assert.equal(formatModelFolderMismatch(212), "None of this library's 212 models are in that folder");
  assert.equal(formatModelFolderMismatch(1), "This library's 1 model isn't in that folder");
});

test("needsInLibraryConfirm asks only when external store is not_set_here", () => {
  assert.equal(needsInLibraryConfirm({ location: "elsewhere", reason: "not_set_here" }), true);
  assert.equal(needsInLibraryConfirm({ location: "elsewhere", reason: "not_reachable" }), false);
  assert.equal(needsInLibraryConfirm({ location: "elsewhere", reason: null }), false);
  assert.equal(needsInLibraryConfirm({ location: "library", reason: null }), false);
  assert.equal(needsInLibraryConfirm(null), false);
});
