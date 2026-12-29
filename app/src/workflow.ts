import { useEffect, useState } from "react";
import type { StashSettings } from "./types";

/**
 * Workflow preferences (spec §6e "Workflow preferences"): what this library
 * tracks (shared by every device) and how this device behaves. Turning a
 * feature off hides it everywhere; it never deletes data.
 */
export type WeighMode = "off" | "manual" | "ends" | "every";

export interface LibraryWorkflow {
  /** off: no weighing anywhere; manual: a Weigh button, never asked; ends: asked when opened and used up; every: also when unloaded or put away. */
  weigh: WeighMode;
  /** Ask for the empty spool's weight when one is used up. */
  weigh_empty: boolean;
  qr: boolean;
  nfc: boolean;
  drying: boolean;
  desiccant: boolean;
  /** Track sealed vs opened and the opened date. */
  opened: boolean;
  /** Smart Scan: at or under this share of a full spool counts as low. */
  low_pct: number;
}

export const LIBRARY_DEFAULTS: LibraryWorkflow = { weigh: "manual", weigh_empty: true, qr: true, nfc: true, drying: true, desiccant: true, opened: true, low_pct: 15 };

/** Starting points that set everything at once; tweak from there. */
export const PRESETS: { id: string; label: string; text: string; set: LibraryWorkflow }[] = [
  { id: "simple", label: "Simple", text: "QR labels, where things are, no weighing or drying.", set: { ...LIBRARY_DEFAULTS, weigh: "off", weigh_empty: false, nfc: false, drying: false, desiccant: false, opened: false } },
  { id: "tinkerer", label: "Tinkerer", text: "Everything on: weigh at every change, drying, desiccant, NFC.", set: { ...LIBRARY_DEFAULTS, weigh: "every" } },
  { id: "farm", label: "Print farm", text: "Weigh at start and end, drying and desiccant, a higher low mark.", set: { ...LIBRARY_DEFAULTS, weigh: "ends", low_pct: 20 } },
];

/** The library's preferences, with defaults filled in (and the older weigh_steps switch honored). */
export function libraryWorkflow(s?: StashSettings): LibraryWorkflow {
  const w = (s?.workflow ?? {}) as Partial<LibraryWorkflow>;
  const legacyWeigh: WeighMode | undefined = s?.weigh_steps === undefined ? undefined : s.weigh_steps ? "every" : "manual";
  const low = Number(w.low_pct ?? s?.low_pct);
  return {
    ...LIBRARY_DEFAULTS,
    ...w,
    weigh: w.weigh ?? legacyWeigh ?? LIBRARY_DEFAULTS.weigh,
    low_pct: Number.isFinite(low) && low > 0 && low < 100 ? low : LIBRARY_DEFAULTS.low_pct,
  };
}

/** Whether to ask for a weight at this step. */
export function asksWeight(wf: LibraryWorkflow, step: "opened" | "stored" | "used_up"): boolean {
  if (wf.weigh === "every") return true;
  if (wf.weigh === "ends") return step !== "stored";
  return false;
}

// ---- this device ---------------------------------------------------------

export interface DeviceWorkflow {
  /** After a scan, suggest the likeliest next steps (Smart Scan). Off: the plain look-up. */
  smart: boolean;
  /** Seconds a scanned place stays "where the next spool goes". 0 = off. */
  chain_s: number;
  /** Beep (and buzz) on a read. */
  sound: boolean;
  /** Trusted scan: go straight on after a read, without the frozen "is this right?" check. */
  trusted: boolean;
  /** Phones: open on Home or straight on Scan. */
  start: "home" | "scan";
  /** Before 0.5.0; now a library setting (finishedRule.pure.ts). Still used with an older Hub, and carried over once. Minutes a printer shows "Finished" or "Cancelled" before it counts as idle again. 0 = until the next print. */
  finished_min: number;
  /** Template pickers also list templates that don't fit the sheet, greyed out. */
  unfit_templates: boolean;
}

export const DEVICE_DEFAULTS: DeviceWorkflow = { smart: true, chain_s: 60, sound: true, trusted: false, start: "home", finished_min: 30, unfit_templates: false };
const KEY = "spoolbook.device.workflow";
const listeners = new Set<() => void>();

export function deviceWorkflow(): DeviceWorkflow {
  try {
    return { ...DEVICE_DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<DeviceWorkflow>) };
  } catch {
    return DEVICE_DEFAULTS;
  }
}

export function saveDeviceWorkflow(patch: Partial<DeviceWorkflow>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...deviceWorkflow(), ...patch }));
  } catch {
    /* private mode: kept for this visit only */
  }
  listeners.forEach((f) => f());
}

export function useDeviceWorkflow(): DeviceWorkflow {
  const [v, setV] = useState(deviceWorkflow);
  useEffect(() => {
    const f = () => setV(deviceWorkflow());
    listeners.add(f);
    return () => void listeners.delete(f);
  }, []);
  return v;
}
