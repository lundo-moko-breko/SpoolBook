import { useEffect, useRef, useState } from "react";
import { hubLink, inHub, onHubLink, pingHub, reconnectHub, refreshHub, type HubLinkState } from "../api";
import { shouldDeferHubReload } from "../hubLink.pure";
import { native } from "../native";
import { useWorkshop } from "../workshop";

/** How long ago, in words: "just now", "2 min ago". */
const ago = (t?: number) => {
  if (!t) return "never";
  const s = Math.round((Date.now() - t) / 1000);
  return s < 20 ? "just now" : s < 90 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
};

/**
 * On a phone using a Hub: a dot that says whether the Hub is reachable right
 * now (green), being checked (grey), or not (red), with details on tap. It
 * checks every 20 seconds while the app is open, and reloads when the Hub
 * comes back.
 */
export default function HubLink(props: { compact?: boolean; inSidebar?: boolean }) {
  const ws = useWorkshop();
  const [l, setL] = useState<HubLinkState>(hubLink);
  const [open, setOpen] = useState(false);
  const [, tick] = useState(0);
  const spacerRef = useRef<HTMLSpanElement | null>(null);
  const hiddenByNative = !!native()?.connectionButton;

  // Keep polling and reloading even when the native app draws the button.
  useEffect(() => {
    if (!inHub) return;
    let was = hubLink().state;
    let pendingReload = false;
    const off = onHubLink((n) => {
      setL(n);
      if (n.state === "online" && was === "offline") {
        if (shouldDeferHubReload(document.activeElement as HTMLElement | null)) pendingReload = true;
        else ws.reload().catch(() => {});
      }
      was = n.state;
    });
    const onBlur = () => {
      if (!pendingReload) return;
      window.setTimeout(() => {
        if (!pendingReload || shouldDeferHubReload(document.activeElement as HTMLElement | null)) return;
        pendingReload = false;
        ws.reload().catch(() => {});
      }, 0);
    };
    const check = () => document.visibilityState === "visible" && pingHub();
    check();
    const t = setInterval(() => { check(); tick((x) => x + 1); }, l.state === "offline" ? 10000 : 20000);
    // Back in front or a new network: old connections may be dead, so drop them first.
    const fresh = () => document.visibilityState === "visible" && refreshHub();
    document.addEventListener("focusout", onBlur);
    document.addEventListener("visibilitychange", fresh);
    window.addEventListener("online", fresh);
    return () => {
      off();
      clearInterval(t);
      document.removeEventListener("focusout", onBlur);
      document.removeEventListener("visibilitychange", fresh);
      window.removeEventListener("online", fresh);
    };
  }, [ws, l.state]);

  // Tell the native app where the phone-bar spacer is so it never covers page buttons.
  useEffect(() => {
    if (!hiddenByNative || props.inSidebar) return;
    const report = native()?.connectionButtonRoom;
    if (!report) return;
    const el = spacerRef.current;
    if (!el) return;
    let last = "null";
    const send = () => {
      const r = el.getBoundingClientRect();
      // Nothing to show while the bar is hidden, or while a dialog, the menu or a full-screen
      // camera lies over it: the app's button would float on top of that.
      const free = r.width > 0 && r.height > 0 && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el;
      const room = free ? { right: Math.max(0, window.innerWidth - r.right), top: Math.max(0, r.top), height: r.height } : null;
      const now = JSON.stringify(room);
      if (now === last) return;
      last = now;
      report(room);
    };
    const look = setInterval(send, 300);
    send();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(send) : null;
    ro?.observe(el);
    if (el.parentElement) ro?.observe(el.parentElement);
    window.addEventListener("resize", send);
    return () => {
      clearInterval(look);
      ro?.disconnect();
      window.removeEventListener("resize", send);
      report(null);
    };
  }, [hiddenByNative, props.inSidebar]);

  if (hiddenByNative) return props.inSidebar ? null : <span className="hub-link-spacer" ref={spacerRef} aria-hidden="true" />;
  if (!inHub) return null;
  const name = ws.status?.library?.name ?? "the Hub";
  const label = l.state === "online" ? "Connected" : l.state === "offline" ? "Offline" : "Checking…";
  return (
    <span className="hub-link-wrap">
      <button className={`hub-link ${l.state}`} onClick={() => setOpen(!open)} aria-label={`Hub: ${label}`} title={`Hub: ${label}`}>
        <span className="hub-dot" />
        {(!props.compact || l.state === "offline") && <span>{label}</span>}
      </button>
      {open && (
        <div className="hub-pop" role="dialog">
          <b>{l.state === "online" ? `Connected to ${name}` : l.state === "offline" ? `Can't reach ${name}` : "Checking the Hub…"}</b>
          <span className="small muted">Last heard from it {ago(l.at)}.</span>
          {l.state === "offline" && (
            <span className="small">Changes can't be saved until it's back. Check that the computer running the Hub is on and this phone is on the same network.{l.error ? ` (${l.error})` : ""}</span>
          )}
          <span className="row">
            <button className="btn" onClick={() => refreshHub()}>Check now</button>
            <button className="btn" onClick={() => reconnectHub()} title="Drop the connection and open the Hub again, at whichever address answers now">Reconnect</button>
          </span>
        </div>
      )}
    </span>
  );
}
