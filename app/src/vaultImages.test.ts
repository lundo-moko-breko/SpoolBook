import assert from "node:assert/strict";
import { test } from "node:test";
import { PictureShelf, pictureKey } from "./vaultImages.pure.ts";

test("a picture is asked for once, then shown from here", async () => {
  const s = new PictureShelf();
  let asked = 0;
  const ask = async () => (asked++, "data:a");
  const [a, b] = await Promise.all([s.get("k", ask), s.get("k", ask)]);
  assert.deepEqual([a, b, asked], ["data:a", "data:a", 1]);
  await s.get("k", ask);
  assert.equal(asked, 1);
  assert.equal(s.peek("k"), "data:a");
});

test("an old one still shows while it is asked for again", async () => {
  let now = 0;
  const s = new PictureShelf(1000, 10, () => now);
  await s.get("k", async () => "old");
  now = 11;
  const next = s.get("k", async () => "new");
  assert.equal(s.peek("k"), "old");
  assert.equal(await next, "new");
  assert.equal(s.peek("k"), "new");
});

test("a missing picture or an error isn't kept", async () => {
  const s = new PictureShelf();
  assert.equal(await s.get("k", async () => null), null);
  await assert.rejects(s.get("k", async () => { throw new Error("away"); }));
  assert.equal(await s.get("k", async () => "here"), "here");
});

test("the longest unused goes first when room runs out", async () => {
  const s = new PictureShelf(40);
  for (const k of ["a", "b", "c", "d"]) await s.get(k, async () => k.repeat(10));
  await s.get("a", async () => "never");
  await s.get("e", async () => "e".repeat(10));
  assert.equal(s.peek("a"), "a".repeat(10));
  assert.equal(s.peek("b"), undefined);
});

test("a changed stamp is another picture", () => {
  assert.notEqual(pictureKey("m", undefined, "1"), pictureKey("m", undefined, "2"));
  assert.notEqual(pictureKey("m", "a.png", "1"), pictureKey("m", "a.png", "1", true));
});
