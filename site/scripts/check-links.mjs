#!/usr/bin/env node
/**
 * Checks:
 * 1. Every internal link in site/dist/**.html resolves to an output file or _redirects rule.
 * 2. Every release file URL responds with HTTP 200 or 302.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const siteDir = resolve(here, "..");
const distDir = join(siteDir, "dist");

function walkHtml(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkHtml(full, out);
    else if (name.endsWith(".html")) out.push(full);
  }
  return out;
}

const redirects = new Set();
const redirectsPath = join(distDir, "_redirects");
if (existsSync(redirectsPath)) {
  for (const line of readFileSync(redirectsPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const from = trimmed.split(/\s+/)[0];
    if (from) redirects.add(from.replace(/\/+$/, "") || "/");
  }
}

const htmlFiles = walkHtml(distDir);
const brokenInternal = [];
const releaseUrls = new Set();

for (const file of htmlFiles) {
  const html = readFileSync(file, "utf8");
  for (const m of html.matchAll(/\b(?:href|src)="([^"]+)"/g)) {
    const raw = m[1];
    if (/^https:\/\/.*\/releases\/(?:tag|download)\//.test(raw)) {
      releaseUrls.add(raw);
      continue;
    }
    if (raw.startsWith("http://") || raw.startsWith("https://") || raw.startsWith("mailto:") || raw.startsWith("#") || raw.startsWith("data:")) {
      continue;
    }
    const clean = raw.split("#")[0].split("?")[0];
    if (!clean) continue;
    const norm = clean.replace(/\/+$/, "") || "/";
    if (redirects.has(norm)) continue;

    const candidates = [
      join(distDir, clean),
      join(distDir, clean, "index.html"),
      join(distDir, `${clean}.html`),
    ];
    if (!candidates.some((c) => existsSync(c))) {
      brokenInternal.push(`${file.replace(distDir, "")}: ${raw}`);
    }
  }
}

console.log(`Checked ${htmlFiles.length} HTML files.`);
if (brokenInternal.length) {
  console.error("Broken internal links:\n" + brokenInternal.map((x) => `  ${x}`).join("\n"));
  process.exit(1);
}
console.log("All internal links OK.");

if (process.env.SKIP_NETWORK === "1") {
  console.log(`Skipping network check for ${releaseUrls.size} release URLs (SKIP_NETWORK=1).`);
  process.exit(0);
}

const brokenRelease = [];
for (const url of releaseUrls) {
  try {
    const res = await fetch(url, { method: "HEAD", redirect: "manual" });
    if (res.status !== 200 && res.status !== 302) {
      brokenRelease.push(`${res.status} ${url}`);
    } else {
      console.log(`  ${res.status} ${url}`);
    }
  } catch (e) {
    brokenRelease.push(`ERR ${url}: ${e.message}`);
  }
}

if (brokenRelease.length) {
  console.error("Broken release URLs:\n" + brokenRelease.map((x) => `  ${x}`).join("\n"));
  process.exit(1);
}
console.log(`All ${releaseUrls.size} release URLs returned 200 or 302.`);
