import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyHubLinkSignal,
  canShowDesktopHubConnect,
  classifyHubConnectError,
  classifyHubPingResponse,
  connectPanelCopy,
  defaultComputerName,
  desktopHubFooterCopy,
  disconnectConfirmCopy,
  hubAwayBannerModel,
  hubModeDetailsCopy,
  hubStatusPollMs,
  libraryModeCopy,
  noLibraryChoicesCopy,
  shouldDeferHubReload,
  stripPairingSecret,
  validateComputerName,
  validatePairingLink,
  type HubLink,
} from "./hubLink.pure.ts";

const fmtWhen = (iso?: string) => (iso ? "Today 9:40 PM" : "");

describe("hubLink.pure", () => {
  it("gates desktop Hub connect strictly to desktop (never inHub, inDemo, or phone)", () => {
    assert.equal(canShowDesktopHubConnect({ inHub: false, inDemo: false, isPhone: false }), true);
    assert.equal(canShowDesktopHubConnect({ inHub: true, inDemo: false, isPhone: false }), false);
    assert.equal(canShowDesktopHubConnect({ inHub: false, inDemo: true, isPhone: false }), false);
    assert.equal(canShowDesktopHubConnect({ inHub: false, inDemo: false, isPhone: true }), false);
  });

  it("strips pairing link secrets from any error or display string", () => {
    const secret = "s3cr3tTok3n";
    const raw = `Failed to reach https://workshop.local:7130/pair#${secret}&alt=10.0.0.5:7130&ca=0123456789abcdef right now`;
    const cleaned = stripPairingSecret(raw);
    assert.equal(cleaned.includes(secret), false);
    assert.equal(cleaned.includes("#"), false);
    assert.equal(cleaned.includes("https://workshop.local:7130/pair"), true);
  });

  it("validates pairing links strictly (https only, /pair path, alphanumeric code, supports &alt and &ca)", () => {
    const empty = validatePairingLink("   ");
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.equal(empty.error.kind, "not_a_link");

    const notUrl = validatePairingLink("just some words");
    assert.equal(notUrl.ok, false);
    if (!notUrl.ok) assert.equal(notUrl.error.kind, "not_a_link");

    // http:// must be rejected (https:// only, matching parse_link in spoolbook-familiar)
    const httpLink = validatePairingLink("http://workshop.local:7130/pair#abc123");
    assert.equal(httpLink.ok, false);
    if (!httpLink.ok) assert.equal(httpLink.error.kind, "not_a_link");

    const wrongPath = validatePairingLink("https://workshop.local:7130/settings#abc123");
    assert.equal(wrongPath.ok, false);
    if (!wrongPath.ok) {
      assert.equal(wrongPath.error.kind, "not_a_link");
      assert.equal(wrongPath.error.message.includes("abc123"), false);
    }

    const noSecret = validatePairingLink("https://workshop.local:7130/pair");
    assert.equal(noSecret.ok, false);
    if (!noSecret.ok) assert.equal(noSecret.error.kind, "not_a_link");

    const nonAlnumCode = validatePairingLink("https://workshop.local:7130/pair#bad-code_1");
    assert.equal(nonAlnumCode.ok, false);
    if (!nonAlnumCode.ok) assert.equal(nonAlnumCode.error.kind, "not_a_link");

    const emptyCodeWithAlt = validatePairingLink("https://workshop.local:7130/pair#&alt=10.0.0.5:7130");
    assert.equal(emptyCodeWithAlt.ok, false);
    if (!emptyCodeWithAlt.ok) assert.equal(emptyCodeWithAlt.error.kind, "not_a_link");

    const goodSimple = validatePairingLink("  https://workshop.local:7130/pair#topsecret123  ");
    assert.equal(goodSimple.ok, true);
    if (goodSimple.ok) assert.equal(goodSimple.link, "https://workshop.local:7130/pair#topsecret123");

    const fullLink =
      "https://workshop.local:7130/pair#AbCd1234EfGh5678&alt=10.0.0.5:7130,workshop.local:7130&ca=0123456789abcdef0123456789abcdef";
    const goodFull = validatePairingLink(`  ${fullLink}  `);
    assert.equal(goodFull.ok, true);
    if (goodFull.ok) assert.equal(goodFull.link, fullLink);
  });

  it("classifies Hub connect errors strictly by code and never by searching message text", () => {
    const wrongCert = classifyHubConnectError({
      code: "wrong_certificate",
      message: "Couldn't connect: the certificate doesn't match",
    });
    assert.equal(wrongCert.kind, "wrong_certificate");
    assert.equal(wrongCert.canRetry, false);
    assert.equal(
      wrongCert.message,
      "This Hub's certificate doesn't match the pairing link. Don't connect. Copy a new link on the Hub's computer.",
    );

    const notLink = classifyHubConnectError({ code: "not_a_link", message: "bad link" });
    assert.equal(notLink.kind, "not_a_link");
    assert.equal(notLink.canRetry, true);

    const expired = classifyHubConnectError({ code: "expired_or_used", message: "code gone" });
    assert.equal(expired.kind, "expired_or_used");
    assert.equal(expired.canRetry, true);

    const unreachable = classifyHubConnectError({ code: "unreachable", message: "timed out" });
    assert.equal(unreachable.kind, "unreachable");
    assert.equal(unreachable.canRetry, true);

    const already = classifyHubConnectError({ code: "already_connected", message: "same hub" });
    assert.equal(already.kind, "already_connected");
    assert.equal(already.canRetry, true);

    const notPaired = classifyHubConnectError({ code: "not_paired", message: "revoked" });
    assert.equal(notPaired.kind, "not_paired");
    assert.equal(notPaired.canRetry, true);

    const tooOld = classifyHubConnectError({ code: "hub_too_old", message: "upgrade hub" });
    assert.equal(tooOld.kind, "hub_too_old");
    assert.equal(tooOld.canRetry, true);

    const wrongLib = classifyHubConnectError({ code: "wrong_library", message: "wrong folder" });
    assert.equal(wrongLib.kind, "wrong_library");
    assert.equal(wrongLib.canRetry, true);
    assert.match(wrongLib.message, /different library/i);

    // JSON-stringified { code, message } is also accepted
    const jsonWrongCert = classifyHubConnectError(
      JSON.stringify({ code: "wrong_certificate", message: "connect failed" }),
    );
    assert.equal(jsonWrongCert.kind, "wrong_certificate");
    assert.equal(jsonWrongCert.canRetry, false);

    // Plain strings without a known code must NEVER be reclassified by keywords like "connect" or "expired"
    const plainWithWords = classifyHubConnectError(
      "Couldn't connect: expired certificate at https://workshop.local:7130/pair#secret99&ca=abcd",
    );
    assert.equal(plainWithWords.kind, "other");
    assert.equal(plainWithWords.canRetry, true);
    assert.equal(plainWithWords.message.includes("secret99"), false);

    const unknownCode = classifyHubConnectError({
      code: "some_future_code",
      message: "Failed at https://workshop.local:7130/pair#leakme",
    });
    assert.equal(unknownCode.kind, "other");
    assert.equal(unknownCode.message.includes("leakme"), false);
  });

  it("validates computer name and supplies a sensible default", () => {
    assert.equal(defaultComputerName("Desk Mac"), "Desk Mac");
    assert.equal(defaultComputerName("preview"), "This computer");
    assert.equal(defaultComputerName(""), "This computer");

    assert.notEqual(validateComputerName("   "), null);
    assert.notEqual(validateComputerName("a".repeat(61)), null);
    assert.equal(validateComputerName("Workshop Laptop"), null);
  });

  it("builds no-library and connect-panel copy", () => {
    const choices = noLibraryChoicesCopy();
    assert.equal(choices.folderTitle, "Use a folder on this computer");
    assert.equal(choices.hubTitle, "Connect to a Hub");

    const panel = connectPanelCopy();
    assert.equal(panel.whereToFind.includes("Hub Settings › Paired devices"), true);
    assert.equal(panel.connectBtn, "Connect");
  });

  it("describes each library mode in Device Settings › Hub connection", () => {
    const folder = libraryModeCopy({ mode: "folder" }, true);
    assert.equal(folder.mode, "folder");
    assert.equal(folder.switchToHubBtn, "Connect to a Hub instead");

    const hub = libraryModeCopy({ mode: "hub", library_name: "Workshop" }, false);
    assert.equal(hub.mode, "hub");
    assert.equal(hub.badge, "Connected to a Hub");

    const none = libraryModeCopy({ mode: "none" }, false);
    assert.equal(none.mode, "none");
  });

  it("formats Hub mode details for online, offline, and not_paired states", () => {
    const online = hubModeDetailsCopy(
      {
        mode: "hub",
        library_name: "Workshop",
        hub_name: "Bench Mini",
        address: "https://workshop.local:7130",
        state: "online",
        last_seen: "2026-12-28T15:00:00Z",
        kept_folder: "/Users/me/SpoolBook_Library",
      },
      fmtWhen,
    );
    assert.equal(online.libraryName, "Workshop");
    assert.equal(online.hubName, "Bench Mini");
    assert.equal(online.address, "https://workshop.local:7130");
    assert.equal(online.statusTone, "ok");
    assert.equal(online.statusLabel.includes("Online"), true);
    assert.equal(online.keptFolderHint.includes("/Users/me/SpoolBook_Library"), true);

    const offline = hubModeDetailsCopy(
      {
        mode: "hub",
        library_name: "Workshop",
        address: "https://workshop.local:7130",
        state: "offline",
        last_seen: "2026-12-28T15:00:00Z",
      },
      fmtWhen,
    );
    assert.equal(offline.statusTone, "warn");
    assert.equal(offline.statusLabel.includes("Today 9:40 PM"), true);

    const notPaired = hubModeDetailsCopy(
      {
        mode: "hub",
        library_name: "Workshop",
        address: "https://workshop.local:7130",
        state: "not_paired",
      },
      fmtWhen,
    );
    assert.equal(notPaired.statusTone, "error");
    assert.equal(notPaired.statusLabel.toLowerCase().includes("pair"), true);
  });

  it("mentions kept_folder and that nothing is deleted in Disconnect confirmation", () => {
    const withFolder = disconnectConfirmCopy({
      mode: "hub",
      library_name: "Workshop",
      kept_folder: "/Users/me/SpoolBook_Library",
    });
    assert.equal(withFolder.title.includes("Workshop"), true);
    assert.equal(withFolder.body.includes("/Users/me/SpoolBook_Library"), true);
    assert.equal(withFolder.body.toLowerCase().includes("nothing is deleted"), true);

    const withoutFolder = disconnectConfirmCopy({
      mode: "hub",
      library_name: "Workshop",
    });
    assert.equal(withoutFolder.body.toLowerCase().includes("nothing is deleted"), true);
  });

  it("shows the Hub away banner only on desktop in Hub mode when offline or not_paired", () => {
    const desktop = { inHub: false, inDemo: false, isPhone: false };
    const onlineLink: HubLink = { mode: "hub", library_name: "Workshop", state: "online" };
    assert.equal(hubAwayBannerModel(onlineLink, desktop, fmtWhen), null);
    assert.equal(hubAwayBannerModel({ mode: "folder" }, desktop, fmtWhen), null);

    const offlineLink: HubLink = {
      mode: "hub",
      library_name: "Workshop",
      state: "offline",
      last_seen: "2026-12-28T15:00:00Z",
    };
    const offlineBanner = hubAwayBannerModel(offlineLink, desktop, fmtWhen);
    assert.notEqual(offlineBanner, null);
    assert.equal(offlineBanner?.kind, "offline");
    assert.equal(offlineBanner?.actionLabel, "Try again");
    assert.equal(offlineBanner?.text.includes("Today 9:40 PM"), true);
    assert.equal(hubAwayBannerModel(offlineLink, { inHub: true, inDemo: false, isPhone: false }, fmtWhen), null);
    assert.equal(hubAwayBannerModel(offlineLink, { inHub: false, inDemo: true, isPhone: false }, fmtWhen), null);
    assert.equal(hubAwayBannerModel(offlineLink, { inHub: false, inDemo: false, isPhone: true }, fmtWhen), null);

    const notPairedLink: HubLink = {
      mode: "hub",
      library_name: "Workshop",
      state: "not_paired",
    };
    const notPairedBanner = hubAwayBannerModel(notPairedLink, desktop, fmtWhen);
    assert.notEqual(notPairedBanner, null);
    assert.equal(notPairedBanner?.kind, "not_paired");
    assert.equal(notPairedBanner?.actionLabel, "Pair again");
    assert.equal(notPairedBanner?.text.toLowerCase().includes("pair"), true);
  });

  it("formats desktop sidebar footer copy for Hub mode", () => {
    assert.equal(desktopHubFooterCopy({ mode: "folder" }), null);
    const on = desktopHubFooterCopy({ mode: "hub", library_name: "Workshop", state: "online" });
    assert.deepEqual(on?.label, "Workshop");
    assert.equal(on?.online, true);
    const off = desktopHubFooterCopy({ mode: "hub", library_name: "Workshop", state: "offline" });
    assert.equal(off?.online, false);
  });

  it("polls faster while offline, stops when not_paired, and applies live link signals immediately", () => {
    assert.equal(hubStatusPollMs("offline"), 10_000);
    assert.equal(hubStatusPollMs("online"), 20_000);
    assert.equal(hubStatusPollMs(undefined), 20_000);
    assert.equal(hubStatusPollMs("not_paired"), null);

    const online: HubLink = { mode: "hub", library_name: "Workshop", state: "online" };
    assert.equal(applyHubLinkSignal(online, "not_paired")?.state, "not_paired");
    assert.equal(applyHubLinkSignal(online, "offline")?.state, "offline");
    assert.equal(applyHubLinkSignal(online, "checking"), online);
    assert.equal(applyHubLinkSignal({ mode: "folder" }, "not_paired")?.mode, "folder");
  });

  it("classifies /api/hub ping responses including removed pairings", () => {
    assert.equal(classifyHubPingResponse(200, { paired: true }), "online");
    assert.equal(classifyHubPingResponse(200, { paired: false }), "not_paired");
    assert.equal(classifyHubPingResponse(401, { error: "revoked" }), "not_paired");
    assert.equal(classifyHubPingResponse(503, {}), "offline");
  });

  it("defers reloads while an editable field has focus", () => {
    assert.equal(shouldDeferHubReload(null), false);
    assert.equal(shouldDeferHubReload({ matches: (s) => s.includes("input") }), true);
    assert.equal(shouldDeferHubReload({ matches: () => false }), false);
  });
});
