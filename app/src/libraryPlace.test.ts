import assert from "node:assert/strict";
import test from "node:test";
import {
  CLOUD_HUB_NOTICE_DISMISSED_KEY,
  canShowMoveLibrary,
  canStopMove,
  cloudChoiceCopy,
  cloudHubNoticeCopy,
  describeMoveState,
  formatBytes,
  isMoveActive,
  moveDestinationCloudWarning,
  moveProgressAnnouncement,
  moveProgressPercent,
  moveResultKey,
  normalizeCloudName,
  readCloudHubNoticeDismissed,
  shouldAnnounceMoveProgress,
  shouldShowCloudHubNotice,
  writeCloudHubNoticeDismissed,
} from "./libraryPlace.pure.ts";
import type { LibraryMoveStatus } from "./types.ts";

test("normalizeCloudName trims and rejects blank values", () => {
  assert.equal(normalizeCloudName("iCloud Drive"), "iCloud Drive");
  assert.equal(normalizeCloudName("  a cloud drive  "), "a cloud drive");
  assert.equal(normalizeCloudName(""), null);
  assert.equal(normalizeCloudName("   "), null);
  assert.equal(normalizeCloudName(undefined), null);
});

test("cloud phrasing reads naturally for both named drives and 'a cloud drive'", () => {
  for (const cloud of ["iCloud Drive", "OneDrive", "Google Drive", "Dropbox", "a cloud drive"]) {
    const choice = cloudChoiceCopy(cloud);
    assert.ok(choice.intro.includes(`in ${cloud}.`));
    assert.ok(choice.sharedBody.includes(`in ${cloud}.`));
    assert.equal(choice.keepInCloudBtn, `Keep it in ${cloud}`);
    assert.ok(!choice.intro.includes("the a cloud drive"));
    assert.ok(!choice.sharedBody.includes("the a cloud drive"));

    const notice = cloudHubNoticeCopy(cloud);
    assert.ok(notice.heading.includes(`in ${cloud} while the Hub is on`));
    assert.ok(notice.body.includes(`in ${cloud}.`));
    assert.ok(!notice.heading.includes("the a cloud drive"));

    const warn = moveDestinationCloudWarning(cloud);
    assert.ok(warn.includes(`in ${cloud}.`));
    assert.ok(warn.includes(`in ${cloud} is fine`));
    assert.ok(!warn.includes("the a cloud drive"));
  }
});

test("shouldShowCloudHubNotice gates on Hub on, cloud present, and not joined/inHub/demo/phone/dismissed", () => {
  const base = {
    hubOn: true,
    cloud: "iCloud Drive",
    joined: false,
    inHub: false,
    inDemo: false,
    isPhone: false,
    dismissed: false,
  };
  assert.equal(shouldShowCloudHubNotice(base), true);
  assert.equal(shouldShowCloudHubNotice({ ...base, cloud: "a cloud drive" }), true);
  assert.equal(shouldShowCloudHubNotice({ ...base, hubOn: false }), false);
  assert.equal(shouldShowCloudHubNotice({ ...base, cloud: undefined }), false);
  assert.equal(shouldShowCloudHubNotice({ ...base, cloud: "" }), false);
  assert.equal(shouldShowCloudHubNotice({ ...base, joined: true }), false);
  assert.equal(shouldShowCloudHubNotice({ ...base, inHub: true }), false);
  assert.equal(shouldShowCloudHubNotice({ ...base, inDemo: true }), false);
  assert.equal(shouldShowCloudHubNotice({ ...base, isPhone: true }), false);
  assert.equal(shouldShowCloudHubNotice({ ...base, dismissed: true }), false);
});

test("cloud hub notice dismiss preference persists cleanly in storage", () => {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); },
  };
  assert.equal(readCloudHubNoticeDismissed(storage), false);
  writeCloudHubNoticeDismissed(storage, true);
  assert.equal(map.get(CLOUD_HUB_NOTICE_DISMISSED_KEY), "1");
  assert.equal(readCloudHubNoticeDismissed(storage), true);
  writeCloudHubNoticeDismissed(storage, false);
  assert.equal(readCloudHubNoticeDismissed(storage), false);
});

test("canShowMoveLibrary requires desktop local library, never joined, demo, or inHub", () => {
  const base = { onComputer: true, inHub: false, inDemo: false, joined: false, hasLibrary: true };
  assert.equal(canShowMoveLibrary(base), true);
  assert.equal(canShowMoveLibrary({ ...base, onComputer: false }), false);
  assert.equal(canShowMoveLibrary({ ...base, inHub: true }), false);
  assert.equal(canShowMoveLibrary({ ...base, inDemo: true }), false);
  assert.equal(canShowMoveLibrary({ ...base, joined: true }), false);
  assert.equal(canShowMoveLibrary({ ...base, hasLibrary: false }), false);
});

test("formatBytes formats zero, bytes, KB, MB, GB, and TB cleanly", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(-5), "0 B");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1000), "1 KB");
  assert.equal(formatBytes(1500), "1.5 KB");
  assert.equal(formatBytes(6_400_000_000), "6.4 GB");
  assert.equal(formatBytes(412_000_000_000), "412 GB");
  assert.equal(formatBytes(2_500_000_000_000), "2.5 TB");
});

test("describeMoveState and progress helpers cover every move state", () => {
  const mk = (patch: Partial<LibraryMoveStatus>): LibraryMoveStatus => ({
    state: "none",
    files: 0,
    files_total: 100,
    bytes: 0,
    bytes_total: 1_000_000,
    from: "/old",
    to: "/new",
    ...patch,
  });

  const idle = describeMoveState(mk({ state: "none" }));
  assert.equal(idle.phase, "idle");
  assert.equal(idle.canStop, false);
  assert.equal(isMoveActive("none"), false);

  const copying = describeMoveState(mk({ state: "copying", files: 40, bytes: 500_000 }));
  assert.equal(copying.phase, "running");
  assert.equal(copying.canStop, true);
  assert.equal(canStopMove("copying"), true);
  assert.equal(copying.pct, 50);
  assert.equal(isMoveActive("copying"), true);

  const switching = describeMoveState(mk({ state: "switching", files: 100, bytes: 1_000_000 }));
  assert.equal(switching.phase, "running");
  assert.equal(switching.canStop, false);
  assert.equal(switching.canClose, false);
  assert.equal(canStopMove("switching"), false);
  assert.equal(switching.pct, 99);

  const finishing = describeMoveState(mk({ state: "finishing", files: 100, bytes: 1_000_000 }));
  assert.equal(finishing.phase, "running");
  assert.equal(finishing.canStop, false);
  assert.equal(finishing.canClose, true, "the library is already in its new place");

  const done = describeMoveState(mk({ state: "done", files: 100, bytes: 1_000_000 }));
  assert.equal(done.phase, "done");
  assert.equal(done.pct, 100);
  assert.ok(done.detail.includes("backup"));
  assert.ok(done.detail.includes("by hand"));

  const failed = describeMoveState(mk({ state: "failed", error: "Disk full" }));
  assert.equal(failed.phase, "failed");
  assert.ok(failed.detail.includes("Nothing changed"));

  const stopped = describeMoveState(mk({ state: "stopped" }));
  assert.equal(stopped.phase, "stopped");
  assert.ok(stopped.detail.includes("Nothing changed"));

  // File-count fallback when bytes_total is 0
  assert.equal(
    moveProgressPercent({ state: "copying", files: 3, files_total: 4, bytes: 0, bytes_total: 0 }),
    75,
  );
});

test("shouldAnnounceMoveProgress throttles announcements to state changes, 10% buckets, or 5s intervals", () => {
  assert.equal(shouldAnnounceMoveProgress(null, { state: "copying", pct: 0, nowMs: 1000 }), true);
  const prev = { state: "copying" as const, bucket: 1, atMs: 1000 };
  // Same state, same 10% bucket, < 5s -> skip
  assert.equal(shouldAnnounceMoveProgress(prev, { state: "copying", pct: 18, nowMs: 3000 }), false);
  // Crosses 10% bucket -> announce
  assert.equal(shouldAnnounceMoveProgress(prev, { state: "copying", pct: 20, nowMs: 3000 }), true);
  // 5s elapsed -> announce
  assert.equal(shouldAnnounceMoveProgress(prev, { state: "copying", pct: 15, nowMs: 6000 }), true);
  // State changed -> announce
  assert.equal(shouldAnnounceMoveProgress(prev, { state: "switching", pct: 99, nowMs: 2000 }), true);

  const line = moveProgressAnnouncement({
    state: "copying",
    files: 42,
    files_total: 100,
    bytes: 500_000,
    bytes_total: 1_000_000,
    from: "/old",
    to: "/new",
  });
  assert.ok(line.includes("50%"));
  assert.ok(line.includes("42 of 100 files"));
});

test("a result that was read isn't shown again, but a new one is", () => {
  const s = { from: "/old", to: "/new" };
  assert.equal(moveResultKey({ ...s, state: "copying" }), null);
  assert.equal(moveResultKey({ ...s, state: "finishing" }), null, "closed early: the result still comes");
  const done = moveResultKey({ ...s, state: "done" });
  assert.ok(done);
  assert.notEqual(done, moveResultKey({ ...s, state: "failed" }));
  assert.notEqual(done, moveResultKey({ from: "/new", to: "/third", state: "done" }));
});
