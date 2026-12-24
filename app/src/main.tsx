import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { applyAppearance, loadAppearance } from "./theme";
import { closeTopDialog, macStyle } from "./components/CloseX";
import { watchDock } from "./dock";
import { fillInColorMix } from "./colorMix";
import { inDemo } from "./api";

// In the standalone demo, keep localStorage and sessionStorage strictly in memory
// so nothing persists across sessions or reloads.
function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(key: string) { return store.has(String(key)) ? store.get(String(key))! : null; },
    key(index: number) { return [...store.keys()][index] ?? null; },
    removeItem(key: string) { store.delete(String(key)); },
    setItem(key: string, value: string) { store.set(String(key), String(value)); },
  };
}

if (inDemo && typeof window !== "undefined") {
  try {
    Object.defineProperty(window, "localStorage", { value: createMemoryStorage(), configurable: true });
    Object.defineProperty(window, "sessionStorage", { value: createMemoryStorage(), configurable: true });
  } catch {
    try {
      window.localStorage.clear();
      window.sessionStorage.clear();
    } catch {
      // ignore
    }
  }
}

// Before the first paint, so the chosen theme doesn't flash.
applyAppearance(loadAppearance());
// Older Macs can't mix colors in CSS; the app is still usable if this fails.
fillInColorMix().catch(() => {});
// Also before it: touch screens get the bottom dock instead of the sidebar.
watchDock();

// Dialogs: Esc closes the one on top, and the × sits where this computer's windows keep it.
if (typeof window !== "undefined") {
  document.documentElement.classList.toggle("mac", macStyle);
  window.addEventListener("keydown", closeTopDialog);
}

// On a phone, keep the page fitted to the screen: when the screen rotates or
// resizes and a leftover pinch-zoom stays stuck, snap the viewport scale back.
if (typeof window !== "undefined") {
  let timer: number | undefined;
  let raf: number | undefined;
  const snap = () => {
    const scale = window.visualViewport?.scale ?? 1;
    if (Math.abs(scale - 1) < 0.01) return;
    const meta = document.querySelector('meta[name="viewport"]');
    if (!meta) return;
    const was = meta.getAttribute("content") ?? "";
    const base = was.replace(/,?\s*(initial|maximum)-scale=[^,]*/g, "");
    meta.setAttribute("content", `${base}, initial-scale=1.0, maximum-scale=1.0`);
    if (raf !== undefined) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      raf = undefined;
      meta.setAttribute("content", was);
    });
  };
  const onOrientation = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    // orientationchange can fire before iOS/Android updates innerWidth and visualViewport.scale.
    timer = window.setTimeout(snap, 150);
  };
  window.addEventListener("resize", snap);
  window.addEventListener("orientationchange", onOrientation);
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
