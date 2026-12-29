import type { Workshop } from "./workshop";
import {
  extractGlossaryEntries,
  formatHelpFocus,
  groupGuides,
  parseGuideDoc,
  sortGuides,
  type GlossaryEntry,
  type GuideDoc,
  type GuideGroup,
} from "./guides.pure";
import { HELP_LINK_TARGETS } from "./helpTargets";

export { HELP_LINK_TARGETS };
export {
  chapterTitle,
  extractGlossaryEntries,
  filterGlossary,
  filterGuides,
  formatHelpFocus,
  groupGuides,
  GUIDE_GROUPS,
  parseFrontMatter,
  parseHelpFocus,
  type GlossaryEntry,
  type GuideDoc,
  type GuideGroup,
  type GuideGroupId,
  type GuideHeading,
  type HelpTarget,
} from "./guides.pure";

// Bundle every guide in docs/guide/*.md at build time so Help works offline
// and always matches the installed SpoolBook version.
const RAW_GUIDES = import.meta.glob("../../docs/guide/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

export const GUIDES: GuideDoc[] = sortGuides(
  Object.entries(RAW_GUIDES).map(([path, raw]) => {
    const file = path.split("/").pop() ?? path;
    const slug = file.replace(/\.md$/i, "").toLowerCase();
    return parseGuideDoc(slug, raw);
  }),
);

export const GROUPED_GUIDES: GuideGroup[] = groupGuides(GUIDES);

export const GLOSSARY_ENTRIES: GlossaryEntry[] = extractGlossaryEntries(
  GUIDES.find((g) => g.slug === "words-we-use"),
);

export function findGuide(slug: string): GuideDoc | undefined {
  const clean = slug.trim().toLowerCase();
  return GUIDES.find((g) => g.slug === clean);
}

/** Open Device Settings › Help directly to a guide (and optional heading anchor). */
export function openHelp(ws: Pick<Workshop, "go">, slug: string, heading?: string): void {
  ws.go("settings", `help:${formatHelpFocus(slug, heading)}`);
}
