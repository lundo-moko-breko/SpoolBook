/** What the Plug-ins page shows, and the words for it (spec §6h). */

export type PluginState = "off" | "needs_setup" | "running" | "ready" | "problem";
export type PluginSource = "list" | "file";

export interface PluginSetting {
  key: string;
  label: string;
  type: "text" | "password" | "number" | "switch" | "choice" | "url";
  help?: string;
  /** The tab it's on. All settings have one, or none has. */
  tab?: string;
  /** Settings with the same one stand together under this heading. */
  group?: string;
  placeholder?: string;
  default?: unknown;
  required?: boolean;
  min?: number;
  max?: number;
  choices?: { value: string; label: string }[];
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  summary: string;
  author: { name: string; url?: string };
  license: string;
  homepage?: string;
  every_minutes?: number;
  actions?: { id: string; label: string }[];
  settings?: PluginSetting[];
}

/** One thing a plug-in wants, and whether it may. */
export interface PluginWant {
  key: string;
  kind: "read" | "change" | "connect";
  words: string;
  why: string;
  allowed: boolean;
  count: number;
  last: string | null;
}

/** A plug-in that could be installed. */
export interface PluginOffer {
  manifest: PluginManifest;
  icon: string | null;
  readme: string;
  source: PluginSource;
  sha256: string;
  wants: PluginWant[];
  filaments: number;
  enchantments: number;
  installed: string | null;
  new_wants: string[];
  withdrawn: string | null;
}

/** An installed plug-in. Passwords are never here, only whether one is saved. */
export interface PluginView {
  manifest: PluginManifest;
  icon: string | null;
  readme: string;
  source: PluginSource;
  on: boolean;
  state: PluginState;
  problem: string | null;
  filaments: number;
  enchantments: number;
  wants: PluginWant[];
  values: Record<string, unknown>;
  log: { at: string; text: string; problem: boolean }[];
  update: PluginOffer | null;
  withdrawn: string | null;
}

export const WANT_GROUPS: { kind: PluginWant["kind"]; label: string }[] = [
  { kind: "read", label: "See" },
  { kind: "change", label: "Change" },
  { kind: "connect", label: "Connect to" },
];

export function stateWords(p: Pick<PluginView, "state" | "withdrawn">): string {
  if (p.withdrawn) return "Withdrawn";
  return { off: "Off", needs_setup: "Needs setup", running: "Running", ready: "On", problem: "Problem" }[p.state];
}

/** What a pack adds, in words; empty when it adds nothing. */
export function addsWords(p: { filaments: number; enchantments: number }): string {
  const some = [[p.filaments, "filament"], [p.enchantments, "Enchantment"]].filter(([n]) => n).map(([n, w]) => `${n} ${w}${n === 1 ? "" : "s"}`);
  return some.length ? `Adds ${some.join(" and ")}` : "";
}

/** Everything a plug-in wants at first, except what the person already refused in the version they have. */
export function startAllowed(o: PluginOffer, have?: PluginView): Record<string, boolean> {
  const before = new Map(have?.wants.map((w) => [w.key, w.allowed]));
  return Object.fromEntries(o.wants.map((w) => [w.key, before.get(w.key) ?? true]));
}

/** An update that wants nothing new can go ahead without asking again. */
export function needsAsking(o: PluginOffer): boolean {
  return !o.installed || o.source === "file" || o.new_wants.length > 0;
}

export function searchOffers(offers: PluginOffer[], query: string): PluginOffer[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return offers.filter((o) => {
    const text = `${o.manifest.name} ${o.manifest.summary} ${o.manifest.author.name}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** What the form holds, by key: text for everything typed, so a half-typed number can stay. */
export type Draft = Record<string, string | boolean>;

export function draftOf(p: Pick<PluginView, "manifest" | "values">): Draft {
  return Object.fromEntries(
    (p.manifest.settings ?? []).map((s) => {
      const v = p.values[s.key];
      if (s.type === "switch") return [s.key, v === true];
      return [s.key, s.type === "password" || v == null ? "" : String(v)];
    }),
  );
}

/** Only what changed. A password left empty stays as it is. */
export function changedValues(p: Pick<PluginView, "manifest" | "values">, d: Draft): Record<string, unknown> {
  const was = draftOf(p);
  const out: Record<string, unknown> = {};
  for (const s of p.manifest.settings ?? []) {
    const v = d[s.key];
    if (v === was[s.key]) continue;
    out[s.key] = s.type === "number" && typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  }
  return out;
}

/** The settings by tab, in the order the maker wrote them. One without a name when there are no tabs. */
export const settingTabs = (settings: PluginSetting[]) => sorted(settings, (s) => s.tab ?? "");

/** One tab's settings by group, those without one first. */
export const settingGroups = (settings: PluginSetting[]) => sorted(settings, (s) => s.group ?? "").sort((a, b) => Number(!!a.name) - Number(!!b.name));

function sorted(settings: PluginSetting[], by: (s: PluginSetting) => string): { name: string; settings: PluginSetting[] }[] {
  const all = new Map<string, PluginSetting[]>();
  for (const s of settings) all.set(by(s), [...(all.get(by(s)) ?? []), s]);
  return [...all].map(([name, list]) => ({ name, settings: list }));
}

/** Needed settings that are still empty: the plug-in doesn't run without them. */
export function missingSettings(p: Pick<PluginView, "manifest" | "values">): PluginSetting[] {
  return (p.manifest.settings ?? []).filter((s) => s.required && (p.values[s.key] == null || p.values[s.key] === ""));
}
