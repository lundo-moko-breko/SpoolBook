import type { Artifact } from "./types";

/** The side panel's two tabs. */
export type VaultSideTab = "folders" | "tools";

/** What counts as recently added: the newest N models, or everything added in the last N days. */
export const RECENT_ADDED_CHOICES = [
  { id: "n20", label: "The newest 20", count: 20 },
  { id: "n50", label: "The newest 50", count: 50 },
  { id: "d7", label: "The last 7 days", days: 7 },
  { id: "d30", label: "The last 30 days", days: 30 },
  { id: "d90", label: "The last 90 days", days: 90 },
] as const satisfies readonly { id: string; label: string; count?: number; days?: number }[];
export type RecentAddedChoice = (typeof RECENT_ADDED_CHOICES)[number]["id"];

export const RECENT_EDITED_CHOICES = [10, 20, 50, 100] as const;

/** How this device shows the Vault. */
export interface VaultViewPrefs {
  tab: VaultSideTab;
  added: RecentAddedChoice;
  edited: number;
}

export const VAULT_VIEW_PREFS_KEY = "spoolbook.vault.viewPrefs";
export const DEFAULT_VAULT_VIEW_PREFS: VaultViewPrefs = { tab: "folders", added: "n20", edited: 20 };

export function loadVaultViewPrefs(storage?: Pick<Storage, "getItem"> | null): VaultViewPrefs {
  const d = DEFAULT_VAULT_VIEW_PREFS;
  try {
    const p = JSON.parse(storage?.getItem(VAULT_VIEW_PREFS_KEY) ?? "null") as Partial<VaultViewPrefs> | null;
    return {
      tab: p?.tab === "tools" ? "tools" : d.tab,
      added: RECENT_ADDED_CHOICES.find((c) => c.id === p?.added)?.id ?? d.added,
      edited: RECENT_EDITED_CHOICES.find((n) => n === p?.edited) ?? d.edited,
    };
  } catch {
    return { ...d };
  }
}

export function saveVaultViewPrefs(prefs: VaultViewPrefs, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    storage?.setItem(VAULT_VIEW_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage unavailable.
  }
}

/** The models Recently added shows. */
export function recentlyAddedFor(models: Artifact[], choice: RecentAddedChoice, now = Date.now()): Set<string> {
  const rule: { count?: number; days?: number } = RECENT_ADDED_CHOICES.find((c) => c.id === choice) ?? RECENT_ADDED_CHOICES[0];
  const dated = models.map((m) => ({ m, at: Date.parse(m.created_at ?? "") || 0 }));
  if (rule.days) {
    const from = now - rule.days * 86_400_000;
    return new Set(dated.filter((x) => x.at >= from).map((x) => x.m.id));
  }
  dated.sort((a, b) => b.at - a.at || (a.m.title ?? "").localeCompare(b.m.title ?? ""));
  return new Set(dated.slice(0, rule.count).map((x) => x.m.id));
}

/** What Fit to a printer starts from: the model's kept project, else its parts. Null with neither. */
export function fitStartOf(a: Artifact): { from: string } | { parts: string[] } | null {
  const base = a.files.find((f) => f.role === "base");
  if (base) return { from: base.path };
  const parts = (a.parts ?? []).map((p) => p.path).filter((p) => /\.(stl|obj|3mf|step|stp)$/i.test(p));
  return parts.length ? { parts } : null;
}
