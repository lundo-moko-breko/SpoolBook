import { useState } from "react";
import { api, inHub } from "../api";
import type { FinishedRule, StashSettings } from "../types";
import { finishedRule } from "../finishedRule.pure";
import { useWorkshop } from "../workshop";
import { OVERLAY_ITEMS, OVERLAY_PRESETS, saveOverlayPrefs, useOverlayPrefs, type OverlayStyle } from "../overlay";
import { saveDeviceWorkflow, useDeviceWorkflow, type LibraryWorkflow, type WeighMode } from "../workflow";
import { LevelMoverSection } from "./LevelChooser";

const WEIGH: { id: WeighMode; label: string; text: string }[] = [
  { id: "off", label: "Off", text: "No weighing anywhere. Weigh buttons and steps are hidden." },
  { id: "manual", label: "When I want", text: "A Weigh button on each spool; never asked." },
  { id: "ends", label: "Start and end", text: "Asked when a spool is opened and when it's used up." },
  { id: "every", label: "Every change", text: "Also asked when a spool comes out of a printer or is put away." },
];

/** Hub Settings › What to track: shared library tracking options and level chooser. */
export function HubTrackingSettings() {
  const ws = useWorkshop();
  const wf = ws.workflow;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (patch: Partial<LibraryWorkflow>) => {
    setBusy(true);
    setError(null);
    try {
      const s = ws.stashSettings;
      const record: StashSettings = { ...(s?.record ?? {}), id: "stash", workflow: { ...wf, ...patch } };
      delete record.weigh_steps;
      delete record.low_pct;
      const saved = await api.saveRecord("setting", record, s?.path, s?.version);
      ws.patchRecord("setting", saved);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  const toggle = (key: keyof LibraryWorkflow, label: string, text: string) => (
    <label className="check wf-check">
      <input type="checkbox" checked={!!wf[key]} disabled={busy} onChange={(e) => save({ [key]: e.target.checked })} />
      <span>
        <b>{label}</b>
        <span className="small muted">{text}</span>
      </span>
    </label>
  );

  return (
    <div className="workflow">
      {error && <div className="notice error">{error}</div>}
      <section className="wf-section">
        <h3>Start from</h3>
        <div className="small muted">Pick how much this library tracks, preview what turns on or off, and apply at once; change anything below after.</div>
        <LevelMoverSection compact />
      </section>

      <section className="wf-section">
        <h3>What this library tracks <span className="scope-badge library">Whole library</span></h3>
        <div className="small muted">Every computer and phone using this library follows these. Turning one off hides it; nothing already saved is deleted.</div>
        {!ws.colorsOnly && (
          <>
            <div className="wf-group">
              <b>Weighing</b>
              <div className="wf-radios">
                {WEIGH.map((x) => (
                  <label key={x.id} className="check wf-check">
                    <input type="radio" name="weigh" checked={wf.weigh === x.id} disabled={busy} onChange={() => save({ weigh: x.id })} />
                    <span>
                      <b>{x.label}</b>
                      <span className="small muted">{x.text}</span>
                    </span>
                  </label>
                ))}
              </div>
              {wf.weigh !== "off" && toggle("weigh_empty", "Weigh the empty spool when one is used up", "Makes \"grams left\" right for the next spools of that kind.")}
              <label className="field wf-num">
                Running low at (% of a full spool)
                <input
                  key={wf.low_pct}
                  type="number"
                  min={1}
                  max={90}
                  inputMode="numeric"
                  defaultValue={String(wf.low_pct)}
                  disabled={busy}
                  onBlur={(e) => {
                    const v = Math.round(Number(e.target.value));
                    if (v >= 1 && v <= 90 && v !== wf.low_pct) save({ low_pct: v });
                  }}
                />
                <span className="small muted">Scan suggests Used up instead of Unload at or under this.</span>
              </label>
            </div>
            <div className="wf-group">
              <b>Labels and tags</b>
              {toggle("qr", "QR labels", "Print and scan SpoolBook's QR stickers.")}
              {toggle("nfc", "NFC chips", "Link and write chips (maker chips, OpenSpool and others).")}
            </div>
            <div className="wf-group">
              <b>Spool care</b>
              {toggle("opened", "Sealed and opened", "Track when each spool was opened.")}
              {toggle("drying", "Drying", "Mark spools dried, and get a nudge when one has been out too long for its material.")}
              {toggle("desiccant", "Desiccant", "Reminders to change desiccant in dry boxes and filament units.")}
            </div>
          </>
        )}
        {ws.colorsOnly && <div className="small">You keep just brands and colors (Hub Settings › Library), so there are no spools to weigh, label or dry.</div>}
      </section>
    </div>
  );
}

/** Device Settings › Scanning and labels: per-device scan behavior and label templates. */
export function DeviceScanningSettings() {
  const dev = useDeviceWorkflow();
  return (
    <section className="wf-section">
      <h3>This {inHub ? "device" : "computer"} <span className="scope-badge computer">Only here</span></h3>
      <div className="small muted">A phone, a laptop and a scan station in the garage can each work their own way.</div>
      <label className="check wf-check">
        <input type="checkbox" checked={dev.smart} onChange={(e) => saveDeviceWorkflow({ smart: e.target.checked })} />
        <span>
          <b>Suggest the next step after a scan</b>
          <span className="small muted">Two big buttons for the likeliest actions, More options for the rest. Off: just show what was scanned.</span>
        </span>
      </label>
      <label className="field wf-num">
        A place scanned just before a spool counts as where it goes for
        <select value={dev.chain_s} onChange={(e) => saveDeviceWorkflow({ chain_s: Number(e.target.value) })}>
          <option value={0}>Off</option>
          <option value={30}>30 seconds</option>
          <option value={60}>1 minute</option>
          <option value={180}>3 minutes</option>
          <option value={600}>10 minutes</option>
        </select>
      </label>
      <label className="check wf-check">
        <input type="checkbox" checked={dev.unfit_templates} onChange={(e) => saveDeviceWorkflow({ unfit_templates: e.target.checked })} />
        <span>
          <b>List label templates that don't fit the sheet</b>
          <span className="small muted">Greyed out, with why, at the end of the template list.</span>
        </span>
      </label>
      <label className="check wf-check">
        <input type="checkbox" checked={dev.sound} onChange={(e) => saveDeviceWorkflow({ sound: e.target.checked })} />
        <span>
          <b>Beep when something is scanned</b>
          <span className="small muted">Off mutes it. The phone still buzzes.</span>
        </span>
      </label>
      <label className="check wf-check">
        <input type="checkbox" checked={dev.trusted} onChange={(e) => saveDeviceWorkflow({ trusted: e.target.checked })} />
        <span>
          <b>Trusted scan</b>
          <span className="small muted">Go straight on after a read. Off (the default): the camera freezes and shows what it read, with Next and Scan again.</span>
        </span>
      </label>
      <label className="field wf-num">
        On a phone, open on
        <select value={dev.start} onChange={(e) => saveDeviceWorkflow({ start: e.target.value as "home" | "scan" })}>
          <option value="home">Home</option>
          <option value="scan">Scan</option>
        </select>
      </label>
    </section>
  );
}

/** Legacy composite export. */
export default function WorkflowSettings() {
  return (
    <div className="workflow">
      <HubTrackingSettings />
      <DeviceScanningSettings />
      <CameraOverlaySettings />
    </div>
  );
}

/** Device Settings › Camera view: what the status overlay on printer cameras shows, on this device. */
export function CameraOverlaySettings() {
  const o = useOverlayPrefs();
  const style = (key: "wall" | "camera", label: string) => (
    <label className="field wf-num">
      {label}
      <select value={o[key]} onChange={(e) => saveOverlayPrefs({ [key]: e.target.value as OverlayStyle })}>
        <option value="full">Full</option>
        <option value="minimal">Minimal (name, status, progress)</option>
        <option value="off">Off</option>
      </select>
    </label>
  );
  return (
    <section className="wf-section">
      <h3>Camera overlay <span className="scope-badge computer">Only here</span></h3>
      <div className="small muted">The printer and print status shown over camera pictures in All cameras and the full-screen camera. Each tile also has its own Full / Minimal / Off button.</div>
      <div className="wf-presets">
        {OVERLAY_PRESETS.map((p) => (
          <button key={p.id} className="btn small-btn" onClick={() => saveOverlayPrefs({ ...p.set, tiles: {} })}>{p.label}</button>
        ))}
      </div>
      {style("wall", "All cameras tiles")}
      {style("camera", "Full-screen camera")}
      <div className="wf-group">
        <b>Full shows</b>
        {OVERLAY_ITEMS.map((it) => (
          <label key={it.id} className="check wf-check">
            <input type="checkbox" checked={o.items[it.id]} onChange={(e) => saveOverlayPrefs({ items: { ...o.items, [it.id]: e.target.checked } })} />
            <span>
              <b>{it.label}</b>
              <span className="small muted">{it.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <label className="field wf-num">
        Place it
        <select value={o.position} onChange={(e) => saveOverlayPrefs({ position: e.target.value as "edges" | "bottom" })}>
          <option value="edges">Name on top, details at the bottom</option>
          <option value="bottom">All at the bottom</option>
        </select>
      </label>
      <label className="field wf-num">
        Text size
        <select value={o.size} onChange={(e) => saveOverlayPrefs({ size: e.target.value as "small" | "normal" | "large" })}>
          <option value="small">Small</option>
          <option value="normal">Normal</option>
          <option value="large">Large (a wall screen across the room)</option>
        </select>
      </label>
      <label className="field wf-num">
        Background
        <input type="range" min={20} max={90} step={5} value={o.opacity} onChange={(e) => saveOverlayPrefs({ opacity: Number(e.target.value) })} aria-label="Overlay background darkness" />
        <span className="small muted">{o.opacity}% dark</span>
      </label>
      <label className="check wf-check">
        <input type="checkbox" checked={o.autohide} onChange={(e) => saveOverlayPrefs({ autohide: e.target.checked })} />
        <span>
          <b>Hide until pointed at</b>
          <span className="small muted">Shows when the pointer is over the picture. On a phone, tap the picture.</span>
        </span>
      </label>
    </section>
  );
}

/** Hub Settings › Plates and pictures: when a finished print goes back to Idle, for every device. */
export function FinishedRuleSettings() {
  const ws = useWorkshop();
  const f = finishedRule(ws.stashSettings?.record);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (patch: Partial<FinishedRule>) => {
    setBusy(true);
    setError(null);
    try {
      const s = ws.stashSettings;
      const record: StashSettings = { ...(s?.record ?? {}), id: "stash", finished: { ...f, ...patch } };
      ws.patchRecord("setting", await api.saveRecord("setting", record, s?.path, s?.version));
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="wf-section">
      <h3>After a print ends <span className="scope-badge library">Whole library</span></h3>
      <div className="small muted">When a printer goes from Finished or Cancelled back to Idle, on every computer and phone. <b>Bed cleared</b> on the printer's page does it right away.</div>
      {error && <div className="notice error">{error}</div>}
      <label className="field wf-num">
        Back to Idle
        <select className="wide" value={f.rule} disabled={busy} onChange={(e) => save({ rule: e.target.value as FinishedRule["rule"] })}>
          <option value="picture">When the camera sees an empty plate</option>
          <option value="time">After a set time</option>
          <option value="either">Whichever comes first</option>
        </select>
        {f.rule !== "time" && <span className="small muted">Needs the empty-plate check. Printers without it use the time below.</span>}
      </label>
      <label className="field wf-num">
        {f.rule === "picture" ? "Time for printers without the plate check" : "Time"}
        <select value={f.minutes} disabled={busy} onChange={(e) => save({ minutes: Number(e.target.value) })}>
          {FINISHED_MINUTES.some((m) => m.value === f.minutes) ? null : <option value={f.minutes}>{f.minutes} minutes</option>}
          {FINISHED_MINUTES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
        <span className="small muted">Time alone never counts as an empty plate: a print from your slicer still waits for you.</span>
      </label>
    </section>
  );
}

const FINISHED_MINUTES = [
  { value: 10, label: "10 minutes" },
  { value: 30, label: "30 minutes" },
  { value: 60, label: "1 hour" },
  { value: 240, label: "4 hours" },
  { value: 0, label: "Until the next print" },
];
