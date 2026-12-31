import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { HUB_MODE_API, hubModeCounts, hubModeFor } from "./hubMode.pure.ts";

import { fitProjectRoute, hubRoute, vaultAccess, WATCHERS_HUB_ONLY_NOTE } from "./hubRoutes.pure.ts";

const here = dirname(fileURLToPath(import.meta.url));
const apiPath = resolve(here, "api.ts");
const hubRsPath = resolve(here, "../../crates/spoolbook-hub/src/lib.rs");
const vaultWorkPath = resolve(here, "components/VaultWork.tsx");
const vaultPagePath = resolve(here, "pages/Vault.tsx");
const vaultWatchersPath = resolve(here, "components/VaultWatchers.tsx");

function extractApiMembers(source: string): string[] {
  const start = source.indexOf("export const api = {");
  assert.ok(start >= 0, "Could not find `export const api = {` in app/src/api.ts");
  const lines = source.slice(start).split("\n");
  const members: string[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === "};") break;
    const match = line.match(/^  (?:async\s+)?([a-zA-Z0-9_]+)\s*(?:<[^>]*>)?\s*[:(]/);
    if (match) members.push(match[1]);
  }
  return members;
}

/** What the Hub lets a phone run, or with "COMPUTER_ALLOWED" what a joined computer may run besides. */
function extractHubAllowed(source: string, list = "ALLOWED"): Set<string> {
  const match = source.match(new RegExp(`const ${list}:\\s*&\\[&str\\]\\s*=\\s*&\\[([\\s\\S]*?)\\];`));
  assert.ok(match, `Could not find \`const ${list}\` in crates/spoolbook-hub/src/lib.rs`);
  return new Set([...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
}

test("HUB_MODE_API has a row for every member on `api` in app/src/api.ts", () => {
  const members = extractApiMembers(readFileSync(apiPath, "utf8"));
  assert.ok(members.length > 100, `Expected >100 api members, found ${members.length}`);

  const missing = members.filter((name) => !hubModeFor(name));
  assert.deepEqual(missing, [], `Missing HUB_MODE_API rows for: ${missing.join(", ")}`);

  const memberSet = new Set(members);
  const extra = Object.keys(HUB_MODE_API).filter((name) => !memberSet.has(name));
  assert.deepEqual(extra, [], `Stale HUB_MODE_API rows not on api: ${extra.join(", ")}`);
});

test("every HUB_MODE_API row has a valid route and non-empty reason", () => {
  for (const [name, entry] of Object.entries(HUB_MODE_API)) {
    assert.ok(
      entry.route === "hub" || entry.route === "here" || entry.route === "later" || entry.route === "hidden",
      `Invalid route for ${name}: ${entry.route}`,
    );
    assert.ok(entry.reason.trim().length > 0, `Empty reason for ${name}`);
  }
  const counts = hubModeCounts();
  assert.ok(counts.hub > 0 && counts.here > 0 && counts.later > 0 && counts.hidden > 0);
});

test("desktop-only hub_link_* and library_look commands stay local ('here') and are never in Hub ALLOWED", () => {
  const allowed = extractHubAllowed(readFileSync(hubRsPath, "utf8"));
  for (const [member, cmd] of [
    ["libraryLook", "library_look"],
    ["hubLinkStatus", "hub_link_status"],
    ["hubLinkCheck", "hub_link_check"],
    ["hubLinkConnect", "hub_link_connect"],
    ["hubLinkDisconnect", "hub_link_disconnect"],
    ["hubLinkFolders", "hub_link_folders"],
  ] as const) {
    assert.equal(hubModeFor(member)?.route, "here");
    assert.equal(allowed.has(cmd), false, `${cmd} must never be in Hub ALLOWED`);
  }
});

test("every 'hub' entry with a command matches what the Hub allows a computer, or a Hub HTTP route", () => {
  const hubRs = readFileSync(hubRsPath, "utf8");
  const allowed = new Set([...extractHubAllowed(hubRs), ...extractHubAllowed(hubRs, "COMPUTER_ALLOWED")]);
  // `vault_sliced_piece` is served via `/api/sliced` on the Hub HTTP server.
  const hubHttpBacked = new Set(["vault_sliced_piece"]);
  for (const [name, entry] of Object.entries(HUB_MODE_API)) {
    if (entry.route === "hub" && entry.command) {
      assert.ok(
        allowed.has(entry.command) || hubHttpBacked.has(entry.command),
        `HUB_MODE_API.${name} is marked "hub" with command "${entry.command}", which is not in Hub ALLOWED`,
      );
    }
  }
});

test("splits Hub-capable-later items from truly hidden items", () => {
  for (const name of [
    "vaultRemove",
    "vaultRestore",
    "trashList",
    "sensorList",
    "bleSettings",
    "familiarList",
    "notificationsGet",
    "forwardGet",
    "homebridgeStatus",
    "printerTest",
    "printerBambuCode",
  ]) {
    assert.equal(hubModeFor(name)?.route, "later", `Expected ${name} to be 'later'`);
  }
  for (const name of ["pair", "hubInfo", "forgetHub", "mediaReveal", "setLibrary", "renameLibrary", "vaultPath", "networkSettingsSave"]) {
    assert.equal(hubModeFor(name)?.route, "hidden", `Expected ${name} to be 'hidden'`);
  }
});

test("a joined computer looks for printers through the Hub", () => {
  for (const name of ["networkSettings", "networkScan", "networkFinds"]) assert.equal(hubModeFor(name)?.route, "hub");
});

test("the app sends every command where the table says", () => {
  for (const [name, entry] of Object.entries(HUB_MODE_API)) {
    if (!entry.command) continue;
    const expect = entry.route === "hub" || entry.route === "here" ? entry.route : "refused";
    assert.equal(hubRoute(entry.command), expect, `${name} (${entry.command})`);
  }
  assert.equal(hubRoute("something_new"), "refused");
});

test("no page reaches the app around the routing", () => {
  const src = readFileSync(apiPath, "utf8");
  // Past the routing itself, only commands about this computer, and the piece reader that asks first.
  const direct = [...src.slice(src.indexOf("export const api = {")).matchAll(/invoke(?:<[^(]*>)?\("([a-z_]+)"/g)].map((m) => m[1]);
  assert.deepEqual(direct.filter((c) => hubRoute(c) !== "here"), ["vault_sliced_piece"]);
});

test("fitProjectRoute keeps joined computers from handing Hub paths to local commands", () => {
  assert.equal(fitProjectRoute(false, false), "vault_parts_project");
  assert.equal(fitProjectRoute(false, true), "vault_parts_project");
  assert.equal(fitProjectRoute(true, true), "hub_copy_fit");
  assert.equal(fitProjectRoute(true, false), "hub_parts_fit");
  assert.equal(hubRoute("hub_copy_fit"), "here");
  assert.equal(hubRoute("hub_parts_fit"), "here");
  assert.equal(hubRoute("vault_parts_project"), "hub");

  const vaultWork = readFileSync(vaultWorkPath, "utf8");
  assert.match(vaultWork, /fitProjectRoute\(/);
  assert.match(vaultWork, /api\.hubCopyFit\(/);
  assert.match(vaultWork, /api\.hubPartsFit\(/);
  assert.match(vaultWork, /api\.vaultWorkKeep\(props\.a\.id,\s*fileName,\s*branch,\s*`Set up for \$\{p\.nickname\}`,\s*!!made\.here\)/);
  assert.match(vaultWork, /if \(!inHub && !\(await onJoinedComputer\(\)\)\)/);
});

test("vaultAccess hides Vault remove and makes watchers read-only on joined computers and phones", () => {
  assert.deepEqual(vaultAccess({ inHub: false, inDemo: false, joined: false }), {
    showWatchers: true,
    watchersReadOnly: false,
    canRemove: true,
  });
  assert.deepEqual(vaultAccess({ inHub: false, inDemo: false, joined: true }), {
    showWatchers: true,
    watchersReadOnly: true,
    canRemove: false,
  });
  assert.deepEqual(vaultAccess({ inHub: true, inDemo: false, joined: false }), {
    showWatchers: true,
    watchersReadOnly: true,
    canRemove: false,
  });
  assert.deepEqual(vaultAccess({ inHub: false, inDemo: true, joined: false }), {
    showWatchers: false,
    watchersReadOnly: false,
    canRemove: false,
  });
  assert.equal(WATCHERS_HUB_ONLY_NOTE, "Change these on the Hub's computer.");

  const vaultPage = readFileSync(vaultPagePath, "utf8");
  assert.match(vaultPage, /vaultAccess\(\{ inHub, inDemo, joined \}\)\.canRemove/);
  assert.match(vaultPage, /<WatchersSheet cats=\{cats\} readOnly=\{vaultAccess\(\{ inHub, inDemo, joined \}\)\.watchersReadOnly\}/);

  const vaultWatchers = readFileSync(vaultWatchersPath, "utf8");
  assert.match(vaultWatchers, /const canEdit = !inHub && !readOnly;/);
  assert.match(vaultWatchers, /\{canEdit && \(\s*<div className="watcher-actions">/);
  assert.match(vaultWatchers, /\{!canEdit && <span className="muted small">\{WATCHERS_HUB_ONLY_NOTE\}<\/span>\}/);
});
