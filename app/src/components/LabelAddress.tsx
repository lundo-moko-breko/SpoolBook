import { useState } from "react";
import { api } from "../api";
import { labelAddress, saveLabelSettings } from "../labels";
import { slugify } from "../util";
import { useWorkshop } from "../workshop";
import LabelPrinter from "./LabelPrinter";

const hostOf = (url: string) => url.replace(/^https?:\/\//, "").replace(/[:/].*$/, "").toLowerCase();
const isIp = (h: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(":");

/**
 * Settings, Devices, Sharing: the address phones use for this library. It goes
 * in printed label QR codes and the pairing QR, so a change offers to reprint
 * the labels that still point at an old address (same codes, nothing to relink).
 */
export default function LabelAddress(props: { urls: string[]; port?: number; restartHub?: boolean; onError: (e: string | null) => void }) {
  const ws = useWorkshop();
  const auto = `${slugify(ws.status?.library?.name ?? "") || "spoolbook"}.local`;
  const saved = ws.labelSettings?.record.address?.trim().toLowerCase() || "";
  const current = labelAddress(ws).toLowerCase();
  const detected = [...new Set([auto, ...props.urls.map(hostOf)])].filter(Boolean);
  const [custom, setCustom] = useState(saved && !detected.includes(saved) ? saved : "");
  const [editing, setEditing] = useState(!!custom);
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState(false);

  const stale = ws.labels.filter((l) => {
    const p = l.record.printed;
    return p?.length && p[p.length - 1].address.toLowerCase() !== current;
  });
  const olds = [...new Set(stale.map((l) => l.record.printed!.at(-1)!.address.toLowerCase()))];

  const choose = async (address: string) => {
    const a = address.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase();
    if (!a || a === current) return;
    setBusy(true);
    props.onError(null);
    try {
      // The library's own name stays automatic, so renaming the library follows it.
      await saveLabelSettings(ws, { address: a === auto ? undefined : a });
      await ws.reload();
      // The Hub puts the address in its certificate, so it restarts to pick it up.
      if (props.restartHub) {
        await api.hubSetEnabled(false);
        await api.hubSetEnabled(true);
        await ws.reload();
      }
    } catch (e) {
      props.onError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const label = (h: string) =>
    h === auto ? `${h} (the library's name)` : isIp(h) ? `${h} (IP address)` : h.endsWith(".local") ? `${h} (this computer)` : `${h} (your network's DNS)`;
  const chosen = editing ? "custom" : current;

  return (
    <div className="label-address">
      <label className="field" style={{ marginBottom: 4 }}>
        Address for phones and labels
        <select
          value={detected.includes(chosen) || chosen === "custom" ? chosen : "custom"}
          disabled={busy}
          onChange={(e) => {
            if (e.target.value === "custom") {
              setEditing(true);
              setCustom(saved && !detected.includes(saved) ? saved : "");
            } else {
              setEditing(false);
              choose(e.target.value);
            }
          }}
        >
          {detected.map((h) => (
            <option key={h} value={h}>{label(h)}</option>
          ))}
          {!detected.includes(current) && !editing && <option value={current}>{current}</option>}
          <option value="custom">Another name…</option>
        </select>
        <span className="from">
          Used in the pairing QR and in every label you print. Pick a name that won't change. A name on your own DNS (like spoolbook.yourdomain.lan) can move to another computer later.
        </span>
      </label>
      {editing && (
        <span style={{ display: "flex", gap: 8, marginBottom: 6 }}>
          <input value={custom} placeholder="spoolbook.home.lan" onChange={(e) => setCustom(e.target.value)} onKeyDown={(e) => e.key === "Enter" && choose(custom)} style={{ flex: 1 }} autoCapitalize="none" spellCheck={false} />
          <button className="btn" disabled={busy || !custom.trim() || custom.trim().toLowerCase() === current} onClick={() => choose(custom)}>Use</button>
        </span>
      )}
      {isIp(current) && <div className="notice">IP addresses can change. If you use one, reserve it for this computer in your router so printed labels keep working.</div>}
      {props.port !== undefined && props.port !== 443 && (
        <div className="notice">The Hub is on port {props.port} because 443 was taken, so printed labels (which have no port) won't open it. Free port 443 on this computer to fix this.</div>
      )}
      {busy && <div className="small muted">Saving{props.restartHub ? " and restarting sharing" : ""}…</div>}
      {stale.length > 0 && (
        <div className="notice" style={{ marginTop: 8 }}>
          {stale.length === 1 ? "1 printed label points" : `${stale.length} printed labels point`} at {olds.length === 1 ? <code>{olds[0]}</code> : "an old address"}, not <code>{current}</code>.
          They keep their codes, so a reprint just goes over the old sticker.
          <div style={{ marginTop: 6 }}>
            <button className="btn" onClick={() => setPrinting(true)}>Print {stale.length === 1 ? "it" : `these ${stale.length}`} again…</button>
          </div>
        </div>
      )}
      {printing && <LabelPrinter job={{ kind: "codes", codes: stale.map((l) => l.record.id) }} onClose={() => setPrinting(false)} />}
    </div>
  );
}
