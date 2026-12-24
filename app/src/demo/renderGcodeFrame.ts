// Pure 2D isometric canvas renderer for the SpoolBook demo camera.
// Parses real sample G-code with `parseGcode` and draws the growing model
// layer by layer with a moving print head and gantry.

import { parseGcode } from "../gcode/parse.ts";
import type { ParsedGcode } from "../gcode/types.ts";
import type { DemoActivePrintInfo } from "./types.ts";

const parsedCache = new Map<string, ParsedGcode>();

function getParsed(modelId: string, gcode: string): ParsedGcode {
  let hit = parsedCache.get(modelId);
  if (!hit) {
    hit = parseGcode(gcode, { travel: false });
    parsedCache.set(modelId, hit);
  }
  return hit;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return [46, 125, 79];
}

function shadeRgb([r, g, b]: [number, number, number], factor: number): string {
  const f = clamp(factor, 0.25, 1.45);
  return `rgb(${Math.round(clamp(r * f, 0, 255))},${Math.round(clamp(g * f, 0, 255))},${Math.round(clamp(b * f, 0, 255))})`;
}

export interface RenderFrameOpts {
  width: number;
  height: number;
  nickname?: string;
  light?: boolean;
  /** Optional animation phase (seconds) for subtle idle/heating pulse. */
  phaseSec?: number;
  info: DemoActivePrintInfo | null;
  offline?: boolean;
}

/**
 * Draws one frame of the pretend printer camera onto `ctx`.
 */
export function renderDemoCameraFrame(
  ctx: CanvasRenderingContext2D,
  opts: RenderFrameOpts,
): void {
  const { width: w, height: h, light = true, info, offline = false, phaseSec = 0 } = opts;
  ctx.save();

  // 1. Studio chamber backdrop
  const bgGrad = ctx.createRadialGradient(w * 0.5, h * 0.25, w * 0.08, w * 0.5, h * 0.55, w * 0.85);
  if (offline) {
    bgGrad.addColorStop(0, "#1c1f24");
    bgGrad.addColorStop(1, "#101216");
  } else if (light) {
    bgGrad.addColorStop(0, "#2c3440");
    bgGrad.addColorStop(0.65, "#1b2028");
    bgGrad.addColorStop(1, "#11151b");
  } else {
    bgGrad.addColorStop(0, "#191e26");
    bgGrad.addColorStop(1, "#0b0e12");
  }
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  // Subtle top chamber LED bar when light is on
  if (!offline && light) {
    const ledGrad = ctx.createLinearGradient(w * 0.2, 0, w * 0.8, 0);
    ledGrad.addColorStop(0, "rgba(255,248,230,0)");
    ledGrad.addColorStop(0.5, "rgba(255,248,230,0.22)");
    ledGrad.addColorStop(1, "rgba(255,248,230,0)");
    ctx.fillStyle = ledGrad;
    ctx.fillRect(w * 0.15, 0, w * 0.7, Math.max(4, h * 0.018));
  }

  if (offline) {
    ctx.fillStyle = "#9ca3af";
    ctx.font = `600 ${Math.round(Math.max(13, h * 0.045))}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(`${opts.nickname ?? "Printer"} is offline`, w / 2, h / 2);
    ctx.restore();
    return;
  }

  // Isometric projection centered on the 220x220 build plate (model sits around 110,110)
  const plateHalf = 75;
  const cx = w * 0.5;
  const cy = h * 0.67;
  const isoX = Math.cos(Math.PI / 6); // 0.866
  const isoY = Math.sin(Math.PI / 6) * 0.62; // compressed vertical tilt for camera angle
  const scale = Math.min(w / (plateHalf * 3.55), h / (plateHalf * 2.55));
  const zScale = scale * 1.15;

  const project = (x: number, y: number, z: number): [number, number] => {
    const dx = x - 110;
    const dy = y - 110;
    const sx = cx + (dx - dy) * isoX * scale;
    const sy = cy + (dx + dy) * isoY * scale - z * zScale;
    return [sx, sy];
  };

  // 2. Build plate (textured PEI dark charcoal with grid)
  const c0 = project(110 - plateHalf, 110 - plateHalf, 0);
  const c1 = project(110 + plateHalf, 110 - plateHalf, 0);
  const c2 = project(110 + plateHalf, 110 + plateHalf, 0);
  const c3 = project(110 - plateHalf, 110 + plateHalf, 0);

  // Plate shadow
  ctx.save();
  ctx.fillStyle = "rgba(0,0,0,0.42)";
  ctx.beginPath();
  ctx.moveTo(c0[0], c0[1] + 8);
  ctx.lineTo(c1[0], c1[1] + 8);
  ctx.lineTo(c2[0], c2[1] + 10);
  ctx.lineTo(c3[0], c3[1] + 8);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Plate surface
  const plateGrad = ctx.createLinearGradient(c0[0], c0[1], c2[0], c2[1]);
  plateGrad.addColorStop(0, light ? "#272d36" : "#1b2027");
  plateGrad.addColorStop(1, light ? "#1e232b" : "#15191f");
  ctx.fillStyle = plateGrad;
  ctx.beginPath();
  ctx.moveTo(c0[0], c0[1]);
  ctx.lineTo(c1[0], c1[1]);
  ctx.lineTo(c2[0], c2[1]);
  ctx.lineTo(c3[0], c3[1]);
  ctx.closePath();
  ctx.fill();

  // Plate metallic rim
  ctx.strokeStyle = light ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.09)";
  ctx.lineWidth = Math.max(1.2, w * 0.0025);
  ctx.stroke();

  // Subtle PEI grid
  ctx.strokeStyle = light ? "rgba(255,255,255,0.07)" : "rgba(255,255,255,0.04)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let g = -60; g <= 60; g += 20) {
    const a = project(110 + g, 110 - plateHalf, 0);
    const b = project(110 + g, 110 + plateHalf, 0);
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    const d = project(110 - plateHalf, 110 + g, 0);
    const e = project(110 + plateHalf, 110 + g, 0);
    ctx.moveTo(d[0], d[1]);
    ctx.lineTo(e[0], e[1]);
  }
  ctx.stroke();

  // Subtle heated bed glow when bed target > 0
  if (info && info.bedTarget > 0) {
    const heat = clamp((info.bedActual - 24) / Math.max(1, info.bedTarget - 24), 0, 1);
    if (heat > 0.05) {
      ctx.save();
      ctx.strokeStyle = `rgba(249, 115, 22, ${0.15 + heat * 0.35})`;
      ctx.lineWidth = Math.max(2, w * 0.004);
      ctx.beginPath();
      ctx.moveTo(c3[0], c3[1]);
      ctx.lineTo(c2[0], c2[1]);
      ctx.lineTo(c1[0], c1[1]);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 3. Parse and draw extruded G-code layers up to `progress`
  let headX = 52;
  let headY = 52;
  let headZ = 34;
  let nozzleHot = false;

  if (info && info.gcode) {
    const parsed = getParsed(info.modelId, info.gcode);
    const totalLayers = parsed.layers.length;
    const baseRgb = parseHex(info.color);
    const progress = clamp(info.progress, 0, 1);
    const isHeating = info.state === "printing" && progress === 0;
    const isRunning = info.state === "printing";
    nozzleHot = isRunning || info.state === "paused";

    if (totalLayers > 0 && progress > 0) {
      // Scale model Z visually so ~30-layer demo models have pleasing height
      const rawMaxZ = Math.max(1, parsed.bounds.max[2] - parsed.bounds.min[2]);
      const targetHeightMm = 36;
      const zStretch = clamp(targetHeightMm / rawMaxZ, 1, 5.5);

      const exactLayerFloat = progress * totalLayers;
      const fullLayers = progress >= 1 ? totalLayers : Math.floor(exactLayerFloat);
      const partialFrac = progress >= 1 ? 0 : exactLayerFloat - fullLayers;
      const strokeW = Math.max(1.5, scale * 1.15);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      for (let li = 0; li < Math.min(fullLayers, totalLayers); li++) {
        const layer = parsed.layers[li];
        const pos = layer.positions;
        const count = pos.length / 6;
        if (count === 0) continue;
        const heightRatio = li / Math.max(1, totalLayers - 1);
        const shade = (light ? 0.72 : 0.56) + heightRatio * 0.42;
        ctx.strokeStyle = shadeRgb(baseRgb, shade);
        ctx.lineWidth = strokeW;
        ctx.beginPath();
        for (let si = 0; si < count; si++) {
          const o = si * 6;
          const p0 = project(pos[o], pos[o + 1], pos[o + 2] * zStretch);
          const p1 = project(pos[o + 3], pos[o + 4], pos[o + 5] * zStretch);
          ctx.moveTo(p0[0], p0[1]);
          ctx.lineTo(p1[0], p1[1]);
        }
        ctx.stroke();
      }

      // Draw active partial layer and track moving print head position
      if (progress < 1 && fullLayers < totalLayers) {
        const layer = parsed.layers[fullLayers];
        const pos = layer.positions;
        const count = pos.length / 6;
        if (count > 0) {
          const exactSeg = partialFrac * count;
          const fullSegs = Math.floor(exactSeg);
          const segT = exactSeg - fullSegs;

          ctx.strokeStyle = shadeRgb(baseRgb, light ? 1.18 : 0.95);
          ctx.lineWidth = strokeW * 1.08;
          ctx.beginPath();
          for (let si = 0; si < Math.min(fullSegs, count); si++) {
            const o = si * 6;
            const p0 = project(pos[o], pos[o + 1], pos[o + 2] * zStretch);
            const p1 = project(pos[o + 3], pos[o + 4], pos[o + 5] * zStretch);
            ctx.moveTo(p0[0], p0[1]);
            ctx.lineTo(p1[0], p1[1]);
            headX = pos[o + 3];
            headY = pos[o + 4];
            headZ = pos[o + 5] * zStretch;
          }
          if (fullSegs < count) {
            const o = fullSegs * 6;
            const x0 = pos[o];
            const y0 = pos[o + 1];
            const z0 = pos[o + 2] * zStretch;
            const x1 = pos[o + 3];
            const y1 = pos[o + 4];
            const z1 = pos[o + 5] * zStretch;
            const hx = x0 + (x1 - x0) * segT;
            const hy = y0 + (y1 - y0) * segT;
            const hz = z0 + (z1 - z0) * segT;
            const p0 = project(x0, y0, z0);
            const ph = project(hx, hy, hz);
            ctx.moveTo(p0[0], p0[1]);
            ctx.lineTo(ph[0], ph[1]);
            headX = hx;
            headY = hy;
            headZ = hz;
          }
          ctx.stroke();
        }
      } else if (progress >= 1) {
        // Finished: park head cleanly back-left above the finished print
        headX = 52;
        headY = 52;
        headZ = Math.max(42, targetHeightMm + 12);
      }
    } else if (isHeating) {
      // Heating: nozzle hovers near front-left purge corner
      headX = 64 + Math.sin(phaseSec * 2) * 1.5;
      headY = 158;
      headZ = 10;
    }
  }

  // 4. Gantry rail & moving print head carriage
  const railA = project(110 - plateHalf - 12, headY, headZ + 14);
  const railB = project(110 + plateHalf + 12, headY, headZ + 14);
  ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
  ctx.lineWidth = Math.max(2.5, scale * 1.6);
  ctx.beginPath();
  ctx.moveTo(railA[0], railA[1]);
  ctx.lineTo(railB[0], railB[1]);
  ctx.stroke();

  const tip = project(headX, headY, headZ);
  const headW = Math.max(12, scale * 11);
  const headH = Math.max(16, scale * 15);
  // Toolhead body
  ctx.fillStyle = "#334155";
  ctx.strokeStyle = "#64748b";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(tip[0] - headW / 2, tip[1] - headH - 5, headW, headH, 3);
  ctx.fill();
  ctx.stroke();

  // Brass nozzle cone
  ctx.fillStyle = nozzleHot ? "#f59e0b" : "#94a3b8";
  ctx.beginPath();
  ctx.moveTo(tip[0] - headW * 0.22, tip[1] - 5);
  ctx.lineTo(tip[0] + headW * 0.22, tip[1] - 5);
  ctx.lineTo(tip[0], tip[1]);
  ctx.closePath();
  ctx.fill();

  // Warm glow at active nozzle tip
  if (nozzleHot) {
    const glowR = Math.max(8, scale * 7.5);
    const glow = ctx.createRadialGradient(tip[0], tip[1], 1, tip[0], tip[1], glowR);
    glow.addColorStop(0, "rgba(251, 146, 60, 0.85)");
    glow.addColorStop(0.5, "rgba(251, 146, 60, 0.25)");
    glow.addColorStop(1, "rgba(251, 146, 60, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(tip[0], tip[1], glowR, 0, Math.PI * 2);
    ctx.fill();
  }

  // 5. Subtle status pill in bottom-left when heating or idle
  if (!info) {
    ctx.fillStyle = "rgba(15, 23, 42, 0.65)";
    ctx.beginPath();
    ctx.roundRect(12, h - 34, 148, 22, 6);
    ctx.fill();
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "500 11px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("Build plate ready", 22, h - 19);
  } else if (info.state === "printing" && info.progress === 0) {
    ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
    ctx.beginPath();
    ctx.roundRect(12, h - 36, 215, 24, 6);
    ctx.fill();
    ctx.fillStyle = "#fbbf24";
    ctx.font = "600 11px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(
      `Heating · Nozzle ${Math.round(info.nozzleActual)}/${info.nozzleTarget}°C · Bed ${Math.round(info.bedActual)}/${info.bedTarget}°C`,
      20,
      h - 20,
    );
  }

  ctx.restore();
}

/**
 * Renders a standalone PNG data URL for finished-print Media capture or snapshots.
 * Returns null in non-DOM environments (e.g. Node unit tests).
 */
export function renderGcodeDataUrl(
  info: DemoActivePrintInfo | null,
  opts: { width?: number; height?: number; light?: boolean; nickname?: string; offline?: boolean } = {},
): string | null {
  if (typeof document === "undefined") return null;
  const width = opts.width ?? 640;
  const height = opts.height ?? 360;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  renderDemoCameraFrame(ctx, {
    width,
    height,
    light: opts.light ?? true,
    nickname: opts.nickname,
    offline: opts.offline ?? false,
    info,
  });
  try {
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}
