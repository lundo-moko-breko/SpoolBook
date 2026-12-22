import assert from "node:assert/strict";
import test from "node:test";
import { feedInk, feedInkForColor, spoolSpin } from "./feedInk.pure.ts";

test("feedInk picks light dashes on dark filaments and dark dashes on light filaments", () => {
  assert.equal(feedInk("#000000"), "light");
  assert.equal(feedInk("#000"), "light");
  assert.equal(feedInk("#ffffff"), "dark");
  assert.equal(feedInk("#fff"), "dark");
  assert.equal(feedInk("#3a3a3a"), "light"); // dark grey
  assert.equal(feedInk("#808080"), "dark"); // mid grey (L ~0.216 > 0.179)
  assert.equal(feedInk("#ffff00"), "dark"); // yellow
  assert.equal(feedInk("#f5c518"), "dark"); // warm yellow
  assert.equal(feedInk("#000080"), "light"); // navy
  assert.equal(feedInk("#1b2a4a"), "light"); // dark navy
});

test("feedInk treats low-alpha clear/translucent hex as light filament (dark dashes)", () => {
  assert.equal(feedInk("#ffffff20"), "dark");
  assert.equal(feedInk("#00000020"), "dark"); // clear/translucent black (<0.4 alpha)
  assert.equal(feedInk("#111111ff"), "light"); // opaque black
  assert.equal(feedInk("#fff2"), "dark"); // 4-digit translucent
});

test("feedInk falls back to light on bad or missing input", () => {
  assert.equal(feedInk(""), "light");
  assert.equal(feedInk("   "), "light");
  assert.equal(feedInk("not-a-color"), "light");
  assert.equal(feedInk("#12"), "light");
  assert.equal(feedInk("#zzzzzz"), "light");
});

test("feedInk averages luminance for multicolour and gradient values", () => {
  assert.equal(feedInk("#ffffff, #ffff00"), "dark");
  assert.equal(feedInk("#000000, #1b2a4a"), "light");
  assert.equal(feedInk("linear-gradient(90deg, #ff0000, #ffff00)"), "dark");
  assert.equal(feedInkForColor(null, ["#111111", "#222222"]), "light");
  assert.equal(feedInkForColor(null, ["#ffffff", "#f5c518"]), "dark");
});

test("spoolSpin matches rim motion at attachment point and reverses on retract", () => {
  // FeedMap: strand leaves the bottom of the spool
  assert.equal(spoolSpin("bottom", "left"), "cw"); // right-hand box / phone layout
  assert.equal(spoolSpin("bottom", "right"), "ccw"); // left-hand box
  // SlotSpool standalone strand: leaves top going right
  assert.equal(spoolSpin("top", "right"), "cw");
  assert.equal(spoolSpin("top", "left"), "ccw");
  // Vertical feeds
  assert.equal(spoolSpin("left", "up"), "cw");
  assert.equal(spoolSpin("left", "down"), "ccw");
  assert.equal(spoolSpin("right", "down"), "cw");
  assert.equal(spoolSpin("right", "up"), "ccw");
  // Reverse / retracting flips spin
  assert.equal(spoolSpin("bottom", "left", true), "ccw");
  assert.equal(spoolSpin("bottom", "right", true), "cw");
  assert.equal(spoolSpin("top", "right", true), "ccw");
});
