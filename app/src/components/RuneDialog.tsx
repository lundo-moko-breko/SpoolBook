import { useState } from "react";
import { native, type NativeTag } from "../native";
import { acePages, ACE_FIRST_PAGE, chipFits, FORMAT_LABEL, ndefTlvSize, openspoolMessage, toBase64, type RuneFormat } from "../runes";
import { chipLabel, describeTag, factsFor, formatFor, linkChip, noteRune, runeLink } from "../runeSpool";
import { chipLast4, liveRunes, movedAway, writeModeFor, type RuneWriteMode } from "../twoSidedTags.pure";
import type { SpoolRec } from "../spools";
import { useWorkshop } from "../workshop";
import { portal } from "./portal";
import CloseX from "./CloseX";

const FORMAT_HELP: Record<RuneFormat, string> = {
  openspool: "Read by OpenSpool readers, SimplyPrint and most community tools. Needs an NTAG215 or NTAG216 sticker. A phone tap also opens this spool.",
  ace: "Read by Anycubic's ACE and ACE Pro, so the printer knows the filament. Fits any NTAG sticker. No room for a link: SpoolBook knows the spool by the chip's serial number.",
};

/**
 * Writes this spool's NFC tag ("rune") with the iPhone app: pick the format,
 * read the sticker, check it fits, write, and link the chip to the spool so
 * the chip and the QR label both open it.
 */
export default function RuneDialog(props: { spool: SpoolRec; onClose: () => void }) {
  const ws = useWorkshop();
  const s = props.spool.record;
  const nat = native();
  const [format, setFormat] = useState<RuneFormat>(() => formatFor(ws, s));
  const [tag, setTag] = useState<NativeTag | null>(null);
  const [replace, setReplace] = useState(false);
  const [writeMode, setWriteMode] = useState<RuneWriteMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const facts = factsFor(ws, s);
  const canWrite = !!nat?.writeTag;
  const existingLive = liveRunes(s.runes).filter((x) => !movedAway(s.id, ws.labels, x.uid));

  const read = async () => {
    setErr("");
    setBusy(true);
    try {
      const t = await nat!.readTag();
      if (t.cancelled) return;
      if (!t.uid) throw new Error("Couldn't read the chip's serial number. Try again.");
      setTag(t);
      setReplace(false);
      setWriteMode(null);
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const info = tag ? describeTag(tag) : null;
  const other = tag?.uid ? chipLabel(ws, tag.uid) : undefined;
  const elsewhere = other?.record.target && !(other.record.target.kind === "spool" && other.record.target.id === s.id) ? other.record.target : undefined;
  // Size check with a placeholder link as long as the real one.
  const sample = format === "openspool" ? ndefTlvSize(openspoolMessage(facts, runeLink(ws, s, "XXXXXX"))) : (31 - ACE_FIRST_PAGE + 1) * 4;
  const fit = tag ? chipFits(format, { kind: tag.kind, model: tag.model, capacity: tag.capacity }, sample) : null;
  const mustConfirm = !!info && !info.empty && !info.unread && !info.ours;
  const needsModeChoice = !!tag?.uid && writeModeFor(existingLive, tag.uid) === null;
  const ready =
    !!tag &&
    !!fit?.ok &&
    tag.writable !== false &&
    !info?.unread &&
    (!mustConfirm || replace) &&
    (!needsModeChoice || writeMode !== null);

  const write = async () => {
    if (!tag?.uid) return;
    if (needsModeChoice && !writeMode) return;
    setErr("");
    setBusy(true);
    try {
      const code = await linkChip(ws, s, tag.uid);
      const job =
        format === "openspool"
          ? { expectUid: tag.uid, ndef: toBase64(openspoolMessage(facts, runeLink(ws, s, code))) }
          : { expectUid: tag.uid, pages: toBase64(acePages(facts)), startPage: ACE_FIRST_PAGE };
      const res = await nat!.writeTag!(job);
      if (res.cancelled) return;
      const mode: RuneWriteMode = needsModeChoice ? writeMode! : "add";
      await noteRune(props.spool, { uid: tag.uid, format, chip: tag.model ?? tag.kind }, mode, ws);
      await ws.reload();
      await nat!.haptic("success").catch(() => false);
      setDone(
        needsModeChoice && mode === "add"
          ? `Written as ${FORMAT_LABEL[format]} and added for the other side of this spool.`
          : `Written as ${FORMAT_LABEL[format]} and linked to this spool.`,
      );
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal rune-dialog" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Write this spool's NFC tag</h2>
        {!nat ? (
          <div className="notice small">Writing tags needs SpoolBook for iPhone (open this spool there). USB readers on Mac and Windows come later.</div>
        ) : !canWrite ? (
          <div className="notice small">This version of SpoolBook for iPhone can only read tags. Update the app to write them.</div>
        ) : null}

        <label className="field">
          Format
          <select value={format} onChange={(e) => { setFormat(e.target.value as RuneFormat); setReplace(false); }} disabled={busy || !!done}>
            <option value="openspool">OpenSpool (most readers)</option>
            <option value="ace">Anycubic ACE (Kobra printers)</option>
          </select>
          <span className="from">{FORMAT_HELP[format]}</span>
        </label>
        <div className="small rune-facts">
          It will say: <b>{facts.brand} {facts.type}</b>
          {facts.hex && <span className="rune-swatch" style={{ background: facts.hex }} />}
          {facts.nozzle && ` · ${facts.nozzle[0]}–${facts.nozzle[1]} °C`}
          {facts.bed && ` · bed ${facts.bed[0]}–${facts.bed[1]} °C`}
          {facts.weight_g ? ` · ${facts.weight_g} g` : ""}
        </div>

        {tag && (
          <div className="rune-chip small">
            <div>
              Chip <b>{tag.model ?? tag.kind ?? "unknown"}</b> <span className="muted">· {tag.uid}</span>
            </div>
            <div>On it now: {info?.summary}</div>
            {elsewhere && (
              <div className="notice small">
                This chip is linked to {elsewhere.kind === "spool" ? "another spool" : `a ${elsewhere.kind}`}. Writing moves it to this spool.
              </div>
            )}
            {fit && !fit.ok && <div className="notice error small">{fit.why}</div>}
            {tag.writable === false && <div className="notice error small">This chip is locked, so it can't be written.</div>}
            {needsModeChoice && fit?.ok && tag.writable !== false && (
              <div className="field" style={{ marginTop: 6 }}>
                <span>
                  This spool already has {existingLive.length === 1 ? `tag ···${chipLast4(existingLive[0].uid)}` : `${existingLive.length} written tags`}:
                </span>
                <label className="check">
                  <input type="radio" name="rune-write-mode" checked={writeMode === "add"} onChange={() => setWriteMode("add")} /> Add for the other side
                </label>
                <label className="check">
                  <input type="radio" name="rune-write-mode" checked={writeMode === "replace"} onChange={() => setWriteMode("replace")} /> {existingLive.length === 1 ? "Replace the old one" : "Replace them"}
                </label>
              </div>
            )}
            {mustConfirm && fit?.ok && (
              <label className="check">
                <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} /> Replace what's on it
              </label>
            )}
          </div>
        )}

        {done && <div className="notice small">{done}</div>}
        {err && <div className="notice error small">{err}</div>}
        <div className="modal-foot">
          <button className="btn" onClick={props.onClose}>{done ? "Close" : "Cancel"}</button>
          {!done && (
            <>
              <button className="btn" disabled={busy || !canWrite} onClick={read}>{tag ? "Read again" : "Read the sticker"}</button>
              <button className="btn primary" disabled={busy || !canWrite || !ready} onClick={write}>Write</button>
            </>
          )}
        </div>
      </div>
    </div>,
  );
}
