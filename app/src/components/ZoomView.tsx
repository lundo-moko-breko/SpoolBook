import { useEffect, useRef, useState } from "react";
import { portal } from "./portal";

/**
 * A picture full screen, with its own pinch and drag zoom (the page itself
 * doesn't zoom, so it can't get stuck zoomed in). Double-tap or double-click
 * switches between fit and 2x; Esc or ✕ closes.
 */
export default function ZoomView(props: { src: string; alt: string; onClose: () => void; children?: React.ReactNode; media?: React.ReactNode }) {
  const [z, setZ] = useState({ s: 1, x: 0, y: 0 });
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<{ d: number; s: number; cx: number; cy: number; x: number; y: number } | null>(null);
  const lastTap = useRef(0);

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [props]);

  const clamp = (s: number) => Math.min(6, Math.max(1, s));
  const begin = () => {
    const p = [...pts.current.values()];
    if (p.length === 0) return (start.current = null);
    const cx = p.reduce((a, b) => a + b.x, 0) / p.length;
    const cy = p.reduce((a, b) => a + b.y, 0) / p.length;
    const d = p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0;
    start.current = { d, s: z.s, cx, cy, x: z.x, y: z.y };
  };

  return portal(
    <div className="zoom-view" role="dialog" aria-label={props.alt}>
      <div
        className="zoom-stage"
        onPointerDown={(e) => {
          (e.target as Element).setPointerCapture?.(e.pointerId);
          pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          begin();
          if (pts.current.size === 1) {
            const now = Date.now();
            if (now - lastTap.current < 300) setZ((o) => (o.s > 1 ? { s: 1, x: 0, y: 0 } : { s: 2, x: 0, y: 0 }));
            lastTap.current = now;
          }
        }}
        onPointerMove={(e) => {
          if (!pts.current.has(e.pointerId)) return;
          pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          const st = start.current;
          if (!st) return;
          const p = [...pts.current.values()];
          const cx = p.reduce((a, b) => a + b.x, 0) / p.length;
          const cy = p.reduce((a, b) => a + b.y, 0) / p.length;
          const s = p.length > 1 && st.d > 0 ? clamp((st.s * Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y)) / st.d) : st.s;
          setZ(s === 1 ? { s, x: 0, y: 0 } : { s, x: st.x + cx - st.cx, y: st.y + cy - st.cy });
        }}
        onPointerUp={(e) => { pts.current.delete(e.pointerId); begin(); }}
        onPointerCancel={(e) => { pts.current.delete(e.pointerId); begin(); }}
        onWheel={(e) => setZ((o) => { const s = clamp(o.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15)); return s === 1 ? { s, x: 0, y: 0 } : { ...o, s }; })}
      >
        {props.media ? (
          <div className="zoom-media" style={{ transform: `translate(${z.x}px, ${z.y}px) scale(${z.s})` }}>
            {props.media}
          </div>
        ) : (
          <img src={props.src} alt={props.alt} draggable={false} style={{ transform: `translate(${z.x}px, ${z.y}px) scale(${z.s})` }} />
        )}
      </div>
      {props.children}
      <div className="zoom-bar">
        {z.s > 1 && <button className="btn" onClick={() => setZ({ s: 1, x: 0, y: 0 })}>Fit</button>}
        <button className="btn" onClick={props.onClose} aria-label="Close full screen">✕</button>
      </div>
    </div>,
  );
}
