import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cameraWatchStatusText,
  detailCameraNote,
  homeAccessCodeReminder,
  offlineStatusNote,
  partitionWallNoCamera,
  printerNeedsMessage,
  printLogNoPictureText,
  printLogTimelapseSkippedText,
  timelapseUnavailableText,
  watchInfoSkipReason,
  type LiveStatusLike,
} from "./printerNeeds.pure.ts";
import type { PrinterWatchInfo } from "./types.ts";

function makeEntry(overrides: Partial<LiveStatusLike> = {}): LiveStatusLike {
  return {
    id: "desk-a1",
    nickname: "Desk A1",
    kind: "bambu",
    live: {
      online: false,
      camera: false,
    },
    ...overrides,
  };
}

describe("printerNeedsMessage", () => {
  it("formats needs_access_code on desktop and Hub", () => {
    assert.equal(
      printerNeedsMessage("Desk A1", "needs_access_code", false),
      "Desk A1 needs its access code on this computer",
    );
    assert.equal(
      printerNeedsMessage("Desk A1", "needs_access_code", true),
      "Desk A1 needs its access code on the Hub's computer",
    );
  });

  it("formats needs_address and needs_serial on desktop and Hub", () => {
    assert.equal(
      printerNeedsMessage("Desk A1", "needs_address", false),
      "Desk A1 needs its address in Live status settings",
    );
    assert.equal(
      printerNeedsMessage("Desk A1", "needs_address", true),
      "Desk A1 needs its address on the Hub's computer",
    );
    assert.equal(
      printerNeedsMessage("Desk A1", "needs_serial", false),
      "Desk A1 needs its serial number in Live status settings",
    );
    assert.equal(
      printerNeedsMessage("Desk A1", "needs_serial", true),
      "Desk A1 needs its serial number on the Hub's computer",
    );
  });
});

describe("homeAccessCodeReminder", () => {
  it("returns null when no printer needs its access code", () => {
    const entries = [
      makeEntry({ live: { online: true, camera: true } }),
      makeEntry({ id: "kobra", nickname: "Kobra", kind: "moonraker", needs: "needs_address" }),
    ];
    assert.equal(homeAccessCodeReminder(entries, false), null);
  });

  it("builds single, pair, and multi-printer reminders on desktop and Hub", () => {
    const one = [makeEntry({ needs: "needs_access_code" })];
    assert.deepEqual(homeAccessCodeReminder(one, false), {
      printers: [{ id: "desk-a1", nickname: "Desk A1" }],
      text: "Desk A1 needs its access code on this computer.",
    });
    assert.deepEqual(homeAccessCodeReminder(one, true), {
      printers: [{ id: "desk-a1", nickname: "Desk A1" }],
      text: "Desk A1 needs its access code on the Hub's computer.",
    });

    const two = [
      makeEntry({ id: "p1", nickname: "Desk A1", needs: "needs_access_code" }),
      makeEntry({ id: "p2", nickname: "Shelf A1", needs: "needs_access_code" }),
    ];
    assert.equal(
      homeAccessCodeReminder(two, false)?.text,
      "Desk A1 and Shelf A1 need their access codes on this computer.",
    );
    assert.equal(
      homeAccessCodeReminder(two, true)?.text,
      "Desk A1 and Shelf A1 need their access codes on the Hub's computer.",
    );

    const three = [
      ...two,
      makeEntry({ id: "p3", nickname: "P1S", needs: "needs_access_code" }),
    ];
    assert.equal(
      homeAccessCodeReminder(three, false)?.text,
      "3 printers need their access codes on this computer: Desk A1, Shelf A1, P1S.",
    );
  });
});

describe("partitionWallNoCamera", () => {
  it("separates needsSetup, offline, and genuinely online-without-camera printers", () => {
    const list: LiveStatusLike[] = [
      makeEntry({ id: "cam-ok", nickname: "Has Cam", live: { online: true, camera: true } }),
      makeEntry({ id: "need-code", nickname: "Desk A1", needs: "needs_access_code", live: { online: false, camera: false } }),
      makeEntry({ id: "need-addr", nickname: "No IP", needs: "needs_address", live: { online: false, camera: false } }),
      makeEntry({ id: "offline", nickname: "Asleep", live: { online: false, camera: false } }),
      makeEntry({ id: "no-cam", nickname: "Voron", kind: "moonraker", live: { online: true, camera: false } }),
    ];
    const parts = partitionWallNoCamera(list);
    assert.deepEqual(parts.needsSetup.map((e) => e.id), ["need-code", "need-addr"]);
    assert.deepEqual(parts.offline.map((e) => e.id), ["offline"]);
    assert.deepEqual(parts.noCamera.map((e) => e.id), ["no-cam"]);
  });
});

describe("detailCameraNote & offlineStatusNote", () => {
  it("never says no camera when offline or missing access code", () => {
    const missingCode = makeEntry({ needs: "needs_access_code", live: { online: false, camera: false } });
    assert.equal(detailCameraNote(missingCode, false), "Desk A1 needs its access code on this computer");
    assert.equal(detailCameraNote(missingCode, true), "Desk A1 needs its access code on the Hub's computer");
    assert.equal(offlineStatusNote(missingCode, false), "Desk A1 needs its access code on this computer");
    assert.equal(offlineStatusNote(missingCode, true), "Desk A1 needs its access code on the Hub's computer");

    const offline = makeEntry({ live: { online: false, camera: false } });
    assert.equal(detailCameraNote(offline, false), "Not connected");
    assert.equal(offlineStatusNote(offline, false), "Not connected");

    const onlineNoCam = makeEntry({ kind: "moonraker", live: { online: true, camera: false } });
    assert.equal(detailCameraNote(onlineNoCam, false), "No camera found on this printer");

    const onlineAnycubic = makeEntry({ kind: "anycubic", live: { online: true, camera: false } });
    assert.equal(detailCameraNote(onlineAnycubic, false), "LAN Mode's camera isn't supported yet. With Rinkhals on the printer, SpoolBook shows its camera instead.");

    const onlineCam = makeEntry({ live: { online: true, camera: true } });
    assert.equal(detailCameraNote(onlineCam, false), "Camera off");
  });
});

describe("watchInfoSkipReason & timelapseUnavailableText", () => {
  const baseInfo: PrinterWatchInfo = {
    watching_on: true,
    printer_watch_on: true,
    timelapse_default: true,
    has_camera: false,
    has_light: false,
  };

  it("reports needs_access_code and offline before no camera", () => {
    assert.equal(
      watchInfoSkipReason({ ...baseInfo, online: false, needs: "needs_access_code" }, "Desk A1", false),
      "Desk A1 needs its access code on this computer",
    );
    assert.equal(
      watchInfoSkipReason({ ...baseInfo, online: false, needs: "needs_access_code" }, "Desk A1", true),
      "Desk A1 needs its access code on the Hub's computer",
    );
    assert.equal(
      watchInfoSkipReason({ ...baseInfo, online: false }, "Desk A1", false),
      "Not connected",
    );
    assert.equal(
      watchInfoSkipReason({ ...baseInfo, online: true, has_camera: false }, "Desk A1", false),
      "This printer has no camera",
    );
    assert.equal(
      watchInfoSkipReason({ ...baseInfo, online: true, has_camera: true }, "Desk A1", false),
      null,
    );
  });

  it("overrides stale no_camera timelapse reason when printer needs code or is offline", () => {
    const missingCode = makeEntry({ needs: "needs_access_code", live: { online: false, camera: false } });
    assert.equal(
      timelapseUnavailableText(missingCode, "no_camera", "This printer has no camera", false),
      "Desk A1 needs its access code on this computer",
    );
    assert.equal(
      timelapseUnavailableText(missingCode, "no_camera", "This printer has no camera", true),
      "Desk A1 needs its access code on the Hub's computer",
    );
    const offline = makeEntry({ live: { online: false, camera: false } });
    assert.equal(
      timelapseUnavailableText(offline, "no_camera", "This printer has no camera", false),
      "Not connected",
    );
    const onlineNoCam = makeEntry({ live: { online: true, camera: false } });
    assert.equal(
      timelapseUnavailableText(onlineNoCam, "no_camera", null, false),
      "no camera",
    );
  });
});

describe("cameraWatchStatusText", () => {
  it("prioritizes live needs and offline over stale no_camera watch state", () => {
    const missingCode = makeEntry({ needs: "needs_access_code", live: { online: false, camera: false } });
    assert.deepEqual(cameraWatchStatusText("no_camera", missingCode, false), {
      text: "Desk A1 needs its access code on this computer",
      needsSetup: true,
    });
    assert.deepEqual(cameraWatchStatusText("no_camera", missingCode, true), {
      text: "Desk A1 needs its access code on the Hub's computer",
      needsSetup: true,
    });

    const offline = makeEntry({ live: { online: false, camera: false } });
    assert.deepEqual(cameraWatchStatusText("no_camera", offline, false), {
      text: "Not connected",
      needsSetup: false,
    });

    const onlineNoCam = makeEntry({ live: { online: true, camera: false } });
    assert.deepEqual(cameraWatchStatusText("no_camera", onlineNoCam, false), {
      text: "No camera SpoolBook can read",
      needsSetup: false,
    });
  });
});

describe("printLogNoPictureText & printLogTimelapseSkippedText", () => {
  it("avoids false no-camera wording when live state shows needs_access_code or offline", () => {
    const missingCode = makeEntry({ needs: "needs_access_code", live: { online: false, camera: false } });
    assert.deepEqual(printLogNoPictureText("no_camera", missingCode, false), {
      text: "No picture: Desk A1 needs its access code on this computer.",
      needsSetup: true,
    });
    assert.deepEqual(printLogNoPictureText("no_camera", missingCode, true), {
      text: "No picture: Desk A1 needs its access code on the Hub's computer.",
      needsSetup: true,
    });
    assert.deepEqual(printLogTimelapseSkippedText("This printer has no camera", missingCode, false), {
      text: "Desk A1 needs its access code on this computer",
      needsSetup: true,
    });

    const offline = makeEntry({ live: { online: false, camera: false } });
    assert.deepEqual(printLogNoPictureText("no_camera", offline, false), {
      text: "No picture: SpoolBook couldn't see a camera.",
      needsSetup: false,
    });
    assert.deepEqual(printLogTimelapseSkippedText("This printer has no camera", offline, false), {
      text: "This printer has no camera",
      needsSetup: false,
    });

    const onlineNoCam = makeEntry({ live: { online: true, camera: false } });
    assert.deepEqual(printLogNoPictureText("no_camera", onlineNoCam, false), {
      text: "No picture: this printer has no camera.",
      needsSetup: false,
    });
  });
});
