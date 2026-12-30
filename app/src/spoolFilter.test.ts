import assert from "node:assert/strict";
import test from "node:test";
import { activeFilters, bySpoolColumn, columnsFor, countSpools, isLow, matchesFilter, NO_FILTER, parseMyFilamentsFocus, togglePick, type FilterEntry, type SortKeys } from "./spoolFilter.pure.ts";

const e = (over: Partial<FilterEntry> = {}): FilterEntry => ({ n: 1, text: "sunlu petg black", family: "PETG", colorGroups: ["Black"], where: "shelf", ...over });

test("used up spools only show under Used up", () => {
  assert.equal(matchesFilter(e({ emptied: true }), NO_FILTER), false);
  assert.equal(matchesFilter(e({ emptied: true }), { ...NO_FILTER, quick: "used" }), true);
  assert.equal(matchesFilter(e(), { ...NO_FILTER, quick: "used" }), false);
});

test("filters combine, and every word of the search has to match", () => {
  assert.equal(matchesFilter(e(), { ...NO_FILTER, query: "Black  PETG", family: "PETG", color: "Black", where: "shelf", quick: "sealed" }), true);
  assert.equal(matchesFilter(e(), { ...NO_FILTER, query: "black pla" }), false);
  assert.equal(matchesFilter(e({ opened: true }), { ...NO_FILTER, quick: "sealed" }), false);
  assert.equal(matchesFilter(e(), { ...NO_FILTER, where: "place:box" }), false);
});

test("a color you have none of shows in the plain list but counts for nothing", () => {
  const none = e({ n: 0, where: "" });
  assert.equal(matchesFilter(none, NO_FILTER), true);
  assert.equal(matchesFilter(none, { ...NO_FILTER, quick: "sealed" }), false);
  assert.equal(countSpools([none, e({ n: 3 }), e()], NO_FILTER), 4);
});

test("active filters don't count the search", () => {
  assert.equal(activeFilters({ ...NO_FILTER, query: "x" }), 0);
  assert.equal(activeFilters({ ...NO_FILTER, quick: "low", family: "PLA" }), 2);
});

test("running low goes by the spool's own size", () => {
  assert.equal(isLow(150, 1000, 15), true);
  assert.equal(isLow(151, 1000, 15), false);
  assert.equal(isLow(150, 500, 15), false);
  assert.equal(isLow(undefined, 1000, 15), false);
});

test("wider lists get more columns; a phone gets none", () => {
  assert.deepEqual(columnsFor(393), []);
  assert.deepEqual(columnsFor(645), ["where", "left"]);
  assert.deepEqual(columnsFor(720), ["where", "left", "opened"]);
  assert.equal(columnsFor(1200).length, 7);
});

test("sorting puts blanks last in both directions", () => {
  const k = (name: string, left?: number): SortKeys => ({ name, where: "", left });
  const list = [k("b"), k("c", 5), k("a", 900), k("a10", 5), k("a2", 5)];
  assert.deepEqual([...list].sort(bySpoolColumn("left", false)).map((x) => x.name), ["a2", "a10", "c", "a", "b"]);
  assert.deepEqual([...list].sort(bySpoolColumn("left", true)).map((x) => x.name), ["a", "a2", "a10", "c", "b"]);
});

test("Shift ticks everything in between", () => {
  const list = ["a", "b", "c", "d"];
  assert.deepEqual([...togglePick(new Set(["a"]), list, "c", "a")].sort(), ["a", "b", "c"]);
  assert.deepEqual([...togglePick(new Set(["a", "b", "c"]), list, "a", "b")], ["c"]);
  assert.deepEqual([...togglePick(new Set(), list, "d", "gone")], ["d"]);
});

test("links open the right view", () => {
  assert.deepEqual(parseMyFilamentsFocus("spools"), { view: "spools" });
  assert.deepEqual(parseMyFilamentsFocus("spools:x-1"), { view: "spools", spool: "x-1" });
  assert.deepEqual(parseMyFilamentsFocus("sunlu-petg#x-1"), { view: "filaments", filament: "sunlu-petg", spool: "x-1" });
  assert.deepEqual(parseMyFilamentsFocus(), {});
});
