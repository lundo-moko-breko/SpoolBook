import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { filterHelpTopics, HELP_TOPICS } from "../../help";
import {
  chapterTitle,
  filterGlossary,
  filterGuides,
  findGuide,
  GLOSSARY_ENTRIES,
  GROUPED_GUIDES,
  GUIDES,
  parseHelpFocus,
  type GuideGroupId,
} from "../../guides";
import MarkdownView from "../../markdown";
import { useWorkshop } from "../../workshop";

const CreditsView = lazy(() => import("./CreditsView"));
const HEADING_PREFIX = "help-h-";
const QUICK_ANSWERS_SLUG = "quick-answers";
const CREDITS_SLUG = "credits";

interface BookPageItem {
  slug: string;
  title: string;
  chapterId: GuideGroupId;
  chapterLabel: string;
}

const BOOK_PAGES: BookPageItem[] = [
  ...GUIDES.map((g) => ({
    slug: g.slug,
    title: g.title,
    chapterId: g.group,
    chapterLabel: chapterTitle(g.group),
  })),
  {
    slug: CREDITS_SLUG,
    title: "Credits and licenses",
    chapterId: "credits",
    chapterLabel: "Credits",
  },
];

function isValidBookSlug(slug: string): boolean {
  return slug === CREDITS_SLUG || slug === QUICK_ANSWERS_SLUG || !!findGuide(slug);
}

export default function HelpTab(props: { focus?: string; onBackToSettings?: () => void }) {
  const ws = useWorkshop();
  const [query, setQuery] = useState("");
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const parsedFocus = useMemo(() => parseHelpFocus(props.focus), [props.focus]);
  const defaultSlug = GUIDES[0]?.slug ?? CREDITS_SLUG;

  const [activeSlug, setActiveSlug] = useState<string>(() => {
    if (parsedFocus && isValidBookSlug(parsedFocus.slug)) return parsedFocus.slug;
    return defaultSlug;
  });
  const [jump, setJump] = useState<{ heading?: string }>(() => ({ heading: parsedFocus?.heading }));
  const readerRef = useRef<HTMLDivElement | null>(null);
  const didMountRef = useRef(false);

  // Sync incoming focus (e.g. from openHelp(ws, slug, heading))
  useEffect(() => {
    if (!parsedFocus) return;
    if (isValidBookSlug(parsedFocus.slug)) {
      setActiveSlug(parsedFocus.slug);
      setJump({ heading: parsedFocus.heading });
      setQuery("");
      setChaptersOpen(false);
    }
  }, [parsedFocus]);

  // Scroll to target heading (or top of page) whenever active page/heading changes,
  // keeping the sticky search header in view.
  useEffect(() => {
    const targetHeading = jump.heading;
    const isInitial = !didMountRef.current;
    didMountRef.current = true;
    if (isInitial && !targetHeading) return;
    const timer = window.setTimeout(() => {
      if (targetHeading) {
        const el = document.getElementById(`${HEADING_PREFIX}${targetHeading}`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
          return;
        }
      }
      const scroller = readerRef.current?.closest("main") ?? document.scrollingElement;
      if (scroller && "scrollTo" in scroller) {
        scroller.scrollTo({ top: 0, behavior: "auto" });
      }
      window.scrollTo({ top: 0, behavior: "auto" });
    }, 40);
    return () => window.clearTimeout(timer);
  }, [activeSlug, jump]);

  const openPage = useCallback((slug: string, heading?: string) => {
    const targetSlug = slug || defaultSlug;
    if (!isValidBookSlug(targetSlug)) return;
    setActiveSlug(targetSlug);
    setJump({ heading });
    setQuery("");
    setChaptersOpen(false);
  }, [defaultSlug]);

  const activeGuide = useMemo(
    () => (activeSlug !== CREDITS_SLUG && activeSlug !== QUICK_ANSWERS_SLUG ? findGuide(activeSlug) : undefined),
    [activeSlug],
  );

  const bookIdx = useMemo(() => BOOK_PAGES.findIndex((p) => p.slug === activeSlug), [activeSlug]);
  const prevPage = bookIdx > 0 ? BOOK_PAGES[bookIdx - 1] : null;
  const nextPage = bookIdx >= 0 && bookIdx < BOOK_PAGES.length - 1 ? BOOK_PAGES[bookIdx + 1] : null;

  // Unified search across guides, quick answers, glossary terms, and Credits.
  const searching = query.trim().length > 0;
  const guideHits = useMemo(() => (searching ? filterGuides(GUIDES, query) : []), [searching, query]);
  const topicHits = useMemo(() => (searching ? filterHelpTopics(HELP_TOPICS, query) : []), [searching, query]);
  const glossaryHits = useMemo(() => (searching ? filterGlossary(GLOSSARY_ENTRIES, query) : []), [searching, query]);
  const creditsHit = useMemo(() => {
    if (!searching) return false;
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const hay = "credits open source projects filament databases artwork third-party packages licenses rust npm";
    return words.every((w) => hay.includes(w));
  }, [searching, query]);

  const totalSearchHits = guideHits.length + topicHits.length + glossaryHits.length + (creditsHit ? 1 : 0);

  return (
    <div className="help-book">
      <div className="help-book-top">
        {props.onBackToSettings && (
          <button
            type="button"
            className="btn small ghost help-back-btn"
            onClick={props.onBackToSettings}
          >
            ← Device Settings
          </button>
        )}

        <button
          type="button"
          className="btn small help-chapters-btn"
          aria-expanded={chaptersOpen}
          aria-controls="help-book-chapters"
          onClick={() => setChaptersOpen((v) => !v)}
        >
          {chaptersOpen ? "Hide chapters" : "Chapters"}
        </button>

        <div className="help-book-search-wrap">
          <input
            type="search"
            className="search help-book-search"
            placeholder="Search guides, quick answers, and words we use…"
            aria-label="Search Help book"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && searching) {
                e.preventDefault();
                setQuery("");
              }
            }}
          />
          {searching && (
            <button type="button" className="linkish small" onClick={() => setQuery("")}>
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="help-book-body">
        <nav
          id="help-book-chapters"
          className={`help-book-nav ${chaptersOpen ? "is-open" : ""}`}
          aria-label="Help chapters"
        >
          {GROUPED_GUIDES.map((group) => (
            <div key={group.id} className="help-book-chapter">
              <div className="help-book-chapter-title">{group.title}</div>
              <ul className="help-book-chapter-list">
                {group.guides.map((g) => {
                  const isCurrent = !searching && activeSlug === g.slug;
                  return (
                    <li key={g.slug}>
                      <button
                        type="button"
                        className={`help-book-link ${isCurrent ? "on" : ""}`}
                        aria-current={isCurrent ? "page" : undefined}
                        onClick={() => openPage(g.slug)}
                      >
                        {g.title}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}

          <div className="help-book-chapter">
            <div className="help-book-chapter-title">Quick answers</div>
            <ul className="help-book-chapter-list">
              <li>
                <button
                  type="button"
                  className={`help-book-link ${!searching && activeSlug === QUICK_ANSWERS_SLUG ? "on" : ""}`}
                  aria-current={!searching && activeSlug === QUICK_ANSWERS_SLUG ? "page" : undefined}
                  onClick={() => openPage(QUICK_ANSWERS_SLUG)}
                >
                  Common questions
                </button>
              </li>
            </ul>
          </div>

          <div className="help-book-chapter">
            <div className="help-book-chapter-title">Credits</div>
            <ul className="help-book-chapter-list">
              <li>
                <button
                  type="button"
                  className={`help-book-link ${!searching && activeSlug === CREDITS_SLUG ? "on" : ""}`}
                  aria-current={!searching && activeSlug === CREDITS_SLUG ? "page" : undefined}
                  onClick={() => openPage(CREDITS_SLUG)}
                >
                  Projects, artwork, and licenses
                </button>
              </li>
            </ul>
          </div>
        </nav>

        <div className="help-book-main" ref={readerRef}>
          {searching ? (
            <div className="help-search-results">
              <div className="small muted" style={{ marginBottom: 12 }}>
                {totalSearchHits} {totalSearchHits === 1 ? "result" : "results"} for "{query.trim()}"
              </div>

              {totalSearchHits === 0 ? (
                <div className="empty">
                  Nothing in Help matches "{query.trim()}".{" "}
                  <button type="button" className="linkish" onClick={() => setQuery("")}>
                    Clear search
                  </button>
                </div>
              ) : (
                <div className="help-result-list">
                  {guideHits.map((g) => (
                    <button
                      key={`g-${g.slug}`}
                      type="button"
                      className="help-result-card"
                      onClick={() => openPage(g.slug)}
                    >
                      <span className="help-chapter-badge">{chapterTitle(g.group)}</span>
                      <div className="help-result-title">{g.title}</div>
                      <div className="small muted">{g.description}</div>
                    </button>
                  ))}

                  {glossaryHits.map((entry) => (
                    <button
                      key={`w-${entry.id}`}
                      type="button"
                      className="help-result-card"
                      onClick={() => openPage("words-we-use", entry.id)}
                    >
                      <span className="help-chapter-badge">Words we use</span>
                      <div className="help-result-title">{entry.term}</div>
                      {entry.summary && <div className="small muted">{entry.summary}</div>}
                    </button>
                  ))}

                  {topicHits.map((topic) => (
                    <div key={`q-${topic.id}`} className="help-result-card help-result-topic">
                      <span className="help-chapter-badge">Quick answers</span>
                      <div className="help-result-title">{topic.title}</div>
                      <div className="help-topic-body small">
                        {topic.body.split("\n\n").map((para, i) => (
                          <p key={i}>{para}</p>
                        ))}
                      </div>
                    </div>
                  ))}

                  {creditsHit && (
                    <button
                      type="button"
                      className="help-result-card"
                      onClick={() => openPage(CREDITS_SLUG)}
                    >
                      <span className="help-chapter-badge">Credits</span>
                      <div className="help-result-title">Projects, artwork, and package licenses</div>
                      <div className="small muted">
                        Open-source projects, filament databases, artwork, and full third-party package licenses.
                      </div>
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : activeSlug === CREDITS_SLUG ? (
            <article className="help-book-article">
              <div className="help-book-kicker">Credits</div>
              <h1 className="md-h1">Credits</h1>
              <Suspense fallback={<div className="small muted">Loading credits and package licenses…</div>}>
                <CreditsView />
              </Suspense>
            </article>
          ) : activeSlug === QUICK_ANSWERS_SLUG ? (
            <article className="help-book-article">
              <div className="help-book-kicker">Quick answers</div>
              <h1 className="md-h1">Common questions</h1>
              <div className="help-list">
                {HELP_TOPICS.map((topic) => (
                  <details key={topic.id} className="help-topic" open>
                    <summary>{topic.title}</summary>
                    <div className="help-topic-body">
                      {topic.body.split("\n\n").map((para, i) => (
                        <p key={i}>{para}</p>
                      ))}
                    </div>
                  </details>
                ))}
              </div>
            </article>
          ) : activeGuide ? (
            <article className="help-book-article">
              <div className="help-book-kicker">{chapterTitle(activeGuide.group)}</div>
              <h1 className="md-h1">{activeGuide.title}</h1>
              <MarkdownView
                source={activeGuide.body}
                ws={ws}
                artifacts={[]}
                allowImages
                headingIdPrefix={HEADING_PREFIX}
                onOpenGuide={openPage}
              />
            </article>
          ) : null}

          {!searching && (prevPage || nextPage) && (
            <nav className="help-book-pager" aria-label="Page navigation">
              {prevPage ? (
                <button type="button" className="help-pager-btn is-prev" onClick={() => openPage(prevPage.slug)}>
                  <span className="small muted">Previous</span>
                  <strong>{prevPage.title}</strong>
                </button>
              ) : (
                <span />
              )}
              {nextPage ? (
                <button type="button" className="help-pager-btn is-next" onClick={() => openPage(nextPage.slug)}>
                  <span className="small muted">Next</span>
                  <strong>{nextPage.title}</strong>
                </button>
              ) : (
                <span />
              )}
            </nav>
          )}
        </div>
      </div>
    </div>
  );
}
