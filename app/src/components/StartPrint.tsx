import { useEffect, useMemo, useRef, useState } from "react";
import { demoBackend } from "@demo-backend";
import { api, inDemo, inHub } from "../api";
import { careFor, DRYER_MAX, DRYER_MIN, enclosureTips, harmedBy, safeForAll } from "../drying";
import { EnclosureTips } from "./MonitorParts";
import { enclosureOf } from "../spools";
import type { QueuedJob, Companion, LiveEntry, LiveSlot, PrinterWatchInfo, SlicedFile, SlotMap } from "../types";
import { useWorkshop } from "../workshop";
import { portal } from "./portal";
import Spool from "./Spool";
import { looksLike, slotSpools, duration } from "../pages/Monitor";
import { spoolColor } from "../spools";
import { loadPrints } from "../prints";
import { isClosedRun, isUnsureStartError, makePrintId, recordStart, startPrintButtonState, type RunSlot } from "../printRuns";
import type { Artifact, QueueChoices, StoredRecord } from "../types";
import { fitOf, printerName } from "../printFit";
import { printerCode } from "../printerCode";
import CloseX from "./CloseX";
import { PlateCheckPanel } from "./CameraWatch";
import { autoMapFilaments, timelapseCheckboxState } from "../slicerPrint";
import { printerNeedsMessage } from "../printerNeeds.pure";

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
/** The last options used on each printer (this device). */
interface PrintOpts {
  timelapse?: boolean;
  spoolbookTimelapse?: boolean;
  ai?: boolean;
  level?: boolean;
  resonance?: boolean;
  flow?: boolean;
  dry?: boolean;
  dryTemp?: number;
  dryHours?: number;
}
const optsKey = (id: string) => `spoolbook.print.opts.${id}`;
/** "Open Print Monitor" after sending: on unless turned off, remembered on this device. */
const MONITOR_KEY = "spoolbook.print.openMonitor";
function readOpenMonitor(): boolean {
  try {
    return localStorage.getItem(MONITOR_KEY) !== "off";
  } catch {
    return true;
  }
}
function writeOpenMonitor(on: boolean) {
  try {
    localStorage.setItem(MONITOR_KEY, on ? "on" : "off");
  } catch {
    // Private window: just not remembered.
  }
}
function readOpts(id: string): PrintOpts {
  try {
    return JSON.parse(localStorage.getItem(optsKey(id)) ?? "{}") as PrintOpts;
  } catch {
    return {};
  }
}
function writeOpts(id: string, o: PrintOpts) {
  try {
    localStorage.setItem(optsKey(id), JSON.stringify(o));
  } catch {
    // Private window: just not remembered.
  }
}

/** A drying temperature for a material, within what SpoolBook sets an ACE to. */
function dryTempFor(material?: string): number {
  return Math.max(DRYER_MIN, Math.min(DRYER_MAX, careFor(material)?.temp ?? 45));
}

/**
 * `pending`: a file a slicer sent to this printer's SpoolBook address. The
 * card starts it from where it waits instead of asking for a file, and
 * offers to discard it.
 */
export default function StartPrint(props: { entry: LiveEntry; printer: Companion; onClose: () => void; onStarted: (msg: string) => void; pending?: QueuedJob; onDiscarded?: () => void; file?: string; onMonitor?: boolean; autoReason?: string; focusStart?: boolean }) {
  const pending = props.pending;
  const ws = useWorkshop();
  const [openMonitor, setOpenMonitor] = useState(readOpenMonitor);
  const [others, setOthers] = useState<LiveEntry[]>([props.entry]);
  const [targetId, setTargetId] = useState(props.entry.id);
  const [unsure, setUnsure] = useState(false);
  // One print id per dialog (kept across retries so a retry never adds a second PrintRecord).
  const attemptRef = useRef<{ printerId: string; id: string } | null>(null);
  const refreshLive = () => {
    api.printersLive().then((all) => {
      setOthers(pending ? all.filter((e) => e.id === props.entry.id) : all.filter((e) => e.live.control === "anycubic" || e.live.control === "bambu" || e.id === props.entry.id));
    }).catch(() => {});
  };
  useEffect(() => {
    // A file a slicer sent belongs to its printer.
    if (pending) return;
    refreshLive();
  }, [props.entry.id]);
  useEffect(() => {
    if (!unsure) return;
    refreshLive();
    const t = window.setInterval(refreshLive, 3000);
    return () => window.clearInterval(t);
  }, [unsure, props.entry.id]);
  const entry = others.find((e) => e.id === targetId) ?? props.entry;
  const printer = ws.companions.find((c) => c.record.id === entry.id)?.record ?? props.printer;
  const l = entry.live;
  const [jobName, setJobName] = useState("");
  const saved = readOpts(entry.id);
  const [path, setPath] = useState<string | null>(null);
  const [file, setFile] = useState<SlicedFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [map, setMap] = useState<Record<number, number>>({});
  const [watchInfo, setWatchInfo] = useState<PrinterWatchInfo | null>(null);
  const [watchInfoErr, setWatchInfoErr] = useState(false);
  useEffect(() => {
    let alive = true;
    setWatchInfo(null);
    setWatchInfoErr(false);
    api.printerWatchInfo(entry.id).then(
      (info) => {
        if (!alive) return;
        setWatchInfo(info);
        const o = readOpts(entry.id);
        if (o.spoolbookTimelapse === undefined) {
          setSpoolbookTimelapse(info.timelapse_default);
        }
      },
      () => {
        if (!alive) return;
        setWatchInfoErr(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [entry.id]);
  const watchRunning = !!(watchInfo?.watching_on && watchInfo.printer_watch_on);
  const tlBox = timelapseCheckboxState(l.camera, watchInfo, watchInfoErr, {
    online: l.online,
    needs: entry.needs,
    nickname: entry.nickname,
    inHub,
  });
  const isBedslinger = ws.catalog?.printers.find((cp) => cp.id === printer.catalog_id)?.bedslinger ?? false;
  const [timelapse, setTimelapse] = useState(!!saved.timelapse);
  const [spoolbookTimelapse, setSpoolbookTimelapse] = useState(saved.spoolbookTimelapse ?? false);
  const [aiDetect, setAiDetect] = useState(!!saved.ai);
  const [level, setLevel] = useState(saved.level ?? true);
  const [resonance, setResonance] = useState(!!saved.resonance);
  const [flow, setFlow] = useState(!!saved.flow);
  const [dry, setDry] = useState(!!saved.dry);
  const [dryTemp, setDryTemp] = useState<number | undefined>(saved.dryTemp);
  const [dryHours, setDryHours] = useState(saved.dryHours ?? 4);
  const startBtnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const o = readOpts(targetId);
    setTimelapse(!!o.timelapse);
    setSpoolbookTimelapse(o.spoolbookTimelapse ?? false);
    setAiDetect(!!o.ai);
    setLevel(o.level ?? true);
    setResonance(!!o.resonance);
    setFlow(!!o.flow);
    setDry(!!o.dry);
    setDryTemp(o.dryTemp);
    setDryHours(o.dryHours ?? 4);
  }, [targetId]);
  const { spoolIn, nozzleWarning } = slotSpools(ws, printer, l);
  const enclosed = (enclosureOf(printer, ws.catalog) ?? (l.temps.some((t) => t.name === "chamber") ? "enclosed" : "open")) !== "open";
  const bambu = l.control === "bambu";
  // Bambu prints can feed from the external spool holder; Anycubic LAN prints take ACE slots only.
  const usable = l.slots.filter((s) => bambu || s.unit !== "External spool");

  /** Shows a file's filaments and picks a slot for each. */
  const takeFile = (p: string, f: SlicedFile) => {
    setPath(p);
    setFile(f);
    setJobName(f.name.replace(/\.gcode\.3mf$|\.3mf$|\.gcode$/i, ""));
    setMap(autoMapFilaments(f.filaments, usable).map);
  };

  const pick = async (given?: string) => {
    setError(null);
    const p = given ?? (await api.pickSliced());
    if (!p) return;
    setBusy(true);
    try {
      takeFile(p, await api.printerPrintInfo(p));
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  // A file a slicer sent: keep it in the Vault model it came from (spec §4.8 round trip).
  const [vaultModels, setVaultModels] = useState<StoredRecord<Artifact>[]>([]);
  const [vaultTo, setVaultTo] = useState("");
  const [vaultSave, setVaultSave] = useState(false);
  const [vaultFrom, setVaultFrom] = useState("");
  const [vaultFromRaw, setVaultFromRaw] = useState("");
  useEffect(() => {
    // Not for a file that came from the Vault in the first place.
    if (!pending || pending.from === "Vault") return;
    let gone = false;
    api.vaultSlicedMatch(entry.id, pending.job).then((m) => {
      if (gone || !m) return;
      setVaultTo(m.artifact);
      setVaultSave(true);
      setVaultFrom(m.from.replace(/^\.spoolbook\/work\//, ""));
      setVaultFromRaw(m.from);
    }).catch(() => {});
    api.vaultList().then((l) => !gone && setVaultModels(l.sort((a, b) => a.record.title.localeCompare(b.record.title)))).catch(() => {});
    return () => {
      gone = true;
    };
  }, [pending?.job]);
  const vaultTitle = vaultModels.find((m) => m.record.id === vaultTo)?.record.title ?? "";
  const keepInVault = async (): Promise<string> => {
    if (!pending || !vaultSave || !vaultTo) return "";
    await api.vaultSlicedKeep(entry.id, pending.job, vaultTo, fit.ok ? printerCode(printer.brand, printer.model) : undefined, vaultFromRaw || undefined);
    return ` A copy is kept with ${vaultTitle || "the model"} in the Vault.`;
  };
  const saveOnly = async () => {
    if (!pending || !vaultTo) return;
    setBusy(true);
    setError(null);
    try {
      await api.vaultSlicedKeep(entry.id, pending.job, vaultTo, fit.ok ? printerCode(printer.brand, printer.model) : undefined, vaultFromRaw || undefined);
      await api.queueRemove(entry.id, pending.job);
      props.onDiscarded?.();
      props.onStarted(`Saved ${file?.name ?? "the sliced file"} with ${vaultTitle || "the model"} in the Vault. Print it from there whenever you like.`);
      props.onClose();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      setBusy(false);
    }
  };

  const discard = async () => {
    setBusy(true);
    try {
      await api.queueRemove(entry.id, pending!.job);
      props.onDiscarded?.();
      props.onClose();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      setBusy(false);
    }
  };

  useEffect(() => {
    if (pending) {
      takeFile("", pending.file);
      const saved = pending.choices?.args;
      if (saved) {
        setMap(Object.fromEntries(saved.map.map((m) => [m.paint_index, m.slot])));
        if (saved.name) setJobName(saved.name);
      }
      return;
    }
    pick(props.file);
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
        const rg = sp ? ws.reagentById.get(sp.record.reagent_id)?.reagent : undefined;
        const wear = nozzleWarning(slot, rg?.material ?? slot.material ?? f.material, rg?.abrasive);
        if (wear) warnings.push(wear);
      }
      return { f, slot, sp, warnings };
    });
  }, [file, map, l.slots, ws.spools, targetId]);

  const doubled = useMemo(() => {
    const seen = new Map<number, number>();
    for (const v of Object.values(map)) seen.set(v, (seen.get(v) ?? 0) + 1);
    return [...seen].filter(([, n]) => n > 1).map(([s]) => s);
  }, [map]);
  const busyPrinter = l.state === "printing" || l.state === "paused";
  // While it prints, the card queues the file with these choices; "Plate cleared, start next" starts it.
  // After an unsure answer, stay in retry mode rather than switching into queueing.
  const queueing = busyPrinter && !unsure;
  // The file must be sliced for this printer model (and nozzle, unless you say so).
  const fit = file ? fitOf(file, printer) : ({ ok: true } as const);
  const [allowNozzle, setAllowNozzle] = useState(false);
  const [allowUnknown, setAllowUnknown] = useState(false);
  useEffect(() => {
    setAllowNozzle(false);
    setAllowUnknown(false);
    setUnsure(false);
    attemptRef.current = null;
  }, [targetId, file?.name]);
  const fitBlocks = !fit.ok && (fit.kind === "printer" || (fit.kind === "nozzle" && !allowNozzle) || (fit.kind === "unknown" && !allowUnknown));
  const blocked = fitBlocks || !file || (!path && !pending) || (queueing ? rows.some((r) => !r.slot) : !l.online || rows.some((r) => !r.slot || r.slot.status !== "loaded"));
  const warnings = rows.reduce((n, r) => n + r.warnings.length, 0);
  const primaryBtn = startPrintButtonState({ busy, hasFile: !!file, queueing, unsure, busyPrinter, blocked, warnings });
  useEffect(() => {
    if (props.focusStart && file && !primaryBtn.disabled) {
      startBtnRef.current?.focus();
    }
  }, [props.focusStart, file, primaryBtn.disabled]);

  const start = async () => {
    if (!file || (!path && !pending)) return;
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
      const temp = dryTemp ?? dryTempFor(file.filaments[0]?.material);
      writeOpts(entry.id, { timelapse, spoolbookTimelapse: l.camera ? spoolbookTimelapse : undefined, ai: aiDetect, level, resonance, flow, dry, dryTemp, dryHours });
      const plan: RunSlot[] = rows.map((r) => ({
        index: r.f.index,
        slot: r.slot!.index,
        ...(r.sp ? { spool: r.sp.record.id } : {}),
        ...(r.f.material ? { material: r.f.material } : {}),
        ...(r.f.color ? { color: r.f.color } : {}),
        ...(r.f.grams !== undefined ? { planned_g: r.f.grams } : {}),
        ...(r.f.meters !== undefined ? { planned_m: r.f.meters } : {}),
      }));
      const args: QueueChoices["args"] = {
        map: sm,
        timelapse: (l.control === "bambu" || l.control === "anycubic") ? timelapse : false,
        ...(l.camera ? { spoolbook_timelapse: spoolbookTimelapse } : {}),
        ai_detect: aiDetect,
        auto_leveling: level,
        vibration_compensation: resonance,
        flow_calibration: flow,
        name: jobName,
        ...(allowNozzle ? { allow_nozzle: true } : {}),
        ...(allowUnknown ? { allow_unknown: true } : {}),
        ...(dry && !bambu ? { dry: { temp, minutes: Math.round(dryHours * 60) } } : {}),
      };
      let kept = "";
      try {
        kept = await keepInVault();
      } catch (e) {
        kept = ` It wasn't kept in the Vault: ${String(e).replace(/^Error: /, "")}`;
      }
      if (queueing) {
        const job = pending ? pending.job : await api.queueAdd(entry.id, path!);
        await api.queueSave(entry.id, job, { args, name: jobName.trim() || file.name, plan, ...(file.total_g !== undefined ? { total_g: file.total_g } : {}) });
        props.onStarted(`Queued for ${entry.nickname}. When this print is done and the plate is clear, press "Plate cleared, start next".${kept}`);
        props.onClose();
        return;
      }
      const startIso = new Date().toISOString();
      // The try before may have printed after all, or been given up on: this is a new print then.
      const before = attemptRef.current;
      const closed = before ? (await loadPrints()).some((p) => p.record.id === before.id && isClosedRun(p.record)) : false;
      if (!before || before.printerId !== printer.id || closed) attemptRef.current = { printerId: printer.id, id: makePrintId(printer.id, startIso) };
      const printId = attemptRef.current!.id;
      let note = "";
      let startWarning: string | undefined;
      try {
        const choices = { id: entry.id, ...args, print_id: printId };
        const tookAll = pending ? await api.queueStart({ ...choices, job: pending.job }) : await api.printerPrintStart({ ...choices, path: path! });
        if (!tookAll) note = " The printer didn't take the leveling, resonance and flow choices, so it uses its own.";
      } catch (e) {
        const m = String(e).replace(/^Error: /, "");
        if (m.startsWith("The print started")) {
          note = ` ${m}`;
          startWarning = m;
        } else {
          if (isUnsureStartError(m)) {
            setUnsure(true);
            await recordStart(printer.id, jobName.trim() || file.name, plan, file.total_g, m, { id: printId, start: startIso }).catch(() => {});
          }
          throw e;
        }
      }
      await recordStart(printer.id, jobName.trim() || file.name, plan, file.total_g, startWarning, { id: printId, start: startIso }).catch(() => {});
      props.onStarted(bambu ? `Sent to ${entry.nickname}. The file is on its card; it heats up and starts.${note}${kept}` : `Sent to ${entry.nickname}. It fetches the file, then heats up and starts.${note}${kept}`);
      props.onClose();
      // Sent: show it printing. A failed send stays here with its message.
      if (openMonitor && !props.onMonitor) ws.go("monitor", printer.id);
    } catch (e) {
      setError(String(e).replace(/^Error: /, "").replace(/^(WRONG_PRINTER|WRONG_NOZZLE|UNKNOWN_PRINTER): /, ""));
    } finally {
      setBusy(false);
    }
  };

  const slotLabel = (s: LiveSlot) => {
    const sp = spoolIn(s);
    return `${s.unit === "External spool" ? "External" : s.index + 1}: ${s.status === "empty" ? "Empty" : [s.material, sp ? `${ws.reagentById.get(sp.record.reagent_id)?.reagent.brand ?? ""} ${sp.record.color}`.trim() : ""].filter(Boolean).join(" · ")}`;
  };

  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal start-print" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Start print</h2>
        {props.autoReason && !queueing && <div className="notice small" role="status">{props.autoReason}</div>}
        {pending && <p className="small muted" style={{ marginTop: -6 }}>Sent{pending.from ? ` from ${pending.from.replace(/ → .*$/, "")}` : ""}{pending.at ? ` at ${new Date(pending.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}. It waits in the queue until you start it.</p>}
        {queueing && file && <p className="small muted">{entry.nickname} is printing. Choose the slots and options now; the file waits in its queue, and starts when you press "Plate cleared, start next".</p>}
        <div className="start-printer">
          <label className="field">
            Printer
            <select value={targetId} disabled={!!pending} onChange={(e) => setTargetId(e.target.value)}>
              {others.map((e) => (
                <option key={e.id} value={e.id}>{e.nickname}{e.live.online ? (e.live.state === "printing" || e.live.state === "paused" ? " (busy)" : "") : " (offline)"}</option>
              ))}
            </select>
          </label>
          <span className="start-strip" title="What's loaded now">
            {usable.map((s) => (
              <span key={s.index} className="live-swatch" style={{ background: s.status === "empty" ? "transparent" : s.color ?? "var(--line)" }} title={`Slot ${s.index + 1}: ${s.status === "empty" ? "empty" : s.material ?? "loaded"}`} />
            ))}
          </span>
        </div>
        {inDemo && demoBackend && !pending && (
          <label className="field" style={{ marginBottom: 10 }}>
            Sample model
            <select
              value={demoBackend.vaultSampleModels().find((m) => m.file === file?.name || m.id === path)?.id ?? demoBackend.vaultSampleModels()[0]?.id ?? ""}
              onChange={(e) => pick(e.target.value)}
              disabled={busy}
            >
              {demoBackend.vaultSampleModels().map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title} ({m.material} · {m.grams.toFixed(1)} g)
                </option>
              ))}
            </select>
          </label>
        )}
        {!file && !error && <p className="muted">{busy ? "Reading the file…" : bambu ? "Choose a sliced file (.gcode.3mf)." : "Choose a sliced file (.gcode.3mf or .gcode)."}</p>}
        {file && (
          <div className="start-file">
            {file.thumbnail && <img src={file.thumbnail} alt="" />}
            <div>
              <input className="start-name" value={jobName} onChange={(e) => setJobName(e.target.value)} aria-label="Job name" title={`File: ${file.name}`} />
              <div className="muted small">
                {[file.plate ? `Plate ${file.plate}` : "", file.time_s ? `about ${duration(file.time_s)}` : "", file.total_g ? `${file.total_g.toFixed(1)} g` : "", file.printer ? printerName(file.printer) : ""].filter(Boolean).join(" · ")}
              </div>
              {!pending && !inDemo && <button className="linkish small" onClick={() => pick()} disabled={busy}>Choose another file</button>}
            </div>
          </div>
        )}
        {file && !fit.ok && (
          <div className={`notice small ${fit.kind === "printer" ? "error" : ""}`} role="alert">
            <b>{fit.kind === "printer" ? "Wrong printer. " : fit.kind === "nozzle" ? "Different nozzle. " : "Unknown printer. "}</b>
            {fit.text}
            {fit.kind === "nozzle" && (
              <label className="check" style={{ marginTop: 6 }}>
                <input type="checkbox" checked={allowNozzle} onChange={(e) => setAllowNozzle(e.target.checked)} /> I've checked: print it on this nozzle anyway
              </label>
            )}
            {fit.kind === "unknown" && (
              <label className="check" style={{ marginTop: 6 }}>
                <input type="checkbox" checked={allowUnknown} onChange={(e) => setAllowUnknown(e.target.checked)} /> I've checked: it was sliced for {printer.nickname}
              </label>
            )}
          </div>
        )}
        {!inDemo && file && !queueing && !busyPrinter && l.online && l.camera && <PlateCheckPanel printer={entry.id} nickname={entry.nickname} />}
        {!l.online && (
          <div className="notice small">
            {entry.needs ? printerNeedsMessage(entry.nickname, entry.needs, inHub) : `${entry.nickname} isn't answering.`}
          </div>
        )}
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
            <label className="check" title="Probes the bed before printing"><input type="checkbox" checked={level} onChange={(e) => setLevel(e.target.checked)} /> Bed leveling</label>
            <label className="check" title="Measures the printer's vibrations before printing"><input type="checkbox" checked={resonance} onChange={(e) => setResonance(e.target.checked)} /> Resonance compensation</label>
            <label className="check" title="Checks the flow of each filament before printing"><input type="checkbox" checked={flow} onChange={(e) => setFlow(e.target.checked)} /> Flow calibration</label>
          </div>
        )}
        {!inDemo && file && (
          <div className="start-options">
            {(l.control === "bambu" || l.control === "anycubic") ? (
              <label className="check"><input type="checkbox" checked={timelapse} onChange={(e) => setTimelapse(e.target.checked)} /> Printer timelapse</label>
            ) : (
              <span className="small muted">This printer doesn't make its own timelapse over the network.</span>
            )}
            {l.camera && (
              <label className="check" title={tlBox.hint ?? "Records frames on the computer running camera watching while this print runs"}>
                <input
                  type="checkbox"
                  checked={spoolbookTimelapse}
                  disabled={!tlBox.enabled}
                  onChange={(e) => setSpoolbookTimelapse(e.target.checked)}
                />{" "}
                SpoolBook timelapse
                {tlBox.hint && <span className="small muted"> ({tlBox.hint})</span>}
              </label>
            )}
            {!bambu && <label className="check"><input type="checkbox" checked={aiDetect} onChange={(e) => setAiDetect(e.target.checked)} /> Printer's AI failure detection</label>}
          </div>
        )}
        {file && isBedslinger && (l.control === "bambu" || l.control === "anycubic") && l.camera && watchRunning && spoolbookTimelapse && !timelapse && (
          <div className="small muted" style={{ marginTop: -2, marginBottom: 6 }}>
            Tick Printer timelapse too for the steadiest result: the printer parks the bed for each picture.
          </div>
        )}
        {file && !bambu && (
          <div className="start-options start-dry">
            <label className="check"><input type="checkbox" checked={dry} onChange={(e) => setDry(e.target.checked)} /> Dry the filament during the print</label>
            {dry && (
              <>
                <label className="start-num">
                  <input type="number" min={35} max={70} value={dryTemp ?? dryTempFor(file.filaments[0]?.material)} onChange={(e) => setDryTemp(Number(e.target.value) || undefined)} /> °C
                </label>
                <label className="start-num">
                  <input type="number" min={0.5} max={24} step={0.5} value={dryHours} onChange={(e) => setDryHours(Math.max(0.5, Number(e.target.value) || 4))} /> hours
                </label>
              </>
            )}
          </div>
        )}
        {file && dry && !bambu && (() => {
          // Everything loaded in the boxes that will run their dryers, not only what this print uses.
          const boxes = new Set(rows.filter((r) => r.slot).map((r) => Math.floor(r.slot!.index / 4)));
          const loaded = usable.filter((s) => s.status === "loaded" && boxes.has(Math.floor(s.index / 4))).map((s) => ({ slot: s.index, material: s.material }));
          const t = dryTemp ?? dryTempFor(file.filaments[0]?.material);
          const harmed = harmedBy(t, loaded);
          const safe = safeForAll(loaded);
          return harmed.length ? (
            <div className="notice small warn-text" role="alert">
              {harmed.map((h) => `Slot ${h.slot + 1} (${h.label}) softens above about ${h.max}°`).join("; ")}. At {t}° it can deform or stick to itself.{" "}
              {safe !== undefined && safe < t && <button className="btn small-btn" onClick={() => setDryTemp(safe)}>Use {safe}°</button>}
            </div>
          ) : null;
        })()}
        {file && enclosed && <EnclosureTips tips={enclosureTips(file.filaments.map((f) => f.material))} />}
        {file && <p className="small muted">When the print ends, SpoolBook takes the grams off the spools in these slots: all of them for a finished print, the share it got through if it stops.</p>}
        {unsure && (
          <div className="notice small" role="status">
            The print may have started. Look at {entry.nickname} before sending it again.
            {busyPrinter && " It reports that it's busy right now."}
          </div>
        )}
        {error && <div className="notice error">{error}</div>}
        {pending && file && vaultModels.length > 0 && (
          <div className="start-vault small">
            <label className="check">
              <input type="checkbox" checked={vaultSave} onChange={(e) => setVaultSave(e.target.checked)} disabled={!vaultTo} />
              Keep this sliced file in the Vault with
            </label>
            <select className="area-filter" value={vaultTo} onChange={(e) => { setVaultTo(e.target.value); setVaultSave(!!e.target.value); setVaultFrom(""); setVaultFromRaw(""); }} aria-label="Vault model">
              <option value="">Choose a model…</option>
              {vaultModels.map((m) => <option key={m.record.id} value={m.record.id}>{m.record.title}</option>)}
            </select>
            {vaultFrom && <span className="muted">Made from {vaultFrom}</span>}
          </div>
        )}
        <div className="modal-foot">
          {!props.onMonitor && !queueing && (
            <label className="start-open-monitor small">
              <input type="checkbox" checked={openMonitor} onChange={(e) => { setOpenMonitor(e.target.checked); writeOpenMonitor(e.target.checked); }} />
              Open Print Monitor
            </label>
          )}
          {pending && vaultTo && (
            <button className="btn" disabled={busy || !file} onClick={saveOnly} title="Keep the sliced file in the Vault and take it out of the queue, without printing">Save only, don't print</button>
          )}
          {pending ? (
            <>
              <button className="btn" disabled={busy} onClick={discard} title="Take this file out of the queue">Remove</button>
              <button className="btn" onClick={props.onClose}>Not now</button>
            </>
          ) : (
            <button className="btn" onClick={props.onClose}>Cancel</button>
          )}
          <button ref={startBtnRef} className="btn primary" disabled={primaryBtn.disabled} onClick={start}>
            {primaryBtn.label}
          </button>
        </div>
      </div>
    </div>
  );
}
