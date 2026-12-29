import { useEffect, useState } from "react";
import { api, inHub, isPreview } from "../api";
import type { HubStatus } from "../types";
import { qrSvgPath } from "../labels";
import { useWorkshop } from "../workshop";
import { HELP_LINK_TARGETS, openHelp } from "../guides";
import LabelAddress from "./LabelAddress";

/**
 * Hub Settings sharing and pairing panel:
 * - `overview`: who shares the library and the switch on this computer
 * - `paired`: pairing button/QR, paired devices list, Address, and Other addresses
 * - `all`: both together
 */
export default function HubSettings(props: { section?: "all" | "overview" | "paired"; onRestartNotice?: () => void } = {}) {
  const section = props.section ?? "all";
  const showOverview = section === "all" || section === "overview";
  const showPaired = section === "all" || section === "paired";
  const ws = useWorkshop();
  const rec = ws.hubRecord;
  const me = ws.status?.device_id;
  const elsewhere = rec?.running && rec.host_device !== me ? rec : undefined;
  const [hub, setHub] = useState<HubStatus | null>(null);
  const [pairing, setPairing] = useState<{ url: string; until: number; count: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [otherDraft, setOtherDraft] = useState("");

  useEffect(() => {
    if (isPreview || inHub) return;
    api.hubStatus().then(setHub).catch((e) => setError(String(e)));
  }, []);
  // Sharing starts in the background when the app opens: refresh until it's up.
  const starting = !!hub?.enabled && !hub.running && !hub.error;
  useEffect(() => {
    if (!starting) return;
    const t = setInterval(() => api.hubStatus().then(setHub).catch(() => {}), 1500);
    return () => clearInterval(t);
  }, [starting]);
  // Refresh while pairing, so a newly paired phone shows up.
  useEffect(() => {
    if (!pairing) return;
    const t = setInterval(() => {
      api.hubStatus().then(setHub).catch(() => {});
      if (Date.now() > pairing.until) setPairing(null);
    }, 2000);
    return () => clearInterval(t);
  }, [pairing]);

  const run = async (f: () => Promise<HubStatus | void>) => {
    setBusy(true);
    setError(null);
    try {
      const s = await f();
      if (s) setHub(s);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      api.hubStatus().then(setHub).catch(() => {});
    } finally {
      setBusy(false);
    }
  };
  const hostLine = rec?.running ? (
    <div className="hub-host">
      Shared from <b>{rec.host_name}</b>
      {rec.host_device === me && " (this computer)"}
      {rec.urls[0] && <span className="small muted"> at <code>{rec.urls[0].replace(/^https:\/\//, "")}</code></span>}
    </div>
  ) : (
    <div className="hub-host muted">Not shared yet. Sharing lets phones and tablets on your network use this library.</div>
  );

  if (inHub || isPreview)
    return (
      <div className="hub-settings">
        {hostLine}
        <div className="small muted">{inHub ? "Sharing is managed on the computer that shares the library." : "Sharing runs in the desktop app, not the browser preview."}</div>
        {isPreview && !inHub && <LabelAddress urls={rec?.urls ?? []} onError={setError} />}
        {error && <div className="notice error">{error}</div>}
      </div>
    );

  if (elsewhere)
    return (
      <div className="hub-settings">
        {hostLine}
        {elsewhere.devices.length > 0 && (
          <div className="small" style={{ marginTop: 6 }}>
            Paired: {elsewhere.devices.map((d) => d.name).join(", ")}
          </div>
        )}
        <div className="small muted" style={{ margin: "8px 0" }}>
          Pair and remove devices on {elsewhere.host_name}. Only one computer shares a library at a time.
        </div>
        <LabelAddress urls={elsewhere.urls} onError={setError} />
        <div className="small muted" style={{ marginBottom: 8 }}>{elsewhere.host_name} starts using a new address the next time it starts sharing.</div>
        {error && <div className="notice error">{error}</div>}
        <details>
          <summary className="small">That computer is gone or off for good?</summary>
          <button className="btn" style={{ marginTop: 8 }} disabled={busy} onClick={() => run(async () => { const s = await api.hubSetEnabled(true, true); await ws.reload(); return s; })}>
            Share from this computer instead
          </button>
          <div className="small muted" style={{ marginTop: 4 }}>Phones and tablets will need to pair again with this computer.</div>
        </details>
      </div>
    );


  const pair = () =>
    run(async () => {
      const p = await api.hubPairing();
      setPairing({ url: p.url, until: Date.now() + p.expires_in_s * 1000, count: hub?.devices.length ?? 0 });
    });

  return (
    <div className="hub-settings">
      {showOverview && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={!!hub?.enabled}
              disabled={busy || !hub}
              onChange={(e) => {
                const on = e.target.checked;
                run(async () => {
                  const s = await api.hubSetEnabled(on);
                  await ws.reload();
                  return s;
                });
              }}
            />
            <span>
              <b>Share this library from this computer</b>
            </span>
          </label>
          <div className="small muted" style={{ margin: "4px 0 10px 26px" }}>
            Phones and tablets on your network can then use this library. Only devices you pair can get in, and nothing listens on the network while this is off. Keep SpoolBook open on this computer while you use it. Running it in the background at startup comes later.{" "}
            <button type="button" className="linkish" onClick={() => openHelp(ws, HELP_LINK_TARGETS.phoneAndHub.slug)}>How to set this up</button>
          </div>
          {error && <div className="notice error">{error}</div>}
          {hub?.enabled && !hub.running && !error && (
            <div className={`notice ${hub.error ? "error" : ""}`}>
              {hub.error ?? (hub.stage === "keychain" ? "Waiting for the keychain. If macOS asks whether SpoolBook may use its saved key, choose Always Allow. The question can hide behind other windows, and each new build asks again." : "Starting…")}
              {hub.error && (
                <div style={{ marginTop: 6 }}>
                  <button className="btn" disabled={busy} onClick={() => run(async () => { const s = await api.hubSetEnabled(true); await ws.reload(); return s; })}>Try again</button>
                </div>
              )}
            </div>
          )}
          {hub?.running && hub.info && (
            <div className="small">
              Running at{" "}
              {hub.info.urls.map((u, i) => (
                <span key={u}>
                  {i > 0 && ", "}
                  <code>{u.replace(/^https:\/\//, "")}</code>
                </span>
              ))}
            </div>
          )}
        </>
      )}
      {!showOverview && error && <div className="notice error">{error}</div>}
      {showPaired && (
        <>
          {hub?.running && hub.info && (
            <>
              {!pairing && (
                <button className="btn primary" style={{ marginTop: showOverview ? 10 : 0, display: "block" }} disabled={busy} onClick={pair}>
                  Pair a phone, tablet or Familiar…
                </button>
              )}
              {pairing && <PairingCode url={pairing.url} urls={hub.info.urls} justPaired={hub.devices.length > pairing.count} onDone={() => setPairing(null)} />}
              <h3 style={{ marginTop: 16 }}>Paired devices</h3>
              {hub.devices.length === 0 && <div className="small muted">None yet.</div>}
              {hub.devices.map((d) => (
                <div key={d.id} className="hub-device">
                  <span>
                    <b>{d.name}</b> <span className="small muted">{d.kind === "familiar" ? "Familiar · " : d.kind === "viewer" ? "View-only screen · " : ""}paired {d.paired_at.slice(0, 10)}{d.last_seen ? `, last used ${d.last_seen.slice(0, 10)}` : ""}</span>
                  </span>
                  <button className="linkish small" disabled={busy} onClick={() => run(() => api.hubRevoke(d.id))}>Remove</button>
                </div>
              ))}
            </>
          )}
          <h3 style={{ marginTop: showOverview || hub?.running ? 16 : 0 }}>Address</h3>
          <LabelAddress urls={hub?.info?.urls ?? rec?.urls ?? []} port={hub?.running ? hub.info?.port : undefined} restartHub={!!hub?.running} onError={setError} />
          <div className="small muted" style={{ marginTop: 6 }}>
            Want to reach SpoolBook away from home over Tailscale?{" "}
            <button type="button" className="linkish" onClick={() => openHelp(ws, HELP_LINK_TARGETS.awayFromHomeTailscale.slug)}>How to set this up</button>
          </div>
          <h3 style={{ marginTop: 16 }}>Other addresses</h3>
          <div className="small muted" style={{ marginBottom: 8 }}>
            Extra names or IP addresses this Hub also answers on, like a Tailscale name or IP. Kept on this computer only; the Hub restarts with them on its certificate.
          </div>
          {(hub?.other_addresses ?? []).length === 0 ? (
            <div className="small muted" style={{ marginBottom: 8 }}>None yet.</div>
          ) : (
            (hub?.other_addresses ?? []).map((addr) => (
              <div key={addr} className="hub-device">
                <code>{addr}</code>
                <button
                  type="button"
                  className="linkish small"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const next = (hub?.other_addresses ?? []).filter((x) => x !== addr);
                      const s = await api.hubSetOtherAddresses(next);
                      await ws.reload();
                      return s;
                    })
                  }
                >
                  Remove
                </button>
              </div>
            ))
          )}
          <form
            style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}
            onSubmit={(e) => {
              e.preventDefault();
              const trimmed = otherDraft.trim();
              if (!trimmed || busy) return;
              run(async () => {
                const cur = hub?.other_addresses ?? [];
                const s = await api.hubSetOtherAddresses([...cur, trimmed]);
                setOtherDraft("");
                await ws.reload();
                return s;
              });
            }}
          >
            <input
              type="text"
              value={otherDraft}
              disabled={busy || !hub}
              onChange={(e) => setOtherDraft(e.target.value)}
              placeholder="my-mac.tailnet.ts.net or 100.64.0.10"
              style={{ flex: 1, minWidth: 220 }}
              aria-label="Other Hub address"
            />
            <button type="submit" className="btn" disabled={busy || !hub || !otherDraft.trim()}>
              Add
            </button>
          </form>
        </>
      )}
    </div>
  );
}

function PairingCode(props: { url: string; urls: string[]; justPaired: boolean; onDone: () => void }) {
  const { d, n } = qrSvgPath(props.url);
  const code = (props.url.split("#")[1] ?? "").split("&")[0];
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(props.url).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <div className="pairing">
      <svg viewBox={`-2 -2 ${n + 4} ${n + 4}`} width={200} height={200} role="img" aria-label="Pairing QR code" shapeRendering="crispEdges">
        <rect x={-2} y={-2} width={n + 4} height={n + 4} fill="#fff" />
        <path d={d} fill="#000" />
      </svg>
      <div className="small">
        <ol>
          <li>Point the phone's camera at the code and open the link.</li>
          <li>
            If the phone warns the site isn't private, choose to continue (Show Details, then visit this website). The pairing page explains how to trust the Hub so the warning goes away for good.
          </li>
          <li>Tap <b>Pair this device</b>.</li>
        </ol>
        <div className="muted">
          Or open <code>{props.urls[0].replace(/^https:\/\//, "")}</code> on the device and type the code <b className="mono">{code}</b>. Works once, for 10 minutes.
        </div>
        <div className="pair-link">
          <span className="muted">The link in the code:</span>
          <code className="path" title="The pairing link">{props.url}</code>
          <button className="btn" onClick={copy}>{copied ? "Copied" : "Copy link"}</button>
          <span className="muted">If the code won't scan, open this link on the phone. To pair a Familiar, give it this link.</span>
        </div>
        {props.justPaired && <div className="notice" style={{ marginTop: 8 }}>Paired. You can pair another device, or close this.</div>}
        <button className="btn" style={{ marginTop: 8 }} onClick={props.onDone}>Done</button>
      </div>
    </div>
  );
}
