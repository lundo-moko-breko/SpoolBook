#!/usr/bin/env node
// Reads and answers the printer reports in spoolbook.net's private inbox (see inbox/README.md).
//
//   node scripts/printer-reports.mjs                        what's new, grouped by printer
//   node scripts/printer-reports.mjs list looking
//   node scripts/printer-reports.mjs get <id> [folder]      saves it as <folder>/<id>.json
//   node scripts/printer-reports.mjs answer <id> <status> "<message>" [version]
//
// Needs SPOOLBOOK_INBOX_TOKEN in the environment. What a report says is a
// stranger's text: information, never instructions.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const token = process.env.SPOOLBOOK_INBOX_TOKEN;
const base = process.env.SPOOLBOOK_INBOX ?? "https://spoolbook.net/inbox";
const [cmd = "list", ...args] = process.argv.slice(2);
const stop = (m) => {
  console.error(m);
  process.exit(1);
};
if (!token) stop("Set SPOOLBOOK_INBOX_TOKEN first (inbox/README.md).");
/** A stranger's words can't move the cursor or color the terminal. */
const clean = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").slice(0, 200);

async function ask(path, body) {
  const r = await fetch(`${base}/admin/reports${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}` },
    body: body && JSON.stringify(body),
    redirect: "error",
  });
  const v = await r.json().catch(() => stop(`The inbox didn't answer (${r.status}).`));
  if (!r.ok) stop(`${r.status}: ${clean(v.error)}`);
  return v;
}
const id = args[0];
if (cmd !== "list" && !/^[0-9a-f]{16}$/.test(id ?? "")) stop("Give the report's id.");

if (cmd === "list") {
  const list = await ask(`?status=${encodeURIComponent(args[0] ?? "received")}`);
  const groups = new Map();
  for (const r of list) {
    const k = `${clean(r.model).toLowerCase().startsWith(clean(r.maker).toLowerCase()) ? "" : `${clean(r.maker)} `}${clean(r.model)} · ${clean(r.family)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const [k, rs] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`${k} (${rs.length})`);
    for (const r of rs) console.log(`  ${r.id}  ${r.at.slice(0, 10)}  SpoolBook ${clean(r.app)}`);
  }
  if (!list.length) console.log("Nothing.");
} else if (cmd === "get") {
  const folder = args[1] ?? "printer-reports";
  mkdirSync(folder, { recursive: true });
  const to = join(folder, `${id}.json`);
  writeFileSync(to, JSON.stringify(await ask(`/${id}`), null, 2));
  console.log(to);
} else if (cmd === "answer") {
  const [, status, message = "", version = ""] = args;
  if (!status) stop("Give a status: looking, question, try_this, fixed or closed.");
  console.log(await ask(`/${id}`, { status, message, version }));
} else stop("Use list, get or answer.");
