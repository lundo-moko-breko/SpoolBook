import { useEffect, useMemo, useState } from "react";
import { api, onComputer } from "../api";
import { showWhen } from "../time";
import type { BleHeardResponse, BleHeardSensor, BleSensorRecord, FamiliarReport, HomebridgeStatus, Place, SensorNow, SensorReading, StoredRecord } from "../types";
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

/** Latest reading per sensor id, for pure `conditionsFor` lookups. */
export function useLatestSensors(): Record<string, { c?: number; rh?: number; at?: string }> {
  const [all, setAll] = useState<SensorReading[]>(cache?.list ?? []);
  useEffect(() => {
    listeners.add(setAll);
    load().then(setAll);
    const t = setInterval(() => load(), 5 * 60_000);
    return () => {
      listeners.delete(setAll);
      clearInterval(t);
    };
  }, []);
  return useMemo(() => {
    const out: Record<string, { c?: number; rh?: number; at?: string }> = {};
    for (const r of all) {
      const prev = out[r.id];
      if (!prev || (prev.at ?? "") <= r.t) {
        out[r.id] = { c: r.c, rh: r.rh, at: r.t };
      }
    }
    return out;
  }, [all]);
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
        <span className="small muted">
          {s.source === "ble" || s.id.startsWith("ble:")
            ? "Bluetooth"
            : s.source === "familiar"
              ? s.id.startsWith("apple-home:")
                ? "Apple Home"
                : "Familiar"
              : "Homebridge"}
          {last ? ` · ${showWhen(last.t)}` : ""}
        </span>
      </div>
      {last ? (
        <>
          <div className="sensor-now">
            {last.rh !== undefined && <span><b>{rh(last.rh)}</b> <span className="small muted">humidity</span></span>}
            {last.c !== undefined && <span><b>{temp(last.c)}</b> <span className="small muted">temperature</span></span>}
          </div>
          {stale && (
            <div className="small muted">
              {s.source === "ble" || s.id.startsWith("ble:")
                ? "No new reading for over an hour. Check that Bluetooth listening is on and the sensor is in range."
                : "No new reading for over an hour. Is the computer running the Hub on, and Homebridge reachable?"}
            </div>
          )}
          <Spark list={list} />
        </>
      ) : (
        <div className="small muted">
          {s.source === "ble" || s.id.startsWith("ble:")
            ? "No readings yet. Turn on Bluetooth listening on a computer near the sensor."
            : "No readings yet. The computer running the Hub checks every few minutes."}
        </div>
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
export function SensorRows(props: { sensors: SensorNow[]; source: "homebridge" | "familiar" | "ble"; onError: (text: string) => void }) {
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
          ws.patchRecord("place", saved);
        }
      }
      const to = ws.places.find((p) => p.record.id === placeId);
      if (to) {
        const updated = { ...to.record, sensor: { source: props.source, id: s.id, name: s.name } } as Place;
        const saved = await api.saveRecord("place", updated, to.path, to.version);
        ws.patchRecord("place", saved);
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

/** Passive Bluetooth hygrometers heard on this computer (desktop-only). */
function BluetoothSensorsCard(props: { onError: (text: string) => void; onAddedIds: (ids: string[]) => void }) {
  const ws = useWorkshop();
  const [data, setData] = useState<BleHeardResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");

  const refresh = () =>
    api
      .bleHeard()
      .then((res) => {
        setData(res);
        props.onAddedIds(res.added.map((a) => a.id));
      })
      .catch((e) => props.onError(String(e).replace(/^Error: /, "")));

  useEffect(() => {
    refresh();
  }, []);

  useEffect(() => {
    if (!data?.listening) return;
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [data?.listening]);

  const toggle = async (next: boolean) => {
    setBusy(true);
    try {
      await api.bleSetListening(next);
      await refresh();
    } catch (e) {
      props.onError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const add = async (h: BleHeardSensor) => {
    setBusy(true);
    try {
      const defaultName = h.name?.trim() || `${h.model} (${h.id.slice(-5)})`;
      await api.bleSensorAdd(h.id, defaultName, h.model);
      await refresh();
    } catch (e) {
      props.onError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const saveRename = async (s: BleSensorRecord) => {
    const next = draftName.trim();
    if (!next) return;
    setBusy(true);
    try {
      await api.bleSensorUpdate(s.id, next);
      // Keep any linked place's cached sensor name in sync.
      for (const p of ws.places) {
        if (p.record.sensor?.id === s.id && p.record.sensor.name !== next) {
          const updated = { ...p.record, sensor: { ...p.record.sensor, name: next } } as Place;
          const saved = await api.saveRecord("place", updated, p.path, p.version);
          ws.patchRecord("place", saved);
        }
      }
      setEditingId(null);
      await refresh();
    } catch (e) {
      props.onError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const forget = async (s: BleSensorRecord) => {
    setBusy(true);
    try {
      await api.bleSensorForget(s.id);
      await refresh();
    } catch (e) {
      props.onError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const where = (id: string) => ws.places.find((p: StoredRecord<Place>) => p.record.sensor?.id === id)?.record.id ?? "";

  const link = async (s: BleSensorRecord, placeId: string) => {
    setBusy(true);
    try {
      for (const p of ws.places) {
        if (p.record.sensor?.id === s.id && p.record.id !== placeId) {
          const r = { ...p.record };
          delete r.sensor;
          const saved = await api.saveRecord("place", r, p.path, p.version);
          ws.patchRecord("place", saved);
        }
      }
      const to = ws.places.find((p) => p.record.id === placeId);
      if (to) {
        const updated = { ...to.record, sensor: { source: "ble" as const, id: s.id, name: s.name } } as Place;
        const saved = await api.saveRecord("place", updated, to.path, to.version);
        ws.patchRecord("place", saved);
      }
    } catch (e) {
      props.onError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const heardMap = useMemo(() => new Map((data?.heard ?? []).map((h) => [h.id, h])), [data?.heard]);
  const listening = !!data?.listening;
  const statusText = !listening ? "Off on this computer" : data?.running ? "Listening for nearby sensors" : "Starting Bluetooth listener…";

  return (
    <div className="ble-card">
      <div className="ble-head">
        <div className="ble-head-text">
          <h3>Bluetooth sensors</h3>
          <span className="small muted">{statusText}. Passive scan only — never pairs or connects.</span>
        </div>
        <label className="os-perm-switch">
          <input
            type="checkbox"
            checked={listening}
            disabled={busy}
            onChange={(e) => toggle(e.target.checked)}
          />
          <span className="os-perm-switch-track" aria-hidden="true" />
          <span className="os-perm-switch-text">Listen for Bluetooth sensors on this computer</span>
        </label>
      </div>

      {data?.error && <div className="notice error">{data.error}</div>}

      {(listening || (data?.heard.length ?? 0) > 0) && (
        <div className="ble-section">
          <h4>Heard in the last 10 minutes</h4>
          {!data?.heard.length ? (
            <div className="small muted">No supported Bluetooth hygrometers heard yet. Keep sensors within range; most broadcast every few seconds.</div>
          ) : (
            data.heard.map((h) => {
              const lowBat = h.battery_pct !== null && h.battery_pct !== undefined && h.battery_pct < 15;
              return (
                <div key={h.id} className="ble-row">
                  <div className="ble-row-info">
                    <div className="ble-row-title">
                      <b>{h.name?.trim() || h.model}</b>
                      <span className="small muted">{h.model}</span>
                      {lowBat && <span className="ble-badge warn">Battery {h.battery_pct}%</span>}
                    </div>
                    <span className="small muted">
                      {[
                        h.rh !== null && h.rh !== undefined ? rh(h.rh) : null,
                        h.temp_c !== null && h.temp_c !== undefined ? temp(h.temp_c) : null,
                        !lowBat && h.battery_pct !== null && h.battery_pct !== undefined ? `${h.battery_pct}% battery` : null,
                        h.rssi !== null && h.rssi !== undefined ? `${h.rssi} dBm` : null,
                        showWhen(h.last_heard),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </div>
                  <div className="ble-row-actions">
                    {h.added ? (
                      <span className="ble-badge">Added</span>
                    ) : (
                      <button className="btn" disabled={busy} onClick={() => add(h)}>
                        Add
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {data && data.added.length > 0 && (
        <div className="ble-section">
          <h4>Added sensors</h4>
          {data.added.map((s) => {
            const live = heardMap.get(s.id);
            const bat = live?.battery_pct ?? s.last_battery_pct;
            const lowBat = bat !== null && bat !== undefined && bat < 15;
            const lastHeard = live?.last_heard ?? s.last_heard;
            const editing = editingId === s.id;
            return (
              <div key={s.id} className="ble-row">
                <div className="ble-row-info">
                  {editing ? (
                    <div className="ble-rename">
                      <input
                        value={draftName}
                        aria-label={`Rename ${s.name}`}
                        onChange={(e) => setDraftName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveRename(s);
                          if (e.key === "Escape") setEditingId(null);
                        }}
                      />
                      <button className="btn primary" disabled={busy || !draftName.trim()} onClick={() => saveRename(s)}>
                        Save
                      </button>
                      <button className="btn" disabled={busy} onClick={() => setEditingId(null)}>
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="ble-row-title">
                      <b>{s.name}</b>
                      {s.model && <span className="small muted">{s.model}</span>}
                      {lowBat && <span className="ble-badge warn">Low battery ({bat}%)</span>}
                    </div>
                  )}
                  <span className="small muted">
                    {[
                      live?.rh !== null && live?.rh !== undefined ? rh(live.rh) : null,
                      live?.temp_c !== null && live?.temp_c !== undefined ? temp(live.temp_c) : null,
                      !lowBat && bat !== null && bat !== undefined ? `${bat}% battery` : null,
                      lastHeard ? `last heard ${showWhen(lastHeard)}` : "not heard yet",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                <div className="ble-row-actions">
                  <select
                    value={where(s.id)}
                    disabled={busy}
                    onChange={(e) => link(s, e.target.value)}
                    aria-label={`Location for ${s.name}`}
                  >
                    <option value="">Not linked</option>
                    {ws.places.map((p) => (
                      <option key={p.record.id} value={p.record.id}>
                        {p.record.name}
                      </option>
                    ))}
                  </select>
                  {!editing && (
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={() => {
                        setEditingId(s.id);
                        setDraftName(s.name);
                      }}
                    >
                      Rename
                    </button>
                  )}
                  <button className="btn" disabled={busy} onClick={() => forget(s)}>
                    Forget
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Every sensor from every source, each with a location picker. */
export function AllSensors() {
  const ws = useWorkshop();
  const [hb, setHb] = useState<SensorNow[] | null>(null);
  const [hbNote, setHbNote] = useState<string | null>(null);
  const [fams, setFams] = useState<FamiliarReport[] | null>(null);
  const [bleIds, setBleIds] = useState<string[]>([]);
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
  const heard = new Set([...(hb ?? []), ...(fams ?? []).flatMap((f) => f.sensors)].map((s) => s.id).concat(bleIds));
  const unheard = ws.places.filter((p) => p.record.sensor && !heard.has(p.record.sensor.id));
  const none = hb !== null || fams !== null ? !hb?.length && !fams?.some((f) => f.sensors.length) && !bleIds.length : false;
  return (
    <div className="hb-settings">
      {msg && <div className="notice error">{msg}</div>}
      {onComputer && <BluetoothSensorsCard onError={setMsg} onAddedIds={setBleIds} />}
      {none && <div className="muted small">No sensors yet. Turn on Bluetooth sensors above, connect Homebridge under Connections, or pair a Familiar under Devices.</div>}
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
