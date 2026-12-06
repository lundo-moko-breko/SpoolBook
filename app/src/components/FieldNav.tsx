import { useEffect, useState } from "react";

const FIELDS = 'input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])';
const touch = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;

/** The fields around the one in use: in the open dialog, else on the page. */
function fieldsNear(el: Element): HTMLElement[] {
  const scope = el.closest(".modal, .drawer, .flow, .main") ?? document.body;
  return [...scope.querySelectorAll<HTMLElement>(FIELDS)].filter((x) => x.offsetParent !== null || x === el);
}

/** With no keyboard up, sit just above the dialog's Save / Cancel row. */
function aboveFoot(el: Element) {
  const foot = el.closest(".modal, .drawer")?.querySelector(".modal-foot");
  return foot ? Math.max(0, window.innerHeight - foot.getBoundingClientRect().top) : 0;
}

/**
 * On a phone, while typing: a bar just above the keyboard with Previous,
 * Next and Done, and the field you're in kept in view above the keyboard.
 */
export default function FieldNav() {
  const [field, setField] = useState<HTMLElement | null>(null);
  const [bottom, setBottom] = useState(0);
  const [squeezed, setSqueezed] = useState(false);

  useEffect(() => {
    if (!touch()) return;
    const onFocus = (e: FocusEvent) => {
      const t = e.target as HTMLElement;
      if (!t.matches?.(FIELDS)) return;
      setField(t);
      // Wait for the keyboard, then bring the field into view above it.
      setTimeout(() => t.scrollIntoView({ block: "center", behavior: "smooth" }), 320);
    };
    const onBlur = () => setTimeout(() => {
      const a = document.activeElement as HTMLElement | null;
      if (!a || !a.matches?.(FIELDS)) setField(null);
    }, 50);
    const vv = window.visualViewport;
    // The tallest the window has been at this width. In the iPhone app the
    // keyboard shrinks the whole window instead of covering it.
    const tallest = new Map<number, number>();
    const place = () => {
      const w = window.innerWidth, h = window.innerHeight;
      tallest.set(w, Math.max(tallest.get(w) ?? 0, h));
      setSqueezed(h < (tallest.get(w) ?? h) - 120);
      if (!vv) return;
      setBottom(Math.max(0, h - (vv.offsetTop + vv.height)));
    };
    window.addEventListener("resize", place);
    place();
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onBlur);
    vv?.addEventListener("resize", place);
    vv?.addEventListener("scroll", place);
    return () => {
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onBlur);
      vv?.removeEventListener("resize", place);
      vv?.removeEventListener("scroll", place);
      window.removeEventListener("resize", place);
    };
  }, []);

  // Only while the on-screen keyboard is up (it covers or shrinks the page),
  // or on a pull-down, which has no keyboard but is still part of the form.
  const keyboard = bottom >= 80 || squeezed;
  if (!field || !(keyboard || (field.tagName === "SELECT" && field.closest(".modal, .drawer, .flow")))) return null;
  const list = fieldsNear(field);
  const i = list.indexOf(field);
  const go = (d: number) => {
    const next = list[i + d];
    if (!next) return;
    next.focus();
    // A pull-down opens its list straight away, where the browser allows it.
    if (next instanceof HTMLSelectElement) {
      try { (next as HTMLSelectElement & { showPicker?: () => void }).showPicker?.(); } catch { /* not allowed here */ }
    }
  };
  // Keep the keyboard up while moving between fields.
  const keep = (e: React.PointerEvent) => e.preventDefault();
  return (
    <div className="field-nav" style={{ bottom: keyboard ? bottom : aboveFoot(field) }} onPointerDown={keep}>
      <button onClick={() => go(-1)} disabled={i <= 0} aria-label="Previous field">‹ Prev</button>
      <button onClick={() => go(1)} disabled={i < 0 || i >= list.length - 1} aria-label="Next field">Next ›</button>
      <span className="field-nav-gap" />
      <button className="done" onClick={() => field.blur()}>Done</button>
    </div>
  );
}
