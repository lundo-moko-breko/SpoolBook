import assert from "node:assert/strict";
import test from "node:test";
import {
  backgroundHubPollMs,
  canShowBackgroundHubCard,
  cleanBackgroundHubError,
  describeBackgroundHub,
  removeBackgroundHubCopy,
  runWizardBackgroundHubInstall,
} from "./backgroundHub.pure.ts";
import type { BackgroundHub } from "./types";

test("canShowBackgroundHubCard only allows desktop Hub host", () => {
  const base = { onComputer: true, inHub: false, inDemo: false, isPhone: false, joined: false };
  assert.equal(canShowBackgroundHubCard(base), true);
  assert.equal(canShowBackgroundHubCard({ ...base, onComputer: false }), false);
  assert.equal(canShowBackgroundHubCard({ ...base, inHub: true }), false);
  assert.equal(canShowBackgroundHubCard({ ...base, inDemo: true }), false);
  assert.equal(canShowBackgroundHubCard({ ...base, isPhone: true }), false);
  assert.equal(canShowBackgroundHubCard({ ...base, joined: true }), false);
});

test("describeBackgroundHub handles null and unsupported states", () => {
  assert.equal(describeBackgroundHub(null).kind, "hidden");
  assert.equal(
    describeBackgroundHub({ supported: false, installed: false, running: false }).kind,
    "hidden",
  );
  const unsup = describeBackgroundHub({
    supported: false,
    why_not: "Move SpoolBook to Applications first.",
    installed: false,
    running: false,
  });
  assert.equal(unsup.kind, "unsupported");
  assert.equal(unsup.body, "Move SpoolBook to Applications first.");
  assert.equal(unsup.showInstall, false);
  assert.equal(unsup.showRestart, false);
  assert.equal(unsup.showRemove, false);
});

test("describeBackgroundHub handles off state with Hub on and Hub off", () => {
  const offHubOn = describeBackgroundHub(
    { supported: true, installed: false, running: false },
    true,
  );
  assert.equal(offHubOn.kind, "off");
  assert.equal(offHubOn.showInstall, true);
  assert.equal(offHubOn.installLabel, "Keep the Hub running");
  assert.equal(offHubOn.extraNote, undefined);
  assert.match(offHubOn.body, /sign in/i);

  const offHubOff = describeBackgroundHub(
    { supported: true, installed: false, running: false },
    false,
  );
  assert.equal(offHubOff.kind, "off");
  assert.match(offHubOff.extraNote ?? "", /turns the Hub on/i);
});

test("describeBackgroundHub handles running, keychain, needs_restart, error, and stopped", () => {
  const running = describeBackgroundHub({
    supported: true,
    installed: true,
    running: true,
    version: "0.5.0",
    log: "~/Library/Logs/SpoolBook/hub.log",
  });
  assert.equal(running.kind, "running");
  assert.equal(running.version, "0.5.0");
  assert.equal(running.showRestart, true);
  assert.equal(running.restartLabel, "Restart");
  assert.equal(running.showRemove, true);

  const keychain = describeBackgroundHub({
    supported: true,
    installed: true,
    running: true,
    waiting: "keychain",
    version: "0.5.0",
  });
  assert.equal(keychain.kind, "keychain");
  assert.match(keychain.body, /saved keys/i);
  assert.match(keychain.body, /screen/i);
  assert.equal(keychain.extraNote, undefined);

  // Combination: waiting: "keychain" + needs_restart
  const keychainAndRestart = describeBackgroundHub({
    supported: true,
    installed: true,
    running: true,
    waiting: "keychain",
    needs_restart: true,
    version: "0.4.2",
  });
  assert.equal(keychainAndRestart.kind, "keychain");
  assert.equal(keychainAndRestart.restartLabel, "Restart now");
  assert.match(keychainAndRestart.extraNote ?? "", /newer/i);

  const restart = describeBackgroundHub({
    supported: true,
    installed: true,
    running: true,
    needs_restart: true,
    version: "0.4.2",
  });
  assert.equal(restart.kind, "needs_restart");
  assert.equal(restart.restartLabel, "Restart now");
  assert.match(restart.body, /moment/i);

  const err = describeBackgroundHub({
    supported: true,
    installed: true,
    running: false,
    error: "It stopped shortly after it started.",
    log: "~/Library/Logs/SpoolBook/hub.log",
  });
  assert.equal(err.kind, "error");
  assert.equal(err.error, "It stopped shortly after it started.");
  assert.equal(err.log, "~/Library/Logs/SpoolBook/hub.log");
  assert.equal(err.restartLabel, "Try again");
  assert.equal(err.showRemove, true);

  // Installed but not running and no explicit error message
  const stoppedNoMsg = describeBackgroundHub({
    supported: true,
    installed: true,
    running: false,
  });
  assert.equal(stoppedNoMsg.kind, "error");
  assert.equal(stoppedNoMsg.restartLabel, "Try again");
});

test("backgroundHubPollMs polls every 2s when waiting/changing and 15s otherwise", () => {
  const on: BackgroundHub = { supported: true, installed: true, running: true, version: "0.5.0" };
  assert.equal(backgroundHubPollMs(on, false), 15000);
  assert.equal(backgroundHubPollMs(on, true), 2000);
  assert.equal(backgroundHubPollMs({ ...on, waiting: "keychain" }), 2000);
  assert.equal(backgroundHubPollMs({ ...on, needs_restart: true }), 15000, "that waits for a person, not for the Hub");
  assert.equal(backgroundHubPollMs({ ...on, running: false }), 2000);
  assert.equal(backgroundHubPollMs({ ...on, running: false, error: "crashed" }), 15000);
  assert.equal(backgroundHubPollMs({ supported: true, installed: false, running: false }), 15000);
  assert.equal(backgroundHubPollMs(null), 15000);
});

test("cleanBackgroundHubError and removeBackgroundHubCopy return plain copy", () => {
  assert.equal(cleanBackgroundHubError(new Error("boom")), "boom");
  const rm = removeBackgroundHubCopy();
  assert.match(rm.stays, /library/i);
  assert.match(rm.changes, /open/i);
});

test("runWizardBackgroundHubInstall skips when false and never fails setup on error", async () => {
  let called = 0;
  const skipped = await runWizardBackgroundHubInstall(false, async () => { called += 1; });
  assert.equal(skipped.installed, false);
  assert.equal(skipped.warning, undefined);
  assert.equal(called, 0);

  const ok = await runWizardBackgroundHubInstall(true, async () => { called += 1; });
  assert.equal(ok.installed, true);
  assert.equal(ok.warning, undefined);
  assert.equal(called, 1);

  const failed = await runWizardBackgroundHubInstall(true, async () => {
    throw new Error("Permission denied");
  });
  assert.equal(failed.installed, false);
  assert.match(failed.warning ?? "", /Hub Settings › Overview/);
  assert.match(failed.warning ?? "", /Permission denied/);
});

import {
  applyLibraryLook,
  buildNewSystemSummary,
  createInitialWizardState,
  plannedNewSystemWriteSteps,
  runNewSystemSetup,
} from "./setupWizard.pure.ts";

test("wizard keeps background Hub off by default, mentions it in summary, and installs after hub", async () => {
  const base = createInitialWizardState();
  assert.equal(base.keepHubRunning, false);

  const state = {
    ...base,
    path: "new" as const,
    step: "new-finish" as const,
    libraryFolder: "~/SpoolBook_Library",
    libraryLook: { readable: true, empty: true, library: null },
    enableHub: true,
    keepHubRunning: true,
  };

  assert.deepEqual(plannedNewSystemWriteSteps(state), ["library", "workflow", "hub", "background_hub"]);
  const summary = buildNewSystemSummary(state);
  const hubRow = summary.find((r) => r.label === "Hub");
  assert.match(hubRow?.value ?? "", /closed/i);

  // Order check: hub must run before background_hub
  const calls: string[] = [];
  const res = await runNewSystemSetup(state, {
    libraryLook: async () => ({ readable: true, empty: true, library: null }),
    setLibrary: async () => { calls.push("library"); return { device_id: "d", lore_dir: "/lore", library_error: null, library: { id: "1", name: "L", path: "~/SpoolBook_Library" } }; },
    vaultStoreSet: async () => { calls.push("vault"); },
    saveStashSettings: async () => { calls.push("workflow"); },
    hubSetEnabled: async () => { calls.push("hub"); },
    backgroundHubInstall: async () => { calls.push("background_hub"); },
  });
  assert.equal(res.ok, true);
  assert.equal(res.backgroundHubWarning, undefined);
  assert.deepEqual(calls, ["library", "workflow", "hub", "background_hub"]);
});

test("wizard still finishes if backgroundHubInstall fails and forgets choice when Hub is off", async () => {
  const base = createInitialWizardState();
  const state = {
    ...base,
    path: "new" as const,
    step: "new-finish" as const,
    libraryFolder: "~/SpoolBook_Library",
    libraryLook: { readable: true, empty: true, library: null },
    enableHub: true,
    keepHubRunning: true,
  };

  const res = await runNewSystemSetup(state, {
    libraryLook: async () => ({ readable: true, empty: true, library: null }),
    setLibrary: async () => ({ device_id: "d", lore_dir: "/lore", library_error: null, library: { id: "1", name: "L", path: "~/SpoolBook_Library" } }),
    vaultStoreSet: async () => {},
    saveStashSettings: async () => {},
    hubSetEnabled: async () => {},
    backgroundHubInstall: async () => { throw new Error("Denied"); },
  });
  assert.equal(res.ok, true);
  assert.match(res.backgroundHubWarning ?? "", /Hub Settings › Overview/);
  assert.match(res.backgroundHubWarning ?? "", /Denied/);

  const existing = applyLibraryLook(state, "~/Existing", {
    readable: true,
    empty: false,
    library: { id: "2", name: "Old" },
  });
  assert.equal(existing.enableHub, false);
  assert.equal(existing.keepHubRunning, false);
  assert.deepEqual(plannedNewSystemWriteSteps(existing), ["library"]);
});
