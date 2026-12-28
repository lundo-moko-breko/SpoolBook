#!/usr/bin/env node
/**
 * Generates docs/credits.generated.json and CREDITS.md from:
 *   - Cargo workspace (`cargo metadata --locked --format-version 1`)
 *   - STEP helper (`crates/spoolbook-step/Cargo.toml`)
 *   - Frontend npm runtime packages (`app/package-lock.json` + `app/package.json`)
 *   - Curated project/data/artwork list (`docs/credits-curated.json`)
 *
 * Excludes build-only and dev/test-only dependencies. Reads full license and
 * copyright texts directly from the installed package directories and
 * deduplicates identical texts so each unique text is stored once. When a
 * package declares an SPDX license without shipping a license file, links it
 * to the standard text of the declared license (preferring MIT or Apache-2.0
 * where dual-licensed) and records the authors from its manifest.
 *
 * Usage:
 *   node scripts/make-credits.mjs           # regenerate credits.generated.json + CREDITS.md
 *   node scripts/make-credits.mjs --check   # verify generated files match lockfiles and curated list
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const OUT_FILE = join(ROOT, "docs", "credits.generated.json");
const CURATED_FILE = join(ROOT, "docs", "credits-curated.json");
const CREDITS_MD_FILE = join(ROOT, "CREDITS.md");

const LICENSE_FILE_RE = /^(licen[cs]e|copying|notice|copyright|unlicense)(\b|[._-]|$)/i;
const BINARY_EXT_RE = /\.(png|jpg|jpeg|gif|webp|ico|pdf|woff2?|ttf|otf|wasm|bin|exe|dll|so|dylib)$/i;

/**
 * Standard licenses generally recognized as compatible with AGPL-3.0.
 * Anything outside this list is reported in `audit.agplReview` for human review
 * unless explicitly recorded in `REVIEWED_AGPL_LICENSES`.
 */
const AGPL3_COMPATIBLE_TOKENS = new Set([
  "MIT",
  "Apache-2.0",
  "Apache-2.0 WITH LLVM-exception",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "Zlib",
  "BSL-1.0",
  "CC0-1.0",
  "Unlicense",
  "0BSD",
  "Unicode-3.0",
  "Unicode-DFS-2016",
  "MPL-2.0",
  "LGPL-2.1-only",
  "LGPL-2.1-or-later",
  "LGPL-3.0-only",
  "LGPL-3.0-or-later",
  "GPL-3.0-only",
  "GPL-3.0-or-later",
  "AGPL-3.0-only",
  "AGPL-3.0-or-later",
  "CDLA-Permissive-2.0",
  "MIT-0",
  "LGPL-2.1-only WITH OCCT-exception-1.0",
]);

/**
 * Packages whose license expression is non-standard SPDX but has been manually
 * reviewed and confirmed compatible with AGPL-3.0.
 */
const REVIEWED_AGPL_LICENSES = {
  "npm:rgbcolor@1.0.1": {
    chosen: "MIT",
    reason: "Used under MIT (dual-licensed MIT OR SEE LICENSE IN FEEL-FREE.md).",
  },
};

/**
 * Standard license texts (without per-package copyright lines) used when a
 * package declares an SPDX license in its manifest but does not ship a license
 * file. The package's manifest authors are recorded alongside the package.
 */
const STANDARD_LICENSE_TEXTS = {
  MIT: {
    title: "MIT License (standard SPDX text)",
    text: `MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`,
  },
  "BSD-3-Clause": {
    title: "BSD 3-Clause License (standard SPDX text)",
    text: `BSD 3-Clause License

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE, ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`,
  },
  "BSD-2-Clause": {
    title: "BSD 2-Clause License (standard SPDX text)",
    text: `BSD 2-Clause License

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE, ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`,
  },
  ISC: {
    title: "ISC License (standard SPDX text)",
    text: `ISC License

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`,
  },
};

function normalizeText(raw) {
  return raw
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .trim();
}

function sha256(str) {
  return createHash("sha256").update(str, "utf8").digest("hex");
}

function fileHash(filePath) {
  return sha256(readFileSync(filePath, "utf8")).slice(0, 16);
}

function normalizeUrl(raw) {
  if (!raw) return "";
  if (typeof raw === "object") raw = raw.url || "";
  let u = String(raw).trim();
  if (!u) return "";
  u = u.replace(/^git\+/, "").replace(/\.git$/, "");
  if (u.startsWith("git://github.com/")) u = "https://github.com/" + u.slice("git://github.com/".length);
  if (u.startsWith("ssh://git@github.com/")) u = "https://github.com/" + u.slice("ssh://git@github.com/".length);
  if (u.startsWith("github:")) u = "https://github.com/" + u.slice("github:".length);
  if (/^https?:\/\//i.test(u)) return u;
  return "";
}

function formatNpmPerson(p) {
  if (!p) return "";
  if (typeof p === "string") return p.trim();
  if (typeof p === "object") {
    const name = (p.name || "").trim();
    const email = (p.email || "").trim();
    if (name && email) return `${name} <${email}>`;
    return name || email;
  }
  return "";
}

function normalizeAuthors(rawList) {
  const out = [];
  const seen = new Set();
  for (const item of rawList || []) {
    const s = formatNpmPerson(item);
    if (s && !seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  return out;
}

/**
 * Picks a single canonical SPDX license ID from a license expression for
 * packages without a shipped license file, preferring MIT or Apache-2.0 when
 * dual-licensed.
 */
function pickFallbackLicenseId(expr) {
  if (!expr || typeof expr !== "string") return null;
  const cleaned = expr.replace(/[()]/g, " ").trim();
  const choices = cleaned
    .split(/\s+(?:OR|\/)\s+|\s*\/\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);
  if (choices.includes("MIT")) return "MIT";
  if (choices.includes("Apache-2.0")) return "Apache-2.0";
  return choices[0] || null;
}

/**
 * Evaluates a simple SPDX expression (parentheses, OR, AND, `/`) against
 * `AGPL3_COMPATIBLE_TOKENS`. Returns true only when the expression is clearly
 * satisfied by known AGPL-3.0-compatible tokens.
 */
export function isClearlyAgpl3Compatible(expr) {
  if (!expr || typeof expr !== "string") return false;
  const cleaned = expr.trim().replace(/\s*\/\s*/g, " OR ");
  if (!cleaned) return false;

  const tokens = [];
  let i = 0;
  while (i < cleaned.length) {
    if (/\s/.test(cleaned[i])) {
      i++;
      continue;
    }
    if (cleaned[i] === "(" || cleaned[i] === ")") {
      tokens.push(cleaned[i]);
      i++;
      continue;
    }
    let j = i;
    while (j < cleaned.length && !/[\s()]/.test(cleaned[j])) j++;
    const word = cleaned.slice(i, j);
    if (word === "AND" || word === "OR") {
      tokens.push(word);
    } else if (word === "WITH" && tokens.length > 0) {
      let k = j;
      while (k < cleaned.length && /\s/.test(cleaned[k])) k++;
      let m = k;
      while (m < cleaned.length && !/[\s()]/.test(cleaned[m])) m++;
      const exc = cleaned.slice(k, m);
      tokens[tokens.length - 1] = `${tokens[tokens.length - 1]} WITH ${exc}`;
      j = m;
    } else {
      tokens.push(word);
    }
    i = j;
  }

  let pos = 0;
  function parseOr() {
    let val = parseAnd();
    while (tokens[pos] === "OR") {
      pos++;
      const rhs = parseAnd();
      val = val || rhs;
    }
    return val;
  }
  function parseAnd() {
    let val = parsePrimary();
    while (tokens[pos] === "AND") {
      pos++;
      const rhs = parsePrimary();
      val = val && rhs;
    }
    return val;
  }
  function parsePrimary() {
    if (tokens[pos] === "(") {
      pos++;
      const val = parseOr();
      if (tokens[pos] === ")") pos++;
      return val;
    }
    const tok = tokens[pos++];
    if (!tok) return false;
    return AGPL3_COMPATIBLE_TOKENS.has(tok);
  }

  const ok = parseOr();
  return ok && pos === tokens.length;
}

function readLicenseFiles(pkgDir, explicitLicenseFile) {
  if (!pkgDir || !existsSync(pkgDir)) return [];
  const names = new Set();
  try {
    for (const entry of readdirSync(pkgDir)) {
      if (!LICENSE_FILE_RE.test(entry)) continue;
      if (BINARY_EXT_RE.test(entry)) continue;
      const full = join(pkgDir, entry);
      try {
        const st = statSync(full);
        if (st.isFile() && st.size > 0 && st.size < 512 * 1024) {
          names.add(entry);
        }
      } catch {
        /* skip unreadable */
      }
    }
  } catch {
    /* skip unreadable dir */
  }
  if (explicitLicenseFile) {
    const full = resolve(pkgDir, explicitLicenseFile);
    if (existsSync(full)) {
      try {
        const st = statSync(full);
        if (st.isFile() && st.size > 0 && st.size < 512 * 1024) {
          names.add(explicitLicenseFile);
        }
      } catch {
        /* skip */
      }
    }
  }

  const sorted = [...names].sort((a, b) => a.localeCompare(b));
  const out = [];
  for (const rel of sorted) {
    const full = resolve(pkgDir, rel);
    try {
      const text = normalizeText(readFileSync(full, "utf8"));
      if (text) out.push({ filename: rel, text });
    } catch {
      /* skip */
    }
  }
  return out;
}

function runCargoMetadata(manifestPath) {
  const args = ["metadata", "--locked", "--format-version", "1"];
  if (manifestPath) args.push("--manifest-path", manifestPath);

  const cargoBin = process.env.CARGO || "cargo";
  const stdout = execFileSync(cargoBin, args, {
    cwd: ROOT,
    env: process.env,
    maxBuffer: 64 * 1024 * 1024,
    encoding: "utf8",
  });
  return JSON.parse(stdout);
}

/**
 * Walks Cargo's resolved dependency graph from workspace members following
 * ONLY normal runtime edges (`kind === null`), excluding build-only and
 * dev/test-only crates as well as local workspace members.
 */
function collectRustPackages(manifestPath, scope) {
  const meta = runCargoMetadata(manifestPath);
  const pkgById = new Map(meta.packages.map((p) => [p.id, p]));
  const nodeById = new Map(meta.resolve.nodes.map((n) => [n.id, n]));

  const visited = new Set();
  const queue = [...meta.workspace_members];
  for (const id of queue) visited.add(id);

  while (queue.length > 0) {
    const id = queue.shift();
    const node = nodeById.get(id);
    if (!node) continue;
    for (const dep of node.deps || []) {
      const kinds = dep.dep_kinds || [];
      const hasNormal = kinds.length === 0 || kinds.some((k) => k.kind === null);
      if (!hasNormal) continue;
      if (!visited.has(dep.pkg)) {
        visited.add(dep.pkg);
        queue.push(dep.pkg);
      }
    }
  }

  const out = [];
  for (const id of visited) {
    const pkg = pkgById.get(id);
    if (!pkg || pkg.source === null) continue; // skip local workspace crates
    // Skip proc-macro-only crates (compile-time only, not shipped in binary).
    const targets = pkg.targets || [];
    const isProcMacroOnly =
      targets.length > 0 &&
      targets.every(
        (t) =>
          Array.isArray(t.crate_types) &&
          t.crate_types.length === 1 &&
          t.crate_types[0] === "proc-macro",
      );
    if (isProcMacroOnly) continue;

    const dir = dirname(pkg.manifest_path);
    const license = (pkg.license || "").trim();
    const url =
      normalizeUrl(pkg.repository) ||
      normalizeUrl(pkg.homepage) ||
      `https://crates.io/crates/${pkg.name}`;
    const files = readLicenseFiles(dir, pkg.license_file);
    const authors = normalizeAuthors(pkg.authors);

    out.push({
      name: pkg.name,
      version: pkg.version,
      ecosystem: "rust",
      scopes: [scope],
      license: license || (pkg.license_file ? `See ${pkg.license_file}` : ""),
      authors,
      url,
      files,
    });
  }
  return out;
}

/**
 * Collects runtime npm packages from app/package-lock.json (excluding dev and
 * build-only packages by walking from app/package.json `dependencies`).
 * Versions always come from the lockfile; if the installed `node_modules`
 * version differs from the lockfile, stops with an error so stale license files
 * are never read.
 */
function collectNpmPackages() {
  const appDir = join(ROOT, "app");
  const pkgJson = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(appDir, "package-lock.json"), "utf8"));
  const lockPkgs = lock.packages || {};

  const visitedKeys = new Set();
  const queue = [];

  function resolveDepKey(parentKey, depName) {
    let prefix = parentKey;
    while (true) {
      const candidate = prefix ? `${prefix}/node_modules/${depName}` : `node_modules/${depName}`;
      if (lockPkgs[candidate]) return candidate;
      if (!prefix) return null;
      const idx = prefix.lastIndexOf("/node_modules/");
      prefix = idx >= 0 ? prefix.slice(0, idx) : "";
    }
  }

  for (const depName of Object.keys(pkgJson.dependencies || {})) {
    const key = resolveDepKey("", depName);
    if (key && !visitedKeys.has(key)) {
      visitedKeys.add(key);
      queue.push(key);
    }
  }

  while (queue.length > 0) {
    const key = queue.shift();
    const entry = lockPkgs[key];
    if (!entry) continue;
    const childDeps = {
      ...(entry.dependencies || {}),
      ...(entry.optionalDependencies || {}),
    };
    for (const depName of Object.keys(childDeps)) {
      const childKey = resolveDepKey(key, depName);
      if (childKey && !visitedKeys.has(childKey)) {
        const childEntry = lockPkgs[childKey];
        if (childEntry && !childEntry.dev && !childEntry.devOptional) {
          visitedKeys.add(childKey);
          queue.push(childKey);
        }
      }
    }
  }

  const mismatches = [];
  const out = [];
  for (const key of visitedKeys) {
    const entry = lockPkgs[key];
    const dir = join(appDir, key);
    let localPkg = null;
    try {
      localPkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    } catch {
      /* fallback to lockfile metadata */
    }
    const name = localPkg?.name || key.replace(/^.*node_modules\//, "");
    const lockVersion = entry.version || "";
    if (localPkg?.version && lockVersion && localPkg.version !== lockVersion) {
      mismatches.push(`${name}: installed ${localPkg.version}, lockfile ${lockVersion}`);
    }
    const version = lockVersion || localPkg?.version || "";
    const license =
      entry.license ||
      (typeof localPkg?.license === "string"
        ? localPkg.license
        : localPkg?.license?.type) ||
      "";
    const url =
      normalizeUrl(localPkg?.repository) ||
      normalizeUrl(localPkg?.homepage) ||
      `https://www.npmjs.com/package/${name}`;
    const files = readLicenseFiles(dir, null);
    const authors = normalizeAuthors([
      ...(localPkg?.author ? [localPkg.author] : []),
      ...(Array.isArray(localPkg?.contributors) ? localPkg.contributors : []),
    ]);

    out.push({
      name,
      version,
      ecosystem: "npm",
      scopes: ["app"],
      license: String(license).trim(),
      authors,
      url,
      files,
    });
  }

  if (mismatches.length > 0) {
    throw new Error(
      `Installed app/node_modules differs from app/package-lock.json (${mismatches.join("; ")}). Run \`npm ci\` in app/ first.`,
    );
  }

  return out;
}

/**
 * Generates root `CREDITS.md` directly from `docs/credits-curated.json` so
 * there is a single source of truth between the repository root and the Help
 * book's Credits page.
 */
export function renderCreditsMarkdown(curated) {
  const lines = [];
  lines.push("# Credits");
  lines.push("");
  lines.push(curated.intro);
  lines.push("");
  lines.push("## Used now");
  lines.push("");
  lines.push("| Project | What SpoolBook uses it for | License |");
  lines.push("|---|---|---|");
  for (const p of curated.usedNow) {
    const label = p.url ? `[${p.name}](${p.url})` : p.name;
    lines.push(`| ${label} | ${p.role} | ${p.license} |`);
  }
  lines.push("");
  lines.push("## Planned");
  lines.push("");
  lines.push("Not yet bundled or active in SpoolBook. Listed here so our direction and licenses stay clear before anything ships.");
  lines.push("");
  lines.push("| Project | Planned role | License |");
  lines.push("|---|---|---|");
  for (const p of curated.planned) {
    const label = p.url ? `[${p.name}](${p.url})` : p.name;
    lines.push(`| ${label} | ${p.role} | ${p.license} |`);
  }
  lines.push("");
  lines.push("## Community research");
  lines.push("");
  const researchLinks = curated.research.map((r) => (r.url ? `[${r.name}](${r.url})` : r.name));
  const researchSentence =
    researchLinks.length > 1
      ? `${researchLinks.slice(0, -1).join(", ")}, and ${researchLinks[researchLinks.length - 1]}`
      : researchLinks[0] || "";
  lines.push(`Printer and protocol support also drew on community research from ${researchSentence}.`);
  lines.push("");
  lines.push("## Artwork");
  lines.push("");
  lines.push(curated.artwork.intro);
  lines.push("");
  for (const item of curated.artwork.items) {
    lines.push(`- ${item}`);
  }
  lines.push("");
  lines.push(curated.artwork.note);
  lines.push("");
  lines.push("## Shipped package licenses");
  lines.push("");
  lines.push(
    "Full third-party package lists and deduplicated license texts are generated from the lockfiles into `docs/credits.generated.json` and shown on the Credits page in SpoolBook Help and on spoolbook.net/help/credits.",
  );
  lines.push("");
  lines.push("If one of these projects saves you time, consider supporting it too.");
  lines.push("");
  return lines.join("\n");
}

export function buildCreditsData() {
  const rustApp = collectRustPackages(null, "app");
  const rustStep = collectRustPackages("crates/spoolbook-step/Cargo.toml", "step-helper");
  const npmApp = collectNpmPackages();

  // Merge duplicates (e.g., crate used in both app and step-helper).
  const byKey = new Map();
  for (const pkg of [...rustApp, ...rustStep, ...npmApp]) {
    const key = `${pkg.ecosystem}:${pkg.name}@${pkg.version}`;
    const existing = byKey.get(key);
    if (existing) {
      for (const s of pkg.scopes) {
        if (!existing.scopes.includes(s)) existing.scopes.push(s);
      }
      if (existing.files.length === 0 && pkg.files.length > 0) {
        existing.files = pkg.files;
      }
      if (existing.authors.length === 0 && pkg.authors.length > 0) {
        existing.authors = pkg.authors;
      }
    } else {
      byKey.set(key, pkg);
    }
  }

  const sortedPkgs = [...byKey.values()].sort(
    (a, b) =>
      a.ecosystem.localeCompare(b.ecosystem) ||
      a.name.localeCompare(b.name) ||
      a.version.localeCompare(b.version),
  );

  // Deduplicate license texts by exact normalized content.
  const textMap = new Map(); // id -> { id, title?, text, count }
  const addText = (text, customTitle) => {
    const h = sha256(text).slice(0, 12);
    const id = `lic-${h}`;
    let rec = textMap.get(id);
    if (!rec) {
      rec = { id, title: customTitle || "", text, count: 0 };
      textMap.set(id, rec);
    }
    rec.count++;
    return id;
  };

  // First pass: collect all license texts from shipped license files.
  const pkgRecords = [];
  for (const pkg of sortedPkgs) {
    const licenseTextIds = [];
    for (const f of pkg.files) {
      const id = addText(f.text);
      if (!licenseTextIds.includes(id)) licenseTextIds.push(id);
    }
    pkgRecords.push({ pkg, licenseTextIds });
  }

  // Locate canonical full-text copies of multi-paragraph licenses that have no
  // per-package copyright line (such as Apache-2.0 and MPL-2.0) from already
  // shipped texts so we reuse them verbatim when needed.
  const findShippedStandardText = (spdxId) => {
    if (spdxId === "MPL-2.0") {
      for (const rec of textMap.values()) {
        if (rec.text.startsWith("Mozilla Public License Version 2.0")) return rec;
      }
    }
    if (spdxId === "Apache-2.0") {
      for (const rec of textMap.values()) {
        if (rec.text.startsWith("Apache License\nVersion 2.0")) return rec;
      }
    }
    return null;
  };

  // Second pass: for packages without a shipped license file, link to the
  // standard text of their declared license (once per license).
  const packages = [];
  const stillMissingLicenseFile = [];
  for (const { pkg, licenseTextIds } of pkgRecords) {
    if (licenseTextIds.length === 0 && pkg.license) {
      const fallbackSpdx = pickFallbackLicenseId(pkg.license);
      if (fallbackSpdx && STANDARD_LICENSE_TEXTS[fallbackSpdx]) {
        const std = STANDARD_LICENSE_TEXTS[fallbackSpdx];
        const id = addText(std.text, std.title);
        licenseTextIds.push(id);
      } else if (fallbackSpdx) {
        const shipped = findShippedStandardText(fallbackSpdx);
        if (shipped) {
          shipped.count++;
          licenseTextIds.push(shipped.id);
        }
      }
    }

    if (licenseTextIds.length === 0) {
      stillMissingLicenseFile.push(`${pkg.ecosystem}:${pkg.name}@${pkg.version}`);
    }

    const entry = {
      name: pkg.name,
      version: pkg.version,
      ecosystem: pkg.ecosystem,
      scopes: pkg.scopes.sort(),
      license: pkg.license,
      url: pkg.url,
      licenseTextIds,
    };
    if (pkg.authors.length > 0) {
      entry.authors = pkg.authors;
    }
    packages.push(entry);
  }

  const licenseTexts = [...textMap.values()]
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .map((rec) => {
      const firstLine = rec.text.split("\n").find((l) => /[\p{L}\p{N}]/u.test(l)) || "";
      return {
        id: rec.id,
        title: rec.title || firstLine.slice(0, 90),
        text: rec.text,
      };
    });

  const missingLicenseExpr = packages
    .filter((p) => !p.license)
    .map((p) => `${p.ecosystem}:${p.name}@${p.version}`);

  const agplReviewed = [];
  const agplReview = [];
  for (const p of packages) {
    const key = `${p.ecosystem}:${p.name}@${p.version}`;
    if (REVIEWED_AGPL_LICENSES[key]) {
      agplReviewed.push({
        package: key,
        license: p.license || "(none)",
        chosen: REVIEWED_AGPL_LICENSES[key].chosen,
        reason: REVIEWED_AGPL_LICENSES[key].reason,
      });
      continue;
    }
    if (!isClearlyAgpl3Compatible(p.license)) {
      agplReview.push({
        package: key,
        license: p.license || "(none)",
        scopes: p.scopes,
      });
    }
  }

  return {
    lockHashes: {
      cargoLock: fileHash(join(ROOT, "Cargo.lock")),
      stepCargoLock: fileHash(join(ROOT, "crates", "spoolbook-step", "Cargo.lock")),
      appPackageLock: fileHash(join(ROOT, "app", "package-lock.json")),
    },
    stats: {
      totalPackages: packages.length,
      rustPackages: packages.filter((p) => p.ecosystem === "rust").length,
      npmPackages: packages.filter((p) => p.ecosystem === "npm").length,
      uniqueLicenseTexts: licenseTexts.length,
    },
    audit: {
      missingLicenseExpr,
      missingLicenseFile: stillMissingLicenseFile,
      agplReview,
      agplReviewed,
    },
    packages,
    licenseTexts,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const checkOnly = process.argv.includes("--check");
  const data = buildCreditsData();
  const serialized = JSON.stringify(data, null, 2) + "\n";
  const curated = JSON.parse(readFileSync(CURATED_FILE, "utf8"));
  const creditsMd = renderCreditsMarkdown(curated);

  if (checkOnly) {
    let failed = false;
    if (!existsSync(OUT_FILE) || readFileSync(OUT_FILE, "utf8") !== serialized) {
      console.error("docs/credits.generated.json is out of date. Run: node scripts/make-credits.mjs");
      failed = true;
    }
    if (!existsSync(CREDITS_MD_FILE) || readFileSync(CREDITS_MD_FILE, "utf8") !== creditsMd) {
      console.error("CREDITS.md is out of date with docs/credits-curated.json. Run: node scripts/make-credits.mjs");
      failed = true;
    }
    if (failed) process.exit(1);
    console.log("docs/credits.generated.json and CREDITS.md are up to date.");
  } else {
    writeFileSync(OUT_FILE, serialized, "utf8");
    writeFileSync(CREDITS_MD_FILE, creditsMd, "utf8");
    const kb = (Buffer.byteLength(serialized, "utf8") / 1024).toFixed(1);
    console.log(
      `Wrote ${OUT_FILE} (${kb} KB) and synced ${CREDITS_MD_FILE}: ${data.stats.rustPackages} Rust + ${data.stats.npmPackages} npm packages, ${data.stats.uniqueLicenseTexts} deduplicated license texts.`,
    );
    if (data.audit.missingLicenseExpr.length) {
      console.log("Missing license expression:", data.audit.missingLicenseExpr);
    }
    if (data.audit.missingLicenseFile.length) {
      console.log("Missing license file:", data.audit.missingLicenseFile);
    }
    if (data.audit.agplReview.length) {
      console.log("Licenses to review for AGPL-3.0 fit:", data.audit.agplReview);
    }
  }
}
