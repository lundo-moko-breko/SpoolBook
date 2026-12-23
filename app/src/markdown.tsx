import { Fragment, type ReactNode } from "react";
import type { Artifact, NoteMentionKind } from "./types";
import { parseMarkdownBlocks, type InlineToken, type MarkdownBlock } from "./notes.pure";
import { MENTION_KIND_LABEL, resolveMention } from "./notes";
import type { Workshop } from "./workshop";

export interface MarkdownViewProps {
  source: string;
  ws: Workshop;
  artifacts: Artifact[];
  className?: string;
  /** Show links as plain words, for text that comes from the internet. */
  noLinks?: boolean;
}

/**
 * Safe Markdown renderer built strictly from React elements.
 * - Zero `dangerouslySetInnerHTML`.
 * - Zero third-party Markdown/HTML dependencies.
 * - Raw HTML renders as plain text.
 * - Links allow only `http:` / `https:` URLs, opening in a new tab with `noopener noreferrer`.
 * - `@[Label](kind:id)` mentions render as clickable in-app chips (struck-through if missing).
 */
export default function MarkdownView(props: MarkdownViewProps) {
  const { source, ws, artifacts, className } = props;
  const parsed = parseMarkdownBlocks(source ?? "");
  const blocks = props.noLinks ? parsed.map(withoutLinks) : parsed;

  if (blocks.length === 0) {
    return <div className={`md-view muted small ${className ?? ""}`.trim()}>Nothing written yet.</div>;
  }

  return (
    <div className={`md-view ${className ?? ""}`.trim()}>
      {blocks.map((block, idx) => renderBlock(block, idx, ws, artifacts))}
    </div>
  );
}

/** The same block with links and @-tags as the words they show. */
function withoutLinks(b: MarkdownBlock): MarkdownBlock {
  const words = (tokens: InlineToken[]): InlineToken[] =>
    tokens.map((t) => {
      if (t.type === "link" || t.type === "mention") return { type: "text", text: t.label };
      if (t.type === "strong" || t.type === "em") return { ...t, children: words(t.children) };
      return t;
    });
  if (b.type === "heading" || b.type === "paragraph") return { ...b, inlines: words(b.inlines) };
  if (b.type === "ul" || b.type === "ol") return { ...b, items: b.items.map(words) };
  if (b.type === "blockquote") return { ...b, blocks: b.blocks.map(withoutLinks) };
  return b;
}

function renderBlock(block: MarkdownBlock, key: number, ws: Workshop, artifacts: Artifact[]): ReactNode {
  switch (block.type) {
    case "heading": {
      const content = renderInlines(block.inlines, ws, artifacts);
      if (block.level === 1) return <h1 key={key} className="md-h1">{content}</h1>;
      if (block.level === 2) return <h2 key={key} className="md-h2">{content}</h2>;
      return <h3 key={key} className="md-h3">{content}</h3>;
    }
    case "hr":
      return <hr key={key} className="md-hr" />;
    case "code":
      return (
        <pre key={key} className="md-pre">
          <code>{block.text}</code>
        </pre>
      );
    case "blockquote":
      return (
        <blockquote key={key} className="md-quote">
          {block.blocks.map((b, i) => renderBlock(b, i, ws, artifacts))}
        </blockquote>
      );
    case "ul":
      return (
        <ul key={key} className="md-ul">
          {block.items.map((item, i) => (
            <li key={i}>{renderInlines(item, ws, artifacts)}</li>
          ))}
        </ul>
      );
    case "ol":
      return (
        <ol key={key} className="md-ol">
          {block.items.map((item, i) => (
            <li key={i}>{renderInlines(item, ws, artifacts)}</li>
          ))}
        </ol>
      );
    case "paragraph":
      return <p key={key} className="md-p">{renderInlines(block.inlines, ws, artifacts)}</p>;
  }
}

function renderInlines(tokens: InlineToken[], ws: Workshop, artifacts: Artifact[]): ReactNode[] {
  return tokens.map((tok, idx) => {
    switch (tok.type) {
      case "text":
        return <Fragment key={idx}>{renderLineBreaks(tok.text)}</Fragment>;
      case "code":
        return <code key={idx} className="md-code">{tok.text}</code>;
      case "strong":
        return <strong key={idx}>{renderInlines(tok.children, ws, artifacts)}</strong>;
      case "em":
        return <em key={idx}>{renderInlines(tok.children, ws, artifacts)}</em>;
      case "link":
        return (
          <a key={idx} className="md-link" href={tok.href} target="_blank" rel="noopener noreferrer">
            {tok.label}
          </a>
        );
      case "mention":
        return (
          <MentionChip
            key={idx}
            kind={tok.kind}
            id={tok.id}
            label={tok.label}
            ws={ws}
            artifacts={artifacts}
          />
        );
    }
  });
}

function renderLineBreaks(text: string): ReactNode {
  if (!text.includes("\n")) return text;
  const parts = text.split("\n");
  return parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <br />}
      {part}
    </Fragment>
  ));
}

function MentionChip(props: {
  kind: NoteMentionKind;
  id: string;
  label: string;
  ws: Workshop;
  artifacts: Artifact[];
}) {
  const resolved = resolveMention({ kind: props.kind, id: props.id }, props.label, props.ws, props.artifacts);
  const kindLabel = MENTION_KIND_LABEL[props.kind];
  if (!resolved.exists || !resolved.page) {
    return (
      <span className="mention-chip missing" title={`Missing ${kindLabel.toLowerCase()} (${props.id})`}>
        @{props.label}
      </span>
    );
  }
  return (
    <button
      type="button"
      className="mention-chip"
      title={`Open ${kindLabel}: ${resolved.label}`}
      onClick={() => props.ws.go(resolved.page!, resolved.focus)}
    >
      <span className="mention-kind">{kindLabel}</span>
      <span>@{resolved.label}</span>
    </button>
  );
}
