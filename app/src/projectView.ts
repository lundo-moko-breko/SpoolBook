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

/** True when a color entry represents a mixed filament made from two or more filaments. */
export function isMixedColorEntry(entry: ProjectViewFilament): boolean {
  return (entry.filaments?.length ?? 0) > 1;
}

/** Human-readable legend label for a mixed color entry (e.g. "Mix of 1 and 3"). */
export function mixColorLabel(filaments: readonly number[]): string {
  if (filaments.length === 0) return "Mix";
  if (filaments.length === 1) return `Filament ${filaments[0]}`;
  if (filaments.length === 2) return `Mix of ${filaments[0]} and ${filaments[1]}`;
  return `Mix of ${filaments.slice(0, -1).join(", ")}, and ${filaments[filaments.length - 1]}`;
}

/** Resolves a 1-based color entry, returning an "Unknown color <n>" entry in neutral gray if missing. */
export function colorEntryForIndex(view: ProjectView, index: number): ProjectViewFilament & { unknown?: boolean } {
  const exact = view.filaments.find((f) => f.index === index);
  if (exact) return exact;
  return {
    index,
    color: DEFAULT_FILAMENT_COLOR,
    kind: null,
    name: `Unknown color ${index}`,
    filaments: [index],
    unknown: true,
  };
}

/** Hex colour for a 1-based color entry (unknown numbers render in neutral gray, never filament 1). */
export function colorForIndex(view: ProjectView, index: number): string {
  const exact = view.filaments.find((f) => f.index === index);
  return exact?.color || DEFAULT_FILAMENT_COLOR;
}

/** Resolves the filament assigned to an object (1-based index), or the first/default filament. */
export function filamentForObject(view: ProjectView, obj: ProjectViewObject): ProjectViewFilament | null {
  if (obj.filament != null) {
    const exact = view.filaments.find((f) => f.index === obj.filament);
    if (exact) return exact;
    return colorEntryForIndex(view, obj.filament);
  }
  return view.filaments[0] ?? null;
}

/** Hex colour for rendering an object on the bed. */
export function colorForObject(view: ProjectView, obj: ProjectViewObject): string {
  return filamentForObject(view, obj)?.color || DEFAULT_FILAMENT_COLOR;
}

/** Remaps a painted triangle color index (0 = part's own filament, 1.. = color entry). */
export function remapPaintColor(colorIndex: number, remap?: readonly number[]): number {
  if (colorIndex <= 0) return 0;
  if (!remap || remap.length === 0) return colorIndex;
  return remap[colorIndex - 1] ?? colorIndex;
}

/** 1-based color indices used by at least one object or painted face on the active plate. */
export function usedFilamentIndices(view: ProjectView, plateIndex: number): Set<number> {
  const used = new Set<number>();
  for (const obj of plateObjects(view, plateIndex)) {
    const f = filamentForObject(view, obj);
    if (f) used.add(f.index);
    for (const c of obj.painted_colors ?? []) {
      if (c > 0) used.add(c);
    }
  }
  return used;
}

export interface ProjectLegendEntry extends ProjectViewFilament {
  used: boolean;
  label: string | null;
  mixed: boolean;
  unknown: boolean;
}

/**
 * Legend entries for the active plate: all declared filaments/mixes in order,
 * plus any unknown painted or assigned color numbers referenced by the project.
 */
export function legendEntries(view: ProjectView, plateIndex: number): ProjectLegendEntry[] {
  const used = usedFilamentIndices(view, plateIndex);
  const known = new Set<number>();
  const out: ProjectLegendEntry[] = [];
  for (const f of view.filaments) {
    known.add(f.index);
    const mixed = isMixedColorEntry(f);
    out.push({
      ...f,
      used: used.has(f.index),
      label: mixed ? mixColorLabel(f.filaments!) : f.name,
      mixed,
      unknown: false,
    });
  }
  const extras = new Set<number>();
  for (const o of view.objects) {
    if (o.filament != null && !known.has(o.filament)) extras.add(o.filament);
    for (const c of o.painted_colors ?? []) {
      if (c > 0 && !known.has(c)) extras.add(c);
    }
  }
  for (const idx of [...extras].sort((a, b) => a - b)) {
    out.push({
      index: idx,
      color: DEFAULT_FILAMENT_COLOR,
      kind: null,
      name: `Unknown color ${idx}`,
      filaments: [idx],
      used: used.has(idx),
      label: `Unknown color ${idx}`,
      mixed: false,
      unknown: true,
    });
  }
  return out;
}

/** Center `[cx, cy]` of the build plate in bed coordinates. */
export function bedCenter(bed: ProjectBed): [number, number] {
  return [bed.origin[0] + bed.width / 2, bed.origin[1] + bed.depth / 2];
}

/** 1-based color indices used on the active plate, including component filaments of any used mix. */
export function usedFilamentsWithMixes(view: ProjectView, plateIndex: number): Set<number> {
  const used = new Set<number>();
  for (const obj of plateObjects(view, plateIndex)) {
    if (obj.filament) used.add(obj.filament);
    for (const p of obj.painted_colors ?? []) {
      if (p > 0) used.add(p);
    }
  }
  for (const f of view.filaments) {
    if (used.has(f.index) && isMixedColorEntry(f)) {
      for (const c of f.filaments ?? []) used.add(c);
    }
  }
  if (used.size === 0) {
    for (const f of view.filaments) used.add(f.index);
  }
  return used;
}

/**
 * The project as Transmogrify would write it: each object keeps its place from
 * the middle of its plate on the new bed, and old filament N is slot `remap[N - 1]`.
 *
 * When `to.mixes` is provided (even `[]`), those placed mixes are appended after
 * `to.slots` with their `filaments`, `shares`, `gradient`, and `color`, and
 * `to.remap` is used as-is for objects, `painted_colors`, and `paintRemap`.
 * Only when `to.mixes` is omitted do old mixed entries from `view.filaments`
 * stay untouched for backward compatibility.
 */
export function fitProjectView(
  view: ProjectView,
  to: {
    bed?: ProjectBed | null;
    remap: number[];
    slots: Omit<ProjectViewFilament, "index">[];
    mixes?: Omit<ProjectViewFilament, "index">[];
  },
): ProjectView {
  const bed = to.bed ?? view.bed;
  const [ox, oy] = bedCenter(view.bed);
  const [nx, ny] = bedCenter(bed);

  const filaments: ProjectViewFilament[] = to.slots.map((s, i) => ({
    ...s,
    index: i + 1,
    filaments: s.filaments ?? [i + 1],
  }));

  const maxOrigIndex = Math.max(
    to.remap.length,
    ...view.filaments.map((f) => f.index),
  );
  const effectiveRemap: number[] = Array.from({ length: maxOrigIndex }, (_, i) => to.remap[i] ?? i + 1);

  if (to.mixes !== undefined) {
    for (const m of to.mixes) {
      const mixIndex = filaments.length + 1;
      filaments.push({
        ...m,
        index: mixIndex,
        ...(m.filaments ? { filaments: [...m.filaments] } : {}),
        ...(m.shares ? { shares: [...m.shares] } : {}),
      });
    }
  } else {
    // Legacy callers that pass no `mixes`: keep old mix entries untouched.
    let nextSlotIndex = filaments.length + 1;
    for (const f of view.filaments) {
      if (!isMixedColorEntry(f)) continue;
      const mixIndex = f.index >= nextSlotIndex ? f.index : nextSlotIndex;
      nextSlotIndex = mixIndex + 1;
      effectiveRemap[f.index - 1] = mixIndex;
      filaments.push({
        ...f,
        index: mixIndex,
        filaments: [...f.filaments!],
      });
    }
  }

  return {
    ...view,
    bed,
    filaments,
    paintRemap: effectiveRemap,
    objects: view.objects.map((o) => {
      const transform = [...o.transform];
      transform[9] += nx - ox;
      transform[10] += ny - oy;
      // No filament of its own prints with the first one.
      const old = o.filament ?? 1;
      const filament = remapPaintColor(old, effectiveRemap);
      const painted_colors = o.painted_colors?.length
        ? [...new Set(o.painted_colors.map((c) => remapPaintColor(c, effectiveRemap)).filter((c) => c > 0))].sort((a, b) => a - b)
        : o.painted_colors;
      return painted_colors !== undefined
        ? { ...o, transform, filament, painted_colors }
        : { ...o, transform, filament };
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

/** Decodes a base64 string of per-triangle color bytes into a Uint8Array. */
export function decodeBase64Bytes(data: string): Uint8Array {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export interface MeshColorBucket {
  /** 1-based filament number after paintRemap (or the part's own filament). */
  filament: number;
  hex: string;
  coords: Float32Array;
}

/**
 * Groups a cached mesh's triangle coordinates by 1-based filament number (never
 * by hex color, so two filaments sharing a color stay apart), always returning
 * freshly allocated `Float32Array` buffers so downstream transforms (such as
 * `BufferGeometry.applyMatrix4`) never mutate cached coordinates.
 */
export function buildMeshColorBuckets(
  floats: Float32Array,
  partHex: string,
  colors: Uint8Array | undefined,
  view: ProjectView,
  partFilament = 0,
): MeshColorBucket[] {
  if (floats.length === 0) return [];
  if (!colors || colors.length === 0) {
    return [{ filament: partFilament, hex: partHex, coords: floats.slice() }];
  }

  const triCount = Math.floor(floats.length / 9);
  const slotByRaw = new Map<number, { slot: number; hex: string }>();
  const buckets = new Map<number, { hex: string; coords: number[] }>();
  for (let t = 0; t < triCount; t++) {
    const raw = colors[t] ?? 0;
    let slot: number;
    let hex: string;
    if (raw === 0) {
      slot = partFilament;
      hex = partHex;
    } else {
      let resolved = slotByRaw.get(raw);
      if (resolved === undefined) {
        const mapped = remapPaintColor(raw, view.paintRemap);
        resolved = { slot: mapped, hex: colorForIndex(view, mapped) };
        slotByRaw.set(raw, resolved);
      }
      slot = resolved.slot;
      hex = resolved.hex;
    }
    let entry = buckets.get(slot);
    if (!entry) {
      entry = { hex, coords: [] };
      buckets.set(slot, entry);
    }
    const base = t * 9;
    entry.coords.push(
      floats[base], floats[base + 1], floats[base + 2],
      floats[base + 3], floats[base + 4], floats[base + 5],
      floats[base + 6], floats[base + 7], floats[base + 8],
    );
  }

  if (buckets.size === 1) {
    const [[onlySlot, onlyEntry]] = buckets.entries();
    return [{ filament: onlySlot, hex: onlyEntry.hex, coords: floats.slice() }];
  }
  const out: MeshColorBucket[] = [];
  for (const [filament, entry] of buckets) {
    out.push({ filament, hex: entry.hex, coords: new Float32Array(entry.coords) });
  }
  return out;
}
