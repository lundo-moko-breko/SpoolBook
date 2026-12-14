import { useEffect, useState } from "react";

/**
 * The status overlay on printer cameras (the multiviewer and the full-screen
 * camera): what it shows and how it looks. Kept per device, so a phone, a
 * laptop and a wall screen can each have their own.
 */
export type OverlayStyle = "full" | "minimal" | "off";
export type OverlayItem = "status" | "file" | "progress" | "times" | "temps" | "filaments" | "warnings";

export const OVERLAY_ITEMS: { id: OverlayItem; label: string; hint: string }[] = [
  { id: "status", label: "Printer and status", hint: "Name, Printing / Paused / Error, and how SpoolBook reaches it" },
  { id: "file", label: "What's printing", hint: "The file name" },
  { id: "progress", label: "Progress bar", hint: "With the percent done" },
  { id: "times", label: "Layer and times", hint: "Layer x of y, time left and when it finishes" },
  { id: "temps", label: "Temperatures", hint: "Nozzle, bed and chamber, with targets" },
  { id: "filaments", label: "Filament slots", hint: "Each slot's color and material, the SpoolBook spool and grams left; the one printing is marked" },
  { id: "warnings", label: "Warnings", hint: "Errors, a spool running low, a slot that doesn't match SpoolBook" },
];

export interface OverlayPrefs {
  /** The multiviewer's tiles. */
  wall: OverlayStyle;
  /** One printer's camera, full screen. */
  camera: OverlayStyle;
  /** What Full shows. Minimal is always the name, status and progress bar. */
  items: Record<OverlayItem, boolean>;
  /** Where the details sit: the top and bottom edges, or all along the bottom. */
  position: "edges" | "bottom";
  size: "small" | "normal" | "large";
  /** Background darkness, 20 to 90 (%). */
  opacity: number;
  /** Fade it out until the pointer is over the picture (a tap shows it on a phone). */
  autohide: boolean;
  /** A tile's own choice, by printer id. */
  tiles: Record<string, OverlayStyle>;
}

export const OVERLAY_DEFAULTS: OverlayPrefs = {
  wall: "full",
  camera: "minimal",
  items: { status: true, file: true, progress: true, times: true, temps: true, filaments: true, warnings: true },
  position: "edges",
  size: "normal",
  opacity: 55,
  autohide: false,
  tiles: {},
};

/** Ready-made looks; change any part afterwards. */
export const OVERLAY_PRESETS: { id: string; label: string; set: Partial<OverlayPrefs> }[] = [
  { id: "full", label: "Everything", set: { wall: "full", camera: "full", items: OVERLAY_DEFAULTS.items, position: "edges", size: "normal", opacity: 55, autohide: false } },
  { id: "wall", label: "Wall screen", set: { wall: "full", camera: "full", items: { ...OVERLAY_DEFAULTS.items, temps: false }, position: "edges", size: "large", opacity: 65, autohide: false } },
  { id: "quiet", label: "Mostly picture", set: { wall: "minimal", camera: "minimal", position: "bottom", size: "small", opacity: 40, autohide: true } },
];

const KEY = "spoolbook.device.overlay";
const listeners = new Set<() => void>();

export function overlayPrefs(): OverlayPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<OverlayPrefs>;
    return { ...OVERLAY_DEFAULTS, ...v, items: { ...OVERLAY_DEFAULTS.items, ...(v.items ?? {}) }, tiles: v.tiles ?? {} };
  } catch {
    return OVERLAY_DEFAULTS;
  }
}

export function saveOverlayPrefs(patch: Partial<OverlayPrefs>) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...overlayPrefs(), ...patch }));
  } catch {
    /* private mode: kept for this visit only */
  }
  listeners.forEach((f) => f());
}

export function useOverlayPrefs(): OverlayPrefs {
  const [v, setV] = useState(overlayPrefs);
  useEffect(() => {
    const f = () => setV(overlayPrefs());
    listeners.add(f);
    return () => void listeners.delete(f);
  }, []);
  return v;
}

export const nextStyle = (s: OverlayStyle): OverlayStyle => (s === "full" ? "minimal" : s === "minimal" ? "off" : "full");
export const STYLE_LABEL: Record<OverlayStyle, string> = { full: "Full", minimal: "Minimal", off: "Off" };
