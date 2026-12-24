// Self-authored procedural G-code generators for the 4 SpoolBook demo models.
// Produces valid G-code parsed synchronously by `parseGcode` in `src/gcode/parse.ts`.

import type { DemoSampleModel } from "./types";

const fmt = (n: number) => n.toFixed(2);

function emitPoly(lines: string[], pts: [number, number][], eStart: number, closed = true): number {
  if (!pts.length) return eStart;
  let e = eStart;
  lines.push(`G0 X${fmt(pts[0][0])} Y${fmt(pts[0][1])}`);
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    e += dist * 0.035;
    lines.push(`G1 X${fmt(b[0])} Y${fmt(b[1])} E${fmt(e)}`);
  }
  return e;
}

function header(color: string, title: string): string[] {
  return [
    `; SpoolBook Demo G-code — ${title}`,
    `; filament_colour = ${color}`,
    "M82",
    "G90",
    "G92 E0",
  ];
}

/** 1. Desk Cable Clip: rounded U-clip with cable channel and tapered wings (24 layers). */
function generateCableClip(color = "#2E7D4F"): string {
  const lines = header(color, "Desk Cable Clip");
  const layers = 24;
  const lh = 0.24;
  let e = 0;
  for (let l = 0; l < layers; l++) {
    const z = (l + 1) * lh;
    lines.push(";LAYER_CHANGE", `;Z:${fmt(z)}`, `;HEIGHT:${fmt(lh)}`, `G0 Z${fmt(z)}`);
    const t = l / (layers - 1);
    const wing = 26 - t * 4;
    const base: [number, number][] = [
      [110 - wing, 108],
      [110 + wing, 108],
      [110 + wing, 118],
      [110 + 13, 118],
      [110 + 13, 134 - t * 6],
      [110 + 6, 134 - t * 6],
      [110 + 6, 121],
      [110 - 6, 121],
      [110 - 6, 134 - t * 6],
      [110 - 13, 134 - t * 6],
      [110 - 13, 118],
      [110 - wing, 118],
    ];
    lines.push(";TYPE:Outer wall");
    e = emitPoly(lines, base, e, true);
    lines.push(";TYPE:Inner wall");
    const inner: [number, number][] = [
      [110 - wing + 2.5, 110.5],
      [110 + wing - 2.5, 110.5],
      [110 + wing - 2.5, 115.5],
      [110 - wing + 2.5, 115.5],
    ];
    e = emitPoly(lines, inner, e, true);
    if (l % 2 === 0) {
      lines.push(";TYPE:Sparse infill");
      for (let x = 110 - wing + 6; x <= 110 + wing - 6; x += 6) {
        e = emitPoly(lines, [[x, 111], [x, 115]], e, false);
      }
    }
  }
  return lines.join("\n");
}

/** 2. Ribbed Herb Planter: fluted 12-sided pot that flares gently upward (36 layers). */
function generateHerbPlanter(color = "#6B9080"): string {
  const lines = header(color, "Ribbed Herb Planter");
  const layers = 36;
  const lh = 0.28;
  let e = 0;
  const cx = 110;
  const cy = 110;
  const ribs = 12;
  for (let l = 0; l < layers; l++) {
    const z = (l + 1) * lh;
    lines.push(";LAYER_CHANGE", `;Z:${fmt(z)}`, `;HEIGHT:${fmt(lh)}`, `G0 Z${fmt(z)}`);
    const t = l / (layers - 1);
    const rBase = 24 + t * 9;
    const outer: [number, number][] = [];
    const inner: [number, number][] = [];
    const steps = ribs * 2;
    for (let i = 0; i < steps; i++) {
      const ang = (i / steps) * Math.PI * 2;
      const flute = i % 2 === 0 ? 1.8 : -0.9;
      const ro = rBase + flute;
      const ri = rBase - 3.2;
      outer.push([cx + Math.cos(ang) * ro, cy + Math.sin(ang) * ro]);
      inner.push([cx + Math.cos(ang) * ri, cy + Math.sin(ang) * ri]);
    }
    lines.push(";TYPE:Outer wall");
    e = emitPoly(lines, outer, e, true);
    lines.push(";TYPE:Inner wall");
    e = emitPoly(lines, inner, e, true);
    if (l < 4) {
      lines.push(";TYPE:Solid infill");
      for (let dy = -16; dy <= 16; dy += 4) {
        const span = Math.sqrt(Math.max(0, 19 * 19 - dy * dy));
        if (span > 2) {
          e = emitPoly(lines, [[cx - span, cy + dy], [cx + span, cy + dy]], e, false);
        }
      }
    }
  }
  return lines.join("\n");
}

/** 3. Hex Desk Caddy: twin-chamber hexagonal pen & tool organizer (32 layers). */
function generateDeskCaddy(color = "#C95B3C"): string {
  const lines = header(color, "Hex Desk Caddy");
  const layers = 32;
  const lh = 0.28;
  let e = 0;
  const hex = (cx: number, cy: number, r: number): [number, number][] =>
    Array.from({ length: 6 }, (_, i) => {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
    });
  for (let l = 0; l < layers; l++) {
    const z = (l + 1) * lh;
    lines.push(";LAYER_CHANGE", `;Z:${fmt(z)}`, `;HEIGHT:${fmt(lh)}`, `G0 Z${fmt(z)}`);
    lines.push(";TYPE:Outer wall");
    // Tall left hex cup
    e = emitPoly(lines, hex(94, 110, 18), e, true);
    lines.push(";TYPE:Inner wall");
    e = emitPoly(lines, hex(94, 110, 15.2), e, true);
    // Shorter right hex cup (stops at 65% height)
    if (l < Math.round(layers * 0.68)) {
      lines.push(";TYPE:Outer wall");
      e = emitPoly(lines, hex(125, 110, 18), e, true);
      lines.push(";TYPE:Inner wall");
      e = emitPoly(lines, hex(125, 110, 15.2), e, true);
    }
    if (l < 3) {
      lines.push(";TYPE:Solid infill");
      for (let dy = -12; dy <= 12; dy += 4) {
        e = emitPoly(lines, [[82, 110 + dy], [106, 110 + dy]], e, false);
        e = emitPoly(lines, [[113, 110 + dy], [137, 110 + dy]], e, false);
      }
    }
  }
  return lines.join("\n");
}

/** 4. Bench Calibration Cube: chamfered 24 mm test cube with recessed top cross (24 layers). */
function generateCalCube(color = "#2A62B6"): string {
  const lines = header(color, "Bench Calibration Cube");
  const layers = 24;
  const lh = 0.24;
  let e = 0;
  const cx = 110;
  const cy = 110;
  for (let l = 0; l < layers; l++) {
    const z = (l + 1) * lh;
    lines.push(";LAYER_CHANGE", `;Z:${fmt(z)}`, `;HEIGHT:${fmt(lh)}`, `G0 Z${fmt(z)}`);
    const chamfer = l === 0 || l === layers - 1 ? 1.2 : 0;
    const h = 14 - chamfer;
    const outer: [number, number][] = [
      [cx - h, cy - h],
      [cx + h, cy - h],
      [cx + h, cy + h],
      [cx - h, cy + h],
    ];
    lines.push(";TYPE:Outer wall");
    e = emitPoly(lines, outer, e, true);
    lines.push(";TYPE:Inner wall");
    const hi = h - 2.2;
    e = emitPoly(lines, [
      [cx - hi, cy - hi],
      [cx + hi, cy - hi],
      [cx + hi, cy + hi],
      [cx - hi, cy + hi],
    ], e, true);
    if (l >= layers - 3) {
      // Recessed top cross
      lines.push(";TYPE:Top surface");
      e = emitPoly(lines, [[cx - 7, cy], [cx + 7, cy]], e, false);
      e = emitPoly(lines, [[cx, cy - 7], [cx, cy + 7]], e, false);
    } else if (l % 2 === 0) {
      lines.push(";TYPE:Sparse infill");
      for (let d = -8; d <= 8; d += 4) {
        e = emitPoly(lines, [[cx - 9, cy + d], [cx + 9, cy + d]], e, false);
      }
    }
  }
  return lines.join("\n");
}

export const DEMO_SAMPLE_MODELS: DemoSampleModel[] = [
  {
    id: "cable-clip",
    title: "Desk Cable Clip",
    file: "Desk_Cable_Clip_PLA.gcode",
    material: "PLA",
    defaultColor: "#2E7D4F",
    grams: 18.4,
    layers: 24,
    durationSec: 120,
    gcode: () => generateCableClip("#2E7D4F"),
  },
  {
    id: "herb-planter",
    title: "Ribbed Herb Planter",
    file: "Ribbed_Herb_Planter_PETG.gcode",
    material: "PETG",
    defaultColor: "#6B9080",
    grams: 46.2,
    layers: 36,
    durationSec: 120,
    gcode: () => generateHerbPlanter("#6B9080"),
  },
  {
    id: "desk-caddy",
    title: "Hex Desk Caddy",
    file: "Hex_Desk_Caddy_PLA.gcode",
    material: "PLA",
    defaultColor: "#C95B3C",
    grams: 54.0,
    layers: 32,
    durationSec: 120,
    gcode: () => generateDeskCaddy("#C95B3C"),
  },
  {
    id: "cal-cube",
    title: "Bench Calibration Cube",
    file: "Bench_Calibration_Cube_PLA.gcode",
    material: "PLA",
    defaultColor: "#2A62B6",
    grams: 12.5,
    layers: 24,
    durationSec: 120,
    gcode: () => generateCalCube("#2A62B6"),
  },
];

export function sampleModelByIdOrFile(key: string): DemoSampleModel {
  const lower = key.toLowerCase();
  return (
    DEMO_SAMPLE_MODELS.find(
      (m) =>
        m.id === lower ||
        m.file.toLowerCase() === lower ||
        lower.includes(m.id) ||
        lower.includes(m.file.toLowerCase()),
    ) ?? DEMO_SAMPLE_MODELS[0]
  );
}
