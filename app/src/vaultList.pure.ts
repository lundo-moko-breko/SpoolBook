/** Pure helpers for Vault list view sorting and per-device view/tree preferences. */
import type { Artifact } from "./types.ts";
import {
  filesCountOf,
  revisionsCountOf,
  sourceSiteOf,
  totalSizeOf,
  type ModelPrintStats,
  type VaultColumnKey,
} from "./vaultColumns.pure.ts";

export const VAULT_VIEW_STORAGE_KEY = "spoolbook.vault.viewMode";
export const VAULT_MODEL_TREE_OPEN_KEY = "spoolbook.vault.modelTreeOpen";

export type VaultViewMode = "grid" | "list";

export type VaultListSortKey = VaultColumnKey;

export type SortDir = "asc" | "desc";

export interface VaultListSort {
  key: VaultListSortKey;
  dir: SortDir;
}

export interface VaultListSortExtra {
  printStats?: ReadonlyMap<string, ModelPrintStats>;
  readyPrinters?: (a: Artifact) => string;
  tagLabel?: (t: string) => string;
}

export const DEFAULT_VAULT_LIST_SORT: VaultListSort = {
  key: "added",
  dir: "desc",
};

const DESC_FIRST_KEYS: ReadonlySet<VaultListSortKey> = new Set([
  "added",
  "updated",
  "parts",
  "files",
  "total_size",
  "revisions",
  "times_printed",
  "last_printed",
]);

export function toggleVaultListSort(current: VaultListSort, key: VaultListSortKey): VaultListSort {
  if (current.key === key) {
    return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  }
  const defaultDir: SortDir = DESC_FIRST_KEYS.has(key) ? "desc" : "asc";
  return { key, dir: defaultDir };
}

export function ownershipDisplay(a: Pick<Artifact, "ownership" | "owner">): string {
  const raw = (a.ownership ?? "").trim();
  const lower = raw.toLowerCase();
  const owner = (a.owner ?? "").trim();
  if (!raw || lower === "personal") return "Personal";
  if (lower === "for-sale" || lower === "for_sale") {
    return owner ? `For sale · ${owner}` : "For sale";
  }
  if (lower === "client-owned" || lower === "client" || lower === "client_owned") {
    return owner ? `Client-owned · ${owner}` : "Client-owned";
  }
  return raw;
}

export function partsCountOf(a: Pick<Artifact, "parts">): number {
  return a.parts?.length ?? 0;
}

function compareText(a: string, b: string, dir: SortDir): number {
  const at = a.trim();
  const bt = b.trim();
  // Always keep empty values at the bottom regardless of sort direction.
  if (!at && !bt) return 0;
  if (!at) return 1;
  if (!bt) return -1;
  const cmp = at.localeCompare(bt, undefined, { sensitivity: "base", numeric: true });
  return dir === "asc" ? cmp : -cmp;
}

function compareNumber(a: number, b: number, dir: SortDir): number {
  if (a === b) return 0;
  return dir === "asc" ? a - b : b - a;
}

export function sortVaultList<T extends { record: Artifact }>(
  items: readonly T[],
  sort: VaultListSort,
  categoryLabel: (a: Artifact) => string,
  extra?: VaultListSortExtra,
): T[] {
  const out = [...items];
  const tagLabel = extra?.tagLabel ?? ((t: string) => t);
  out.sort((left, right) => {
    const a = left.record;
    const b = right.record;
    let cmp = 0;
    switch (sort.key) {
      case "title":
        cmp = compareText(a.title, b.title, sort.dir);
        break;
      case "category":
        cmp = compareText(categoryLabel(a), categoryLabel(b), sort.dir);
        break;
      case "designer":
        cmp = compareText(a.source?.designer ?? "", b.source?.designer ?? "", sort.dir);
        break;
      case "genre":
        cmp = compareText(a.genre ?? "", b.genre ?? "", sort.dir);
        break;
      case "scale":
        cmp = compareText(a.scale ?? "", b.scale ?? "", sort.dir);
        break;
      case "kind":
        cmp = compareText(a.kind ?? "", b.kind ?? "", sort.dir);
        break;
      case "parts":
        cmp = compareNumber(partsCountOf(a), partsCountOf(b), sort.dir);
        break;
      case "added":
        cmp = compareText(a.created_at ?? "", b.created_at ?? "", sort.dir);
        break;
      case "ownership":
        cmp = compareText(ownershipDisplay(a), ownershipDisplay(b), sort.dir);
        break;
      case "universe":
        cmp = compareText(a.universe ?? "", b.universe ?? "", sort.dir);
        break;
      case "tags":
        cmp = compareText(
          (a.tags ?? []).map(tagLabel).join(", "),
          (b.tags ?? []).map(tagLabel).join(", "),
          sort.dir,
        );
        break;
      case "owner":
        cmp = compareText(a.owner ?? "", b.owner ?? "", sort.dir);
        break;
      case "updated":
        cmp = compareText(a.updated_at ?? "", b.updated_at ?? "", sort.dir);
        break;
      case "files":
        cmp = compareNumber(filesCountOf(a), filesCountOf(b), sort.dir);
        break;
      case "total_size":
        cmp = compareNumber(totalSizeOf(a), totalSizeOf(b), sort.dir);
        break;
      case "revisions":
        cmp = compareNumber(revisionsCountOf(a), revisionsCountOf(b), sort.dir);
        break;
      case "times_printed":
        cmp = compareNumber(
          extra?.printStats?.get(a.id)?.count ?? 0,
          extra?.printStats?.get(b.id)?.count ?? 0,
          sort.dir,
        );
        break;
      case "last_printed":
        cmp = compareText(
          extra?.printStats?.get(a.id)?.lastAt ?? "",
          extra?.printStats?.get(b.id)?.lastAt ?? "",
          sort.dir,
        );
        break;
      case "ready_to_print":
        cmp = compareText(
          extra?.readyPrinters?.(a) ?? "",
          extra?.readyPrinters?.(b) ?? "",
          sort.dir,
        );
        break;
      case "source_site":
        cmp = compareText(sourceSiteOf(a.source?.url), sourceSiteOf(b.source?.url), sort.dir);
        break;
      case "store":
        cmp = compareText(a.store ?? "", b.store ?? "", sort.dir);
        break;
    }
    if (cmp !== 0) return cmp;
    const byTitle = a.title.localeCompare(b.title, undefined, { sensitivity: "base", numeric: true });
    if (byTitle !== 0) return byTitle;
    return a.id.localeCompare(b.id);
  });
  return out;
}

export function loadVaultViewMode(storage?: Pick<Storage, "getItem"> | null): VaultViewMode {
  try {
    const raw = storage?.getItem(VAULT_VIEW_STORAGE_KEY);
    return raw === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

export function saveVaultViewMode(mode: VaultViewMode, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    storage?.setItem(VAULT_VIEW_STORAGE_KEY, mode);
  } catch {
    // Storage unavailable.
  }
}

/** Model-view tree sidebar defaults to OFF on every device, independent of the list view setting. */
export function loadModelTreeOpen(storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    return storage?.getItem(VAULT_MODEL_TREE_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveModelTreeOpen(open: boolean, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    storage?.setItem(VAULT_MODEL_TREE_OPEN_KEY, open ? "1" : "0");
  } catch {
    // Storage unavailable.
  }
}
