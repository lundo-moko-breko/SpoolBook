import assert from "node:assert/strict";
import { test } from "node:test";
import { changedValues, draftOf, needsAsking, searchOffers, startAllowed, type PluginOffer, type PluginView } from "./plugins.pure.ts";

const want = (key: string, allowed = true) => ({ key, kind: "read" as const, words: "", why: "", allowed, count: 0, last: null });
const offer = (o: Partial<PluginOffer>) => ({ manifest: { id: "a", name: "Print webhook", summary: "Tells a server", author: { name: "Lundo" } }, wants: [], new_wants: [], installed: null, source: "list", ...o }) as PluginOffer;

test("an update asks again only for something new", () => {
  assert.ok(needsAsking(offer({})));
  assert.ok(!needsAsking(offer({ installed: "1.0.0" })));
  assert.ok(needsAsking(offer({ installed: "1.0.0", new_wants: ["read:prints"] })));
  assert.ok(needsAsking(offer({ installed: "1.0.0", source: "file" })));
});

test("what was refused stays refused in an update", () => {
  const have = { wants: [want("read:spools", false)] } as PluginView;
  assert.deepEqual(startAllowed(offer({ wants: [want("read:spools"), want("read:prints")] }), have), { "read:spools": false, "read:prints": true });
});

test("only changed settings are sent, and never an untouched password", () => {
  const p = {
    manifest: { settings: [{ key: "token", label: "", type: "password" }, { key: "n", label: "", type: "number" }, { key: "on", label: "", type: "switch" }] },
    values: { token: true, n: 3 },
  } as unknown as PluginView;
  const d = draftOf(p);
  assert.deepEqual(d, { token: "", n: "3", on: false });
  assert.deepEqual(changedValues(p, d), {});
  assert.deepEqual(changedValues(p, { token: "x", n: "4.5", on: true }), { token: "x", n: 4.5, on: true });
  assert.deepEqual(changedValues(p, { ...d, n: "" }), { n: "" });
});

test("search looks for every word", () => {
  assert.equal(searchOffers([offer({})], "server print").length, 1);
  assert.equal(searchOffers([offer({})], "server scale").length, 0);
});
