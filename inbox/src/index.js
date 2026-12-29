// The private inbox for printer reports (spec §6i).
//
// Senders:     POST   /inbox/reports            → { id, key }
//              GET    /inbox/reports/<id>       → { status, message, version, changed }
//              DELETE /inbox/reports/<id>       (both with `Authorization: Bearer <key>`)
// Maintainer:  GET    /inbox/admin/reports?status=received
//              GET    /inbox/admin/reports/<id>
//              POST   /inbox/admin/reports/<id>  { status, message, version }
//              (with `Authorization: Bearer <ADMIN_TOKEN>`)
//
// No accounts, no addresses kept, no logs. The sender's key is stored hashed.

const MAX_BYTES = 256 * 1024;
/** So that a flood can't fill the database. */
export const MAX_A_DAY = 300;
/** Reports go away by themselves this long after anything last happened to them. */
export const KEEP_DAYS = 180;
export const STATUSES = ["received", "looking", "question", "try_this", "fixed", "closed"];

const FIELDS = { format: "number", app: "string", os: "string", maker: "string", model: "string", family: "string", supported: "boolean", sections: "object" };
const OPTIONAL = ["live", "told"];

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
const no = (status, error) => json(status, { error });

const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
const hash = async (text) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
const random = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

/** What's wrong with a report, or null. It's from a stranger: only the expected shape gets in. */
export function problemWith(r) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return "Not a report.";
  for (const [k, t] of Object.entries(FIELDS)) if (typeof r[k] !== t) return `"${k}" is missing or wrong.`;
  for (const k of Object.keys(r)) if (!(k in FIELDS) && !OPTIONAL.includes(k)) return `"${k}" isn't part of a report.`;
  if (r.format !== 1) return "This report is from a newer SpoolBook.";
  for (const k of ["app", "os", "maker", "model", "family"]) if (r[k].length > 120) return `"${k}" is too long.`;
  if (!Array.isArray(r.sections) || r.sections.length > 60) return "Too many parts.";
  for (const s of r.sections) if (!s || typeof s.id !== "string" || typeof s.title !== "string" || typeof s.ok !== "boolean") return "A part is wrong.";
  return null;
}

/** Reads the body without trusting its stated length. */
async function limited(request) {
  if (!request.body) return "";
  const parts = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) return null;
    parts.push(chunk);
  }
  return new TextDecoder().decode(await new Blob(parts).arrayBuffer());
}

const bearer = (request) => (request.headers.get("authorization") ?? "").match(/^Bearer ([\w-]{16,200})$/)?.[1] ?? null;

async function receive(request, env, now) {
  const text = await limited(request);
  if (text === null) return no(413, "The report is too large.");
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    return no(400, "Not a report.");
  }
  const bad = problemWith(report);
  if (bad) return no(400, bad);
  const dayAgo = new Date(now - 86_400_000).toISOString();
  const { n } = await env.DB.prepare("SELECT count(*) AS n FROM reports WHERE at > ?").bind(dayAgo).first();
  if (n >= MAX_A_DAY) return no(503, "The inbox is full for today. Try again tomorrow.");
  const id = random(8);
  const key = random(24);
  const at = new Date(now).toISOString();
  await env.DB.prepare("INSERT INTO reports (id, key_hash, at, changed, maker, model, family, app, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, await hash(key), at, at, report.maker, report.model, report.family, report.app, text)
    .run();
  return json(201, { id, key });
}

async function sender(request, env, id) {
  const key = bearer(request);
  const row = key && (await env.DB.prepare("SELECT status, message, version, changed FROM reports WHERE id = ? AND key_hash = ?").bind(id, await hash(key)).first());
  // The same answer for a wrong key and a missing report: neither says which exist.
  if (!row) return no(404, "That report isn't here.");
  if (request.method === "GET") return json(200, row);
  if (request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM reports WHERE id = ?").bind(id).run();
    return json(200, { deleted: true });
  }
  return no(405, "Not possible.");
}

async function admin(request, env, id, url, now) {
  const token = bearer(request);
  // Hashed first, so the comparison's timing says nothing about the token.
  if (!token || !env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 32 || (await hash(token)) !== (await hash(env.ADMIN_TOKEN))) return no(404, "Nothing here.");
  if (!id) {
    if (request.method !== "GET") return no(405, "Not possible.");
    const status = url.searchParams.get("status") ?? "received";
    if (!STATUSES.includes(status)) return no(400, "Unknown status.");
    const { results } = await env.DB.prepare("SELECT id, at, changed, maker, model, family, app, status, message, version FROM reports WHERE status = ? ORDER BY at LIMIT 200").bind(status).all();
    return json(200, results);
  }
  const row = await env.DB.prepare("SELECT id, at, changed, status, message, version, body FROM reports WHERE id = ?").bind(id).first();
  if (!row) return no(404, "That report isn't here.");
  if (request.method === "GET") return json(200, { ...row, body: JSON.parse(row.body) });
  if (request.method !== "POST") return no(405, "Not possible.");
  const text = await limited(request);
  let a;
  try {
    a = JSON.parse(text ?? "");
  } catch {
    return no(400, "Not an answer.");
  }
  const { status = row.status, message = "", version = "" } = a ?? {};
  if (!STATUSES.includes(status) || typeof message !== "string" || message.length > 1000 || typeof version !== "string" || version.length > 40) return no(400, "Not an answer.");
  await env.DB.prepare("UPDATE reports SET status = ?, message = ?, version = ?, changed = ? WHERE id = ?").bind(status, message, version, new Date(now).toISOString(), id).run();
  return json(200, { status, message, version });
}

export async function handle(request, env, now = Date.now()) {
  const url = new URL(request.url);
  const m = url.pathname.match(/^\/inbox\/(admin\/)?reports(?:\/([0-9a-f]{16}))?$/);
  if (!m) return no(404, "Nothing here.");
  // Browsers have no business here: SpoolBook itself sends. This keeps other websites out.
  if (request.headers.has("origin")) return no(403, "Reports are sent from SpoolBook.");
  const from = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (env.SLOW_DOWN && !(await env.SLOW_DOWN.limit({ key: from })).success) return no(429, "Too many at once. Try again in a minute.");
  if (m[1]) return admin(request, env, m[2], url, now);
  if (m[2]) return sender(request, env, m[2]);
  return request.method === "POST" ? receive(request, env, now) : no(405, "Not possible.");
}

export const tidy = (env, now = Date.now()) =>
  env.DB.prepare("DELETE FROM reports WHERE changed < ?")
    .bind(new Date(now - KEEP_DAYS * 86_400_000).toISOString())
    .run();

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch {
      return no(500, "The inbox had a problem. Try again later.");
    }
  },
  async scheduled(_event, env) {
    await tidy(env);
  },
};
