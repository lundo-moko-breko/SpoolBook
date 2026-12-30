/**
 * The window-style close button every dialog gets: top left on a Mac, top
 * right elsewhere (and on phones). It closes the dialog the same way a click
 * outside it does, so a dialog that's busy stays open. Esc does the same
 * (see `closeTopDialog`).
 */
export default function CloseX(props: {
  /** For dialogs that can fill the window: whether this one does now, and how to change it. */
  full?: boolean;
  onFull?: (on: boolean) => void;
}) {
  const x = (
    <button
      type="button"
      className="modal-x"
      aria-label="Close"
      title={props.full ? "Close" : "Close (Esc)"}
      onClick={(e) => {
        e.stopPropagation();
        (e.currentTarget.closest(".overlay") as HTMLElement | null)?.click();
      }}
    >
      ×
    </button>
  );
  const { full, onFull } = props;
  if (!onFull) return x;
  const label = full ? "Back to a sheet (Esc)" : "Fill the window";
  return (
    <div className="modal-corner">
      {x}
      <button type="button" className="modal-full" aria-label={full ? "Back to a sheet" : "Fill the window"} title={label} onClick={() => onFull(!full)}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {/* Two windows to go back to a sheet, arrows to the corners to fill the window. */}
          <path d={full ? "M2 5.5h8.5V14H2zM5.5 5.5V2H14v8.5h-3.5" : "M9.5 2H14v4.5M14 2 9.2 6.8M6.5 14H2V9.5M2 14l4.8-4.8"} />
        </svg>
      </button>
    </div>
  );
}

/** The class for the overlay of a dialog that can fill the window. */
export const overlayClass = (full: boolean) => `overlay center${full ? " full-window" : ""}`;

/** Esc closes the dialog on top, like its × does. One that fills the window goes back to a sheet first. */
export function closeTopDialog(e: KeyboardEvent): void {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  const all = document.querySelectorAll<HTMLElement>(".overlay");
  const top = all[all.length - 1];
  if (!top) return;
  e.preventDefault();
  const back = top.classList.contains("full-window") ? top.querySelector<HTMLElement>(".modal-full") : null;
  (back ?? top).click();
}

/** Mac desktops keep window controls on the left. */
export const macStyle = /Mac/.test(navigator.platform) && navigator.maxTouchPoints < 2;
