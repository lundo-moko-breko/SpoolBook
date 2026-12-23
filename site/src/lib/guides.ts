import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { marked } from "marked";

export interface GuideDoc {
  slug: string;
  title: string;
  description: string;
  html: string;
}

const GUIDE_DIR = resolve(process.cwd(), "..", "docs", "guide");

const GUIDE_ORDER = [
  "getting-started",
  "phone-and-hub",
  "labels-and-nfc",
  "presets",
];

function rewriteLinks(md: string): string {
  // Rewrite sibling guide links like (phone-and-hub.md) -> (/guides/phone-and-hub)
  return md.replace(/\]\(([a-z0-9-]+)\.md(#[^)]+)?\)/gi, (_m, slug: string, hash = "") => {
    return `](/guides/${slug.toLowerCase()}${hash})`;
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
      const html = marked.parse(rewriteLinks(body), { async: false });
      docs.push({ slug, title, description, html });
    } catch {
      // Skip unreadable files instead of failing the build.
    }
  }

  docs.sort((a, b) => {
    const ia = GUIDE_ORDER.indexOf(a.slug);
    const ib = GUIDE_ORDER.indexOf(b.slug);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.title.localeCompare(b.title);
  });

  return docs;
}
