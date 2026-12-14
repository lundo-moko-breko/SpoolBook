import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { Companion, LiveEntry, LiveSlot, SlicedFile, SlotMap } from "../types";
import { useWorkshop } from "../workshop";
import { portal } from "./portal";
import Spool from "./Spool";
import { looksLike, slotSpools, duration } from "../pages/Monitor";
import { spoolColor } from "../spools";
import { recordStart, type RunSlot } from "../printRuns";

/** Material names compared loosely: "PLA+" and "PLA" match, "PETG" and "PLA" don't. */
const sameMaterial = (a?: string, b?: string) => {
  const n = (m?: string) => (m ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  const x = n(a), y = n(b);
  return !x || !y || x.startsWith(y) || y.startsWith(x);
};

/**
 * Start print: choose a sliced file, check which slot feeds each of its
 * filaments, and send it. The printer fetches the file from this computer.
 */
export default function StartPrint(props: { entry: LiveEntry; printer: Companion; onClose: () => void; onStarted: (msg: string) => void }) {
  const ws = useWorkshop();
  const { entry, printer } = props;
  const l = entry.live;
  const [path, setPath] = useState<string | null>(null);
  const [file, setFile] = useState<SlicedFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [map, setMap] = useState<Record<number, number>>({});
  const [timelapse, setTimelapse] = useState(false);
  const [aiDetect, setAiDetect] = useState(false);
  const { spoolIn } = slotSpools(ws, printer, l);
  const usable = l.slots.filter((s) => s.unit !== "External spool");

  const pick = async () => {
    setError(null);
    const p = await api.pickSliced();
    if (!p) return;
    setBusy(true);
    try {
      const f = await api.printerPrintInfo(p);
      setPath(p);
      setFile(f);
      // Filament N goes to slot N when that slot is loaded; else the slot that looks most like it.
      const m: Record<number, number> = {};
      const taken = new Set<number>();
      for (const fil of f.filaments) {
        const same = usable.find((s) => s.index === fil.index && s.status === "loaded");
        const like = usable.find((s) => s.status === "loaded" && !taken.has(s.index) && looksLike(s, fil.material, fil.color));
        const any = usable.find((s) => s.status === "loaded" && !taken.has(s.index));
        const pickSlot = same ?? like ?? any;
        if (pickSlot) {
          m[fil.index] = pickSlot.index;
          taken.add(pickSlot.index);
        }
      }
      setMap(m);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    pick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rows = useMemo(() => {
    if (!file) return [];
    return file.filaments.map((f) => {
      const slot = usable.find((s) => s.index === map[f.index]);
      const sp = slot ? spoolIn(slot) : undefined;
      const left = sp?.record.remaining_g;
      const warnings: string[] = [];
      if (!slot) warnings.push("Choose a slot.");
      else if (slot.status !== "loaded") warnings.push("That slot is empty.");
      else {
        if (!sameMaterial(slot.material, f.material)) warnings.push(`The file wants ${f.material}, the slot has ${slot.material}.`);
        else if (!looksLike(slot, f.material, f.color)) warnings.push("The colors don't match.");
        if (left !== undefined && f.grams && left < f.grams) warnings.push(`The spool has about ${Math.round(left)} g left; this needs ${Math.round(f.grams)} g.`);
      }
      return { f, slot, sp, warnings };
    });
  }, [file, map, l.slots, ws.spools]);

  const doubled = useMemo(() => {
    const seen = new Map<number, number>();
    for (const v of Object.values(map)) seen.set(v, (seen.get(v) ?? 0) + 1);
    return [...seen].filter(([, n]) => n > 1).map(([s]) => s);
  }, [map]);
  const busyPrinter = l.state === "printing" || l.state === "paused";
  const blocked = !file || !path || busyPrinter || !l.online || rows.some((r) => !r.slot || r.slot.status !== "loaded");
  const warnings = rows.reduce((n, r) => n + r.warnings.length, 0);

  const start = async () => {
    if (!file || !path) return;
    setBusy(true);
    setError(null);
    try {
      const sm: SlotMap[] = rows.map((r) => ({
        paint_index: r.f.index,
        slot: r.slot!.index,
        paint_color: r.f.color || r.slot!.color || "#808080",
        slot_color: r.slot!.color || r.f.color || "#808080",
        material: r.f.material || r.slot!.material || "PLA",
      }));
      await api.printerPrintStart({ id: entry.id, path, map: sm, timelapse, ai_detect: aiDetect });
      const plan: RunSlot[] = rows.map((r) => ({
        index: r.f.index,
        slot: r.slot!.index,
        ...(r.sp ? { spool: r.sp.record.id } : {}),
        ...(r.f.material ? { material: r.f.material } : {}),
        ...(r.f.color ? { color: r.f.color } : {}),
        ...(r.f.grams !== undefined ? { planned_g: r.f.grams } : {}),
        ...(r.f.meters !== undefined ? { planned_m: r.f.meters } : {}),
      }));
      await recordStart(printer.id, file.name, plan, file.total_g).catch(() => {});
      props.onStarted(`Sent to ${entry.nickname}. It fetches the file, then heats up and starts.`);
      props.onClose();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const slotLabel = (s: LiveSlot) => {
    const sp = spoolIn(s);
    return `${s.index + 1}: ${s.status === "empty" ? "Empty" : [s.material, sp ? `${ws.reagentById.get(sp.record.reagent_id)?.reagent.brand ?? ""} ${sp.record.color}`.trim() : ""].filter(Boolean).join(" · ")}`;
  };

  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal start-print" onClick={(e) => e.stopPropagation()}>
        <h2>Print on {entry.nickname}</h2>
        {!file && !error && <p className="muted">{busy ? "Reading the file…" : "Choose a sliced file (.gcode.3mf or .gcode)."}</p>}
        {file && (
          <div className="start-file">
            {file.thumbnail && <img src={file.thumbnail} alt="" />}
            <div>
              <b className="start-name" title={file.name}>{file.name}</b>
              <div className="muted small">
                {[file.plate ? `Plate ${file.plate}` : "", file.time_s ? `about ${duration(file.time_s)}` : "", file.total_g ? `${file.total_g.toFixed(1)} g` : "", file.printer ?? ""].filter(Boolean).join(" · ")}
              </div>
              <button className="linkish small" onClick={pick} disabled={busy}>Choose another file</button>
            </div>
          </div>
        )}
        {busyPrinter && <div className="notice small">{entry.nickname} is busy printing. Wait for it to finish.</div>}
        {!l.online && <div className="notice small">{entry.nickname} isn't answering.</div>}
        {file && (
          <div className="start-map">
            <div className="section-title">Filaments</div>
            {rows.map(({ f, slot, sp, warnings }) => {
              const c = sp ? spoolColor(ws.stash, sp.record) : undefined;
              return (
                <div key={f.index} className="start-row">
                  <span className="live-swatch" style={{ background: f.color || "var(--line)" }} />
                  <span className="start-fil">
                    <b>{f.index + 1}</b> {f.material ?? "Filament"}
                    {f.grams !== undefined && <span className="muted small"> · {f.grams.toFixed(1)} g</span>}
                  </span>
                  <span className="start-arrow" aria-hidden="true">→</span>
                  <select value={map[f.index] ?? ""} onChange={(e) => setMap({ ...map, [f.index]: Number(e.target.value) })} aria-label={`Slot for filament ${f.index + 1}`}>
                    <option value="" disabled>Choose a slot</option>
                    {usable.map((s) => (
                      <option key={s.index} value={s.index} disabled={s.status !== "loaded"}>{slotLabel(s)}</option>
                    ))}
                  </select>
                  {slot && <span className="live-swatch" style={{ background: slot.status === "empty" ? "transparent" : slot.color ?? "var(--line)" }} title="The slot's color" />}
                  {c && <Spool color={c} size={14} />}
                  {warnings.length > 0 && <div className="start-warn small warn-text">{warnings.join(" ")}</div>}
                </div>
              );
            })}
            {doubled.length > 0 && <div className="small muted">Slot {doubled.map((d) => d + 1).join(", ")} feeds more than one of the file's filaments. That's fine if they really are the same filament.</div>}
            {usable.length === 0 && <div className="notice small">The printer reports no filament slots.</div>}
          </div>
        )}
        {file && (
          <div className="start-options">
            <label className="check"><input type="checkbox" checked={timelapse} onChange={(e) => setTimelapse(e.target.checked)} /> Timelapse</label>
            <label className="check"><input type="checkbox" checked={aiDetect} onChange={(e) => setAiDetect(e.target.checked)} /> Printer's AI failure detection</label>
          </div>
        )}
        {file && <p className="small muted">When the print ends, SpoolBook takes the grams off the spools in these slots: all of them for a finished print, the share it got through if it stops.</p>}
        {error && <div className="notice error">{error}</div>}
        <div className="modal-foot">
          <button className="btn" onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || blocked} onClick={start}>
            {busy && file ? "Sending…" : warnings ? "Start anyway" : "Start print"}
          </button>
        </div>
      </div>
    </div>
  );
}
