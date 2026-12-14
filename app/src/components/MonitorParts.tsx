// Pieces of the single-printer monitor: fold-away boxes, the temperature and
// progress panels with their history lines, the big chart, fans, and feeder boxes.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import type { Live, LiveFan, LiveFeeder, TrendSample } from "../types";
import Spool from "./Spool";
import { SECTIONS, type MonitorLayout, type SectionId } from "../monitorLayout";

/** A box with a header that folds it away. `summary` shows in the header while folded. */
export function Box(props: { title: ReactNode; open: boolean; onToggle: (open: boolean) => void; summary?: ReactNode; extra?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`mon-box ${props.open ? "open" : "folded"} ${props.className ?? ""}`}>
      <div className="mon-head">
        <button className="mon-fold" aria-expanded={props.open} onClick={() => props.onToggle(!props.open)}>
          <span className="mon-chev" aria-hidden>{props.open ? "▾" : "▸"}</span>
          <span className="mon-title">{props.title}</span>
          {!props.open && props.summary && <span className="mon-summary">{props.summary}</span>}
        </button>
        {props.extra}
      </div>
      {props.open && <div className="mon-body">{props.children}</div>}
    </section>
  );
}

// ---- History ------------------------------------------------------------------

/** The printer's last hour: what the computer or Hub kept, plus the reading on screen now. */
export function useTrend(id: string, l: Live): TrendSample[] {
  const [kept, setKept] = useState<TrendSample[]>([]);
  useEffect(() => {
    let stop = false;
    const get = () => api.printerTrend(id).then((t) => !stop && setKept(t)).catch(() => {});
    get();
    const t = setInterval(get, 20000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [id]);
  return useMemo(() => {
    if (!l.online) return kept;
    const now: TrendSample = {
      t: Date.now(),
      temps: Object.fromEntries(l.temps.map((x) => [x.name, [x.actual, x.target ?? 0]])),
      progress: l.state === "printing" || l.state === "paused" ? l.progress : undefined,
    };
    return [...kept.filter((s) => s.t < now.t - 5000), now];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kept, l]);
}

export const seriesColor = (name: string) => (name.startsWith("nozzle") ? "var(--ser-nozzle)" : name === "bed" ? "var(--ser-bed)" : name === "chamber" ? "var(--ser-chamber)" : "var(--ser-other)");
export const tempLabel = (n: string) => (n === "nozzle" ? "Nozzle" : n === "bed" ? "Bed" : n === "chamber" ? "Chamber" : n[0].toUpperCase() + n.slice(1));

/** A small history line: actual (solid), target (dashed). The window scrolls with time. */
export function Sparkline(props: { points: { t: number; v: number; target?: number }[]; color: string; minutes?: number; fixed?: [number, number]; label: string }) {
  const W = 120;
  const H = 28;
  const span = (props.minutes ?? 30) * 60000;
  const end = Date.now();
  const pts = props.points.filter((p) => p.t >= end - span);
  if (pts.length < 2) return <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden />;
  const vals = pts.flatMap((p) => (p.target ? [p.v, p.target] : [p.v]));
  let [lo, hi] = props.fixed ?? [Math.min(...vals), Math.max(...vals)];
  if (!props.fixed) {
    // At least 10° tall, so a steady temperature reads as steady.
    const mid = (hi + lo) / 2;
    const half = Math.max(5, ((hi - lo) / 2) * 1.15);
    lo = mid - half;
    hi = mid + half;
  }
  const x = (t: number) => ((t - (end - span)) / span) * W;
  const y = (v: number) => H - 2 - ((v - lo) / (hi - lo || 1)) * (H - 4);
  const line = pts.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const tgt = pts.filter((p) => p.target);
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={props.label}>
      {tgt.length > 1 && <polyline points={tgt.map((p) => `${x(p.t).toFixed(1)},${y(p.target!).toFixed(1)}`).join(" ")} fill="none" stroke="var(--ink-3)" strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
      <polyline points={line} fill="none" stroke={props.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Nozzle, bed, chamber (where there is one) and progress: big numbers with history lines. */
export function Panels(props: { l: Live; trend: TrendSample[]; lines: boolean; progress?: ReactNode }) {
  const { l, trend } = props;
  const busy = l.state === "printing" || l.state === "paused";
  const cells = l.temps.length + 1;
  return (
    <div className={`mon-panels ${cells % 2 ? "odd" : ""}`}>
      {l.temps.map((t) => {
        const pts = trend.filter((s) => s.temps[t.name]).map((s) => ({ t: s.t, v: s.temps[t.name][0], target: s.temps[t.name][1] || undefined }));
        return (
          <div key={t.name} className="mon-panel">
            <span className="mon-panel-label"><i className="mon-key" style={{ background: seriesColor(t.name) }} />{tempLabel(t.name)}</span>
            <b>{Math.round(t.actual)}°</b>
            <span className="mon-panel-sub">{t.target ? `→ ${Math.round(t.target)}°` : "off"}</span>
            {props.lines && <Sparkline points={pts} color={seriesColor(t.name)} label={`${tempLabel(t.name)} over the last 30 minutes`} />}
          </div>
        );
      })}
      <div className="mon-panel mon-progress">
        <span className="mon-panel-label">Progress</span>
        <b>{busy && l.progress !== undefined ? `${Math.round(l.progress * 100)}%` : l.state === "complete" ? "Done" : "—"}</b>
        <span className="mon-panel-sub">{props.progress ?? (busy ? "printing" : "no print")}</span>
        {props.lines && busy && (
          <Sparkline points={trend.filter((s) => s.progress !== undefined).map((s) => ({ t: s.t, v: s.progress! }))} fixed={[0, 1]} color="var(--accent)" minutes={60} label="Progress over the last hour" />
        )}
        {busy && l.progress !== undefined && (
          <span className="mon-march" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(l.progress * 100)}>
            <span style={{ width: `${l.progress * 100}%` }} />
          </span>
        )}
      </div>
    </div>
  );
}

/** Every temperature on one chart, with a hover readout. */
export function TempChart(props: { trend: TrendSample[] }) {
  const [minutes, setMinutes] = useState(30);
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  const W = 600;
  const H = 180;
  const L = 34;
  const B = 18;
  const end = Date.now();
  const span = minutes * 60000;
  const pts = props.trend.filter((s) => s.t >= end - span);
  const names = [...new Set(pts.flatMap((s) => Object.keys(s.temps)))];
  const vals = pts.flatMap((s) => Object.values(s.temps).flatMap(([a, t]) => (t ? [a, t] : [a])));
  if (pts.length < 2 || !vals.length) return <p className="small muted">The chart fills in while SpoolBook watches this printer.</p>;
  const hi = Math.ceil((Math.max(...vals) + 5) / 50) * 50;
  const lo = 0;
  const x = (t: number) => L + ((t - (end - span)) / span) * (W - L - 6);
  const y = (v: number) => 6 + (1 - (v - lo) / (hi - lo)) * (H - B - 6);
  const ticks = [0, hi / 2, hi];
  const at = hover !== null ? pts.reduce((a, b) => (Math.abs(b.t - hover) < Math.abs(a.t - hover) ? b : a)) : null;
  const move = (e: React.PointerEvent) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const px = ((e.clientX - r.left) / r.width) * W;
    setHover(end - span + ((px - L) / (W - L - 6)) * span);
  };
  return (
    <div className="mon-chart">
      <div className="mon-chart-top">
        <div className="mon-legend">
          {names.map((n) => (
            <span key={n}><i className="mon-key" style={{ background: seriesColor(n) }} />{tempLabel(n)} {at?.temps[n] ? <b>{Math.round(at.temps[n][0])}°</b> : null}</span>
          ))}
          {at && <span className="muted">{hhmm(at.t)}</span>}
        </div>
        <div className="seg small" role="group" aria-label="Time range">
          {[10, 30, 60].map((m) => (
            <button key={m} className={minutes === m ? "on" : ""} aria-pressed={minutes === m} onClick={() => setMinutes(m)}>{m === 60 ? "1 h" : `${m} min`}</button>
          ))}
        </div>
      </div>
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="mon-chart-svg" role="img" aria-label="Temperatures over time" onPointerMove={move} onPointerLeave={() => setHover(null)}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - 6} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeWidth="1" />
            <text x={L - 4} y={y(v) + 4} textAnchor="end" className="mon-axis">{v}°</text>
          </g>
        ))}
        <text x={L} y={H - 3} className="mon-axis">{minutes === 60 ? "1 h ago" : `${minutes} min ago`}</text>
        <text x={W - 6} y={H - 3} textAnchor="end" className="mon-axis">now</text>
        {names.map((n) => {
          const s = pts.filter((p) => p.temps[n]);
          const tgt = s.filter((p) => p.temps[n][1]);
          return (
            <g key={n}>
              {tgt.length > 1 && <polyline points={tgt.map((p) => `${x(p.t)},${y(p.temps[n][1])}`).join(" ")} fill="none" stroke={seriesColor(n)} strokeOpacity="0.55" strokeWidth="1" strokeDasharray="4 4" />}
              <polyline points={s.map((p) => `${x(p.t)},${y(p.temps[n][0])}`).join(" ")} fill="none" stroke={seriesColor(n)} strokeWidth="2" strokeLinejoin="round" />
            </g>
          );
        })}
        {at && (
          <g>
            <line x1={x(at.t)} x2={x(at.t)} y1={6} y2={H - B} stroke="var(--ink-3)" strokeWidth="1" />
            {names.filter((n) => at.temps[n]).map((n) => (
              <circle key={n} cx={x(at.t)} cy={y(at.temps[n][0])} r="4" fill={seriesColor(n)} stroke="var(--panel)" strokeWidth="2" />
            ))}
          </g>
        )}
      </svg>
      <p className="small muted">Dashed lines are the targets. SpoolBook keeps the last hour while it watches the printer.</p>
    </div>
  );
}

// ---- Fans -----------------------------------------------------------------------

export function Fans(props: { fans: LiveFan[]; printerId: string; canSet: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [set, setSet] = useState<Record<string, number>>({});
  const send = async (f: LiveFan) => {
    setBusy(true);
    setNote(null);
    try {
      await api.printerFan(props.printerId, f.id, value);
      setSet({ ...set, [f.id]: value });
      setEditing(null);
    } catch (e) {
      setNote(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mon-fans">
      {props.fans.map((f) => (
        <div key={f.id} className="mon-fan">
          <span className="mon-fan-name">{f.name}{set[f.id] !== undefined && <span className="mon-tag">set by you</span>}</span>
          <span className="mon-meter" aria-hidden><span style={{ width: `${f.pct}%` }} /></span>
          <b>{Math.round(f.pct)}%</b>
          {f.settable && props.canSet && editing !== f.id && (
            <button className="btn small-btn" onClick={() => { setEditing(f.id); setValue(Math.round(f.pct)); }}>Set…</button>
          )}
          {!(f.settable && props.canSet && editing !== f.id) && <span />}
          {editing === f.id && (
            <div className="mon-fan-set" role="group" aria-label={`Set ${f.name}`}>
              <input type="range" min={0} max={100} step={5} value={value} onChange={(e) => setValue(Number(e.target.value))} aria-label={`${f.name} speed`} />
              <button className="btn primary small-btn" disabled={busy} onClick={() => send(f)}>{busy ? "Sending…" : `Set to ${value}%`}</button>
              <button className="btn small-btn" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
            </div>
          )}
        </div>
      ))}
      {note && <div className="small bad-text">{note}</div>}
      {props.canSet && props.fans.some((f) => f.settable) && <p className="small muted">A fan you set stays there until the print's own G-code changes it, so set it back when you're done.</p>}
    </div>
  );
}

// ---- Feeders ----------------------------------------------------------------------

const minutesText = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${Math.round(m)} min`);

/** The bottom of a feeder box: its temperature, humidity and dryer. */
export function FeederEnv(props: { f: LiveFeeder; printerId: string; canDry: boolean; material?: string }) {
  const { f } = props;
  const [ask, setAsk] = useState(false);
  const [temp, setTemp] = useState(() => dryTempFor(props.material));
  const [hours, setHours] = useState(4);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const run = async (on: boolean) => {
    setBusy(true);
    setNote(null);
    try {
      await api.printerDry(props.printerId, f.id, on, temp, Math.round(hours * 60));
      setNote(on ? "Starting the dryer…" : "Stopping the dryer…");
      setAsk(false);
    } catch (e) {
      setNote(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  if (f.temp === undefined && f.humidity === undefined && !f.drying && !f.can_dry) return null;
  return (
    <div className="mon-env small">
      {f.temp !== undefined && <span title="Temperature inside the unit">🌡 {Math.round(f.temp)}°</span>}
      {f.humidity !== undefined && <span title="Humidity inside the unit">💧 {Math.round(f.humidity)}%</span>}
      {f.drying ? (
        <span className="mon-drying">Drying{f.drying.target ? ` at ${Math.round(f.drying.target)}°` : ""}{f.drying.remain_min ? `, ${minutesText(f.drying.remain_min)} left` : ""}</span>
      ) : (
        f.can_dry && <span className="muted">Dryer off</span>
      )}
      {props.canDry && f.can_dry && !ask && (
        f.drying ? (
          <button className="btn small-btn" disabled={busy} onClick={() => run(false)}>Stop drying</button>
        ) : (
          <button className="btn small-btn" onClick={() => setAsk(true)}>Dry…</button>
        )
      )}
      {ask && (
        <span className="mon-dry-ask">
          <label className="start-num"><input type="number" min={35} max={70} value={temp} onChange={(e) => setTemp(Number(e.target.value) || 45)} /> °C</label>
          <label className="start-num"><input type="number" min={0.5} max={24} step={0.5} value={hours} onChange={(e) => setHours(Math.max(0.5, Number(e.target.value) || 4))} /> h</label>
          <button className="btn primary small-btn" disabled={busy} onClick={() => run(true)}>{busy ? "Sending…" : "Start drying"}</button>
          <button className="btn small-btn" disabled={busy} onClick={() => setAsk(false)}>Cancel</button>
        </span>
      )}
      {note && <span className="muted">{note}</span>}
    </div>
  );
}

/** A comfortable drying temperature for a material (the ACE goes up to 70 °C). */
export function dryTempFor(material?: string): number {
  const m = (material ?? "").toUpperCase();
  if (/PA|NYLON|PC/.test(m)) return 70;
  if (/ABS|ASA/.test(m)) return 65;
  if (/PETG|PET/.test(m)) return 60;
  if (/TPU|TPE/.test(m)) return 50;
  return 45;
}

/** A slot's spool: as full as what's left, turning with a strand running out while it feeds. */
export function SlotSpool(props: { color: { name: string; hex?: string | null; hexes?: string[] }; fill?: number; feeding: boolean; size?: number; title?: string }) {
  const size = props.size ?? 46;
  const hex = props.color.hex ?? "#9a9a9a";
  return (
    <span className={`slot-spool ${props.feeding ? "feeding" : ""}`} style={{ width: size, height: size }}>
      <Spool color={props.color} size={size} fill={props.fill} spinning={props.feeding} title={props.title} />
      {props.feeding && <span className="feed-strand" style={{ ["--strand" as string]: hex, top: `${50 - (props.fill === undefined ? 44 : 17 + 27 * Math.min(1, props.fill))}%` }} aria-hidden />}
    </span>
  );
}

// ---- Arrange ------------------------------------------------------------------------

/** Show, hide and reorder the monitor's boxes (this device). */
export function Arrange(props: { layout: MonitorLayout; onChange: (l: MonitorLayout) => void; onClose: () => void }) {
  const { layout } = props;
  const move = (id: SectionId, by: number) => {
    const order = [...layout.order];
    const i = order.indexOf(id);
    const j = i + by;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    props.onChange({ ...layout, order });
  };
  return (
    <div className="mon-arrange">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <b>Show on this device</b>
        <button className="btn small-btn" onClick={props.onClose}>Done</button>
      </div>
      {layout.order.map((id, i) => {
        const s = SECTIONS.find((x) => x.id === id)!;
        const shown = !layout.hidden.includes(id);
        return (
          <div key={id} className="mon-arrange-row">
            <label className="check" title={s.hint}>
              <input type="checkbox" checked={shown} onChange={(e) => props.onChange({ ...layout, hidden: e.target.checked ? layout.hidden.filter((x) => x !== id) : [...layout.hidden, id] })} /> {s.label}
            </label>
            <span className="mon-arrange-move">
              <button className="btn small-btn" disabled={i === 0} aria-label={`Move ${s.label} up`} onClick={() => move(id, -1)}>↑</button>
              <button className="btn small-btn" disabled={i === layout.order.length - 1} aria-label={`Move ${s.label} down`} onClick={() => move(id, 1)}>↓</button>
            </span>
          </div>
        );
      })}
      <label className="check"><input type="checkbox" checked={layout.lines} onChange={(e) => props.onChange({ ...layout, lines: e.target.checked })} /> History lines under the temperature panels</label>
    </div>
  );
}
