// Live animated <canvas> camera for the standalone SpoolBook demo build.
// - Draws the sample G-code model growing layer by layer with a moving print head.
// - Caps animation at <= 30 fps.
// - Pauses completely when `document.hidden` is true.
// - Under `prefers-reduced-motion: reduce`, shows a still picture updating every ~5%.
// - Registers its canvas with `demoBackend.setFrameCapture` so "Save picture" works.

import { useEffect, useRef } from "react";
import { demoBackend } from "@demo-backend";
import type { Live } from "../types";
import { renderDemoCameraFrame } from "./renderGcodeFrame";

export interface DemoCameraCanvasProps {
  printerId: string;
  nickname: string;
  live: Live;
  className?: string;
  compact?: boolean;
  fullscreen?: boolean;
  style?: React.CSSProperties;
}

const MIN_FRAME_MS = 34; // ~29.4 fps cap (strictly <= 30 fps)

export default function DemoCameraCanvas(props: DemoCameraCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const width = props.compact ? 480 : 640;
    const height = props.compact ? 270 : 360;
    canvas.width = width;
    canvas.height = height;

    // Register frame capturer for "Save picture" (skip for secondary fullscreen instance if needed,
    // or always provide the crispest frame while mounted).
    const capture = () => {
      try {
        return canvas.toDataURL("image/png");
      } catch {
        return null;
      }
    };
    if (!props.fullscreen) {
      demoBackend?.setFrameCapture(props.printerId, capture);
    }

    const mq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    let reducedMotion = mq?.matches ?? false;
    let rafId = 0;
    let pollId: ReturnType<typeof setInterval> | null = null;
    let lastDrawMs = 0;
    let lastReducedBucket = -1;
    let lastStateKey = "";

    const drawOnce = (ts: number, force = false) => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const cur = propsRef.current;
      const info = demoBackend?.activePrintInfo(cur.printerId) ?? null;
      const light = cur.live.light ?? true;
      const offline = !cur.live.online || cur.live.state === "offline";

      if (reducedMotion && !force) {
        const bucket = info ? Math.floor(info.progress * 20) : -1; // updates every 5%
        const stateKey = `${offline}|${light}|${info?.state ?? "idle"}|${info?.modelId ?? ""}`;
        if (bucket === lastReducedBucket && stateKey === lastStateKey) return;
        lastReducedBucket = bucket;
        lastStateKey = stateKey;
      }

      renderDemoCameraFrame(ctx, {
        width,
        height,
        nickname: cur.nickname,
        light,
        offline,
        info,
        phaseSec: ts / 1000,
      });
    };

    const stopLoop = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (pollId) {
        clearInterval(pollId);
        pollId = null;
      }
    };

    const tick = (ts: number) => {
      rafId = 0;
      if (document.hidden || reducedMotion) return;
      if (ts - lastDrawMs >= MIN_FRAME_MS) {
        lastDrawMs = ts;
        drawOnce(ts, true);
      }
      rafId = requestAnimationFrame(tick);
    };

    const startLoop = () => {
      stopLoop();
      if (document.hidden) return;
      drawOnce(performance.now(), true);
      if (reducedMotion) {
        // Still picture: check every 1.5s and only redraw when progress crosses a 5% step or state changes.
        pollId = setInterval(() => {
          if (!document.hidden) drawOnce(performance.now(), false);
        }, 1500);
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };

    const onVisibility = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };
    const onMotionChange = () => {
      reducedMotion = mq?.matches ?? false;
      startLoop();
    };

    document.addEventListener("visibilitychange", onVisibility);
    mq?.addEventListener?.("change", onMotionChange);
    startLoop();

    return () => {
      stopLoop();
      document.removeEventListener("visibilitychange", onVisibility);
      mq?.removeEventListener?.("change", onMotionChange);
      if (!props.fullscreen) {
        demoBackend?.setFrameCapture(props.printerId, null);
      }
    };
  }, [props.printerId, props.compact, props.fullscreen]);

  // Redraw immediately when light or online status toggles.
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const info = demoBackend?.activePrintInfo(props.printerId) ?? null;
    renderDemoCameraFrame(ctx, {
      width: canvas.width,
      height: canvas.height,
      nickname: props.nickname,
      light: props.live.light ?? true,
      offline: !props.live.online || props.live.state === "offline",
      info,
    });
  }, [props.printerId, props.nickname, props.live.light, props.live.online, props.live.state]);

  return (
    <canvas
      ref={canvasRef}
      className={props.className ? `demo-camera-canvas ${props.className}` : "demo-camera-canvas"}
      aria-label={`${props.nickname} demo camera`}
      style={props.style}
    />
  );
}
