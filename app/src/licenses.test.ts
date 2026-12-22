import { test } from "node:test";
import assert from "node:assert/strict";
import { matchLicense } from "./licenses.pure.ts";

test("matchLicense: site and typed spellings map to the list", () => {
  const m = (v: string) => matchLicense(v)?.code ?? null;
  assert.equal(m("CC-BY-4.0"), "CC-BY-4.0");
  assert.equal(m("cc-by-nc-sa"), "CC-BY-NC-SA-4.0");
  assert.equal(m("CC BY-NC-SA 4.0"), "CC-BY-NC-SA-4.0");
  assert.equal(m("Creative Commons - Attribution - Non-Commercial"), "CC-BY-NC-4.0");
  assert.equal(m("Attribution-NonCommercial-NoDerivatives 4.0 International"), "CC-BY-NC-ND-4.0");
  assert.equal(m("CC BY"), "CC-BY-4.0");
  assert.equal(m("Public Domain"), "CC0-1.0");
  assert.equal(m("GNU General Public License v3.0"), "GPL-3.0");
  assert.equal(m("Standard Digital File License"), "Personal use");
  assert.equal(m("All Rights Reserved"), "All rights reserved");
});

test("matchLicense: unclear or empty values stay as typed (Other)", () => {
  assert.equal(matchLicense("My own terms, ask first"), null);
  assert.equal(matchLicense(""), null);
  assert.equal(matchLicense(undefined), null);
});
