import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { filterHelpTopics, HELP_TOPICS } from "./help.ts";
import {
  filterGuides,
  formatHelpFocus,
  groupGuides,
  parseGuideDoc,
  parseHelpFocus,
  validateGuidesAndTargets,
} from "./guides.pure.ts";
import { HELP_LINK_TARGETS } from "./helpTargets.ts";
import { parseInlineTokens, parseMarkdownBlocks, slugifyHeading } from "./notes.pure.ts";

const here = dirname(fileURLToPath(import.meta.url));
const GUIDE_DIR = resolve(here, "..", "..", "docs", "guide");

function loadDiskGuides() {
  const files = readdirSync(GUIDE_DIR).filter((f) => f.endsWith(".md"));
  return files.map((file) => {
    const slug = basename(file, ".md").toLowerCase();
    const raw = readFileSync(join(GUIDE_DIR, file), "utf8");
    return parseGuideDoc(slug, raw);
  });
}

test("HELP_TOPICS contains the starter topics with unique ids and cross-platform Hub wording", () => {
  assert.equal(HELP_TOPICS.length, 8);
  const ids = new Set(HELP_TOPICS.map((t) => t.id));
  assert.equal(ids.size, HELP_TOPICS.length);
  for (const t of HELP_TOPICS) {
    assert.ok(t.title.trim().length > 0);
    assert.ok(t.body.trim().length > 0);
  }
  const phone = HELP_TOPICS.find((t) => t.id === "phone-and-hub");
  assert.ok(phone);
  assert.doesNotMatch(phone.body, /\bon your Mac\b/i);
  assert.doesNotMatch(phone.body, /\bThe Mac\b/);
  assert.match(phone.body, /Mac, Windows, or Linux/);
});

test("filterHelpTopics returns all topics when query is blank", () => {
  assert.equal(filterHelpTopics(HELP_TOPICS, "").length, HELP_TOPICS.length);
  assert.equal(filterHelpTopics(HELP_TOPICS, "   ").length, HELP_TOPICS.length);
});

test("filterHelpTopics matches case-insensitively across title, body, and tags", () => {
  const lore = filterHelpTopics(HELP_TOPICS, "WHAT LORE");
  assert.ok(lore.some((t) => t.id === "what-lore-is"));

  const mac = filterHelpTopics(HELP_TOPICS, "27.2 stale");
  assert.deepEqual(mac.map((t) => t.id), ["macos-local-network"]);

  const siem = filterHelpTopics(HELP_TOPICS, "SIEM");
  assert.deepEqual(siem.map((t) => t.id), ["syslog-siem"]);

  const drawer = filterHelpTopics(HELP_TOPICS, "cmd+l");
  assert.deepEqual(drawer.map((t) => t.id), ["wizard-icon-lore-drawer"]);

  const phone = filterHelpTopics(HELP_TOPICS, "iphone hub");
  assert.deepEqual(phone.map((t) => t.id), ["phone-and-hub"]);
  assert.match(phone[0].body, /Hub Settings › Paired devices › "Pair a phone, tablet or Familiar"/);

  const perms = filterHelpTopics(HELP_TOPICS, "this computer keychain");
  assert.deepEqual(perms.map((t) => t.id), ["os-permissions"]);

  const awake = filterHelpTopics(HELP_TOPICS, "keep awake sleep hub");
  assert.deepEqual(awake.map((t) => t.id), ["keep-awake"]);

  const printLog = filterHelpTopics(HELP_TOPICS, "finished-print picture");
  assert.deepEqual(printLog.map((t) => t.id), ["print-log"]);
});

test("filterHelpTopics returns empty array when nothing matches", () => {
  assert.deepEqual(filterHelpTopics(HELP_TOPICS, "nonexistent-xyz-topic"), []);
});

test("markdown parser supports tables, heading anchor IDs, safe images, and guide links", () => {
  const md = [
    "## Printer setup",
    "",
    "| Printer | Works |",
    "| --- | --- |",
    "| Bambu A1 | **Yes** |",
    "| Klipper | See [guide](connect-a-printer.md#klipper) |",
    "",
    "![Diagram](diagram.png)",
    "",
    "1. First step",
    "2. Second step",
  ].join("\n");

  const blocks = parseMarkdownBlocks(md, { allowImages: true, allowGuideLinks: true });
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["heading", "table", "paragraph", "ol"],
  );
  const h = blocks[0];
  assert.equal(h.type, "heading");
  assert.equal(h.id, "printer-setup");

  const tbl = blocks[1];
  assert.equal(tbl.type, "table");
  assert.equal(tbl.headers.length, 2);
  assert.equal(tbl.rows.length, 2);
  assert.ok(tbl.rows[1][1].some((t) => t.type === "guide_link" && t.slug === "connect-a-printer" && t.heading === "klipper"));

  const imgPara = blocks[2];
  assert.equal(imgPara.type, "paragraph");
  assert.ok(imgPara.inlines.some((t) => t.type === "image" && t.alt === "Diagram" && t.src === "diagram.png"));

  // Unsafe image schemes stay plain text even when allowImages is true
  const badImg = parseInlineTokens("![x](javascript" + ":alert(1))", 0, { allowImages: true });
  assert.ok(badImg.every((t) => t.type === "text"));
});

test("steps keep counting after bullets under a step", () => {
  const blocks = parseMarkdownBlocks("1. One\n2. Two\n   - a\n   - b\n3. Three\n\n- plain");
  assert.deepEqual(
    blocks.map((b) => (b.type === "ol" ? `ol ${b.start ?? 1} x${b.items.length}` : b.type === "ul" ? `ul ${b.sub ? "sub" : "top"} x${b.items.length}` : b.type)),
    ["ol 1 x2", "ul sub x2", "ol 3 x1", "ul top x1"],
  );
});

test("slugifyHeading and help focus helpers round-trip cleanly", () => {
  assert.equal(slugifyHeading("Bambu Lab (LAN Only + Developer Mode)"), "bambu-lab-lan-only-developer-mode");
  assert.equal(formatHelpFocus("connect-a-printer", "bambu-lab"), "help:connect-a-printer#bambu-lab");
  assert.deepEqual(parseHelpFocus("help:connect-a-printer#bambu-lab"), {
    slug: "connect-a-printer",
    heading: "bambu-lab",
  });
  assert.deepEqual(parseHelpFocus("getting-started"), { slug: "getting-started" });
});

test("every docs/guide/*.md link and every app openHelp target resolves to an existing guide and heading", () => {
  const guides = loadDiskGuides();
  assert.ok(guides.length >= 5, `expected at least 5 guides in docs/guide, got ${guides.length}`);

  const grouped = groupGuides(guides);
  assert.ok(grouped.length >= 2);
  assert.ok(filterGuides(guides, "getting started").some((g) => g.slug === "getting-started"));

  const errors = validateGuidesAndTargets(guides, Object.values(HELP_LINK_TARGETS));
  assert.deepEqual(errors, [], `Broken help links found:\n${errors.join("\n")}`);
});

test("validateGuidesAndTargets catches missing guides and missing heading anchors", () => {
  const sample = parseGuideDoc("demo", "# Demo\n\n## Real heading\n\nSee [bad](nope.md) and [anchor](demo.md#missing).");
  const errors = validateGuidesAndTargets(
    [sample],
    [{ label: "Test button", slug: "demo", heading: "does-not-exist" }],
  );
  assert.equal(errors.length, 3);
});
