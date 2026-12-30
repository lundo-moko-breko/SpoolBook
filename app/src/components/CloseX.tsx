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
        {/* Two halves of a window: arrows out to the corners to fill it, in to the middle to go back. */}
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
          {[0, 180].map((turn) => (
            <g key={turn} transform={`rotate(${turn} 12 12)`}>
              <path className="modal-full-half" d="M1 1h18.5L1 19.5z" />
              <path className="modal-full-arrow" d={full ? "M9.6 9.6H3.4l2-2L2.6 4.8l2.2-2.2 2.8 2.8 2-2z" : "M2.8 2.8H9l-2 2 2.8 2.8-2.2 2.2L4.8 7l-2 2z"} />
            </g>
          ))}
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
