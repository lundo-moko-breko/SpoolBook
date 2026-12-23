import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canShowDonateUi,
  DONATE_URL,
  hasDonateUrl,
  shouldPromptDonate,
} from "./donate.ts";
import type { DonateStatus } from "./types.ts";

function makeStatus(overrides: Partial<DonateStatus> = {}): DonateStatus {
  return {
    desktop: true,
    app_version: "0.4.0",
    donated: false,
    use_days: ["2026-12-20", "2026-12-21", "2026-12-22"],
    ...overrides,
  };
}

function baseCtx(overrides: Partial<Parameters<typeof shouldPromptDonate>[0]> = {}): Parameters<typeof shouldPromptDonate>[0] {
  return {
    desktop: true,
    inHub: false,
    wallLink: false,
    bridgePrinter: null,
    isPhone: false,
    isFamiliar: false,
    donateUrl: DONATE_URL,
    status: makeStatus(),
    page: "my-printers",
    hasOpenDialog: false,
    isPrintStarting: false,
    ...overrides,
  };
}

describe("DONATE_URL and fallback hiding", () => {
  it("uses spoolbook.net/donate as the single URL constant", () => {
    assert.equal(DONATE_URL, "https://spoolbook.net/donate");
    assert.equal(hasDonateUrl(DONATE_URL), true);
  });

  it("hides the Donate button and pop-up when URL is empty", () => {
    assert.equal(hasDonateUrl(""), false);
    assert.equal(hasDonateUrl("   "), false);
    assert.equal(
      canShowDonateUi({
        desktop: true,
        inHub: false,
        wallLink: false,
        bridgePrinter: null,
        isPhone: false,
        donateUrl: "",
      }),
      false,
    );
    assert.equal(shouldPromptDonate(baseCtx({ donateUrl: "" })), false);
  });
});

describe("shouldPromptDonate version and use-day gating", () => {
  it("does not show on a fresh install (< 3 use days)", () => {
    assert.equal(shouldPromptDonate(baseCtx({ status: makeStatus({ use_days: [] }) })), false);
    assert.equal(shouldPromptDonate(baseCtx({ status: makeStatus({ use_days: ["2026-12-22"] }) })), false);
    assert.equal(
      shouldPromptDonate(baseCtx({ status: makeStatus({ use_days: ["2026-12-21", "2026-12-22"] }) })),
      false,
    );
  });

  it("shows on version change after >= 3 use days", () => {
    assert.equal(shouldPromptDonate(baseCtx()), true);
    assert.equal(shouldPromptDonate(baseCtx({ page: "home" })), true);
  });

  it("suppresses current version after Not now / Don't ask for this version, then asks again next version", () => {
    const dismissed = makeStatus({ app_version: "0.4.0", last_prompt_version: "0.4.0" });
    assert.equal(shouldPromptDonate(baseCtx({ status: dismissed })), false);

    const nextVersion = makeStatus({ app_version: "0.4.1", last_prompt_version: "0.4.0" });
    assert.equal(shouldPromptDonate(baseCtx({ status: nextVersion })), true);
  });

  it("suppresses forever when donated is true, even on new versions", () => {
    const donated = makeStatus({
      app_version: "0.5.0",
      last_prompt_version: "0.4.0",
      donated: true,
      donated_at: "2026-12-22T20:00:00Z",
    });
    assert.equal(shouldPromptDonate(baseCtx({ status: donated })), false);
  });

  it("never shows over another dialog, while a print is starting, or away from Home", () => {
    assert.equal(shouldPromptDonate(baseCtx({ hasOpenDialog: true })), false);
    assert.equal(shouldPromptDonate(baseCtx({ isPrintStarting: true })), false);
    assert.equal(shouldPromptDonate(baseCtx({ page: "monitor" })), false);
    assert.equal(shouldPromptDonate(baseCtx({ page: "settings" })), false);
  });
});

describe("desktop owner gating (never on viewer, phone, Hub, slicer bridge, or Familiar)", () => {
  it("never shows on non-desktop, phone, Hub, wallLink viewer, slicer bridge, or Familiar", () => {
    assert.equal(shouldPromptDonate(baseCtx({ desktop: false })), false);
    assert.equal(shouldPromptDonate(baseCtx({ isPhone: true })), false);
    assert.equal(shouldPromptDonate(baseCtx({ inHub: true })), false);
    assert.equal(shouldPromptDonate(baseCtx({ wallLink: true })), false);
    assert.equal(shouldPromptDonate(baseCtx({ bridgePrinter: "bambu-a1" })), false);
    assert.equal(shouldPromptDonate(baseCtx({ isFamiliar: true })), false);
  });
});
