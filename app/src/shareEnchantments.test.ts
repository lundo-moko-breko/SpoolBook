import assert from "node:assert/strict";
import { test } from "node:test";
import { recipeListOf, STARTER_RECIPES } from "./recipes.pure.ts";
import { cantShare, sharePack, submitLink } from "./shareEnchantments.pure.ts";
import type { Enchantment } from "./types.ts";

const e = (o: Partial<Enchantment> = {}): Enchantment => ({ id: "my-x", name: "Smooth top", group: "My recipes", about: "For\nminis", values: { wall_loops: "4" }, tuned: { "my-printer": { wall_loops: "5" } }, mine: true, cast: true, ...o });

test("a pack holds the settings and nothing of yours", () => {
  const p = sharePack({ name: "Smooth Minis!", author: "Lundo", list: [e(), e({ id: "b", materials: { PETG: {} } })] });
  assert.equal(p.id, "smooth-minis");
  assert.deepEqual(Object.keys(p.files).sort(), ["LICENSE", "README.md", "enchantments/smooth-minis-smooth-top-2.json", "enchantments/smooth-minis-smooth-top.json", "plugin.json"]);
  assert.deepEqual(JSON.parse(p.files["enchantments/smooth-minis-smooth-top.json"]), { id: "smooth-minis-smooth-top", name: "Smooth top", about: "For minis", values: { wall_loops: "4" } });
  assert.ok(!JSON.stringify(p.files).includes("my-printer"));
  assert.ok(submitLink(p, "Smooth Minis!")!.startsWith("https://github.com/"));
});

test("settings that hold G-code can't be shared", () => {
  assert.deepEqual(cantShare(e({ values: { wall_loops: "2", post_process: "x" } })), ["post_process"]);
  assert.deepEqual(cantShare(e({ values: { wall_loops: "2 mm", ironing_speed: "*0.7", ironing_flow: "12%", support_type: "tree(auto)" } })), ["wall_loops 2 mm"]);
  for (const s of STARTER_RECIPES) assert.deepEqual(cantShare(s), [], s.id);
});

test("a shared one shows until you change or hide it", () => {
  const shared = [e({ id: "smooth-minis-top", from: "Smooth Minis" })];
  const get = (r: object) => recipeListOf({ id: "recipes", ...r }, shared).find((x) => x.id === "smooth-minis-top");
  assert.equal(get({})?.from, "Smooth Minis");
  assert.equal(get({ recipes: [{ ...shared[0], name: "Mine now" }] })?.name, "Mine now");
  assert.equal(get({ hidden: ["smooth-minis-top"] }), undefined);
});
