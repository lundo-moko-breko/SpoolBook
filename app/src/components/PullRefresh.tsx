import { useEffect, useRef, useState } from "react";
import { inHub, reconnectHub, refreshHub } from "../api";

/** How far to pull (px) before letting go refreshes. */
const PULL = 70;

/** The page's scroller: the main area on the desktop layout, the page itself on a phone. */
function atTop(el: HTMLElement): boolean {
  for (let a: HTMLElement | null = el; a; a = a.parentElement) {
    if (a.scrollTop > 0) return false;
  }
  return (document.scrollingElement?.scrollTop ?? 0) <= 0;
}

/**
 * Pull down from the top to refresh: drops stuck calls, checks the Hub again
 * (the iPhone app or the browser opens it afresh if it doesn't answer), then
 * reloads what the page shows. Only starts when the page is scrolled to the top.
 */
export default function PullRefresh(props: { onRefresh: () => Promise<void> | void; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const start = useRef<{ y: number; x: number } | null>(null);
  const [pull, setPull] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!note || busy) return;
    const t = setTimeout(() => setNote(null), 2500);
    return () => clearTimeout(t);
  }, [note, busy]);

  const run = async () => {
    setBusy(true);
    setNote("Refreshing…");
    try {
      if (inHub) {
        const ok = await refreshHub();
        if (!ok) {
          setNote("Can't reach the Hub. Connecting again…");
          reconnectHub();
          return;
        }
      }
      await props.onRefresh();
      setNote(inHub ? `Connected to ${location.host}` : "Up to date");
    } catch (e) {
      setNote(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      ref={box}
      className="pull-refresh"
      onTouchStart={(e) => {
        const t = e.touches[0];
        start.current = e.touches.length === 1 && !busy && box.current && atTop(box.current) ? { y: t.clientY, x: t.clientX } : null;
      }}
      onTouchMove={(e) => {
        if (!start.current) return;
        const t = e.touches[0];
        const dy = t.clientY - start.current.y;
        // A sideways swipe or a scroll up isn't a pull.
        if (dy <= 0 || Math.abs(t.clientX - start.current.x) > dy) return setPull(0);
        setPull(Math.min(110, dy * 0.6));
      }}
      onTouchEnd={() => {
        if (start.current && pull >= PULL) run();
        start.current = null;
        setPull(0);
      }}
      onTouchCancel={() => {
        start.current = null;
        setPull(0);
      }}
    >
      <div className={`pull-refresh-note ${pull || note ? "on" : ""}`} style={pull ? { height: pull } : undefined} aria-live="polite">
        {pull ? (pull >= PULL ? "Let go to refresh" : "Pull to refresh") : note}
      </div>
      {props.children}
    </div>
  );
}
