import { useEffect, useRef } from "react";
import { demoBackend } from "@demo-backend";
import { inDemo } from "../api";
import { useWorkshop } from "../workshop";

/**
 * The demo's printers end their prints here. Real ones are closed, and their
 * filament taken off the spools, by the computer that keeps the library
 * (runs.rs), whether its window is open or not.
 */
export default function RunWatcher() {
  const reload = useRef(useWorkshop().reload);
  reload.current = useWorkshop().reload;
  useEffect(() => {
    if (!inDemo || !demoBackend) return;
    const demo = demoBackend;
    const t = setInterval(() => {
      demo.printersLive();
      if (demo.consumeSettled()) reload.current();
    }, 2000);
    return () => clearInterval(t);
  }, []);
  return null;
}
