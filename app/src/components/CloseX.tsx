/**
 * The window-style close button every dialog gets: top left on a Mac, top
 * right elsewhere (and on phones). It closes the dialog the same way a click
 * outside it does, so a dialog that's busy stays open. Esc does the same
 * (see `closeTopDialog`).
 */
export default function CloseX() {
  return (
    <button
      type="button"
      className="modal-x"
      aria-label="Close"
      title="Close (Esc)"
      onClick={(e) => {
        e.stopPropagation();
        (e.currentTarget.closest(".overlay") as HTMLElement | null)?.click();
      }}
    >
      ×
    </button>
  );
}

/** Esc closes the dialog on top, like its × does. */
export function closeTopDialog(e: KeyboardEvent): void {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  const all = document.querySelectorAll<HTMLElement>(".overlay");
  const top = all[all.length - 1];
  if (!top) return;
  e.preventDefault();
  top.click();
}

/** Mac desktops keep window controls on the left. */
export const macStyle = /Mac/.test(navigator.platform) && navigator.maxTouchPoints < 2;
