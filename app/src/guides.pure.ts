import { parseMarkdownBlocks, type InlineToken, type MarkdownBlock } from "./notes.pure.ts";

export type GuideGroupId =
  | "start-here"
  | "printers-and-slicers"
  | "phone-and-alerts"
  | "filament-and-labels";

export interface GuideGroupMeta {
  id: GuideGroupId;
  title: string;
  slugs: readonly string[];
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

export const GUIDE_GROUPS: readonly GuideGroupMeta[] = [
  {
    id: "start-here",
    title: "Start here",
    slugs: ["getting-started"],
  },
  {
    id: "printers-and-slicers",
    title: "Printers and slicers",
    slugs: ["connect-a-printer", "print-from-orcaslicer", "presets"],
  },
  {
    id: "phone-and-alerts",
    title: "Phone and alerts",
    slugs: ["phone-and-hub", "phone-notifications", "away-from-home-tailscale"],
  },
  {
    id: "filament-and-labels",
    title: "Filament and labels",
    slugs: ["labels-and-nfc", "ble-hygrometers"],
  },
];

const SLUG_TO_GROUP = new Map<string, { group: GuideGroupId; order: number }>();
for (const g of GUIDE_GROUPS) {
  g.slugs.forEach((slug, idx) => {
    SLUG_TO_GROUP.set(slug, { group: g.id, order: idx });
  });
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
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  let title = cleanSlug.replace(/-/g, " ");
  let bodyStart = 0;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^#\s+(.+)$/);
    if (m) {
      title = m[1].trim();
      bodyStart = i + 1;
      break;
    }
  }

  const body = lines.slice(bodyStart).join("\n").trim();
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\n/g, " ").trim())
    .filter((p) => p && !p.startsWith("#") && !p.startsWith("!") && !p.startsWith("-") && !p.startsWith("|"));

  const rawDesc = (paragraphs[0] ?? `SpoolBook guide: ${title}.`)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`]/g, "")
    .trim();

  const description = rawDesc.length > 160 ? `${rawDesc.slice(0, 157)}...` : rawDesc;

  const blocks = parseMarkdownBlocks(body, { allowImages: true, allowGuideLinks: true });
  const headings: GuideHeading[] = [];
  const links: GuideLinkRef[] = [];
  collectHeadingsAndLinks(cleanSlug, blocks, headings, links);

  const meta = SLUG_TO_GROUP.get(cleanSlug);
  return {
    slug: cleanSlug,
    title,
    description,
    group: meta?.group ?? "filament-and-labels",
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
    const oa = SLUG_TO_GROUP.get(a.slug)?.order ?? 999;
    const ob = SLUG_TO_GROUP.get(b.slug)?.order ?? 999;
    if (oa !== ob) return oa - ob;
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

/** Case-insensitive search across guide title, description, headings, and body. */
export function filterGuides(docs: readonly GuideDoc[], query: string): GuideDoc[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...docs];
  return docs.filter((g) => {
    const hay = `${g.title}\n${g.description}\n${g.headings.map((h) => h.text).join("\n")}\n${g.body}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Format focus string for `ws.go("lore", "help:<slug>[#<heading>]")`. */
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
 * Validates that every internal guide link and every app `openHelp` target
 * points to an existing guide and (when specified) an existing heading anchor.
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
