// Camera watching (spec §6c, Watching for failures): the settings tab, the
// alert on a printer's monitor, the empty-plate picture and the plate check
// before a print. One computer watches; every screen reads what it found.

import { useEffect, useState, useSyncExternalStore } from "react";
import { api, inHub } from "../api";
import type { PlateCheckResult, WatchAlert, WatchBox, WatchPrinter, WatchSensitivity, WatchStatus } from "../types";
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

/** A picture with the boxes the model drew, or patches that differ, drawn over it. */
export function BoxedPicture(props: { src: string; boxes: Pick<WatchBox, "x" | "y" | "w" | "h">[]; alt: string; className?: string }) {
  return (
    <span className={`watch-pic ${props.className ?? ""}`}>
      <img src={props.src} alt={props.alt} />
      {props.boxes.map((b, i) => (
        <span key={i} className="watch-box" style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }} />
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

// ---- Settings › Camera watch ----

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
  offline: "Not answering",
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

function PrinterRow(props: { p: WatchPrinter; on: boolean; onSaved: (s: WatchStatus) => void }) {
  const { p } = props;
  const [taking, setTaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (a: { on?: boolean; sensitivity?: WatchSensitivity | null; pause_when_sure?: boolean }) => {
    setError(null);
    try {
      props.onSaved(await api.watchPrinter({ id: p.id, ...a }));
    } catch (e) {
      setError(errText(e));
    }
  };
  const watched = p.watch.on !== false;
  const st = p.state;
  return (
    <div className="watch-printer">
      <div className="watch-printer-head">
        <label className="check">
          <input type="checkbox" checked={watched} onChange={(e) => save({ on: e.target.checked })} /> <b>{p.nickname}</b>
        </label>
        {props.on && watched && (
          <span className={`watch-state st-${st.state || "none"}`}>
            {STATE_WORDS[st.state] ?? st.state}
            {st.state === "watching" && st.level > 0.05 ? ` · ${st.level.toFixed(2)}` : ""}
          </span>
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
          <span>
            Empty-plate picture ({p.plate.name}): {p.plate.has_picture ? "taken" : "none yet"}.{" "}
            <button className="linkish" onClick={() => setTaking(true)}>{p.plate.has_picture ? "Take a new one" : "Take it"}</button>
          </span>
        </div>
      )}
      {st.message && props.on && <div className="small muted">{st.message}</div>}
      {error && <div className="small warn-text">{error}</div>}
      {taking && <PlatePictureDialog printer={p.id} nickname={p.nickname} plate={p.plate.name} onClose={(saved) => { setTaking(false); if (saved) api.watchStatus().then(props.onSaved).catch(() => {}); }} />}
    </div>
  );
}

const mb = (b: number) => `${Math.round(b / 1e6)} MB`;

export default function CameraWatchSettings() {
  const s = useWatch();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    load();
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
  const r = s.runner;
  const where = s.runs_here ? "this computer" : s.settings.runs_on_name ?? (s.hub ? s.hub.name : null);
  const fresh = r && Date.now() - Date.parse(r.at) < 3 * 60_000;
  return (
    <div className="camera-watch">
      {error && <div className="notice error">{error}</div>}
      <div className="card">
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
              {!where && <span className="muted"> Turn on the Hub (Settings › Devices), or watch from this computer.</span>}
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
        <label className="check small" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={s.settings.plate_check} onChange={(e) => save({ plate_check: e.target.checked })} /> Check the plate is clear before each print started from SpoolBook (compares with an empty-plate picture of each plate; warns, never stops the print)
        </label>
      </div>
      <h2>Printers</h2>
      {s.printers.length === 0 && <div className="muted small">No printers with live status yet. Set it up in My printers › Edit › Live status.</div>}
      {s.printers.map((p) => (
        <PrinterRow key={p.id} p={p} on={s.settings.on} onSaved={setWatch} />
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
