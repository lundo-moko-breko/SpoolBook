// Runes: what goes on a spool's NFC chip (spec "Runes: NFC tags and the phone app").
//
// Pure encode/decode, no I/O, so the iPhone app, a desktop USB reader and the
// tests all share it. Formats:
//   - OpenSpool: one NDEF record, MIME application/json (openspool.io/rfid.html),
//     followed here by a second record, a URI to the spool in SpoolBook.
//     OpenSpool readers read the JSON and leave the link alone.
//   - Anycubic ACE: raw 4-byte pages from page 4, no NDEF (community map from
//     DnG-Crafts/ACE-RFID, checked against a real Anycubic tag).
// Every rune is also known by the chip's factory UID, which SpoolBook links to
// the spool like a label (`nfc:<uid>`), so even formats with no room for our
// link still find the spool.

export type RuneFormat = "openspool" | "ace";

/** What we know about a chip from reading it. */
export interface ChipInfo {
  uid?: string;
  /** As the phone reports it: "NTAG / MIFARE Ultralight", "ISO 15693 (NFC-V)", "MIFARE"… */
  kind?: string;
  /** "NTAG213" | "NTAG215" | "NTAG216" | "Ultralight C" when the phone could tell. */
  model?: string;
  /** User memory in bytes, when known. */
  capacity?: number;
}

/** The filament facts a rune carries. */
export interface RuneFacts {
  brand: string;
  /** Material family as printers name it: PLA, PETG, ABS, TPU… */
  type: string;
  /** "Silk", "Matte", "HS"…, when the format has room. */
  subtype?: string;
  /** #RRGGBB */
  hex?: string;
  /** Extra colors for multicolor spools. */
  hexes?: string[];
  nozzle?: [number, number];
  bed?: [number, number];
  diameter?: number;
  weight_g?: number;
  /** ACE only: the Anycubic product code the ACE checks. */
  sku?: string;
  /** ACE only: print speed range, mm/s (Anycubic tags say 50–200 for PLA Basic). */
  speed?: [number, number];
  /** ACE only: filament length in meters. */
  length_m?: number;
}

// ---- which chips hold which format -------------------------------------------

export const FORMAT_LABEL: Record<RuneFormat, string> = { openspool: "OpenSpool", ace: "Anycubic ACE" };

/** NTAG capacities (user memory) from the model, per NXP's data sheet. */
export const NTAG_CAPACITY: Record<string, number> = { NTAG213: 144, NTAG215: 504, NTAG216: 888, "Ultralight C": 144 };

/**
 * Whether a chip can carry a format, and if not, why in plain words. Unknown
 * details pass with a caution rather than block.
 */
export function chipFits(format: RuneFormat, chip: ChipInfo, bytesNeeded = 0): { ok: boolean; why?: string } {
  const kind = chip.kind ?? "";
  if (/15693|NFC-V/i.test(kind)) return { ok: false, why: `This is an ISO 15693 (NFC-V) chip. ${FORMAT_LABEL[format]} needs an NTAG sticker.` };
  if (/FeliCa|7816|DESFire|Plus/i.test(kind)) return { ok: false, why: `This chip (${kind}) can't hold ${FORMAT_LABEL[format]}. Use an NTAG215 sticker.` };
  if (kind && !/NTAG|Ultralight/i.test(kind)) return { ok: false, why: `This looks like a MIFARE Classic chip. ${FORMAT_LABEL[format]} needs an NTAG sticker.` };
  if (format === "openspool" && chip.model === "NTAG213") return { ok: false, why: "NTAG213 is too small for OpenSpool. Use NTAG215 or NTAG216." };
  const cap = chip.capacity ?? (chip.model ? NTAG_CAPACITY[chip.model] : undefined);
  if (cap != null && bytesNeeded > cap) return { ok: false, why: `This chip holds ${cap} bytes; this rune needs ${bytesNeeded}.` };
  return { ok: true };
}

// ---- NDEF --------------------------------------------------------------------

export interface NdefRecord {
  /** 1 well-known, 2 media type, 4 external. */
  tnf: number;
  type: string;
  payload: Uint8Array;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

// URI identifier codes (NFC Forum URI RTD), longest first so the best one wins.
const URI_PREFIX: [number, string][] = [
  [0x02, "https://www."],
  [0x01, "http://www."],
  [0x04, "https://"],
  [0x03, "http://"],
];

export function uriRecord(uri: string): NdefRecord {
  const hit = URI_PREFIX.find(([, p]) => uri.startsWith(p));
  const rest = hit ? uri.slice(hit[1].length) : uri;
  const body = enc.encode(rest);
  const payload = new Uint8Array(body.length + 1);
  payload[0] = hit ? hit[0] : 0;
  payload.set(body, 1);
  return { tnf: 1, type: "U", payload };
}

export function recordUri(r: NdefRecord): string | undefined {
  if (r.tnf !== 1 || r.type !== "U" || !r.payload.length) return undefined;
  const pre = URI_PREFIX.find(([c]) => c === r.payload[0])?.[1] ?? "";
  return pre + dec.decode(r.payload.slice(1));
}

/** An NDEF message (records only, no TLV): what CoreNFC's NFCNDEFMessage(data:) takes. */
export function encodeNdef(records: NdefRecord[]): Uint8Array {
  const parts: number[] = [];
  records.forEach((r, i) => {
    const type = enc.encode(r.type);
    const short = r.payload.length < 256;
    let flags = r.tnf & 0x07;
    if (i === 0) flags |= 0x80; // MB
    if (i === records.length - 1) flags |= 0x40; // ME
    if (short) flags |= 0x10; // SR
    parts.push(flags, type.length);
    if (short) parts.push(r.payload.length);
    else parts.push((r.payload.length >>> 24) & 0xff, (r.payload.length >>> 16) & 0xff, (r.payload.length >>> 8) & 0xff, r.payload.length & 0xff);
    parts.push(...type, ...r.payload);
  });
  return new Uint8Array(parts);
}

export function decodeNdef(bytes: Uint8Array): NdefRecord[] {
  const out: NdefRecord[] = [];
  let i = 0;
  while (i < bytes.length) {
    const flags = bytes[i++];
    const typeLen = bytes[i++];
    let len: number;
    if (flags & 0x10) len = bytes[i++];
    else {
      len = ((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0;
      i += 4;
    }
    const idLen = flags & 0x08 ? bytes[i++] : 0;
    const type = dec.decode(bytes.slice(i, i + typeLen));
    i += typeLen + idLen;
    out.push({ tnf: flags & 0x07, type, payload: bytes.slice(i, i + len) });
    i += len;
    if (flags & 0x40) break;
  }
  return out;
}

/**
 * The NDEF message wrapped for a Type 2 tag's memory (from page 4): the
 * TLV header and terminator. Its length is what the chip must hold.
 */
export function ndefTlvSize(message: Uint8Array): number {
  return (message.length < 255 ? 2 : 4) + message.length + 1;
}

// ---- OpenSpool -----------------------------------------------------------------

/** OpenSpool's JSON. Temperatures as strings, the way openspool.io's examples write them. */
export function openspoolJson(f: RuneFacts): Record<string, unknown> {
  const hex = (h?: string) => (h ?? "#FFFFFF").replace(/^#/, "").toUpperCase().slice(0, 6);
  const j: Record<string, unknown> = {
    protocol: "openspool",
    version: "1.0",
    type: f.type.toUpperCase(),
    color_hex: hex(f.hex),
    brand: f.brand,
  };
  if (f.nozzle) {
    j.min_temp = String(f.nozzle[0]);
    j.max_temp = String(f.nozzle[1]);
  }
  // Fields some readers add (Snapmaker extended firmware); others skip them.
  if (f.bed) {
    j.bed_min_temp = f.bed[0];
    j.bed_max_temp = f.bed[1];
  }
  if (f.subtype) j.subtype = f.subtype;
  if (f.hexes && f.hexes.length > 1) j.additional_color_hexes = f.hexes.slice(1, 5).map((h) => hex(h));
  if (f.weight_g) j.weight = f.weight_g;
  if (f.diameter) j.diameter = f.diameter;
  return j;
}

/** The OpenSpool record first (readers take the first), then the spool's link. */
export function openspoolMessage(f: RuneFacts, link?: string): Uint8Array {
  const recs: NdefRecord[] = [{ tnf: 2, type: "application/json", payload: enc.encode(JSON.stringify(openspoolJson(f))) }];
  if (link) recs.push(uriRecord(link));
  return encodeNdef(recs);
}

const num = (v: unknown) => (v == null || v === "" ? undefined : Number.isFinite(Number(v)) ? Number(v) : undefined);

export function readOpenspool(records: NdefRecord[]): (RuneFacts & { link?: string }) | null {
  const r = records.find((x) => x.tnf === 2 && /json/i.test(x.type));
  if (!r) return null;
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(dec.decode(r.payload));
  } catch {
    return null;
  }
  if (String(j.protocol ?? "").toLowerCase() !== "openspool") return null;
  const lo = num(j.min_temp);
  const hi = num(j.max_temp);
  const blo = num(j.bed_min_temp);
  const bhi = num(j.bed_max_temp);
  const hex = typeof j.color_hex === "string" ? `#${j.color_hex.replace(/^#/, "").slice(0, 6).toUpperCase()}` : undefined;
  const extra = Array.isArray(j.additional_color_hexes) ? j.additional_color_hexes.map((h) => `#${String(h).replace(/^#/, "").toUpperCase()}`) : [];
  const link = records.map(recordUri).find(Boolean);
  return {
    brand: String(j.brand ?? "Generic"),
    type: String(j.type ?? ""),
    ...(j.subtype ? { subtype: String(j.subtype) } : {}),
    ...(hex ? { hex } : {}),
    ...(hex && extra.length ? { hexes: [hex, ...extra] } : {}),
    ...(lo != null && hi != null ? { nozzle: [lo, hi] as [number, number] } : {}),
    ...(blo != null && bhi != null ? { bed: [blo, bhi] as [number, number] } : {}),
    ...(num(j.weight) ? { weight_g: num(j.weight) } : {}),
    ...(num(j.diameter) ? { diameter: num(j.diameter) } : {}),
    ...(link ? { link } : {}),
  };
}

// ---- Anycubic ACE ----------------------------------------------------------------

/**
 * Pages the ACE reads (4 bytes each). Community map, DnG-Crafts/ACE-RFID README,
 * checked against a real Anycubic PLA Basic Cyan tag (Dec 2026):
 * 4 header, 5–8 SKU, 10–13 brand, 15–18 material, 20 color (A B G R),
 * 23 print speed min/max (mm/s), 24 nozzle min/max, 29 bed min/max,
 * 30 diameter×100 + length (m), 31 weight (g). Numbers are u16 little-endian.
 */
export const ACE_FIRST_PAGE = 4;
export const ACE_LAST_PAGE = 31;

/** Anycubic product codes the ACE accepts, per material, from real tags. Others fall back to PLA's. */
export const ACE_SKU: Record<string, string> = {
  // DnG-Crafts' example; a real PLA Basic Cyan tag (AHPLCY-107) matched every page of this layout.
  PLA: "AHPLLB-103",
};

function ascii(s: string, n: number): number[] {
  const b = Array.from(enc.encode(s)).slice(0, n);
  while (b.length < n) b.push(0);
  return b;
}
const u16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];

/** The ACE pages 4–31 as one block, page 4 first (112 bytes). */
export function acePages(f: RuneFacts): Uint8Array {
  const mem = new Uint8Array((ACE_LAST_PAGE - ACE_FIRST_PAGE + 1) * 4);
  const put = (page: number, bytes: number[]) => mem.set(bytes, (page - ACE_FIRST_PAGE) * 4);
  const type = f.type.toUpperCase().slice(0, 4);
  put(4, [0x7b, 0x00, 0x65, 0x00]);
  put(5, ascii(f.sku ?? ACE_SKU[type] ?? ACE_SKU.PLA, 16));
  put(10, ascii((f.brand || "AC").slice(0, 16), 16));
  put(15, ascii(type, 16));
  const h = (f.hex ?? "#FFFFFF").replace(/^#/, "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) || 0);
  put(20, [0xff, b, g, r]);
  const nz = f.nozzle ?? [200, 220];
  const sp = f.speed ?? [50, 200];
  put(23, [...u16(sp[0]), ...u16(sp[1])]);
  put(24, [...u16(nz[0]), ...u16(nz[1])]);
  const bed = f.bed ?? [50, 60];
  put(29, [...u16(bed[0]), ...u16(bed[1])]);
  put(30, [...u16(Math.round((f.diameter ?? 1.75) * 100)), ...u16(Math.round(f.length_m ?? lengthFor(f)))]);
  put(31, [...u16(f.weight_g ?? 1000), 0, 0]);
  return mem;
}

/** Rough filament length for a spool weight: 1.75 mm PLA is about 330 m per kg. */
function lengthFor(f: RuneFacts): number {
  const d = f.diameter ?? 1.75;
  const density = /PETG/i.test(f.type) ? 1.27 : /ABS|ASA/i.test(f.type) ? 1.04 : /TPU/i.test(f.type) ? 1.21 : 1.24;
  const area = Math.PI * (d / 2) ** 2; // mm²
  // grams / (g/cm³) = cm³ = 1000 mm³; mm³ / mm² = mm; so meters = grams / density / area.
  return (f.weight_g ?? 1000) / density / area;
}

/** Reads ACE pages (page 4 first). Null when the header isn't there. */
export function readAce(mem: Uint8Array): RuneFacts | null {
  const at = (page: number) => (page - ACE_FIRST_PAGE) * 4;
  if (mem.length < (ACE_LAST_PAGE - ACE_FIRST_PAGE + 1) * 4 || mem[at(4)] !== 0x7b || mem[at(4) + 2] !== 0x65) return null;
  const str = (page: number, n: number) => dec.decode(mem.slice(at(page), at(page) + n)).replace(/\0.*$/s, "");
  const word = (page: number, k: number) => mem[at(page) + k] | (mem[at(page) + k + 1] << 8);
  const c = at(20);
  const hex = `#${[mem[c + 3], mem[c + 2], mem[c + 1]].map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
  const brand = str(10, 16);
  return {
    brand: brand === "AC" ? "Anycubic" : brand,
    type: str(15, 16),
    sku: str(5, 16),
    hex,
    ...(word(23, 2) ? { speed: [word(23, 0), word(23, 2)] as [number, number] } : {}),
    nozzle: [word(24, 0), word(24, 2)],
    bed: [word(29, 0), word(29, 2)],
    diameter: word(30, 0) / 100,
    length_m: word(30, 2),
    weight_g: word(31, 0) || undefined,
  };
}

// ---- base64 for the native bridge ----------------------------------------------

export function toBase64(b: Uint8Array): string {
  let s = "";
  b.forEach((x) => (s += String.fromCharCode(x)));
  return btoa(s);
}
export function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
