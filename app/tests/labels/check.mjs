// Label sheet check: every built-in sheet fits its page, no two labels overlap,
// and the sheets measured from Avery's template PDFs keep their numbers.
//
//   cd app && node tests/labels/check.mjs
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const server = await createServer({ root: join(here, "..", ".."), logLevel: "error", server: { middlewareMode: true }, appType: "custom" });
const problems = [];
try {
  const { LAYOUTS, layoutMatches } = await server.ssrLoadModule("/src/labels.ts");
  const IN = 25.4;
  const near = (a, b) => Math.abs(a - b) < 0.02;
  for (const l of LAYOUTS) {
    if (l.cols * l.rows <= 1) continue;
    const right = l.left + (l.cols - 1) * l.pitchX + l.label.w;
    const bottom = l.top + (l.rows - 1) * l.pitchY + l.label.h;
    if (l.left < 0 || l.top < 0 || right > l.page.w + 0.01 || bottom > l.page.h + 0.01) problems.push(`${l.id}: runs off the page (right ${right.toFixed(2)} of ${l.page.w}, bottom ${bottom.toFixed(2)} of ${l.page.h} mm)`);
    if (l.pitchX < l.label.w - 0.01 || l.pitchY < l.label.h - 0.01) problems.push(`${l.id}: labels overlap`);
  }
  const byId = Object.fromEntries(LAYOUTS.map((l) => [l.id, l]));
  // Avery 5224: centres at 1.125 + n × 1.25 in, both ways.
  const a = byId["avery-5224"];
  for (let n = 0; n < 6; n++) if (!near(a.left + n * a.pitchX + a.label.w / 2, (1.125 + n * 1.25) * IN)) problems.push(`avery-5224: column ${n + 1} centre moved`);
  for (let n = 0; n < 8; n++) if (!near(a.top + n * a.pitchY + a.label.h / 2, (1.125 + n * 1.25) * IN)) problems.push(`avery-5224: row ${n + 1} centre moved`);
  if (!near(byId["avery-5167"].pitchX, 2.05 * IN)) problems.push("avery-5167: columns should be 2.05 in apart");
  // Search by the numbers on the box.
  const find = (q) => LAYOUTS.filter((l) => layoutMatches(l, q)).map((l) => l.id);
  const expect = { "94500": ["avery-5224"], "05224": ["avery-5224"], "8160": ["avery-5160"], "80510": ["avery-22806", "avery-22807"], "36487": ["avery-5224"], "5228": ["avery-94506"] };
  for (const [q, ids] of Object.entries(expect)) {
    const got = find(q);
    for (const id of ids) if (!got.includes(id)) problems.push(`search "${q}" doesn't find ${id} (found ${got.join(", ") || "nothing"})`);
  }
} finally {
  await server.close();
}
if (problems.length) {
  console.error(`Label sheet check failed (${problems.length}):\n${problems.map((p) => `  ${p}`).join("\n")}`);
  process.exit(1);
}
console.log("Label sheet check passed.");
