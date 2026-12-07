import { useRef } from "react";
import { labelUrl, qrSvgPath, type LabelFace, type Layout } from "../labels";
import { useDeviceWorkflow } from "../workflow";
import { arcRadius, arcSize, fieldText, allTemplates, shapeOf, templateFor, templatesFor, type LabelTemplate, type TemplateField } from "../labelTemplates";
import { useWorkshop } from "../workshop";

const PT = 0.3528;

/** A rough text width in mm, to shrink words to their box the way the PDF does. */
let ctx: CanvasRenderingContext2D | null | undefined;
/** Text width in mm at `size` mm, measured with the browser's own fonts (a rough guess where there's no canvas). */
const estimate = (text: string, size: number, mono: boolean, bold?: boolean) => {
  if (ctx === undefined) ctx = typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
  if (!ctx) return text.length * size * (mono ? 0.6 : bold ? 0.58 : 0.52);
  ctx.font = `${bold || mono ? "bold " : ""}100px ${mono ? "Courier New, monospace" : "Helvetica, Arial, sans-serif"}`;
  return (ctx.measureText(text).width / 100) * size;
};

function boxText(text: string, fw: number, fh: number, sizePt: number | undefined, mono: boolean, bold?: boolean) {
  let size = sizePt ? sizePt * PT : fh / 1.05;
  const est = estimate(text, size, mono, bold);
  if (est > fw) size = Math.max(3 * PT, size * (fw / est));
  let shown = text;
  while (shown.length > 1 && estimate(shown, size, mono, bold) > fw) shown = shown.slice(0, -1);
  return { size, shown: shown === text ? text : `${shown.slice(0, -1)}…` };
}

/**
 * A label drawn from a template, in mm. With `onPick` / `onMove` it's the
 * editor's canvas: click a field to pick it, drag to move, drag the corner to size.
 */
export function TemplatePreview(props: {
  face: LabelFace;
  address: string;
  w: number;
  h: number;
  template: LabelTemplate;
  library?: string;
  px?: number;
  picked?: string;
  onPick?: (id: string | null) => void;
  onMove?: (f: TemplateField) => void;
}) {
  const { face, w, h, template: t } = props;
  const round = t.shape === "round";
  const d = Math.min(w, h);
  const px = props.px ?? Math.min(260 / w, 140 / h, 8);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{ f: TemplateField; mode: "move" | "size"; x0: number; y0: number } | null>(null);
  const editing = !!props.onMove;

  const toMm = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * w, y: ((e.clientY - r.top) / r.height) * h };
  };
  const down = (e: React.PointerEvent, f: TemplateField, mode: "move" | "size") => {
    if (!editing) return;
    e.stopPropagation();
    props.onPick?.(f.id);
    const p = toMm(e);
    drag.current = { f, mode, x0: p.x, y0: p.y };
    (e.target as Element).setPointerCapture?.(e.pointerId);
  };
  const move = (e: React.PointerEvent) => {
    const g = drag.current;
    if (!g) return;
    const p = toMm(e);
    const dx = (p.x - g.x0) / w;
    const dy = (p.y - g.y0) / h;
    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    if (g.mode === "move") props.onMove?.({ ...g.f, x: r3(Math.min(1 - g.f.w, Math.max(0, g.f.x + dx))), y: r3(Math.min(1 - (g.f.arc ? 0 : g.f.h), Math.max(0, g.f.y + dy))) });
    else props.onMove?.({ ...g.f, w: r3(Math.max(0.04, Math.min(1 - g.f.x, g.f.w + dx))), h: r3(Math.max(0.03, Math.min(1 - g.f.y, g.f.h + dy))) });
  };
  const up = () => (drag.current = null);

  const { d: qr, n } = qrSvgPath(labelUrl(props.address, face.code));
  const R = d / 2;
  return (
    <svg
      ref={svg}
      className={`label-preview ${round ? "round" : ""} ${editing ? "editing" : ""}`}
      width={w * px}
      height={h * px}
      viewBox={`0 0 ${w} ${h}`}
      onPointerMove={move}
      onPointerUp={up}
      onPointerDown={() => editing && props.onPick?.(null)}
    >
      {round ? <circle cx={w / 2} cy={h / 2} r={R - 0.1} fill="#fff" stroke="#999" strokeWidth={0.2} strokeDasharray="0.6 0.6" /> : <rect x={0.1} y={0.1} width={w - 0.2} height={h - 0.2} rx={0.8} fill="#fff" stroke="#999" strokeWidth={0.2} strokeDasharray="0.6 0.6" />}
      {t.fields.map((f) => {
        if (f.off) return null;
        const fx = f.x * w;
        const fy = f.y * h;
        const fw = f.w * w;
        const fh = f.h * h;
        const on = props.picked === f.id;
        const outline = editing && (
          <rect x={fx} y={fy} width={fw} height={fh} fill="transparent" stroke={on ? "#2563eb" : "#bbb"} strokeWidth={on ? 0.3 : 0.15} strokeDasharray={on ? undefined : "0.5 0.5"} style={{ cursor: "move" }} onPointerDown={(e) => down(e, f, "move")} />
        );
        const handle = editing && on && !f.arc && (
          <rect x={fx + fw - 0.9} y={fy + fh - 0.9} width={1.8} height={1.8} fill="#2563eb" style={{ cursor: "nwse-resize" }} onPointerDown={(e) => down(e, f, "size")} />
        );
        if (f.kind === "qr") {
          const side = Math.min(fw, fh);
          return (
            <g key={f.id}>
              <svg x={fx + (fw - side) / 2} y={fy + (fh - side) / 2} width={side} height={side} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges">
                <path d={qr} fill="#000" />
              </svg>
              {outline}
              {handle}
            </g>
          );
        }
        const text = fieldText(f, face, props.address, props.library) || (editing ? `[${f.kind}]` : "");
        if (!text) return null;
        const mono = f.kind === "code";
        const weight = f.bold || mono ? "bold" : "normal";
        const family = mono ? "Courier New, monospace" : "Helvetica, Arial, sans-serif";
        if (round && f.arc) {
          const top = f.arc === "top";
          // Same as the PDF: start at the letter height, shrink until it fits the arc, then sit it by the edge.
          const span = ((top ? 200 : 130) * Math.PI) / 180;
          let size = arcSize(f, d);
          const fits = (sz: number) => estimate(text, sz, mono, f.bold) <= arcRadius(f, d, sz) * span;
          while (size > 3 * PT && !fits(size)) size -= 0.05;
          const r = arcRadius(f, d, size);
          const a0 = top ? Math.PI + (span - Math.PI) / 2 : (3 * Math.PI) / 2 - span / 2;
          const a1 = top ? -(span - Math.PI) / 2 : (3 * Math.PI) / 2 + span / 2;
          const pt = (a: number) => `${w / 2 + r * Math.cos(a)} ${h / 2 - r * Math.sin(a)}`;
          const id = `arc-${t.id}-${f.id}`;
          return (
            <g key={f.id} style={editing ? { cursor: "pointer" } : undefined} onPointerDown={(e) => { if (editing) { e.stopPropagation(); props.onPick?.(f.id); } }}>
              <defs>
                <path id={id} d={top ? `M ${pt(a0)} A ${r} ${r} 0 1 1 ${pt(a1)}` : `M ${pt(a0)} A ${r} ${r} 0 0 0 ${pt(a1)}`} />
              </defs>
              <text fontFamily={family} fontWeight={weight} fontSize={size} fill={on ? "#2563eb" : "#000"}>
                <textPath href={`#${id}`} startOffset="50%" textAnchor="middle">{text}</textPath>
              </text>
            </g>
          );
        }
        const { size, shown } = boxText(text, fw, fh, f.size, mono, f.bold);
        const ax = f.align === "center" ? fx + fw / 2 : f.align === "right" ? fx + fw : fx;
        return (
          <g key={f.id}>
            <text x={ax} y={fy + fh / 2 + size * 0.35} fontFamily={family} fontWeight={weight} fontSize={size} textAnchor={f.align === "center" ? "middle" : f.align === "right" ? "end" : "start"} fill="#000">
              {shown}
            </text>
            {outline}
            {handle}
          </g>
        );
      })}
    </svg>
  );
}

/** Which template a way of printing uses: the library's default, or one picked for it. */
export function TemplateSelect(props: { layout: Layout; value?: string; onChange: (id: string | undefined) => void }) {
  const ws = useWorkshop();
  const list = templatesFor(ws, props.layout);
  const def = templateFor(ws, props.layout);
  const perKind = Object.values(ws.labelSettings?.record.kind_defaults ?? {}).some((k) => k?.[shapeOf(props.layout)] && list.some((t) => t.id === k[shapeOf(props.layout)]));
  const showUnfit = useDeviceWorkflow().unfit_templates;
  const others = showUnfit ? allTemplates(ws).filter((t) => !list.some((x) => x.id === t.id)) : [];
  return (
    <select value={props.value && list.some((t) => t.id === props.value) ? props.value : ""} onChange={(e) => props.onChange(e.target.value || undefined)} title="Label template">
      <option value="">{perKind ? `Each kind's default (${def.name} for the rest)` : `Default template (${def.name})`}</option>
      {list.map((t) => (
        <option key={t.id} value={t.id}>{t.name}</option>
      ))}
      {others.length > 0 && (
        <optgroup label="Don't fit this sheet">
          {others.map((t) => (
            <option key={t.id} value={t.id} disabled>
              {t.name} ({t.shape !== shapeOf(props.layout) ? (t.shape === "round" ? "round" : "square or rectangle") : "made for bigger labels"})
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
}
