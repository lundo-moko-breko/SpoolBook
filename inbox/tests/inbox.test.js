// cd inbox && npm test    (Node 22.13 or newer: it uses the built-in SQLite as the database)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { handle, KEEP_DAYS, MAX_A_DAY, tidy } from "../src/index.js";

const ADMIN = "a".repeat(40);

function world(more = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0001_reports.sql", import.meta.url), "utf8"));
  const prepare = (sql) => {
    const s = db.prepare(sql);
    let args = [];
    const q = {
      bind: (...a) => ((args = a), q),
      first: async () => { const r = s.get(...args); return r ? { ...r } : null; },
      all: async () => ({ results: s.all(...args).map((r) => ({ ...r })) }),
      run: async () => s.run(...args),
    };
    return q;
  };
  return { db, env: { DB: { prepare }, ADMIN_TOKEN: ADMIN, ...more } };
}

const report = (x = {}) => ({ format: 1, app: "0.5.0", os: "macos", maker: "Creality", model: "K2 Plus", family: "creality", supported: false, sections: [{ id: "ports", title: "Ports", ok: true, data: [] }], ...x });
const ask = (env, method, path, { key, body, headers = {}, now } = {}) =>
  handle(new Request(`https://spoolbook.net/inbox/${path}`, { method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }), env, now);
const send = async (env, r = report(), o = {}) => (await ask(env, "POST", "reports", { body: r, ...o })).json();

test("a report goes in, gets an answer, and its sender sees it", async () => {
  const { env, db } = world();
  const { id, key } = await send(env);
  assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal((await (await ask(env, "GET", `reports/${id}`, { key })).json()).status, "received");
  const list = await (await ask(env, "GET", "admin/reports", { key: ADMIN })).json();
  assert.deepEqual(list.map((r) => [r.id, r.model]), [[id, "K2 Plus"]]);
  assert.ok(!("body" in list[0]) && !JSON.stringify(list).includes("key_hash"));
  assert.equal((await (await ask(env, "GET", `admin/reports/${id}`, { key: ADMIN })).json()).body.maker, "Creality");
  const a = await ask(env, "POST", `admin/reports/${id}`, { key: ADMIN, body: { status: "try_this", message: "Slots should show now.", version: "0.5.1" } });
  assert.equal(a.status, 200);
  const seen = await (await ask(env, "GET", `reports/${id}`, { key })).json();
  assert.deepEqual([seen.status, seen.message, seen.version], ["try_this", "Slots should show now.", "0.5.1"]);
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM reports").all()).includes(key), "the key itself isn't stored");
});

test("only its sender can follow or delete a report", async () => {
  const { env } = world();
  const one = await send(env);
  const two = await send(env);
  for (const key of [two.key, undefined, "x".repeat(48)]) {
    assert.equal((await ask(env, "GET", `reports/${one.id}`, { key })).status, 404);
    assert.equal((await ask(env, "DELETE", `reports/${one.id}`, { key })).status, 404);
  }
  assert.equal((await ask(env, "DELETE", `reports/${one.id}`, { key: one.key })).status, 200);
  assert.equal((await ask(env, "GET", `reports/${one.id}`, { key: one.key })).status, 404);
  assert.equal((await ask(env, "GET", `reports/${two.id}`, { key: two.key })).status, 200);
});

test("the maintainer's side needs the token, and a weak or missing one opens nothing", async () => {
  const { env } = world();
  const { key } = await send(env);
  for (const k of [undefined, key, "b".repeat(40)]) assert.equal((await ask(env, "GET", "admin/reports", { key: k })).status, 404);
  const weak = "c".repeat(20);
  assert.equal((await ask({ ...env, ADMIN_TOKEN: weak }, "GET", "admin/reports", { key: weak })).status, 404);
  assert.equal((await ask({ ...env, ADMIN_TOKEN: undefined }, "GET", "admin/reports", { key: ADMIN })).status, 404);
});

test("anything that isn't a report stays out", async () => {
  const { env, db } = world();
  const bad = ["", "[]", "{", report({ extra: 1 }), report({ format: 2 }), report({ maker: "x".repeat(121) }), report({ sections: [{}] }), report({ sections: Array(61).fill(report().sections[0]) })];
  for (const body of bad) assert.equal((await ask(env, "POST", "reports", { body })).status, 400);
  assert.equal((await ask(env, "POST", "reports", { body: report({ told: { note: "x".repeat(300_000) } }) })).status, 413);
  assert.equal((await ask(env, "POST", "reports", { body: report(), headers: { origin: "https://example.com" } })).status, 403);
  assert.equal(db.prepare("SELECT count(*) AS n FROM reports").get().n, 0);
});

test("floods are slowed, and a day has a limit", async () => {
  const keys = [];
  const slow = world({ SLOW_DOWN: { limit: async ({ key }) => (keys.push(key), { success: false }) } });
  assert.equal((await ask(slow.env, "POST", "reports", { body: report(), headers: { "cf-connecting-ip": "203.0.113.9" } })).status, 429);
  assert.deepEqual(keys, ["203.0.113.9"]);
  const { env, db } = world();
  const now = Date.parse("2027-01-05T12:00:00Z");
  const add = db.prepare("INSERT INTO reports (id, key_hash, at, changed, maker, model, family, app, body) VALUES (?, '', ?, ?, '', '', '', '', '{}')");
  for (let i = 0; i < MAX_A_DAY; i++) add.run(String(i), "2027-01-05T10:00:00.000Z", "2027-01-05T10:00:00.000Z");
  assert.equal((await ask(env, "POST", "reports", { body: report(), now })).status, 503);
  assert.equal((await ask(env, "POST", "reports", { body: report(), now: now + 86_400_000 })).status, 201);
});

test("old reports go away by themselves", async () => {
  const { env, db } = world();
  const start = Date.parse("2027-01-01T00:00:00Z");
  await send(env, report(), { now: start });
  const later = await send(env, report(), { now: start + 5 * 86_400_000 });
  await tidy(env, start + (KEEP_DAYS + 1) * 86_400_000);
  assert.deepEqual(db.prepare("SELECT id FROM reports").all().map((r) => r.id), [later.id]);
});
