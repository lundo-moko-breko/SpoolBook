import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { showWhen } from "../time";
import type { FamiliarReport, HomebridgeStatus, Place, SensorNow, SensorReading, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";

// ---- readings, shared by every card on screen ----

let cache: { at: number; list: SensorReading[] } | null = null;
let loading: Promise<SensorReading[]> | null = null;
const listeners = new Set<(r: SensorReading[]) => void>();

function load(force = false): Promise<SensorReading[]> {
  if (!force && cache && Date.now() - cache.at < 2 * 60_000) return Promise.resolve(cache.list);
  loading ??= api
    .sensorReadings(7)
    .then((list) => {
      cache = { at: Date.now(), list };
      listeners.forEach((f) => f(list));
      return list;
    })
    .catch(() => cache?.list ?? [])
    .finally(() => (loading = null));
  return loading;
}

/** The last week of readings for one sensor, oldest first, refreshed every few minutes. */
export function useReadings(id?: string): SensorReading[] {
  const [all, setAll] = useState<SensorReading[]>(cache?.list ?? []);
  useEffect(() => {
    if (!id) return;
    listeners.add(setAll);
    load().then(setAll);
    const t = setInterval(() => load(), 5 * 60_000);
    return () => {
      listeners.delete(setAll);
      clearInterval(t);
    };
  }, [id]);
  return useMemo(() => (id ? all.filter((r) => r.id === id) : []), [all, id]);
}

/** °F where people use it, else °C. */
const fahrenheit = () => (navigator.language || "").toLowerCase() === "en-us";
export const temp = (c?: number) => (c === undefined ? "" : fahrenheit() ? `${Math.round(c * 1.8 + 32)}°F` : `${c.toFixed(1)}°C`);
const rh = (x?: number) => (x === undefined ? "" : `${Math.round(x)}%`);

/** "41% · 65°F", for a location's box. */
export function SensorLine(props: { p: Place }) {
  const list = useReadings(props.p.sensor?.id);
  const last = list[list.length - 1];
  if (!props.p.sensor || !last) return null;
  return <span className="sensor-line" title={`${props.p.sensor.name}, ${showWhen(last.t)}`}>💧 {[rh(last.rh), temp(last.c)].filter(Boolean).join(" · ")}</span>;
}

/** A location's sensor: now, and humidity over the last week. */
export function SensorCard(props: { p: Place }) {
  const s = props.p.sensor;
  const list = useReadings(s?.id);
  if (!s) return null;
  const last = list[list.length - 1];
  const stale = last && Date.now() - Date.parse(last.t) > 60 * 60_000;
  return (
    <div className="sensor-card">
      <div className="sensor-head">
        <b>{s.name}</b>
        <span className="small muted">{s.source === "familiar" ? (s.id.startsWith("apple-home:") ? "Apple Home" : "Familiar") : "Homebridge"}{last ? ` · ${showWhen(last.t)}` : ""}</span>
      </div>
      {last ? (
        <>
          <div className="sensor-now">
            {last.rh !== undefined && <span><b>{rh(last.rh)}</b> <span className="small muted">humidity</span></span>}
            {last.c !== undefined && <span><b>{temp(last.c)}</b> <span className="small muted">temperature</span></span>}
          </div>
          {stale && <div className="small muted">No new reading for over an hour. Is the computer running the Hub on, and Homebridge reachable?</div>}
          <Spark list={list} />
        </>
      ) : (
        <div className="small muted">No readings yet. The computer running the Hub checks every few minutes.</div>
      )}
    </div>
  );
}

/** Humidity over the week, one line, with the value under your finger or pointer. */
function Spark(props: { list: SensorReading[] }) {
  const pts = props.list.filter((r) => r.rh !== undefined);
  const [hover, setHover] = useState<number | null>(null);
  if (pts.length < 2) return null;
  const W = 300, H = 56, pad = 4;
  const t0 = Date.parse(pts[0].t), t1 = Date.parse(pts[pts.length - 1].t) || t0 + 1;
  const vals = pts.map((p) => p.rh!);
  const lo = Math.max(0, Math.floor(Math.min(...vals) - 2)), hi = Math.min(100, Math.ceil(Math.max(...vals) + 2));
  const x = (t: string) => pad + ((Date.parse(t) - t0) / Math.max(1, t1 - t0)) * (W - 2 * pad);
  const y = (v: number) => H - pad - ((v - lo) / Math.max(1, hi - lo)) * (H - 2 * pad);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.rh!).toFixed(1)}`).join("");
  const h = hover !== null ? pts[hover] : null;
  const pick = (clientX: number, el: SVGSVGElement) => {
    const r = el.getBoundingClientRect();
    const tx = t0 + ((clientX - r.left) / r.width) * (t1 - t0);
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(Date.parse(pts[i].t) - tx) < Math.abs(Date.parse(pts[best].t) - tx)) best = i;
    setHover(best);
  };
  return (
    <div className="spark">
      <div className="spark-label small muted">
        {h ? <>{showWhen(h.t)}: <b className="spark-value">{rh(h.rh)}</b>{h.c !== undefined ? ` · ${temp(h.c)}` : ""}</> : <>Humidity, last {Math.max(1, Math.round((t1 - t0) / 86_400_000))} days · {lo}–{hi}%</>}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Humidity from ${rh(vals[0])} to ${rh(vals[vals.length - 1])}`}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget)}
        onPointerDown={(e) => pick(e.clientX, e.currentTarget)}
        onPointerLeave={() => setHover(null)}
      >
        <line x1={pad} x2={W - pad} y1={H - pad} y2={H - pad} className="spark-base" />
        <path d={d} className="spark-line" vectorEffect="non-scaling-stroke" />
        {h && (
          <>
            <line x1={x(h.t)} x2={x(h.t)} y1={pad} y2={H - pad} className="spark-cross" vectorEffect="non-scaling-stroke" />
          </>
        )}
      </svg>
      {/* The dot sits outside the stretched drawing so it stays round. */}
      {h && <span className="spark-dot" style={{ left: `${(x(h.t) / W) * 100}%`, top: `${(y(h.rh!) / H) * 56}px` }} />}
    </div>
  );
}

// ---- Settings: Homebridge ----

/**
 * Homebridge: its address and a login (kept in this computer's keychain),
 * then each temperature and humidity sensor matched to a location.
 */
export function HomebridgeSettings(props: { onSensors?: () => void }) {
  const [st, setSt] = useState<HomebridgeStatus | null>(null);
  const [url, setUrl] = useState("");
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [every, setEvery] = useState("5");
  const [sensors, setSensors] = useState<SensorNow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);

  useEffect(() => {
    api.homebridgeStatus().then((s) => {
      setSt(s);
      if (s.settings) {
        setUrl(s.settings.url);
        setEvery(String(s.settings.every_min));
      }
      if (s.settings?.enabled && (s.login_here || !s.settings.has_login)) api.sensorList().then(setSensors).catch((e) => setMsg({ ok: false, text: String(e).replace(/^Error: /, "") }));
    }).catch(() => setSt({ settings: null, login_here: false }));
    api.sensorError().then(setLastError).catch(() => {});
  }, []);

  const connect = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const list = await api.homebridgeConnect(url, user, pass, Number(every) || 5);
      setSensors(list);
      setPass("");
      setMsg({ ok: true, text: `Connected · ${list.length} temperature or humidity sensor${list.length === 1 ? "" : "s"} found.` });
      setSt(await api.homebridgeStatus());
    } catch (e) {
      setMsg({ ok: false, text: String(e).replace(/^Error: /, "") });
    } finally {
      setBusy(false);
    }
  };
  const off = async () => {
    setBusy(true);
    try {
      await api.homebridgeDisconnect();
      setSensors(null);
      setMsg({ ok: true, text: "Homebridge is off, and this computer forgot its login." });
      setSt(await api.homebridgeStatus());
    } finally {
      setBusy(false);
    }
  };

  const on = !!st?.settings?.enabled;
  return (
    <div className="hb-settings">
      <div className="small muted" style={{ marginBottom: 8 }}>
        Reads temperature and humidity sensors from Homebridge, including ones it brings in from other systems (a Meross hub, Alexa-only devices), so each location can show its humidity. The computer running the Hub checks every few minutes. Homebridge only shares sensors in its insecure mode (Homebridge Settings, Insecure Mode).
      </div>
      <div className="form-grid">
        <label className="field">
          Address
          <input value={url} placeholder="http://homebridge.local:8581" autoCapitalize="off" spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label className="field">
          Username
          <input value={user} placeholder={st?.settings?.has_login ? "Saved on this computer" : "e.g. spoolbook"} autoCapitalize="off" autoComplete="off" onChange={(e) => setUser(e.target.value)} />
        </label>
        <label className="field">
          Password
          <input type="password" value={pass} autoComplete="new-password" placeholder={st?.login_here ? "Kept in this computer's keychain" : ""} onChange={(e) => setPass(e.target.value)} />
        </label>
        <label className="field">
          Check every (minutes)
          <input type="number" min={1} max={240} value={every} onChange={(e) => setEvery(e.target.value)} />
        </label>
      </div>
      <div className="small muted">Make a Homebridge user just for SpoolBook. The password stays in this computer's keychain, never in your library.</div>
      <div className="actions">
        <button className="btn primary" disabled={busy || !url.trim()} onClick={connect}>{on ? "Test and save" : "Connect"}</button>
        {on && <button className="btn" disabled={busy} onClick={off}>Turn off</button>}
      </div>
      {msg && <div className={`notice ${msg.ok ? "" : "error"}`}>{msg.text}</div>}
      {on && lastError && !msg && <div className="notice error">Last check: {lastError}</div>}
      {on && st?.settings?.has_login && !st.login_here && (
        <div className="notice">The login was saved on another computer. Type it here too if this computer runs the Hub.</div>
      )}
      {sensors && on && (
        <div className="small" style={{ marginTop: 8 }}>
          {sensors.length ? `${sensors.length} temperature or humidity sensor${sensors.length === 1 ? "" : "s"} found.` : "Homebridge has no temperature or humidity sensors."}{" "}
          {sensors.length > 0 && props.onSensors && <button className="linkish" onClick={props.onSensors}>Link them to locations under Sensors</button>}
        </div>
      )}
    </div>
  );
}

/** Sensors with a location picker each. Linking puts the sensor on one location (and takes it off any other). */
export function SensorRows(props: { sensors: SensorNow[]; source: "homebridge" | "familiar"; onError: (text: string) => void }) {
  const ws = useWorkshop();
  const [busy, setBusy] = useState(false);
  const where = (id: string) => ws.places.find((p: StoredRecord<Place>) => p.record.sensor?.id === id)?.record.id ?? "";
  const link = async (s: SensorNow, placeId: string) => {
    setBusy(true);
    try {
      for (const p of ws.places) {
        const has = p.record.sensor?.id === s.id;
        if (has && p.record.id !== placeId) {
          const r = { ...p.record };
          delete r.sensor;
          const saved = await api.saveRecord("place", r, p.path, p.version);
          ws.patchRecord("place", { path: saved.path, version: saved.version, record: r });
        }
      }
      const to = ws.places.find((p) => p.record.id === placeId);
      if (to) {
        const updated = { ...to.record, sensor: { source: props.source, id: s.id, name: s.name } } as Place;
        const saved = await api.saveRecord("place", updated, to.path, to.version);
        ws.patchRecord("place", { path: saved.path, version: saved.version, record: updated });
      }
    } catch (e) {
      props.onError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {props.sensors.map((s) => (
        <div key={s.id} className="hb-sensor">
          <div className="flow-card-text">
            <b>{s.name}</b>
            <span className="small muted">
              {[s.maker, s.model].filter(Boolean).join(" ")}
              {s.humidity_pct !== undefined ? ` · ${rh(s.humidity_pct)}` : ""}
              {s.temperature_c !== undefined ? ` · ${temp(s.temperature_c)}` : ""}
              {s.battery_low ? " · battery low" : ""}
            </span>
          </div>
          <select value={where(s.id)} disabled={busy} onChange={(e) => link(s, e.target.value)} aria-label={`Location for ${s.name}`}>
            <option value="">Not linked</option>
            {ws.places.map((p) => <option key={p.record.id} value={p.record.id}>{p.record.name}</option>)}
          </select>
        </div>
      ))}
    </>
  );
}

// ---- Settings: Familiars and every sensor ----

const MODULE_NAMES: Record<string, string> = { "apple-home": "Apple Home", bluetooth: "Bluetooth sensors" };
const OS_NAMES: Record<string, string> = { macos: "Mac", windows: "Windows", linux: "Linux" };

/** Familiars that report through the Hub: what each can do and when it last reported. */
export function FamiliarList(props: { onSensors?: () => void }) {
  const [list, setList] = useState<FamiliarReport[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => api.familiarList().then(setList).catch((e) => setMsg(String(e).replace(/^Error: /, "")));
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  const forget = async (f: FamiliarReport) => {
    await api.familiarForget(f.id);
    load();
  };
  return (
    <div className="hb-settings">
      {msg && <div className="notice error">{msg}</div>}
      {list && !list.length && <div className="muted small">No Familiars yet.</div>}
      {list?.map((f) => {
        const late = Date.now() - Date.parse(f.t) > 20 * 60_000;
        return (
          <div key={f.id} className="familiar">
            <div className="familiar-head">
              <div className="flow-card-text">
                <b>{f.name}</b>
                <span className="small muted">
                  {[OS_NAMES[f.os ?? ""] ?? f.os, f.modules.map((m) => MODULE_NAMES[m] ?? m).join(", ") || "No abilities on", `${f.sensors.length} sensor${f.sensors.length === 1 ? "" : "s"}`, `last report ${showWhen(f.t)}`].filter(Boolean).join(" · ")}
                </span>
              </div>
              {late && <button className="btn" onClick={() => forget(f)} title="Remove it from the paired devices too">Forget</button>}
            </div>
            {late && <div className="notice">It hasn't reported for a while. Is that computer on and the helper running?</div>}
            {f.notes.map((n) => <div key={n} className="notice">{n}</div>)}
          </div>
        );
      })}
      {list && list.some((f) => f.sensors.length) && props.onSensors && <button className="linkish small" onClick={props.onSensors}>Link their sensors to locations under Sensors</button>}
    </div>
  );
}

/** Every sensor from every source, each with a location picker. */
export function AllSensors() {
  const ws = useWorkshop();
  const [hb, setHb] = useState<SensorNow[] | null>(null);
  const [hbNote, setHbNote] = useState<string | null>(null);
  const [fams, setFams] = useState<FamiliarReport[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    api.homebridgeStatus()
      .then((s) => {
        if (!s.settings?.enabled) return;
        if (s.settings.has_login && !s.login_here) return setHbNote("Homebridge's login is on another computer, so its sensors can't be listed here.");
        api.sensorList().then(setHb).catch((e) => setHbNote(String(e).replace(/^Error: /, "")));
      })
      .catch(() => {});
    api.familiarList().then(setFams).catch(() => setFams([]));
  }, []);
  const heard = new Set([...(hb ?? []), ...(fams ?? []).flatMap((f) => f.sensors)].map((s) => s.id));
  const unheard = ws.places.filter((p) => p.record.sensor && !heard.has(p.record.sensor.id));
  const none = hb !== null || fams !== null ? !hb?.length && !fams?.some((f) => f.sensors.length) : false;
  return (
    <div className="hb-settings">
      {msg && <div className="notice error">{msg}</div>}
      {none && <div className="muted small">No sensors yet. Connect Homebridge under Connections, or pair a Familiar under Devices.</div>}
      {hbNote && <div className="notice">{hbNote}</div>}
      {hb && hb.length > 0 && (
        <div className="sensor-group">
          <h3>Homebridge</h3>
          <SensorRows sensors={hb} source="homebridge" onError={setMsg} />
        </div>
      )}
      {fams?.filter((f) => f.sensors.length).map((f) => (
        <div key={f.id} className="sensor-group">
          <h3>{f.name} <span className="small muted">· {f.modules.map((m) => MODULE_NAMES[m] ?? m).join(", ")}</span></h3>
          <SensorRows sensors={f.sensors} source="familiar" onError={setMsg} />
        </div>
      ))}
      {unheard.length > 0 && (hb !== null || fams !== null) && (
        <div className="sensor-group">
          <h3>Not heard right now</h3>
          {unheard.map((p) => (
            <div key={p.record.id} className="hb-sensor">
              <div className="flow-card-text">
                <b>{p.record.sensor!.name}</b>
                <span className="small muted">Linked to {p.record.name}. Its source isn't reporting it at the moment.</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
