import assert from "node:assert/strict";
import { test } from "node:test";
import { changedValues, draftOf, missingSettings, needsAsking, searchOffers, settingGroups, settingTabs, startAllowed, type PluginOffer, type PluginView } from "./plugins.pure.ts";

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

test("settings are grouped by tab, and what's still needed is found", () => {
  const s = (key: string, tab?: string, required?: boolean) => ({ key, label: key, type: "text" as const, ...(tab ? { tab } : {}), ...(required ? { required } : {}) });
  assert.deepEqual(settingTabs([s("a"), s("b")]).map((t) => [t.name, t.settings.length]), [["", 2]]);
  assert.deepEqual(settingTabs([s("a", "One"), s("b", "Two"), s("c", "One")]).map((t) => [t.name, t.settings.map((x) => x.key).join()]), [["One", "a,c"], ["Two", "b"]]);
  const g = (key: string, group?: string) => ({ ...s(key), ...(group ? { group } : {}) });
  assert.deepEqual(settingGroups([g("a", "One"), g("b"), g("c", "Two"), g("d", "One")]).map((t) => [t.name, t.settings.map((x) => x.key).join()]), [["", "b"], ["One", "a,d"], ["Two", "c"]]);
  const manifest = { settings: [s("a", "One"), s("b", "Two", true), s("c", "Two", true)] } as PluginView["manifest"];
  assert.deepEqual(missingSettings({ manifest, values: { b: "", c: "x" } }).map((x) => x.key), ["b"]);
});
