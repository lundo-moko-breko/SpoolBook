import assert from "node:assert/strict";
import { test } from "node:test";
import { fullName, hasNews, isTested, newsTitle, printerKey, readings, reportToSend, verdict, type CheckReport } from "./tester.pure.ts";

const report = (x: Partial<CheckReport> = {}): CheckReport => ({
  format: 1, app: "0.5.0", os: "macos", maker: "Creality", model: "K2 Plus", family: "creality", supported: false,
  sections: [{ id: "ports", title: "Ports", ok: true, data: [] }, { id: "creality", title: "Status", ok: true, data: { a: 1 } }], ...x,
});

test("a printer is tested only by its own name and connection", () => {
  assert.equal(printerKey("Bambu Lab", "Bambu Lab A1"), printerKey("Bambulab", "A1"));
  assert.ok(isTested("Bambu Lab", "Bambu Lab A1"));
  assert.ok(isTested("Anycubic", "Anycubic Kobra S1 Max", "moonraker"));
  assert.ok(!isTested("Bambu Lab", "A1 mini"));
  assert.ok(!isTested("Anycubic", "Kobra S1"));
  assert.ok(!isTested("Bambu Lab", "A1", "moonraker"));
});

test("the verdict says what's true", () => {
  assert.match(verdict(report()), /can't use yet/);
  assert.match(verdict(report({ family: "unknown" })), /doesn't know/);
  assert.match(verdict(report({ family: "moonraker", supported: true })), /couldn't read/);
  assert.match(verdict(report({ family: "moonraker", supported: true, live: { online: true } })), /can read/);
});

test("only the parts left on are sent, with the person's answers", () => {
  const r = report({ live: { online: true, state: "idle" } });
  const all = reportToSend(r, new Set(), {}, "  ");
  assert.deepEqual(all.sections.length, 2);
  assert.ok("live" in all && !("told" in all));
  const some = reportToSend(r, new Set(["live", "creality"]), { temps: "wrong" }, " Bed reads 0 ");
  assert.deepEqual(some.sections.map((s) => s.id), ["ports"]);
  assert.ok(!("live" in some));
  assert.deepEqual(some.told, { marks: { temps: "wrong" }, note: "Bed reads 0" });
});

test("readings and news", () => {
  assert.deepEqual(readings({ online: false }), []);
  const r = readings({ online: true, state: "printing", progress: 0.5, temps: [{ name: "bed", actual: 59.7 }, { name: "chamber", actual: 5 }], slots: [{ index: 0, status: "loaded", material: "PLA" }, { index: 1, status: "empty" }], camera: true });
  assert.deepEqual(r.map((x) => x.value), ["printing, 50%", "bed 60°", "2 slots: PLA", "Found"]);
  const s = { id: "1", at: "", printer: "Creality K2 Plus", status: "try_this", message: "", version: "", changed: "" };
  assert.ok(hasNews(s) && !hasNews({ ...s, status: "looking" }) && !hasNews({ ...s, status: "gone" }));
  assert.equal(newsTitle(s), "Creality K2 Plus: there's a fix to try");
});

test("a maker already in the model's name isn't said twice", () => {
  assert.equal(fullName("Anycubic", "Anycubic Kobra S1 Max"), "Anycubic Kobra S1 Max");
  assert.equal(fullName("Creality", "K2 Plus"), "Creality K2 Plus");
});
