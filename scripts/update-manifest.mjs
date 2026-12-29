// Checks update signatures with the public key built into the app, and writes the
// list the app reads to learn about a new version (docs/UPDATES.md).
//
//   node scripts/update-manifest.mjs verify <version> <file>…
//       fails unless every <file> has a good <file>.sig made for <version>
//   node scripts/update-manifest.mjs build <version> <notes.md> <out.json> <platform>=<file>…
//       does the same check, then writes the list
import { createHash, createPublicKey, verify as edVerify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const conf = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../app/src-tauri/tauri.conf.json"), "utf8"));
const RELEASES = "https://github.com/lundo-moko-breko/SpoolBook/releases/download";
/** Every kind of install that updates itself. A list missing one would strand those people. */
const PLATFORMS = ["darwin-aarch64", "darwin-x86_64", "windows-x86_64-nsis", "windows-x86_64-msi", "linux-x86_64-appimage", "linux-aarch64-appimage"];

const b64 = (s) => Buffer.from(s, "base64");

/** Throws unless `sig` (a Tauri .sig file's text) is ours, for these bytes, this name and this version. */
function check(file, version) {
  const name = basename(file);
  const sig = readFileSync(`${file}.sig`, "utf8").trim();
  const pub = b64(b64(process.env.UPDATE_PUBKEY || conf.plugins.updater.pubkey).toString().split("\n")[1] ?? "");
  if (pub.length !== 42) throw new Error("tauri.conf.json has no update key");
  const lines = b64(sig).toString().split("\n");
  const head = b64(lines[1] ?? "");
  const comment = (lines[2] ?? "").replace(/^trusted comment: /, "");
  // "ED" signs the BLAKE2b hash of the file.
  if (head.length !== 74 || head.subarray(0, 2).toString() !== "ED") throw new Error(`${name}: not a signature this script knows`);
  if (!head.subarray(2, 10).equals(pub.subarray(2, 10))) throw new Error(`${name}: signed with a different key than the app has`);
  const key = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pub.subarray(10)]), format: "der", type: "spki" });
  const signature = head.subarray(10);
  const hash = createHash("blake2b512").update(readFileSync(file)).digest();
  if (!edVerify(null, hash, key, signature)) throw new Error(`${name}: the signature doesn't match the file`);
  if (!edVerify(null, Buffer.concat([signature, Buffer.from(comment)]), key, b64(lines[3] ?? ""))) throw new Error(`${name}: the signature's comment was changed`);
  const fields = comment.split("\t");
  if (!fields.includes(`version:${version}`)) throw new Error(`${name}: signed for another version (${comment})`);
  if (!fields.includes(`file:${name}`)) throw new Error(`${name}: signed under another name (${comment})`);
  return sig;
}

const [what, version, ...rest] = process.argv.slice(2);
try {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version ?? "")) throw new Error("Give the version, like 0.4.0");
  if (what === "verify" && rest.length) {
    for (const f of rest) {
      check(f, version);
      console.log(`Good signature: ${basename(f)}`);
    }
  } else if (what === "build" && rest.length > 2) {
    const [notes, out, ...pairs] = rest;
    const platforms = {};
    for (const p of pairs) {
      const at = p.indexOf("=");
      const file = p.slice(at + 1);
      platforms[p.slice(0, at)] = { url: `${RELEASES}/v${version}/${encodeURIComponent(basename(file))}`, signature: check(file, version) };
    }
    const missing = PLATFORMS.filter((p) => !platforms[p]);
    const extra = Object.keys(platforms).filter((p) => !PLATFORMS.includes(p));
    if (missing.length || extra.length) throw new Error(`Platforms missing: ${missing.join(", ") || "none"}; unknown: ${extra.join(", ") || "none"}`);
    writeFileSync(out, JSON.stringify({ version, notes: readFileSync(notes, "utf8").trim(), pub_date: new Date().toISOString(), platforms }, null, 2) + "\n");
    console.log(`Wrote ${out}`);
  } else throw new Error("Use: verify <version> <file>… or build <version> <notes.md> <out.json> <platform>=<file>…");
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
