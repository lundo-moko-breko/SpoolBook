import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  canShowHubSettings,
  extractHelpFocus,
  filterSettingsPages,
  findStaleSettingsBreadcrumbs,
  groupedSettingsPages,
  OLD_SETTINGS_TAB_IDS,
  resolveSettingsPage,
  resolveSettingsPageId,
  SETTINGS_GROUPS,
  SETTINGS_PAGES,
  visibleSettingsPages,
  type SettingsVisibilityCtx,
} from "./settingsPages.pure.ts";

const DESKTOP_HOST: SettingsVisibilityCtx = {
  inHub: false,
  inDemo: false,
  onComputer: true,
  isPhone: false,
  hasLibrary: true,
  isHubHost: true,
};

const PHONE_CTX: SettingsVisibilityCtx = {
  inHub: true,
  inDemo: false,
  onComputer: false,
  isPhone: true,
  hasLibrary: true,
  isHubHost: false,
};

const DEMO_CTX: SettingsVisibilityCtx = {
  inHub: false,
  inDemo: true,
  onComputer: false,
  isPhone: false,
  hasLibrary: true,
  isHubHost: false,
};

const NO_LIBRARY_CTX: SettingsVisibilityCtx = {
  inHub: false,
  inDemo: false,
  onComputer: true,
  isPhone: false,
  hasLibrary: false,
  isHubHost: false,
};

describe("settingsPages.pure", () => {
  it("maps every one of the 12 legacy SettingsTab ids to a valid new page", () => {
    assert.equal(OLD_SETTINGS_TAB_IDS.length, 12);
    for (const oldId of OLD_SETTINGS_TAB_IDS) {
      const resolved = resolveSettingsPageId(oldId);
      assert.ok(resolved, `legacy tab "${oldId}" did not resolve`);
      assert.ok(
        SETTINGS_PAGES.some((p) => p.id === resolved),
        `legacy tab "${oldId}" resolved to unknown page "${resolved}"`,
      );
    }
  });

  it("maps legacy Lore help and help:<slug> focus to Device › Help", () => {
    assert.equal(resolveSettingsPageId("help"), "help");
    assert.equal(resolveSettingsPageId("help:phone-and-hub"), "help");
    assert.equal(extractHelpFocus("help:phone-and-hub"), "phone-and-hub");
    assert.equal(extractHelpFocus("look-and-layout"), undefined);
  });

  it("always allows Hub Settings visibility gate for now", () => {
    assert.equal(canShowHubSettings(DESKTOP_HOST), true);
    assert.equal(canShowHubSettings(PHONE_CTX), true);
    assert.equal(canShowHubSettings(NO_LIBRARY_CTX), true);
  });

  it("shows both areas even when no library is open", () => {
    const pages = visibleSettingsPages(NO_LIBRARY_CTX);
    assert.ok(pages.some((p) => p.area === "device"));
    assert.ok(pages.some((p) => p.area === "hub"));
  });

  it("shows Administration only on the computer running the Hub", () => {
    const hostGroups = groupedSettingsPages(visibleSettingsPages(DESKTOP_HOST), "hub");
    assert.equal(
      hostGroups.some((g) => g.group.id === "administration"),
      true,
    );
    const phoneGroups = groupedSettingsPages(visibleSettingsPages(PHONE_CTX), "hub");
    assert.equal(
      phoneGroups.some((g) => g.group.id === "administration"),
      false,
    );
    const joinedGroups = groupedSettingsPages(
      visibleSettingsPages({ ...DESKTOP_HOST, isHubHost: false }),
      "hub",
    );
    assert.equal(
      joinedGroups.some((g) => g.group.id === "administration"),
      false,
    );
  });

  it("limits phone Hub Settings to pages with phone-safe Hub commands", () => {
    const hubOnPhone = visibleSettingsPages(PHONE_CTX).filter((p) => p.area === "hub");
    assert.deepEqual(
      hubOnPhone.map((p) => p.id),
      ["what-to-track", "hub-notifications"],
    );
  });

  it("filters out demo-only unavailable pages", () => {
    const ids = visibleSettingsPages(DEMO_CTX).map((p) => p.id);
    assert.ok(ids.includes("look-and-layout"));
    assert.ok(ids.includes("hub-library"));
    assert.ok(!ids.includes("hub-notifications"));
    assert.ok(!ids.includes("slicers"));
  });

  it("resolves active page from prop, then saved, then first visible", () => {
    const pages = visibleSettingsPages(DESKTOP_HOST);
    assert.equal(resolveSettingsPage("devices", "library", pages), "hub-overview");
    assert.equal(resolveSettingsPage(undefined, "cameras", pages), "watching-prints");
    assert.equal(resolveSettingsPage("unknown-page", undefined, pages), pages[0].id);
  });

  it("searches across both Device and Hub Settings", () => {
    const pages = visibleSettingsPages(DESKTOP_HOST);
    const hits = filterSettingsPages(pages, "ntfy");
    assert.deepEqual(
      hits.map((p) => p.id).sort(),
      ["device-notifications", "hub-notifications"],
    );
    const tzHits = filterSettingsPages(pages, "time zone");
    assert.equal(tzHits[0]?.id, "look-and-layout");
  });

  it("uses unique page ids and valid group references", () => {
    const ids = new Set<string>();
    const groupIds = new Set(SETTINGS_GROUPS.map((g) => g.id));
    for (const p of SETTINGS_PAGES) {
      assert.equal(ids.has(p.id), false, `duplicate page id: ${p.id}`);
      ids.add(p.id);
      assert.ok(groupIds.has(p.group), `unknown group ${p.group} on ${p.id}`);
    }
  });

  it("has no stale Settings › breadcrumb strings in app/src", () => {
    const root = new URL(".", import.meta.url).pathname;
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) out.push(...walk(full));
        else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith(".test.ts")) out.push(full);
      }
      return out;
    };
    const stale: string[] = [];
    for (const file of walk(root)) {
      if (file.endsWith("settingsPages.pure.ts")) continue;
      const src = readFileSync(file, "utf8");
      for (const hit of findStaleSettingsBreadcrumbs(src)) {
        stale.push(`${file.replace(root, "app/src/")}:${hit.line}: ${hit.text}`);
      }
    }
    assert.deepEqual(stale, [], `Found stale Settings › strings:\n${stale.join("\n")}`);
  });

  it("hides Hub connection on phones unless native Addresses is available", () => {
    const phoneBrowser = visibleSettingsPages(PHONE_CTX).map((p) => p.id);
    assert.equal(phoneBrowser.includes("hub-connection"), false);
    const phoneWithAddresses = visibleSettingsPages({ ...PHONE_CTX, canOpenAddresses: true }).map((p) => p.id);
    assert.equal(phoneWithAddresses.includes("hub-connection"), true);
    const desktop = visibleSettingsPages(DESKTOP_HOST).map((p) => p.id);
    assert.equal(desktop.includes("hub-connection"), true);
  });

  it("tracks area switching via tab prop and stays on chosen page when visible pages change", () => {
    const noLibPages = visibleSettingsPages(NO_LIBRARY_CTX);
    const fullPages = visibleSettingsPages(DESKTOP_HOST);
    // Switching from Device Settings to Hub Settings and back via tab prop
    const onHub = resolveSettingsPage("hub-overview", "look-and-layout", fullPages);
    assert.equal(onHub, "hub-overview");
    const backToDevice = resolveSettingsPage("look-and-layout", "hub-overview", fullPages);
    assert.equal(backToDevice, "look-and-layout");
    // When pages change (e.g. library finishes loading), staying on the active tab does not snap back
    const pickedBeforeLoad = resolveSettingsPage("hub-library", "look-and-layout", noLibPages);
    assert.equal(pickedBeforeLoad, "hub-library");
    const afterLoad = resolveSettingsPage(pickedBeforeLoad, "look-and-layout", fullPages);
    assert.equal(afterLoad, "hub-library");
  });

  it("catches bogus or cross-area Device/Hub Settings › breadcrumbs", () => {
    const bad = [
      'Open Device Settings › Nonexistent page.',
      'See Hub Settings › Camera view for overlays.',
      'See Device Settings › Overview to share.',
      'Old bare Settings › General reference.',
    ].join("\n");
    assert.equal(findStaleSettingsBreadcrumbs(bad).length, 4);

    const good = [
      'Open Hub Settings › Paired devices › "Pair a phone, tablet or Familiar".',
      'Default is in Device Settings › Camera view.',
      'Open System Settings › Privacy & Security › Local Network.',
      'On the printer: Settings › Network.',
    ].join("\n");
    assert.deepEqual(findStaleSettingsBreadcrumbs(good), []);
  });
});

it("a computer that joined a Hub isn't offered what only the Hub's computer can set", () => {
  const pages = visibleSettingsPages({ ...DESKTOP_HOST, isHubHost: false, joined: true });
  const ids = pages.map((p) => p.id);
  assert.equal(resolveSettingsPage("hub-overview", "look-and-layout", pages), "hub-library", "the Hub Settings button still opens Hub Settings");
  for (const id of ["hub-overview", "paired-devices", "familiars", "finding-printers", "plugins", "sensors", "hub-notifications", "advanced-services"]) {
    assert.ok(!ids.includes(id as never), id);
  }
  for (const id of ["hub-connection", "hub-library", "what-to-track", "watching-prints", "slicers"]) assert.ok(ids.includes(id as never), id);
});
