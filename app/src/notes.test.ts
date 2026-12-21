import test from "node:test";
import assert from "node:assert/strict";
import {
  isSafeHttpUrl,
  parseInlineTokens,
  parseMarkdownBlocks,
  parseMentions,
  rankArtifactProblems,
  type InlineToken,
} from "./notes.pure.ts";
import type { Artifact, NoteRecord, Ticket } from "./types.ts";
import type { PrintRecord } from "./prints.ts";

function collectLinks(tokens: InlineToken[]): { label: string; href: string }[] {
  const out: { label: string; href: string }[] = [];
  for (const t of tokens) {
    if (t.type === "link") out.push({ label: t.label, href: t.href });
    else if (t.type === "strong" || t.type === "em") out.push(...collectLinks(t.children));
  }
  return out;
}

function collectPlainText(tokens: InlineToken[]): string {
  return tokens
    .map((t) => {
      if (t.type === "text" || t.type === "code") return t.text;
      if (t.type === "strong" || t.type === "em") return collectPlainText(t.children);
      if (t.type === "link" || t.type === "mention") return t.label;
      return "";
    })
    .join("");
}

test("renderer keeps raw HTML (<script>, <img onerror>) as plain text", () => {
  const body = [
    "<script>alert(1)</script>",
    "",
    "<img src=x onerror=alert(1)>",
    "",
    "Inline <b>bold</b> and <svg onload=alert(2)> stay text.",
  ].join("\n");
  const blocks = parseMarkdownBlocks(body);
  assert.equal(blocks.length, 3);
  for (const b of blocks) {
    assert.equal(b.type, "paragraph");
    assert.ok(b.inlines.every((t) => t.type === "text"));
  }
  assert.equal(
    collectPlainText((blocks[0] as Extract<typeof blocks[0], { type: "paragraph" }>).inlines),
    "<script>alert(1)</script>",
  );
  assert.equal(
    collectPlainText((blocks[1] as Extract<typeof blocks[1], { type: "paragraph" }>).inlines),
    "<img src=x onerror=alert(1)>",
  );
});

test("renderer allows only http/https links and neutralizes javascript:, data:, file:, and images", () => {
  const httpsUrl = ["https", "://spoolbook.local/guide"].join("");
  const httpUrl = ["http", "://127.0.0.1:8080"].join("");
  const jsUrl = ["javascript", ":alert(1)"].join("");
  const mixedJsUrl = ["  JaVaScRiPt", ":alert(1)"].join("");
  const dataUrl = ["data", ":text/html,<script>alert(1)</script>"].join("");
  const fileUrl = ["file", ":///tmp/sample"].join("");
  const imgUrl = ["https", "://spoolbook.local/a.png"].join("");

  assert.equal(isSafeHttpUrl(httpsUrl), true);
  assert.equal(isSafeHttpUrl(httpUrl), true);
  assert.equal(isSafeHttpUrl(jsUrl), false);
  assert.equal(isSafeHttpUrl(mixedJsUrl), false);
  assert.equal(isSafeHttpUrl(dataUrl), false);
  assert.equal(isSafeHttpUrl(fileUrl), false);

  const tokens = parseInlineTokens(
    `Safe [docs](${httpsUrl}) and bad [xss](${jsUrl}) and [data](${dataUrl}) and ![img](${imgUrl})`,
  );
  const links = collectLinks(tokens);
  assert.deepEqual(links, [{ label: "docs", href: httpsUrl }]);
  const fullText = collectPlainText(tokens);
  assert.ok(fullText.includes(`[xss](${jsUrl})`));
  assert.ok(fullText.includes(`[data](${dataUrl})`));
  assert.ok(fullText.includes(`![img](${imgUrl})`));
});

test("parseMarkdownBlocks handles headings, lists, blockquotes, hr, code blocks, and mentions", () => {
  const md = [
    "# Main Title",
    "## Sub Heading",
    "### Level Three",
    "",
    "Check **bold**, *italic*, `code`, and @[H2D](companion:h2d).",
    "",
    "- first",
    "- second",
    "",
    "1. step one",
    "2. step two",
    "",
    "> quoted line",
    "",
    "---",
    "",
    "```gcode",
    "G28 ; home",
    "```",
  ].join("\n");
  const blocks = parseMarkdownBlocks(md);
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["heading", "heading", "heading", "paragraph", "ul", "ol", "blockquote", "hr", "code"],
  );
  const para = blocks[3];
  assert.equal(para.type, "paragraph");
  assert.ok(para.inlines.some((t) => t.type === "mention" && t.kind === "companion" && t.id === "h2d"));
});

test("parseMentions handles unclosed brackets, nested brackets, unknown kinds, empty ids, and deduping", () => {
  const input = [
    "Unclosed @[Bambu A1 without end",
    "Unclosed paren @[Bambu A1](companion:a1",
    "Nested @[Bambu A1 [2025]](companion:bambu-a1)",
    "Duplicate @[Bambu A1](companion:bambu-a1)",
    "Unknown @[Toaster](appliance:t1)",
    "Empty id @[Empty](companion:)",
    "Valid filament @[Sunlu PETG](reagent:sunlu-petg) and ticket @[Clog](ticket:hotend-clog)",
  ].join("\n");

  const mentions = parseMentions(input);
  assert.deepEqual(mentions, [
    { kind: "companion", id: "bambu-a1" },
    { kind: "reagent", id: "sunlu-petg" },
    { kind: "ticket", id: "hotend-clog" },
  ]);
});

test("rankArtifactProblems ranks top 10 Vault artifacts by failed/reason prints + tickets + notes", () => {
  const artifacts: Artifact[] = Array.from({ length: 12 }, (_, idx) => ({
    id: `art-${idx + 1}`,
    title: `Artifact ${idx + 1}`,
    tags: [],
    ownership: "personal",
    category: "tools",
    store: "local",
    folder: `personal/tools/art-${idx + 1}`,
    source: { kind: "3mf", original_name: `art-${idx + 1}.3mf` },
    files: [],
    created_at: "2026-12-01T00:00:00Z",
  }));

  const prints: PrintRecord[] = [
    // art-1: 2 failed prints + 1 usable print with a reason = 3 print problems
    { id: "p1", companion: "a1", file: "art-1.gcode.3mf", status: "completed", start: "2026-12-10T10:00:00Z", artifact: "art-1", verdict: "failed" },
    { id: "p2", companion: "a1", file: "art-1.gcode.3mf", status: "error", start: "2026-12-11T10:00:00Z", artifact: "art-1", verdict: "failed" },
    { id: "p3", companion: "a1", file: "art-1.gcode.3mf", status: "completed", start: "2026-12-12T10:00:00Z", artifact: "art-1", verdict: "usable", reasons: ["warping"] },
    // good print with no reasons -> does NOT count
    { id: "p4", companion: "a1", file: "art-1.gcode.3mf", status: "completed", start: "2026-12-13T10:00:00Z", artifact: "art-1", verdict: "good" },
    // art-2..art-11 each get 1 failed print so we have 11 artifacts with problems
    ...Array.from({ length: 10 }, (_, idx) => ({
      id: `p-extra-${idx + 2}`,
      companion: "a1",
      file: `art-${idx + 2}.gcode.3mf`,
      status: "completed" as const,
      start: "2026-12-10T10:00:00Z",
      artifact: `art-${idx + 2}`,
      verdict: "failed" as const,
    })),
  ];

  const tickets: Ticket[] = [
    {
      id: "t1",
      schema: 1,
      title: "Hinge snapped",
      status: "open",
      kind: "break_fix",
      companion: "a1",
      down: false,
      opened_at: "2026-12-14T10:00:00Z",
      activity: [],
      links: { artifact: "art-2" },
    },
    {
      id: "t2",
      schema: 1,
      title: "Bed adhesion on art-2",
      status: "resolved",
      kind: "other",
      companion: "a1",
      down: false,
      opened_at: "2026-12-15T10:00:00Z",
      activity: [],
      links: { artifact: "art-2" },
    },
  ];

  const notes: NoteRecord[] = [
    {
      id: "n1",
      schema: 1,
      kind: "note",
      title: "Art 2 keeps warping",
      body: "See @[Artifact 2](artifact:art-2) and @[Artifact 2](artifact:art-2)",
      mentions: [{ kind: "artifact", id: "art-2" }],
      visibility: "private",
      created_at: "2026-12-16T10:00:00Z",
    },
    {
      id: "n2",
      schema: 1,
      kind: "article",
      title: "Art 2 brim settings",
      body: "Use 8mm brim for @[Artifact 2](artifact:art-2).",
      mentions: [{ kind: "artifact", id: "art-2" }],
      visibility: "private",
      created_at: "2026-12-17T10:00:00Z",
    },
  ];

  const ranked = rankArtifactProblems(artifacts, prints, tickets, notes, 10);
  // Capped at top 10 (even though 11 artifacts have problems; art-12 has 0)
  assert.equal(ranked.length, 10);
  // art-2 has 1 print + 2 tickets + 2 notes = 5 total
  assert.equal(ranked[0].artifact.id, "art-2");
  assert.equal(ranked[0].total, 5);
  assert.equal(ranked[0].failedPrints.length, 1);
  assert.equal(ranked[0].tickets.length, 2);
  assert.equal(ranked[0].notes.length, 2);
  // art-1 has 3 print problems = 3 total
  assert.equal(ranked[1].artifact.id, "art-1");
  assert.equal(ranked[1].total, 3);
  // art-12 has 0 problems and is excluded
  assert.ok(!ranked.some((r) => r.artifact.id === "art-12"));
});
