/**
 * Touch screens use one navigation: the bottom dock plus the menu that slides out
 * from the left. That covers phones (any narrow window) and touch tablets: iPads and
 * a foldable phone's big inner screen. Computers keep the sidebar, even in a narrow
 * window wider than a phone.
 *
 * The answer is kept as the `dock` class on <html>, so CSS and code read the same thing.
 */
export const DOCK_QUERY = "(max-width: 599px), (hover: none) and (pointer: coarse) and (max-width: 1400px)";

export const docked = () => typeof document !== "undefined" && document.documentElement.classList.contains("dock");

/** Set the class now, and again when the screen changes (rotation, folding, a keyboard with a trackpad). */
export function watchDock() {
  if (typeof window === "undefined" || !window.matchMedia) return;
  const m = window.matchMedia(DOCK_QUERY);
  const apply = () => {
    const was = docked();
    document.documentElement.classList.toggle("dock", m.matches);
    if (was !== m.matches) window.dispatchEvent(new Event("spoolbook-dock"));
  };
  apply();
  m.addEventListener?.("change", apply);
}
