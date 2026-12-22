import test from "node:test";
import assert from "node:assert/strict";
import {
  GENRE_DEFAULTS,
  KIND_DEFAULTS,
  SCALE_DEFAULTS,
  distinctValues,
  suggestValues,
} from "./vaultDetails.pure.ts";

test("distinctValues trims, drops empty, deduplicates case-insensitively, and sorts", () => {
  assert.deepEqual(
    distinctValues([undefined, "", "  ", "Sci-fi", "sci-fi", "Fantasy", "  Anime  "]),
    ["Anime", "Fantasy", "Sci-fi"],
  );
});

test("suggestValues puts existing Vault values first and appends missing defaults", () => {
  const suggestions = suggestValues(["Cyberpunk", "sci-fi", ""], GENRE_DEFAULTS);
  assert.deepEqual(suggestions, [
    "Cyberpunk",
    "sci-fi",
    "Fantasy",
    "Historical",
    "Horror",
    "Modern",
  ]);
});

test("default suggestion lists contain expected entries", () => {
  assert.ok(SCALE_DEFAULTS.includes("28 mm"));
  assert.ok(SCALE_DEFAULTS.includes("1:72"));
  assert.ok(KIND_DEFAULTS.includes("Display piece"));
  assert.ok(KIND_DEFAULTS.includes("Kit"));
});
