// Camera watching (spec §6c, Watching for failures): the settings tab, the
// alert on a printer's monitor, the empty-plate picture and the plate check
// before a print. One computer watches; every screen reads what it found.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, inHub } from "../api";
import type { EaseCurve, LiveEntry, PlateCheckResult, VideoQuality, WatchAlert, WatchArea, WatchBox, WatchPrinter, WatchSensitivity, WatchStatus, WatchTest } from "../types";
import { QUALITY_OPTIONS } from "../timelapseTiming";
import { useWorkshop } from "../workshop";
import { cameraWatchStatusText } from "../printerNeeds.pure";
import { portal } from "./portal";
import CloseX from "./CloseX";

// ---- one shared look at the watcher, for every component on the page ----

let current: WatchStatus | null = null;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

async function load() {
  try {
    current = await api.watchStatus();
  } catch {
    // No library yet, or the Hub is out of reach: keep the last answer.
  }
  for (const f of listeners) f();
}

/** Puts a fresh answer (from a save) in front of everyone. */
export function setWatch(s: WatchStatus) {
  current = s;
  for (const f of listeners) f();
}

function subscribe(f: () => void) {
  listeners.add(f);
  if (!timer) {
    load();
    timer = setInterval(() => document.visibilityState === "visible" && load(), 10000);
  }
  return () => {
    listeners.delete(f);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** What the watcher knows, polled every 10 s while anything on the page shows it. */
export function useWatch(): WatchStatus | null {
  return useSyncExternalStore(subscribe, () => current);
}

/** A printer's alert that still wants attention. */
export function openAlert(s: WatchStatus | null, printer: string): WatchAlert | undefined {
  const a = s?.printers.find((p) => p.id === printer)?.state.alert;
  return a && (a.status === "open" || a.status === "paused") ? a : undefined;
}

const SURE_PAUSE = 1.37;
const sureWords = (level: number) => (level >= SURE_PAUSE ? "Very likely" : "Possibly");
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const errText = (e: unknown) => String(e).replace(/^Error: /, "");

/** A picture with the boxes the model drew, or patches that differ, drawn over it. Boxes under 0.08 (near misses) are faint; the watch area is outlined. */
export function BoxedPicture(props: { src: string; boxes: (Pick<WatchBox, "x" | "y" | "w" | "h"> & { conf?: number })[]; alt: string; className?: string; area?: WatchArea }) {
  const pct = (b: { x: number; y: number; w: number; h: number }) => ({ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });
  return (
    <span className={`watch-pic ${props.className ?? ""}`}>
      <img src={props.src} alt={props.alt} />
      {props.area && <span className="watch-area-outline" style={pct(props.area)} />}
      {props.boxes.map((b, i) => (
        <span key={i} className={`watch-box ${b.conf !== undefined && b.conf <= 0.08 ? "faint" : ""}`} style={pct(b)} title={b.conf !== undefined ? `Confidence ${b.conf.toFixed(2)}` : undefined}>
          {b.conf !== undefined && b.conf > 0.08 && <span className="watch-box-conf">{b.conf.toFixed(2)}</span>}
        </span>
      ))}
    </span>
  );
}

// ---- the alert on a printer's monitor ----

/** Shown under a printer's camera when the watcher saw a failed print. */
export function WatchAlertCard(props: { printer: string }) {
  const s = useWatch();
  const a = openAlert(s, props.printer);
  const [pic, setPic] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setPic(null);
    setError(null);
    if (a) api.watchFrame(a.frame).then(setPic).catch(() => {});
  }, [a?.id]);
  if (!a) return null;
  const act = async (action: "pause" | "ignore" | "not_a_problem" | "dismiss", resume = false) => {
    setBusy(true);
    setError(null);
    try {
      if (resume) await api.printerJob(props.printer, "resume");
      setWatch(await api.watchFeedback(props.printer, a.id, action));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const paused = a.status === "paused";
  return (
    <div className="watch-alert" role="alert">
      {pic && <BoxedPicture src={pic} boxes={a.boxes} alt="What the camera saw" />}
      <div className="watch-alert-body">
        <b>{paused ? (a.paused_by_spoolbook ? "SpoolBook paused this print" : "Paused") : `${sureWords(a.level)} a failed print`}</b>
        <span className="small">
          The camera saw what looks like spaghetti, a blob or a part that came loose at {timeOf(a.at)}
          {a.layer ? `, layer ${a.layer}` : ""}. Look at the camera before you decide.
        </span>
        {a.pause_error && <span className="small warn-text">It couldn't pause the printer: {a.pause_error}</span>}
        {error && <span className="small warn-text">{error}</span>}
        <span className="watch-alert-acts">
          {paused ? (
            <>
              <button className="btn small-btn" disabled={busy} onClick={() => act("not_a_problem", true)} title="It was fine: resume the print and remember this picture as a false alarm">Not a problem, resume</button>
              <button className="btn small-btn" disabled={busy} onClick={() => act("dismiss")} title="Keep it paused and close this alert">Close</button>
            </>
          ) : (
            <>
              <button className="btn small-btn danger" disabled={busy} onClick={() => act("pause")}>Pause</button>
              <button className="btn small-btn" disabled={busy} onClick={() => act("ignore")} title="No more alerts for this print">Ignore this print</button>
              <button className="btn small-btn" disabled={busy} onClick={() => act("not_a_problem")} title="It's fine. The picture is kept on your network to tune the watcher later.">Not a problem</button>
            </>
          )}
        </span>
      </div>
    </div>
  );
}

/** The short label on a camera tile with an open alert. */
export function alertLabel(a: WatchAlert): string {
  return a.status === "paused" ? "Paused: failed print?" : "Spaghetti?";
}

// ---- empty-plate pictures ----

/**
 * Take the empty-plate picture: the live camera, and "Save this as the empty
 * picture" only once you've said it's empty. Never taken without asking.
 */
export function PlatePictureDialog(props: { printer: string; nickname: string; plate: string; onClose: (saved: boolean) => void }) {
  const [pic, setPic] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const grab = () => {
    setError(null);
    api.printerCamera(props.printer).then(setPic).catch((e) => setError(errText(e)));
  };
  useEffect(grab, [props.printer]);
  const save = async () => {
    if (!pic) return;
    setBusy(true);
    try {
      await api.watchPlateSave(props.printer, pic);
      props.onClose(true);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return portal(
    <div className="overlay center" onClick={() => props.onClose(false)}>
      <div className="modal watch-plate-dialog" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Empty-plate picture</h2>
        <p className="small">
          {props.nickname}, {props.plate}. Is the plate empty right now, with nothing on it (no skirt, no purge line, no tools)? SpoolBook compares the camera with this picture before each print to warn if something is still on the plate.
        </p>
        <div className="watch-plate-live">{pic ? <img src={pic} alt="The camera now" /> : <span className="muted">{error ?? "Starting the camera…"}</span>}</div>
        {error && pic && <div className="notice error small">{error}</div>}
        <p className="small muted">Take it in the light you usually print in, with the bed where it rests between prints.</p>
        <div className="modal-foot">
          <button className="btn" onClick={grab} disabled={busy}>New picture</button>
          <button className="btn" onClick={() => props.onClose(false)}>Not now</button>
          <button className="btn primary" disabled={!pic || busy} onClick={save}>It's empty: save this picture</button>
        </div>
      </div>
    </div>,
  );
}

/**
 * Before a print: is the plate clear? Warns only, never stops the print.
 * With no empty-plate picture for this plate yet, offers to take one.
 */
export function PlateCheckPanel(props: { printer: string; nickname: string }) {
  const s = useWatch();
  const [res, setRes] = useState<PlateCheckResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [taking, setTaking] = useState(false);
  const [n, setN] = useState(0);
  const enabled = s ? s.settings.plate_check : false;
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    setRes(null);
    setError(null);
    api.watchPlateCheck(props.printer).then((r) => !stop && setRes(r)).catch((e) => !stop && setError(errText(e)));
    return () => { stop = true; };
  }, [props.printer, enabled, n]);
  if (!enabled) return null;
  if (error) return <div className="small muted watch-plate-check">The plate couldn't be checked: {error}</div>;
  if (!res) return <div className="small muted watch-plate-check">Checking the plate…</div>;
  const dialog = taking && <PlatePictureDialog printer={props.printer} nickname={props.nickname} plate={res.name} onClose={(saved) => { setTaking(false); if (saved) setN(n + 1); }} />;
  if (!res.has_picture) {
    return (
      <div className="notice small watch-plate-check">
        No empty-plate picture for {res.name} yet, so SpoolBook can't check the plate is clear.{" "}
        <button className="btn small-btn" onClick={() => setTaking(true)}>Plate empty? Take the picture</button>
        {dialog}
      </div>
    );
  }
  const c = res.check!;
  if (c.verdict === "clear") {
    return (
      <div className="small watch-plate-check ok-text">
        ✓ The plate looks clear.
        {c.light_changed && (
          <>
            {" "}The light looks different from the empty picture. <button className="linkish" onClick={() => setTaking(true)}>Take a new empty picture</button>
          </>
        )}
        {dialog}
      </div>
    );
  }
  return (
    <div className="notice small watch-plate-check" role="alert">
      <b>{c.verdict === "objects" ? "Something may still be on the plate." : "SpoolBook can't tell if the plate is clear."}</b>{" "}
      {c.verdict === "objects" ? "The marked areas differ from the empty picture. Check the plate, then start anyway if it's clear." : "Too much changed since the empty picture (the camera, the bed or the light moved). Check the plate yourself."}
      <span className="watch-plate-pair">
        <BoxedPicture src={res.now} boxes={c.patches} alt="The plate now" />
        {res.empty && <BoxedPicture src={res.empty} boxes={[]} alt="The empty plate" className="dim" />}
      </span>
      <span className="watch-alert-acts">
        <button className="btn small-btn" onClick={() => setN(n + 1)}>Check again</button>
        <button className="linkish" onClick={() => setTaking(true)}>It's empty: take a new empty picture</button>
      </span>
      {dialog}
    </div>
  );
}

// ---- Hub Settings › Watching prints ----

const SENS: { id: WatchSensitivity; label: string }[] = [
  { id: "low", label: "Fewer alerts" },
  { id: "normal", label: "Normal" },
  { id: "high", label: "More alerts" },
];

const STATE_WORDS: Record<string, string> = {
  idle: "Not printing",
  starting: "Print starting (watching from 5 minutes in)",
  watching: "Watching",
  alert: "Alert",
  paused: "Paused",
  no_camera: "No camera SpoolBook can read",
  offline: "Not connected",
  error: "Camera problem",
  "": "Not seen yet",
};

function Sparkline(props: { values: number[] }) {
  const v = props.values;
  if (v.length < 2) return null;
  const max = Math.max(1.6, ...v);
  const pts = v.map((y, i) => `${(i / (v.length - 1)) * 100},${30 - (y / max) * 30}`).join(" ");
  const warn = 30 - (0.78 / max) * 30;
  return (
    <svg className="watch-spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-label="How sure the watcher has been, lately">
      <line x1="0" x2="100" y1={warn} y2={warn} className="watch-spark-warn" />
      <polyline points={pts} />
    </svg>
  );
}

function PrinterRow(props: { p: WatchPrinter; liveEntry?: LiveEntry; on: boolean; onSaved: (s: WatchStatus) => void }) {
  const { p, liveEntry } = props;
  const ws = useWorkshop();
  const [taking, setTaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (a: { on?: boolean; sensitivity?: WatchSensitivity | null; pause_when_sure?: boolean; finished_wait_secs?: number | null; timelapse_default?: boolean; timelapse_every_secs?: number | null; timelapse_style?: "interval" | "steady" | null; timelapse_light?: "keep" | "whole_print" | "per_frame" | null; timelapse_finish_secs?: number | null }) => {
    setError(null);
    try {
      props.onSaved(await api.watchPrinter({ id: p.id, ...a }));
    } catch (e) {
      setError(errText(e));
    }
  };
  const watched = p.watch.on !== false;
  const st = p.state;
  const statusInfo = cameraWatchStatusText(st.state, liveEntry, inHub);
  const stateLabel = liveEntry?.needs || (liveEntry && !liveEntry.live.online) ? statusInfo.text : (STATE_WORDS[st.state] ?? statusInfo.text);
  return (
    <div className="watch-printer">
      <div className="watch-printer-head">
        <label className="check">
          <input type="checkbox" checked={watched} onChange={(e) => save({ on: e.target.checked })} /> <b>{p.nickname}</b>
        </label>
        {props.on && watched && (
          <span className={`watch-state st-${liveEntry?.needs ? "offline" : st.state || "none"}`}>
            {stateLabel}
            {st.state === "watching" && !liveEntry?.needs && st.level > 0.05 ? ` · ${st.level.toFixed(2)}` : ""}
          </span>
        )}
        {props.on && watched && statusInfo.needsSetup && !inHub && (
          <button type="button" className="btn small-btn" onClick={() => ws.go("my-printers", `${p.id}:live`)}>
            Live status settings
          </button>
        )}
        {props.on && watched && <Sparkline values={st.recent} />}
      </div>
      {watched && (
        <div className="watch-printer-opts small">
          <label>
            Alerts{" "}
            <select value={p.watch.sensitivity ?? ""} onChange={(e) => save({ sensitivity: (e.target.value || null) as WatchSensitivity | null })}>
              <option value="">Like the rest</option>
              {SENS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
          </label>
          <label className="check" title="Only when the watcher is very sure (1.75× what an alert takes), and only on printers SpoolBook can pause (Anycubic LAN Mode, Bambu LAN with Developer Mode, Klipper)">
            <input type="checkbox" checked={p.watch.pause_when_sure} onChange={(e) => save({ pause_when_sure: e.target.checked })} /> Pause the print when sure
          </label>
          <label title="How long to wait after a print ends before taking the finished picture (5–300 s). Blank uses the printer's default.">
            Wait before the finished picture{" "}
            <input
              type="number"
              min={5}
              max={300}
              step={1}
              style={{ width: 64 }}
              key={String(p.watch.finished_wait_secs ?? "")}
              defaultValue={p.watch.finished_wait_secs ?? ""}
              placeholder={String(p.default_finished_wait_secs ?? 30)}
              onBlur={(e) => {
                const raw = e.target.value.trim();
                if (raw === "") {
                  if (p.watch.finished_wait_secs !== undefined) void save({ finished_wait_secs: null });
                  return;
                }
                const n = Math.round(Number(raw));
                if (!Number.isFinite(n)) return;
                const clamped = Math.min(300, Math.max(5, n));
                if (clamped !== p.watch.finished_wait_secs) void save({ finished_wait_secs: clamped });
              }}
            />{" "}
            s
          </label>
          <label className="check" title="Turn on SpoolBook timelapse by default in the Start print dialog for this printer">
            <input type="checkbox" checked={!!p.watch.timelapse_default} onChange={(e) => save({ timelapse_default: e.target.checked })} /> SpoolBook timelapse by default
          </label>
          <label title="Steady takes a short burst on each layer change and keeps the frame that best matches previous layers (defaults to Steady on bedslingers).">
            Timelapse style{" "}
            <select
              value={p.watch.timelapse_style ?? ""}
              onChange={(e) => save({ timelapse_style: (e.target.value || null) as "interval" | "steady" | null })}
            >
              <option value="">
                Default ({p.default_timelapse_style === "steady" ? "Steady (one per layer)" : "Every N seconds"})
              </option>
              <option value="steady">Steady (one per layer)</option>
              <option value="interval">Every N seconds</option>
            </select>
          </label>
          <label title="How often to save a timelapse frame when the printer doesn't report layer changes (5–120 s). Blank uses the default (20 s).">
            Timelapse picture every{" "}
            <input
              type="number"
              min={5}
              max={120}
              step={1}
              style={{ width: 64 }}
              key={String(p.watch.timelapse_every_secs ?? "")}
              defaultValue={p.watch.timelapse_every_secs ?? ""}
              placeholder={String(p.default_timelapse_every_secs ?? 20)}
              onBlur={(e) => {
                const raw = e.target.value.trim();
                if (raw === "") {
                  if (p.watch.timelapse_every_secs !== undefined) void save({ timelapse_every_secs: null });
                  return;
                }
                const n = Math.round(Number(raw));
                if (!Number.isFinite(n)) return;
                const clamped = Math.min(120, Math.max(5, n));
                if (clamped !== p.watch.timelapse_every_secs) void save({ timelapse_every_secs: clamped });
              }}
            />{" "}
            s
          </label>
          {p.has_light && (
            <label title="How SpoolBook handles the printer's chamber/work light during a timelapse. Manual light changes always take over for the rest of the print.">
              Light while recording{" "}
              <select
                value={p.watch.timelapse_light ?? "keep"}
                onChange={(e) => save({ timelapse_light: e.target.value as "keep" | "whole_print" | "per_frame" })}
              >
                <option value="keep">Leave it as it is</option>
                <option value="whole_print">On for the whole print</option>
                <option value="per_frame">On only for each frame (steady)</option>
              </select>
            </label>
          )}
          <label title="Keep recording frames (~1 per second) after the print finishes so the video can ease into real time (10–120 s). Blank uses the default (30 s).">
            Keep recording after finish{" "}
            <input
              type="number"
              min={10}
              max={120}
              step={1}
              style={{ width: 64 }}
              key={String(p.watch.timelapse_finish_secs ?? "")}
              defaultValue={p.watch.timelapse_finish_secs ?? ""}
              placeholder={String(p.default_timelapse_finish_secs ?? 30)}
              onBlur={(e) => {
                const raw = e.target.value.trim();
                if (raw === "") {
                  if (p.watch.timelapse_finish_secs !== undefined) void save({ timelapse_finish_secs: null });
                  return;
                }
                const n = Math.round(Number(raw));
                if (!Number.isFinite(n)) return;
                const clamped = Math.min(120, Math.max(10, n));
                if (clamped !== p.watch.timelapse_finish_secs) void save({ timelapse_finish_secs: clamped });
              }}
            />{" "}
            s
          </label>
          <span>
            Empty-plate picture ({p.plate.name}): {p.plate.has_picture ? "taken" : "none yet"}.{" "}
            <button className="linkish" onClick={() => setTaking(true)}>{p.plate.has_picture ? "Take a new one" : "Take it"}</button>
          </span>
        </div>
      )}
      {st.message && props.on && !statusInfo.needsSetup && <div className="small muted">{st.message}</div>}
      {error && <div className="small warn-text">{error}</div>}
      {taking && <PlatePictureDialog printer={p.id} nickname={p.nickname} plate={p.plate.name} onClose={(saved) => { setTaking(false); if (saved) api.watchStatus().then(props.onSaved).catch(() => {}); }} />}
    </div>
  );
}

const mb = (b: number) => `${Math.round(b / 1e6)} MB`;

export default function CameraWatchSettings(props: { section?: "all" | "watching" | "plates" | "phone-delete" } = {}) {
  const section = props.section ?? "all";
  const showWatching = section === "all" || section === "watching";
  const showPlates = section === "all" || section === "plates";
  const showPhoneDelete = section === "all" || section === "phone-delete";
  const s = useWatch();
  const [liveList, setLiveList] = useState<LiveEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    load();
    api.printersLive().then(setLiveList).catch(() => {});
  }, []);
  if (!s) return <div className="muted">Loading…</div>;
  const save = async (a: Parameters<typeof api.watchSettings>[0]) => {
    setError(null);
    try {
      setWatch(await api.watchSettings(a));
    } catch (e) {
      setError(errText(e));
    }
  };
  if (section === "phone-delete") {
    if (inHub) return null;
    return (
      <div className="camera-watch">
        {error && <div className="notice error">{error}</div>}
        <div className="card">
          <label className="check small">
            <input
              type="checkbox"
              checked={s.settings.phone_media_delete ?? false}
              onChange={(e) => save({ phone_media_delete: e.target.checked })}
            />{" "}
            Allow paired phones and tablets to delete media (moves items to Trash for 30 days)
          </label>
        </div>
      </div>
    );
  }
  const r = s.runner;
  const where = s.runs_here ? "this computer" : s.settings.runs_on_name ?? (s.hub ? s.hub.name : null);
  const fresh = r && Date.now() - Date.parse(r.at) < 3 * 60_000;
  return (
    <div className="camera-watch">
      {error && <div className="notice error">{error}</div>}
      <div className="card">
        {showWatching && (
          <>
        <label className="check">
          <input type="checkbox" checked={s.settings.on} onChange={(e) => save({ on: e.target.checked })} /> <b>Watch printer cameras for failed prints</b>
        </label>
        <p className="small muted">
          Off until you turn it on. While a printer prints, one computer looks at its camera every few seconds with an open failure-detection model and tells you when it sees spaghetti, a blob or a part that came loose. It never alerts on one picture: it waits for a run of them, and skips the first 5 minutes of each print. Pictures stay on your network.
        </p>
        {s.settings.on && (
          <>
            <div className="small watch-where">
              Watching from <b>{where ?? "no computer yet"}</b>.
              {!s.runs_here && !inHub && (
                <> <button className="linkish" onClick={() => save({ here: true })}>Watch from this computer instead</button></>
              )}
              {s.settings.runs_on && s.hub && s.settings.runs_on !== s.hub.device && (
                <> <button className="linkish" onClick={() => save({ here: false })}>Move it to the Hub ({s.hub.name})</button></>
              )}
              {!where && <span className="muted"> Turn on the Hub (Hub Settings › Overview), or watch from this computer.</span>}
            </div>
            {r && (
              <div className="small watch-model">
                {r.model === "downloading" && (
                  <>
                    Downloading the model to {r.name}: {mb(r.done)} of {mb(r.total || s.model.size)}
                    <span className="watch-bar"><span style={{ width: `${r.total ? (r.done / r.total) * 100 : 0}%` }} /></span>
                  </>
                )}
                {r.model === "loading" && <>Loading the model on {r.name}…</>}
                {r.model === "error" && <span className="warn-text">{r.message ?? "The model couldn't be set up."} It tries again in a minute.</span>}
                {r.model === "ready" && (
                  <>
                    Ready on {r.name}
                    {r.ms_per_picture ? <>: {(r.ms_per_picture / 1000).toFixed(2)} s a picture, so it can watch about {r.capacity} printer{r.capacity === 1 ? "" : "s"} at one picture every {s.settings.every_secs} s.</> : "."}
                    {r.capacity !== undefined && r.watching > r.capacity && <span className="warn-text"> It's watching {r.watching}, more than that: pictures will come less often.</span>}
                    {!fresh && <span className="warn-text"> Nothing heard from it for a few minutes: is SpoolBook running there?</span>}
                  </>
                )}
              </div>
            )}
            {!r && <div className="small muted">The model (about {mb(s.model.size)}) downloads once on the watching computer, from Obico's GitHub release, and is checked before it's used.</div>}
            <div className="watch-opts small">
              <label>
                One picture every{" "}
                <select value={s.settings.every_secs} onChange={(e) => save({ every_secs: Number(e.target.value) })}>
                  {[5, 10, 15, 20, 30].map((x) => <option key={x} value={x}>{x} s</option>)}
                </select>
              </label>
              <label>
                Alerts{" "}
                <select value={s.settings.sensitivity} onChange={(e) => save({ sensitivity: e.target.value as WatchSensitivity })}>
                  {SENS.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
                </select>
              </label>
            </div>
          </>
        )}
        </>
        )}
        {showPlates && (
        <>
        <label className="check small" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={s.settings.plate_check} onChange={(e) => save({ plate_check: e.target.checked })} /> Check the plate is clear before each print started from SpoolBook (compares with an empty-plate picture of each plate; warns, never stops the print)
        </label>
        <label className="check small" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={s.settings.finished_picture ?? true} onChange={(e) => save({ finished_picture: e.target.checked })} /> Save a finished-print picture to the library when a print ends (shown in Lore › Print log)
        </label>
        <div className="watch-opts small" style={{ marginTop: 12 }}>
          <span className="muted" style={{ flexBasis: "100%" }}>Timelapse videos</span>
          <label className="check" style={{ flexBasis: "100%" }}>
            <input type="checkbox" checked={s.settings.timelapse_video ?? true} onChange={(e) => save({ timelapse_video: e.target.checked })} /> Make a video when a timelapse finishes (its pictures are kept, so it can be made again)
          </label>
          <label title="Standard is easy on a phone's connection. High is best for sharing.">
            Quality{" "}
            <select value={s.settings.timelapse_quality ?? "standard"} onChange={(e) => save({ timelapse_quality: e.target.value as VideoQuality })}>
              {QUALITY_OPTIONS.map((q) => <option key={q.id} value={q.id}>{q.label}</option>)}
            </select>
          </label>
          <label title="Pictures shown each second. More is smoother and shorter.">
            Speed{" "}
            <select value={s.settings.timelapse_fps ?? 24} onChange={(e) => save({ timelapse_fps: Number(e.target.value) as 15 | 24 | 30 })}>
              {[15, 24, 30].map((x) => <option key={x} value={x}>{x} fps</option>)}
            </select>
          </label>
          <label title="Fit every video into the same time, or use each picture once.">
            Length{" "}
            <select value={s.settings.timelapse_length_secs ?? 0} onChange={(e) => save({ timelapse_length_secs: Number(e.target.value) })}>
              <option value={0}>Every picture once</option>
              {[15, 30, 60, 120].map((x) => <option key={x} value={x}>{x} s</option>)}
            </select>
          </label>
          <label title="How long the end of a timelapse takes to slow down into real time (1–8 s).">
            Ease speed{" "}
            <input
              type="number"
              min={1}
              max={8}
              step={0.5}
              style={{ width: 64 }}
              key={String(s.settings.timelapse_ease_secs ?? 3)}
              defaultValue={s.settings.timelapse_ease_secs ?? 3}
              onBlur={(e) => {
                const n = Number(e.target.value);
                if (!Number.isFinite(n)) return;
                const clamped = Math.min(8, Math.max(1, Math.round(n * 2) / 2));
                if (clamped !== (s.settings.timelapse_ease_secs ?? 3)) void save({ timelapse_ease_secs: clamped });
              }}
            />{" "}
            s
          </label>
          <label title="How quickly the slowdown bends toward real time.">
            Curve{" "}
            <select
              value={s.settings.timelapse_ease_curve ?? "normal"}
              onChange={(e) => save({ timelapse_ease_curve: e.target.value as EaseCurve })}
            >
              <option value="gentle">Gentle</option>
              <option value="normal">Normal</option>
              <option value="sharp">Sharp</option>
            </select>
          </label>
          <label title="How long to hold on the final frame at the end of an exported video (0–5 s).">
            Hold at the end{" "}
            <input
              type="number"
              min={0}
              max={5}
              step={0.5}
              style={{ width: 64 }}
              key={String(s.settings.timelapse_hold_secs ?? 1.5)}
              defaultValue={s.settings.timelapse_hold_secs ?? 1.5}
              onBlur={(e) => {
                const n = Number(e.target.value);
                if (!Number.isFinite(n)) return;
                const clamped = Math.min(5, Math.max(0, Math.round(n * 2) / 2));
                if (clamped !== (s.settings.timelapse_hold_secs ?? 1.5)) void save({ timelapse_hold_secs: clamped });
              }}
            />{" "}
            s
          </label>
        </div>
        </>
        )}
        {showPhoneDelete && !inHub && (
          <label className="check small" style={{ marginTop: 10 }}>
            <input
              type="checkbox"
              checked={s.settings.phone_media_delete ?? false}
              onChange={(e) => save({ phone_media_delete: e.target.checked })}
            />{" "}
            Allow paired phones and tablets to delete media (moves items to Trash for 30 days)
          </label>
        )}
      </div>
      <h2>Printers</h2>
      {s.printers.length === 0 && <div className="muted small">No printers with live status yet. Set it up in My printers › Edit › Live status.</div>}
      {s.printers.map((p) => (
        <PrinterRow key={p.id} p={p} liveEntry={liveList.find((e) => e.id === p.id)} on={s.settings.on} onSaved={setWatch} />
      ))}
      <p className="small muted" style={{ marginTop: 12 }}>
        What it can't do yet: blobs around the nozzle that the camera can't see, a missing first layer, layer shifts, and clogs. Dark filament and dim light make it less sure. Alerts go to Notifications. "Not a problem" keeps that picture in the library (watching/false-alarms) to tune the watcher later; nothing is sent anywhere.
      </p>
      <p className="small muted">
        Failure detection by <a href="https://github.com/TheSpaghettiDetective/obico-server" target="_blank" rel="noreferrer">Obico</a> ({s.model.license}), its model and its alert rules, run on your own computer.
      </p>
    </div>
  );
}

// ---- the Camera watch box on a printer's monitor ----

const ago = (iso?: string) => {
  if (!iso) return "not yet";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : timeOf(iso);
};
const SENS_FACTOR: Record<WatchSensitivity, number> = { low: 0.8, normal: 1, high: 1.2 };

/** Draw the part of the picture to watch: around the plate, leaving out the room. */
export function WatchAreaDialog(props: { printer: string; nickname: string; area?: WatchArea; onClose: (changed: boolean) => void }) {
  const [pic, setPic] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [area, setArea] = useState<WatchArea | undefined>(props.area);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    api.printerCamera(props.printer).then(setPic).catch((e) => setError(errText(e)));
  }, [props.printer]);
  const at = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const save = async (a: WatchArea | null) => {
    setBusy(true);
    try {
      setWatch(await api.watchPrinter({ id: props.printer, area: a }));
      props.onClose(true);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return portal(
    <div className="overlay center" onClick={() => props.onClose(false)}>
      <div className="modal watch-plate-dialog" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Watch area</h2>
        <p className="small">
          {props.nickname}: drag a box around the plate and the space a print can grow into. The model shrinks what it looks at to a small square, so leaving out the room and the frame makes a small failure look bigger to it.
        </p>
        <div
          ref={box}
          className="watch-area-draw"
          onPointerDown={(e) => { if (!pic) return; (e.target as Element).setPointerCapture?.(e.pointerId); start.current = at(e); setArea({ ...start.current, w: 0, h: 0 }); }}
          onPointerMove={(e) => { if (!start.current) return; const p = at(e), s0 = start.current; setArea({ x: Math.min(s0.x, p.x), y: Math.min(s0.y, p.y), w: Math.abs(p.x - s0.x), h: Math.abs(p.y - s0.y) }); }}
          onPointerUp={() => { start.current = null; }}
        >
          {pic ? <img src={pic} alt="The camera now" draggable={false} /> : <span className="muted">{error ?? "Starting the camera…"}</span>}
          {area && <span className="watch-area-outline" style={{ left: `${area.x * 100}%`, top: `${area.y * 100}%`, width: `${area.w * 100}%`, height: `${area.h * 100}%` }} />}
        </div>
        {error && pic && <div className="notice error small">{error}</div>}
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={() => save(null)}>Watch the whole picture</button>
          <button className="btn" onClick={() => props.onClose(false)}>Cancel</button>
          <button className="btn primary" disabled={busy || !area || area.w < 0.05 || area.h < 0.05} onClick={() => area && save(area)}>Save this area</button>
        </div>
      </div>
    </div>,
  );
}

/** The monitor's Camera watch box: what the watcher saw on its last look, Check now, and the watch area. */
export function WatchBoxBody(props: { printer: string; nickname: string; liveEntry?: LiveEntry }) {
  const ws = useWorkshop();
  const s = useWatch();
  const p = s?.printers.find((x) => x.id === props.printer);
  const [test, setTest] = useState<WatchTest | null>(null);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, []);
  if (!s) return <div className="small muted">Loading…</div>;
  if (!s.settings.on) return <div className="small muted">Camera watch is off. Turn it on in Hub Settings › Watching prints.</div>;
  if (!p) return <div className="small muted">This printer has no live status, so it isn't watched.</div>;
  if (p.watch.on === false) {
    return (
      <div className="small muted">
        Not watched. <button className="linkish" onClick={async () => setWatch(await api.watchPrinter({ id: p.id, on: true }))}>Watch this printer</button>
      </div>
    );
  }
  const st = p.state;
  const statusInfo = cameraWatchStatusText(st.state, props.liveEntry, inHub);
  const stateLabel = props.liveEntry?.needs || (props.liveEntry && !props.liveEntry.live.online) ? statusInfo.text : (STATE_WORDS[st.state] ?? statusInfo.text);
  const sens = p.watch.sensitivity ?? s.settings.sensitivity;
  const alertAt = 0.78;
  const checkNow = async () => {
    setTesting(true);
    setError(null);
    setTest(null);
    try {
      let r: WatchTest | null = await api.watchTest(p.id);
      // Asked of the watching computer: it answers within a few seconds.
      for (let i = 0; r && r.status === "asked" && i < 20; i++) {
        await new Promise((ok) => setTimeout(ok, 1500));
        r = await api.watchTestResult(p.id);
      }
      if (!r || r.status === "asked") throw new Error(`No answer from ${s.runner?.name ?? "the watching computer"}. Is SpoolBook running there?`);
      if (r.status === "error") throw new Error(r.message ?? "The check didn't work.");
      setTest(r);
    } catch (e) {
      setError(errText(e));
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="watch-boxbody small">
      <div className="watch-boxline">
        <span className={`watch-state st-${props.liveEntry?.needs ? "offline" : st.state || "none"}`}>{stateLabel}</span>
        {statusInfo.needsSetup && !inHub && (
          <button type="button" className="btn small-btn" onClick={() => ws.go("my-printers", `${p.id}:live`)}>
            Live status settings
          </button>
        )}
        {st.state === "starting" && !props.liveEntry?.needs && <span className="muted">picture {st.frames} of 30</span>}
        <span className="muted">Last look {ago(st.checked_at)}</span>
      </div>
      {st.checked_at && (
        <div className="watch-boxline">
          <span>
            This picture: <b>{(st.last_score ?? 0).toFixed(2)}</b> from {st.last_boxes?.length ?? 0} box{st.last_boxes?.length === 1 ? "" : "es"} · smoothed <b>{Math.max(0, st.level).toFixed(2)}</b>, alerts at {alertAt}
            {sens !== "normal" ? ` (${SENS.find((x) => x.id === sens)?.label.toLowerCase()}: ×${SENS_FACTOR[sens]})` : ""}
            {st.baseline ? ` · this camera's normal level ${st.baseline.toFixed(2)} is taken off` : ""}
          </span>
          <Sparkline values={st.recent} />
        </div>
      )}
      {st.message && !statusInfo.needsSetup && <div className="warn-text">{st.message}</div>}
      <div className="watch-boxline">
        <span className="muted">{p.watch.area ? "Watching an area of the picture." : "Watching the whole picture."}</span>
        <button className="linkish" onClick={() => setDrawing(true)}>{p.watch.area ? "Change the area" : "Set a watch area"}</button>
        <button className="btn small-btn" disabled={testing} onClick={checkNow} title="Runs the model on the camera now and shows every box it draws, near misses too">{testing ? "Checking…" : "Check now"}</button>
      </div>
      {error && <div className="warn-text">{error}</div>}
      {test?.picture && (
        <div className="watch-test">
          <BoxedPicture src={test.picture} boxes={test.boxes} area={test.area} alt="What the model saw" />
          <span className="muted">
            Score {test.score.toFixed(2)} from {test.boxes.filter((b) => b.conf > 0.08).length} box(es); {test.boxes.filter((b) => b.conf <= 0.08).length} near miss(es) shown faint.
            {test.ms ? ` ${(test.ms / 1000).toFixed(1)} s on ${test.by ?? "the watching computer"}.` : ""} One picture this high doesn't alert by itself: it takes a run of them.
          </span>
        </div>
      )}
      {drawing && <WatchAreaDialog printer={p.id} nickname={props.nickname} area={p.watch.area} onClose={() => setDrawing(false)} />}
    </div>
  );
}

/** The collapsed box's one line. */
export function WatchSummary(props: { printer: string; liveEntry?: LiveEntry }) {
  const s = useWatch();
  const p = s?.printers.find((x) => x.id === props.printer);
  if (!s?.settings.on) return <span className="muted">Off</span>;
  if (!p || p.watch.on === false) return <span className="muted">Not watched</span>;
  const statusInfo = cameraWatchStatusText(p.state.state, props.liveEntry, inHub);
  const label = props.liveEntry?.needs || (props.liveEntry && !props.liveEntry.live.online) ? statusInfo.text : (STATE_WORDS[p.state.state] ?? statusInfo.text);
  return <span className="muted">{label}</span>;
}
