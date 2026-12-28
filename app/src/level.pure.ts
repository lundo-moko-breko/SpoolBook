/**
 * Pure helpers for library levels (0.5.0 setup wizard + Hub Settings › Library and What to track).
 *
 * No new `level` setting and no hiding of settings: the four levels are simply
 * today's library options, ordered from least to most:
 *   1. Just brands and colors (`inventory: "colors"`)
 *   2. Simple (`inventory: "spools"`, QR labels, no weighing/drying)
 *   3. Print farm (`inventory: "spools"`, weigh at start/end, drying/desiccant, low_pct: 20)
 *   4. Tinkerer (`inventory: "spools"`, weigh at every change, drying/desiccant, NFC, low_pct: 15)
 */

import type { Inventory, StashSettings } from "./types";
import type { LibraryWorkflow, WeighMode } from "./workflow";
import type { Page } from "./workshop";

export type LevelId = "colors" | "simple" | "farm" | "tinkerer";

export interface LevelDef {
  id: LevelId;
  label: string;
  tagline: string;
  description: string;
  inventory: Inventory;
  /** Workflow values applied when choosing this level (omitted for `colors`, which keeps saved spool workflow intact). */
  workflow?: LibraryWorkflow;
  tracks: string[];
}

export const WORKFLOW_DEFAULTS: LibraryWorkflow = {
  weigh: "manual",
  weigh_empty: true,
  qr: true,
  nfc: true,
  drying: true,
  desiccant: true,
  opened: true,
  low_pct: 15,
};

/** The four library options from least to most tracking. */
export const LEVELS: readonly LevelDef[] = [
  {
    id: "colors",
    label: "Just brands and colors",
    tagline: "Keep a list of what you own, no spool counting.",
    description: "A clean list of the filament brands, materials, and colors you have on hand, with no spool counts, weights, labels, or drying.",
    inventory: "colors",
    tracks: [
      "Brands, materials, and colors you own",
      "Prices and buy-again notes",
      "Printers, slicers, and Vault models",
    ],
  },
  {
    id: "simple",
    label: "Simple",
    tagline: "Count spools, where they live, and QR labels.",
    description: "Track individual spools, which shelf or printer slot they are in, and QR stickers, without weighing or drying prompts.",
    inventory: "spools",
    workflow: {
      ...WORKFLOW_DEFAULTS,
      weigh: "off",
      weigh_empty: false,
      qr: true,
      nfc: false,
      drying: false,
      desiccant: false,
      opened: false,
      low_pct: 15,
    },
    tracks: [
      "Individual spools and where each one is",
      "QR labels for spools, shelves, and slots",
      "No weighing, drying, or desiccant prompts",
    ],
  },
  {
    id: "farm",
    label: "Print farm",
    tagline: "Weigh at start and end, drying, desiccant, higher low mark.",
    description: "Built for busy setups and multiple printers: weighs spools when opened and finished, tracks drying and desiccant, and flags low spools at 20%.",
    inventory: "spools",
    workflow: {
      ...WORKFLOW_DEFAULTS,
      weigh: "ends",
      weigh_empty: true,
      qr: true,
      nfc: true,
      drying: true,
      desiccant: true,
      opened: true,
      low_pct: 20,
    },
    tracks: [
      "Individual spools, QR labels, and NFC chips",
      "Weigh spools when opened and when used up",
      "Sealed/opened dates, drying, and desiccant reminders",
      "Flags spools running low at 20%",
    ],
  },
  {
    id: "tinkerer",
    label: "Tinkerer",
    tagline: "Everything on: weigh at every change, drying, desiccant, NFC.",
    description: "Full detail on every spool: asks for a weight at every load, unload, or move, plus drying, desiccant, opened dates, QR labels, and NFC chips.",
    inventory: "spools",
    workflow: {
      ...WORKFLOW_DEFAULTS,
      weigh: "every",
      weigh_empty: true,
      qr: true,
      nfc: true,
      drying: true,
      desiccant: true,
      opened: true,
      low_pct: 15,
    },
    tracks: [
      "Individual spools, QR labels, and NFC chips",
      "Weigh spools at every change (opened, unloaded, stored, used up)",
      "Sealed/opened dates, drying, and desiccant reminders",
      "Flags spools running low at 15%",
    ],
  },
] as const;

export function getLevel(id: LevelId): LevelDef {
  return LEVELS.find((l) => l.id === id) ?? LEVELS[1];
}

/** Pure equivalent of `libraryWorkflow` in `workflow.ts` (no React dependency). */
export function resolveLibraryWorkflow(s?: StashSettings | null): LibraryWorkflow {
  const w = (s?.workflow ?? {}) as Partial<LibraryWorkflow>;
  const legacyWeigh: WeighMode | undefined =
    s?.weigh_steps === undefined ? undefined : s.weigh_steps ? "every" : "manual";
  const low = Number(w.low_pct ?? s?.low_pct);
  return {
    ...WORKFLOW_DEFAULTS,
    ...w,
    weigh: w.weigh ?? legacyWeigh ?? WORKFLOW_DEFAULTS.weigh,
    low_pct: Number.isFinite(low) && low > 0 && low < 100 ? low : WORKFLOW_DEFAULTS.low_pct,
  };
}

// ---- 1. Help choosing (at most 4 plain questions) --------------------------

export type WeighAnswer = "no" | "ends" | "every";

export interface GuideAnswers {
  countSpools: boolean;
  weighSpools: WeighAnswer;
  dryFilament: boolean;
  severalPrinters: boolean;
}

export const DEFAULT_GUIDE_ANSWERS: GuideAnswers = {
  countSpools: true,
  weighSpools: "no",
  dryFilament: false,
  severalPrinters: false,
};

export interface GuideQuestionDef {
  id: keyof GuideAnswers;
  prompt: string;
  options: { value: string; label: string; hint?: string }[];
}

export const GUIDE_QUESTIONS: readonly GuideQuestionDef[] = [
  {
    id: "countSpools",
    prompt: "Do you want to count individual spools?",
    options: [
      { value: "yes", label: "Yes, track each spool", hint: "Counts, shelf or slot locations, and spool history." },
      { value: "no", label: "No, just brands and colors", hint: "A simple list of which filaments and colors you have." },
    ],
  },
  {
    id: "weighSpools",
    prompt: "Do you weigh spools to track grams left?",
    options: [
      { value: "no", label: "No weighing" },
      { value: "ends", label: "When opened and when used up" },
      { value: "every", label: "At every change (load, unload, put away)" },
    ],
  },
  {
    id: "dryFilament",
    prompt: "Do you track drying, desiccant, or when spools were opened?",
    options: [
      { value: "yes", label: "Yes, remind me about drying and desiccant" },
      { value: "no", label: "No, skip drying reminders" },
    ],
  },
  {
    id: "severalPrinters",
    prompt: "Do you run several printers?",
    options: [
      { value: "yes", label: "Yes, two or more printers" },
      { value: "no", label: "Just one printer (or none yet)" },
    ],
  },
] as const;

export interface LevelSuggestion {
  level: LevelId;
  reason: string;
}

/**
 * Builds the starting workflow for a suggested level while keeping any
 * explicit user answers from the guide (so answering "No weighing" or "No drying"
 * is never overridden by the suggested preset).
 */
export function workflowFromGuideAnswers(levelId: LevelId, answers: GuideAnswers): LibraryWorkflow | undefined {
  const def = getLevel(levelId);
  if (!def.workflow) return undefined;
  const weigh: WeighMode = answers.weighSpools === "every" ? "every" : answers.weighSpools === "ends" ? "ends" : "off";
  return {
    ...def.workflow,
    weigh,
    weigh_empty: weigh !== "off",
    drying: answers.dryFilament,
    desiccant: answers.dryFilament,
    // Weighing at the start happens when a spool is marked opened, so that needs the mark.
    opened: answers.dryFilament || weigh !== "off",
  };
}

export function suggestLevel(answers: GuideAnswers): LevelSuggestion {
  if (!answers.countSpools) {
    return {
      level: "colors",
      reason: "Just brands and colors fits best because you want a list of what you own without counting individual spools.",
    };
  }
  if (answers.weighSpools === "every") {
    return {
      level: "tinkerer",
      reason: answers.dryFilament
        ? "Tinkerer turns everything on, including weighing at every change, drying reminders, desiccant, and NFC chips."
        : "Tinkerer starts with weighing at every change and NFC chips, keeping drying and desiccant reminders off to match your answers.",
    };
  }
  if (answers.weighSpools === "ends" && answers.severalPrinters) {
    return {
      level: "farm",
      reason: answers.dryFilament
        ? "Print farm fits running several printers: it weighs spools at start and end, tracks drying and desiccant, and flags low spools at 20%."
        : "Print farm fits running several printers: it weighs spools at start and end and flags low spools at 20%, keeping drying reminders off to match your answers.",
    };
  }
  if (answers.severalPrinters) {
    return {
      level: "farm",
      reason: answers.dryFilament
        ? "Print farm is built for several printers, with drying reminders and an earlier 20% low-spool mark, keeping weighing off to match your answers."
        : "Print farm gives you an earlier 20% low-spool mark for several printers, keeping weighing and drying off to match your answers.",
    };
  }
  if (answers.weighSpools === "ends") {
    return {
      level: "farm",
      reason: answers.dryFilament
        ? "Print farm weighs spools when opened and used up without prompting on every swap, and includes drying and desiccant tracking."
        : "Print farm weighs spools when opened and used up without prompting on every swap, keeping drying reminders off to match your answers.",
    };
  }
  if (answers.dryFilament) {
    return {
      level: "farm",
      reason: "Print farm turns on drying, desiccant, and opened-date tracking, keeping weighing off to match your answers.",
    };
  }
  return {
    level: "simple",
    reason: "Simple counts your spools, tracks where they live, and supports QR labels without weighing or drying prompts.",
  };
}

// ---- 2. Which option am I on -----------------------------------------------

export interface DetectedLevel {
  id: LevelId | "custom";
  label: string;
  isCustom: boolean;
  /** Nearest named option when `isCustom` is true (or `id` itself on an exact match). */
  nearest: LevelId;
  /** Plain-English differences from `nearest` (empty on an exact match). */
  diffs: string[];
}

const WEIGH_LABELS: Record<WeighMode, string> = {
  off: "Off",
  manual: "When I want",
  ends: "Start and end",
  every: "Every change",
};

function diffWorkflow(actual: LibraryWorkflow, preset: LibraryWorkflow, presetLabel: string): string[] {
  const diffs: string[] = [];
  if (actual.weigh !== preset.weigh) {
    diffs.push(`Weighing is ${WEIGH_LABELS[actual.weigh]} (${presetLabel} uses ${WEIGH_LABELS[preset.weigh]})`);
  }
  if (actual.weigh_empty !== preset.weigh_empty) {
    diffs.push(`Weigh empty spool is ${actual.weigh_empty ? "on" : "off"}`);
  }
  if (actual.qr !== preset.qr) {
    diffs.push(`QR labels are ${actual.qr ? "on" : "off"}`);
  }
  if (actual.nfc !== preset.nfc) {
    diffs.push(`NFC chips are ${actual.nfc ? "on" : "off"}`);
  }
  if (actual.opened !== preset.opened) {
    diffs.push(`Sealed and opened is ${actual.opened ? "on" : "off"}`);
  }
  if (actual.drying !== preset.drying) {
    diffs.push(`Drying reminders are ${actual.drying ? "on" : "off"}`);
  }
  if (actual.desiccant !== preset.desiccant) {
    diffs.push(`Desiccant reminders are ${actual.desiccant ? "on" : "off"}`);
  }
  if (actual.low_pct !== preset.low_pct) {
    diffs.push(`Running low mark is ${actual.low_pct}% (${presetLabel} uses ${preset.low_pct}%)`);
  }
  return diffs;
}

export function detectCurrentLevel(stash?: StashSettings | null): DetectedLevel {
  if (stash?.inventory === "colors") {
    return {
      id: "colors",
      label: getLevel("colors").label,
      isCustom: false,
      nearest: "colors",
      diffs: [],
    };
  }
  const actual = resolveLibraryWorkflow(stash);
  const spoolLevels = LEVELS.filter((l): l is LevelDef & { workflow: LibraryWorkflow } => !!l.workflow);

  let best: { level: LevelDef; diffs: string[] } | null = null;
  for (const level of spoolLevels) {
    const diffs = diffWorkflow(actual, level.workflow, level.label);
    if (diffs.length === 0) {
      return {
        id: level.id,
        label: level.label,
        isCustom: false,
        nearest: level.id,
        diffs: [],
      };
    }
    if (!best || diffs.length < best.diffs.length) {
      best = { level, diffs };
    }
  }

  return {
    id: "custom",
    label: "Your own mix",
    isCustom: true,
    nearest: best ? best.level.id : "simple",
    diffs: best ? best.diffs : [],
  };
}

// ---- 3. Moving to another option -------------------------------------------

export interface LevelNextStep {
  label: string;
  detail: string;
  page: Page;
  focus?: string;
}

export interface LevelMovePlan {
  from: DetectedLevel;
  to: LevelDef;
  isNoop: boolean;
  turnsOn: string[];
  turnsOff: string[];
  nothingDeleted: string;
  nextSteps: LevelNextStep[];
}

export const NOTHING_DELETED_NOTE =
  "Nothing already saved is deleted. Turning a feature off only hides it. Your spools, weights, labels, and history stay in the library.";

export function planLevelMove(stash: StashSettings | null | undefined, targetId: LevelId): LevelMovePlan {
  const from = detectCurrentLevel(stash);
  const to = getLevel(targetId);

  if (from.id === targetId) {
    return {
      from,
      to,
      isNoop: true,
      turnsOn: [],
      turnsOff: [],
      nothingDeleted: NOTHING_DELETED_NOTE,
      nextSteps: [],
    };
  }

  const wasColors = stash?.inventory === "colors";
  const curWf = resolveLibraryWorkflow(stash);
  const turnsOn: string[] = [];
  const turnsOff: string[] = [];
  const nextSteps: LevelNextStep[] = [];

  if (targetId === "colors") {
    turnsOn.push("Simple brands-and-colors list");
    turnsOff.push("Individual spool counts and shelf/slot locations");
    if (curWf.weigh !== "off") turnsOff.push(`Weighing (${WEIGH_LABELS[curWf.weigh]})`);
    if (curWf.qr) turnsOff.push("QR labels");
    if (curWf.nfc) turnsOff.push("NFC chips");
    if (curWf.opened) turnsOff.push("Sealed and opened dates");
    if (curWf.drying) turnsOff.push("Drying reminders");
    if (curWf.desiccant) turnsOff.push("Desiccant reminders");
    return {
      from,
      to,
      isNoop: false,
      turnsOn,
      turnsOff,
      nothingDeleted: NOTHING_DELETED_NOTE,
      nextSteps,
    };
  }

  const nextWf = to.workflow!;
  const effWeigh: WeighMode = wasColors ? "off" : curWf.weigh;
  const effWeighEmpty = wasColors ? false : curWf.weigh_empty;
  const effQr = wasColors ? false : curWf.qr;
  const effNfc = wasColors ? false : curWf.nfc;
  const effOpened = wasColors ? false : curWf.opened;
  const effDrying = wasColors ? false : curWf.drying;
  const effDesiccant = wasColors ? false : curWf.desiccant;

  if (wasColors) {
    turnsOn.push("Individual spools and shelf/slot locations");
    nextSteps.push({
      label: "Review your filaments and spools",
      detail: "Add individual spools and where each one sits.",
      page: "my-filaments",
    });
  }

  if (effWeigh !== nextWf.weigh) {
    if (effWeigh === "off" && nextWf.weigh !== "off") {
      turnsOn.push(`Weighing (${WEIGH_LABELS[nextWf.weigh]})`);
      nextSteps.push({
        label: "Weigh your open spools",
        detail: "Record current weights so grams left starts accurate.",
        page: "edit-spools",
      });
    } else if (effWeigh !== "off" && nextWf.weigh === "off") {
      turnsOff.push(`Weighing (was ${WEIGH_LABELS[effWeigh]})`);
    } else {
      turnsOn.push(`Weighing changed to ${WEIGH_LABELS[nextWf.weigh]} (was ${WEIGH_LABELS[effWeigh]})`);
      if (nextWf.weigh === "every" || nextWf.weigh === "ends") {
        nextSteps.push({
          label: "Weigh your open spools",
          detail: "Check current weights for spools already in use.",
          page: "edit-spools",
        });
      }
    }
  }

  if (effWeighEmpty !== nextWf.weigh_empty) {
    if (nextWf.weigh_empty) turnsOn.push("Weigh empty spool when used up");
    else turnsOff.push("Weigh empty spool when used up");
  }

  if (effQr !== nextWf.qr) {
    if (nextWf.qr) {
      turnsOn.push("QR labels");
      nextSteps.push({
        label: "Print labels",
        detail: "Make QR stickers for your spools, shelves, and printer slots.",
        page: "labels",
      });
    } else {
      turnsOff.push("QR labels");
    }
  }

  if (effNfc !== nextWf.nfc) {
    if (nextWf.nfc) turnsOn.push("NFC chips");
    else turnsOff.push("NFC chips");
  }

  if (effOpened !== nextWf.opened) {
    if (nextWf.opened) turnsOn.push("Sealed and opened dates");
    else turnsOff.push("Sealed and opened dates");
  }

  let dryingOrDesiccantTurnedOn = false;
  if (effDrying !== nextWf.drying) {
    if (nextWf.drying) {
      turnsOn.push("Drying reminders");
      dryingOrDesiccantTurnedOn = true;
    } else {
      turnsOff.push("Drying reminders");
    }
  }

  if (effDesiccant !== nextWf.desiccant) {
    if (nextWf.desiccant) {
      turnsOn.push("Desiccant reminders");
      dryingOrDesiccantTurnedOn = true;
    } else {
      turnsOff.push("Desiccant reminders");
    }
  }

  if (dryingOrDesiccantTurnedOn) {
    nextSteps.push({
      label: "Set drying places",
      detail: "Tell SpoolBook which dry boxes, cabinets, or dryers keep filament dry.",
      page: "places",
    });
  }

  if (!wasColors && curWf.low_pct !== nextWf.low_pct) {
    turnsOn.push(`Running-low mark set to ${nextWf.low_pct}% (was ${curWf.low_pct}%)`);
  }

  return {
    from,
    to,
    isNoop: false,
    turnsOn,
    turnsOff,
    nothingDeleted: NOTHING_DELETED_NOTE,
    nextSteps,
  };
}

/** Builds the updated `settings/stash.json` record for applying a chosen level. */
export function applyLevelToStash(current: StashSettings | null | undefined, targetId: LevelId): StashSettings {
  const def = getLevel(targetId);
  const base: StashSettings = { ...(current ?? {}), id: "stash", inventory: def.inventory };
  if (def.workflow) {
    base.workflow = { ...def.workflow };
    delete base.weigh_steps;
    delete base.low_pct;
  }
  return base;
}

// ---- 4. Gentle suggestion to move up (one line, never a pop-up) ------------

export interface LibraryLevelStats {
  colorCount: number;
  spoolCount: number;
  printerCount: number;
  /** Number of owned filaments/spools in moisture-sensitive families (PETG, TPU, Nylon/PA, PVA, PC, ABS, ASA). */
  moistureSensitiveCount: number;
}

export interface MoveUpSuggestion {
  target: LevelId;
  text: string;
  actionLabel: string;
  dismissLabel: string;
}

const MOISTURE_FAMILIES = new Set(["PETG", "TPU", "PA", "NYLON", "PVA", "PC", "ABS", "ASA", "BVOH", "PEEK"]);

export function isMoistureSensitiveFamily(family?: string | null): boolean {
  if (!family) return false;
  const upper = family.trim().toUpperCase();
  if (MOISTURE_FAMILIES.has(upper)) return true;
  return /^(PA|PETG|TPU|PVA|PC)/.test(upper);
}

/**
 * Returns a gentle one-line suggestion to move up a level on Hub Settings › Library ›
 * How you keep track (never a pop-up). Returns `null` once dismissed in
 * `settings/stash.json` (`level_nudge_dismissed: true`) or when no nudge applies.
 */
export function moveUpSuggestion(
  stash: StashSettings | null | undefined,
  stats: LibraryLevelStats,
): MoveUpSuggestion | null {
  if (stash?.level_nudge_dismissed) return null;

  const detected = detectCurrentLevel(stash);

  if (detected.id === "colors" && stats.colorCount >= 10) {
    return {
      target: "simple",
      text: `You're tracking ${stats.colorCount} colors now. Moving up to Simple lets you count individual spools and print QR labels.`,
      actionLabel: "See Simple…",
      dismissLabel: "Not now",
    };
  }

  if (detected.id === "simple") {
    if (stats.printerCount >= 2) {
      return {
        target: "farm",
        text: `You have ${stats.printerCount} printers in this library. Print farm adds start-and-end weighing and drying reminders.`,
        actionLabel: "See Print farm…",
        dismissLabel: "Not now",
      };
    }
    if (stats.moistureSensitiveCount >= 3) {
      return {
        target: "farm",
        text: `You have ${stats.moistureSensitiveCount} moisture-sensitive filaments. Print farm adds drying and desiccant reminders.`,
        actionLabel: "See Print farm…",
        dismissLabel: "Not now",
      };
    }
  }

  return null;
}
