export const FEATURES = [
  "outer-wall",
  "inner-wall",
  "overhang-wall",
  "sparse-infill",
  "internal-solid-infill",
  "top-surface",
  "bottom-surface",
  "bridge",
  "gap-fill",
  "ironing",
  "support",
  "support-interface",
  "skirt",
  "brim",
  "prime-tower",
  "custom",
  "travel",
  "other",
] as const;

export type Feature = (typeof FEATURES)[number];

export interface GcodeLayer {
  z: number; // top Z of the layer (mm)
  height: number; // from ;HEIGHT: if present, else z - previous z
  /** Segments as [x0,y0,z0, x1,y1,z1] per segment. */
  positions: Float32Array;
  feature: Uint8Array; // index into FEATURES, one per segment
  tool: Uint8Array; // filament slot (T0 = 0), one per segment
  width: Float32Array; // ;WIDTH: in mm (0 if unknown), one per segment
}

export interface ParsedGcode {
  layers: GcodeLayer[];
  toolCount: number; // highest Tn seen + 1
  bounds: { min: [number, number, number]; max: [number, number, number] };
  colors?: string[]; // from "; filament_colour = #RRGGBB;#..." in the header/footer config block, if present
  warnings: string[];
}
