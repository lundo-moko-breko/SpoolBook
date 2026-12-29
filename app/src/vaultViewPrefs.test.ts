import assert from "node:assert/strict";
import test from "node:test";
import type { Artifact } from "./types.ts";
import { DEFAULT_VAULT_VIEW_PREFS, fitStartOf, loadVaultViewPrefs, recentlyAddedFor, saveVaultViewPrefs, type VaultViewPrefs } from "./vaultViewPrefs.pure.ts";

const model = (id: string, over: Partial<Artifact> = {}): Artifact => ({
  id, title: id, tags: [], ownership: "personal", category: "other", store: "s", folder: id,
  source: { kind: "3mf", original_name: id }, files: [], created_at: "2026-01-01T00:00:00Z", ...over,
});

test("view settings round-trip, and anything unknown falls back", () => {
  let kept: string | null = null;
  const store = { getItem: () => kept, setItem: (_k: string, v: string) => { kept = v; } };
  assert.deepEqual(loadVaultViewPrefs(store), DEFAULT_VAULT_VIEW_PREFS);
  const mine: VaultViewPrefs = { tab: "tools", added: "d30", edited: 50 };
  saveVaultViewPrefs(mine, store);
  assert.deepEqual(loadVaultViewPrefs(store), mine);
  kept = JSON.stringify({ tab: "x", added: "d9999", edited: 7 });
  assert.deepEqual(loadVaultViewPrefs(store), DEFAULT_VAULT_VIEW_PREFS);
  kept = "not-json";
  assert.deepEqual(loadVaultViewPrefs(store), DEFAULT_VAULT_VIEW_PREFS);
});

test("Recently added goes by count or by days", () => {
  const now = Date.parse("2026-03-31T00:00:00Z");
  const many = Array.from({ length: 25 }, (_, i) => model(`m${i}`, { created_at: new Date(now - i * 86_400_000).toISOString() }));
  assert.equal(recentlyAddedFor(many, "n20", now).size, 20);
  assert.ok(!recentlyAddedFor(many, "n20", now).has("m20"));
  assert.deepEqual([...recentlyAddedFor(many, "d7", now)], ["m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
  assert.equal(recentlyAddedFor([model("old")], "d90", now).size, 1);
  assert.equal(recentlyAddedFor([model("old")], "d30", now).size, 0);
});

test("Fit to a printer starts from the kept project, else the parts", () => {
  const file = (path: string, role: string) => ({ path, size: 1, sha256: "", role }) as Artifact["files"][number];
  assert.deepEqual(fitStartOf(model("a", { files: [file("a.3mf", "base")], parts: [{ path: "source/x.stl", name: "x", qty: 1 }] })), { from: "a.3mf" });
  assert.deepEqual(fitStartOf(model("b", { parts: [{ path: "source/x.stl", name: "x", qty: 1 }, { path: "guide.pdf", name: "g", qty: 1 }] })), { parts: ["source/x.stl"] });
  assert.equal(fitStartOf(model("c")), null);
});
