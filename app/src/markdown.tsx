import { Fragment, type ReactNode } from "react";
import { inDemo } from "./api";
import type { Artifact, NoteMentionKind } from "./types";
import { parseMarkdownBlocks, type InlineToken, type MarkdownBlock } from "./notes.pure";
import { MENTION_KIND_LABEL, resolveMention } from "./notes";
import type { Workshop } from "./workshop";

// Compile-time bundled SVG diagrams from docs/guide/*.svg so they render inline
// and inherit SpoolBook theme CSS variables in both light and dark themes.
const RAW_GUIDE_SVGS = import.meta.glob("../../docs/guide/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const BUNDLED_GUIDE_SVGS = new Map<string, string>(
  Object.entries(RAW_GUIDE_SVGS).map(([path, svg]) => [path.split("/").pop() ?? path, svg]),
);

function lookupBundledSvg(src: string): string | undefined {
  const clean = src.trim().replace(/^\.\//, "");
  const name = clean.split("/").pop() ?? clean;
  if (!name.toLowerCase().endsWith(".svg")) return undefined;
  return BUNDLED_GUIDE_SVGS.get(name);
}

export interface MarkdownViewProps {
  source: string;
  ws: Workshop;
  artifacts: Artifact[];
  className?: string;
  /** Show links as plain words, for text that comes from the internet. */
  noLinks?: boolean;
  /** Allow safe images (`![alt](src)`) — enabled for bundled help guides, off for user notes. */
  allowImages?: boolean;
  /** Handler for relative guide links (`*.md` and `#heading`). Enables guide link parsing when provided. */
  onOpenGuide?: (slug: string, heading?: string) => void;
  /** Optional DOM ID prefix for headings (e.g. `help-h-`) to avoid colliding with page IDs. */
  headingIdPrefix?: string;
}

interface RenderCtx {
  ws: Workshop;
  artifacts: Artifact[];
  onOpenGuide?: (slug: string, heading?: string) => void;
  headingIdPrefix: string;
}

/**
 * Safe Markdown renderer built strictly from React elements.
 * - Zero `dangerouslySetInnerHTML`.
 * - Zero third-party Markdown/HTML dependencies.
 * - Raw HTML renders as plain text.
 * - External links allow only `http:` / `https:` URLs, opening in a new tab with `noopener noreferrer`.
 * - Relative guide links (`*.md`, `#heading`) call `onOpenGuide` when provided.
 * - `@[Label](kind:id)` mentions render as clickable in-app chips (struck-through if missing).
 */
export default function MarkdownView(props: MarkdownViewProps) {
  const { source, ws, artifacts, className, noLinks = false, allowImages = false, onOpenGuide, headingIdPrefix = "" } = props;
  const parsed = parseMarkdownBlocks(source ?? "", {
    allowImages,
    allowGuideLinks: !!onOpenGuide,
  });
  const blocks = noLinks ? parsed.map(withoutLinks) : parsed;

  if (blocks.length === 0) {
    return <div className={`md-view muted small ${className ?? ""}`.trim()}>Nothing written yet.</div>;
  }

  const ctx: RenderCtx = { ws, artifacts, onOpenGuide, headingIdPrefix };
  return (
    <div className={`md-view ${className ?? ""}`.trim()}>
      {blocks.map((block, idx) => renderBlock(block, idx, ctx))}
    </div>
  );
}

/** The same block with links and @-tags as the words they show. */
function withoutLinks(b: MarkdownBlock): MarkdownBlock {
  const words = (tokens: InlineToken[]): InlineToken[] =>
    tokens.map((t) => {
      if (t.type === "link" || t.type === "guide_link" || t.type === "mention") return { type: "text", text: t.label };
      if (t.type === "strong" || t.type === "em") return { ...t, children: words(t.children) };
      return t;
    });
  if (b.type === "heading" || b.type === "paragraph") return { ...b, inlines: words(b.inlines) };
  if (b.type === "ul" || b.type === "ol") return { ...b, items: b.items.map(words) };
  if (b.type === "table") return { ...b, headers: b.headers.map(words), rows: b.rows.map((r) => r.map(words)) };
  if (b.type === "blockquote") return { ...b, blocks: b.blocks.map(withoutLinks) };
  return b;
}

function renderBlock(block: MarkdownBlock, key: number, ctx: RenderCtx): ReactNode {
  switch (block.type) {
    case "heading": {
      const content = renderInlines(block.inlines, ctx);
      const id = `${ctx.headingIdPrefix}${block.id}`;
      if (block.level === 1) return <h1 key={key} id={id} className="md-h1">{content}</h1>;
      if (block.level === 2) return <h2 key={key} id={id} className="md-h2">{content}</h2>;
      return <h3 key={key} id={id} className="md-h3">{content}</h3>;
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
          {block.blocks.map((b, i) => renderBlock(b, i, ctx))}
        </blockquote>
      );
    case "ul":
      return (
        <ul key={key} className={block.sub ? "md-ul md-sub" : "md-ul"}>
          {block.items.map((item, i) => (
            <li key={i}>{renderInlines(item, ctx)}</li>
          ))}
        </ul>
      );
    case "ol":
      return (
        <ol key={key} className="md-ol" start={block.start}>
          {block.items.map((item, i) => (
            <li key={i}>{renderInlines(item, ctx)}</li>
          ))}
        </ol>
      );
    case "table":
      return (
        <div key={key} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>
                {block.headers.map((cell, ci) => (
                  <th key={ci}>{renderInlines(cell, ctx)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci}>{renderInlines(cell, ctx)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "paragraph":
      return <p key={key} className="md-p">{renderInlines(block.inlines, ctx)}</p>;
  }
}

function renderInlines(tokens: InlineToken[], ctx: RenderCtx): ReactNode[] {
  return tokens.map((tok, idx) => {
    switch (tok.type) {
      case "text":
        return <Fragment key={idx}>{renderLineBreaks(tok.text)}</Fragment>;
      case "code":
        return <code key={idx} className="md-code">{tok.text}</code>;
      case "strong":
        return <strong key={idx}>{renderInlines(tok.children, ctx)}</strong>;
      case "em":
        return <em key={idx}>{renderInlines(tok.children, ctx)}</em>;
      case "link":
        if (inDemo) return <span key={idx}>{tok.label}</span>;
        return (
          <a key={idx} className="md-link" href={tok.href} target="_blank" rel="noopener noreferrer">
            {tok.label}
          </a>
        );
      case "guide_link":
        if (!ctx.onOpenGuide) return <Fragment key={idx}>{tok.label}</Fragment>;
        return (
          <button
            key={idx}
            type="button"
            className="linkish md-guide-link"
            onClick={() => ctx.onOpenGuide!(tok.slug, tok.heading)}
          >
            {tok.label}
          </button>
        );
      case "image": {
        const inlineSvg = lookupBundledSvg(tok.src);
        if (inlineSvg) {
          return (
            <span
              key={idx}
              className="md-svg"
              role="img"
              aria-label={tok.alt}
              dangerouslySetInnerHTML={{ __html: inlineSvg }}
            />
          );
        }
        const screenMatch = tok.src.trim().match(/^\/help\/screens\/([a-z0-9-]+)\.webp$/i);
        if (screenMatch) {
          const base = screenMatch[1];
          const prefix = inDemo ? "./help/screens/" : "/help/screens/";
          return (
            <span key={idx} className="md-screen">
              <img className="md-img md-img-light" src={`${prefix}${base}-light.webp`} alt={tok.alt} loading="lazy" />
              <img className="md-img md-img-dark" src={`${prefix}${base}-dark.webp`} alt={tok.alt} loading="lazy" />
            </span>
          );
        }
        const src = inDemo && tok.src.startsWith("/") ? `.${tok.src}` : tok.src;
        return <img key={idx} className="md-img" src={src} alt={tok.alt} loading="lazy" />;
      }
      case "mention":
        return (
          <MentionChip
            key={idx}
            kind={tok.kind}
            id={tok.id}
            label={tok.label}
            ws={ctx.ws}
            artifacts={ctx.artifacts}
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
