/** Pure helper for splitting plain-text Vault model descriptions into text and safe web link segments. */

export type DescriptionSegment =
  | { kind: "text"; text: string }
  | { kind: "link"; href: string; label: string };

const URL_RE = /\bhttps?:\/\/[^\s<>]+/gi;

/**
 * Trim trailing sentence punctuation (`)`, `.`, `,`, `;`, `:`, `!`, `?`) from a
 * matched URL candidate. A closing `)` is stripped whenever it is unmatched
 * inside the URL so parenthesized links keep `)` outside the link while
 * balanced parentheses inside a path stay intact.
 */
function trimTrailingPunctuation(raw: string): { url: string; trailing: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (ch === "." || ch === "," || ch === ";" || ch === ":" || ch === "!" || ch === "?") {
      end -= 1;
      continue;
    }
    if (ch === ")") {
      const slice = raw.slice(0, end);
      let opens = 0;
      let closes = 0;
      for (const c of slice) {
        if (c === "(") opens += 1;
        else if (c === ")") closes += 1;
      }
      if (closes > opens) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return { url: raw.slice(0, end), trailing: raw.slice(end) };
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Split plain text into alternating text and safe http/https link segments.
 * Never returns HTML; callers render segments directly as React text and anchor nodes.
 */
export function splitDescriptionLinks(text: string): DescriptionSegment[] {
  if (!text) return [];
  const out: DescriptionSegment[] = [];
  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = out[out.length - 1];
    if (prev && prev.kind === "text") prev.text += chunk;
    else out.push({ kind: "text", text: chunk });
  };

  let lastIndex = 0;
  URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_RE.exec(text)) !== null) {
    const start = match.index;
    const full = match[0];
    if (start > lastIndex) {
      pushText(text.slice(lastIndex, start));
    }
    const { url, trailing } = trimTrailingPunctuation(full);
    if (isSafeHttpUrl(url)) {
      out.push({ kind: "link", href: url, label: url });
      if (trailing) pushText(trailing);
    } else {
      pushText(full);
    }
    lastIndex = start + full.length;
  }
  if (lastIndex < text.length) {
    pushText(text.slice(lastIndex));
  }
  return out;
}
