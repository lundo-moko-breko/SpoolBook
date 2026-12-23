import type { Artifact, JournalEntry, NoteKind, NoteMention, NoteMentionKind, NoteRecord, Ticket } from "./types";
import type { PrintRecord } from "./prints";

export const NOTE_KINDS: readonly NoteKind[] = ["note", "article"] as const;

export const NOTE_MENTION_KINDS: readonly NoteMentionKind[] = [
  "companion",
  "reagent",
  "spool",
  "stash_filament",
  "artifact",
  "ticket",
  "print",
  "maintenance",
] as const;

const MENTION_KIND_SET = new Set<string>(NOTE_MENTION_KINDS);

export function isNoteMentionKind(value: string): value is NoteMentionKind {
  return MENTION_KIND_SET.has(value);
}

/** Strict URL allow-list for Markdown links: only http: and https:. */
export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** Safe image sources for bundled help guides: http(s) or clean relative paths. */
export function isSafeImageSrc(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\s]/.test(trimmed)) return false;
  if (isSafeHttpUrl(trimmed)) return true;
  if (trimmed.includes(":") || trimmed.startsWith("//") || trimmed.includes("..")) return false;
  return /^[a-zA-Z0-9._/-]+$/.test(trimmed);
}

/** Deterministic heading anchor ID shared between the app and spoolbook.net. */
export function slugifyHeading(raw: string): string {
  const plain = raw
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_~]/g, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return plain || "section";
}

/** Parses relative guide links like `connect-a-printer.md#bambu-lab` or `#section`. */
export function parseGuideLinkTarget(raw: string): { slug: string; heading?: string } | null {
  const trimmed = raw.trim();
  const sameDoc = trimmed.match(/^#([a-z0-9-]+)$/i);
  if (sameDoc) return { slug: "", heading: sameDoc[1].toLowerCase() };
  const sibling = trimmed.match(/^(?:\.\/)?([a-z0-9-]+)\.md(?:#([a-z0-9-]+))?$/i);
  if (sibling) {
    return {
      slug: sibling[1].toLowerCase(),
      heading: sibling[2] ? sibling[2].toLowerCase() : undefined,
    };
  }
  return null;
}

export interface ParsedMentionMatch {
  start: number;
  end: number;
  label: string;
  kind: NoteMentionKind;
  id: string;
}

/**
 * Linear-time scanner for `@[Label](kind:id)` at position `start` in `text`.
 * Handles nested brackets inside `Label`, unclosed brackets, and unknown kinds
 * without backtracking. Returns null if not a valid mention.
 */
export function matchMentionAt(text: string, start: number): ParsedMentionMatch | null {
  if (text[start] !== "@" || text[start + 1] !== "[") return null;
  let depth = 0;
  let closeBracket = -1;
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n" || ch === "\r") return null;
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        closeBracket = i;
        break;
      }
    }
  }
  if (closeBracket === -1 || text[closeBracket + 1] !== "(") return null;
  const closeParen = text.indexOf(")", closeBracket + 2);
  if (closeParen === -1) return null;
  const target = text.slice(closeBracket + 2, closeParen);
  if (!target || /[\s\r\n()]/.test(target)) return null;
  const colon = target.indexOf(":");
  if (colon <= 0) return null;
  const kind = target.slice(0, colon);
  const id = target.slice(colon + 1).trim();
  if (!isNoteMentionKind(kind) || !id) return null;
  const label = text.slice(start + 2, closeBracket);
  if (!label) return null;
  return { start, end: closeParen + 1, label, kind, id };
}

/**
 * Extracts all valid `@[Label](kind:id)` mentions from a Markdown body,
 * deduped by `kind:id` in first-appearance order.
 */
export function parseMentions(body: string): NoteMention[] {
  const out: NoteMention[] = [];
  const seen = new Set<string>();
  let i = 0;
  while (i < body.length) {
    if (body[i] === "@" && body[i + 1] === "[") {
      const m = matchMentionAt(body, i);
      if (m) {
        const key = `${m.kind}:${m.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ kind: m.kind, id: m.id });
        }
        i = m.end;
        continue;
      }
    }
    i++;
  }
  return out;
}

/** Formats a mention token for insertion into a note body. */
export function formatMention(label: string, kind: NoteMentionKind, id: string): string {
  const cleanLabel = label.replace(/[\r\n]+/g, " ").trim() || id;
  return `@[${cleanLabel}](${kind}:${id})`;
}

// ---- Safe Markdown AST (no raw HTML, http/https links + optional images/guide links) ----

export interface MarkdownParseOptions {
  /** Allow `![alt](src)` images with safe http(s) or relative paths (off by default for notes). */
  allowImages?: boolean;
  /** Allow relative guide links like `connect-a-printer.md#bambu-lab` or `#section` (off by default for notes). */
  allowGuideLinks?: boolean;
}

export type InlineToken =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; children: InlineToken[] }
  | { type: "em"; children: InlineToken[] }
  | { type: "link"; label: string; href: string }
  | { type: "guide_link"; label: string; slug: string; heading?: string }
  | { type: "image"; alt: string; src: string }
  | { type: "mention"; label: string; kind: NoteMentionKind; id: string };

export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3; id: string; inlines: InlineToken[] }
  | { type: "hr" }
  | { type: "code"; lang: string; text: string }
  | { type: "blockquote"; blocks: MarkdownBlock[] }
  | { type: "ul"; items: InlineToken[][]; /** Bullets indented under a step or another bullet. */ sub?: true }
  | { type: "ol"; items: InlineToken[][]; /** First number, when it isn't 1 (steps that go on after bullets). */ start?: number }
  | { type: "table"; headers: InlineToken[][]; rows: InlineToken[][][] }
  | { type: "paragraph"; inlines: InlineToken[] };

function pushText(tokens: InlineToken[], text: string) {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.type === "text") {
    last.text += text;
  } else {
    tokens.push({ type: "text", text });
  }
}

function matchLinkAt(text: string, start: number): { end: number; label: string; url: string } | null {
  if (text[start] !== "[") return null;
  let depth = 0;
  let closeBracket = -1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n" || ch === "\r") return null;
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        closeBracket = i;
        break;
      }
    }
  }
  if (closeBracket === -1 || text[closeBracket + 1] !== "(") return null;
  const closeParen = text.indexOf(")", closeBracket + 2);
  if (closeParen === -1) return null;
  const url = text.slice(closeBracket + 2, closeParen).trim();
  const label = text.slice(start + 1, closeBracket);
  if (!url) return null;
  return { end: closeParen + 1, label, url };
}

/**
 * Parses inline Markdown into React-safe AST tokens.
 * Raw HTML is never interpreted and remains plain text.
 * Images (`![...](...)`) stay plain text unless `options.allowImages` is true.
 * Links with non-http/https schemes stay plain text unless `options.allowGuideLinks` matches a `.md` or `#heading` target.
 */
export function parseInlineTokens(text: string, depth = 0, options: MarkdownParseOptions = {}): InlineToken[] {
  const tokens: InlineToken[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];

    // Escaped punctuation: \* \` \[ \@ \\
    if (ch === "\\" && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!@|]/.test(text[i + 1])) {
      pushText(tokens, text[i + 1]);
      i += 2;
      continue;
    }

    // Inline code: `...`
    if (ch === "`") {
      const close = text.indexOf("`", i + 1);
      if (close > i + 1) {
        tokens.push({ type: "code", text: text.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
    }

    // Mention: @[Label](kind:id)
    if (ch === "@" && text[i + 1] === "[") {
      const m = matchMentionAt(text, i);
      if (m) {
        tokens.push({ type: "mention", label: m.label, kind: m.kind, id: m.id });
        i = m.end;
        continue;
      }
    }

    // Image syntax ![alt](src)
    if (ch === "!" && text[i + 1] === "[") {
      const link = matchLinkAt(text, i + 1);
      if (link) {
        if (options.allowImages && isSafeImageSrc(link.url)) {
          tokens.push({ type: "image", alt: link.label, src: link.url });
        } else {
          pushText(tokens, text.slice(i, link.end));
        }
        i = link.end;
        continue;
      }
    }

    // Markdown link: [label](url)
    if (ch === "[") {
      const link = matchLinkAt(text, i);
      if (link && link.label) {
        if (isSafeHttpUrl(link.url)) {
          tokens.push({ type: "link", label: link.label, href: link.url });
        } else if (options.allowGuideLinks) {
          const guide = parseGuideLinkTarget(link.url);
          if (guide) {
            tokens.push({ type: "guide_link", label: link.label, slug: guide.slug, heading: guide.heading });
          } else {
            pushText(tokens, text.slice(i, link.end));
          }
        } else {
          pushText(tokens, text.slice(i, link.end));
        }
        i = link.end;
        continue;
      }
    }

    // Bold: **...**
    if (depth < 4 && ch === "*" && text[i + 1] === "*") {
      const close = text.indexOf("**", i + 2);
      if (close > i + 2) {
        tokens.push({ type: "strong", children: parseInlineTokens(text.slice(i + 2, close), depth + 1, options) });
        i = close + 2;
        continue;
      }
    }

    // Italic: *...*
    if (depth < 4 && ch === "*" && text[i + 1] !== "*" && text[i + 1] !== " ") {
      const close = text.indexOf("*", i + 1);
      if (close > i + 1 && text[close - 1] !== " ") {
        tokens.push({ type: "em", children: parseInlineTokens(text.slice(i + 1, close), depth + 1, options) });
        i = close + 1;
        continue;
      }
    }

    pushText(tokens, ch);
    i++;
  }
  return tokens;
}

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const HR_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/;
const FENCE_RE = /^```([a-zA-Z0-9_-]*)\s*$/;
const UL_RE = /^\s*[-*]\s+(.+)$/;
const OL_RE = /^\s*\d+\.\s+(.+)$/;
const BQ_RE = /^\s*>\s?(.*)$/;
const TABLE_SEP_CELL_RE = /^:?-{3,}:?$/;

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (s[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else {
      cur += s[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const header = lines[idx];
  const sep = lines[idx + 1];
  if (!header.includes("|") || !sep.includes("|")) return false;
  const headerCells = splitTableRow(header);
  const sepCells = splitTableRow(sep);
  if (headerCells.length < 2 || sepCells.length !== headerCells.length) return false;
  return sepCells.every((c) => TABLE_SEP_CELL_RE.test(c));
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx];
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    UL_RE.test(line) ||
    OL_RE.test(line) ||
    BQ_RE.test(line) ||
    isTableStart(lines, idx)
  );
}

/**
 * Parses a safe Markdown subset into block AST nodes.
 * Supports: #–### headings (with deterministic anchor IDs), paragraphs, bold, italic, inline code,
 * fenced code blocks, `-` / `1.` lists, `>` blockquotes, `---` horizontal rules, GFM pipe tables,
 * http(s) links, `@`-tags, and (when enabled) safe images and relative guide links.
 */
export function parseMarkdownBlocks(source: string, options: MarkdownParseOptions = {}): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  const seenHeadingIds = new Map<string, number>();
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = line.match(FENCE_RE);
    if (fence) {
      const lang = fence[1] ?? "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].startsWith("```")) i++;
      blocks.push({ type: "code", lang, text: codeLines.join("\n") });
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // Heading (#, ##, ###)
    const heading = line.match(HEADING_RE);
    if (heading) {
      const level = heading[1].length as 1 | 2 | 3;
      const rawText = heading[2].trim();
      const base = slugifyHeading(rawText);
      const count = (seenHeadingIds.get(base) ?? 0) + 1;
      seenHeadingIds.set(base, count);
      const id = count === 1 ? base : `${base}-${count}`;
      blocks.push({ type: "heading", level, id, inlines: parseInlineTokens(rawText, 0, options) });
      i++;
      continue;
    }

    // Pipe table
    if (isTableStart(lines, i)) {
      const headerCells = splitTableRow(lines[i]);
      const headers = headerCells.map((c) => parseInlineTokens(c, 0, options));
      const rows: InlineToken[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|") && !isBlockStart(lines, i)) {
        const rawRow = splitTableRow(lines[i]);
        const normalized = Array.from({ length: headers.length }, (_, k) =>
          parseInlineTokens(rawRow[k] ?? "", 0, options),
        );
        rows.push(normalized);
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Blockquote
    if (BQ_RE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(BQ_RE);
        if (!m) break;
        inner.push(m[1]);
        i++;
      }
      blocks.push({ type: "blockquote", blocks: parseMarkdownBlocks(inner.join("\n"), options) });
      continue;
    }

    // Unordered list
    if (UL_RE.test(line)) {
      const items: InlineToken[][] = [];
      const sub = /^\s{2,}/.test(lines[i]);
      while (i < lines.length) {
        const m = lines[i].match(UL_RE);
        if (!m || /^\s{2,}/.test(lines[i]) !== sub) break;
        items.push(parseInlineTokens(m[1], 0, options));
        i++;
      }
      blocks.push(sub ? { type: "ul", items, sub: true } : { type: "ul", items });
      continue;
    }

    // Ordered list
    if (OL_RE.test(line)) {
      const items: InlineToken[][] = [];
      const start = parseInt(line.trim(), 10);
      while (i < lines.length) {
        const m = lines[i].match(OL_RE);
        if (!m) break;
        items.push(parseInlineTokens(m[1], 0, options));
        i++;
      }
      blocks.push(start === 1 ? { type: "ol", items } : { type: "ol", items, start });
      continue;
    }

    // Paragraph
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) {
      para.push(lines[i]);
      i++;
    }
    blocks.push({ type: "paragraph", inlines: parseInlineTokens(para.join("\n"), 0, options) });
  }

  return blocks;
}

// ---- Filtering, Sorting & Grouped Views ----

export function noteMentionsOf(note: NoteRecord): NoteMention[] {
  if (note.mentions && note.mentions.length > 0) return note.mentions;
  return parseMentions(note.body ?? "");
}

export function sortNotes<T extends { record: NoteRecord }>(list: T[]): T[] {
  return list.slice().sort((a, b) => {
    const ap = a.record.pinned ? 1 : 0;
    const bp = b.record.pinned ? 1 : 0;
    if (ap !== bp) return bp - ap;
    const at = a.record.updated_at || a.record.created_at || "";
    const bt = b.record.updated_at || b.record.created_at || "";
    if (at !== bt) return bt.localeCompare(at);
    return a.record.title.localeCompare(b.record.title);
  });
}

export interface NoteFilter {
  query?: string;
  kind?: "all" | NoteKind;
  tag?: string;
  mention?: { kind: NoteMentionKind; id: string } | null;
}

export function filterNotes<T extends { record: NoteRecord }>(list: T[], filter: NoteFilter): T[] {
  const words = (filter.query ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  const tag = (filter.tag ?? "").trim().toLowerCase();
  return list.filter(({ record: n }) => {
    if (filter.kind && filter.kind !== "all" && n.kind !== filter.kind) return false;
    if (tag && !(n.tags ?? []).some((t) => t.toLowerCase() === tag)) return false;
    if (filter.mention) {
      const ms = noteMentionsOf(n);
      if (!ms.some((m) => m.kind === filter.mention!.kind && m.id === filter.mention!.id)) return false;
    }
    if (words.length > 0) {
      const hay = [n.title, n.body, ...(n.tags ?? [])].join(" ").toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

/** Grouped view 2: Repairs and downtime notes. */
export function isRepairOrDowntimeNote(note: NoteRecord): boolean {
  const tags = (note.tags ?? []).map((t) => t.toLowerCase());
  if (tags.includes("repair") || tags.includes("downtime")) return true;
  return noteMentionsOf(note).some((m) => m.kind === "ticket");
}

/** Grouped view 3: Filament and material notes. */
export function isFilamentMaterialNote(note: NoteRecord): boolean {
  return noteMentionsOf(note).some(
    (m) => m.kind === "reagent" || m.kind === "spool" || m.kind === "stash_filament",
  );
}

/** Journal entries that link to a filament or spool (for Grouped view 3). */
export function filamentJournalEntries<T extends { record: JournalEntry }>(entries: T[]): T[] {
  return entries.filter((e) => !!(e.record.links?.reagent || e.record.links?.spool));
}

// ---- Grouped view 4: Vault artifacts with the most problems ----

export interface ArtifactProblemEntry {
  artifact: Artifact;
  failedPrints: PrintRecord[];
  tickets: Ticket[];
  notes: NoteRecord[];
  total: number;
}

/**
 * Ranks Vault artifacts by problem count:
 * - prints linked to the artifact with `verdict === "failed"` or non-empty `reasons`
 * - tickets with `links.artifact === artifact.id`
 * - notes mentioning `{ kind: "artifact", id: artifact.id }`
 * Returns at most `limit` (default 10) artifacts that have at least 1 problem.
 */
export function rankArtifactProblems(
  artifacts: Artifact[],
  prints: PrintRecord[],
  tickets: Ticket[],
  notes: NoteRecord[],
  limit = 10,
): ArtifactProblemEntry[] {
  const byArtifactPrints = new Map<string, PrintRecord[]>();
  for (const p of prints) {
    const aid = p.artifact;
    if (typeof aid !== "string" || !aid) continue;
    const isProblem = p.verdict === "failed" || (Array.isArray(p.reasons) && p.reasons.length > 0);
    if (!isProblem) continue;
    const arr = byArtifactPrints.get(aid);
    if (arr) arr.push(p);
    else byArtifactPrints.set(aid, [p]);
  }

  const byArtifactTickets = new Map<string, Ticket[]>();
  for (const t of tickets) {
    const aid = t.links?.artifact;
    if (typeof aid !== "string" || !aid) continue;
    const arr = byArtifactTickets.get(aid);
    if (arr) arr.push(t);
    else byArtifactTickets.set(aid, [t]);
  }

  const byArtifactNotes = new Map<string, NoteRecord[]>();
  for (const n of notes) {
    const mentionedArtifacts = new Set(
      noteMentionsOf(n)
        .filter((m) => m.kind === "artifact")
        .map((m) => m.id),
    );
    for (const aid of mentionedArtifacts) {
      const arr = byArtifactNotes.get(aid);
      if (arr) arr.push(n);
      else byArtifactNotes.set(aid, [n]);
    }
  }

  const ranked: ArtifactProblemEntry[] = [];
  for (const artifact of artifacts) {
    const failedPrints = byArtifactPrints.get(artifact.id) ?? [];
    const linkedTickets = byArtifactTickets.get(artifact.id) ?? [];
    const linkedNotes = byArtifactNotes.get(artifact.id) ?? [];
    const total = failedPrints.length + linkedTickets.length + linkedNotes.length;
    if (total > 0) {
      ranked.push({
        artifact,
        failedPrints,
        tickets: linkedTickets,
        notes: linkedNotes,
        total,
      });
    }
  }

  ranked.sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total;
    if (b.failedPrints.length !== a.failedPrints.length) return b.failedPrints.length - a.failedPrints.length;
    if (b.tickets.length !== a.tickets.length) return b.tickets.length - a.tickets.length;
    return a.artifact.title.localeCompare(b.artifact.title);
  });

  return ranked.slice(0, limit);
}

/** Generates a lowercase slug id unique against `existingIds`. */
export function makeNoteId(title: string, existingIds: Set<string>): string {
  const base =
    title
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/, "") || "note";
  if (!existingIds.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}-${n}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}
