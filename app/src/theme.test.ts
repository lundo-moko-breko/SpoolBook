import test from "node:test";
import assert from "node:assert/strict";
import { cleanAppearance } from "./theme.ts";
import { readShoppingCopy, SHOPPING_COPY_VERSION } from "./shoppingCopy.pure.ts";

test("a saved appearance keeps known values and replaces the rest", () => {
  assert.deepEqual(cleanAppearance({ mode: "dark", theme: "water" }), { mode: "dark", theme: "water" });
  assert.deepEqual(cleanAppearance({ mode: "purple", theme: "nope" }), { mode: "system", theme: "arcane" });
  for (const v of [null, undefined, "dark", 3]) assert.deepEqual(cleanAppearance(v), { mode: "system", theme: "arcane" });
});

test("the offline Shopping copy carries the appearance, and older copies still open", () => {
  const base = { version: SHOPPING_COPY_VERSION, savedAt: "2026-12-24T00:00:00Z", reagents: [], stash: [], spools: [], items: [] };
  const look = { mode: "light", theme: "fire" };
  const withLook = readShoppingCopy(JSON.stringify({ ...base, appearance: look }));
  assert.ok(withLook.ok);
  assert.deepEqual(cleanAppearance(withLook.copy.appearance), look);
  const old = readShoppingCopy(JSON.stringify(base));
  assert.ok(old.ok);
  assert.equal(old.copy.appearance, undefined);
});
