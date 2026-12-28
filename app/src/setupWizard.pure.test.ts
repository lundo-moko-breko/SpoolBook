import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  activeWizardSteps,
  applyWizardLevelSelection,
  buildJoinFoldersPayload,
  buildJoinSummary,
  buildNewSystemSummary,
  createInitialWizardState,
  folderDisplayName,
  nextWizardStep,
  plannedNewSystemWriteSteps,
  prevWizardStep,
  runJoinSystemSetup,
  runNewSystemSetup,
  shouldShowSetupWizard,
  updateWizardGuideAnswers,
  validateWizardStep,
  wizardStepProgress,
  type JoinWriteDeps,
  type NewSystemWriteDeps,
  type SetupWizardState,
} from "./setupWizard.pure.ts";

describe("shouldShowSetupWizard", () => {
  it("shows on desktop with no library when not dismissed", () => {
    assert.equal(
      shouldShowSetupWizard({
        env: { inHub: false, inDemo: false, isPhone: false },
        hasLibrary: false,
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
        shouldShowSetupWizard({ env, hasLibrary: false, dismissed: false, forceOpen: true }),
        false,
      );
    }
  });

  it("respects dismissed ('I'll do this later') and forceOpen (Settings › Library)", () => {
    const desktop = { inHub: false, inDemo: false, isPhone: false };
    assert.equal(shouldShowSetupWizard({ env: desktop, hasLibrary: false, dismissed: true, forceOpen: false }), false);
    assert.equal(shouldShowSetupWizard({ env: desktop, hasLibrary: true, dismissed: false, forceOpen: false }), false);
    assert.equal(shouldShowSetupWizard({ env: desktop, hasLibrary: true, dismissed: true, forceOpen: true }), true);
  });
});

describe("New system path & Back navigation", () => {
  it("walks all 6 steps for a new folder and Back returns cleanly to choose", () => {
    let s: SetupWizardState = {
      ...createInitialWizardState("Bench Desk"),
      path: "new",
      step: "new-folder",
      libraryFolder: "/Users/example/SpoolBook_Library",
    };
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

  it("skips level and features steps when folder already holds a library", () => {
    const s: SetupWizardState = {
      ...createInitialWizardState(),
      path: "new",
      step: "new-folder",
      folderKind: "existing",
      libraryFolder: "/Volumes/Share/WorkshopLibrary",
      existingLibraryName: folderDisplayName("/Volumes/Share/WorkshopLibrary"),
    };
    assert.equal(s.existingLibraryName, "WorkshopLibrary");
    assert.deepEqual(activeWizardSteps(s), ["new-folder", "new-vault", "new-share", "new-finish"]);
    assert.deepEqual(plannedNewSystemWriteSteps(s), ["library", "hub"]);
    const summary = buildNewSystemSummary(s);
    assert.ok(summary.some((r) => r.value.includes("WorkshopLibrary")));
  });

  it("syncs guided answers and manual level selection to feature switches", () => {
    let s = createInitialWizardState();
    s = updateWizardGuideAnswers(s, { countSpools: true, weighSpools: "every" });
    assert.equal(s.selectedLevel, "tinkerer");
    assert.equal(s.workflow.weigh, "every");

    s = applyWizardLevelSelection(s, "colors");
    assert.equal(s.selectedLevel, "colors");
    assert.equal(s.inventory, "colors");
  });
});

describe("Join path & Back navigation", () => {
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

    // Back from join-done walks all the way to choose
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
    assert.equal(validateWizardStep({ ...s, path: "new", step: "new-folder", libraryFolder: "/tmp/lib" }), null);
    assert.ok(validateWizardStep({ ...s, path: "new", step: "new-vault", vaultLocation: "elsewhere", vaultFolder: "" }));
    assert.ok(validateWizardStep({ ...s, path: "join", step: "join-connect" }));
    assert.ok(validateWizardStep({ ...s, path: "join", step: "join-library", joinLibraryDirect: true, joinLibraryFolder: "" }));
    assert.ok(validateWizardStep({ ...s, path: "join", step: "join-cache", joinCacheMode: "custom", joinCacheFolder: "" }));
  });
});

describe("runNewSystemSetup failure at every write step & retry", () => {
  const fullState: SetupWizardState = {
    ...createInitialWizardState(),
    path: "new",
    step: "new-finish",
    libraryFolder: "/Users/example/SpoolBook_Library",
    vaultLocation: "elsewhere",
    vaultFolder: "/Volumes/FastDrive/Models",
    enableHub: true,
  };

  const okStatus = { library: { path: fullState.libraryFolder, name: "SpoolBook_Library", id: "lib-1" }, library_error: null, lore_dir: "/lore", device_id: "dev-1" };

  for (const failAt of ["library", "vault", "workflow", "hub"] as const) {
    it(`reports failure at '${failAt}', keeps completed steps, and retries only remaining steps`, async () => {
      const calls: string[] = [];
      let failOnce = true;
      const deps: NewSystemWriteDeps = {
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
      // Verify no completed step ran twice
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

describe("runJoinSystemSetup failure & library_id mismatch retry", () => {
  const joinState: SetupWizardState = {
    ...createInitialWizardState("Bench Laptop"),
    path: "join",
    step: "join-done",
    pairingLink: "https://workshop.local:7130/pair#secret99",
    pairingPreview: { library_name: "Workshop Library", address: "https://workshop.local:7130", already_connected: false },
    joinLibraryDirect: true,
    joinLibraryFolder: "/Volumes/NAS/OtherLibrary",
  };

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

  it("detects different library_id on folders step, keeps connect done, and retries folders only", async () => {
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
          throw { code: "other", message: "Folder library_id does not match the Hub's library." };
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
