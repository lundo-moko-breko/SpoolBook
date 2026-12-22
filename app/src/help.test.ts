import assert from "node:assert/strict";
import test from "node:test";
import { filterHelpTopics, HELP_TOPICS } from "./help.ts";

test("HELP_TOPICS contains the starter topics with unique ids", () => {
  assert.equal(HELP_TOPICS.length, 8);
  const ids = new Set(HELP_TOPICS.map((t) => t.id));
  assert.equal(ids.size, HELP_TOPICS.length);
  for (const t of HELP_TOPICS) {
    assert.ok(t.title.trim().length > 0);
    assert.ok(t.body.trim().length > 0);
  }
});

test("filterHelpTopics returns all topics when query is blank", () => {
  assert.equal(filterHelpTopics(HELP_TOPICS, "").length, HELP_TOPICS.length);
  assert.equal(filterHelpTopics(HELP_TOPICS, "   ").length, HELP_TOPICS.length);
});

test("filterHelpTopics matches case-insensitively across title, body, and tags", () => {
  // Title match
  const lore = filterHelpTopics(HELP_TOPICS, "WHAT LORE");
  assert.ok(lore.some((t) => t.id === "what-lore-is"));

  // Body match (macOS 27.2+ stale entries)
  const mac = filterHelpTopics(HELP_TOPICS, "27.2 stale");
  assert.deepEqual(mac.map((t) => t.id), ["macos-local-network"]);

  // Tag match (SIEM / syslog)
  const siem = filterHelpTopics(HELP_TOPICS, "SIEM");
  assert.deepEqual(siem.map((t) => t.id), ["syslog-siem"]);

  // Tag match (cmd+l shortcut)
  const drawer = filterHelpTopics(HELP_TOPICS, "cmd+l");
  assert.deepEqual(drawer.map((t) => t.id), ["wizard-icon-lore-drawer"]);

  // Phone + Hub
  const phone = filterHelpTopics(HELP_TOPICS, "iphone hub");
  assert.deepEqual(phone.map((t) => t.id), ["phone-and-hub"]);
  assert.match(phone[0].body, /Settings › Devices › "Pair a phone, tablet or Familiar"/);

  // OS permissions / This computer
  const perms = filterHelpTopics(HELP_TOPICS, "this computer keychain");
  assert.deepEqual(perms.map((t) => t.id), ["os-permissions"]);

  // Keep awake
  const awake = filterHelpTopics(HELP_TOPICS, "keep awake sleep hub");
  assert.deepEqual(awake.map((t) => t.id), ["keep-awake"]);

  // Print log finished-print picture
  const printLog = filterHelpTopics(HELP_TOPICS, "finished-print picture");
  assert.deepEqual(printLog.map((t) => t.id), ["print-log"]);
});

test("filterHelpTopics returns empty array when nothing matches", () => {
  assert.deepEqual(filterHelpTopics(HELP_TOPICS, "nonexistent-xyz-topic"), []);
});
