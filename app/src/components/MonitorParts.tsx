// Pieces of the single-printer monitor: fold-away boxes, the temperature and
// progress panels with their history lines, the big chart, fans, and feeder boxes.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import type { Live, LiveFan, LiveFeeder, TrendSample } from "../types";
import Spool from "./Spool";
import { feedInkForColor, spoolSpin, type SpinDir } from "../feedInk.pure";
import { SECTIONS, type MonitorLayout, type SectionId } from "../monitorLayout";
import { CARE_LIST, careFor, DRYER_MAX, DRYER_MIN, harmedBy, safeForAll, type EnclosureTip, type MaterialCare } from "../drying";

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
export const tempLabel = (n: string) => (n === "nozzle" ? "Nozzle" : n === "bed" ? "Bed" : n === "chamber" ? "Chamber" : /^nozzle\d+$/.test(n) ? `Nozzle ${n.slice(6)}` : n[0].toUpperCase() + n.slice(1));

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
export function Panels(props: { l: Live; trend: TrendSample[]; lines: boolean }) {
  const { l, trend } = props;
  return (
    <div className={`mon-panels ${l.temps.length % 2 ? "odd" : ""}`}>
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

export function Fans(props: { fans: LiveFan[]; printerId: string; canSet: boolean; printing: boolean }) {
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
  // The tag stays while the fan runs at the speed set here. A fan that's off again needs
  // no reminder, except during a print, where off may not be what the G-code asked for.
  const byYou = (f: LiveFan) => set[f.id] !== undefined && Math.abs(f.pct - set[f.id]) <= 1 && (f.pct > 0 || props.printing);
  return (
    <div className="mon-fans">
      {props.fans.map((f) => (
        <div key={f.id} className="mon-fan">
          <span className="mon-fan-name">{f.name}{byYou(f) && <span className="mon-tag">set by you</span>}</span>
          <span className="mon-meter" aria-hidden><span style={{ width: `${f.pct}%` }} /></span>
          <b>{Math.round(f.pct)}%</b>
          {f.settable && props.canSet ? (
            <button className="btn small-btn" aria-label={`Set ${f.name}`} disabled={editing === f.id} onClick={() => { setEditing(f.id); setValue(Math.round(f.pct)); }}>Set…</button>
          ) : <span />}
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

/** What's loaded in a feeder, for the dryer's advice. `maker` = the spool's own drying figures, where the catalog has them. */
export interface LoadedForDry {
  slot: number;
  material?: string;
  max_c?: number;
  maker?: { name: string; temp?: number; hours?: number };
}

/** A drying preset to pick: by material, or the spool maker's own figures. */
interface DryPick {
  key: string;
  label: string;
  temp: number;
  hours: number;
  /** Below the recommendation because the dryer can't go higher. */
  capped?: boolean;
}

function pickFrom(label: string, key: string, temp: number, hours: number): DryPick {
  const t = Math.round(Math.max(DRYER_MIN, Math.min(DRYER_MAX, temp)));
  return { key, label, temp: t, hours, capped: temp > DRYER_MAX };
}

/** The bottom of a feeder box: its temperature, humidity and dryer. */
export function FeederEnv(props: { f: LiveFeeder; printerId: string; canDry: boolean; loaded: LoadedForDry[]; dryDisabledReason?: string; maxDryC?: number }) {
  const { f, loaded } = props;
  const maxTemp = props.maxDryC ?? DRYER_MAX;
  const first = careFor(loaded.find((l) => l.material)?.material);
  const [ask, setAsk] = useState(false);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<DryPick | null>(null);
  // Mixed loads start at the warmest temperature that's safe for everything in the unit.
  const [temp, setTemp] = useState(() => Math.min(first?.temp ?? 45, safeForAll(loaded) ?? maxTemp, maxTemp));
  const [hours, setHours] = useState(first?.hours ?? 4);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const harmed = harmedBy(temp, loaded);
  const safe = safeForAll(loaded);
  // The unit's own materials (and makers' figures) first, then everything else.
  const picks: DryPick[] = [];
  for (const l of loaded) {
    if (l.maker?.temp) picks.push(pickFrom(`${l.maker.name} (maker's figures)`, `maker:${l.slot}`, l.maker.temp, l.maker.hours ?? 6));
  }
  const here = new Set(loaded.map((l) => careFor(l.material)).filter((c): c is MaterialCare => !!c));
  for (const c of here) picks.push(pickFrom(c.label, c.label, c.temp, c.hours));
  const others = CARE_LIST.filter((c) => !here.has(c)).map((c) => pickFrom(c.label, c.label, c.temp, c.hours));
  const choose = (p: DryPick) => {
    setTemp(Math.min(p.temp, maxTemp));
    setHours(p.hours);
    setPicked(p);
    setPicking(false);
  };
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
  if (f.temp === undefined && f.humidity === undefined && !f.drying && !f.can_dry && !props.dryDisabledReason) return null;
  return (
    <div className="mon-env small">
      {f.temp !== undefined && <span title="Temperature inside the unit">🌡 {Math.round(f.temp)}°</span>}
      {f.humidity !== undefined && <span title="Humidity inside the unit">💧 {Math.round(f.humidity)}%</span>}
      {props.dryDisabledReason ? (
        <span className="warn-text" title={props.dryDisabledReason}>{props.dryDisabledReason}</span>
      ) : f.drying ? (
        <span className="mon-drying">Drying{f.drying.target ? ` at ${Math.round(f.drying.target)}°` : ""}{f.drying.remain_min ? `, ${minutesText(f.drying.remain_min)} left` : ""}</span>
      ) : (
        f.can_dry && <span className="muted">Dryer off</span>
      )}
      {props.canDry && f.can_dry && !ask && (
        f.drying ? (
          <button className="btn small-btn" disabled={busy} onClick={() => run(false)}>Stop drying</button>
        ) : (
          <button className="btn small-btn" disabled={!!props.dryDisabledReason} title={props.dryDisabledReason} onClick={() => setAsk(true)}>Dry…</button>
        )
      )}
      {ask && (
        <div className="mon-dry-form">
          <div className="mon-dry-ask">
            <button className="btn small-btn" aria-expanded={picking} onClick={() => setPicking(!picking)}>Pick by material…</button>
            <label className="start-num"><input type="number" min={DRYER_MIN} max={DRYER_MAX} value={temp} onChange={(e) => { setTemp(Math.max(DRYER_MIN, Math.min(DRYER_MAX, Number(e.target.value) || 45))); setPicked(null); }} /> °C</label>
            <label className="start-num"><input type="number" min={0.5} max={24} step={0.5} value={hours} onChange={(e) => { setHours(Math.max(0.5, Number(e.target.value) || 4)); setPicked(null); }} /> h</label>
          </div>
          {picking && (
            <div className="mon-dry-picks" role="listbox" aria-label="Drying by material">
              {picks.length > 0 && <span className="muted">In this unit</span>}
              {picks.map((p) => (
                <button key={p.key} role="option" aria-selected={picked?.key === p.key} className={`chip ${picked?.key === p.key ? "on" : ""}`} onClick={() => choose(p)}>
                  {p.label} · {p.temp}° {p.hours} h
                </button>
              ))}
              <span className="muted">Other materials</span>
              {others.map((p) => (
                <button key={p.key} role="option" aria-selected={picked?.key === p.key} className={`chip ${picked?.key === p.key ? "on" : ""}`} onClick={() => choose(p)}>
                  {p.label} · {p.temp}° {p.hours} h
                </button>
              ))}
            </div>
          )}
          {picked?.capped && <span className="muted">{picked.label} likes it warmer, but SpoolBook sets the dryer to {DRYER_MAX}° at most. Give it longer instead.</span>}
          {harmed.length > 0 && (
            <div className="mon-dry-warn warn-text" role="alert">
              {harmed.map((h) => `Slot ${h.slot + 1} (${h.label}) softens above about ${h.max}°`).join("; ")}. At {temp}° it can deform or stick to itself.
              {safe !== undefined && safe < temp && (
                <button className="btn small-btn" onClick={() => { setTemp(safe); setPicked(null); }}>Use {safe}°, safe for everything loaded</button>
              )}
            </div>
          )}
          <span className="muted">The unit may cap the temperature at its own maximum.</span>
          <div className="mon-dry-ask">
            <button className={`btn small-btn ${harmed.length ? "danger" : "primary"}`} disabled={busy} onClick={() => run(true)}>{busy ? "Sending…" : harmed.length ? "Dry anyway" : "Start drying"}</button>
            <button className="btn small-btn" disabled={busy} onClick={() => { setAsk(false); setPicking(false); }}>Cancel</button>
          </div>
        </div>
      )}
      {note && <span className="muted">{note}</span>}
    </div>
  );
}

/** Tips for an enclosed printer: keep it shut or let it breathe, from what's printing. */
export function EnclosureTips(props: { tips: EnclosureTip[] }) {
  return (
    <div className="mon-tips">
      {props.tips.map((t) => (
        <div key={t.kind} className={`mon-tip ${t.kind}`}>
          <span aria-hidden>{t.kind === "closed" ? "🔒" : t.kind === "vent" ? "🌬" : "⚠️"}</span>
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

/** A slot's spool: as full as what's left, turning with a strand running out while it feeds. */
export function SlotSpool(props: { color: { name: string; hex?: string | null; hexes?: string[] }; fill?: number; feeding: boolean; size?: number; title?: string; strand?: boolean; spin?: SpinDir; reverse?: boolean }) {
  const size = props.size ?? 46;
  const hex = props.color.hex ?? "#9a9a9a";
  const ink = feedInkForColor(props.color.hex, props.color.hexes);
  // Standalone strand leaves the top of the wound filament going right -> clockwise (reversed on retract).
  const spin = props.spin ?? spoolSpin("top", "right", !!props.reverse);
  return (
    <span className={`slot-spool ${props.feeding ? "feeding" : ""}`} style={{ width: size, height: size }}>
      <Spool color={props.color} size={size} fill={props.fill} spinning={props.feeding} spin={spin} title={props.title} />
      {props.feeding && props.strand !== false && (
        <span
          className={`feed-strand ink-${ink}${props.reverse ? " reverse" : ""}`}
          style={{ ["--strand" as string]: hex, top: `${50 - (props.fill === undefined ? 44 : 17 + 27 * Math.min(1, props.fill))}%` }}
          aria-hidden
        />
      )}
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
