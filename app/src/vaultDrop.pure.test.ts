import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  basenameOf,
  batchAddLabel,
  batchHeading,
  canCombineAsOneModel,
  canMake3mfFromBatch,
  dedupePaths,
  executeOneModelAdd,
  formatSkippedDrops,
  isLinkablePartFileName,
  isLoosePartFileName,
  isPartsListFileName,
  isTempOrClearedFolder,
  suggestCombinedModelName,
  type ReadyDrop,
} from "./vaultDrop.pure.ts";
import type { Artifact, StoredRecord, VaultInspect, VaultPart, VaultPlan } from "./types.ts";

function makeDrop(path: string, kind: VaultInspect["kind"] = "model", title?: string): ReadyDrop {
  const name = basenameOf(path);
  const stem = name.replace(/\.[^.]+$/, "");
  return {
    path,
    name,
    title: title ?? stem,
    look: {
      kind,
      name,
      title: title ?? stem,
      designer: null,
      license: null,
      description: null,
      url: null,
      files: [{ path: name, size: 100, role: kind === "folder" || kind === "zip" ? "other" : "model" }],
      total: 100,
      models: 1,
      images: 0,
      docs: 0,
      plates: null,
      objects: [],
      can_link: false,
      cover: null,
    },
  };
}

describe("vaultDrop.pure", () => {
  it("extracts basenames across POSIX and Windows paths", () => {
    assert.equal(basenameOf("/Users/sam/Downloads/Swing_Bin.3mf"), "Swing_Bin.3mf");
    assert.equal(basenameOf("C:\\Models\\Dragon Kit\\"), "Dragon Kit");
    assert.equal(basenameOf("plain.stl"), "plain.stl");
  });

  it("deduplicates and trims dropped paths while preserving order", () => {
    assert.deepEqual(
      dedupePaths([" /a/one.3mf ", "", "/a/two.stl", "/a/one.3mf", "  ", "/a/three.zip"]),
      ["/a/one.3mf", "/a/two.stl", "/a/three.zip"],
    );
  });

  it("formats skipped files with names and reasons", () => {
    assert.equal(formatSkippedDrops([]), "");
    assert.equal(
      formatSkippedDrops([{ path: "/tmp/notes.txt", name: "notes.txt", reason: "Not a model file." }]),
      "1 item couldn't be used: notes.txt — Not a model file.",
    );
    assert.equal(
      formatSkippedDrops([
        { path: "/tmp/Kit", name: "Kit", reason: "Send a file or a .zip instead." },
        { path: "/tmp/notes.txt", name: "notes.txt", reason: "Not a model file." },
      ]),
      "2 items couldn't be used: Kit — Send a file or a .zip instead.; notes.txt — Not a model file.",
    );
  });

  it("formats headings and button labels for separate models and one-model mode", () => {
    assert.equal(batchHeading(3, false), "Add 3 models to the Vault");
    assert.equal(batchHeading(3, true), "Add 3 files as one model");
    assert.equal(batchHeading(1, true), "Add a model to the Vault");

    assert.equal(batchAddLabel(1), "Add to the Vault");
    assert.equal(batchAddLabel(3), "Add 3 models to the Vault");
    assert.equal(batchAddLabel(3, false, false), "Add 3 models to the Vault");
    assert.equal(batchAddLabel(3, true, false), "Add 3 files as one model");
    assert.equal(batchAddLabel(1, true, false), "Add 1 file to the model");
    assert.equal(batchAddLabel(1, true, true), "Try again");
  });

  it("allows combining only model files and disables for folders, zips, or sliced files", () => {
    assert.equal(isPartsListFileName("head.stl"), true);
    assert.equal(isPartsListFileName("tray.STEP"), true);
    assert.equal(isPartsListFileName("box.3mf"), true);
    assert.equal(isPartsListFileName("plate.gcode.3mf"), false);
    assert.equal(isPartsListFileName("readme.pdf"), false);

    assert.deepEqual(
      canCombineAsOneModel([makeDrop("/a/head.stl"), makeDrop("/a/body.obj"), makeDrop("/a/lid.3mf", "3mf")]),
      { ok: true },
    );

    const withFolder = canCombineAsOneModel([makeDrop("/a/head.stl"), makeDrop("/a/Kit", "folder")]);
    assert.equal(withFolder.ok, false);
    assert.match(withFolder.reason ?? "", /Folders and \.zip/i);

    const withZip = canCombineAsOneModel([makeDrop("/a/head.stl"), makeDrop("/a/kit.zip", "zip")]);
    assert.equal(withZip.ok, false);
    assert.match(withZip.reason ?? "", /Folders and \.zip/i);

    const withSliced = canCombineAsOneModel([makeDrop("/a/head.stl"), makeDrop("/a/plate.gcode.3mf", "3mf")]);
    assert.equal(withSliced.ok, false);
    assert.match(withSliced.reason ?? "", /Only model files/i);
  });

  it("checks whether a batch has loose STL/OBJ/STEP parts for making a .3mf", () => {
    assert.equal(isLoosePartFileName("arm.stl"), true);
    assert.equal(isLoosePartFileName("arm.stp"), true);
    assert.equal(isLoosePartFileName("box.3mf"), false);

    assert.deepEqual(canMake3mfFromBatch([makeDrop("/a/box.3mf", "3mf"), makeDrop("/a/lid.stl")]), { ok: true });
    const only3mf = canMake3mfFromBatch([makeDrop("/a/one.3mf", "3mf"), makeDrop("/a/two.3mf", "3mf")]);
    assert.equal(only3mf.ok, false);
    assert.match(only3mf.reason ?? "", /STL, OBJ, or STEP/i);
  });

  it("suggests a model name from the common start (>= 3 letters) or falls back to the first name", () => {
    assert.equal(
      suggestCombinedModelName([
        makeDrop("/a/dragon_head.stl"),
        makeDrop("/a/dragon_body.stl"),
        makeDrop("/a/dragon_tail.stl"),
      ]),
      "dragon",
    );
    assert.equal(
      suggestCombinedModelName([makeDrop("/a/SwingBin-Lid.stl"), makeDrop("/a/SwingBin-Body.stl")]),
      "SwingBin",
    );
    // Fewer than 3 letters in common start -> falls back to first item's title
    assert.equal(
      suggestCombinedModelName([makeDrop("/a/v1_head.stl", "model", "Head"), makeDrop("/a/v1_body.stl", "model", "Body")]),
      "Head",
    );
    assert.equal(
      suggestCombinedModelName([makeDrop("/a/arm.stl", "model", "Arm"), makeDrop("/a/leg.stl", "model", "Leg")]),
      "Arm",
    );
  });

  it("creates one model with 3 files, passes the full plan, and keeps custom part names", async () => {
    const items = [
      makeDrop("/Users/sam/dragon_head.stl", "model", "Head piece"),
      makeDrop("/Users/sam/dragon_body.stl", "model", "Torso"),
      makeDrop("/Users/sam/dragon_tail.stl", "model", "Tail"),
    ];
    const plan: VaultPlan = {
      title: "Dragon",
      category: "miniatures",
      subcategory: "fantasy",
      tags: ["gift"],
      designer: "Alex",
      license: "CC-BY",
      genre: "Fantasy",
      universe: "Tabletop",
      scale: "28mm",
      kind: "Kit",
      description: "Three parts",
      link: false,
    };
    const progress: string[] = [];
    const addedCalls: string[][] = [];
    let receivedPlan: VaultPlan | null = null;
    let currentParts: VaultPart[] = [];
    const mkRec = (): StoredRecord<Artifact> => ({
      path: "artifacts/dragon.json",
      version: "1",
      record: {
        id: "dragon",
        title: "Dragon",
        tags: ["gift"],
        ownership: "personal",
        category: "miniatures",
        store: "s1",
        folder: "personal/miniatures/dragon",
        source: { kind: "new", original_name: "" },
        files: [],
        parts: [...currentParts],
        created_at: "2026-12-31T00:00:00Z",
      },
    });

    const result = await executeOneModelAdd(items, null, plan, {
      onProgress: (t) => progress.push(t),
      vaultNew: async (p) => {
        receivedPlan = p;
        return mkRec();
      },
      vaultAddFiles: async (_id, paths, kind) => {
        assert.equal(kind, "part");
        assert.equal(paths.length, 1);
        addedCalls.push(paths);
        const base = basenameOf(paths[0]);
        currentParts.push({ path: `source/${base}`, name: base.replace(/\.[^.]+$/, ""), qty: 1 });
        return mkRec();
      },
      vaultUpdate: async (_id, changes) => {
        currentParts = changes.parts;
        return mkRec();
      },
    });

    assert.deepEqual(receivedPlan, plan);
    assert.deepEqual(addedCalls, [
      ["/Users/sam/dragon_head.stl"],
      ["/Users/sam/dragon_body.stl"],
      ["/Users/sam/dragon_tail.stl"],
    ]);
    assert.deepEqual(progress, ["Making its folder…", "Adding 1 of 3…", "Adding 2 of 3…", "Adding 3 of 3…"]);
    assert.equal(result.failed.length, 0);
    assert.equal(result.remaining.length, 0);
    assert.equal(result.succeededCount, 3);
    assert.deepEqual(
      result.model?.record.parts?.map((p) => [p.path, p.name]),
      [
        ["source/dragon_head.stl", "Head piece"],
        ["source/dragon_body.stl", "Torso"],
        ["source/dragon_tail.stl", "Tail"],
      ],
    );
  });

  it("retries only the failed file into the same model without creating a second model or duplicate files", async () => {
    const items = [
      makeDrop("/Users/sam/arm.stl", "model", "Arm"),
      makeDrop("/Users/sam/leg.stl", "model", "Leg"),
      makeDrop("/Users/sam/head.stl", "model", "Head"),
    ];
    let newCount = 0;
    let failLeg = true;
    const seenFiles: string[] = [];
    let currentParts: VaultPart[] = [];
    const mkRec = (): StoredRecord<Artifact> => ({
      path: "artifacts/bot.json",
      version: "1",
      record: {
        id: "bot",
        title: "Bot",
        tags: [],
        ownership: "personal",
        category: "other",
        store: "s1",
        folder: "personal/other/bot",
        source: { kind: "new", original_name: "" },
        files: [],
        parts: [...currentParts],
        created_at: "2026-12-31T00:00:00Z",
      },
    });
    const ops = {
      vaultNew: async () => {
        newCount += 1;
        return mkRec();
      },
      vaultAddFiles: async (_id: string, paths: string[]) => {
        const base = basenameOf(paths[0]);
        if (base === "leg.stl" && failLeg) {
          throw new Error("Hub busy");
        }
        seenFiles.push(base);
        currentParts.push({ path: `source/${base}`, name: base.replace(/\.[^.]+$/, ""), qty: 1 });
        return mkRec();
      },
      vaultUpdate: async (_id: string, changes: { parts: VaultPart[] }) => {
        currentParts = changes.parts;
        return mkRec();
      },
    };
    const plan: VaultPlan = { title: "Bot", category: "other", tags: [], link: false };

    // First attempt: leg.stl fails; arm.stl and head.stl succeed and leave the remaining list.
    const first = await executeOneModelAdd(items, null, plan, ops);
    assert.equal(newCount, 1);
    assert.equal(first.succeededCount, 2);
    assert.deepEqual(first.failed.map((f) => f.name), ["leg.stl"]);
    assert.deepEqual(first.remaining.map((r) => r.name), ["leg.stl"]);

    // Retry: reuses the existing model, never calls vaultNew again, never re-adds arm.stl or head.stl.
    failLeg = false;
    const second = await executeOneModelAdd(first.remaining, first.model, plan, ops);
    assert.equal(newCount, 1);
    assert.equal(second.failed.length, 0);
    assert.equal(second.remaining.length, 0);
    assert.deepEqual(seenFiles, ["arm.stl", "head.stl", "leg.stl"]);
  });

  it("handles the same file name from two different folders cleanly", async () => {
    const items = [
      makeDrop("/Users/sam/left/arm.stl", "model", "Left arm"),
      makeDrop("/Users/sam/right/arm.stl", "model", "Right arm"),
    ];
    let currentParts: VaultPart[] = [];
    const mkRec = (): StoredRecord<Artifact> => ({
      path: "artifacts/arms.json",
      version: "1",
      record: {
        id: "arms",
        title: "Arms",
        tags: [],
        ownership: "personal",
        category: "other",
        store: "s1",
        folder: "personal/other/arms",
        source: { kind: "new", original_name: "" },
        files: [],
        parts: [...currentParts],
        created_at: "2026-12-31T00:00:00Z",
      },
    });
    const result = await executeOneModelAdd(items, null, { title: "Arms", category: "other", tags: [], link: false }, {
      vaultNew: async () => mkRec(),
      vaultAddFiles: async (_id, paths) => {
        const base = basenameOf(paths[0]);
        const target = currentParts.some((p) => p.path === `source/${base}`)
          ? `source/${base.replace(/\.stl$/, " (2).stl")}`
          : `source/${base}`;
        currentParts.push({ path: target, name: basenameOf(target).replace(/\.[^.]+$/, ""), qty: 1 });
        return mkRec();
      },
      vaultUpdate: async (_id, changes) => {
        currentParts = changes.parts;
        return mkRec();
      },
    });

    assert.equal(result.failed.length, 0);
    assert.deepEqual(
      result.model?.record.parts?.map((p) => [p.path, p.name]),
      [
        ["source/arm.stl", "Left arm"],
        ["source/arm (2).stl", "Right arm"],
      ],
    );
  });

  it("identifies linkable loose parts and temporary/cleared folders", () => {
    assert.equal(isLinkablePartFileName("lid.stl"), true);
    assert.equal(isLinkablePartFileName("bracket.STEP"), true);
    assert.equal(isLinkablePartFileName("mesh.ply"), true);
    assert.equal(isLinkablePartFileName("body.amf"), true);
    assert.equal(isLinkablePartFileName("project.3mf"), false);
    assert.equal(isLinkablePartFileName("kit.zip"), false);

    assert.equal(isTempOrClearedFolder("/Users/sam/Downloads/lid.stl"), true);
    assert.equal(isTempOrClearedFolder("/Users/sam/Desktop/lid.stl"), true);
    assert.equal(isTempOrClearedFolder("/var/folders/ab/cd/T/lid.stl"), true);
    assert.equal(isTempOrClearedFolder("C:\\Users\\sam\\AppData\\Local\\Temp\\lid.stl"), true);
    assert.equal(isTempOrClearedFolder("/Users/sam/Models/Dragon/lid.stl"), false);
  });

  it("forwards per-file link flag only for linkable loose parts in one-model add", async () => {
    const items = [makeDrop("/Users/sam/Models/lid.stl"), makeDrop("/Users/sam/Models/project.3mf", "3mf")];
    const linkFlags: boolean[] = [];
    let newPlanLink: boolean | null = null;
    const mkRec = (): StoredRecord<Artifact> => ({
      path: "artifacts/mix.json",
      version: "1",
      record: {
        id: "mix",
        title: "Mix",
        tags: [],
        ownership: "personal",
        category: "other",
        store: "s1",
        folder: "personal/other/mix",
        source: { kind: "new", original_name: "" },
        files: [],
        parts: [],
        created_at: "2026-12-31T00:00:00Z",
      },
    });
    await executeOneModelAdd(items, null, { title: "Mix", category: "other", tags: [], link: true }, {
      vaultNew: async (p) => {
        newPlanLink = p.link;
        return mkRec();
      },
      vaultAddFiles: async (_id, _paths, _kind, _group, link) => {
        linkFlags.push(Boolean(link));
        return mkRec();
      },
      vaultUpdate: async () => mkRec(),
    });
    assert.equal(newPlanLink, false);
    assert.deepEqual(linkFlags, [true, false]);
  });
});
