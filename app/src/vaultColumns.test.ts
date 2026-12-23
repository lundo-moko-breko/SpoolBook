import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  VAULT_COLUMNS,
  applyLayout,
  clampColumnWidth,
  computePrintStatsByModel,
  createLayout,
  defaultVaultColumnPrefs,
  deleteLayout,
  filesCountOf,
  fitColumnWidth,
  hasPrintBasedColumn,
  loadVaultColumnPrefs,
  normalizeVaultColumnLayouts,
  normalizeVaultColumnPrefs,
  readyPrintersOf,
  renameLayout,
  reorderColumns,
  revisionsCountOf,
  saveVaultColumnPrefs,
  sourceSiteOf,
  toggleColumnVisible,
  totalSizeOf,
} from "./vaultColumns.pure.ts";

describe("vaultColumns.pure", () => {
  it("defines 9 default-on columns and 12 extra default-off columns", () => {
    assert.equal(VAULT_COLUMNS.length, 21);
    const on = VAULT_COLUMNS.filter((c) => c.defaultVisible).map((c) => c.key);
    assert.deepEqual(on, [
      "title",
      "category",
      "designer",
      "genre",
      "scale",
      "kind",
      "parts",
      "added",
      "ownership",
    ]);
    assert.equal(VAULT_COLUMNS.filter((c) => !c.defaultVisible).length, 12);
    assert.equal(VAULT_COLUMNS.find((c) => c.key === "title")?.required, true);
  });

  it("merges saved layouts with removed and newly added fields while keeping title on", () => {
    const merged = normalizeVaultColumnPrefs({
      order: ["removed_col", "designer", "designer", "parts"],
      visible: ["designer", "bogus"],
      widths: { designer: 9999, parts: 10, removed_col: 120 },
      activeLayoutId: "my-layout",
    });

    assert.equal(merged.order.includes("removed_col" as never), false);
    assert.equal(merged.order[0], "designer");
    assert.equal(merged.order[1], "parts");
    assert.equal(merged.order.length, VAULT_COLUMNS.length);
    assert.equal(merged.visible.includes("title"), true);
    assert.equal(merged.visible.includes("designer"), true);
    assert.equal(merged.visible.includes("bogus" as never), false);
    assert.equal(merged.widths.designer, 360);
    assert.equal(merged.widths.parts, 56);
    assert.equal(merged.activeLayoutId, "my-layout");
  });

  it("clamps resize and double-click fit widths to min/max bounds", () => {
    assert.equal(clampColumnWidth("title", 20), 140);
    assert.equal(clampColumnWidth("title", 9999), 640);
    assert.equal(clampColumnWidth("parts", Number.NaN), 58);
    assert.equal(fitColumnWidth("parts", 10), 56);
    assert.equal(fitColumnWidth("parts", 100), 124);
  });

  it("refuses to hide title and reorders cleanly", () => {
    const def = defaultVaultColumnPrefs();
    const afterTitleToggle = toggleColumnVisible(def, "title");
    assert.equal(afterTitleToggle.visible.includes("title"), true);

    const afterToggle = toggleColumnVisible(def, "genre");
    assert.equal(afterToggle.visible.includes("genre"), false);
    assert.equal(afterToggle.activeLayoutId, null);

    const reordered = reorderColumns(["title", "category", "designer"], "designer", "title");
    assert.deepEqual(reordered, ["designer", "title", "category"]);
  });

  it("detects print-based columns only when shown", () => {
    assert.equal(hasPrintBasedColumn(["title", "category", "parts"]), false);
    assert.equal(hasPrintBasedColumn(["title", "times_printed"]), true);
    assert.equal(hasPrintBasedColumn(["title", "last_printed"]), true);
    assert.equal(hasPrintBasedColumn(["title", "ready_to_print"]), true);
  });

  it("roundtrips localStorage preferences", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    const prefs = toggleColumnVisible(defaultVaultColumnPrefs(), "universe");
    saveVaultColumnPrefs(prefs, storage);
    const loaded = loadVaultColumnPrefs(storage);
    assert.equal(loaded.visible.includes("universe"), true);
    assert.equal(loaded.visible.includes("title"), true);
  });

  it("extracts extra field values accurately", () => {
    assert.equal(sourceSiteOf(["https:", "www.example.com", "model", "123"].join("/").replace(":/", "://")), "example.com");
    assert.equal(sourceSiteOf("models.example.org/item/42"), "models.example.org");
    assert.equal(sourceSiteOf(""), "");

    const art = {
      files: [
        { path: "a.3mf", size: 1024, sha256: "1", role: "base" },
        { path: "b.gcode.3mf", size: 2048, sha256: "2", role: "sliced", sliced: { printer: "p1" } },
        { path: "c.gcode.3mf", size: 4096, sha256: "3", role: "sliced", sliced: { printer: "p1" } },
        { path: "d.gcode.3mf", size: 512, sha256: "4", role: "sliced", sliced: { printer: "p2" } },
      ],
      revisions: [{ id: "r1" }, { id: "r2" }],
    };
    assert.equal(filesCountOf(art), 4);
    assert.equal(totalSizeOf(art), 7680);
    assert.equal(revisionsCountOf(art as never), 2);
    assert.deepEqual(
      readyPrintersOf(art, [
        { id: "p1", nickname: "H2D", model: "H2D" },
        { id: "p2", nickname: "A1 Mini", model: "A1 Mini" },
      ]),
      ["A1 Mini", "H2D"],
    );
  });

  it("computes print stats in one pass by model_id and stem", () => {
    const artifacts = [
      {
        id: "m1",
        title: "Swing Bin",
        folder: "swing-bin",
        source: { kind: "file", original_name: "SwingBin.3mf" },
        files: [{ path: "swing_bin_body.stl", size: 10, sha256: "x", role: "model" }],
        revisions: [],
      },
      {
        id: "m2",
        title: "Phone Stand",
        folder: "phone-stand",
        source: { kind: "file", original_name: "stand.stl" },
        files: [],
        revisions: [],
      },
    ];
    const prints = [
      { id: "p1", model_id: "m1", file: "something_else.3mf", start: "2026-12-01T10:00:00Z" },
      { id: "p2", file: "swing_bin_body.gcode.3mf", start: "2026-12-05T10:00:00Z", end: "2026-12-05T12:00:00Z" },
      { id: "p3", file: "unrelated.gcode", start: "2026-12-06T10:00:00Z" },
    ];
    const map = computePrintStatsByModel(prints, artifacts);
    assert.deepEqual(map.get("m1"), { count: 2, lastAt: "2026-12-05T12:00:00Z" });
    assert.equal(map.get("m2"), undefined);
  });

  it("creates, applies, renames, normalizes, and deletes saved layouts", () => {
    const prefs = toggleColumnVisible(defaultVaultColumnPrefs(), "store");
    const first = createLayout([], "Compact", prefs, "2026-12-23T12:00:00Z");
    assert.ok(first);
    assert.equal(first.created.id, "compact");

    const dup = createLayout(first.layouts, "Compact", prefs, "2026-12-23T12:01:00Z");
    assert.ok(dup);
    assert.equal(dup.created.id, "compact-2");

    const renamed = renameLayout(dup.layouts, "compact", "Desk View");
    assert.equal(renamed.find((l) => l.id === "compact")?.name, "Desk View");

    const applied = applyLayout(renamed[0]);
    assert.equal(applied.activeLayoutId, "compact");
    assert.equal(applied.visible.includes("store"), true);

    const normalized = normalizeVaultColumnLayouts(renamed);
    assert.equal(normalized.length, 2);

    const deleted = deleteLayout(renamed, "compact-2");
    assert.equal(deleted.length, 1);
  });
});
