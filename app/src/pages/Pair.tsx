import { useEffect, useState } from "react";
import { api } from "../api";
import { native } from "../native";

/** A phone or tablet's first visit to a Hub: pair it with the code from the computer's QR. */
export default function PairPage(props: { onPaired: () => void; message?: string }) {
  const fromLink = typeof location !== "undefined" ? location.hash.replace(/^#/, "").split("&")[0] : "";
  const [code, setCode] = useState(fromLink);
  const [name, setName] = useState(guessName());
  const [hub, setHub] = useState<{ name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  useEffect(() => {
    api.hubInfo().then(setHub).catch(() => setHub(null));
  }, []);

  const pair = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.pair(code, name);
      history.replaceState(null, "", "/");
      props.onPaired();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      setBusy(false);
    }
  };

  return (
    <div className="pair-page">
      <img src="/emblem.png" alt="" width={72} height={72} />
      <h1>SpoolBook Hub</h1>
      {hub && <div className="muted">Library: <b>{hub.name}</b></div>}
      {props.message && <div className="notice">{props.message}</div>}
      {fromLink ? (
        <p>Pair this device so it can use your library. You only do this once.</p>
      ) : (
        <p>
          To use this Hub, pair this device first. On the computer that shares the library, open <b>Settings</b>, then the <b>Devices</b> tab, and choose <b>Pair a phone, tablet or Familiar</b>. Scan the QR code it shows, or type its code here.
        </p>
      )}
      <label className="field">
        Pairing code
        <input value={code} onChange={(e) => setCode(e.target.value.trim().toLowerCase())} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
      </label>
      <label className="field">
        Name for this device
        <input value={name} onChange={(e) => setName(e.target.value)} />
        <span className="from">Shown on the computer, so you can remove it later.</span>
      </label>
      {error && <div className="notice error">{error}</div>}
      <button className="btn primary big" disabled={busy || !code || !name.trim()} onClick={pair}>
        {busy ? "Pairing…" : "Pair this device"}
      </button>

      {!native() && <details className="pair-trust">
        <summary>Stop the "not private" warning, and let the camera scan</summary>
        <p className="small">The Hub uses its own certificate. Trust it once on this device:</p>
        {iOS ? (
          <ol className="small">
            <li>
              Tap <a href="/spoolbook-ca.mobileconfig">Download the SpoolBook profile</a> and choose Allow.
            </li>
            <li>Open the Settings app, tap <b>Profile Downloaded</b> near the top, then <b>Install</b>.</li>
            <li>
              Go to Settings, General, About, <b>Certificate Trust Settings</b>, and turn on full trust for <b>SpoolBook Hub</b>.
            </li>
            <li>Come back here and reload.</li>
          </ol>
        ) : (
          <ol className="small">
            <li>
              Tap <a href="/spoolbook-ca.crt">Download the SpoolBook certificate</a>.
            </li>
            <li>Open Settings, search for <b>CA certificate</b>, choose Install anyway, and pick the file you downloaded.</li>
            <li>Come back here and reload.</li>
          </ol>
        )}
      </details>}
    </div>
  );
}

function guessName(): string {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) return "iPad";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? "Android phone" : "Android tablet";
  return "Browser";
}
