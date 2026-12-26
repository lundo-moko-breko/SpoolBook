import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tempsText } from "./util.ts";

describe("tempsText", () => {
  it("shows one temperature, a range, or nothing", () => {
    assert.equal(tempsText(230, 220, 240), "230 °C");
    assert.equal(tempsText(undefined, 240, 260), "240–260 °C");
    assert.equal(tempsText(undefined, 50, 50), "50 °C");
    assert.equal(tempsText(undefined, 240, undefined), "240 °C");
    assert.equal(tempsText(), "");
  });
});
