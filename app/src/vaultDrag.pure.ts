/** Pure pointer-drag state machine and hit-target helpers for Vault models. */

export const DRAG_THRESHOLD_PX = 6;
export const HOVER_EXPAND_MS = 600;
export const TOUCH_LONG_PRESS_MS = 350;

export const BRANCH_KEY_ATTR = "data-vault-branch-key";
export const BRANCH_EXPANDABLE_ATTR = "data-vault-branch-expandable";

export type DragPointerType = "mouse" | "pen" | "touch";

export interface DragIdleState {
  phase: "idle";
}

export interface DragPendingState {
  phase: "pending";
  modelId: string;
  label: string;
  pointerId: number;
  pointerType: DragPointerType;
  startX: number;
  startY: number;
  x: number;
  y: number;
}

export interface DragActiveState {
  phase: "dragging";
  modelId: string;
  label: string;
  pointerId: number;
  pointerType: DragPointerType;
  startX: number;
  startY: number;
  x: number;
  y: number;
  targetBranchKey: string | null;
}

export type ModelDragState = DragIdleState | DragPendingState | DragActiveState;

export const IDLE_DRAG: DragIdleState = { phase: "idle" };

export interface BranchHitTarget {
  key: string;
  expandable: boolean;
}

export interface ElementLike {
  getAttribute?: (name: string) => string | null;
  parentElement?: ElementLike | null;
}

export function normalizePointerType(raw: string | undefined): DragPointerType {
  if (raw === "touch") return "touch";
  if (raw === "pen") return "pen";
  return "mouse";
}

export function exceedsDragThreshold(
  startX: number,
  startY: number,
  x: number,
  y: number,
  thresholdPx: number = DRAG_THRESHOLD_PX,
): boolean {
  return Math.hypot(x - startX, y - startY) >= thresholdPx;
}

export function beginPendingDrag(args: {
  modelId: string;
  label: string;
  pointerId: number;
  pointerType: DragPointerType;
  x: number;
  y: number;
}): DragPendingState {
  return {
    phase: "pending",
    modelId: args.modelId,
    label: args.label,
    pointerId: args.pointerId,
    pointerType: args.pointerType,
    startX: args.x,
    startY: args.y,
    x: args.x,
    y: args.y,
  };
}

/** Promote a pending touch drag into active dragging after TOUCH_LONG_PRESS_MS. */
export function promoteLongPressDrag(
  state: ModelDragState,
  targetBranchKey: string | null = null,
): ModelDragState {
  if (state.phase !== "pending") return state;
  return {
    phase: "dragging",
    modelId: state.modelId,
    label: state.label,
    pointerId: state.pointerId,
    pointerType: state.pointerType,
    startX: state.startX,
    startY: state.startY,
    x: state.x,
    y: state.y,
    targetBranchKey,
  };
}

/**
 * Advance drag state on pointer move.
 * - Mouse/pen: stays pending until pointer moves >= DRAG_THRESHOLD_PX, then activates.
 * - Touch: cancels pending drag if finger moves >= DRAG_THRESHOLD_PX before long-press fires
 *   (so normal touch scrolling still works).
 * - Active dragging: updates coordinates and hovered branch key.
 */
export function advanceDrag(
  state: ModelDragState,
  x: number,
  y: number,
  targetBranchKey: string | null,
  thresholdPx: number = DRAG_THRESHOLD_PX,
): ModelDragState {
  if (state.phase === "idle") return state;

  if (state.phase === "pending") {
    const moved = exceedsDragThreshold(state.startX, state.startY, x, y, thresholdPx);
    if (state.pointerType === "touch") {
      if (moved) return IDLE_DRAG;
      return { ...state, x, y };
    }
    if (!moved) {
      return { ...state, x, y };
    }
    return {
      phase: "dragging",
      modelId: state.modelId,
      label: state.label,
      pointerId: state.pointerId,
      pointerType: state.pointerType,
      startX: state.startX,
      startY: state.startY,
      x,
      y,
      targetBranchKey,
    };
  }

  return {
    ...state,
    x,
    y,
    targetBranchKey,
  };
}

export function cancelDrag(): DragIdleState {
  return IDLE_DRAG;
}

export interface FinishDragResult {
  nextState: DragIdleState;
  drop: { modelId: string; branchKey: string } | null;
  wasDragging: boolean;
}

export function finishDrag(state: ModelDragState): FinishDragResult {
  if (state.phase !== "dragging") {
    return { nextState: IDLE_DRAG, drop: null, wasDragging: false };
  }
  if (!state.targetBranchKey) {
    return { nextState: IDLE_DRAG, drop: null, wasDragging: true };
  }
  return {
    nextState: IDLE_DRAG,
    drop: { modelId: state.modelId, branchKey: state.targetBranchKey },
    wasDragging: true,
  };
}

/** Walk up from a hit element to find the nearest Vault tree branch target. */
export function resolveBranchTarget(el: ElementLike | null | undefined): BranchHitTarget | null {
  let cur: ElementLike | null | undefined = el;
  while (cur) {
    const key = cur.getAttribute?.(BRANCH_KEY_ATTR);
    if (key && key.length > 0) {
      return {
        key,
        expandable: cur.getAttribute?.(BRANCH_EXPANDABLE_ATTR) === "true",
      };
    }
    cur = cur.parentElement;
  }
  return null;
}

/** Resolve the first matching Vault tree branch target from an ordered list of hit elements. */
export function resolveBranchTargetFromElements(
  elements: ReadonlyArray<ElementLike | null | undefined>,
): BranchHitTarget | null {
  for (const el of elements) {
    const hit = resolveBranchTarget(el);
    if (hit) return hit;
  }
  return null;
}
