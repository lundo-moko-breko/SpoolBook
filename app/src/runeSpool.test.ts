import assert from "node:assert/strict";
import { test } from "node:test";
import { acePages, readAce, toBase64 } from "./runes.ts";
import { describeTag } from "./runeDescribe.pure.ts";

test("describeTag recognizes a full Anycubic ACE tag", () => {
  const mem = acePages({
    brand: "Anycubic",
    type: "PLA",
    sku: "EXPLA-001",
    hex: "#00AABB",
    nozzle: [200, 220],
    bed: [55, 65],
    diameter: 1.75,
    weight_g: 1000,
  });
  const d = describeTag({ uid: "04AABBCCDDEE01", kind: "NTAG / MIFARE Ultralight", pages: toBase64(mem), pagesRead: 28 });
  assert.equal(d.empty, false);
  assert.equal(d.unread, undefined);
  assert.match(d.summary, /Anycubic ACE:/);
  assert.match(d.summary, /EXPLA-001/);
});

test("describeTag marks all-zero 28-page read as blank", () => {
  const zeros = new Uint8Array(28 * 4);
  const d = describeTag({ uid: "04000000000001", kind: "NTAG / MIFARE Ultralight", pages: toBase64(zeros), pagesRead: 28 });
  assert.equal(d.empty, true);
  assert.equal(d.unread, undefined);
  assert.equal(d.summary, "Blank");
});

test("describeTag marks empty NDEF header on full 28-page read as blank", () => {
  const mem = new Uint8Array(28 * 4);
  mem[0] = 0x03;
  mem[1] = 0x00;
  mem[2] = 0xfe;
  const d = describeTag({ uid: "04000000000002", kind: "NTAG / MIFARE Ultralight", pages: toBase64(mem), pagesRead: 28 });
  assert.equal(d.empty, true);
  assert.equal(d.unread, undefined);
  assert.equal(d.summary, "Blank");
});

test("describeTag treats missing pages (old or new app) as unread, never blank", () => {
  const oldApp = describeTag({ uid: "04000000000003", kind: "MIFARE" });
  assert.equal(oldApp.empty, false);
  assert.equal(oldApp.unread, true);
  assert.match(oldApp.summary, /couldn't read/i);

  const withErr = describeTag({ uid: "04000000000004", kind: "NTAG / MIFARE Ultralight", pagesRead: 0, pagesError: "page 4: IOException" });
  assert.equal(withErr.empty, false);
  assert.equal(withErr.unread, true);
});

test("describeTag treats partial pages and pagesError as unread", () => {
  const partial = new Uint8Array(8 * 4);
  const dPartial = describeTag({ uid: "04000000000005", kind: "NTAG / MIFARE Ultralight", pages: toBase64(partial), pagesRead: 8 });
  assert.equal(dPartial.empty, false);
  assert.equal(dPartial.unread, true);

  const zerosWithErr = new Uint8Array(28 * 4);
  const dErr = describeTag({
    uid: "04000000000006",
    kind: "NTAG / MIFARE Ultralight",
    pages: toBase64(zerosWithErr),
    pagesRead: 28,
    pagesError: "page 28: TagLostException",
  });
  assert.equal(dErr.empty, false);
  assert.equal(dErr.unread, true);
});

test("readAce rejects partial pages shorter than pages 4..31", () => {
  const full = acePages({ brand: "AC", type: "PLA", sku: "EXPLA-002", hex: "#112233", nozzle: [190, 210], bed: [50, 60], diameter: 1.75, weight_g: 1000 });
  assert.ok(readAce(full));
  assert.equal(readAce(full.slice(0, full.length - 4)), null);
  assert.equal(readAce(new Uint8Array(32)), null);
});

test("a new NTAG213 with only its factory notes is blank, old data after them is not", () => {
  const mem = new Uint8Array(28 * 4);
  mem.set([0x01, 0x03, 0xa0, 0x0c, 0x34, 0x03, 0x00, 0xfe]);
  const tag = { uid: "04000000000007", kind: "NTAG / MIFARE Ultralight", pagesRead: 28 };
  assert.equal(describeTag({ ...tag, pages: toBase64(mem) }).empty, true);
  mem[40] = 7;
  assert.equal(describeTag({ ...tag, pages: toBase64(mem) }).empty, false);
});

test("a kind of chip SpoolBook never reads is not blank, and doesn't ask to hold still", () => {
  for (const kind of ["MIFARE Classic 1K", "ISO 15693 (NFC-V)", "FeliCa"]) {
    const d = describeTag({ uid: "04000000000008", kind, pagesRead: 0 });
    assert.deepEqual([d.empty, d.unread, d.closed], [false, undefined, true]);
  }
});
