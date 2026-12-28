import { parseMarkdownBlocks, type InlineToken, type MarkdownBlock } from "./notes.pure.ts";

export type GuideGroupId =
  | "start-here"
  | "everyday-use"
  | "how-to"
  | "something-doesnt-work"
  | "words-we-use"
  | "credits";

export interface GuideGroupMeta {
  id: GuideGroupId;
  title: string;
}

export interface GuideHeading {
  id: string;
  text: string;
  level: 1 | 2 | 3;
}

export interface GuideLinkRef {
  fromSlug: string;
  slug: string;
  heading?: string;
  label: string;
}

export interface GuideDoc {
  slug: string;
  title: string;
  description: string;
  group: GuideGroupId;
  order: number;
  body: string;
  headings: GuideHeading[];
  links: GuideLinkRef[];
}

export interface GuideGroup {
  id: GuideGroupId;
  title: string;
  guides: GuideDoc[];
}

export interface HelpTarget {
  label: string;
  slug: string;
  heading?: string;
}

export interface GlossaryEntry {
  term: string;
  id: string;
  summary: string;
}

/**
 * Canonical Help book chapters, shared in order with spoolbook.net/help.
 * Individual pages opt into a chapter using YAML front matter (`chapter` and `order`),
 * so adding a new guide requires only a new `.md` file in `docs/guide/`.
 */
export const GUIDE_GROUPS: readonly GuideGroupMeta[] = [
  { id: "start-here", title: "Start here" },
  { id: "everyday-use", title: "Everyday use" },
  { id: "how-to", title: "How to" },
  { id: "something-doesnt-work", title: "Something doesn't work" },
  { id: "words-we-use", title: "Words we use" },
  { id: "credits", title: "Credits" },
];

const VALID_CHAPTERS = new Set<string>(GUIDE_GROUPS.map((g) => g.id));

export function chapterTitle(id: GuideGroupId): string {
  return GUIDE_GROUPS.find((g) => g.id === id)?.title ?? "Everyday use";
}

export function parseFrontMatter(raw: string): {
  meta: Record<string, string>;
  content: string;
} {
  const normalized = raw.replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { meta: {}, content: normalized };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  const endEof = endIdx === -1 && normalized.endsWith("\n---") ? normalized.length - 4 : endIdx;
  if (endEof === -1) {
    return { meta: {}, content: normalized };
  }
  const block = normalized.slice(4, endEof);
  const content = normalized.slice(endEof + 5);
  const meta: Record<string, string> = {};
  for (const line of block.split("\n")) {
    const m = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*)\s*$/);
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    meta[m[1].toLowerCase()] = val;
  }
  return { meta, content };
}

function inlinePlainText(tokens: InlineToken[]): string {
  return tokens
    .map((t) => {
      if (t.type === "text" || t.type === "code") return t.text;
      if (t.type === "strong" || t.type === "em") return inlinePlainText(t.children);
      if (t.type === "link" || t.type === "guide_link" || t.type === "mention") return t.label;
      if (t.type === "image") return t.alt;
      return "";
    })
    .join("");
}

function collectGuideLinksFromInlines(fromSlug: string, tokens: InlineToken[], out: GuideLinkRef[]) {
  for (const t of tokens) {
    if (t.type === "guide_link") {
      out.push({
        fromSlug,
        slug: t.slug || fromSlug,
        heading: t.heading,
        label: t.label,
      });
    } else if (t.type === "strong" || t.type === "em") {
      collectGuideLinksFromInlines(fromSlug, t.children, out);
    }
  }
}

function collectHeadingsAndLinks(
  fromSlug: string,
  blocks: MarkdownBlock[],
  headings: GuideHeading[],
  links: GuideLinkRef[],
) {
  for (const b of blocks) {
    switch (b.type) {
      case "heading":
        headings.push({ id: b.id, text: inlinePlainText(b.inlines).trim(), level: b.level });
        collectGuideLinksFromInlines(fromSlug, b.inlines, links);
        break;
      case "paragraph":
        collectGuideLinksFromInlines(fromSlug, b.inlines, links);
        break;
      case "ul":
      case "ol":
        for (const item of b.items) collectGuideLinksFromInlines(fromSlug, item, links);
        break;
      case "blockquote":
        collectHeadingsAndLinks(fromSlug, b.blocks, headings, links);
        break;
      case "table":
        for (const h of b.headers) collectGuideLinksFromInlines(fromSlug, h, links);
        for (const row of b.rows) {
          for (const cell of row) collectGuideLinksFromInlines(fromSlug, cell, links);
        }
        break;
      case "code":
      case "hr":
        break;
    }
  }
}

export function parseGuideDoc(slug: string, raw: string): GuideDoc {
  const cleanSlug = slug.toLowerCase();
  const { meta, content } = parseFrontMatter(raw);
  const lines = content.split("\n");
  let title = meta.title?.trim() || cleanSlug.replace(/-/g, " ");
  let bodyStart = 0;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^#\s+(.+)$/);
    if (m) {
      if (!meta.title?.trim()) title = m[1].trim();
      bodyStart = i + 1;
      break;
    }
  }

  const body = lines.slice(bodyStart).join("\n").trim();
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\n/g, " ").trim())
    .filter((p) => p && !p.startsWith("#") && !p.startsWith("!") && !p.startsWith("-") && !p.startsWith("|"));

  const rawDesc = (meta.description?.trim() || paragraphs[0] || `SpoolBook guide: ${title}.`)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`]/g, "")
    .trim();

  const description = rawDesc.length > 160 ? `${rawDesc.slice(0, 157)}...` : rawDesc;

  const blocks = parseMarkdownBlocks(body, { allowImages: true, allowGuideLinks: true });
  const headings: GuideHeading[] = [];
  const links: GuideLinkRef[] = [];
  collectHeadingsAndLinks(cleanSlug, blocks, headings, links);

  const chapterRaw = (meta.chapter || "").trim().toLowerCase();
  const group: GuideGroupId = VALID_CHAPTERS.has(chapterRaw)
    ? (chapterRaw as GuideGroupId)
    : "everyday-use";

  const parsedOrder = Number.parseInt(meta.order ?? "", 10);
  const order = Number.isFinite(parsedOrder) ? parsedOrder : 999;

  return {
    slug: cleanSlug,
    title,
    description,
    group,
    order,
    body,
    headings,
    links,
  };
}

export function sortGuides(docs: readonly GuideDoc[]): GuideDoc[] {
  const groupIndex = (id: GuideGroupId) => GUIDE_GROUPS.findIndex((g) => g.id === id);
  return docs.slice().sort((a, b) => {
    const ga = groupIndex(a.group);
    const gb = groupIndex(b.group);
    if (ga !== gb) return ga - gb;
    if (a.order !== b.order) return a.order - b.order;
    return a.title.localeCompare(b.title);
  });
}

export function groupGuides(docs: readonly GuideDoc[]): GuideGroup[] {
  const sorted = sortGuides(docs);
  return GUIDE_GROUPS.map((g) => ({
    id: g.id,
    title: g.title,
    guides: sorted.filter((doc) => doc.group === g.id),
  })).filter((g) => g.guides.length > 0);
}

/** Extracts individual glossary entries (`##` or `###` headings + first paragraph) from a glossary doc. */
export function extractGlossaryEntries(doc?: GuideDoc): GlossaryEntry[] {
  if (!doc) return [];
  const blocks = parseMarkdownBlocks(doc.body, { allowImages: false, allowGuideLinks: true });
  const out: GlossaryEntry[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === "heading" && (b.level === 2 || b.level === 3)) {
      const term = inlinePlainText(b.inlines).trim();
      const next = blocks[i + 1];
      const summary = next && next.type === "paragraph" ? inlinePlainText(next.inlines).trim() : "";
      if (term) out.push({ term, id: b.id, summary });
    }
  }
  return out;
}

/** Case-insensitive search across guide title, description, headings, chapter title, and body. */
export function filterGuides(docs: readonly GuideDoc[], query: string): GuideDoc[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...docs];
  return docs.filter((g) => {
    const hay = `${chapterTitle(g.group)}\n${g.title}\n${g.description}\n${g.headings.map((h) => h.text).join("\n")}\n${g.body}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Case-insensitive search over glossary terms and definitions. */
export function filterGlossary(entries: readonly GlossaryEntry[], query: string): GlossaryEntry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...entries];
  return entries.filter((e) => {
    const hay = `${e.term}\n${e.summary}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Format focus string for `ws.go("settings", "help:<slug>[#<heading>]")`. */
export function formatHelpFocus(slug: string, heading?: string): string {
  const cleanSlug = slug.trim().toLowerCase();
  const cleanHeading = heading?.trim().toLowerCase();
  return cleanHeading ? `help:${cleanSlug}#${cleanHeading}` : `help:${cleanSlug}`;
}

/** Parse focus string passed into HelpTab (`"<slug>"` or `"<slug>#<heading>"`). */
export function parseHelpFocus(focus?: string): { slug: string; heading?: string } | null {
  if (!focus) return null;
  const trimmed = focus.trim().replace(/^help:/, "");
  if (!trimmed) return null;
  const hash = trimmed.indexOf("#");
  if (hash === -1) return { slug: trimmed.toLowerCase() };
  const slug = trimmed.slice(0, hash).toLowerCase();
  const heading = trimmed.slice(hash + 1).toLowerCase() || undefined;
  return slug ? { slug, heading } : null;
}

/**
 * Validates YAML front matter on a raw guide file:
 * - requires `chapter` matching one of `GUIDE_GROUPS`
 * - requires `order` to be a positive integer
 */
export function validateGuideFrontMatter(slug: string, raw: string): string[] {
  const { meta } = parseFrontMatter(raw);
  const errors: string[] = [];
  const chapter = (meta.chapter ?? "").trim().toLowerCase();
  if (!chapter) {
    errors.push(`Guide "${slug}" is missing front matter "chapter"`);
  } else if (!VALID_CHAPTERS.has(chapter)) {
    errors.push(`Guide "${slug}" has unknown chapter "${chapter}"`);
  }
  const orderRaw = (meta.order ?? "").trim();
  if (!orderRaw || !/^\d+$/.test(orderRaw) || Number.parseInt(orderRaw, 10) <= 0) {
    errors.push(`Guide "${slug}" must have a positive integer front matter "order" (got "${orderRaw}")`);
  }
  return errors;
}

/**
 * Validates that no two guides in the same chapter share the same `order` value.
 */
export function validateGuideOrdering(guides: readonly GuideDoc[]): string[] {
  const seen = new Map<string, string>();
  const errors: string[] = [];
  for (const g of guides) {
    const key = `${g.group}:${g.order}`;
    const prev = seen.get(key);
    if (prev) {
      errors.push(`Guides "${prev}" and "${g.slug}" share duplicate (chapter=${g.group}, order=${g.order})`);
    } else {
      seen.set(key, g.slug);
    }
  }
  return errors;
}

/**
 * Validates that every internal guide link and every app `openHelp` target
 * points to an existing guide (or "credits") and (when specified) an existing heading anchor.
 * Returns a list of human-readable error strings (empty = all valid).
 */
export function validateGuidesAndTargets(
  guides: readonly GuideDoc[],
  appTargets: readonly HelpTarget[],
): string[] {
  const bySlug = new Map(guides.map((g) => [g.slug, g]));
  const errors: string[] = [];

  for (const g of guides) {
    for (const link of g.links) {
      if (link.slug === "credits") continue;
      const target = bySlug.get(link.slug);
      if (!target) {
        errors.push(`Guide "${g.slug}" links to missing guide "${link.slug}" (label: "${link.label}")`);
        continue;
      }
      if (link.heading && !target.headings.some((h) => h.id === link.heading)) {
        errors.push(
          `Guide "${g.slug}" links to missing heading "#${link.heading}" in "${link.slug}" (label: "${link.label}")`,
        );
      }
    }
  }

  for (const t of appTargets) {
    if (t.slug === "credits") continue;
    const target = bySlug.get(t.slug);
    if (!target) {
      errors.push(`App help link "${t.label}" points to missing guide "${t.slug}"`);
      continue;
    }
    if (t.heading && !target.headings.some((h) => h.id === t.heading)) {
      errors.push(`App help link "${t.label}" points to missing heading "#${t.heading}" in "${t.slug}"`);
    }
  }

  return errors;
}
