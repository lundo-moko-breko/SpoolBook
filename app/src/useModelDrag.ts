import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import {
  HOVER_EXPAND_MS,
  IDLE_DRAG,
  TOUCH_LONG_PRESS_MS,
  advanceDrag,
  beginPendingDrag,
  cancelDrag,
  finishDrag,
  normalizePointerType,
  promoteLongPressDrag,
  resolveBranchTarget,
  type DragActiveState,
  type ModelDragState,
} from "./vaultDrag.pure";

export interface UseModelDragOptions {
  enabled: boolean;
  onDrop: (modelId: string, branchKey: string) => void;
  onExpandBranch?: (branchKey: string) => void;
}

export interface DragStartProps {
  onPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void;
  onClickCapture?: (e: ReactMouseEvent<HTMLElement>) => void;
}

export interface UseModelDragResult {
  dragging: DragActiveState | null;
  dropTargetKey: string | null;
  dragProps: (modelId: string, label: string) => DragStartProps;
}

function hitTestBranch(x: number, y: number) {
  if (typeof document === "undefined" || typeof document.elementFromPoint !== "function") {
    return null;
  }
  return resolveBranchTarget(document.elementFromPoint(x, y));
}

function isNestedInteractiveControl(target: EventTarget | null, currentTarget: EventTarget | null): boolean {
  if (!(target instanceof Element) || !(currentTarget instanceof Element)) return false;
  const control = target.closest("button, a, input, select, textarea");
  return control !== null && control !== currentTarget;
}

/**
 * Pointer-events drag hook for moving Vault models onto tree branches.
 * Replaces HTML5 drag-and-drop so Tauri's native file drop handler does not swallow in-app drops.
 */
export function useModelDrag(options: UseModelDragOptions): UseModelDragResult {
  const { enabled, onDrop, onExpandBranch } = options;

  const [state, setState] = useState<ModelDragState>(IDLE_DRAG);
  const stateRef = useRef<ModelDragState>(IDLE_DRAG);
  const onDropRef = useRef(onDrop);
  const onExpandRef = useRef(onExpandBranch);
  const captureElRef = useRef<HTMLElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const hoverExpandTimerRef = useRef<{ key: string; id: number } | null>(null);
  const suppressClickUntilRef = useRef<number>(0);

  onDropRef.current = onDrop;
  onExpandRef.current = onExpandBranch;

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const clearHoverExpand = useCallback(() => {
    if (hoverExpandTimerRef.current !== null) {
      window.clearTimeout(hoverExpandTimerRef.current.id);
      hoverExpandTimerRef.current = null;
    }
  }, []);

  const releaseCapture = useCallback((pointerId?: number) => {
    const el = captureElRef.current;
    captureElRef.current = null;
    if (el && pointerId !== undefined) {
      try {
        if (el.hasPointerCapture?.(pointerId)) {
          el.releasePointerCapture(pointerId);
        }
      } catch {
        // Element may have unmounted or capture already released.
      }
    }
  }, []);

  const setDragState = useCallback((next: ModelDragState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const resetAll = useCallback(() => {
    const prev = stateRef.current;
    clearLongPress();
    clearHoverExpand();
    releaseCapture(prev.phase === "idle" ? undefined : prev.pointerId);
    if (prev.phase !== "idle") {
      setDragState(cancelDrag());
    }
  }, [clearHoverExpand, clearLongPress, releaseCapture, setDragState]);

  const scheduleHoverExpand = useCallback(
    (target: { key: string; expandable: boolean } | null) => {
      if (!target || !target.expandable || !onExpandRef.current) {
        clearHoverExpand();
        return;
      }
      if (hoverExpandTimerRef.current?.key === target.key) return;
      clearHoverExpand();
      const key = target.key;
      const id = window.setTimeout(() => {
        hoverExpandTimerRef.current = null;
        if (stateRef.current.phase === "dragging" && stateRef.current.targetBranchKey === key) {
          onExpandRef.current?.(key);
        }
      }, HOVER_EXPAND_MS);
      hoverExpandTimerRef.current = { key, id };
    },
    [clearHoverExpand],
  );

  // Sync body class while actively dragging (disables text selection + sets grabbing cursor).
  const isDragging = state.phase === "dragging";
  useEffect(() => {
    if (!isDragging) return;
    document.body.classList.add("vault-dragging");
    return () => {
      document.body.classList.remove("vault-dragging");
    };
  }, [isDragging]);

  // Reset if disabled mid-drag.
  useEffect(() => {
    if (!enabled) resetAll();
  }, [enabled, resetAll]);

  // Global pointer & Escape listeners while pending or actively dragging.
  const active = state.phase !== "idle";
  useEffect(() => {
    if (!active) return;

    const onPointerMove = (e: PointerEvent) => {
      const cur = stateRef.current;
      if (cur.phase === "idle" || e.pointerId !== cur.pointerId) return;

      const hit = hitTestBranch(e.clientX, e.clientY);
      const next = advanceDrag(cur, e.clientX, e.clientY, hit?.key ?? null);

      if (next.phase === "idle") {
        // Touch moved past threshold before long-press fired -> let browser scroll normally.
        resetAll();
        return;
      }

      if (cur.phase === "pending" && next.phase === "dragging") {
        clearLongPress();
        try {
          captureElRef.current?.setPointerCapture?.(e.pointerId);
        } catch {
          // Pointer capture is best-effort.
        }
      }

      if (next.phase === "dragging") {
        e.preventDefault();
        scheduleHoverExpand(hit);
      }
      setDragState(next);
    };

    const onPointerUp = (e: PointerEvent) => {
      const cur = stateRef.current;
      if (cur.phase === "idle" || e.pointerId !== cur.pointerId) return;

      let finalState: ModelDragState = cur;
      if (cur.phase === "dragging") {
        const hit = hitTestBranch(e.clientX, e.clientY);
        finalState = advanceDrag(cur, e.clientX, e.clientY, hit?.key ?? null);
      }

      const { nextState, drop, wasDragging } = finishDrag(finalState);
      clearLongPress();
      clearHoverExpand();
      releaseCapture(e.pointerId);
      setDragState(nextState);

      if (wasDragging) {
        suppressClickUntilRef.current = Date.now() + 300;
      }
      if (drop) {
        onDropRef.current(drop.modelId, drop.branchKey);
      }
    };

    const onPointerCancel = (e: PointerEvent) => {
      const cur = stateRef.current;
      if (cur.phase === "idle" || e.pointerId !== cur.pointerId) return;
      resetAll();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        suppressClickUntilRef.current = Date.now() + 300;
        resetAll();
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active, clearHoverExpand, clearLongPress, releaseCapture, resetAll, scheduleHoverExpand, setDragState]);

  // Cleanup timers on unmount.
  useEffect(() => {
    return () => {
      clearLongPress();
      clearHoverExpand();
      document.body.classList.remove("vault-dragging");
    };
  }, [clearHoverExpand, clearLongPress]);

  const dragProps = useCallback(
    (modelId: string, label: string): DragStartProps => {
      if (!enabled) return {};
      return {
        onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          if (isNestedInteractiveControl(e.target, e.currentTarget)) return;

          clearLongPress();
          clearHoverExpand();
          const pointerType = normalizePointerType(e.pointerType);
          captureElRef.current = e.currentTarget;

          const pending = beginPendingDrag({
            modelId,
            label,
            pointerId: e.pointerId,
            pointerType,
            x: e.clientX,
            y: e.clientY,
          });
          setDragState(pending);

          if (pointerType === "touch") {
            const pointerId = e.pointerId;
            longPressTimerRef.current = window.setTimeout(() => {
              longPressTimerRef.current = null;
              const cur = stateRef.current;
              if (cur.phase !== "pending" || cur.pointerId !== pointerId) return;
              const hit = hitTestBranch(cur.x, cur.y);
              const promoted = promoteLongPressDrag(cur, hit?.key ?? null);
              try {
                captureElRef.current?.setPointerCapture?.(pointerId);
              } catch {
                // Best-effort pointer capture on touch.
              }
              scheduleHoverExpand(hit);
              setDragState(promoted);
            }, TOUCH_LONG_PRESS_MS);
          }
        },
        onClickCapture: (e: ReactMouseEvent<HTMLElement>) => {
          if (Date.now() < suppressClickUntilRef.current) {
            e.preventDefault();
            e.stopPropagation();
          }
        },
      };
    },
    [clearHoverExpand, clearLongPress, enabled, scheduleHoverExpand, setDragState],
  );

  return {
    dragging: state.phase === "dragging" ? state : null,
    dropTargetKey: state.phase === "dragging" ? state.targetBranchKey : null,
    dragProps,
  };
}
