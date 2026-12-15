import { portal } from "./portal";
import { useRef, useState } from "react";
import type { LabelTarget } from "../types";
import { useWorkshop } from "../workshop";
import { assignLabel, describeTarget, isSpent, labelOf, parseScan, sameTarget, showCode } from "../labels";
import CameraScanner, { beep } from "./CameraScanner";
import CloseX from "./CloseX";

/**
 * A thing's QR label: its code when it has one, or a button to link one.
 * Linking takes a code typed in, read by a USB scanner, or seen by the camera.
 */
export default function LabelChip(props: { target: LabelTarget; compact?: boolean }) {
  const ws = useWorkshop();
  const [open, setOpen] = useState(false);
  const l = labelOf(ws.labels, props.target);
  if (!ws.status?.library) return l ? <span className="label-chip">{showCode(l.record.id)}</span> : null;
  return (
    <>
      {l ? (
        <button className="label-chip" title="Its QR label. Click to change it." onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
          {showCode(l.record.id)}
        </button>
      ) : (
        <button className="label-link" title="Link a printed QR label to this" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
          {props.compact ? "+ Label" : "+ Link label"}
        </button>
      )}
      {open && <LinkLabelDialog target={props.target} onClose={() => setOpen(false)} />}
    </>
  );
}

export function LinkLabelDialog(props: { target: LabelTarget; onClose: () => void }) {
  const ws = useWorkshop();
  const { target } = props;
  const d = describeTarget(ws, target);
  const current = labelOf(ws.labels, target);
  const [text, setText] = useState("");
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // A label already on something else: ask before moving it.
  const [moving, setMoving] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const name = `${d.title}${d.sub ? `, ${d.sub}` : ""}`;

  const link = async (code: string, force = false) => {
    const l = ws.labels.find((x) => x.record.id === code);
    if (!l) return;
    const t = l.record.target;
    if (t && sameTarget(t, target)) return setMsg({ ok: true, text: `${showCode(code)} is already on ${name}.` });
    // A label on a used-up spool is free to reuse; anything else, ask.
    if (t && !force && !isSpent(ws, l)) {
      const o = describeTarget(ws, t);
      setMoving(code);
      return setMsg({ ok: false, text: `${showCode(code)} is already on ${o.title}${o.sub ? `, ${o.sub}` : ""}. Where should it be?` });
    }
    setBusy(true);
    try {
      await assignLabel(l, target);
      await ws.reload();
      beep(true);
      setMoving(null);
      setMsg({ ok: true, text: `${showCode(code)} is now on ${name}.${current && current.record.id !== code ? ` (${showCode(current.record.id)} still works too.)` : ""}` });
    } catch (e) {
      setMsg({ ok: false, text: String(e).replace(/^Error: /, "") });
    } finally {
      setBusy(false);
    }
  };

  const submit = async (raw: string) => {
    setText("");
    setMoving(null);
    const s = parseScan(raw);
    if (s.kind !== "label") {
      beep(false);
      return setMsg({ ok: false, text: s.kind === "gtin" ? "That's a product barcode. Scan the SpoolBook label, or type its 6-character code." : `"${raw.trim()}" isn't a label code. Codes look like K7Q2MX.` });
    }
    if (!ws.labels.some((x) => x.record.id === s.code)) {
      beep(false);
      return setMsg({ ok: false, text: `${showCode(s.code)} isn't a label from this library.` });
    }
    await link(s.code);
    input.current?.focus();
  };
  const submitRef = useRef(submit);
  submitRef.current = submit;

  const unlink = async () => {
    if (!current) return;
    setBusy(true);
    try {
      await assignLabel(current, undefined);
      await ws.reload();
      setMsg({ ok: true, text: `${showCode(current.record.id)} is blank again. You can link it to something else.` });
    } finally {
      setBusy(false);
    }
  };

  return portal(
    <div className="overlay center" onClick={(e) => { e.stopPropagation(); props.onClose(); }}>
      <div className="modal link-label" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Link a label</h2>
        <div>
          To <b>{name}</b>
        </div>
        <div className="muted small" style={{ margin: "4px 0 12px" }}>
          {current ? <>Its label now: <span className="label-chip">{showCode(current.record.id)}</span>. </> : null}
          Type the code printed under the QR, scan the label with a USB scanner, or hold it up to the camera.
        </div>
        <form
          className="scan-input"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) submit(text);
          }}
        >
          <input ref={input} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="K7Q2MX" aria-label="Label code" disabled={busy} />
          <button className="btn primary" disabled={busy || !text.trim()}>Link</button>
          <button type="button" className={`btn ${camera ? "on" : ""}`} onClick={() => setCamera(!camera)}>
            {camera ? "Stop camera" : "Use camera"}
          </button>
        </form>
        {camera && <CameraScanner onScan={(t) => submitRef.current(t)} />}
        {msg && (
          <div className={`notice ${msg.ok ? "" : "error"}`} style={{ marginTop: 10 }}>
            {msg.text}
            {moving && (
              <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
                <button className="btn primary" disabled={busy} onClick={() => link(moving, true)}>Here, on {d.title}</button>
                <button className="btn" onClick={() => { setMoving(null); setMsg(null); }}>Keep it where it is</button>
              </div>
            )}
          </div>
        )}
        <div className="modal-foot">
          {current && <button className="btn" disabled={busy} onClick={unlink}>Unlink {showCode(current.record.id)}</button>}
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={props.onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
