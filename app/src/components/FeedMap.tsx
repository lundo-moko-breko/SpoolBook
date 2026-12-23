// The monitor's Filament area as a map: the nozzle(s) across the top, the feeders'
// slots below in two columns around an alley, and lines showing which filament
// runs up the alley into which nozzle. Each nozzle has its own lane in the alley
// (an H2D's two, a toolchanger's four), so every loaded nozzle stays connected.
// While it feeds the line flows and the spool turns; when a nozzle changes
// filament its old line pulls back to the spool before the new one runs up.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { mixedColor } from "../colorMix";
import { feedInk, spoolSpin, type SpinDir } from "../feedInk.pure";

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
  /** Nozzle diameter shown on the heater block: ".4", ".25". */
  size?: string;
  /** Its kind in words, for the tooltip (Hardened steel 0.4 mm). */
  about?: string;
  /** How hot it is now and where it's heading, °C: the drawing goes grey → orange → red. */
  actual?: number;
  target?: number;
}

/** 0 when cold (under 50°), 1 at the target (or 250° with none). */
const heatOf = (c?: number, target?: number) => (c === undefined || c < 50 ? 0 : Math.max(0, Math.min(1, (c - 50) / ((target && target > 60 ? target : 250) - 50))));
/** Cold grey, warm orange, red at printing heat. */
const heatColor = (h: number) =>
  h <= 0 ? undefined : h < 0.5 ? mixedColor(`color-mix(in srgb, #f08a24 ${Math.round(h * 200)}%, var(--panel-2))`) : mixedColor(`color-mix(in srgb, #e0301e ${Math.round((h - 0.5) * 200)}%, #f08a24)`);

interface Geom {
  w: number;
  h: number;
  ax: number;
  aw: number;
  /** Each nozzle drawing: center x, bottom (y), top, left and right. */
  nozzles: { x: number; y: number; top: number; left: number; right: number }[];
  /** Where filament leaves each spool: the bottom of what's wound on it. */
  slots: Record<number, { x: number; y: number }>;
}

const reduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const RETRACT_MS = 700;

export function FeedMap(props: {
  groups: FeedGroup[];
  nozzles: FeedNozzle[];
  /** The slot loaded in nozzle 1, if the printer says (single-nozzle printers). */
  active?: number;
  /** The slot loaded in each nozzle (several nozzles); wins over `active`. */
  loaded?: (number | null)[];
  /** The nozzle printing now, from 1; the others are drawn dimmer while printing. */
  activeNozzle?: number;
  /** All nozzles sit in one head (H2D): drawn inside one head outline. */
  oneHead?: boolean;
  /** Filament is moving (printing from the active nozzle's slot). */
  feeding: boolean;
  /** Filament is retracting / unloading (runs spin and dash flow backwards). */
  reverse?: boolean;
  /** Loaded slots, with their filament color. */
  colors: Record<number, string>;
  /** How full each slot's spool is, 0-1 (where the filament leaves it). */
  fills?: Record<number, number | undefined>;
  /**
   * One nozzle with a channel per filament that only meet in the tip (Creality's
   * QuarTeks on the SPARKX i8): every loaded filament stays in its channel, and a
   * gear flips which one is pushed out of the tip. Slot N = channel N.
   */
  channels?: number;
  /** A problem to show under the nozzle (filaments that can't share its one temperature). */
  warn?: string;
  tile: (slot: number, side: "l" | "r", spin: SpinDir) => ReactNode;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [g, setG] = useState<Geom | null>(null);
  const heads = Math.max(1, props.nozzles.length);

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
      return { x: b.left + b.width / 2 - r.left, y: b.bottom - r.top, top: b.top - r.top, left: b.left - r.left, right: b.right - r.left };
    });
    const slots: Geom["slots"] = {};
    for (const t of w.querySelectorAll<HTMLElement>("[data-slot]")) {
      const sp = t.querySelector(".slot-spool, .slot-spool-empty");
      if (!sp) continue;
      const b = sp.getBoundingClientRect();
      const n = Number(t.dataset.slot);
      const f = props.fills?.[n];
      // The strand comes off the bottom of the wound filament, like it unwinds.
      const wound = b.height * (f === undefined ? 0.44 : 0.17 + 0.27 * Math.min(1, Math.max(0, f)));
      slots[n] = { x: b.left + b.width / 2 - r.left, y: b.top + b.height / 2 + wound - r.top };
    }
    setG((old) => {
      const next = { w: r.width, h: r.height, ax, aw: a.width, nozzles, slots };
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // What each nozzle holds: per nozzle when the printer says, else nozzle 1 = the active slot.
  const want = Array.from({ length: heads }, (_, i) => {
    const s = props.loaded ? props.loaded[i] ?? undefined : i === 0 ? props.active : undefined;
    return s !== undefined && props.colors[s] !== undefined ? s : undefined;
  });
  const shown = new Set(want.filter((x): x is number => x !== undefined));

  // Each nozzle's lane in the alley, left to right like the nozzles.
  const laneGap = g ? Math.min(10, (g.aw - 8) / heads) : 10;
  // One column (phones) with one spool per nozzle listed in nozzle order: lanes
  // run the other way, so no strand crosses a lane on its way in.
  const narrow = !!g && g.ax < g.w / 3;
  // Strand leaves the bottom of each spool toward the alley: on phones the alley
  // is always to the left; on desktop left-hand boxes feed right, right-hand left.
  const spinFor = (side: "l" | "r"): SpinDir => spoolSpin("bottom", narrow || side === "r" ? "left" : "right", !!props.reverse);
  const flip = narrow && packed(props.groups).some((p) => p.kind === "singles");
  const laneX = (h: number) => (g ? g.ax + ((flip ? heads + 1 - h : h) - (heads + 1) / 2) * laneGap : 0);
  const path = (slot: number, h: number): string | null => {
    const s = g?.slots[slot];
    const n = g?.nozzles[Math.min(h, g.nozzles.length) - 1];
    if (!g || !s || !n) return null;
    const lx = laneX(h);
    const ny = n.y + 4;
    if (Math.abs(n.x - lx) < 2) return `M ${s.x} ${s.y} H ${lx} V ${ny}`;
    // Lines turning the same way stack so no two cross: the farther nozzle turns lower.
    const jog = ny + 12 + 9 * (n.x > lx ? h - 1 : heads - h);
    return `M ${s.x} ${s.y} H ${lx} V ${jog} H ${n.x} V ${ny}`;
  };
  // Channel nozzle: every loaded slot runs up its own lane into the nozzle, fanning into the tip.
  const chans = heads === 1 && (props.channels ?? 0) > 1 ? props.channels! : 0;
  const chanSlots = chans ? Object.keys(props.colors).map(Number).sort((a, b) => a - b).filter((k) => k < chans && g?.slots[k]) : [];
  const chanOf = (slot: number) => slot + 1;
  // Each channel runs up its alley lane, around its side of the nozzle, in at the
  // top and down its own channel to the shared tip (like Creality's cutaway).
  const chanPath = (slot: number): string | null => {
    const s = g?.slots[slot];
    const n = g?.nozzles[0];
    if (!g || !s || !n) return null;
    const c = chanOf(slot);
    const gap = Math.min(10, (g.aw - 8) / chans);
    const w = n.right - n.left;
    let lx: number, sx: number, top: number, ex: number, jog: number;
    if (narrow) {
      // One column: every channel comes round the left of the nozzle, nested, the last outermost.
      const k = chans - c;
      lx = g.ax + (k - (chans - 1) / 2) * gap;
      sx = n.left - 7 - k * 6;
      top = n.top - 8 - k * 6;
      ex = n.x + (k - (chans - 1) / 2) * -(w * 0.17);
      jog = n.y + 12 + 7 * (c - 1);
    } else {
      // Two columns: the first half down the left (1, 2), the rest down the right
      // (3, 4). Each side nests around its side of the nozzle, top row outermost.
      const half = Math.ceil(chans / 2);
      const left = c <= half;
      const k = left ? half - c : chans - c; // 0 = innermost
      const pos = left ? c : half + (chans - c + 1); // place across the alley, left to right
      lx = g.ax + (pos - (chans + 1) / 2) * gap;
      sx = left ? n.left - 7 - k * 6 : n.right + 7 + k * 6;
      top = n.top - 8 - k * 6;
      ex = n.x + (pos - (chans + 1) / 2) * (w * 0.17);
      jog = n.y + 12 + 7 * k;
    }
    return `M ${s.x} ${s.y} H ${lx} V ${jog} H ${sx} V ${top} L ${ex} ${n.top + 3} L ${ex + (n.x - ex) * 0.75} ${n.y - 12} L ${n.x} ${n.y - 3}`;
  };
  const activeChan = chans && props.active !== undefined && props.colors[props.active] !== undefined ? props.active : undefined;
  const stubs = g ? Object.entries(props.colors).filter(([k]) => !shown.has(Number(k)) && !chanSlots.includes(Number(k)) && g.slots[Number(k)]) : [];
  const printingNozzle = props.activeNozzle ?? 1;

  return (
    <div className={`feedmap ${heads > 1 ? "multi" : ""} ${chans ? "chanmode" : ""}`} ref={wrap} style={{ ["--alley" as string]: `${Math.max(44, heads * 10 + 16)}px`, ["--chans" as string]: chans }}>
      <div className={`feedmap-nozzles ${heads > 4 ? "many" : heads > 2 ? "some" : ""} ${props.oneHead && heads > 1 ? "onehead" : ""}`} style={{ gridTemplateColumns: heads === 1 ? "auto" : `repeat(${heads}, minmax(0, ${heads > 4 ? 64 : 96}px))`, ...(heads > 1 ? { paddingBottom: 14 + heads * 9 } : {}) }}>
        {props.nozzles.map((n, i) => {
          const slot = chans ? activeChan : want[i];
          const heat = heatOf(n.actual, n.target);
          const fill = heatColor(heat);
          const block = fill ? { fill } : undefined;
          // Still climbing toward a target: glow and pulse.
          const ramping = !!n.target && n.actual !== undefined && n.actual < n.target - 3 && heat > 0;
          const idle = heads > 1 && props.feeding && printingNozzle !== i + 1;
          return (
            <div key={i} className={`feedmap-nozzle ${idle ? "idle" : ""}`} data-nozzle={i + 1} title={[n.label, n.about, n.actual !== undefined ? `${Math.round(n.actual)}°${n.target ? ` → ${Math.round(n.target)}°` : ""}` : ""].filter(Boolean).join(" · ")}>
              <svg className={`feedmap-nozzle-art ${heat > 0 ? "hot" : ""} ${ramping ? "ramping" : ""}`} style={fill ? { ["--heat" as string]: fill } : undefined} viewBox="0 0 30 34" width="30" height="34" aria-hidden preserveAspectRatio="none">
                <rect x="3" y="2" width="24" height="16" rx="3" className="feedmap-heater" style={block} />
                <rect x="10" y="18" width="10" height="5" className="feedmap-heater" style={block} />
                {n.size && <text x="15" y="13.5" textAnchor="middle" className={`feedmap-size ${heat > 0.5 ? "on-hot" : ""}`}>{n.size}</text>}
                <path d="M 9 23 H 21 L 15 32 Z" style={{ fill: slot !== undefined ? props.colors[slot] : "var(--panel-2)" }} className="feedmap-tip" />
              </svg>
              <span className="feedmap-nozzle-text">
                <span className="small feedmap-nozzle-name">{n.label}</span>
                <span className="small feedmap-nozzle-no">{i + 1}</span>
                <b className="small feedmap-t-full">{n.temp ?? "—"}</b>
                <b className="small feedmap-t-short">{n.actual !== undefined ? `${Math.round(n.actual)}°` : "—"}</b>
                {chans > 0 && (
                  <span className="small muted feedmap-chan-note">
                    <svg className="feedmap-gear" viewBox="-10 -10 20 20" width="14" height="14" aria-hidden style={{ transform: `rotate(${(activeChan ?? 0) * 90}deg)` }}>
                      <path d={GEAR} />
                      <circle r="2.4" className="feedmap-gear-hub" />
                    </svg>
                    {chans} channels, one tip
                  </span>
                )}
                {props.warn && <span className="small warn-text feedmap-warn">⚠ {props.warn}</span>}
              </span>
            </div>
          );
        })}
      </div>
      {packed(props.groups).map((pk) =>
        pk.kind === "group" ? (
          <div key={pk.g.key} className="feedmap-group">
            <div className="feedmap-alley" aria-hidden />
            <div className="feedmap-head">
              <b>{pk.g.name}</b> {heads > 1 && <span className="muted small">to nozzle {pk.g.head}</span>} {pk.g.dots}
            </div>
            {pk.g.env && <div className="feedmap-env">{pk.g.env}</div>}
            {(chans ? halves(pk.g.slots) : pk.g.slots.map((s, i): [number, "l" | "r"] => [s, pk.g.slots.length > 1 && i % 2 === 1 ? "r" : "l"])).map(([s, side]) => {
              return (
                <div key={s} className={`feedmap-tile ${side}`} data-slot={s}>
                  {props.tile(s, side, spinFor(side))}
                </div>
              );
            })}
          </div>
        ) : (
          // One spool per feed (a toolchanger's holders): two to a row, each named.
          <div key={pk.gs[0].key} className="feedmap-group">
            <div className="feedmap-alley" aria-hidden />
            {around(pk.gs).map(([x, side]) => {
              return (
                <div key={x.key} className={`feedmap-tile single ${side}`} data-slot={x.slots[0]} style={{ ["--ord" as string]: x.head }}>
                  <div className="feedmap-cap small"><b>{x.name}</b>{heads > 1 && <span className="muted"> · to nozzle {x.head}</span>}</div>
                  {props.tile(x.slots[0], side, spinFor(side))}
                </div>
              );
            })}
          </div>
        ),
      )}
      {g && (
        <svg className="feedmap-svg" width={g.w} height={g.h} viewBox={`0 0 ${g.w} ${g.h}`} aria-hidden>
          {stubs.map(([k, c]) => {
            const s = g.slots[Number(k)];
            const h = props.groups.find((x) => x.slots.includes(Number(k)))?.head ?? 1;
            const d = `M ${s.x} ${s.y} H ${laneX(Math.min(h, heads))}`;
            return (
              <g key={k}>
                <path d={d} className="feedmap-stub-edge" />
                <path d={d} className="feedmap-stub" style={{ stroke: c }} />
              </g>
            );
          })}
          {chans > 0
            ? chanSlots.map((k) => {
                const d = chanPath(k);
                if (!d) return null;
                const on = k === activeChan;
                const ink = feedInk(props.colors[k]);
                return (
                  <g key={k} className={`feedmap-chan ${on ? "on" : ""}`}>
                    <path d={d} className="feedmap-line-edge" />
                    <path d={d} className="feedmap-line" style={{ stroke: props.colors[k] }} />
                    {on && props.feeding && <path d={d} className={`feedmap-flow ink-${ink}${props.reverse ? " reverse" : ""}`} />}
                  </g>
                );
              })
            : want.map((slot, i) => (
                <FeedLine key={i} want={slot} path={(s) => path(s, i + 1)} colors={props.colors} flowing={props.feeding && printingNozzle === i + 1} reverse={props.reverse} />
              ))}
        </svg>
      )}
    </div>
  );
}

/** A small gear with 8 teeth, centered on 0,0. */
const GEAR = (() => {
  const pts: string[] = [];
  for (let i = 0; i < 16; i++) {
    const r = i % 2 ? 6.4 : 9;
    const a1 = ((i - 0.35) * Math.PI) / 8;
    const a2 = ((i + 0.35) * Math.PI) / 8;
    pts.push(`${(r * Math.cos(a1)).toFixed(2)},${(r * Math.sin(a1)).toFixed(2)}`, `${(r * Math.cos(a2)).toFixed(2)},${(r * Math.sin(a2)).toFixed(2)}`);
  }
  return `M ${pts.join(" L ")} Z`;
})();

type Packed = { kind: "group"; g: FeedGroup } | { kind: "singles"; gs: FeedGroup[] };
/** Feeders with one slot each and nothing else to show sit together, two to a row. */
function packed(groups: FeedGroup[]): Packed[] {
  const out: Packed[] = [];
  for (const g of groups) {
    const single = g.slots.length === 1 && !g.env;
    const last = out[out.length - 1];
    if (single && last?.kind === "singles") last.gs.push(g);
    else if (single && groups.filter((x) => x.slots.length === 1 && !x.env).length > 1) out.push({ kind: "singles", gs: [g] });
    else out.push({ kind: "group", g });
  }
  return out;
}

/** First half down the left, the rest down the right, row by row: [1 | 3], [2 | 4]. */
function halves(slots: number[]): [number, "l" | "r"][] {
  const left = slots.slice(0, Math.ceil(slots.length / 2));
  const right = slots.slice(left.length);
  const out: [number, "l" | "r"][] = [];
  left.forEach((s, i) => {
    out.push([s, "l"]);
    if (right[i] !== undefined) out.push([right[i], "r"]);
  });
  return out;
}

/**
 * One-spool feeds placed around the alley like a loop: the first half down the
 * left, the rest up the right. With lanes in nozzle order, no line crosses another.
 */
function around(gs: FeedGroup[]): [FeedGroup, "l" | "r"][] {
  const sorted = [...gs].sort((a, b) => a.head - b.head);
  if (sorted.length < 2) return sorted.map((g) => [g, "l"]);
  const left = sorted.slice(0, Math.ceil(sorted.length / 2));
  const right = sorted.slice(left.length).reverse();
  const out: [FeedGroup, "l" | "r"][] = [];
  left.forEach((g, i) => {
    out.push([g, "l"]);
    if (right[i]) out.push([right[i], "r"]);
  });
  return out;
}

/** One nozzle's line: pulls the old filament back, then runs the new one up. */
function FeedLine(props: { want?: number; path: (slot: number) => string | null; colors: Record<number, string>; flowing: boolean; reverse?: boolean }) {
  const { want } = props;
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
  const d = drawn.slot !== undefined ? props.path(drawn.slot) : null;
  const color = drawn.slot !== undefined ? props.colors[drawn.slot] : undefined;
  if (!d || !color) return null;
  const ink = feedInk(color);
  return (
    <g key={drawn.slot} className={`feedmap-active ${drawn.out ? "out" : ""}`}>
      <path d={d} pathLength={1} className="feedmap-line-edge" />
      <path d={d} pathLength={1} className="feedmap-line" style={{ stroke: color }} />
      {props.flowing && drawn.out && drawn.slot === want && <path d={d} className={`feedmap-flow ink-${ink}${props.reverse ? " reverse" : ""}`} />}
    </g>
  );
}
