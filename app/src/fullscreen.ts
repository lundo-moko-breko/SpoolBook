import { useCallback, useEffect, useRef, useState } from "react";

type NativeBridge = { fullScreen?: (on: boolean) => void };
const native = () => (window as { spoolbookNative?: NativeBridge }).spoolbookNative;

let nextToken = 1;

/**
 * Shared full-screen controller for Monitor, a printer's page, and All cameras.
 * - Uses the Fullscreen API when available, falling back cleanly to filling the web view.
 * - Hides the top bar, menu, tab bar, and phone connection bar (`html.monitor-fullscreen`).
 * - Tells the Android app (`spoolbookNative.fullScreen`) so Back leaves full screen instead of closing the app.
 * - Keeps the screen awake via Wake Lock while active.
 * - Exits browser full screen if the page unmounts (navigating to another page).
 * - Scopes `popstate` strictly to the history entry pushed when entering full screen.
 */
export function useFullscreen(initial = false): [boolean, (on: boolean) => void] {
  const [full, setFull] = useState(initial);
  const pushedTokenRef = useRef<number | null>(null);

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
    native()?.fullScreen?.(full);
    return () => {
      document.documentElement.classList.remove("monitor-fullscreen");
      native()?.fullScreen?.(false);
    };
  }, [full]);

  // Leaving the page while in browser full screen must also exit browser full screen.
  useEffect(() => {
    return () => {
      if (document.fullscreenElement) {
        document.exitFullscreen?.().catch(() => {});
      }
      document.documentElement.classList.remove("monitor-fullscreen");
      native()?.fullScreen?.(false);
    };
  }, []);

  useEffect(() => {
    const onFs = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    const onNativeBack = () => {
      void set(false);
    };
    document.addEventListener("fullscreenchange", onFs);
    window.addEventListener("spoolbook-exit-fullscreen", onNativeBack);
    return () => {
      document.removeEventListener("fullscreenchange", onFs);
      window.removeEventListener("spoolbook-exit-fullscreen", onNativeBack);
    };
  }, [set]);

  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void set(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, set]);

  // Only treat popstate as "exit full screen" when the entry being left is our own full-screen entry.
  useEffect(() => {
    if (!full) {
      const tok = pushedTokenRef.current;
      pushedTokenRef.current = null;
      if (tok !== null && window.history.state?.__sbFullToken === tok) {
        window.history.back();
      }
      return;
    }
    if (pushedTokenRef.current === null) {
      const tok = nextToken++;
      pushedTokenRef.current = tok;
      try {
        window.history.pushState({ ...(window.history.state ?? {}), __sbFullToken: tok }, "");
      } catch {
        /* ignore in restricted contexts */
      }
    }
    const onPop = (ev: PopStateEvent) => {
      const tok = pushedTokenRef.current;
      if (tok === null) return;
      const curTok = ev.state?.__sbFullToken;
      // Only leave full screen when we popped off our own entry (not when navigating between sub-views).
      if (curTok !== tok) {
        pushedTokenRef.current = null;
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
