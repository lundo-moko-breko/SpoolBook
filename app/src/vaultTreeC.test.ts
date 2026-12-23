import test from "node:test";
import assert from "node:assert/strict";
import type { Artifact } from "./types.ts";
import {
  BRANCH_EXPANDABLE_ATTR,
  BRANCH_KEY_ATTR,
  DRAG_THRESHOLD_PX,
  IDLE_DRAG,
  advanceDrag,
  beginPendingDrag,
  cancelDrag,
  exceedsDragThreshold,
  finishDrag,
  promoteLongPressDrag,
  resolveBranchTarget,
  resolveBranchTargetFromElements,
  type ElementLike,
} from "./vaultDrag.pure.ts";
import {
  DEFAULT_VAULT_LIST_SORT,
  VAULT_MODEL_TREE_OPEN_KEY,
  VAULT_VIEW_STORAGE_KEY,
  loadModelTreeOpen,
  loadVaultViewMode,
  ownershipDisplay,
  partsCountOf,
  saveModelTreeOpen,
  saveVaultViewMode,
  sortVaultList,
  toggleVaultListSort,
} from "./vaultList.pure.ts";
import {
  VAULT_TREE_STORAGE_KEY,
  loadVaultTreeState,
  serializeVaultTreeState,
} from "./vaultTree.pure.ts";

function makeArtifact(over: Partial<Artifact> & { id: string; title: string }): { record: Artifact } {
  return {
    record: {
      id: over.id,
      title: over.title,
      tags: over.tags ?? [],
      ownership: over.ownership ?? "personal",
      owner: over.owner,
      category: over.category ?? "home-and-decor",
      subcategory: over.subcategory,
      genre: over.genre,
      scale: over.scale,
      kind: over.kind,
      store: "main",
      folder: over.id,
      source: over.source ?? { kind: "file", original_name: `${over.id}.3mf` },
      files: over.files ?? [],
      parts: over.parts,
      created_at: over.created_at ?? "2026-01-01T00:00:00Z",
    },
  };
}

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    raw: map,
  };
}

// ---- Pointer drag tests -----------------------------------------------------------------

test("drag threshold activates only at >= 6 px movement for mouse/pen", () => {
  assert.equal(DRAG_THRESHOLD_PX, 6);
  assert.equal(exceedsDragThreshold(100, 100, 105, 100), false);
  assert.equal(exceedsDragThreshold(100, 100, 104, 104), false); // hypot(4,4) = 5.656 < 6
  assert.equal(exceedsDragThreshold(100, 100, 106, 100), true);
  assert.equal(exceedsDragThreshold(100, 100, 105, 104), true); // hypot(5,4) = 6.403 >= 6

  const pending = beginPendingDrag({
    modelId: "m1",
    label: "Swing Bin",
    pointerId: 1,
    pointerType: "mouse",
    x: 50,
    y: 50,
  });
  assert.equal(pending.phase, "pending");

  const smallMove = advanceDrag(pending, 53, 52, "personal/tools");
  assert.equal(smallMove.phase, "pending");

  const active = advanceDrag(smallMove, 57, 50, "personal/tools");
  assert.equal(active.phase, "dragging");
  assert.equal(active.targetBranchKey, "personal/tools");
  assert.equal(active.modelId, "m1");
});

test("resolveBranchTarget walks up ancestors and detects expandable closed branches", () => {
  const branchEl: ElementLike = {
    getAttribute: (name) => {
      if (name === BRANCH_KEY_ATTR) return "personal/home-and-decor";
      if (name === BRANCH_EXPANDABLE_ATTR) return "true";
      return null;
    },
    parentElement: null,
  };
  const labelSpan: ElementLike = {
    getAttribute: () => null,
    parentElement: branchEl,
  };
  const unrelatedEl: ElementLike = {
    getAttribute: () => null,
    parentElement: null,
  };

  assert.deepEqual(resolveBranchTarget(labelSpan), {
    key: "personal/home-and-decor",
    expandable: true,
  });
  assert.equal(resolveBranchTarget(unrelatedEl), null);
  assert.deepEqual(resolveBranchTargetFromElements([unrelatedEl, labelSpan]), {
    key: "personal/home-and-decor",
    expandable: true,
  });
});

test("drag finish drops on hovered branch and cancel resets cleanly", () => {
  const pending = beginPendingDrag({
    modelId: "m2",
    label: "Dragon Kit",
    pointerId: 2,
    pointerType: "mouse",
    x: 10,
    y: 10,
  });
  const dragging = advanceDrag(pending, 20, 10, "for-sale/etsy/minis");
  assert.equal(dragging.phase, "dragging");

  const dropped = finishDrag(dragging);
  assert.deepEqual(dropped.nextState, IDLE_DRAG);
  assert.equal(dropped.wasDragging, true);
  assert.deepEqual(dropped.drop, { modelId: "m2", branchKey: "for-sale/etsy/minis" });

  // Escape cancel returns idle with no drop
  const cancelled = cancelDrag();
  assert.deepEqual(cancelled, IDLE_DRAG);
  assert.deepEqual(finishDrag(cancelled), {
    nextState: IDLE_DRAG,
    drop: null,
    wasDragging: false,
  });

  // Releasing when not over a branch drops nothing but reports wasDragging=true
  const offBranch = advanceDrag(dragging, 25, 10, null);
  const missed = finishDrag(offBranch);
  assert.equal(missed.drop, null);
  assert.equal(missed.wasDragging, true);
});

test("touch drag cancels on early scroll movement and activates on long-press", () => {
  const touchPending = beginPendingDrag({
    modelId: "m3",
    label: "Wall Hook",
    pointerId: 5,
    pointerType: "touch",
    x: 40,
    y: 40,
  });

  // Moving >= 6px before long-press cancels so normal touch scroll works
  const scrolled = advanceDrag(touchPending, 40, 52, "personal/tools");
  assert.deepEqual(scrolled, IDLE_DRAG);

  // Small jitter stays pending, then long-press promotes to dragging
  const jitter = advanceDrag(touchPending, 42, 41, null);
  assert.equal(jitter.phase, "pending");
  const promoted = promoteLongPressDrag(jitter, "personal/tools");
  assert.equal(promoted.phase, "dragging");
  const moved = advanceDrag(promoted, 120, 90, "personal/tools/jigs");
  const result = finishDrag(moved);
  assert.deepEqual(result.drop, { modelId: "m3", branchKey: "personal/tools/jigs" });
});

// ---- List view sort & preferences tests -------------------------------------------------

test("toggleVaultListSort flips direction on same column and picks sensible defaults", () => {
  assert.deepEqual(toggleVaultListSort(DEFAULT_VAULT_LIST_SORT, "added"), { key: "added", dir: "asc" });
  assert.deepEqual(toggleVaultListSort({ key: "added", dir: "asc" }, "added"), { key: "added", dir: "desc" });
  assert.deepEqual(toggleVaultListSort(DEFAULT_VAULT_LIST_SORT, "title"), { key: "title", dir: "asc" });
  assert.deepEqual(toggleVaultListSort({ key: "title", dir: "asc" }, "title"), { key: "title", dir: "desc" });
  assert.deepEqual(toggleVaultListSort({ key: "title", dir: "asc" }, "parts"), { key: "parts", dir: "desc" });
});

test("sortVaultList sorts all 9 columns deterministically with blanks last", () => {
  const items = [
    makeArtifact({
      id: "a",
      title: "Zeta Lamp",
      category: "home",
      subcategory: "lighting",
      source: { kind: "file", original_name: "a.3mf", designer: "Nora" },
      genre: "Modern",
      scale: "1:1",
      kind: "Decor",
      parts: [{ path: "base.stl", name: "Base", qty: 1 }],
      created_at: "2026-02-01T10:00:00Z",
      ownership: "for-sale",
      owner: "Shop",
    }),
    makeArtifact({
      id: "b",
      title: "Alpha Bracket",
      category: "tools",
      source: { kind: "file", original_name: "b.3mf", designer: "Alex" },
      genre: "Utility",
      scale: "1:10",
      kind: "Part",
      parts: [
        { path: "left.stl", name: "Left", qty: 1 },
        { path: "right.stl", name: "Right", qty: 1 },
        { path: "pin.stl", name: "Pin", qty: 2 },
      ],
      created_at: "2026-03-15T10:00:00Z",
      ownership: "personal",
    }),
    makeArtifact({
      id: "c",
      title: "Mid Tray",
      category: "home",
      subcategory: "desk",
      source: { kind: "file", original_name: "c.3mf" },
      created_at: "2026-01-10T10:00:00Z",
      ownership: "client-owned",
      owner: "Acme",
    }),
  ];

  const catLabel = (a: Artifact) => [a.category, a.subcategory].filter(Boolean).join(" › ");

  assert.deepEqual(
    sortVaultList(items, { key: "title", dir: "asc" }, catLabel).map((x) => x.record.id),
    ["b", "c", "a"],
  );
  assert.deepEqual(
    sortVaultList(items, { key: "category", dir: "asc" }, catLabel).map((x) => x.record.id),
    ["c", "a", "b"],
  );
  assert.deepEqual(
    sortVaultList(items, { key: "designer", dir: "asc" }, catLabel).map((x) => x.record.id),
    ["b", "a", "c"], // blank designer sorts last
  );
  assert.deepEqual(
    sortVaultList(items, { key: "parts", dir: "desc" }, catLabel).map((x) => x.record.id),
    ["b", "a", "c"],
  );
  assert.deepEqual(
    sortVaultList(items, { key: "added", dir: "desc" }, catLabel).map((x) => x.record.id),
    ["b", "a", "c"],
  );
  assert.deepEqual(
    sortVaultList(items, { key: "ownership", dir: "asc" }, catLabel).map((x) => x.record.id),
    ["c", "a", "b"], // Client-owned, For sale, Personal
  );
  assert.equal(partsCountOf(items[1].record), 3);
  assert.equal(ownershipDisplay(items[0].record), "For sale · Shop");
  assert.equal(ownershipDisplay(items[1].record), "Personal");
  assert.equal(ownershipDisplay(items[2].record), "Client-owned · Acme");
});

// ---- Tree state kept across model view & device preferences -----------------------------

test("model-view tree defaults to off and stays separate from list-view tree state", () => {
  const storage = makeMemoryStorage();

  // List view defaults to open; model view defaults to off
  assert.equal(loadVaultTreeState(storage.getItem(VAULT_TREE_STORAGE_KEY)).open, true);
  assert.equal(loadModelTreeOpen(storage), false);
  assert.equal(loadVaultViewMode(storage), "grid");

  // Save expanded branches for list view and enable model-view tree
  const treeState = {
    open: false,
    expanded: ["personal", "personal/home-and-decor"],
    selected: "personal/home-and-decor",
    shortcut: "all" as const,
  };
  storage.setItem(VAULT_TREE_STORAGE_KEY, serializeVaultTreeState(treeState));
  saveModelTreeOpen(true, storage);
  saveVaultViewMode("list", storage);

  assert.equal(storage.getItem(VAULT_MODEL_TREE_OPEN_KEY), "1");
  assert.equal(storage.getItem(VAULT_VIEW_STORAGE_KEY), "list");

  // Reloading preserves both independent settings and expanded branches when switching models
  const reloadedTree = loadVaultTreeState(storage.getItem(VAULT_TREE_STORAGE_KEY));
  assert.equal(reloadedTree.open, false);
  assert.equal(loadModelTreeOpen(storage), true);
  assert.deepEqual(reloadedTree.expanded, ["personal", "personal/home-and-decor"]);
  assert.equal(loadVaultViewMode(storage), "list");
});
