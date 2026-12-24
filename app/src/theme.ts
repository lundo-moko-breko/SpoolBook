// Appearance (spec §1a): a mode (system, light, dark) and a theme. Themes are
// sets of color tokens in styles.css under [data-theme=...]; a theme can
// fix the mode (Necromancer is always dark, Holy Cleric always light).
// Kept on this computer, not in the library.
import { useEffect, useState } from "react";

export type Mode = "system" | "light" | "dark";
export interface ThemeInfo {
  id: string;
  name: string;
  blurb: string;
  /** A theme that only comes in one mode. */
  only?: "light" | "dark";
  /** Swatches for the picker: background, panel, accent. */
  swatch: [string, string, string];
}

export const THEMES: ThemeInfo[] = [
  { id: "arcane", name: "Arcane", blurb: "SpoolBook's own violet ink and parchment", swatch: ["#f6f3ec", "#fffdf8", "#5b3fa8"] },
  { id: "fire", name: "Fire Mage", blurb: "Embers, reds and warm ash", swatch: ["#faf1ea", "#fffaf6", "#b8321f"] },
  { id: "water", name: "Water Summoner", blurb: "Deep blues and sea glass", swatch: ["#eef4f8", "#fbfdff", "#1f6fb8"] },
  { id: "necro", name: "Necromancer", blurb: "Grave-dark, with a ghoulish green glow", only: "dark", swatch: ["#0d100d", "#151a15", "#7cf06a"] },
  { id: "cleric", name: "Holy Cleric", blurb: "Bright, gold-lit and heavenly", only: "light", swatch: ["#fbf8ef", "#fffef9", "#b8912a"] },
];

export interface Appearance {
  mode: Mode;
  theme: string;
}
const KEY = "spoolbook.appearance";
const DEFAULT: Appearance = { mode: "system", theme: "arcane" };

/** A saved appearance, with anything unknown replaced by the default. */
export function cleanAppearance(v: unknown): Appearance {
  const a = (v && typeof v === "object" ? v : {}) as Partial<Appearance>;
  return {
    mode: a.mode && ["system", "light", "dark"].includes(a.mode) ? a.mode : DEFAULT.mode,
    theme: THEMES.some((t) => t.id === a.theme) ? a.theme! : DEFAULT.theme,
  };
}

export function loadAppearance(): Appearance {
  try {
    return cleanAppearance(JSON.parse(localStorage.getItem(KEY) ?? "{}"));
  } catch {
    return DEFAULT;
  }
}

let current: Appearance = DEFAULT;
const systemDark = typeof window !== "undefined" ? window.matchMedia?.("(prefers-color-scheme: dark)") : undefined;
systemDark?.addEventListener?.("change", () => applyAppearance(current));

/** The light or dark that's actually showing. */
export function schemeOf(a: Appearance): "light" | "dark" {
  const t = THEMES.find((x) => x.id === a.theme);
  const mode = t?.only ?? a.mode;
  return mode === "system" ? (systemDark?.matches ? "dark" : "light") : mode;
}

/** Sets data-theme and data-scheme on <html>, which styles.css reads. */
export function applyAppearance(a: Appearance) {
  current = a;
  const root = document.documentElement;
  root.dataset.theme = a.theme;
  root.dataset.scheme = schemeOf(a);
}

const listeners = new Set<(a: Appearance) => void>();
export function setAppearance(a: Appearance) {
  try {
    localStorage.setItem(KEY, JSON.stringify(a));
  } catch {
    /* not remembered in a private window */
  }
  applyAppearance(a);
  for (const l of listeners) l(a);
}

export function useAppearance(): [Appearance, (a: Appearance) => void] {
  const [a, setA] = useState(loadAppearance);
  useEffect(() => {
    listeners.add(setA);
    return () => void listeners.delete(setA);
  }, []);
  return [a, setAppearance];
}

// ---- sidebar preferences (also per computer) ----------------------------

function loadSet(key: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) ?? "[]"));
  } catch {
    return new Set();
  }
}
function saveSet(key: string, s: Set<string>) {
  try {
    localStorage.setItem(key, JSON.stringify([...s]));
  } catch {
    /* not remembered */
  }
}

const navListeners = new Set<() => void>();
const ORDER_KEY = "spoolbook.nav.order";
function loadOrder(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(ORDER_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
/** Collapsed sidebar sections and hidden sidebar items. */
export function useNavPrefs() {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    navListeners.add(f);
    return () => void navListeners.delete(f);
  }, []);
  const collapsed = loadSet("spoolbook.nav.collapsed");
  const hidden = loadSet("spoolbook.nav.hidden");
  const toggle = (key: string, set: Set<string>, id: string) => {
    if (set.has(id)) set.delete(id);
    else set.add(id);
    saveSet(key, set);
    for (const l of navListeners) l();
  };
  const order = loadOrder();
  const saveOrder = (ids: string[] | null) => {
    try {
      if (ids) localStorage.setItem(ORDER_KEY, JSON.stringify(ids));
      else localStorage.removeItem(ORDER_KEY);
    } catch {
      /* not remembered */
    }
    for (const l of navListeners) l();
  };
  /** A section's items in your order on this device; ones you haven't moved keep their place. */
  const sorted = <T extends { id: string }>(items: T[]): T[] => {
    const at = (id: string) => {
      const i = order.indexOf(id);
      return i < 0 ? Number.MAX_SAFE_INTEGER : i;
    };
    if (!order.length) return items;
    return items.map((x, i) => ({ x, i })).sort((a, b) => at(a.x.id) - at(b.x.id) || a.i - b.i).map(({ x }) => x);
  };
  return {
    collapsed,
    hidden,
    toggleSection: (id: string) => toggle("spoolbook.nav.collapsed", collapsed, id),
    toggleItem: (id: string) => toggle("spoolbook.nav.hidden", hidden, id),
    sorted,
    /** Moves an item up (-1) or down (1) within its section. */
    move: (items: { id: string }[], id: string, by: -1 | 1) => {
      const list = sorted(items).map((x) => x.id);
      const i = list.indexOf(id);
      const j = i + by;
      if (i < 0 || j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      saveOrder([...order.filter((x) => !list.includes(x)), ...list]);
    },
    customOrder: order.length > 0,
    resetOrder: () => saveOrder(null),
  };
}
