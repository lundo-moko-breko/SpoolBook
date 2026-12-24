// What the single-printer monitor shows, and in what order: per device.
// Which boxes are folded: per device and per printer.
import { useEffect, useState } from "react";

export type SectionId = "job" | "watch" | "enclosure" | "panels" | "chart" | "feeders" | "fans" | "recent";

export const SECTIONS: { id: SectionId; label: string; hint: string }[] = [
  { id: "job", label: "Print", hint: "Status and progress, the file, time left, layers and grams" },
  { id: "watch", label: "Camera watch", hint: "Failed-print watching: what it saw on its last look, how sure it is, Check now and the watch area" },
  { id: "enclosure", label: "Enclosure tips", hint: "On enclosed printers: keep it shut or let it breathe, for what's printing" },
  { id: "panels", label: "Temperatures", hint: "Nozzle, bed and chamber, with history lines" },
  { id: "chart", label: "Temperature chart", hint: "All temperatures on one chart, up to the last hour" },
  { id: "feeders", label: "Filament", hint: "The nozzle and the feeders (ACE, AMS, spool holder) with lines showing what feeds it, plus temperature, humidity and dryer" },
  { id: "fans", label: "Fans", hint: "Fan speeds, and setting them where the printer allows it" },
  { id: "recent", label: "Recent prints", hint: "The printer's own history" },
];

export interface MonitorLayout {
  order: SectionId[];
  hidden: SectionId[];
  /** History lines under the panels. */
  lines: boolean;
}

const KEY = "spoolbook.monitor.layout";
const DEFAULT: MonitorLayout = { order: SECTIONS.map((s) => s.id), hidden: [], lines: true };

export function readLayout(): MonitorLayout {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<MonitorLayout> | null;
    if (!o) return DEFAULT;
    const known = new Set(SECTIONS.map((s) => s.id));
    const order = (o.order ?? []).filter((x) => known.has(x));
    for (const s of SECTIONS) if (!order.includes(s.id)) order.push(s.id);
    return { order, hidden: (o.hidden ?? []).filter((x) => known.has(x)), lines: o.lines ?? true };
  } catch {
    return DEFAULT;
  }
}

const listeners = new Set<() => void>();
export function saveLayout(l: MonitorLayout) {
  try {
    localStorage.setItem(KEY, JSON.stringify(l));
  } catch {
    /* private window: this session only */
  }
  listeners.forEach((f) => f());
}

export function useLayout(): [MonitorLayout, (l: MonitorLayout) => void] {
  const [l, setL] = useState(readLayout);
  useEffect(() => {
    const f = () => setL(readLayout());
    listeners.add(f);
    return () => void listeners.delete(f);
  }, []);
  return [l, saveLayout];
}

/** Phone-sized: the compact layout, with more boxes folded to start with. */
export const isCompact = () => typeof window !== "undefined" && window.matchMedia("(max-width: 599px)").matches;

/** Reactive compact check that updates on rotation and window resize. */
export function useCompact(): boolean {
  const q = "(max-width: 599px)";
  const [c, setC] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const m = window.matchMedia(q);
    const f = () => setC(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return c;
}

/** Folded to start with, until the person opens or folds a box. */
const FOLDED_COMPACT: string[] = ["chart", "fans", "recent"];
const FOLDED_DESKTOP: string[] = ["chart"];

const foldKey = (printer: string) => `spoolbook.monitor.fold.${printer}`;

/** Whether a box is open, remembered per printer on this device. Box ids can be sections or feeders ("feeder:ACE 2"). */
export function useFold(printer: string): [(box: string) => boolean, (box: string, open: boolean) => void] {
  const read = () => {
    try {
      return JSON.parse(localStorage.getItem(foldKey(printer)) ?? "{}") as Record<string, boolean>;
    } catch {
      return {};
    }
  };
  const [m, setM] = useState<Record<string, boolean>>(read);
  useEffect(() => setM(read()), [printer]);
  const compact = useCompact();
  const isOpen = (box: string) => m[box] ?? !(compact ? FOLDED_COMPACT : FOLDED_DESKTOP).includes(box);
  const set = (box: string, open: boolean) => {
    const next = { ...m, [box]: open };
    setM(next);
    try {
      localStorage.setItem(foldKey(printer), JSON.stringify(next));
    } catch {
      /* this session only */
    }
  };
  return [isOpen, set];
}

/** The monitor shows the camera and the boxes side by side (600 px and up: tablets and open folding phones too). */
export function useWide(): boolean {
  const q = "(min-width: 600px)";
  const [w, setW] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const f = () => setW(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return w;
}
