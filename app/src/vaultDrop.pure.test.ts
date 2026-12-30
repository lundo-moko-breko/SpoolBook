import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { basenameOf, batchAddLabel, dedupePaths, formatSkippedDrops } from "./vaultDrop.pure.ts";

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

  it("formats batch add button label", () => {
    assert.equal(batchAddLabel(1), "Add to the Vault");
    assert.equal(batchAddLabel(3), "Add 3 models to the Vault");
  });
});
