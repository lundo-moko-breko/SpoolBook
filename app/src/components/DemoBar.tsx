import { useEffect, useRef } from "react";
import { inDemo } from "../api";
import { nativeLeaveDemo } from "../native";

export function DemoBar() {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!inDemo) return;
    const html = document.documentElement;
    html.classList.add("in-demo");
    const syncHeight = () => {
      const h = ref.current?.offsetHeight || 40;
      html.style.setProperty("--demo-bar-total", `${h}px`);
    };
    syncHeight();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && ref.current) {
      ro = new ResizeObserver(syncHeight);
      ro.observe(ref.current);
    }
    window.addEventListener("resize", syncHeight);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", syncHeight);
      html.classList.remove("in-demo");
      html.style.removeProperty("--demo-bar-total");
    };
  }, []);

  if (!inDemo) return null;

  const leave = () => {
    try {
      window.localStorage.clear();
      window.sessionStorage.clear();
    } catch {
      // ignore
    }
    const leaveDemo = nativeLeaveDemo();
    if (leaveDemo) {
      void leaveDemo();
    } else {
      window.location.reload();
    }
  };

  return (
    <div ref={ref} className="demo-bar" role="region" aria-label="Demo mode">
      <span className="demo-bar-text">Demo. Nothing here is real or saved.</span>
      <button type="button" className="demo-bar-leave" onClick={leave}>
        Leave the demo
      </button>
    </div>
  );
}
