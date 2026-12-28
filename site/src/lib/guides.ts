import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { Marked } from "marked";

export interface GuideHeading {
  id: string;
  text: string;
  level: number;
}

export type GuideGroupId =
  | "start-here"
  | "everyday-use"
  | "how-to"
  | "something-doesnt-work"
  | "words-we-use"
  | "credits";

export interface GuideDoc {
  slug: string;
  title: string;
  description: string;
  group: GuideGroupId;
  order: number;
  headings: GuideHeading[];
  html: string;
}

export interface GuideGroupMeta {
  id: GuideGroupId;
  title: string;
}

export interface GuideGroup {
  id: GuideGroupId;
  title: string;
  guides: GuideDoc[];
}

export interface BookNavItem {
  slug: string;
  title: string;
  href: string;
  group: GuideGroupId;
}

export const GUIDE_GROUPS: readonly GuideGroupMeta[] = [
  { id: "start-here", title: "Start here" },
  { id: "everyday-use", title: "Everyday use" },
  { id: "how-to", title: "How to" },
  { id: "something-doesnt-work", title: "Something doesn't work" },
  { id: "words-we-use", title: "Words we use" },
  { id: "credits", title: "Credits" },
];

const VALID_CHAPTERS = new Set<string>(GUIDE_GROUPS.map((g) => g.id));
const GUIDE_DIR = resolve(process.cwd(), "..", "docs", "guide");

export function chapterTitle(id: GuideGroupId): string {
  return GUIDE_GROUPS.find((g) => g.id === id)?.title ?? "Everyday use";
}

function parseFrontMatter(raw: string): { meta: Record<string, string>; content: string } {
  const normalized = raw.replace(/\r\n?/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { meta: {}, content: normalized };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  const endEof = endIdx === -1 && normalized.endsWith("\n---") ? normalized.length - 4 : endIdx;
  if (endEof === -1) return { meta: {}, content: normalized };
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

function rewriteLinks(md: string): string {
  return md.replace(/\]\(([a-z0-9-]+)\.md(#[^)]+)?\)/gi, (_m, slug: string, hash = "") => {
    return `](/help/${slug.toLowerCase()}${hash})`;
  });
}

function extractTitleAndSummary(
  md: string,
  fallbackSlug: string,
  meta: Record<string, string>,
): { title: string; description: string; body: string } {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let title = meta.title?.trim() || fallbackSlug.replace(/-/g, " ");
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
  return { title, description, body };
}

function renderGuideMarkdown(md: string): { html: string; headings: GuideHeading[] } {
  const headings: GuideHeading[] = [];
  const seen = new Map<string, number>();

  const instance = new Marked({
    renderer: {
      heading({ tokens, depth, text }) {
        const base = slugifyHeading(text);
        const count = (seen.get(base) ?? 0) + 1;
        seen.set(base, count);
        const id = count === 1 ? base : `${base}-${count}`;
        const plainText = text
          .replace(/`([^`]+)`/g, "$1")
          .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
          .replace(/[*_~]/g, "")
          .trim();
        headings.push({ id, text: plainText, level: depth });
        const inner = this.parser.parseInline(tokens);
        return `<h${depth} id="${id}">${inner}</h${depth}>\n`;
      },
      image({ href, text }) {
        const cleanHref = (href ?? "").trim();
        const fileName = cleanHref.split("/").pop() ?? "";
        const safeAlt = (text ?? "").replace(/"/g, "&quot;");
        if (fileName.toLowerCase().endsWith(".svg") && /^[a-z0-9._-]+$/i.test(fileName)) {
          const svgPath = join(GUIDE_DIR, fileName);
          if (existsSync(svgPath)) {
            const svg = readFileSync(svgPath, "utf8");
            return `<figure class="guide-svg" role="img" aria-label="${safeAlt}">${svg}</figure>`;
          }
        }
        const screenMatch = cleanHref.match(/^\/help\/screens\/([a-z0-9-]+)\.webp$/i);
        if (screenMatch) {
          const base = screenMatch[1];
          return `<figure class="guide-screen"><picture><source srcset="/help/screens/${base}-light.webp" media="(prefers-color-scheme: light)" /><img src="/help/screens/${base}-dark.webp" alt="${safeAlt}" loading="lazy" /></picture></figure>`;
        }
        const safeHref = cleanHref.replace(/"/g, "&quot;");
        return `<img src="${safeHref}" alt="${safeAlt}" loading="lazy" />`;
      },
    },
  });

  const html = instance.parse(rewriteLinks(md), { async: false });
  return { html, headings };
}

export function loadGuides(): GuideDoc[] {
  if (!existsSync(GUIDE_DIR)) return [];
  let files: string[] = [];
  try {
    files = readdirSync(GUIDE_DIR).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }

  const docs: GuideDoc[] = [];
  for (const file of files) {
    const full = join(GUIDE_DIR, file);
    if (!existsSync(full)) continue;
    try {
      const raw = readFileSync(full, "utf8");
      const slug = basename(file, ".md").toLowerCase();
      const { meta, content } = parseFrontMatter(raw);
      const { title, description, body } = extractTitleAndSummary(content, slug, meta);
      const { html, headings } = renderGuideMarkdown(body);
      const chapterRaw = (meta.chapter || "").trim().toLowerCase();
      const group: GuideGroupId = VALID_CHAPTERS.has(chapterRaw)
        ? (chapterRaw as GuideGroupId)
        : "everyday-use";
      const parsedOrder = Number.parseInt(meta.order ?? "", 10);
      const order = Number.isFinite(parsedOrder) ? parsedOrder : 999;

      docs.push({
        slug,
        title,
        description,
        group,
        order,
        headings,
        html,
      });
    } catch {
      // Skip unreadable files instead of failing the build.
    }
  }

  const groupIndex = (id: GuideGroupId) => GUIDE_GROUPS.findIndex((g) => g.id === id);

  docs.sort((a, b) => {
    const ga = groupIndex(a.group);
    const gb = groupIndex(b.group);
    if (ga !== gb) return ga - gb;
    if (a.order !== b.order) return a.order - b.order;
    return a.title.localeCompare(b.title);
  });

  return docs;
}

export function loadGroupedGuides(): GuideGroup[] {
  const all = loadGuides();
  return GUIDE_GROUPS.map((g) => ({
    id: g.id,
    title: g.title,
    guides: all.filter((doc) => doc.group === g.id),
  })).filter((g) => g.guides.length > 0);
}

/** Flat ordered list of every Help book page including Credits for Previous/Next links. */
export function loadBookSequence(): BookNavItem[] {
  const items: BookNavItem[] = loadGuides().map((g) => ({
    slug: g.slug,
    title: g.title,
    href: `/help/${g.slug}`,
    group: g.group,
  }));
  items.push({
    slug: "credits",
    title: "Credits and licenses",
    href: "/help/credits",
    group: "credits",
  });
  return items;
}
