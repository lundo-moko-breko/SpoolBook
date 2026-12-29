import type { Artifact } from "./types";

export type TreeNodeLevel = "ownership" | "owner" | "category" | "subcategory";

export interface TreeNode {
  key: string;
  label: string;
  count: number;
  children: TreeNode[];
  modelId?: string;
  level?: TreeNodeLevel;
  raw?: string;
}

export interface BranchFields {
  ownership?: string;
  owner?: string;
  category?: string;
  subcategory?: string;
}

export type VaultTreeShortcut = "all" | "review" | "recent" | "edited";

export interface VaultTreeState {
  open: boolean;
  expanded: string[];
  selected: string | null;
  shortcut: VaultTreeShortcut;
}

export const VAULT_TREE_STORAGE_KEY = "spoolbook.vault.tree";
export const VAULT_MOVE_SKIP_CONFIRM_KEY = "spoolbook.vault.move.skipConfirm";
export const RECENT_LIMIT = 20;

const NO_OWNER_KEY = "_none";
const NO_OWNER_LABEL = "No shop/client set";
const UNCATEGORIZED_KEY = "_uncategorized";
const UNCATEGORIZED_LABEL = "Uncategorized";

interface OwnershipInfo {
  key: string;
  label: string;
  hasOwner: boolean;
  order: number;
}

function keySeg(value: string): string {
  return value.trim().toLowerCase().replace(/\//g, "%2F");
}

function ownershipInfo(raw: string | undefined): OwnershipInfo {
  const trimmed = (raw ?? "").trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === "personal") {
    return { key: "personal", label: "Personal", hasOwner: false, order: 0 };
  }
  if (lower === "for-sale" || lower === "for_sale") {
    return { key: "for-sale", label: "For sale", hasOwner: true, order: 1 };
  }
  if (lower === "client-owned" || lower === "client" || lower === "client_owned") {
    return { key: "client-owned", label: "Client-owned", hasOwner: true, order: 2 };
  }
  return { key: keySeg(trimmed), label: trimmed, hasOwner: false, order: 3 };
}

interface MutableBranch {
  key: string;
  label: string;
  level: TreeNodeLevel;
  raw: string;
  order?: number;
  branches: Map<string, MutableBranch>;
  models: TreeNode[];
}

function getOrCreateBranch(
  map: Map<string, MutableBranch>,
  key: string,
  label: string,
  level: TreeNodeLevel,
  raw: string,
  order?: number,
): MutableBranch {
  let b = map.get(key);
  if (!b) {
    b = { key, label, level, raw, order, branches: new Map(), models: [] };
    map.set(key, b);
  }
  return b;
}

function finalizeBranch(b: MutableBranch): TreeNode {
  const childBranches = [...b.branches.values()]
    .sort((a, c) => {
      const ao = a.order ?? 0;
      const co = c.order ?? 0;
      if (ao !== co) return ao - co;
      return a.label.localeCompare(c.label);
    })
    .map(finalizeBranch)
    .filter((n) => n.count > 0);

  const childModels = [...b.models].sort((a, c) => a.label.localeCompare(c.label));
  const children = [...childBranches, ...childModels];
  const count = childBranches.reduce((sum, n) => sum + n.count, 0) + childModels.length;

  return {
    key: b.key,
    label: b.label,
    count,
    children,
    level: b.level,
    raw: b.raw,
  };
}

/**
 * Build the Vault folder tree from already-loaded models.
 * Mirrors the store's real folders and stops at models:
 *   ownership -> [owner for for-sale / client-owned] -> category -> [subcategory] -> models.
 * Empty branches are omitted.
 */
export function buildVaultTree(
  models: Artifact[],
  catName: (folder: string) => string,
  subName?: (catFolder: string, subFolder: string) => string,
): TreeNode[] {
  const roots = new Map<string, MutableBranch>();

  for (const a of models) {
    const own = ownershipInfo(a.ownership);
    const root = getOrCreateBranch(roots, own.key, own.label, "ownership", own.key, own.order);

    let cursor = root;
    if (own.hasOwner) {
      const rawOwner = (a.owner ?? "").trim();
      const ownerSeg = rawOwner ? keySeg(rawOwner) : NO_OWNER_KEY;
      const ownerLabel = rawOwner || NO_OWNER_LABEL;
      const ownerOrder = rawOwner ? 0 : 1;
      cursor = getOrCreateBranch(cursor.branches, `${cursor.key}/${ownerSeg}`, ownerLabel, "owner", rawOwner, ownerOrder);
    }

    const rawCat = (a.category ?? "").trim();
    const catSeg = rawCat ? keySeg(rawCat) : UNCATEGORIZED_KEY;
    const catLabel = rawCat ? catName(rawCat) || rawCat : UNCATEGORIZED_LABEL;
    cursor = getOrCreateBranch(cursor.branches, `${cursor.key}/${catSeg}`, catLabel, "category", rawCat, rawCat ? 0 : 1);

    const rawSub = (a.subcategory ?? "").trim();
    if (rawSub) {
      const subSeg = keySeg(rawSub);
      const subLabel = (subName ? subName(rawCat, rawSub) : "") || rawSub;
      cursor = getOrCreateBranch(cursor.branches, `${cursor.key}/${subSeg}`, subLabel, "subcategory", rawSub, 0);
    }

    cursor.models.push({
      key: `${cursor.key}/model:${a.id}`,
      label: a.title || a.id,
      count: 1,
      children: [],
      modelId: a.id,
    });
  }

  return [...roots.values()]
    .sort((a, b) => {
      const ao = a.order ?? 0;
      const bo = b.order ?? 0;
      if (ao !== bo) return ao - bo;
      return a.label.localeCompare(b.label);
    })
    .map(finalizeBranch)
    .filter((n) => n.count > 0);
}

/** Find a node anywhere in the tree by key. */
export function findTreeNode(nodes: TreeNode[], key: string): TreeNode | null {
  for (const n of nodes) {
    if (n.key === key) return n;
    if (n.children.length > 0) {
      const hit = findTreeNode(n.children, key);
      if (hit) return hit;
    }
  }
  return null;
}

/** Collect all model IDs at or under the node matching `key`. */
export function modelsUnder(nodes: TreeNode[], key: string): Set<string> {
  const target = findTreeNode(nodes, key);
  const out = new Set<string>();
  if (!target) return out;
  const walk = (n: TreeNode) => {
    if (n.modelId) out.add(n.modelId);
    for (const c of n.children) walk(c);
  };
  walk(target);
  return out;
}

/** Return the path of nodes from root down to `key` (for breadcrumbs). */
export function treeTrail(nodes: TreeNode[], key: string): TreeNode[] {
  for (const n of nodes) {
    if (n.key === key) return [n];
    if (n.children.length > 0) {
      const sub = treeTrail(n.children, key);
      if (sub.length > 0) return [n, ...sub];
    }
  }
  return [];
}

/** Collect every non-leaf branch key in the tree. */
export function collectBranchKeys(nodes: TreeNode[]): Set<string> {
  const out = new Set<string>();
  const walk = (list: TreeNode[]) => {
    for (const n of list) {
      if (!n.modelId) {
        out.add(n.key);
        walk(n.children);
      }
    }
  };
  walk(nodes);
  return out;
}

/** Return the newest `limit` model IDs ordered by `created_at` descending. */
export function recentlyAddedIds(models: Artifact[], limit = RECENT_LIMIT): Set<string> {
  const sorted = [...models].sort((a, b) => {
    const cmp = (b.created_at ?? "").localeCompare(a.created_at ?? "");
    if (cmp !== 0) return cmp;
    return (a.title ?? "").localeCompare(b.title ?? "");
  });
  return new Set(sorted.slice(0, limit).map((m) => m.id));
}

/** Saves this soon after a model was added are part of adding it, not an edit. */
const ADDING_MS = 60_000;

/** When a model was last changed after it was added, or null if it never was. */
export function editedAt(m: Artifact): number | null {
  const updated = Date.parse(m.updated_at ?? "");
  if (Number.isNaN(updated)) return null;
  const created = Date.parse(m.created_at ?? "");
  return !Number.isNaN(created) && updated - created < ADDING_MS ? null : updated;
}

/** The `limit` models changed last, newest change first. Models only added, never changed, are left out. */
export function recentlyEditedIds(models: Artifact[], limit = RECENT_LIMIT): string[] {
  return models
    .map((m) => ({ m, at: editedAt(m) }))
    .filter((x): x is { m: Artifact; at: number } => x.at !== null)
    .sort((a, b) => b.at - a.at || (a.m.title ?? "").localeCompare(b.m.title ?? ""))
    .slice(0, limit)
    .map((x) => x.m.id);
}

export function defaultVaultTreeState(): VaultTreeState {
  return { open: true, expanded: [], selected: null, shortcut: "all" };
}

export function loadVaultTreeState(raw: string | null): VaultTreeState {
  const fallback = defaultVaultTreeState();
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<VaultTreeState> | null;
    if (!parsed || typeof parsed !== "object") return fallback;
    const open = typeof parsed.open === "boolean" ? parsed.open : fallback.open;
    const expanded = Array.isArray(parsed.expanded)
      ? parsed.expanded.filter((x): x is string => typeof x === "string")
      : [];
    const selected = typeof parsed.selected === "string" && parsed.selected ? parsed.selected : null;
    const shortcut: VaultTreeShortcut =
      parsed.shortcut === "review" || parsed.shortcut === "recent" || parsed.shortcut === "edited" || parsed.shortcut === "all"
        ? parsed.shortcut
        : "all";
    return { open, expanded, selected, shortcut };
  } catch {
    return fallback;
  }
}

export function serializeVaultTreeState(state: VaultTreeState): string {
  return JSON.stringify({
    open: state.open,
    expanded: state.expanded,
    selected: state.selected,
    shortcut: state.shortcut,
  });
}

/**
 * Map a tree branch key to the `vault_update` fields that move a model into it.
 * Returns `null` for shortcuts, model leaves, or unknown keys.
 */
export function fieldsForBranch(nodes: TreeNode[], key: string): BranchFields | null {
  if (!key) return null;
  const trail = treeTrail(nodes, key);
  if (trail.length === 0) return null;
  const target = trail[trail.length - 1];
  if (target.modelId) return null;

  const fields: BranchFields = {};
  for (let i = 0; i < trail.length; i++) {
    const node = trail[i];
    const level = node.level ?? (i === 0 ? "ownership" : undefined);
    if (level === "ownership") {
      const own = ownershipInfo(node.raw ?? node.key);
      fields.ownership = own.key;
      if (!own.hasOwner) fields.owner = "";
    } else if (level === "owner") {
      fields.owner = node.raw ?? "";
    } else if (level === "category") {
      fields.category = node.raw ?? "";
      fields.subcategory = "";
    } else if (level === "subcategory") {
      fields.subcategory = node.raw ?? "";
    }
  }
  return fields;
}

/** True when applying `fields` would keep `model` in its current tree location. */
export function sameLocation(model: Artifact, fields: BranchFields): boolean {
  const curOwn = ownershipInfo(model.ownership);
  const nextOwn = fields.ownership !== undefined ? ownershipInfo(fields.ownership) : curOwn;
  if (fields.ownership !== undefined && nextOwn.key !== curOwn.key) return false;

  if (fields.owner !== undefined && nextOwn.hasOwner) {
    const curOwner = (model.owner ?? "").trim().toLowerCase();
    const nextOwner = fields.owner.trim().toLowerCase();
    if (nextOwner !== curOwner) return false;
  }

  if (fields.category !== undefined) {
    const curCat = (model.category ?? "").trim().toLowerCase();
    const nextCat = fields.category.trim().toLowerCase();
    if (nextCat !== curCat) return false;
  }

  if (fields.subcategory !== undefined) {
    const curSub = (model.subcategory ?? "").trim().toLowerCase();
    const nextSub = fields.subcategory.trim().toLowerCase();
    if (nextSub !== curSub) return false;
  }

  return true;
}

/** Human-readable breadcrumb path for a branch, e.g. "Personal › Home and decor › Organization". */
export function branchPathLabel(nodes: TreeNode[], key: string): string {
  return treeTrail(nodes, key)
    .filter((n) => !n.modelId)
    .map((n) => n.label)
    .join(" › ");
}

/** Capture a model's current location fields so an Undo call can restore them. */
export function locationFieldsOf(model: Artifact): Required<BranchFields> {
  return {
    ownership: ownershipInfo(model.ownership).key,
    owner: (model.owner ?? "").trim(),
    category: (model.category ?? "").trim(),
    subcategory: (model.subcategory ?? "").trim(),
  };
}

