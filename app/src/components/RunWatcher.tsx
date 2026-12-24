import { useEffect, useRef } from "react";
import { demoBackend } from "@demo-backend";
import { inDemo, inHub, isPreview } from "../api";
import { watchRuns } from "../printRuns";
import { useWorkshop } from "../workshop";

/**
 * Keeps an eye on prints started from SpoolBook and takes their filament off
 * the spools when they end. Only the computer that keeps the library does
 * this (phones and the preview don't), so nothing is taken twice.
 */
export default function RunWatcher() {
  const ws = useWorkshop();
  const spools = useRef(ws.spools);
  spools.current = ws.spools;
  const reload = useRef(ws.reload);
  reload.current = ws.reload;
  useEffect(() => {
    if (inDemo && demoBackend) {
      const demo = demoBackend;
      const t = setInterval(() => {
        demo.printersLive();
        if (demo.consumeSettled()) reload.current();
      }, 2000);
      return () => clearInterval(t);
    }
    if (inHub || isPreview) return;
    let stop = false;
    let running = false;
    const tick = async () => {
      if (running || stop) return;
      running = true;
      try {
        if (await watchRuns(spools.current)) reload.current();
      } catch {
        // The printer or library is busy; next time.
      } finally {
        running = false;
      }
    };
    const t = setInterval(tick, 20000);
    const first = setTimeout(tick, 5000);
    return () => {
      stop = true;
      clearInterval(t);
      clearTimeout(first);
    };
  }, []);
  return null;
}
