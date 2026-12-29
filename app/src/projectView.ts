import type { ProjectBed, ProjectPlate, ProjectView, ProjectViewFilament, ProjectViewObject } from "./types";

export const DEFAULT_FILAMENT_COLOR = "#8B949E";

/** True for `.3mf` project files (excludes sliced `.gcode.3mf`). */
export function isProject3mf(path: string): boolean {
  const lower = path.trim().toLowerCase();
  return lower.endsWith(".3mf") && !lower.endsWith(".gcode.3mf");
}

/**
 * Converts a 3MF 3×4 affine transform `[m0..m11]` (column-major 3×3 + translation)
 * into the 16 row-major arguments expected by `THREE.Matrix4.set(...)`.
 *
 * Rust `mesh::apply(m, [x, y, z])` computes:
 *   x' = x*m[0] + y*m[3] + z*m[6] + m[9]
 *   y' = x*m[1] + y*m[4] + z*m[7] + m[10]
 *   z' = x*m[2] + y*m[5] + z*m[8] + m[11]
 */
export function transformToMatrix4Elements(m: readonly number[]): [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
] {
  if (m.length < 12) {
    return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  }
  const ok = (i: number, fallback: number) => (Number.isFinite(m[i]) ? m[i] : fallback);
  return [
    ok(0, 1), ok(3, 0), ok(6, 0), ok(9, 0),
    ok(1, 0), ok(4, 1), ok(7, 0), ok(10, 0),
    ok(2, 0), ok(5, 0), ok(8, 1), ok(11, 0),
    0, 0, 0, 1,
  ];
}

/** Objects placed on a given 1-based plate index. */
export function plateObjects(view: ProjectView, plateIndex: number): ProjectViewObject[] {
  return view.objects.filter((o) => o.plate === plateIndex);
}

/** Resolves the filament assigned to an object (1-based index), or the first/default filament. */
export function filamentForObject(view: ProjectView, obj: ProjectViewObject): ProjectViewFilament | null {
  if (obj.filament != null) {
    const exact = view.filaments.find((f) => f.index === obj.filament);
    if (exact) return exact;
  }
  return view.filaments[0] ?? null;
}

/** Hex colour for rendering an object on the bed. */
export function colorForObject(view: ProjectView, obj: ProjectViewObject): string {
  return filamentForObject(view, obj)?.color || DEFAULT_FILAMENT_COLOR;
}

/** 1-based filament indices used by at least one object on the active plate. */
export function usedFilamentIndices(view: ProjectView, plateIndex: number): Set<number> {
  const used = new Set<number>();
  for (const obj of plateObjects(view, plateIndex)) {
    const f = filamentForObject(view, obj);
    if (f) used.add(f.index);
  }
  return used;
}

/** Center `[cx, cy]` of the build plate in bed coordinates. */
export function bedCenter(bed: ProjectBed): [number, number] {
  return [bed.origin[0] + bed.width / 2, bed.origin[1] + bed.depth / 2];
}

/**
 * The project as Transmogrify would write it: each object keeps its place from
 * the middle of its plate on the new bed, and old filament N is slot `remap[N - 1]`.
 */
export function fitProjectView(view: ProjectView, to: { bed?: ProjectBed | null; remap: number[]; slots: Omit<ProjectViewFilament, "index">[] }): ProjectView {
  const bed = to.bed ?? view.bed;
  const [ox, oy] = bedCenter(view.bed);
  const [nx, ny] = bedCenter(bed);
  return {
    ...view,
    bed,
    filaments: to.slots.map((s, i) => ({ ...s, index: i + 1 })),
    objects: view.objects.map((o) => {
      const transform = [...o.transform];
      transform[9] += nx - ox;
      transform[10] += ny - oy;
      // No filament of its own prints with the first one.
      const old = o.filament ?? 1;
      return { ...o, transform, filament: to.remap[old - 1] ?? old };
    }),
  };
}

/** Human-friendly label for the detected slicer. */
export function slicerLabel(slicer: string | null): string {
  if (slicer === "bambu-studio") return "Bambu Studio";
  if (slicer === "orcaslicer") return "OrcaSlicer";
  return "Plain 3MF";
}

/** Short label for a plate tab. */
export function plateLabel(plate: ProjectPlate): string {
  return plate.name ? `Plate ${plate.index} · ${plate.name}` : `Plate ${plate.index}`;
}

/** Decodes a base64 string of little-endian f32 triangle coordinates into a Float32Array. */
export function decodeBase64Floats(data: string): Float32Array {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 4));
}
