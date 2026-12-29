import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hubModeDetailsCopy } from "./hubLink.pure.ts";
import { LEVELS, moveUpSuggestion, NOTHING_DELETED_NOTE } from "./level.pure.ts";
import {
  activeWizardSteps,
  applyLibraryLook,
  applyWizardLevelSelection,
  buildJoinFoldersPayload,
  buildJoinSummary,
  buildNewSystemSummary,
  createInitialWizardState,
  invalidateJoinCompletedFrom,
  invalidateNewCompletedFrom,
  isDifferentLibraryError,
  libraryLookError,
  nextWizardStep,
  plannedNewSystemWriteSteps,
  prevWizardStep,
  runJoinSystemSetup,
  runNewSystemSetup,
  shouldShowSetupWizard,
  updateWizardGuideAnswers,
  validateWizardStep,
  wizardCopy,
  wizardStepProgress,
  type JoinWriteDeps,
  type NewSystemWriteDeps,
  type SetupWizardState,
} from "./setupWizard.pure.ts";
import type { LibraryLook } from "./types";

const EMPTY_LOOK: LibraryLook = { readable: true, empty: true, library: null };
const EXISTING_LOOK: LibraryLook = {
  readable: true,
  empty: false,
  library: { id: "lib-workshop", name: "Workshop Library" },
};
const UNREADABLE_LOOK: LibraryLook = { readable: false, empty: false, library: null };
const NONEMPTY_LOOK: LibraryLook = { readable: true, empty: false, library: null };

describe("shouldShowSetupWizard", () => {
  const desktop = { inHub: false, inDemo: false, isPhone: false };

  it("shows on desktop with no library once hubLinkStatus has resolved", () => {
    assert.equal(
      shouldShowSetupWizard({
        env: desktop,
        hasLibrary: false,
        hasLibraryError: false,
        hubLinkResolved: true,
        hubLinkFailed: false,
        dismissed: false,
        forceOpen: false,
      }),
      true,
    );
  });

  it("hides in demo, on phones, and in a browser from a Hub (even if forceOpen)", () => {
    for (const env of [
      { inHub: true, inDemo: false, isPhone: false },
      { inHub: false, inDemo: true, isPhone: false },
      { inHub: false, inDemo: false, isPhone: true },
    ]) {
      assert.equal(
        shouldShowSetupWizard({
          env,
          hasLibrary: false,
          hubLinkResolved: true,
          dismissed: false,
          forceOpen: true,
        }),
        false,
      );
    }
  });

  it("stays closed when status.library_error is set (library is only away)", () => {
    assert.equal(
      shouldShowSetupWizard({
        env: desktop,
        hasLibrary: false,
        hasLibraryError: true,
        hubLinkResolved: true,
        dismissed: false,
        forceOpen: false,
      }),
      false,
    );
    assert.equal(
      shouldShowSetupWizard({
        env: desktop,
        hasLibrary: false,
        hasLibraryError: true,
        hubLinkResolved: true,
        dismissed: false,
        forceOpen: true,
      }),
      true,
    );
  });

  it("stays closed while hubLinkStatus is loading or failed so a joined computer never flashes the wizard", () => {
    assert.equal(
      shouldShowSetupWizard({
        env: desktop,
        hasLibrary: false,
        hubLinkResolved: false,
        hubLinkFailed: false,
        dismissed: false,
        forceOpen: false,
      }),
      false,
    );
    assert.equal(
      shouldShowSetupWizard({
        env: desktop,
        hasLibrary: false,
        hubLinkResolved: false,
        hubLinkFailed: true,
        dismissed: false,
        forceOpen: false,
      }),
      false,
    );
  });

  it("respects dismissed ('I'll do this later') and forceOpen (Hub Settings › Library)", () => {
    assert.equal(
      shouldShowSetupWizard({ env: desktop, hasLibrary: false, hubLinkResolved: true, dismissed: true, forceOpen: false }),
      false,
    );
    assert.equal(
      shouldShowSetupWizard({ env: desktop, hasLibrary: true, hubLinkResolved: true, dismissed: false, forceOpen: false }),
      false,
    );
    assert.equal(
      shouldShowSetupWizard({ env: desktop, hasLibrary: true, hubLinkResolved: true, dismissed: true, forceOpen: true }),
      true,
    );
  });
});

describe("library_look folder inspection & existing-library flow", () => {
  it("uses the real library name, turns Hub off, and skips Vault, level, and features when a library is found", () => {
    let s: SetupWizardState = { ...createInitialWizardState(), path: "new", step: "new-folder" };
    assert.equal(s.enableHub, true);

    s = applyLibraryLook(s, "/Volumes/Share/folder_on_disk", EXISTING_LOOK);
    assert.equal(s.existingLibraryName, "Workshop Library");
    assert.equal(s.enableHub, false);
    assert.equal(validateWizardStep(s), null);
    assert.deepEqual(activeWizardSteps(s), ["new-folder", "new-share", "new-finish"]);
    assert.deepEqual(plannedNewSystemWriteSteps(s), ["library"]);

    const summary = buildNewSystemSummary(s);
    assert.ok(summary.some((r) => r.value.includes("Workshop Library")));
    assert.equal(summary.some((r) => r.label === "Vault models"), false);

    // Switching back to an empty folder restores Hub default to on and full 6 steps
    s = applyLibraryLook(s, "/Users/example/FreshFolder", EMPTY_LOOK);
    assert.equal(s.existingLibraryName, null);
    assert.equal(s.enableHub, true);
    assert.deepEqual(activeWizardSteps(s), ["new-folder", "new-vault", "new-level", "new-features", "new-share", "new-finish"]);
  });

  it("blocks unreadable and non-empty non-library folders on new-folder", () => {
    const base: SetupWizardState = { ...createInitialWizardState(), path: "new", step: "new-folder" };

    const unreadable = applyLibraryLook(base, "/Volumes/Locked", UNREADABLE_LOOK);
    assert.match(libraryLookError(unreadable.libraryLook) ?? "", /can't read/i);
    assert.ok(validateWizardStep(unreadable));

    const nonEmpty = applyLibraryLook(base, "/Users/example/Documents", NONEMPTY_LOOK);
    assert.equal(
      libraryLookError(nonEmpty.libraryLook),
      "This folder already has other files in it. Pick an empty one.",
    );
    assert.equal(
      validateWizardStep(nonEmpty),
      "This folder already has other files in it. Pick an empty one.",
    );
  });
});

describe("New system path, guide answer overlay & Back navigation", () => {
  it("walks all 6 steps for a new empty folder and Back returns cleanly to choose", () => {
    let s: SetupWizardState = applyLibraryLook(
      { ...createInitialWizardState("Bench Desk"), path: "new", step: "new-folder" },
      "/Users/example/SpoolBook_Library",
      EMPTY_LOOK,
    );
    const forward: string[] = [s.step];
    while (true) {
      const next = nextWizardStep(s);
      if (!next) break;
      s = { ...s, step: next };
      forward.push(s.step);
    }
    assert.deepEqual(forward, ["new-folder", "new-vault", "new-level", "new-features", "new-share", "new-finish"]);
    assert.deepEqual(wizardStepProgress(s), { index: 6, total: 6 });

    const back: string[] = [];
    while (true) {
      const prev = prevWizardStep(s);
      if (!prev) break;
      s = { ...s, path: prev.path, step: prev.step };
      back.push(s.step);
    }
    assert.deepEqual(back, ["new-share", "new-features", "new-level", "new-vault", "new-folder", "choose"]);
  });

  it("keeps explicit guide answers (no weighing + yes drying -> farm with weighing off) and labels summary honestly", () => {
    let s = applyLibraryLook(
      { ...createInitialWizardState(), path: "new", step: "new-level" },
      "/Users/example/SpoolBook_Library",
      EMPTY_LOOK,
    );
    s = updateWizardGuideAnswers(s, { countSpools: true, weighSpools: "no", dryFilament: true, severalPrinters: false });
    assert.equal(s.selectedLevel, "farm");
    assert.equal(s.workflow.weigh, "off");
    assert.equal(s.workflow.weigh_empty, false);
    assert.equal(s.workflow.drying, true);
    assert.equal(s.workflow.desiccant, true);
    assert.equal(s.workflow.opened, true);

    const summary = buildNewSystemSummary(s);
    const trackRow = summary.find((r) => r.label === "How you keep track");
    assert.equal(trackRow?.value, "Your own mix, from Print farm");

    // Weighing at the start needs the opened mark, drying or not.
    const ends = updateWizardGuideAnswers(s, { weighSpools: "ends", dryFilament: false });
    assert.deepEqual([ends.workflow.weigh, ends.workflow.drying, ends.workflow.opened], ["ends", false, true]);

    // Manual pick of colors still switches cleanly
    s = applyWizardLevelSelection(s, "colors");
    assert.equal(s.selectedLevel, "colors");
    assert.equal(s.inventory, "colors");
    assert.equal(buildNewSystemSummary(s).find((r) => r.label === "How you keep track")?.value, "Just brands and colors");
  });
});

describe("Back after partial failure invalidation & Join Back lock", () => {
  it("drops completed New System steps from the changed step onward", () => {
    const done = ["library", "vault", "workflow"] as const;
    assert.deepEqual(invalidateNewCompletedFrom(done, "library"), []);
    assert.deepEqual(invalidateNewCompletedFrom(done, "vault"), ["library"]);
    assert.deepEqual(invalidateNewCompletedFrom(done, "workflow"), ["library", "vault"]);
    assert.deepEqual(invalidateNewCompletedFrom(done, "hub"), ["library", "vault", "workflow"]);
  });

  it("drops Join folders step when folder choices change and blocks Back past join-library once connected", () => {
    assert.deepEqual(invalidateJoinCompletedFrom(["connect", "folders"], "folders"), ["connect"]);
    assert.deepEqual(invalidateJoinCompletedFrom(["connect", "folders"], "connect"), []);

    const base: SetupWizardState = {
      ...createInitialWizardState("Shop Laptop"),
      path: "join",
      step: "join-done",
      pairingLink: "https://workshop.local:7130/pair#abc123",
      pairingPreview: { library_name: "Workshop Library", address: "https://workshop.local:7130", already_connected: false },
    };

    // Once connected, Back walks through folder steps and stops at join-library (never join-connect or choose)
    let cur = base;
    const back: string[] = [];
    while (true) {
      const prev = prevWizardStep(cur, { joinConnected: true });
      if (!prev) break;
      cur = { ...cur, path: prev.path, step: prev.step };
      back.push(cur.step);
    }
    assert.deepEqual(back, ["join-cache", "join-vault", "join-library"]);
    assert.equal(prevWizardStep({ ...base, step: "join-library" }, { joinConnected: true }), null);
  });
});

describe("Join path & validation", () => {
  it("includes cache step when Library or Vault is not direct, and skips cache step when both are direct", () => {
    const base: SetupWizardState = {
      ...createInitialWizardState("Shop Laptop"),
      path: "join",
      step: "join-connect",
      pairingLink: "https://workshop.local:7130/pair#abc123",
      pairingPreview: { library_name: "Workshop Library", address: "https://workshop.local:7130", already_connected: false },
    };
    assert.deepEqual(activeWizardSteps(base), ["join-connect", "join-library", "join-vault", "join-cache", "join-done"]);

    const bothDirect: SetupWizardState = {
      ...base,
      joinLibraryDirect: true,
      joinLibraryFolder: "/Volumes/NAS/Library",
      joinVaultDirect: true,
      joinVaultFolder: "/Volumes/NAS/Vault",
    };
    assert.deepEqual(activeWizardSteps(bothDirect), ["join-connect", "join-library", "join-vault", "join-done"]);
    assert.deepEqual(buildJoinFoldersPayload(bothDirect), {
      library_folder: "/Volumes/NAS/Library",
      vault_folder: "/Volumes/NAS/Vault",
    });

    // Back before connecting walks all the way to choose
    let cur: SetupWizardState = { ...base, step: "join-done" };
    const back: string[] = [];
    while (true) {
      const prev = prevWizardStep(cur);
      if (!prev) break;
      cur = { ...cur, path: prev.path, step: prev.step };
      back.push(cur.step);
    }
    assert.deepEqual(back, ["join-cache", "join-vault", "join-library", "join-connect", "choose"]);
    assert.ok(buildJoinSummary(base).some((r) => r.label === "Working copies"));
  });

  it("validates required inputs per step", () => {
    const s = createInitialWizardState();
    assert.ok(validateWizardStep({ ...s, path: "new", step: "new-folder" }));
    assert.equal(
      validateWizardStep(applyLibraryLook({ ...s, path: "new", step: "new-folder" }, "/tmp/lib", EMPTY_LOOK)),
      null,
    );
    assert.ok(validateWizardStep({ ...s, path: "new", step: "new-vault", vaultLocation: "elsewhere", vaultFolder: "" }));
    assert.ok(validateWizardStep({ ...s, path: "join", step: "join-connect" }));
    assert.ok(validateWizardStep({ ...s, path: "join", step: "join-library", joinLibraryDirect: true, joinLibraryFolder: "" }));
    assert.ok(validateWizardStep({ ...s, path: "join", step: "join-cache", joinCacheMode: "custom", joinCacheFolder: "" }));
  });
});

describe("runNewSystemSetup pre-write libraryLook, failure at every write step & retry", () => {
  const fullState: SetupWizardState = applyLibraryLook(
    {
      ...createInitialWizardState(),
      path: "new",
      step: "new-finish",
      vaultLocation: "elsewhere",
      vaultFolder: "/Volumes/FastDrive/Models",
      enableHub: true,
    },
    "/Users/example/SpoolBook_Library",
    EMPTY_LOOK,
  );

  const okStatus = {
    library: { path: fullState.libraryFolder, name: "SpoolBook_Library", id: "lib-1" },
    library_error: null,
    lore_dir: "/lore",
    device_id: "dev-1",
  };

  it("re-checks with libraryLook right before writing: skips vault and stash writes if a library is found", async () => {
    const calls: string[] = [];
    const deps: NewSystemWriteDeps = {
      async libraryLook() {
        calls.push("look");
        return EXISTING_LOOK;
      },
      async setLibrary() {
        calls.push("library");
        return okStatus;
      },
      async vaultStoreSet() {
        calls.push("vault");
      },
      async saveStashSettings() {
        calls.push("workflow");
      },
      async hubSetEnabled() {
        calls.push("hub");
      },
    };
    const res = await runNewSystemSetup(fullState, deps);
    assert.equal(res.ok, true);
    assert.deepEqual(calls, ["look", "library", "hub"]);
    assert.equal(calls.includes("workflow"), false);
    assert.equal(calls.includes("vault"), false);
  });

  it("blocks before setLibrary when pre-write libraryLook finds a non-empty or unreadable folder", async () => {
    let setLibraryCalled = false;
    const baseDeps = (look: LibraryLook): NewSystemWriteDeps => ({
      async libraryLook() {
        return look;
      },
      async setLibrary() {
        setLibraryCalled = true;
        return okStatus;
      },
      async vaultStoreSet() {},
      async saveStashSettings() {},
      async hubSetEnabled() {},
    });

    const nonEmptyRes = await runNewSystemSetup(fullState, baseDeps(NONEMPTY_LOOK));
    assert.equal(nonEmptyRes.ok, false);
    assert.equal(nonEmptyRes.failedStep, "library");
    assert.equal(setLibraryCalled, false);

    const unreadableRes = await runNewSystemSetup(fullState, baseDeps(UNREADABLE_LOOK));
    assert.equal(unreadableRes.ok, false);
    assert.equal(unreadableRes.failedStep, "library");
    assert.equal(setLibraryCalled, false);
  });

  for (const failAt of ["library", "vault", "workflow", "hub"] as const) {
    it(`reports failure at '${failAt}', keeps completed steps, and retries only remaining steps`, async () => {
      const calls: string[] = [];
      let failOnce = true;
      const deps: NewSystemWriteDeps = {
        async libraryLook() {
          return EMPTY_LOOK;
        },
        async setLibrary(p) {
          calls.push(`library:${p}`);
          if (failAt === "library" && failOnce) {
            failOnce = false;
            throw new Error("disk full");
          }
          return okStatus;
        },
        async vaultStoreSet(loc, p) {
          calls.push(`vault:${loc}:${p}`);
          if (failAt === "vault" && failOnce) {
            failOnce = false;
            throw new Error("vault unreachable");
          }
        },
        async saveStashSettings() {
          calls.push("workflow");
          if (failAt === "workflow" && failOnce) {
            failOnce = false;
            throw new Error("settings locked");
          }
        },
        async hubSetEnabled(on) {
          calls.push(`hub:${on}`);
          if (failAt === "hub" && failOnce) {
            failOnce = false;
            throw new Error("port busy");
          }
        },
      };

      const first = await runNewSystemSetup(fullState, deps);
      assert.equal(first.ok, false);
      assert.equal(first.failedStep, failAt);
      assert.ok(first.failedStepLabel);
      assert.ok(!first.completedSteps.includes(failAt));

      const retry = await runNewSystemSetup(fullState, deps, first.completedSteps);
      assert.equal(retry.ok, true);
      assert.deepEqual(retry.completedSteps, ["library", "vault", "workflow", "hub"]);
      const uniqueSteps = calls.map((c) => c.split(":")[0]);
      const failCount = uniqueSteps.filter((x) => x === failAt).length;
      assert.equal(failCount, 2);
      for (const other of ["library", "vault", "workflow", "hub"]) {
        if (other !== failAt) {
          assert.equal(uniqueSteps.filter((x) => x === other).length, 1);
        }
      }
    });
  }
});

describe("runJoinSystemSetup failure & strict wrong_library code", () => {
  const joinState: SetupWizardState = {
    ...createInitialWizardState("Bench Laptop"),
    path: "join",
    step: "join-done",
    pairingLink: "https://workshop.local:7130/pair#secret99",
    pairingPreview: { library_name: "Workshop Library", address: "https://workshop.local:7130", already_connected: false },
    joinLibraryDirect: true,
    joinLibraryFolder: "/Volumes/NAS/OtherLibrary",
  };

  it("matches wrong_library strictly by code and never by searching message words", () => {
    assert.equal(isDifferentLibraryError({ code: "wrong_library", message: "nope" }), true);
    assert.equal(
      isDifferentLibraryError({ code: "other", message: "Folder library_id mismatch: different library" }),
      false,
    );
    assert.equal(isDifferentLibraryError("different library"), false);
  });

  it("handles wrong_certificate with canRetry: false and never leaks secret", async () => {
    const deps: JoinWriteDeps = {
      async hubLinkConnect() {
        throw { code: "wrong_certificate", message: "bad cert for https://workshop.local:7130/pair#secret99" };
      },
      async hubLinkFolders() {
        throw new Error("should not run");
      },
    };
    const res = await runJoinSystemSetup(joinState, deps);
    assert.equal(res.ok, false);
    assert.equal(res.failedStep, "connect");
    assert.equal(res.canRetry, false);
    assert.ok(!res.error?.includes("secret99"));
    assert.match(res.error ?? "", /certificate doesn't match/i);
  });

  it("detects wrong_library on folders step, keeps connect done, and retries folders only", async () => {
    let connectCalls = 0;
    let folderCalls = 0;
    const deps: JoinWriteDeps = {
      async hubLinkConnect() {
        connectCalls++;
        return { mode: "hub", library_name: "Workshop Library", library_id: "hub-1", address: "https://workshop.local:7130", state: "online" };
      },
      async hubLinkFolders(f) {
        folderCalls++;
        if (f.library_folder?.includes("OtherLibrary")) {
          throw { code: "wrong_library", message: "Different library." };
        }
        return { mode: "hub", library_name: "Workshop Library", library_id: "hub-1", library_folder: f.library_folder, address: "https://workshop.local:7130", state: "online" };
      },
    };

    const first = await runJoinSystemSetup(joinState, deps);
    assert.equal(first.ok, false);
    assert.equal(first.failedStep, "folders");
    assert.equal(first.isDifferentLibrary, true);
    assert.deepEqual(first.completedSteps, ["connect"]);
    assert.match(first.error ?? "", /different library/i);

    const fixedState = { ...joinState, joinLibraryFolder: "/Volumes/NAS/WorkshopLibrary" };
    const retry = await runJoinSystemSetup(fixedState, deps, first.completedSteps);
    assert.equal(retry.ok, true);
    assert.equal(connectCalls, 1);
    assert.equal(folderCalls, 2);
  });
});

describe("Copy hygiene (no library_id, no em-dashes)", () => {
  it("contains no 'library_id' and no em-dashes in user-facing wizard, level, and hub-link copy", () => {
    const copy = wizardCopy();
    const wizardStrings = JSON.stringify(copy);
    assert.equal(wizardStrings.includes("library_id"), false);
    assert.equal(wizardStrings.includes("—"), false);
    assert.equal(copy.newFolder.existingFound("Workshop").includes("—"), false);

    const newSum = JSON.stringify(buildNewSystemSummary(createInitialWizardState()));
    assert.equal(newSum.includes("—"), false);

    const existingSum = JSON.stringify(
      buildNewSystemSummary(applyLibraryLook(createInitialWizardState(), "/tmp/lib", EXISTING_LOOK)),
    );
    assert.equal(existingSum.includes("—"), false);

    assert.equal(JSON.stringify(LEVELS).includes("—"), false);
    assert.equal(NOTHING_DELETED_NOTE.includes("—"), false);

    const nudge = moveUpSuggestion(
      { id: "stash", inventory: "colors" },
      { colorCount: 12, spoolCount: 0, printerCount: 1, moistureSensitiveCount: 0 },
    );
    assert.equal(nudge?.text.includes("—"), false);

    const notPairedDetails = hubModeDetailsCopy(
      { mode: "hub", library_name: "Workshop", state: "not_paired" },
      () => "",
    );
    assert.equal(notPairedDetails.statusLabel.includes("—"), false);
  });
});
