import { useEffect, useRef, useState } from "react";

export type CropRect = [number, number, number, number];
type Aspect = "free" | "1:1" | "4:3";
type DragMode =
  | { kind: "move"; startX: number; startY: number; orig: CropRect }
  | { kind: "new"; anchorX: number; anchorY: number }
  | { kind: "handle"; corner: "nw" | "ne" | "sw" | "se"; orig: CropRect };

const MIN = 0.03;

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function clampRect([x, y, w, h]: CropRect): CropRect {
  const nx = clamp(x, 0, 1 - MIN);
  const ny = clamp(y, 0, 1 - MIN);
  const nw = clamp(w, MIN, 1 - nx);
  const nh = clamp(h, MIN, 1 - ny);
  return [nx, ny, nw, nh];
}

function targetAspect(aspect: Aspect): number | null {
  if (aspect === "1:1") return 1;
  if (aspect === "4:3") return 4 / 3;
  return null;
}

/** Adjust a rectangle centered on itself to match pixel aspect ratio (imgRatio = imgW / imgH). */
function fitAspect(rect: CropRect, aspect: Aspect, imgRatio: number): CropRect {
  const ratio = targetAspect(aspect);
  if (!ratio || !imgRatio) return clampRect(rect);
  const [x, y, w, h] = clampRect(rect);
  const cx = x + w / 2;
  const cy = y + h / 2;
  // In normalized coords: (w * imgW) / (h * imgH) = ratio  =>  w / h = ratio / imgRatio
  const normRatio = ratio / imgRatio;
  let nw = w;
  let nh = nw / normRatio;
  if (nh > h) {
    nh = h;
    nw = nh * normRatio;
  }
  if (nw > 1) {
    nw = 1;
    nh = nw / normRatio;
  }
  if (nh > 1) {
    nh = 1;
    nw = nh * normRatio;
  }
  nw = Math.max(MIN, nw);
  nh = Math.max(MIN, nh);
  const nx = clamp(cx - nw / 2, 0, 1 - nw);
  const ny = clamp(cy - nh / 2, 0, 1 - nh);
  return [nx, ny, nw, nh];
}

/** Build a clamped rectangle from an anchor corner and a dragged point, honoring aspect ratio if set. */
function rectFromDrag(
  ax: number,
  ay: number,
  px: number,
  py: number,
  aspect: Aspect,
  imgRatio: number,
): CropRect {
  const ratio = targetAspect(aspect);
  const dx = px - ax;
  const dy = py - ay;
  const sx = dx >= 0 ? 1 : -1;
  const sy = dy >= 0 ? 1 : -1;
  const maxW = sx > 0 ? 1 - ax : ax;
  const maxH = sy > 0 ? 1 - ay : ay;

  let w = clamp(Math.abs(dx), MIN, Math.max(MIN, maxW));
  let h = clamp(Math.abs(dy), MIN, Math.max(MIN, maxH));

  if (ratio && imgRatio) {
    const normRatio = ratio / imgRatio;
    if (w / normRatio <= h) {
      h = w / normRatio;
    } else {
      w = h * normRatio;
    }
    if (w > maxW) {
      w = maxW;
      h = w / normRatio;
    }
    if (h > maxH) {
      h = maxH;
      w = h * normRatio;
    }
    if (w < MIN) {
      w = MIN;
      h = Math.min(maxH, w / normRatio);
    }
    if (h < MIN) {
      h = MIN;
      w = Math.min(maxW, h * normRatio);
    }
  }

  const x = sx > 0 ? ax : ax - w;
  const y = sy > 0 ? ay : ay - h;
  return clampRect([x, y, w, h]);
}

export default function CropModal(props: {
  src: string;
  initial?: CropRect;
  saving?: boolean;
  error?: string | null;
  onSave: (crop: CropRect) => void;
  onClose: () => void;
}) {
  const [rect, setRect] = useState<CropRect>(() => clampRect(props.initial ?? [0, 0, 1, 1]));
  const [aspect, setAspect] = useState<Aspect>("free");
  const [imgRatio, setImgRatio] = useState<number>(16 / 9);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragMode | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);

  const toNorm = (clientX: number, clientY: number): [number, number] | null => {
    const box = stageRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return null;
    return [
      clamp((clientX - box.left) / box.width, 0, 1),
      clamp((clientY - box.top) / box.height, 0, 1),
    ];
  };

  const startMove = (e: React.PointerEvent) => {
    e.stopPropagation();
    const p = toNorm(e.clientX, e.clientY);
    if (!p) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { kind: "move", startX: p[0], startY: p[1], orig: rect };
  };

  const startHandle = (corner: "nw" | "ne" | "sw" | "se") => (e: React.PointerEvent) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { kind: "handle", corner, orig: rect };
  };

  const startNew = (e: React.PointerEvent) => {
    const p = toNorm(e.clientX, e.clientY);
    if (!p) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { kind: "new", anchorX: p[0], anchorY: p[1] };
    setRect(rectFromDrag(p[0], p[1], p[0] + MIN, p[1] + MIN, aspect, imgRatio));
  };

  const onMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const p = toNorm(e.clientX, e.clientY);
    if (!p) return;
    if (d.kind === "move") {
      const [ox, oy, ow, oh] = d.orig;
      const nx = clamp(ox + (p[0] - d.startX), 0, 1 - ow);
      const ny = clamp(oy + (p[1] - d.startY), 0, 1 - oh);
      setRect([nx, ny, ow, oh]);
    } else if (d.kind === "new") {
      setRect(rectFromDrag(d.anchorX, d.anchorY, p[0], p[1], aspect, imgRatio));
    } else {
      const [ox, oy, ow, oh] = d.orig;
      const ax = d.corner === "nw" || d.corner === "sw" ? ox + ow : ox;
      const ay = d.corner === "nw" || d.corner === "ne" ? oy + oh : oy;
      setRect(rectFromDrag(ax, ay, p[0], p[1], aspect, imgRatio));
    }
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  const chooseAspect = (next: Aspect) => {
    setAspect(next);
    if (next !== "free") {
      setRect((r) => fitAspect(r, next, imgRatio));
    }
  };

  const reset = () => {
    setAspect("free");
    setRect([0, 0, 1, 1]);
  };

  const [x, y, w, h] = rect;

  return (
    <div className="modal-scrim crop-modal-scrim" role="dialog" aria-modal="true" aria-label="Crop model picture" onClick={props.onClose}>
      <div className="modal crop-modal" onClick={(e) => e.stopPropagation()}>
        <div className="crop-head">
          <div>
            <h3>Crop model picture</h3>
            <p className="muted small">Drag to frame the cover. The original print picture stays untouched.</p>
          </div>
          <button className="btn ghost small" onClick={props.onClose} aria-label="Close">×</button>
        </div>

        <div className="crop-toolbar">
          <div className="crop-aspect" role="group" aria-label="Aspect ratio">
            {(["free", "1:1", "4:3"] as Aspect[]).map((a) => (
              <button
                key={a}
                type="button"
                className={`btn small ${aspect === a ? "primary" : ""}`}
                onClick={() => chooseAspect(a)}
              >
                {a === "free" ? "Free" : a}
              </button>
            ))}
          </div>
          <button type="button" className="btn small ghost" onClick={reset}>Reset</button>
        </div>

        <div
          ref={stageRef}
          className="crop-stage"
          onPointerDown={startNew}
          onPointerMove={onMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <img
            src={props.src}
            alt="Print picture to crop"
            draggable={false}
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setImgRatio(img.naturalWidth / img.naturalHeight);
              }
            }}
          />
          <div
            className="crop-box"
            style={{
              left: `${x * 100}%`,
              top: `${y * 100}%`,
              width: `${w * 100}%`,
              height: `${h * 100}%`,
            }}
            onPointerDown={startMove}
          >
            <span className="crop-handle nw" onPointerDown={startHandle("nw")} />
            <span className="crop-handle ne" onPointerDown={startHandle("ne")} />
            <span className="crop-handle sw" onPointerDown={startHandle("sw")} />
            <span className="crop-handle se" onPointerDown={startHandle("se")} />
          </div>
        </div>

        {props.error && <div className="notice error">{props.error}</div>}

        <div className="crop-foot">
          <span className="muted small">
            {Math.round(w * 100)}% × {Math.round(h * 100)}%
          </span>
          <div className="row">
            <button type="button" className="btn" onClick={props.onClose} disabled={props.saving}>Cancel</button>
            <button type="button" className="btn primary" onClick={() => props.onSave(clampRect(rect))} disabled={props.saving}>
              {props.saving ? "Saving…" : "Save as model picture"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
