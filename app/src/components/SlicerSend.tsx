import { useEffect, useState } from "react";
import { api } from "../api";
import { HELP_LINK_TARGETS, openHelp } from "../guides";
import type { SyncLane } from "../types";
import { useWorkshop } from "../workshop";

/**
 * "Send from your slicer": the values to paste into a slicer's printer
 * connection (OctoPrint type), so the slicer's Print button sends the file
 * here and its Device tab shows this printer's SpoolBook page. SpoolBook
 * never edits slicer printer presets: these are copied by hand.
 */
export default function SlicerSend(props: { id: string; nickname: string; onOpenHelp?: (slug: string) => void }) {
  const ws = useWorkshop();
  const [urls, setUrls] = useState<string[] | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [which, setWhich] = useState(0);

  useEffect(() => {
    api.hubSlicerUrls(props.id).then(setUrls).catch(() => setUrls([]));
  }, [props.id]);

  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.hubSlicerKey(props.id, `Slicer → ${props.nickname}`);
      setKey(r.key);
      setUrls(r.urls);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied((c) => (c === label ? null : c)), 1500);
    } catch {
      setError("Couldn't copy. Select the text and copy it by hand.");
    }
  };

  const host = urls?.[which] ?? urls?.[0];
  const row = (label: string, value: string, hint?: string) => (
    <div className="slicer-send-row">
      <span className="slicer-send-label">{label}</span>
      <code className="slicer-send-value">{value}</code>
      <button className="btn small-btn" onClick={() => copy(label, value)}>{copied === label ? "Copied" : "Copy"}</button>
      {hint && <span className="from">{hint}</span>}
    </div>
  );

  return (
    <div className="slicer-send">
      <div className="field">Send from your slicer</div>
      <div className="muted small">
        OrcaSlicer and its relatives can send straight to SpoolBook. You check the slots and options in the slicer's Device tab, and it shows this printer's monitor while it prints.
        The Hub has to be on (Hub Settings › Overview); any computer that can reach it can send, with or without SpoolBook.{" "}
        <button type="button" className="linkish" onClick={() => (props.onOpenHelp ?? ((slug: string) => openHelp(ws, slug)))(HELP_LINK_TARGETS.printFromOrcaslicer.slug)}>How to set this up</button>
      </div>
      {urls && urls.length === 0 && !key && <div className="notice small">Turn the Hub on first (Hub Settings › Overview). Slicers send through it.</div>}
      {urls && urls.length > 0 && (
        <>
          {urls.length > 1 && (
            <label className="field" style={{ maxWidth: 420 }}>
              The slicer runs on
              <select value={which} onChange={(e) => setWhich(Number(e.target.value))}>
                {urls.map((u, i) => (
                  <option key={u} value={i}>{i === 0 ? "This computer" : `Another computer: ${u.replace(/^http:\/\//, "").replace(/\/p\/.*$/, "")}`}</option>
                ))}
              </select>
            </label>
          )}
          {host && row("Host", host)}
          {key ? (
            <>
              {row("API key", key, "Shown once. Making a new key stops the old one.")}
              {host && row("Device UI", `${host}/ui#k=${key}`)}
            </>
          ) : (
            <div className="row" style={{ gap: 8, alignItems: "center", margin: "6px 0" }}>
              <button className="btn" disabled={busy} onClick={make}>{busy ? "Making…" : "Make a slicer key"}</button>
              <span className="small muted">A key for this printer only. It also goes in the Device UI address.</span>
            </div>
          )}
          <details className="small">
            <summary>Where these go in OrcaSlicer</summary>
            <ol className="slicer-send-steps">
              <li>Pick this printer's preset, then click the Wi-Fi icon next to it (Connection).</li>
              <li>Host type: <b>OctoPrint</b>. Paste <b>Host</b> into "Hostname, IP or URL" and the <b>API key</b> into "API Key / Password".</li>
              <li>Paste <b>Device UI</b> into "Device UI". Press <b>Test</b>, then OK.</li>
              <li>After slicing, press <b>Print</b> (or Send). The Device tab shows the Start print card; press Start and it becomes the monitor.</li>
            </ol>
            <span className="muted">
              Bambu Lab printers: OrcaSlicer hides the Wi-Fi icon until you allow it. In the printer settings (Advanced view on), Basic information, tick <b>Use 3rd-party print host</b>, save the preset, then follow the steps above.
              OrcaSlicer then uses this page in the Device tab instead of Bambu's. Bambu Studio has no such setting: use a watch folder (below), or Print a file… on the monitor.
            </span>
          </details>
          <details className="small">
            <summary>Filament Sync from SpoolBook (OrcaSlicer 2.5 and later)</summary>
            <ol className="slicer-send-steps">
              <li>Do the steps above first.</li>
              <li>In this printer's settings (Advanced view on), Basic information, set <b>Printer Agent</b> to <b>Moonraker</b> and save the preset.</li>
              <li>Press the Sync button next to Filaments on the Prepare tab. Each slot gets the filament loaded in it here in SpoolBook, in its color, with the maker's preset for that filament (or the generic one for its type).</li>
            </ol>
            <span className="muted">
              With this agent, Print sends the file the way Klipper printers take it; SpoolBook still holds it for the Start print card. SpoolBook never changes the printer preset: you set the agent yourself, and can set it back.
            </span>
            <SyncPreview id={props.id} />
          </details>
        </>
      )}
      {error && <div className="notice error small">{error}</div>}
    </div>
  );
}

/**
 * A folder on this computer for this printer: a sliced file saved or exported
 * into it joins the printer's queue (then moves into its "Added" folder).
 */
/** What Sync will send: each slot, the preset it names and why. */
function SyncPreview(props: { id: string }) {
  const [lanes, setLanes] = useState<SyncLane[] | null>(null);
  const [error, setError] = useState("");
  const load = () => {
    setError("");
    api
      .printerLanes(props.id)
      .then((v) => setLanes(Object.values(v).sort((a, b) => Number(a.lane) - Number(b.lane))))
      .catch((e) => setError(String(e)));
  };
  return (
    <div className="sync-preview-box">
      <button className="btn small-btn" onClick={load}>{lanes ? "Check again" : "What Sync will send"}</button>
      {error && <div className="notice error small">{error}</div>}
      {lanes && (
        <table className="sync-preview small">
          <thead>
            <tr><th>Slot</th><th>Filament</th><th>OrcaSlicer preset</th></tr>
          </thead>
          <tbody>
            {lanes.map((l) => (
              <tr key={l.lane}>
                <td>{Number(l.lane) + 1}</td>
                <td>{l.material ? <><span className="swatch" style={{ background: l.color ?? "transparent" }} />{l.filament_name ?? l.material}</> : <span className="muted">Empty</span>}</td>
                <td>{l.material ? (l.preset ? <>{l.preset}<div className="muted">{l.why}</div></> : <span className="muted">None found: OrcaSlicer picks by type ({l.material})</span>) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function WatchFolder(props: { id: string }) {
  const [folder, setFolder] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.watchFolder(props.id).then(setFolder).catch(() => setFolder(null));
  }, [props.id]);
  const set = async (path: string | null) => {
    setError(null);
    try {
      await api.setWatchFolder(props.id, path);
      setFolder(path);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };
  if (folder === undefined) return null;
  return (
    <div className="slicer-send">
      <div className="field">Watch folder</div>
      <div className="muted small">
        Export or save a sliced file (.gcode or .gcode.3mf) into this folder and it joins this printer's queue, then moves into the folder's "Added" folder. Works with Bambu Studio and any slicer, and with a shared folder on your network. Nothing starts until you press Start.
      </div>
      <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {folder ? <code className="slicer-send-value">{folder}</code> : <span className="small muted">None</span>}
        <button className="btn small-btn" onClick={async () => { const p = await api.pickWatchFolder("Choose this printer's watch folder"); if (p) set(p); }}>{folder ? "Change…" : "Choose a folder…"}</button>
        {folder && <button className="btn small-btn" onClick={() => set(null)}>Stop watching</button>}
      </div>
      {error && <div className="notice error small">{error}</div>}
    </div>
  );
}
