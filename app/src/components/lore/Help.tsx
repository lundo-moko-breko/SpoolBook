import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { filterHelpTopics, HELP_TOPICS } from "../../help";
import {
  filterGuides,
  findGuide,
  groupGuides,
  GUIDES,
  parseHelpFocus,
} from "../../guides";
import MarkdownView from "../../markdown";
import { useWorkshop } from "../../workshop";

const HEADING_PREFIX = "help-h-";

export default function HelpTab(props: { focus?: string }) {
  const ws = useWorkshop();
  const [query, setQuery] = useState("");
  const parsedFocus = useMemo(() => parseHelpFocus(props.focus), [props.focus]);
  const [activeSlug, setActiveSlug] = useState<string | null>(() =>
    parsedFocus && findGuide(parsedFocus.slug) ? parsedFocus.slug : null,
  );
  const [pendingHeading, setPendingHeading] = useState<string | undefined>(() => parsedFocus?.heading);
  const readerRef = useRef<HTMLDivElement | null>(null);

  // Sync incoming focus (e.g. from openHelp(ws, slug, heading))
  useEffect(() => {
    if (!parsedFocus) return;
    if (findGuide(parsedFocus.slug)) {
      setActiveSlug(parsedFocus.slug);
      setPendingHeading(parsedFocus.heading);
    }
  }, [parsedFocus]);

  // Scroll to target heading (or top of reader) whenever active guide/heading changes.
  useEffect(() => {
    if (!activeSlug) return;
    const targetHeading = pendingHeading;
    const timer = window.setTimeout(() => {
      if (targetHeading) {
        const el = document.getElementById(`${HEADING_PREFIX}${targetHeading}`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
          setPendingHeading(undefined);
          return;
        }
      }
      readerRef.current?.scrollIntoView({ block: "start" });
      setPendingHeading(undefined);
    }, 40);
    return () => window.clearTimeout(timer);
  }, [activeSlug, pendingHeading]);

  const activeGuide = useMemo(() => (activeSlug ? findGuide(activeSlug) : undefined), [activeSlug]);

  const handleOpenGuide = useCallback(
    (slug: string, heading?: string) => {
      const targetSlug = slug || activeSlug;
      if (!targetSlug) return;
      if (findGuide(targetSlug)) {
        setActiveSlug(targetSlug);
        setPendingHeading(heading);
      }
    },
    [activeSlug],
  );

  const filteredGuides = useMemo(() => filterGuides(GUIDES, query), [query]);
  const groupedGuides = useMemo(() => groupGuides(filteredGuides), [filteredGuides]);
  const topicHits = useMemo(() => filterHelpTopics(HELP_TOPICS, query), [query]);
  const searching = query.trim().length > 0;

  if (activeGuide) {
    return (
      <div className="help-page reading" ref={readerRef}>
        <div className="help-reader-bar">
          <button
            type="button"
            className="btn small-btn"
            onClick={() => {
              setActiveSlug(null);
              setPendingHeading(undefined);
            }}
          >
            ‹ All help
          </button>
        </div>
        <article className="help-reader">
          <h1 className="help-reader-title">{activeGuide.title}</h1>
          <MarkdownView
            source={activeGuide.body}
            ws={ws}
            artifacts={[]}
            allowImages
            headingIdPrefix={HEADING_PREFIX}
            onOpenGuide={handleOpenGuide}
          />
        </article>
        <div className="help-reader-foot">
          <button
            type="button"
            className="btn small-btn"
            onClick={() => {
              setActiveSlug(null);
              setPendingHeading(undefined);
            }}
          >
            ‹ Back to all help
          </button>
        </div>
      </div>
    );
  }

  const hasAnyHit = groupedGuides.length > 0 || topicHits.length > 0;

  return (
    <div className="help-page reading">
      <div className="help-toolbar">
        <input
          type="search"
          className="search help-search"
          placeholder="Search guides and quick answers…"
          aria-label="Search guides and quick answers"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {searching && (
          <button type="button" className="linkish small" onClick={() => setQuery("")}>
            Clear
          </button>
        )}
      </div>

      {!hasAnyHit ? (
        <div className="empty">
          No guides or help topics match "{query.trim()}".{" "}
          <button type="button" className="linkish" onClick={() => setQuery("")}>
            Clear search
          </button>
        </div>
      ) : (
        <>
          {groupedGuides.length > 0 && (
            <section className="help-section" aria-label="Guides">
              {groupedGuides.map((group) => (
                <div key={group.id} className="help-group">
                  <h2 className="help-group-title">{group.title}</h2>
                  <div className="help-guide-grid">
                    {group.guides.map((guide) => (
                      <button
                        key={guide.slug}
                        type="button"
                        className="help-guide-card"
                        onClick={() => handleOpenGuide(guide.slug)}
                      >
                        <div className="help-guide-card-title">{guide.title}</div>
                        <div className="help-guide-card-desc muted small">{guide.description}</div>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </section>
          )}

          {topicHits.length > 0 && (
            <section className="help-section help-quick-section" aria-label="Quick answers">
              <h2 className="help-group-title">Quick answers</h2>
              <div className="help-list">
                {topicHits.map((topic) => (
                  <details key={topic.id} className="help-topic">
                    <summary>{topic.title}</summary>
                    <div className="help-topic-body">
                      {topic.body.split("\n\n").map((para, i) => (
                        <p key={i}>{para}</p>
                      ))}
                    </div>
                  </details>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
