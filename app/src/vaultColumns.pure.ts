/** Pure helpers for Vault list columns: definitions, layout merging, width clamping, sorting values, and single-pass print stats. */
import type { Artifact, Companion } from "./types.ts";
import { normalizeFileStem, type PrintMatchCandidate } from "./partB.pure.ts";

export const VAULT_COLUMNS_STORAGE_KEY = "spoolbook.vault.columns";
export const VAULT_COLUMNS_SETTING_ID = "vault-columns";

export type VaultColumnKey =
  | "title"
  | "category"
  | "designer"
  | "genre"
  | "scale"
  | "kind"
  | "parts"
  | "added"
  | "ownership"
  | "universe"
  | "tags"
  | "owner"
  | "updated"
  | "files"
  | "total_size"
  | "revisions"
  | "times_printed"
  | "last_printed"
  | "ready_to_print"
  | "source_site"
  | "store";

export interface VaultColumnDef {
  key: VaultColumnKey;
  label: string;
  defaultVisible: boolean;
  required?: boolean;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  align?: "left" | "right";
  printBased?: boolean;
}

export const VAULT_COLUMNS: readonly VaultColumnDef[] = [
  // Current 9 columns (default ON)
  { key: "title", label: "Title", defaultVisible: true, required: true, defaultWidth: 180, minWidth: 140, maxWidth: 640 },
  { key: "category", label: "Category", defaultVisible: true, defaultWidth: 140, minWidth: 90, maxWidth: 420 },
  { key: "designer", label: "Designer", defaultVisible: true, defaultWidth: 90, minWidth: 72, maxWidth: 360 },
  { key: "genre", label: "Genre", defaultVisible: true, defaultWidth: 76, minWidth: 64, maxWidth: 320 },
  { key: "scale", label: "Scale", defaultVisible: true, defaultWidth: 68, minWidth: 56, maxWidth: 260 },
  { key: "kind", label: "Kind", defaultVisible: true, defaultWidth: 60, minWidth: 52, maxWidth: 300 },
  { key: "parts", label: "Parts", defaultVisible: true, defaultWidth: 58, minWidth: 56, maxWidth: 180, align: "right" },
  { key: "added", label: "Added", defaultVisible: true, defaultWidth: 118, minWidth: 88, maxWidth: 240 },
  { key: "ownership", label: "Ownership", defaultVisible: true, defaultWidth: 104, minWidth: 80, maxWidth: 340 },
  // Extra 12 columns (default OFF)
  { key: "universe", label: "Universe", defaultVisible: false, defaultWidth: 132, minWidth: 72, maxWidth: 320 },
  { key: "tags", label: "Tags", defaultVisible: false, defaultWidth: 180, minWidth: 90, maxWidth: 420 },
  { key: "owner", label: "Owner", defaultVisible: false, defaultWidth: 120, minWidth: 72, maxWidth: 300 },
  { key: "updated", label: "Updated", defaultVisible: false, defaultWidth: 132, minWidth: 88, maxWidth: 240 },
  { key: "files", label: "Files", defaultVisible: false, defaultWidth: 72, minWidth: 56, maxWidth: 160, align: "right" },
  { key: "total_size", label: "Total size", defaultVisible: false, defaultWidth: 96, minWidth: 72, maxWidth: 200, align: "right" },
  { key: "revisions", label: "Revisions", defaultVisible: false, defaultWidth: 88, minWidth: 64, maxWidth: 160, align: "right" },
  { key: "times_printed", label: "Times printed", defaultVisible: false, defaultWidth: 112, minWidth: 76, maxWidth: 180, align: "right", printBased: true },
  { key: "last_printed", label: "Last printed", defaultVisible: false, defaultWidth: 132, minWidth: 88, maxWidth: 240, printBased: true },
  { key: "ready_to_print", label: "Ready to print", defaultVisible: false, defaultWidth: 168, minWidth: 96, maxWidth: 420, printBased: true },
  { key: "source_site", label: "Source site", defaultVisible: false, defaultWidth: 136, minWidth: 80, maxWidth: 280 },
  { key: "store", label: "Store", defaultVisible: false, defaultWidth: 128, minWidth: 72, maxWidth: 320 },
] as const;

export const VAULT_COLUMN_MAP: ReadonlyMap<VaultColumnKey, VaultColumnDef> = new Map(
  VAULT_COLUMNS.map((c) => [c.key, c]),
);

const ALL_KEYS: readonly VaultColumnKey[] = VAULT_COLUMNS.map((c) => c.key);
const PRINT_KEYS: ReadonlySet<VaultColumnKey> = new Set(
  VAULT_COLUMNS.filter((c) => c.printBased).map((c) => c.key),
);

export interface VaultColumnPrefs {
  order: VaultColumnKey[];
  visible: VaultColumnKey[];
  widths: Record<VaultColumnKey, number>;
  activeLayoutId: string | null;
}

export interface VaultColumnLayout {
  id: string;
  name: string;
  order: VaultColumnKey[];
  visible: VaultColumnKey[];
  widths: Partial<Record<VaultColumnKey, number>>;
  updated_at?: string;
}

export interface VaultColumnSettings {
  id: typeof VAULT_COLUMNS_SETTING_ID;
  layouts: VaultColumnLayout[];
}

export function defaultColumnWidths(): Record<VaultColumnKey, number> {
  const out = {} as Record<VaultColumnKey, number>;
  for (const col of VAULT_COLUMNS) out[col.key] = col.defaultWidth;
  return out;
}

export function defaultVaultColumnPrefs(): VaultColumnPrefs {
  return {
    order: [...ALL_KEYS],
    visible: VAULT_COLUMNS.filter((c) => c.defaultVisible).map((c) => c.key),
    widths: defaultColumnWidths(),
    activeLayoutId: null,
  };
}

export function isVaultColumnKey(value: unknown): value is VaultColumnKey {
  return typeof value === "string" && VAULT_COLUMN_MAP.has(value as VaultColumnKey);
}

export function clampColumnWidth(key: VaultColumnKey, width: number): number {
  const def = VAULT_COLUMN_MAP.get(key);
  if (!def) return Math.max(60, Math.round(Number.isFinite(width) ? width : 120));
  if (!Number.isFinite(width)) return def.defaultWidth;
  return Math.max(def.minWidth, Math.min(def.maxWidth, Math.round(width)));
}

/** Width on a phone, where columns can't be resized: narrow enough to see more than the title. */
export function phoneColumnWidth(key: VaultColumnKey, width: number): number {
  return Math.min(width, key === "title" ? 150 : 120);
}

/** Clamp a double-click auto-fit width measurement to column bounds. */
export function fitColumnWidth(key: VaultColumnKey, measuredPx: number, paddingPx = 24): number {
  return clampColumnWidth(key, measuredPx + paddingPx);
}

/** Merge saved order/visible/widths against the current column definitions (handling new or removed fields). */
export function normalizeVaultColumnPrefs(raw: unknown): VaultColumnPrefs {
  const base = defaultVaultColumnPrefs();
  if (!raw || typeof raw !== "object") return base;
  const obj = raw as Record<string, unknown>;

  // Order: keep valid known keys once, then append any newly added keys in default order.
  const order: VaultColumnKey[] = [];
  const seenOrder = new Set<VaultColumnKey>();
  if (Array.isArray(obj.order)) {
    for (const item of obj.order) {
      if (isVaultColumnKey(item) && !seenOrder.has(item)) {
        order.push(item);
        seenOrder.add(item);
      }
    }
  }
  for (const key of ALL_KEYS) {
    if (!seenOrder.has(key)) {
      order.push(key);
      seenOrder.add(key);
    }
  }

  // Visible: keep valid known keys, always include required keys (title).
  let visibleSet: Set<VaultColumnKey>;
  if (Array.isArray(obj.visible)) {
    visibleSet = new Set<VaultColumnKey>();
    for (const item of obj.visible) {
      if (isVaultColumnKey(item)) visibleSet.add(item);
    }
  } else {
    visibleSet = new Set(base.visible);
  }
  for (const col of VAULT_COLUMNS) {
    if (col.required) visibleSet.add(col.key);
  }
  const visible = order.filter((k) => visibleSet.has(k));

  // Widths: clamp known keys, default missing/invalid keys.
  const widths = defaultColumnWidths();
  if (obj.widths && typeof obj.widths === "object") {
    const rawW = obj.widths as Record<string, unknown>;
    for (const key of ALL_KEYS) {
      const v = rawW[key];
      if (typeof v === "number" && Number.isFinite(v)) {
        widths[key] = clampColumnWidth(key, v);
      }
    }
  }

  const activeLayoutId =
    typeof obj.activeLayoutId === "string" && obj.activeLayoutId.trim()
      ? obj.activeLayoutId.trim()
      : null;

  return { order, visible, widths, activeLayoutId };
}

export function normalizeVaultColumnLayouts(raw: unknown): VaultColumnLayout[] {
  if (!Array.isArray(raw)) return [];
  const out: VaultColumnLayout[] = [];
  const seenIds = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);
    const merged = normalizeVaultColumnPrefs({
      order: obj.order,
      visible: obj.visible,
      widths: obj.widths,
      activeLayoutId: id,
    });
    const widths: Partial<Record<VaultColumnKey, number>> = {};
    if (obj.widths && typeof obj.widths === "object") {
      const rawW = obj.widths as Record<string, unknown>;
      for (const key of ALL_KEYS) {
        const v = rawW[key];
        if (typeof v === "number" && Number.isFinite(v)) {
          widths[key] = clampColumnWidth(key, v);
        }
      }
    }
    out.push({
      id,
      name,
      order: merged.order,
      visible: merged.visible,
      widths,
      ...(typeof obj.updated_at === "string" && obj.updated_at ? { updated_at: obj.updated_at } : {}),
    });
  }
  return out;
}

export function getVisibleColumnsInOrder(prefs: VaultColumnPrefs): VaultColumnDef[] {
  const vis = new Set(prefs.visible);
  const out: VaultColumnDef[] = [];
  for (const key of prefs.order) {
    const def = VAULT_COLUMN_MAP.get(key);
    if (def && (vis.has(key) || def.required)) out.push(def);
  }
  return out;
}

export function hasPrintBasedColumn(visible: readonly VaultColumnKey[]): boolean {
  return visible.some((k) => PRINT_KEYS.has(k));
}

export function toggleColumnVisible(prefs: VaultColumnPrefs, key: VaultColumnKey): VaultColumnPrefs {
  const def = VAULT_COLUMN_MAP.get(key);
  if (!def || def.required) return prefs;
  const set = new Set(prefs.visible);
  if (set.has(key)) set.delete(key);
  else set.add(key);
  return {
    ...prefs,
    visible: prefs.order.filter((k) => set.has(k) || VAULT_COLUMN_MAP.get(k)?.required),
    activeLayoutId: null,
  };
}

export function reorderColumns(
  order: readonly VaultColumnKey[],
  fromKey: VaultColumnKey,
  toKey: VaultColumnKey,
): VaultColumnKey[] {
  if (fromKey === toKey) return [...order];
  const fromIdx = order.indexOf(fromKey);
  const toIdx = order.indexOf(toKey);
  if (fromIdx === -1 || toIdx === -1) return [...order];
  const next = [...order];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

export function loadVaultColumnPrefs(storage?: Pick<Storage, "getItem"> | null): VaultColumnPrefs {
  try {
    const s = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    const raw = s?.getItem(VAULT_COLUMNS_STORAGE_KEY);
    if (!raw) return defaultVaultColumnPrefs();
    return normalizeVaultColumnPrefs(JSON.parse(raw));
  } catch {
    return defaultVaultColumnPrefs();
  }
}

export function saveVaultColumnPrefs(
  prefs: VaultColumnPrefs,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const s = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    s?.setItem(VAULT_COLUMNS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Storage unavailable or full.
  }
}

// ---- Saved layout CRUD helpers ----

export function layoutSlugId(name: string, existingIds: ReadonlySet<string>): string {
  const base = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36) || "layout";
  if (!existingIds.has(base)) return base;
  let i = 2;
  while (existingIds.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

export function createLayout(
  layouts: readonly VaultColumnLayout[],
  name: string,
  prefs: VaultColumnPrefs,
  nowIso = new Date().toISOString(),
): { layouts: VaultColumnLayout[]; created: VaultColumnLayout } | null {
  const cleanName = name.trim();
  if (!cleanName) return null;
  const ids = new Set(layouts.map((l) => l.id));
  const created: VaultColumnLayout = {
    id: layoutSlugId(cleanName, ids),
    name: cleanName,
    order: [...prefs.order],
    visible: [...prefs.visible],
    widths: { ...prefs.widths },
    updated_at: nowIso,
  };
  return { layouts: [...layouts, created], created };
}

export function renameLayout(
  layouts: readonly VaultColumnLayout[],
  id: string,
  newName: string,
  nowIso = new Date().toISOString(),
): VaultColumnLayout[] {
  const cleanName = newName.trim();
  if (!cleanName) return [...layouts];
  return layouts.map((l) => (l.id === id ? { ...l, name: cleanName, updated_at: nowIso } : l));
}

export function deleteLayout(
  layouts: readonly VaultColumnLayout[],
  id: string,
): VaultColumnLayout[] {
  return layouts.filter((l) => l.id !== id);
}

export function applyLayout(layout: VaultColumnLayout): VaultColumnPrefs {
  return normalizeVaultColumnPrefs({
    order: layout.order,
    visible: layout.visible,
    widths: layout.widths,
    activeLayoutId: layout.id,
  });
}

// ---- Extra column value helpers ----

export function filesCountOf(a: Pick<Artifact, "files">): number {
  return a.files?.length ?? 0;
}

export function totalSizeOf(a: Pick<Artifact, "files">): number {
  let sum = 0;
  for (const f of a.files ?? []) {
    if (typeof f.size === "number" && Number.isFinite(f.size) && f.size > 0) sum += f.size;
  }
  return sum;
}

export function revisionsCountOf(a: Pick<Artifact, "revisions">): number {
  return a.revisions?.length ?? 0;
}

export function formatBytesShort(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${Math.round(n)} B`;
}

export function sourceSiteOf(url?: string | null): string {
  const raw = (url ?? "").trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw.includes("://") ? raw : `https://${raw}`);
    return parsed.hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}

export function readyPrintersOf(
  a: Pick<Artifact, "files">,
  companions: readonly Pick<Companion, "id" | "nickname" | "model">[],
): string[] {
  const byId = new Map<string, string>();
  for (const c of companions) {
    byId.set(c.id, c.nickname || c.model || c.id);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of a.files ?? []) {
    if (f.role !== "sliced") continue;
    const pid = f.sliced?.printer?.trim();
    if (!pid) continue;
    const label = byId.get(pid) ?? pid;
    if (!seen.has(label)) {
      seen.add(label);
      out.push(label);
    }
  }
  out.sort((x, y) => x.localeCompare(y, undefined, { sensitivity: "base", numeric: true }));
  return out;
}

export interface ModelPrintStats {
  count: number;
  lastAt: string | null;
}

export interface PrintStatsInput extends PrintMatchCandidate {
  start?: string | null;
  end?: string | null;
}

/**
 * Compute Times printed and Last printed for all models in a single pass over
 * prints (indexed by model_id and normalized filename stem). Never runs one
 * query per row.
 */
export function computePrintStatsByModel(
  prints: readonly PrintStatsInput[],
  artifacts: readonly Pick<Artifact, "id" | "title" | "folder" | "source" | "files" | "revisions">[],
): Map<string, ModelPrintStats> {
  const stats = new Map<string, ModelPrintStats>();
  if (prints.length === 0 || artifacts.length === 0) return stats;

  const byModelId = new Set<string>();
  const stemToModels = new Map<string, string[]>();

  const registerStem = (modelId: string, raw?: string | null) => {
    const stem = normalizeFileStem(raw);
    if (stem.length < 2) return;
    const list = stemToModels.get(stem);
    if (!list) {
      stemToModels.set(stem, [modelId]);
    } else if (!list.includes(modelId)) {
      list.push(modelId);
    }
  };

  for (const a of artifacts) {
    byModelId.add(a.id);
    registerStem(a.id, a.source?.original_name);
    registerStem(a.id, a.folder);
    registerStem(a.id, a.title);
    for (const f of a.files ?? []) registerStem(a.id, f.path);
    for (const r of a.revisions ?? []) registerStem(a.id, r.file);
  }

  const bump = (modelId: string, at: string | null) => {
    const cur = stats.get(modelId);
    if (!cur) {
      stats.set(modelId, { count: 1, lastAt: at });
    } else {
      cur.count += 1;
      if (at && (!cur.lastAt || at > cur.lastAt)) cur.lastAt = at;
    }
  };

  for (const p of prints) {
    const matched = new Set<string>();
    if (p.model_id && byModelId.has(p.model_id)) {
      matched.add(p.model_id);
    }
    const jobObj = p.job && typeof p.job === "object" ? p.job : null;
    const jobStr = typeof p.job === "string" ? p.job : null;
    const candidates = [jobObj?.name, jobObj?.file, jobStr, p.file, p.name];
    for (const c of candidates) {
      const stem = normalizeFileStem(c);
      if (!stem) continue;
      const list = stemToModels.get(stem);
      if (!list) continue;
      for (const id of list) matched.add(id);
    }
    if (matched.size === 0) continue;
    const at = (p.end || p.start || "")?.trim() || null;
    for (const id of matched) bump(id, at);
  }

  return stats;
}
