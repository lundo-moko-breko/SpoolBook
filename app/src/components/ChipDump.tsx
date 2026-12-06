import { useState } from "react";
import type { NativeTag } from "../native";
import { fromBase64 } from "../runes";

/** Everything the phone read from a chip, as text to paste when reporting a tag (no secrets: tags carry none). */
export function dumpTag(t: NativeTag): string {
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0").toUpperCase()).join(" ");
  const lines = [`Chip ${t.model ?? t.kind ?? "?"} uid ${t.uid}`, `capacity ${t.capacity ?? "?"} writable ${t.writable ?? "?"}`];
  for (const r of t.records ?? []) lines.push(`record tnf ${r.tnf} type ${r.type}${r.uri ? ` uri ${r.uri}` : ""}: ${hex(fromBase64(r.payload))}`);
  if (t.pages) {
    const b = fromBase64(t.pages);
    for (let i = 0; i < b.length; i += 4) {
      const p = b.slice(i, i + 4);
      const ascii = Array.from(p, (x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : ".")).join("");
      lines.push(`p${String(4 + i / 4).padStart(2, "0")} ${hex(p)}  ${ascii}`);
    }
  }
  return lines.join("\n");
}

export function ChipDump(props: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <details className="chip-dump small">
      <summary>Chip details</summary>
      <button type="button" className="btn" onClick={copy}>{copied ? "Copied" : "Copy chip details"}</button>
      <pre>{props.text}</pre>
    </details>
  );
}
