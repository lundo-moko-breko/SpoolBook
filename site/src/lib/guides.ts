import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { Marked } from "marked";

export interface GuideHeading {
  id: string;
  text: string;
  level: number;
}

export interface GuideDoc {
  slug: string;
  title: string;
  description: string;
  group: GuideGroupId;
  headings: GuideHeading[];
  html: string;
}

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

export interface GuideGroup {
  id: GuideGroupId;
  title: string;
  guides: GuideDoc[];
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

const GUIDE_DIR = resolve(process.cwd(), "..", "docs", "guide");

const SLUG_TO_GROUP = new Map<string, { group: GuideGroupId; order: number }>();
for (const g of GUIDE_GROUPS) {
  g.slugs.forEach((slug, idx) => {
    SLUG_TO_GROUP.set(slug, { group: g.id, order: idx });
  });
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
  // Rewrite sibling guide links like (phone-and-hub.md) -> (/help/phone-and-hub)
  return md.replace(/\]\(([a-z0-9-]+)\.md(#[^)]+)?\)/gi, (_m, slug: string, hash = "") => {
    return `](/help/${slug.toLowerCase()}${hash})`;
  });
}

function extractTitleAndSummary(md: string, fallbackSlug: string): {
  title: string;
  description: string;
  body: string;
} {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let title = fallbackSlug.replace(/-/g, " ");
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
      const { title, description, body } = extractTitleAndSummary(raw, slug);
      const { html, headings } = renderGuideMarkdown(body);
      const meta = SLUG_TO_GROUP.get(slug);
      docs.push({
        slug,
        title,
        description,
        group: meta?.group ?? "filament-and-labels",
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
    const oa = SLUG_TO_GROUP.get(a.slug)?.order ?? 999;
    const ob = SLUG_TO_GROUP.get(b.slug)?.order ?? 999;
    if (oa !== ob) return oa - ob;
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
