// The monitor's Filament area as a map: the nozzle(s) across the top, the feeders'
// slots below in two columns around an alley, and lines showing which filament
// runs up the alley into which nozzle. While it feeds the line flows and the
// spool turns; when the printer changes filament the old line pulls back to its
// spool before the new one runs up.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export interface FeedGroup {
  key: string;
  name: string;
  /** The nozzle this feeder goes to, from 1. */
  head: number;
  /** Slot indexes in order; each needs a tile from `tile`. */
  slots: number[];
  /** Temperature, humidity, drying: beside the feeder's name. */
  env?: ReactNode;
  /** Little colored dots, for the header. */
  dots?: ReactNode;
}

export interface FeedNozzle {
  label: string;
  temp?: string;
  /** How hot it is now and where it's heading, °C: the drawing goes grey → orange → red. */
  actual?: number;
  target?: number;
}

/** 0 when cold (under 50°), 1 at the target (or 250° with none). */
const heatOf = (c?: number, target?: number) => (c === undefined || c < 50 ? 0 : Math.max(0, Math.min(1, (c - 50) / ((target && target > 60 ? target : 250) - 50))));
/** Cold grey, warm orange, red at printing heat. */
const heatColor = (h: number) =>
  h <= 0 ? undefined : h < 0.5 ? `color-mix(in srgb, #f08a24 ${Math.round(h * 200)}%, var(--panel-2))` : `color-mix(in srgb, #e0301e ${Math.round((h - 0.5) * 200)}%, #f08a24)`;

interface Geom {
  w: number;
  h: number;
  ax: number;
  nozzles: { x: number; y: number }[];
  slots: Record<number, { x: number; y: number }>;
}

const reduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const RETRACT_MS = 700;

export function FeedMap(props: {
  groups: FeedGroup[];
  nozzles: FeedNozzle[];
  /** The slot loaded in the nozzle now, if the printer says. */
  active?: number;
  /** Filament is moving (printing from the active slot). */
  feeding: boolean;
  /** Loaded slots, with their filament color. */
  colors: Record<number, string>;
  tile: (slot: number, side: "l" | "r") => ReactNode;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [g, setG] = useState<Geom | null>(null);

  // Where everything sits, measured from the page so the lines follow any layout.
  const measure = () => {
    const w = wrap.current;
    if (!w) return;
    const r = w.getBoundingClientRect();
    const alley = w.querySelector(".feedmap-alley");
    if (!alley) return;
    const a = alley.getBoundingClientRect();
    const ax = a.left + a.width / 2 - r.left;
    const nozzles = [...w.querySelectorAll("[data-nozzle] .feedmap-nozzle-art")].map((n) => {
      const b = n.getBoundingClientRect();
      return { x: b.left + b.width / 2 - r.left, y: b.bottom - r.top };
    });
    const slots: Geom["slots"] = {};
    for (const t of w.querySelectorAll<HTMLElement>("[data-slot]")) {
      const sp = t.querySelector(".slot-spool, .slot-spool-empty");
      if (!sp) continue;
      const b = sp.getBoundingClientRect();
      const cx = b.left + b.width / 2 - r.left;
      // The spool's edge on the alley side.
      slots[Number(t.dataset.slot)] = { x: cx < ax ? b.right - r.left : b.left - r.left, y: b.top + b.height / 2 - r.top };
    }
    setG((old) => {
      const next = { w: r.width, h: r.height, ax, nozzles, slots };
      return old && JSON.stringify(old) === JSON.stringify(next) ? old : next;
    });
  };
  useLayoutEffect(measure);
  useEffect(() => {
    const w = wrap.current;
    if (!w || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(w);
    return () => ro.disconnect();
  }, []);

  // The drawn line trails the printer: pull the old one back, then run the new one up.
  const want = props.active !== undefined && props.colors[props.active] !== undefined ? props.active : undefined;
  const [drawn, setDrawn] = useState<{ slot?: number; out: boolean }>({ slot: want, out: true });
  useEffect(() => {
    if (want === drawn.slot) {
      if (drawn.out || want === undefined) return;
      let id = requestAnimationFrame(() => (id = requestAnimationFrame(() => setDrawn({ slot: want, out: true }))));
      return () => cancelAnimationFrame(id);
    }
    if (drawn.slot !== undefined && drawn.out && !reduced()) {
      setDrawn({ slot: drawn.slot, out: false });
      return;
    }
    const t = setTimeout(() => setDrawn({ slot: want, out: want === undefined || reduced() }), drawn.slot === undefined || reduced() ? 0 : RETRACT_MS);
    return () => clearTimeout(t);
  }, [want, drawn]);

  const headOf = (slot: number) => props.groups.find((x) => x.slots.includes(slot))?.head ?? 1;
  const path = (slot: number): string | null => {
    const s = g?.slots[slot];
    const n = g?.nozzles[Math.min(headOf(slot), g.nozzles.length) - 1];
    if (!g || !s || !n) return null;
    const ny = n.y + 4;
    if (Math.abs(n.x - g.ax) < 2) return `M ${s.x} ${s.y} H ${g.ax} V ${ny}`;
    const jog = ny + 16;
    return `M ${s.x} ${s.y} H ${g.ax} V ${jog} H ${n.x} V ${ny}`;
  };
  const stubs = g ? Object.entries(props.colors).filter(([k]) => Number(k) !== drawn.slot && g.slots[Number(k)]) : [];
  const activeD = drawn.slot !== undefined ? path(drawn.slot) : null;
  const activeColor = drawn.slot !== undefined ? props.colors[drawn.slot] : undefined;
  const flowing = props.feeding && drawn.out && drawn.slot === want;
  const tip = want !== undefined && drawn.slot === want && drawn.out ? props.colors[want] : undefined;

  return (
    <div className="feedmap" ref={wrap}>
      <div className="feedmap-nozzles">
        {props.nozzles.map((n, i) => {
          const fed = tip && headOf(want!) === i + 1;
          const heat = heatOf(n.actual, n.target);
          const fill = heatColor(heat);
          const block = fill ? { fill } : undefined;
          // Still climbing toward a target: glow and pulse.
          const ramping = !!n.target && n.actual !== undefined && n.actual < n.target - 3 && heat > 0;
          return (
            <div key={i} className="feedmap-nozzle" data-nozzle={i + 1}>
              <svg className={`feedmap-nozzle-art ${heat > 0 ? "hot" : ""} ${ramping ? "ramping" : ""}`} style={fill ? { ["--heat" as string]: fill } : undefined} viewBox="0 0 30 34" width="30" height="34" aria-hidden>
                <rect x="3" y="2" width="24" height="16" rx="3" className="feedmap-heater" style={block} />
                <rect x="10" y="18" width="10" height="5" className="feedmap-heater" style={block} />
                <path d="M 9 23 H 21 L 15 32 Z" style={{ fill: fed ? tip : "var(--panel-2)" }} className="feedmap-tip" />
              </svg>
              <span className="feedmap-nozzle-text">
                <span className="small">{n.label}</span>
                {n.temp && <b className="small">{n.temp}</b>}
              </span>
            </div>
          );
        })}
      </div>
      {props.groups.map((gr) => {
        const half = gr.slots.length > 1;
        return (
          <div key={gr.key} className="feedmap-group">
            <div className="feedmap-alley" aria-hidden />
            <div className="feedmap-head">
              <b>{gr.name}</b> {gr.dots}
            </div>
            {gr.env && <div className="feedmap-env">{gr.env}</div>}
            {gr.slots.map((s, i) => {
              const side = half && i % 2 === 1 ? "r" : "l";
              return (
                <div key={s} className={`feedmap-tile ${side}`} data-slot={s}>
                  {props.tile(s, side)}
                </div>
              );
            })}
          </div>
        );
      })}
      {g && (
        <svg className="feedmap-svg" width={g.w} height={g.h} viewBox={`0 0 ${g.w} ${g.h}`} aria-hidden>
          {stubs.map(([k, c]) => {
            const s = g.slots[Number(k)];
            return (
              <g key={k}>
                <path d={`M ${s.x} ${s.y} H ${g.ax}`} className="feedmap-stub-edge" />
                <path d={`M ${s.x} ${s.y} H ${g.ax}`} className="feedmap-stub" style={{ stroke: c }} />
              </g>
            );
          })}
          {activeD && activeColor && (
            <g key={drawn.slot} className={`feedmap-active ${drawn.out ? "out" : ""}`}>
              <path d={activeD} pathLength={1} className="feedmap-line-edge" />
              <path d={activeD} pathLength={1} className="feedmap-line" style={{ stroke: activeColor }} />
              {flowing && <path d={activeD} className="feedmap-flow" />}
            </g>
          )}
        </svg>
      )}
    </div>
  );
}
