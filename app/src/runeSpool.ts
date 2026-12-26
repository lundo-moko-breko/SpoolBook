// Runes for one spool: what to write, in which format, and how to link the chip.
import { assignLabel, labelAddress, labelUrl, newLabels } from "./labels";
import { fromBase64, readAce, readOpenspool, type RuneFacts, type RuneFormat } from "./runes";
import type { NativeTag } from "./native";
import { feedOf, sameColor, updateSpool, type SpoolRec } from "./spools";
import { decideRuneWrite, liveRunes, normalizeUid, retireOneRune, type RuneWriteMode, type TagFacts } from "./twoSidedTags.pure";
import type { LabelRecord, SpoolRecord } from "./types";
import type { Workshop } from "./workshop";

type Ws = Pick<Workshop, "reagentById" | "stashById" | "companions" | "labels" | "labelSettings" | "status">;

/** The filament facts for a spool's rune, from its filament, color and size. */
export function factsFor(ws: Ws, s: SpoolRecord): RuneFacts {
  const r = ws.reagentById.get(s.reagent_id)?.reagent;
  const cat = r?.colors?.find((c) => sameColor(c.name, s.color));
  const own = ws.stashById.get(s.reagent_id)?.record.colors.find((c) => sameColor(c.name, s.color));
  const hex = s.hex ?? cat?.hex ?? own?.hex;
  const hexes = cat?.hexes ?? own?.hexes;
  const nz = r?.nozzle_temp;
  const nozzle: [number, number] | undefined =
    nz?.min != null && nz.max != null ? [nz.min, nz.max] : nz?.recommended != null ? [nz.recommended - 10, nz.recommended + 10] : undefined;
  const bt = r?.bed_temp;
  const bed: [number, number] | undefined = bt?.range ? [bt.range[0], bt.range[1]] : bt?.default != null ? [bt.default, bt.default] : undefined;
  const traits = r?.traits ?? [];
  const subtype = traits.includes("silk") ? "Silk" : traits.includes("matte") ? "Matte" : traits.includes("high_speed") ? "HS" : traits.includes("cf") ? "CF" : undefined;
  return {
    brand: r?.brand ?? "Generic",
    type: (r?.family ?? "PLA").toUpperCase(),
    ...(subtype ? { subtype } : {}),
    ...(hex ? { hex } : {}),
    ...(hexes && hexes.length > 1 ? { hexes } : {}),
    ...(nozzle ? { nozzle } : {}),
    ...(bed ? { bed } : {}),
    ...(r?.print_speed?.max ? { speed: [r.print_speed.min ?? 50, r.print_speed.max] as [number, number] } : {}),
    diameter: r?.diameter ?? 1.75,
    weight_g: s.weight_g ?? 1000,
  };
}

/** ACE when the spool sits in (or was last in) an Anycubic ACE; else OpenSpool. */
export function formatFor(ws: Ws, s: SpoolRecord): RuneFormat {
  const c = ws.companions.find((x) => x.record.id === s.location?.companion)?.record;
  if (!c) return "openspool";
  const f = feedOf(c, s.location?.feed);
  return /\bACE\b/i.test(f.name) ? "ace" : "openspool";
}

export { describeTag } from "./runeDescribe.pure";

/** The label that stands for a chip (`nfc:<uid>`), if any. */
export const chipLabel = (ws: Pick<Workshop, "labels">, uid: string) =>
  ws.labels.find((l) => l.record.aliases?.some((a) => a.toLowerCase() === `nfc:${uid}`.toLowerCase()));

/**
 * The link a rune carries: the spool's QR label if it has one, so the
 * sticker and the QR on top open the same thing; else the chip's own code.
 */
export function runeLink(ws: Ws, s: SpoolRecord, chipCode?: string): string | undefined {
  const qr = ws.labels.find((l) => l.record.target?.kind === "spool" && l.record.target.id === s.id && !l.record.aliases?.some((a) => a.startsWith("nfc:")));
  const code = qr?.record.id ?? chipCode;
  // Same link as the QR, with the scheme and host in lower case so the NFC URI prefix fits and every phone opens it.
  return code ? labelUrl(labelAddress(ws), code).replace(/^HTTPS:\/\/[^/]+/, (m) => m.toLowerCase()) : undefined;
}

/**
 * Makes sure the chip stands for this spool: links its `nfc:<uid>` label
 * here (making one if needed, moving it if it pointed elsewhere). Returns its code.
 */
export async function linkChip(ws: Ws, s: SpoolRecord, uid: string): Promise<string> {
  const have = chipLabel(ws, uid);
  const target = { kind: "spool" as const, id: s.id };
  if (have) {
    if (have.record.target?.kind !== "spool" || have.record.target.id !== s.id) await assignLabel(have, target);
    return have.record.id;
  }
  const [made]: LabelRecord[] = await newLabels([target], { aliases: [`nfc:${uid}`] });
  return made.id;
}

/** Records the write on the spool: adds a second tag or replaces the old one, keeping the history. */
export async function noteRune(
  s: SpoolRec,
  rune: { uid: string; format: RuneFormat; chip?: string },
  mode: RuneWriteMode,
  ws: Ws,
): Promise<void> {
  const now = new Date().toISOString();
  const runes = decideRuneWrite(s.record.runes, { ...rune, written: now }, mode);
  await updateSpool(s, { runes });
  if (mode === "replace") for (const old of liveRunes(s.record.runes)) if (normalizeUid(old.uid) !== normalizeUid(rune.uid)) await freeChip(ws, s.record.id, old.uid);
}

/** Unlinks a chip from this spool. A chip that has moved to another spool stays there. */
async function freeChip(ws: Ws, spoolId: string, uid: string): Promise<void> {
  const l = chipLabel(ws, uid);
  if (l?.record.target?.kind === "spool" && l.record.target.id === spoolId) await assignLabel(l, undefined);
}

/** Marks one of the spool's tags as lost or removed (only its chip label is freed). */
export async function retireRune(ws: Ws, s: SpoolRec, uid?: string): Promise<void> {
  const now = new Date().toISOString();
  const { runes, retiredUid } = retireOneRune(s.record.runes, uid, now);
  if (!retiredUid) return;
  await updateSpool(s, { runes });
  await freeChip(ws, s.record.id, retiredUid);
}


/**
 * What a maker's tag says, as clues for identify(): the product code as a
 * code, and the brand, material and color as label text. The chip's own
 * serial is what tells this spool from others of the same product.
 */
export function tagClues(t: NativeTag): { codes: string[]; lines: string[]; hex?: string } {
  const ace = t.pages ? readAce(fromBase64(t.pages)) : null;
  if (ace) return { codes: ace.sku ? [ace.sku] : [], lines: [`${ace.brand} ${ace.type}`, ...(ace.sku ? [`SKU: ${ace.sku}`] : [])], hex: ace.hex };
  const os = readOpenspool((t.records ?? []).map((r) => ({ tnf: r.tnf, type: r.type, payload: fromBase64(r.payload) })));
  if (os) return { codes: [], lines: [`${os.brand} ${os.type}${os.subtype ? ` ${os.subtype}` : ""}`], hex: os.hex };
  return { codes: [], lines: [] };
}

/** Extracts comparable SKU / material / brand facts from a read tag. */
export function tagFacts(t: NativeTag): TagFacts | undefined {
  const ace = t.pages ? readAce(fromBase64(t.pages)) : null;
  if (ace) {
    const summary = [ace.brand, ace.type, ace.sku ? `SKU ${ace.sku}` : ""].filter(Boolean).join(" ");
    return { brand: ace.brand, material: ace.type, sku: ace.sku, hex: ace.hex, summary };
  }
  const os = readOpenspool((t.records ?? []).map((r) => ({ tnf: r.tnf, type: r.type, payload: fromBase64(r.payload) })));
  if (os) {
    const summary = [os.brand, os.type, os.subtype].filter(Boolean).join(" ");
    return { brand: os.brand, material: os.type, hex: os.hex, summary };
  }
  return undefined;
}
