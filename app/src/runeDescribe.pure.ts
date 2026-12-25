// Pure NFC chip description helper.
// Zero DOM, Vite, or API imports so both `runeSpool.ts` and `node --test` can use it directly.

import type { NativeTag } from "./native.ts";
import { ACE_FIRST_PAGE, ACE_LAST_PAGE, fromBase64, readAce, readOpenspool } from "./runes.ts";

const ACE_EXPECTED_PAGES = ACE_LAST_PAGE - ACE_FIRST_PAGE + 1; // 28 pages (4..31 inclusive)
const ACE_EXPECTED_BYTES = ACE_EXPECTED_PAGES * 4;
const UNREAD_MESSAGE = "SpoolBook couldn't read what's on it. Hold the phone still on the tag and try again.";

function isEmptyPageMemory(bytes: Uint8Array): boolean {
  if (bytes.every((b) => b === 0)) return true;
  // An empty NDEF TLV header: 0x03 (NDEF), 0x00 (length 0), 0xFE (terminator), then zeros.
  if (bytes.length >= 3 && bytes[0] === 0x03 && bytes[1] === 0x00 && bytes[2] === 0xfe) {
    return bytes.slice(3).every((b) => b === 0);
  }
  return false;
}

/** What's on a chip now, in words, from a read. */
export function describeTag(t: NativeTag): { summary: string; empty: boolean; unread?: boolean; ours?: string } {
  const recs = (t.records ?? []).map((r) => ({ tnf: r.tnf, type: r.type, payload: fromBase64(r.payload), uri: r.uri }));
  const os = readOpenspool(recs.map(({ tnf, type, payload }) => ({ tnf, type, payload })));
  const link = recs.find((r) => r.uri)?.uri;
  const ours = link?.match(/\/L\/([A-Z0-9]{4,10})$/i)?.[1]?.toUpperCase();
  if (os) return { summary: `OpenSpool: ${os.brand} ${os.type}${os.hex ? ` ${os.hex}` : ""}${link ? ", with a link" : ""}`, empty: false, ours };
  const pageBytes = t.pages ? fromBase64(t.pages) : null;
  const ace = pageBytes ? readAce(pageBytes) : null;
  if (ace) return { summary: `Anycubic ACE: ${ace.brand} ${ace.type} ${ace.hex ?? ""}, SKU ${ace.sku}, ${ace.nozzle?.join("–")} °C, ${ace.weight_g ?? "?"} g`, empty: false };
  if (recs.length) return { summary: `${recs.length} other record${recs.length === 1 ? "" : "s"}${link ? `: ${link}` : ""}`, empty: false, ours };
  // Partial read, explicit read error, or missing pages (including older app builds) => unread, never blank.
  const fullRead =
    !t.pagesError &&
    pageBytes != null &&
    pageBytes.length >= ACE_EXPECTED_BYTES &&
    (t.pagesRead == null || t.pagesRead >= ACE_EXPECTED_PAGES);
  if (!fullRead) return { summary: UNREAD_MESSAGE, empty: false, unread: true };
  if (!isEmptyPageMemory(pageBytes)) return { summary: "data SpoolBook doesn't know yet (see Chip details)", empty: false };
  return { summary: "Blank", empty: true };
}
