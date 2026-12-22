import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { applyAppearance, loadAppearance } from "./theme";
import { closeTopDialog, macStyle } from "./components/CloseX";
import { watchDock } from "./dock";
import { fillInColorMix } from "./colorMix";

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

// On a phone, keep the page fitted to the screen: when the screen size changes
// (rotation, a foldable's inner/outer screen), set the viewport again so a
// leftover zoom snaps back.
if (typeof window !== "undefined") {
  let w = window.innerWidth;
  const refit = () => {
    if (window.innerWidth === w && (window.visualViewport?.scale ?? 1) === 1) return;
    w = window.innerWidth;
    const meta = document.querySelector('meta[name="viewport"]');
    if (!meta) return;
    const was = meta.getAttribute("content") ?? "";
    meta.setAttribute("content", was.replace(/,?\s*initial-scale=[^,]*/, "") + ", initial-scale=1.0");
    requestAnimationFrame(() => meta.setAttribute("content", was));
  };
  window.addEventListener("resize", refit);
  window.addEventListener("orientationchange", refit);
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
