import assert from "node:assert/strict";
import test from "node:test";
import type { Artifact } from "./types.ts";
import {
  branchPathLabel,
  buildVaultTree,
  collectBranchKeys,
  fieldsForBranch,
  loadVaultTreeState,
  locationFieldsOf,
  modelsUnder,
  recentlyAddedIds,
  recentlyEditedIds,
  sameLocation,
  serializeVaultTreeState,
  treeTrail,
} from "./vaultTree.pure.ts";

function makeModel(over: Partial<Artifact> & { id: string; title: string }): Artifact {
  return {
    id: over.id,
    title: over.title,
    tags: over.tags ?? [],
    ownership: over.ownership ?? "personal",
    owner: over.owner,
    category: over.category ?? "home-and-decor",
    subcategory: over.subcategory,
    store: "default",
    folder: over.id,
    source: { kind: "file", original_name: `${over.id}.3mf` },
    files: [],
    created_at: over.created_at ?? "2026-01-01T00:00:00Z",
    updated_at: over.updated_at,
  };
}

const catMap: Record<string, string> = {
  "home-and-decor": "Home and decor",
  "tools-and-parts": "Tools and parts",
  "cosplay": "Cosplay",
};
const catName = (f: string) => catMap[f] ?? f;
const subName = (_c: string, s: string) => (s === "organization" ? "Organization" : s);

test("buildVaultTree groups by ownership, owner only for for-sale/client, category, subcategory, and models", () => {
  const models: Artifact[] = [
    makeModel({ id: "m1", title: "Desk Tray", ownership: "personal", owner: "Ignored", category: "home-and-decor", subcategory: "organization" }),
    makeModel({ id: "m2", title: "Wall Hook", ownership: "personal", category: "home-and-decor" }),
    makeModel({ id: "m3", title: "Shop Lamp", ownership: "for-sale", owner: "Etsy Shop", category: "home-and-decor" }),
    makeModel({ id: "m4", title: "Unassigned Item", ownership: "for-sale", category: "tools-and-parts" }),
    makeModel({ id: "m5", title: "Client Bracket", ownership: "client", owner: "Acme Corp", category: "tools-and-parts" }),
    makeModel({ id: "m6", title: "Client Gasket", ownership: "client-owned", owner: "Acme Corp", category: "tools-and-parts" }),
    makeModel({ id: "m7", title: "Custom Helmet", ownership: "archive", category: "cosplay" }),
  ];

  const tree = buildVaultTree(models, catName, subName);
  assert.deepEqual(
    tree.map((n) => [n.key, n.label, n.count]),
    [
      ["personal", "Personal", 2],
      ["for-sale", "For sale", 2],
      ["client-owned", "Client-owned", 2],
      ["archive", "archive", 1],
    ],
  );

  // Personal has NO owner level: directly category -> subcategory + direct model
  const personal = tree[0];
  assert.equal(personal.children.length, 1);
  assert.equal(personal.children[0].key, "personal/home-and-decor");
  assert.equal(personal.children[0].label, "Home and decor");
  assert.equal(personal.children[0].count, 2);
  assert.equal(personal.children[0].children[0].key, "personal/home-and-decor/organization");
  assert.equal(personal.children[0].children[0].label, "Organization");
  assert.equal(personal.children[0].children[0].count, 1);
  assert.equal(personal.children[0].children[0].children[0].modelId, "m1");
  // Direct model without subcategory sits after subcategory branches
  assert.equal(personal.children[0].children[1].modelId, "m2");

  // For sale has owner level, with missing owner mapped to "No shop/client set" after named owners
  const forSale = tree[1];
  assert.deepEqual(
    forSale.children.map((n) => [n.key, n.label, n.count]),
    [
      ["for-sale/etsy shop", "Etsy Shop", 1],
      ["for-sale/_none", "No shop/client set", 1],
    ],
  );

  // Client merges "client" and "client-owned" under "Client-owned" and groups by owner
  const client = tree[2];
  assert.equal(client.children.length, 1);
  assert.equal(client.children[0].key, "client-owned/acme corp");
  assert.equal(client.children[0].label, "Acme Corp");
  assert.equal(client.children[0].count, 2);
});

test("buildVaultTree drops empty branches and returns [] for empty input", () => {
  assert.deepEqual(buildVaultTree([], catName), []);
  const onlyPersonal = buildVaultTree([makeModel({ id: "m1", title: "Box", ownership: "personal" })], catName);
  assert.equal(onlyPersonal.length, 1);
  assert.equal(onlyPersonal[0].key, "personal");
});

test("modelsUnder collects all descendant model IDs and returns empty set for unknown keys", () => {
  const models: Artifact[] = [
    makeModel({ id: "a", title: "A", ownership: "personal", category: "home-and-decor", subcategory: "organization" }),
    makeModel({ id: "b", title: "B", ownership: "personal", category: "home-and-decor" }),
    makeModel({ id: "c", title: "C", ownership: "for-sale", owner: "Shop", category: "tools-and-parts" }),
  ];
  const tree = buildVaultTree(models, catName);

  assert.deepEqual([...modelsUnder(tree, "personal")].sort(), ["a", "b"]);
  assert.deepEqual([...modelsUnder(tree, "personal/home-and-decor/organization")], ["a"]);
  assert.deepEqual([...modelsUnder(tree, "for-sale/shop")], ["c"]);
  assert.deepEqual([...modelsUnder(tree, "does/not/exist")], []);
});

test("treeTrail returns ancestor chain for breadcrumbs and collectBranchKeys excludes model leaves", () => {
  const models: Artifact[] = [
    makeModel({ id: "a", title: "Tray", ownership: "personal", category: "home-and-decor", subcategory: "organization" }),
  ];
  const tree = buildVaultTree(models, catName, subName);

  const trail = treeTrail(tree, "personal/home-and-decor/organization");
  assert.deepEqual(
    trail.map((n) => n.label),
    ["Personal", "Home and decor", "Organization"],
  );
  assert.deepEqual(treeTrail(tree, "missing"), []);

  const branches = collectBranchKeys(tree);
  assert.ok(branches.has("personal"));
  assert.ok(branches.has("personal/home-and-decor"));
  assert.ok(branches.has("personal/home-and-decor/organization"));
  assert.ok(!branches.has("personal/home-and-decor/organization/model:a"));
});

test("recentlyAddedIds returns newest 20 by created_at descending", () => {
  const models = Array.from({ length: 25 }, (_, i) =>
    makeModel({
      id: `m${String(i + 1).padStart(2, "0")}`,
      title: `Model ${i + 1}`,
      created_at: `2026-01-${String(i + 1).padStart(2, "0")}T12:00:00Z`,
    }),
  );
  const recent = recentlyAddedIds(models);
  assert.equal(recent.size, 20);
  assert.ok(recent.has("m25"));
  assert.ok(recent.has("m06"));
  assert.ok(!recent.has("m05"));
  assert.ok(!recent.has("m01"));
});

test("recentlyEditedIds lists changed models, newest change first, without ones only added", () => {
  const models = [
    makeModel({ id: "old-edit", title: "A", updated_at: "2026-02-01T00:00:00Z" }),
    makeModel({ id: "added-only", title: "B", updated_at: "2026-01-01T00:00:20Z" }),
    makeModel({ id: "new-edit", title: "C", updated_at: "2026-03-01T00:00:00+00:00" }),
    makeModel({ id: "no-stamp", title: "D" }),
  ];
  assert.deepEqual(recentlyEditedIds(models), ["new-edit", "old-edit"]);
  assert.deepEqual(recentlyEditedIds(models, 1), ["new-edit"]);
});

test("the Recently edited shortcut is remembered", () => {
  const s = { open: true, expanded: [], selected: null, shortcut: "edited" as const };
  assert.deepEqual(loadVaultTreeState(serializeVaultTreeState(s)), s);
});

test("loadVaultTreeState / serializeVaultTreeState round-trip and tolerate corrupt storage", () => {
  const s = { open: false, expanded: ["personal"], selected: "personal/home-and-decor", shortcut: "all" as const };
  assert.deepEqual(loadVaultTreeState(serializeVaultTreeState(s)), s);
  assert.deepEqual(loadVaultTreeState("not-json"), { open: true, expanded: [], selected: null, shortcut: "all" });
  assert.deepEqual(loadVaultTreeState(null), { open: true, expanded: [], selected: null, shortcut: "all" });
});

test("fieldsForBranch maps every tree level and rejects shortcuts, model leaves, and unknown keys", () => {
  const models: Artifact[] = [
    makeModel({ id: "m1", title: "Desk Tray", ownership: "personal", category: "home-and-decor", subcategory: "organization" }),
    makeModel({ id: "m2", title: "Loose Part", ownership: "personal", category: "" }),
    makeModel({ id: "m3", title: "Shop Lamp", ownership: "for-sale", owner: "Etsy Shop", category: "home-and-decor", subcategory: "organization" }),
    makeModel({ id: "m4", title: "Unassigned Item", ownership: "for-sale", category: "tools-and-parts" }),
    makeModel({ id: "m5", title: "Client Bracket", ownership: "client-owned", owner: "Acme Corp", category: "tools-and-parts", subcategory: "brackets" }),
  ];
  const tree = buildVaultTree(models, catName, subName);

  // Ownership level
  assert.deepEqual(fieldsForBranch(tree, "personal"), { ownership: "personal", owner: "" });
  assert.deepEqual(fieldsForBranch(tree, "for-sale"), { ownership: "for-sale" });
  assert.deepEqual(fieldsForBranch(tree, "client-owned"), { ownership: "client-owned" });

  // Owner level (preserves original casing, and _none clears owner to "")
  assert.deepEqual(fieldsForBranch(tree, "for-sale/etsy shop"), { ownership: "for-sale", owner: "Etsy Shop" });
  assert.deepEqual(fieldsForBranch(tree, "for-sale/_none"), { ownership: "for-sale", owner: "" });
  assert.deepEqual(fieldsForBranch(tree, "client-owned/acme corp"), { ownership: "client-owned", owner: "Acme Corp" });

  // Category level (clears subcategory to "")
  assert.deepEqual(fieldsForBranch(tree, "personal/home-and-decor"), {
    ownership: "personal",
    owner: "",
    category: "home-and-decor",
    subcategory: "",
  });
  assert.deepEqual(fieldsForBranch(tree, "for-sale/etsy shop/home-and-decor"), {
    ownership: "for-sale",
    owner: "Etsy Shop",
    category: "home-and-decor",
    subcategory: "",
  });
  assert.deepEqual(fieldsForBranch(tree, "personal/_uncategorized"), {
    ownership: "personal",
    owner: "",
    category: "",
    subcategory: "",
  });

  // Subcategory level
  assert.deepEqual(fieldsForBranch(tree, "personal/home-and-decor/organization"), {
    ownership: "personal",
    owner: "",
    category: "home-and-decor",
    subcategory: "organization",
  });
  assert.deepEqual(fieldsForBranch(tree, "client-owned/acme corp/tools-and-parts/brackets"), {
    ownership: "client-owned",
    owner: "Acme Corp",
    category: "tools-and-parts",
    subcategory: "brackets",
  });

  // Shortcuts, model leaves, empty and unknown keys return null
  assert.equal(fieldsForBranch(tree, "all"), null);
  assert.equal(fieldsForBranch(tree, "review"), null);
  assert.equal(fieldsForBranch(tree, "recent"), null);
  assert.equal(fieldsForBranch(tree, "personal/home-and-decor/organization/model:m1"), null);
  assert.equal(fieldsForBranch(tree, "does/not/exist"), null);
  assert.equal(fieldsForBranch(tree, ""), null);

  // Branch path labels
  assert.equal(branchPathLabel(tree, "personal/home-and-decor/organization"), "Personal › Home and decor › Organization");
  assert.equal(branchPathLabel(tree, "for-sale/etsy shop"), "For sale › Etsy Shop");
});

test("sameLocation detects no-op drops at every level and distinguishes real moves", () => {
  const mPersonal = makeModel({ id: "m1", title: "Tray", ownership: "personal", category: "home-and-decor", subcategory: "organization" });
  const mNoSub = makeModel({ id: "m2", title: "Hook", ownership: "personal", category: "home-and-decor" });
  const mShop = makeModel({ id: "m3", title: "Lamp", ownership: "for-sale", owner: "Etsy Shop", category: "home-and-decor" });
  const mNoOwner = makeModel({ id: "m4", title: "Widget", ownership: "for-sale", category: "tools-and-parts" });

  // Same location
  assert.equal(sameLocation(mPersonal, { ownership: "personal", owner: "" }), true);
  assert.equal(sameLocation(mPersonal, { ownership: "personal", owner: "", category: "home-and-decor", subcategory: "organization" }), true);
  assert.equal(sameLocation(mNoSub, { ownership: "personal", owner: "", category: "home-and-decor", subcategory: "" }), true);
  assert.equal(sameLocation(mShop, { ownership: "for-sale", owner: "Etsy Shop" }), true);
  assert.equal(sameLocation(mNoOwner, { ownership: "for-sale", owner: "" }), true);

  // Different location (dropping a subcategorized model onto its parent category clears subcategory -> real move)
  assert.equal(sameLocation(mPersonal, { ownership: "personal", owner: "", category: "home-and-decor", subcategory: "" }), false);
  assert.equal(sameLocation(mPersonal, { ownership: "for-sale" }), false);
  assert.equal(sameLocation(mShop, { ownership: "for-sale", owner: "" }), false);
  assert.equal(sameLocation(mShop, { ownership: "for-sale", owner: "Other Shop" }), false);
  assert.equal(sameLocation(mNoSub, { ownership: "personal", owner: "", category: "tools-and-parts", subcategory: "" }), false);

  // locationFieldsOf captures undo snapshot
  assert.deepEqual(locationFieldsOf(mShop), {
    ownership: "for-sale",
    owner: "Etsy Shop",
    category: "home-and-decor",
    subcategory: "",
  });
});

