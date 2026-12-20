/**
 * STAND-IN for app/src/gcode/types.ts (being written on its own branch).
 * Same shapes, word for word; this file goes away when that lands and
 * `./parser.ts` imports from `../gcode/` instead.
 */
export const FEATURES = ["outer-wall", "inner-wall", "overhang-wall", "sparse-infill", "internal-solid-infill", "top-surface", "bottom-surface", "bridge", "gap-fill", "ironing", "support", "support-interface", "skirt", "brim", "prime-tower", "custom", "travel", "other"] as const;
export type Feature = (typeof FEATURES)[number];
export interface GcodeLayer {
  /** Top Z, mm. */
  z: number;
  /** ;HEIGHT: or z - previous z. */
  height: number;
  /** [x0,y0,z0,x1,y1,z1] per segment. */
  positions: Float32Array;
  /** Index into FEATURES per segment. */
  feature: Uint8Array;
  /** Slot per segment, T0 = 0. */
  tool: Uint8Array;
  /** ;WIDTH: mm, 0 when unknown. */
  width: Float32Array;
}
export interface ParsedGcode {
  layers: GcodeLayer[];
  toolCount: number;
  bounds: { min: [number, number, number]; max: [number, number, number] };
  /** From "; filament_colour = #RRGGBB;#...". */
  colors?: string[];
  warnings: string[];
}
