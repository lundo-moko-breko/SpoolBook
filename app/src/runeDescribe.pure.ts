// Pure NFC chip description helper.
// Zero DOM, Vite, or API imports so both `runeSpool.ts` and `node --test` can use it directly.

import type { NativeTag } from "./native.ts";
import { ACE_FIRST_PAGE, ACE_LAST_PAGE, fromBase64, readAce, readOpenspool } from "./runes.ts";

const ACE_EXPECTED_PAGES = ACE_LAST_PAGE - ACE_FIRST_PAGE + 1; // 28 pages (4..31 inclusive)
const ACE_EXPECTED_BYTES = ACE_EXPECTED_PAGES * 4;
const UNREAD_MESSAGE = "SpoolBook couldn't read what's on it. Hold the phone still on the tag and try again.";

/** Nothing stored: all zeros, or an empty NDEF message with only a new chip's own lock and memory notes before it. */
function isEmptyPageMemory(bytes: Uint8Array): boolean {
  let i = 0;
  while (bytes[i] === 0x01 || bytes[i] === 0x02) i += 2 + bytes[i + 1];
  if (bytes[i] === 0x03 && bytes[i + 1] === 0x00) i += bytes[i + 2] === 0xfe ? 3 : 2;
  return bytes.slice(i).every((b) => b === 0);
}

/** Chips whose memory SpoolBook doesn't read at all (Bambu's MIFARE Classic, NFC-V and others), however still you hold the phone. */
const otherKind = (t: NativeTag) => !t.pages && !t.pagesError && /Classic|Plus|DESFire|15693|NFC-V|7816|FeliCa/i.test(t.kind ?? "");

/** What's on a chip now, in words, from a read. */
export function describeTag(t: NativeTag): { summary: string; empty: boolean; unread?: boolean; closed?: boolean; ours?: string } {
  const recs = (t.records ?? []).map((r) => ({ tnf: r.tnf, type: r.type, payload: fromBase64(r.payload), uri: r.uri }));
  const os = readOpenspool(recs.map(({ tnf, type, payload }) => ({ tnf, type, payload })));
  const link = recs.find((r) => r.uri)?.uri;
  const ours = link?.match(/\/L\/([A-Z0-9]{4,10})$/i)?.[1]?.toUpperCase();
  if (os) return { summary: `OpenSpool: ${os.brand} ${os.type}${os.hex ? ` ${os.hex}` : ""}${link ? ", with a link" : ""}`, empty: false, ours };
  const pageBytes = t.pages ? fromBase64(t.pages) : null;
  const ace = pageBytes ? readAce(pageBytes) : null;
  if (ace) return { summary: `Anycubic ACE: ${ace.brand} ${ace.type} ${ace.hex ?? ""}, SKU ${ace.sku}, ${ace.nozzle?.join("–")} °C, ${ace.weight_g ?? "?"} g`, empty: false };
  if (recs.length) return { summary: `${recs.length} other record${recs.length === 1 ? "" : "s"}${link ? `: ${link}` : ""}`, empty: false, ours };
  if (otherKind(t)) return { summary: "SpoolBook can't look inside this kind of chip", empty: false, closed: true };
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
