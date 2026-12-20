import { useEffect, useRef, useState } from "react";
import { onBackChange, topBack } from "../phoneBack";

/** The open dialogs, newest last. */
const overlays = () => [...document.querySelectorAll<HTMLElement>(".overlay")];

/**
 * Back, at the far right of the phone's top bar: closes the open dialog, else
 * leaves the view a page opened (a Vault model, a printer's details). With a
 * dialog open the bar stays on top and the dialog starts below it, so its own
 * × can't end up hidden under the bar.
 */
export default function PhoneBack() {
  const ref = useRef<HTMLButtonElement>(null);
  const [, tick] = useState(0);
  const [dialog, setDialog] = useState(false);
  useEffect(() => onBackChange(() => tick((n) => n + 1)), []);
  useEffect(() => {
    const root = document.documentElement;
    const bar = ref.current?.closest<HTMLElement>(".phone-bar");
    const look = () => {
      const open = overlays().length > 0;
      setDialog(open);
      // Only where the bar shows (phones and the touch dock), never on a computer.
      root.classList.toggle("bar-over-dialogs", open && !!bar && bar.offsetHeight > 0);
      if (bar) root.style.setProperty("--phone-bar-h", `${bar.offsetHeight}px`);
    };
    const mo = new MutationObserver(look);
    mo.observe(document.body, { childList: true, subtree: true });
    const ro = bar ? new ResizeObserver(look) : null;
    if (bar) ro!.observe(bar);
    look();
    return () => {
      mo.disconnect();
      ro?.disconnect();
      root.classList.remove("bar-over-dialogs");
    };
  }, []);
  const back = topBack();
  const phoneBack = () => document.querySelector<HTMLElement>(".main .phone-back");
  if (!dialog && !back && !phoneBack()) return <button ref={ref} className="phone-back-btn" hidden aria-hidden="true" />;
  const go = () => {
    const top = overlays().pop();
    if (top) {
      // The same as tapping outside the dialog, or its ×: a busy dialog stays.
      top.click();
      return;
    }
    if (back) return back();
    phoneBack()?.click();
  };
  return (
    <button ref={ref} className="phone-back-btn" onClick={go} aria-label="Back">
      <span aria-hidden="true">‹</span> Back
    </button>
  );
}
