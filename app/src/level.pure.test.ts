import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyLevelToStash,
  DEFAULT_GUIDE_ANSWERS,
  detectCurrentLevel,
  getLevel,
  GUIDE_QUESTIONS,
  isMoistureSensitiveFamily,
  LEVELS,
  moveUpSuggestion,
  NOTHING_DELETED_NOTE,
  planLevelMove,
  resolveLibraryWorkflow,
  suggestLevel,
  workflowFromGuideAnswers,
} from "./level.pure.ts";

describe("LEVELS ordering and definitions", () => {
  it("lists the four options from least to most tracking", () => {
    assert.deepEqual(
      LEVELS.map((l) => l.id),
      ["colors", "simple", "farm", "tinkerer"],
    );
    assert.equal(getLevel("colors").inventory, "colors");
    assert.equal(getLevel("simple").inventory, "spools");
    assert.equal(getLevel("farm").workflow?.weigh, "ends");
    assert.equal(getLevel("farm").workflow?.low_pct, 20);
    assert.equal(getLevel("tinkerer").workflow?.weigh, "every");
    assert.equal(getLevel("tinkerer").workflow?.low_pct, 15);
  });

  it("has at most four guided questions", () => {
    assert.ok(GUIDE_QUESTIONS.length <= 4);
    assert.equal(GUIDE_QUESTIONS.length, 4);
  });
});

describe("suggestLevel", () => {
  it("suggests colors when not counting spools, regardless of other answers", () => {
    const res = suggestLevel({
      countSpools: false,
      weighSpools: "every",
      dryFilament: true,
      severalPrinters: true,
    });
    assert.equal(res.level, "colors");
    assert.match(res.reason, /brands and colors/i);
  });

  it("suggests simple when counting spools without weighing, drying, or multiple printers", () => {
    const res = suggestLevel({ ...DEFAULT_GUIDE_ANSWERS });
    assert.equal(res.level, "simple");
    assert.match(res.reason, /Simple/);
  });

  it("suggests farm for start-and-end weighing, drying, or several printers", () => {
    assert.equal(suggestLevel({ countSpools: true, weighSpools: "ends", dryFilament: false, severalPrinters: false }).level, "farm");
    assert.equal(suggestLevel({ countSpools: true, weighSpools: "no", dryFilament: true, severalPrinters: false }).level, "farm");
    assert.equal(suggestLevel({ countSpools: true, weighSpools: "no", dryFilament: false, severalPrinters: true }).level, "farm");
  });

  it("suggests tinkerer when weighing at every change", () => {
    const res = suggestLevel({
      countSpools: true,
      weighSpools: "every",
      dryFilament: false,
      severalPrinters: false,
    });
    assert.equal(res.level, "tinkerer");
    assert.match(res.reason, /Tinkerer/);
    assert.match(res.reason, /drying.*off/i);
  });

  it("overlays explicit guide answers onto the suggested level's workflow", () => {
    const noWeighYesDry = { countSpools: true, weighSpools: "no" as const, dryFilament: true, severalPrinters: false };
    const sug = suggestLevel(noWeighYesDry);
    assert.equal(sug.level, "farm");
    assert.match(sug.reason, /weighing off/i);
    const wf = workflowFromGuideAnswers(sug.level, noWeighYesDry);
    assert.equal(wf?.weigh, "off");
    assert.equal(wf?.weigh_empty, false);
    assert.equal(wf?.drying, true);
    assert.equal(wf?.desiccant, true);
    assert.equal(wf?.opened, true);
    assert.equal(wf?.low_pct, 20);
  });
});

describe("detectCurrentLevel", () => {
  it("detects each exact option", () => {
    assert.equal(detectCurrentLevel({ id: "stash", inventory: "colors" }).id, "colors");
    for (const id of ["simple", "farm", "tinkerer"] as const) {
      const stash = applyLevelToStash({ id: "stash" }, id);
      const detected = detectCurrentLevel(stash);
      assert.equal(detected.id, id);
      assert.equal(detected.isCustom, false);
      assert.deepEqual(detected.diffs, []);
    }
  });

  it("reports 'Your own mix' with nearest option and diffs when customized", () => {
    const base = applyLevelToStash({ id: "stash" }, "farm");
    const tweaked = { ...base, workflow: { ...base.workflow!, nfc: false } };
    const detected = detectCurrentLevel(tweaked);
    assert.equal(detected.id, "custom");
    assert.equal(detected.label, "Your own mix");
    assert.equal(detected.isCustom, true);
    assert.equal(detected.nearest, "farm");
    assert.equal(detected.diffs.length, 1);
    assert.match(detected.diffs[0], /NFC chips are off/);
  });

  it("honors legacy weigh_steps and low_pct fields", () => {
    const wf = resolveLibraryWorkflow({ id: "stash", weigh_steps: true, low_pct: 25 });
    assert.equal(wf.weigh, "every");
    assert.equal(wf.low_pct, 25);
  });
});

describe("planLevelMove & applyLevelToStash", () => {
  it("is a noop when moving to the current exact level", () => {
    const stash = applyLevelToStash({ id: "stash" }, "simple");
    const plan = planLevelMove(stash, "simple");
    assert.equal(plan.isNoop, true);
    assert.deepEqual(plan.turnsOn, []);
    assert.deepEqual(plan.turnsOff, []);
  });

  it("shows what turns on, nothing deleted, and actionable next-step links moving colors -> farm", () => {
    const plan = planLevelMove({ id: "stash", inventory: "colors" }, "farm");
    assert.equal(plan.isNoop, false);
    assert.equal(plan.nothingDeleted, NOTHING_DELETED_NOTE);
    assert.ok(plan.turnsOn.some((x) => /Individual spools/i.test(x)));
    assert.ok(plan.turnsOn.some((x) => /Weighing/i.test(x)));
    assert.ok(plan.turnsOn.some((x) => /QR labels/i.test(x)));
    assert.ok(plan.turnsOn.some((x) => /Drying/i.test(x)));
    assert.equal(plan.turnsOff.length, 0);
    const pages = plan.nextSteps.map((s) => s.page);
    assert.ok(pages.includes("my-filaments"));
    assert.ok(pages.includes("edit-spools"));
    assert.ok(pages.includes("labels"));
    assert.ok(pages.includes("places"));
  });

  it("shows what turns off moving tinkerer -> simple without deleting data", () => {
    const stash = applyLevelToStash({ id: "stash", currency: "EUR" }, "tinkerer");
    const plan = planLevelMove(stash, "simple");
    assert.equal(plan.turnsOn.length, 0);
    assert.ok(plan.turnsOff.some((x) => /Weighing/i.test(x)));
    assert.ok(plan.turnsOff.some((x) => /NFC/i.test(x)));
    assert.ok(plan.turnsOff.some((x) => /Drying/i.test(x)));
    assert.equal(plan.nextSteps.length, 0);

    const applied = applyLevelToStash(stash, "simple");
    assert.equal(applied.currency, "EUR");
    assert.equal(applied.inventory, "spools");
    assert.equal(applied.workflow?.weigh, "off");
  });

  it("preserves saved workflow settings when switching to colors so switching back keeps them", () => {
    const farm = applyLevelToStash({ id: "stash", currency: "USD" }, "farm");
    const asColors = applyLevelToStash(farm, "colors");
    assert.equal(asColors.inventory, "colors");
    assert.equal(asColors.workflow?.weigh, "ends");
    assert.equal(asColors.currency, "USD");
  });
});

describe("moveUpSuggestion", () => {
  it("suggests Simple when on colors with >= 10 colors", () => {
    const s = moveUpSuggestion(
      { id: "stash", inventory: "colors" },
      { colorCount: 12, spoolCount: 0, printerCount: 1, moistureSensitiveCount: 0 },
    );
    assert.ok(s);
    assert.equal(s.target, "simple");
    assert.equal(s.dismissLabel, "Not now");
  });

  it("returns null once dismissed via level_nudge_dismissed", () => {
    const s = moveUpSuggestion(
      { id: "stash", inventory: "colors", level_nudge_dismissed: true },
      { colorCount: 25, spoolCount: 0, printerCount: 3, moistureSensitiveCount: 5 },
    );
    assert.equal(s, null);
  });

  it("suggests Print farm when on simple with 2+ printers or 3+ moisture-sensitive filaments", () => {
    const simple = applyLevelToStash({ id: "stash" }, "simple");
    const byPrinters = moveUpSuggestion(simple, { colorCount: 4, spoolCount: 5, printerCount: 2, moistureSensitiveCount: 0 });
    assert.equal(byPrinters?.target, "farm");

    const byMoisture = moveUpSuggestion(simple, { colorCount: 4, spoolCount: 5, printerCount: 1, moistureSensitiveCount: 4 });
    assert.equal(byMoisture?.target, "farm");

    const none = moveUpSuggestion(simple, { colorCount: 4, spoolCount: 5, printerCount: 1, moistureSensitiveCount: 1 });
    assert.equal(none, null);
  });

  it("identifies moisture-sensitive families", () => {
    assert.equal(isMoistureSensitiveFamily("PETG"), true);
    assert.equal(isMoistureSensitiveFamily("PA-CF"), true);
    assert.equal(isMoistureSensitiveFamily("TPU"), true);
    assert.equal(isMoistureSensitiveFamily("PLA"), false);
  });
});
