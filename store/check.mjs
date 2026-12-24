#!/usr/bin/env node
// Validates App Store and Google Play listing texts under store/.
// Usage: node store/check.mjs
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appleDir = join(here, "apple", "en-US");
const googleDir = join(here, "google", "en-US");

const errors = [];
const fail = (msg) => errors.push(msg);

function readField(dir, file) {
  const full = join(dir, file);
  if (!existsSync(full)) {
    fail(`Missing required file: ${full}`);
    return "";
  }
  return readFileSync(full, "utf8").trim();
}

const apple = {
  name: readField(appleDir, "name.txt"),
  subtitle: readField(appleDir, "subtitle.txt"),
  promotional_text: readField(appleDir, "promotional_text.txt"),
  keywords: readField(appleDir, "keywords.txt"),
  description: readField(appleDir, "description.txt"),
  whats_new: readField(appleDir, "whats_new.txt"),
  support_url: readField(appleDir, "support_url.txt"),
  marketing_url: readField(appleDir, "marketing_url.txt"),
  privacy_policy_url: readField(appleDir, "privacy_policy_url.txt"),
  review_notes: readField(appleDir, "review_notes.txt"),
};

const google = {
  title: readField(googleDir, "title.txt"),
  short_description: readField(googleDir, "short_description.txt"),
  full_description: readField(googleDir, "full_description.txt"),
  release_notes: readField(googleDir, "release_notes.txt"),
};

// 1. Character and byte limits
const charLimits = [
  ["apple/name", apple.name, 30],
  ["apple/subtitle", apple.subtitle, 30],
  ["apple/promotional_text", apple.promotional_text, 170],
  ["apple/description", apple.description, 4000],
  ["apple/whats_new", apple.whats_new, 4000],
  ["google/title", google.title, 30],
  ["google/short_description", google.short_description, 80],
  ["google/full_description", google.full_description, 4000],
  ["google/release_notes", google.release_notes, 500],
];

for (const [label, text, max] of charLimits) {
  if (!text) fail(`${label}: file is empty`);
  if ([...text].length > max) {
    fail(`${label}: ${[...text].length} chars exceeds limit of ${max}`);
  }
}

// Apple keywords: 100 UTF-8 bytes, comma-separated, no spaces, no word in name or subtitle
const kwBytes = Buffer.byteLength(apple.keywords, "utf8");
if (!apple.keywords) fail("apple/keywords: file is empty");
if (kwBytes > 100) fail(`apple/keywords: ${kwBytes} bytes exceeds 100-byte limit`);
if (/\s/.test(apple.keywords)) fail("apple/keywords: must not contain spaces (use commas without spaces)");
const titleWords = new Set(
  `${apple.name} ${apple.subtitle}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
);
const kwList = apple.keywords.split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
const kwSeen = new Set();
for (const kw of kwList) {
  if (titleWords.has(kw)) {
    fail(`apple/keywords: "${kw}" is already in Apple name or subtitle`);
  }
  if (kwSeen.has(kw)) {
    fail(`apple/keywords: duplicate keyword "${kw}"`);
  }
  kwSeen.add(kw);
}

// 2. URL checks
for (const [label, url] of [
  ["apple/support_url", apple.support_url],
  ["apple/marketing_url", apple.marketing_url],
  ["apple/privacy_policy_url", apple.privacy_policy_url],
]) {
  if (!/^https:\/\/spoolbook\.net(\/|$)/.test(url)) {
    fail(`${label}: expected https://spoolbook.net URL, got "${url}"`);
  }
}

// 3. First lines must mention computer app + spoolbook.net + offline demo
for (const [label, text] of [
  ["apple/description", apple.description],
  ["google/full_description", google.full_description],
]) {
  const firstPara = text.split(/\n\s*\n/)[0] || "";
  if (!/computer/i.test(firstPara) || !/spoolbook\.net/i.test(firstPara)) {
    fail(`${label}: first paragraph must state that the app needs SpoolBook on a computer (spoolbook.net)`);
  }
  if (!/demo/i.test(firstPara)) {
    fail(`${label}: first paragraph must state that the demo works without a server`);
  }
  if (!text.includes("Not made by or connected to these companies.")) {
    fail(`${label}: missing required disclaimer "Not made by or connected to these companies."`);
  }
}

if (!/Try the demo/i.test(apple.review_notes)) {
  fail('apple/review_notes: must explain how to use "Try the demo" without a server');
}

// 4. Printer/slicer brand names must NOT appear in name, subtitle, title, or keywords
const brandRegex = /\b(bambu|anycubic|creality|prusa|klipper|moonraker|octoprint|elegoo|orca|orcaslicer|voron|qidi|flashforge)\b/i;
for (const [label, text] of [
  ["apple/name", apple.name],
  ["apple/subtitle", apple.subtitle],
  ["apple/keywords", apple.keywords],
  ["google/title", google.title],
]) {
  const m = text.match(brandRegex);
  if (m) fail(`${label}: brand name "${m[0]}" is not allowed in title/subtitle/keywords`);
}

// 5. Forbidden marketing hype, prices, emojis, unbuilt features, and private data across all fields
const allFields = [
  ...Object.entries(apple).map(([k, v]) => [`apple/${k}`, v]),
  ...Object.entries(google).map(([k, v]) => [`google/${k}`, v]),
];

const forbiddenPatterns = [
  [/\bbest\b/i, 'forbidden word "best"'],
  [/#1\b|\bnumber one\b/i, 'forbidden claim "#1"'],
  [/\$\d|\bUSD\b|\bEUR\b|\bGBP\b/i, "price or currency amount"],
  [/\p{Extended_Pictographic}/u, "emoji character"],
  [/\bshopping mode\b/i, 'unbuilt feature "Shopping mode"'],
  [/\bfailover\b/i, 'unbuilt feature "failover"'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, "email address (private data)"],
  [/\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/, "phone number (private data)"],
  [/\/Users\/(?!you\b)[A-Za-z0-9._-]+/, "local macOS user path (private data)"],
  [/\bDEVELOPMENT_TEAM\s*=\s*[A-Z0-9]{10}\b/, "Apple Team ID (private data)"],
];

for (const [label, text] of allFields) {
  for (const [rx, reason] of forbiddenPatterns) {
    const m = text.match(rx);
    if (m) {
      fail(`${label}: contains ${reason} ("${m[0]}")`);
    }
  }
}

// 6. Google Play text must not claim iOS-only local-network discovery or blanket "no tracking"
if (/automatic local-network discovery/i.test(google.full_description)) {
  fail('google/full_description: Android does not implement automatic local-network discovery');
}
if (/\bno tracking\b/i.test(google.full_description)) {
  fail('google/full_description: must disclose ML Kit technical diagnostics instead of claiming "no tracking"');
}

// 7. Every proof file path cited in store/README.md must exist in the repository
const repoRoot = join(here, "..");
const readmePath = join(here, "README.md");
if (existsSync(readmePath)) {
  const readme = readFileSync(readmePath, "utf8");
  const tableLines = readme.split("\n").filter((l) => l.startsWith("|") && !l.startsWith("|---") && !l.startsWith("| Claimed feature"));
  for (const line of tableLines) {
    const matches = line.matchAll(/`((?:ios|android|app|site|crates|store)\/[^`]+)`/g);
    for (const m of matches) {
      const rel = m[1];
      if (!existsSync(join(repoRoot, rel))) {
        fail(`store/README.md: cited proof file does not exist: ${rel}`);
      }
    }
  }
}

if (errors.length) {
  console.error(`store/check.mjs failed (${errors.length}):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(
  `store/check.mjs passed: Apple (${apple.name.length}/30 name, ${apple.subtitle.length}/30 subtitle, ` +
    `${kwBytes}/100 kw bytes, ${apple.promotional_text.length}/170 promo, ${apple.description.length}/4000 desc) ` +
    `and Google (${google.title.length}/30 title, ${google.short_description.length}/80 short, ` +
    `${google.full_description.length}/4000 full, ${google.release_notes.length}/500 notes).`
);
