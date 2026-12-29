import { useEffect, useMemo, useState } from "react";
import { api, inHub, onJoinedComputer } from "../api";
import type { CatalogPrinter, Companion, NetFind, NetworkSettings, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";

const KIND: Record<string, string> = {
  bambu: "Bambu Lab printer",
  elegoo: "Elegoo printer",
  moonraker: "Klipper printer (Moonraker)",
  octoprint: "OctoPrint",
  anycubic: "Anycubic printer (LAN mode)",
  creality: "Creality printer",
};

/** The catalog model a find most likely is, from what it said about itself. */
export function catalogGuess(f: NetFind, printers: CatalogPrinter[]): CatalogPrinter | undefined {
  if (f.model_code) {
    const hit = printers.find((p) => p.model_id && p.model_id.toLowerCase() === f.model_code!.toLowerCase());
    if (hit) return hit;
  }
  if (f.model) {
    const want = `${f.maker ?? ""} ${f.model}`.toLowerCase().replace(/\s+/g, " ").trim();
    const m = f.model.toLowerCase();
    return printers.find((p) => p.model.toLowerCase() === want) ?? printers.find((p) => p.model.toLowerCase().endsWith(` ${m}`));
  }
  return undefined;
}

/** True when this saved printer is the one found (same MAC or serial). */
export function isLinked(c: Companion, f: NetFind): boolean {
  const n = c.network;
  if (!n) return false;
  return (!!n.mac && n.mac === f.mac) || (!!n.serial && n.serial === f.serial);
}

export function findTitle(f: NetFind, guess?: CatalogPrinter): string {
  return f.name || guess?.model || (f.maker && f.model ? `${f.maker} ${f.model}` : "") || f.host || KIND[f.kind] || "Printer";
}

function ago(t: string): string {
  const s = (Date.now() - Date.parse(t)) / 1000;
  if (!isFinite(s)) return "";
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

function networkOf(f: NetFind) {
  return { ip: f.ip, mac: f.mac, serial: f.serial, host: f.host, name: f.name, model_code: f.model_code, last_seen: f.t };
}

/**
 * The printers seen on the network (by this computer and Familiars), and
 * linked printers following their address when DHCP moves them.
 */
export function useNetworkFinds() {
  const ws = useWorkshop();
  const [finds, setFinds] = useState<NetFind[]>([]);
  const refresh = async () => {
    if (inHub || !ws.status?.library) return;
    setFinds(await api.networkFinds().catch(() => []));
  };
  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.status?.library]);
  useEffect(() => {
    (async () => {
      for (const rec of ws.companions) {
        const f = finds.find((x) => isLinked(rec.record, x));
        const n = rec.record.network;
        if (!f || !n) continue;
        if (n.ip !== f.ip || (!!f.host && n.host !== f.host)) {
          const updated = { ...rec.record, network: { ...n, ...networkOf(f), mac: n.mac ?? f.mac, serial: n.serial ?? f.serial } } as Companion;
          const saved = await api.saveRecord("companion", updated, rec.path, rec.version).catch(() => null);
          if (saved) ws.patchRecord("companion", saved);
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finds]);
  const fresh = finds.filter((f) => !f.hidden && !ws.companions.some((c) => isLinked(c.record, f)));
  return { finds, fresh, refresh };
}

export function networkOfFind(f: NetFind) {
  return networkOf(f);
}

/** Hub Settings › Finding printers: the opt-in switch. */
export function NetworkSettingsCard() {
  const [s, setS] = useState<NetworkSettings | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api.networkSettings().then(setS).catch((e) => setError(String(e)));
  }, []);
  const save = async (n: NetworkSettings) => {
    try {
      setS(await api.networkSettingsSave(n));
    } catch (e) {
      setError(String(e));
    }
  };
  if (inHub) return null;
  if (!s) return error ? <div className="muted small">{error}</div> : null;
  return (
    <div className="card">
      <label className="check">
        <input type="checkbox" checked={s.enabled} onChange={(e) => save({ ...s, enabled: e.target.checked })} /> <b>Find printers on my network</b>
      </label>
      <div className="small muted" style={{ margin: "4px 0 8px" }}>
        Off until you turn it on. SpoolBook listens for printers that announce themselves (Bambu Lab, Elegoo, OctoPrint and Klipper hosts) and checks a few
        printer ports on your local network. Nothing leaves your network, and nothing is linked without your OK. Use it from My printers, Add printer, Find on
        my network. Familiars can look too, every 15 minutes, with their network ability on.
      </div>
      <label className="check small">
        <input type="checkbox" disabled={!s.enabled} checked={s.sweep} onChange={(e) => save({ ...s, sweep: e.target.checked })} /> Also check every address on
        the network (finds printers this computer hasn't talked to yet; takes 20 to 45 seconds)
      </label>
      {s.hidden.length > 0 && (
        <div className="small" style={{ marginTop: 6 }}>
          {s.hidden.length} hidden find{s.hidden.length === 1 ? "" : "s"}. <button className="linkish" onClick={() => save({ ...s, hidden: [] })}>Show them again</button>
        </div>
      )}
    </div>
  );
}

/**
 * Add printer › Find on my network: what was seen, with Link to a printer
 * you already have, Add as new, or Hide.
 */
export default function NetworkFinder(props: { finds: NetFind[]; refresh: () => Promise<void>; onAdd: (f: NetFind, guess?: CatalogPrinter) => void; onSettings?: () => void }) {
  const ws = useWorkshop();
  const [settings, setSettings] = useState<NetworkSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [mayChange, setMayChange] = useState(true);
  const { finds, refresh } = props;
  const printers = ws.catalog?.printers ?? [];
  useEffect(() => {
    api.networkSettings().then(setSettings).catch((e) => setError(String(e).replace(/^\w*Error: /, "")));
    onJoinedComputer().then((j) => setMayChange(!j)).catch(() => {});
  }, []);

  const save = async (s: NetworkSettings) => setSettings(await api.networkSettingsSave(s));
  const look = async () => {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const r = await api.networkScan();
      setNote(`${r.finds.length ? `Saw ${r.finds.length} printer${r.finds.length === 1 ? "" : "s"}` : "No printers answered"}; checked ${r.checked} address${r.checked === 1 ? "" : "es"} for printer ports.${r.notes.length ? " " + r.notes.join(" ") : ""}`);
      await refresh();
    } catch (e) {
      setError(String(e).replace(/^\w*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  const link = async (f: NetFind, rec: StoredRecord<Companion>) => {
    const updated = { ...rec.record, network: networkOf(f) } as Companion;
    const saved = await api.saveRecord("companion", updated, rec.path, rec.version);
    ws.patchRecord("companion", saved);
  };
  const hide = async (f: NetFind) => {
    if (!settings) return;
    await save({ ...settings, hidden: [...settings.hidden, f.key] });
    await refresh();
  };

  const linked = useMemo(() => finds.filter((f) => ws.companions.some((c) => isLinked(c.record, f))), [finds, ws.companions]);
  const fresh = finds.filter((f) => !linked.includes(f) && !f.hidden);

  if (error && !settings) return <div className="notice">{error}</div>;
  if (!settings) return null;
  if (!settings.enabled) {
    return (
      <div className="netfinds">
        <p className="small">
          SpoolBook can listen for printers that announce themselves (Bambu Lab, Elegoo, OctoPrint and Klipper hosts) and check a few printer ports on your
          local network. Nothing leaves your network, and nothing is linked without your OK. It's off until you turn it on
          {mayChange ? "; the switch lives in Hub Settings › Finding printers." : ", on the Hub's computer in Hub Settings › Finding printers."}
        </p>
        {mayChange && <button className="btn primary" onClick={() => save({ ...settings, enabled: true })}>Turn on and look</button>}
      </div>
    );
  }
  const companions = [...ws.companions].sort((a, b) => a.record.nickname.localeCompare(b.record.nickname));
  return (
    <div className="netfinds">
      <div className="netfinds-head">
        <span className="muted small">
          {finds.length ? `${fresh.length} new · ${linked.length} linked` : "Nothing seen yet"}
          {finds.length > 0 && ` · last look ${ago(finds.map((f) => f.t).sort().slice(-1)[0])}`}
          {settings.sweep ? " · checks every address" : ""}
        </span>
        <span style={{ flex: 1 }} />
        <button className="btn primary" disabled={busy} onClick={look}>{busy ? "Looking…" : "Look now"}</button>
      </div>
      {busy && <div className="muted small">Listening for printers{settings.sweep ? " and checking every address" : ""}. This takes 10 to 45 seconds.</div>}
      {note && !busy && <div className="muted small">{note}</div>}
      {error && <div className="notice">{error}</div>}
      <div className="netfinds-list">
        {fresh.map((f) => (
          <FindRow key={f.key} f={f} guess={catalogGuess(f, printers)} companions={companions} onLink={link} onAdd={props.onAdd} onHide={mayChange ? () => hide(f) : undefined} />
        ))}
        {!busy && finds.length > 0 && !fresh.length && <div className="muted small">Every printer seen is already linked or hidden.</div>}
      </div>
      {linked.length > 0 && (
        <div className="muted small" style={{ marginTop: 8 }}>
          Linked: {linked.map((f) => `${ws.companions.find((c) => isLinked(c.record, f))?.record.nickname} at ${f.ip}`).join(" · ")}
        </div>
      )}
      <div className="muted small" style={{ marginTop: 8 }}>
        Not finding one? Anycubic printers answer only in LAN mode, and some printers need “Also check every address” in Hub Settings › Finding printers{mayChange ? "" : " on the Hub's computer"}.
        {!mayChange && " The Hub looks from its own place on the network, not this computer."}
      </div>
    </div>
  );
}

function FindRow(props: {
  f: NetFind;
  guess?: CatalogPrinter;
  companions: StoredRecord<Companion>[];
  onLink: (f: NetFind, rec: StoredRecord<Companion>) => Promise<void>;
  onAdd: (f: NetFind, guess?: CatalogPrinter) => void;
  onHide?: () => void;
}) {
  const { f, guess, companions } = props;
  // Your printers of the same model first, then the same brand.
  const ranked = [...companions].sort((a, b) => score(b.record) - score(a.record));
  function score(c: Companion) {
    if (guess && c.catalog_id === guess.id) return 3;
    if (f.name && c.nickname.toLowerCase() === f.name.toLowerCase()) return 2;
    if (f.maker && c.brand.toLowerCase().startsWith(f.maker.toLowerCase().split(" ")[0])) return 1;
    return 0;
  }
  const [pick, setPick] = useState(ranked[0] && score(ranked[0].record) > 0 ? ranked[0].record.id : "");
  const [busy, setBusy] = useState(false);
  const rec = companions.find((c) => c.record.id === pick);
  return (
    <div className="netfind">
      <div className="netfind-what">
        <div>
          <b>{findTitle(f, guess)}</b>
          {guess && f.name && <span className="muted"> · {guess.model}</span>}
          {!f.sure && <span className="tag" title="Only its open ports say so. Check before linking.">likely</span>}
        </div>
        <div className="muted small">
          {f.ip}
          {f.mac && ` · MAC ${f.mac}`}
          {f.serial && ` · serial ${f.serial}`}
          {!guess && KIND[f.kind] && ` · ${KIND[f.kind]}`}
        </div>
        <div className="muted small">Seen by {f.by.join(", ")} {ago(f.t)} · {f.how.join(", ")}</div>
      </div>
      <div className="netfind-do">
        {companions.length > 0 && (
          <>
            <select value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Your printer">
              <option value="">Link to…</option>
              {companions.map((c) => <option key={c.record.id} value={c.record.id}>{c.record.nickname}</option>)}
            </select>
            <button className="btn" disabled={!rec || busy} onClick={async () => { setBusy(true); try { await props.onLink(f, rec!); } finally { setBusy(false); } }}>Link</button>
          </>
        )}
        <button className="btn" onClick={() => props.onAdd(f, guess)}>Add as new</button>
        {props.onHide && <button className="linkish small" onClick={props.onHide}>Hide</button>}
      </div>
    </div>
  );
}
