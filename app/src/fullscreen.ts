import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Shared full-screen controller for Monitor, a printer's page, and All cameras.
 * - Uses the Fullscreen API when available, falling back cleanly to filling the web view.
 * - Hides the top bar, menu, tab bar, and phone connection bar (`html.monitor-fullscreen`).
 * - Keeps the screen awake via Wake Lock while active.
 * - Leaves full screen on Esc or Android Back (`popstate`).
 */
export function useFullscreen(initial = false): [boolean, (on: boolean) => void] {
  const [full, setFull] = useState(initial);
  const pushedRef = useRef(false);

  const set = useCallback(async (on: boolean) => {
    setFull(on);
    try {
      if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen?.();
      if (!on && document.fullscreenElement) await document.exitFullscreen?.();
    } catch {
      /* web views without Fullscreen API just fill the window */
    }
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("monitor-fullscreen", full);
    return () => {
      document.documentElement.classList.remove("monitor-fullscreen");
    };
  }, [full]);

  useEffect(() => {
    const onFs = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void set(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, set]);

  // Android Back button: push a dummy history entry on enter and exit full screen on popstate.
  useEffect(() => {
    if (!full) {
      if (pushedRef.current) {
        pushedRef.current = false;
        if (window.history.state?.__sbFull) {
          window.history.back();
        }
      }
      return;
    }
    if (!pushedRef.current) {
      pushedRef.current = true;
      try {
        window.history.pushState({ ...(window.history.state ?? {}), __sbFull: true }, "");
      } catch {
        /* ignore in restricted contexts */
      }
    }
    const onPop = () => {
      if (pushedRef.current) {
        pushedRef.current = false;
        setFull(false);
        if (document.fullscreenElement) {
          document.exitFullscreen?.().catch(() => {});
        }
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [full]);

  // Keep the screen awake while viewing cameras full screen.
  useEffect(() => {
    if (!full) return;
    type Lock = { release: () => Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<Lock> } };
    let lock: Lock | undefined;
    const get = () => {
      if (document.visibilityState === "visible") nav.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    };
    get();
    document.addEventListener("visibilitychange", get);
    return () => {
      document.removeEventListener("visibilitychange", get);
      lock?.release().catch(() => {});
    };
  }, [full]);

  return [full, (on: boolean) => { void set(on); }];
}
