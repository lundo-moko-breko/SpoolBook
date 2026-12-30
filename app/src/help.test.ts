import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { filterHelpTopics, HELP_TOPICS } from "./help.ts";
import {
  extractGlossaryEntries,
  filterGlossary,
  filterGuides,
  formatHelpFocus,
  groupGuides,
  GUIDE_GROUPS,
  parseFrontMatter,
  parseGuideDoc,
  parseHelpFocus,
  sortGuides,
  validateGuideFrontMatter,
  validateGuideOrdering,
  validateGuidesAndTargets,
} from "./guides.pure.ts";
import { HELP_LINK_TARGETS } from "./helpTargets.ts";
import { parseInlineTokens, parseMarkdownBlocks, slugifyHeading } from "./notes.pure.ts";
import { findStaleSettingsBreadcrumbs } from "./settingsPages.pure.ts";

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

test("YAML front matter assigns chapter and order without code changes", () => {
  const raw = [
    "---",
    "chapter: how-to",
    "order: 25",
    "title: How to dry wet filament",
    "---",
    "",
    "# Ignored heading",
    "",
    "Dry your spools before printing.",
  ].join("\n");

  const { meta } = parseFrontMatter(raw);
  assert.equal(meta.chapter, "how-to");
  assert.equal(meta.order, "25");

  const doc = parseGuideDoc("dry-filament", raw);
  assert.equal(doc.group, "how-to");
  assert.equal(doc.order, 25);
  assert.equal(doc.title, "How to dry wet filament");

  const docEarly = parseGuideDoc("a", "---\nchapter: how-to\norder: 10\n---\n\n# A\n\nBody.");
  const sorted = sortGuides([doc, docEarly]);
  assert.deepEqual(sorted.map((d) => d.slug), ["a", "dry-filament"]);
});

test("GUIDE_GROUPS defines the 6 canonical chapters in order", () => {
  assert.deepEqual(
    GUIDE_GROUPS.map((g) => g.id),
    ["start-here", "everyday-use", "how-to", "something-doesnt-work", "words-we-use", "credits"],
  );
});

test("every docs/guide/*.md link and every app openHelp target resolves, with valid chapters and breadcrumbs", () => {
  const guides = loadDiskGuides();
  assert.ok(guides.length >= 20, `expected at least 20 guides in docs/guide, got ${guides.length}`);

  const grouped = groupGuides(guides);
  assert.ok(grouped.length >= 5);
  assert.ok(filterGuides(guides, "getting started").some((g) => g.slug === "getting-started"));

  // Glossary extraction & search
  const glossaryDoc = guides.find((g) => g.slug === "words-we-use");
  assert.ok(glossaryDoc, "Expected words-we-use glossary guide");
  const glossaryEntries = extractGlossaryEntries(glossaryDoc);
  assert.ok(glossaryEntries.length >= 8);
  assert.ok(filterGlossary(glossaryEntries, "familiar").some((e) => e.id === "familiar"));

  // Every guide has valid front matter (chapter + positive integer order), no duplicate orders,
  // no stale Settings › breadcrumbs, and every referenced SVG diagram exists in docs/guide/.
  const files = readdirSync(GUIDE_DIR).filter((f) => f.endsWith(".md"));
  for (const file of files) {
    const slug = basename(file, ".md").toLowerCase();
    const raw = readFileSync(join(GUIDE_DIR, file), "utf8");
    const fmErrors = validateGuideFrontMatter(slug, raw);
    assert.deepEqual(fmErrors, [], `Invalid front matter in docs/guide/${file}:\n${fmErrors.join("\n")}`);
    const stale = findStaleSettingsBreadcrumbs(raw);
    assert.deepEqual(stale, [], `Stale Settings › breadcrumb in docs/guide/${file}: ${JSON.stringify(stale)}`);
    for (const m of raw.matchAll(/!\[[^\]]*\]\(([^)]+\.svg)\)/gi)) {
      const svgFile = basename(m[1]);
      assert.ok(
        readdirSync(GUIDE_DIR).includes(svgFile),
        `docs/guide/${file} references missing SVG diagram "${svgFile}" in docs/guide/`,
      );
    }
  }
  const orderErrors = validateGuideOrdering(guides);
  assert.deepEqual(orderErrors, [], `Duplicate guide order values:\n${orderErrors.join("\n")}`);

  const errors = validateGuidesAndTargets(guides, Object.values(HELP_LINK_TARGETS));
  assert.deepEqual(errors, [], `Broken help links found:\n${errors.join("\n")}`);
});

test("validateGuideFrontMatter and validateGuideOrdering reject invalid chapters, missing orders, and duplicates", () => {
  assert.ok(validateGuideFrontMatter("bad", "---\nchapter: nope\norder: 10\n---\n# Bad").length > 0);
  assert.ok(validateGuideFrontMatter("bad", "---\nchapter: how-to\n---\n# Bad").length > 0);
  assert.ok(validateGuideFrontMatter("bad", "---\nchapter: how-to\norder: abc\n---\n# Bad").length > 0);
  assert.deepEqual(validateGuideFrontMatter("ok", "---\nchapter: how-to\norder: 10\n---\n# Ok"), []);

  const a = parseGuideDoc("a", "---\nchapter: how-to\norder: 10\n---\n# A");
  const b = parseGuideDoc("b", "---\nchapter: how-to\norder: 10\n---\n# B");
  assert.equal(validateGuideOrdering([a, b]).length, 1);
});

test("validateGuidesAndTargets catches missing guides and missing heading anchors", () => {
  const sample = parseGuideDoc("demo", "# Demo\n\n## Real heading\n\nSee [bad](nope.md) and [anchor](demo.md#missing).");
  const errors = validateGuidesAndTargets(
    [sample],
    [{ label: "Test button", slug: "demo", heading: "does-not-exist" }],
  );
  assert.equal(errors.length, 3);
});

test("bold UI labels in docs/guide/*.md match strings in app/src (outside documented third-party/prose exceptions)", () => {
  const appSrcDir = resolve(here);
  const srcParts: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if ((entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) && !entry.name.endsWith(".test.ts")) {
        srcParts.push(readFileSync(full, "utf8"));
      }
    }
  };
  walk(appSrcDir);
  // The Mac app's own menu is made in Rust.
  srcParts.push(readFileSync(resolve(here, "../src-tauri/src/background.rs"), "utf8"));
  const appSourceLower = srcParts.join("\n").toLowerCase();

  // Documented non-SpoolBook UI strings: other apps' menus (macOS, Windows, Tailscale, OrcaSlicer,
  // Bambu printer menus, pvvx flasher), prose emphasis, and troubleshooting cause headings.
  const ALLOWED_NON_APP_BOLD = new Set<string>([
    "more info",
    "run anyway",
    "lan only",
    "lan mode liveview",
    "dns",
    "add nameserver",
    "custom",
    "restrict to search domain",
    "vpn on demand",
    "magicdns",
    "system settings → privacy & security → bluetooth",
    "system settings",
    "privacy & security",
    "do activation",
    "custom firmware",
    "start flashing",
    "advertising type",
    "advertising interval",
    "measure interval",
    "le long range",
    "send config",
    "battery level",
    "pvvx",
    "bthome v2",
    "switchbot",
    "xiaomi mijia thermometer 2 (lywsd03mmc)",
    "conventional revisions",
    "2025+ `b1.5` / `b1.6` revisions",
    "always keep on this device",
    "kobra 4",
    "anycubic printers with rinkhals",
    "voron, ratrig, flsun (s1 / t1 / v400), snapmaker u1",
    "spoolbook does not have a built-in tailscale feature yet",
    "option 1",
    "security note",
    "set up a tailscale subnet router at home",
    "set the hub's address in spoolbook",
    "if you use a home dns name, add split dns in tailscale",
    "turn on vpn on demand on iphone",
    "watch out for public wi-fi address clashes",
    "we have not tested this setup end to end yet",
    "same subnet router + split dns setup",
    "tailscale on both computers",
    "what familiars do today",
    "start, pause, or stop prints",
    "test times out or fails",
    "bambu lab rejects the access code",
    "bambu lab shows status, but starting a print fails",
    "moonraker connection refused",
    "camera not enabled on the printer",
    "another app is holding the camera stream",
    "camera watch model not downloaded yet",
    "camera watch is paused or sensitivity is too low",
    "cloud drive still syncing",
    "two computers edited the same record offline",
    "drive not connected",
    "folder moved or renamed",
    "destination not enabled",
    "quiet hours active",
    "os notification permission off",
    "phone not subscribed to the ntfy topic",
    "hub computer went to sleep or spoolbook is closed",
    "sharing is turned off",
    "different network",
    "firewall blocking incoming connections",
    "os local network permission (macos)",
    "wrong ip address or dhcp change",
    "lan only / developer mode turned off (bambu lab)",
    "different wi-fi network or vlan",
    "slicer path not detected",
    "hub is off",
    "slicer needs a restart",
    '"customized preset" pop-up in bambu/orca',
    "labels for places and printers",
    "manual snapshots",
    "anyone who knows or guesses your topic name can read messages posted to it",
    "tried by us",
    "should work",
    "check if it runs klipper and moonraker",
    "add it as a custom printer",
    "if your printer cannot connect directly yet",
    "test fails in orcaslicer",
    "wrong address when slicing from another computer",
    "401 / unauthorized after regenerating a key",
    "port 7130 or firewall blocked",
    // Dynamic count label from SpoolsView.tsx ("Apply to {N} spools").
    "apply to 4 spools",
  ]);

  const missing: string[] = [];
  for (const file of readdirSync(GUIDE_DIR).filter((f) => f.endsWith(".md"))) {
    const raw = readFileSync(join(GUIDE_DIR, file), "utf8");
    for (const m of raw.matchAll(/\*\*([^*\n]+)\*\*/g)) {
      const full = m[1].trim().replace(/[.,:;!?]+$/, "");
      if (!full) continue;
      const segments = full.includes("›") ? full.split("›").map((s) => s.trim()) : [full];
      for (const seg of segments) {
        const clean = seg.replace(/[.,:;!?]+$/, "").trim();
        if (!clean) continue;
        const lower = clean.toLowerCase();
        if (ALLOWED_NON_APP_BOLD.has(lower)) continue;
        if (!appSourceLower.includes(lower)) {
          missing.push(`${file}: **${clean}** (in "${full}")`);
        }
      }
    }
  }
  assert.deepEqual(missing, [], `Unknown bold UI labels in docs/guide:\n${missing.join("\n")}`);
});

const APP_SCREENS_DIR = resolve(here, "..", "public", "help", "screens");
const SITE_SCREENS_DIR = resolve(here, "..", "..", "site", "public", "help", "screens");
const SCREENSHOT_SCRIPT = resolve(here, "..", "..", "site", "scripts", "help-screenshots.mjs");
const MAX_APP_SCREENSHOT_BYTES = 600 * 1024;

function collectGuideScreenshotRefs(): { file: string; alt: string; src: string; name: string }[] {
  const refs: { file: string; alt: string; src: string; name: string }[] = [];
  for (const file of readdirSync(GUIDE_DIR).filter((f) => f.endsWith(".md"))) {
    const raw = readFileSync(join(GUIDE_DIR, file), "utf8");
    for (const m of raw.matchAll(/!\[([^\]]*)\]\((\/help\/screens\/[^)\s]+)\)/gi)) {
      const alt = m[1].trim();
      const src = m[2].trim();
      const nameMatch = src.match(/^\/help\/screens\/([a-z0-9-]+)\.webp$/i);
      refs.push({ file, alt, src, name: nameMatch ? nameMatch[1].toLowerCase() : "" });
    }
  }
  return refs;
}

test("help guide screenshots stay within 8 spots, have alt text, and match site/scripts/help-screenshots.mjs", () => {
  const refs = collectGuideScreenshotRefs();
  assert.ok(refs.length >= 1 && refs.length <= 8, `Expected 1..8 help screenshots across docs/guide, found ${refs.length}`);

  const scriptSrc = readFileSync(SCREENSHOT_SCRIPT, "utf8");
  const scriptNames = new Set(
    [...scriptSrc.matchAll(/name:\s*["']([a-z0-9-]+)["']/gi)].map((m) => m[1].toLowerCase()),
  );

  for (const ref of refs) {
    assert.ok(
      ref.name.length > 0,
      `docs/guide/${ref.file} must use canonical /help/screens/<name>.webp (got ${ref.src}) so both light and dark themes render`,
    );
    assert.ok(
      ref.alt.length >= 10,
      `docs/guide/${ref.file} screenshot ${ref.src} needs descriptive alt text`,
    );
    assert.ok(
      scriptNames.has(ref.name),
      `docs/guide/${ref.file} references "${ref.name}" which is not defined in site/scripts/help-screenshots.mjs`,
    );
  }
});

test(
  "every referenced help screenshot exists in light and dark themes and stays under 600 KB",
  {
    skip: !existsSync(APP_SCREENS_DIR)
      ? "Skipped until site/scripts/help-screenshots.mjs generates app/public/help/screens/"
      : false,
  },
  () => {
    const refs = collectGuideScreenshotRefs();
    const uniqueNames = [...new Set(refs.map((r) => r.name))];
    const missing: string[] = [];
    for (const name of uniqueNames) {
      for (const mode of ["light", "dark"] as const) {
        const filename = `${name}-${mode}.webp`;
        if (!existsSync(join(APP_SCREENS_DIR, filename))) missing.push(`app/public/help/screens/${filename}`);
        if (!existsSync(join(SITE_SCREENS_DIR, filename))) missing.push(`site/public/help/screens/${filename}`);
      }
    }
    assert.deepEqual(missing, [], `Missing generated help screenshots:\n${missing.join("\n")}`);

    let totalBytes = 0;
    for (const f of readdirSync(APP_SCREENS_DIR).filter((x) => x.endsWith(".webp"))) {
      totalBytes += statSync(join(APP_SCREENS_DIR, f)).size;
    }
    assert.ok(
      totalBytes <= MAX_APP_SCREENSHOT_BYTES,
      `app/public/help/screens total size is ${totalBytes} bytes (max ${MAX_APP_SCREENSHOT_BYTES})`,
    );
  },
);
