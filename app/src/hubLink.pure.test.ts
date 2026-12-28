import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canShowDesktopHubConnect,
  classifyHubConnectError,
  connectPanelCopy,
  defaultComputerName,
  desktopHubFooterCopy,
  disconnectConfirmCopy,
  hubAwayBannerModel,
  hubModeDetailsCopy,
  libraryModeCopy,
  noLibraryChoicesCopy,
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
    const secret = "s3cr3t-tok3n-value";
    const raw = `Failed to reach https://workshop.local:7130/pair#${secret} right now`;
    const cleaned = stripPairingSecret(raw);
    assert.equal(cleaned.includes(secret), false);
    assert.equal(cleaned.includes("#"), false);
    assert.equal(cleaned.includes("https://workshop.local:7130/pair"), true);
  });

  it("validates pairing links and rejects non-pairing input without echoing secrets", () => {
    const empty = validatePairingLink("   ");
    assert.equal(empty.ok, false);
    if (!empty.ok) assert.equal(empty.error.kind, "not_a_link");

    const notUrl = validatePairingLink("just some words");
    assert.equal(notUrl.ok, false);
    if (!notUrl.ok) assert.equal(notUrl.error.kind, "not_a_link");

    const wrongPath = validatePairingLink("https://workshop.local:7130/settings#abc123");
    assert.equal(wrongPath.ok, false);
    if (!wrongPath.ok) {
      assert.equal(wrongPath.error.kind, "not_a_link");
      assert.equal(wrongPath.error.message.includes("abc123"), false);
    }

    const noSecret = validatePairingLink("https://workshop.local:7130/pair");
    assert.equal(noSecret.ok, false);
    if (!noSecret.ok) assert.equal(noSecret.error.kind, "not_a_link");

    const good = validatePairingLink("  https://workshop.local:7130/pair#topsecret123  ");
    assert.equal(good.ok, true);
    if (good.ok) assert.equal(good.link, "https://workshop.local:7130/pair#topsecret123");
  });

  it("classifies all four Hub connect error cases cleanly without leaking secrets", () => {
    const notLink = classifyHubConnectError("Error: Not a pairing link: https://workshop.local:7130/pair#leakme");
    assert.equal(notLink.kind, "not_a_link");
    assert.equal(notLink.message.includes("leakme"), false);

    const expired = classifyHubConnectError("Pairing link expired");
    assert.equal(expired.kind, "expired_or_used");

    const used = classifyHubConnectError("That pairing link was already used.");
    assert.equal(used.kind, "expired_or_used");

    const unreachable = classifyHubConnectError("Connection refused (ECONNREFUSED) reaching workshop.local:7130");
    assert.equal(unreachable.kind, "unreachable");

    const already = classifyHubConnectError("This computer is already connected to that Hub.");
    assert.equal(already.kind, "already_connected");

    const unknown = classifyHubConnectError("Unexpected error at https://workshop.local:7130/pair#secret99");
    assert.equal(unknown.kind, "unknown");
    assert.equal(unknown.message.includes("secret99"), false);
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
    assert.equal(panel.whereToFind.includes("Settings › Devices"), true);
    assert.equal(panel.connectBtn, "Connect");
  });

  it("describes each library mode in Settings › Library", () => {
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
});
