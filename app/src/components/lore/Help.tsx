import { useMemo, useState } from "react";
import { filterHelpTopics, HELP_TOPICS } from "../../help";

export default function HelpTab() {
  const [query, setQuery] = useState("");
  const hits = useMemo(() => filterHelpTopics(HELP_TOPICS, query), [query]);
  const searching = query.trim().length > 0;

  return (
    <div className="help-page reading">
      <div className="help-toolbar">
        <input
          type="search"
          className="search help-search"
          placeholder="Search help topics…"
          aria-label="Search help topics"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {searching && (
          <button type="button" className="linkish small" onClick={() => setQuery("")}>
            Clear
          </button>
        )}
      </div>

      {hits.length > 0 ? (
        <div className="help-list">
          {hits.map((topic) => (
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
      ) : (
        <div className="empty">
          No help topics match "{query.trim()}".{" "}
          <button type="button" className="linkish" onClick={() => setQuery("")}>
            Clear search
          </button>
        </div>
      )}
    </div>
  );
}
