import { FEATURES, type GcodeLayer, type ParsedGcode } from "./types";

const FEATURE_INDEX: Record<string, number> = Object.fromEntries(
  FEATURES.map((f, i) => [f, i]),
);

const IDX_TRAVEL = FEATURE_INDEX["travel"];
const IDX_OTHER = FEATURE_INDEX["other"];

const FEATURE_ALIASES: Record<string, number> = {
  "outer wall": FEATURE_INDEX["outer-wall"],
  "outer-wall": FEATURE_INDEX["outer-wall"],
  "wall-outer": FEATURE_INDEX["outer-wall"],
  "external perimeter": FEATURE_INDEX["outer-wall"],
  "inner wall": FEATURE_INDEX["inner-wall"],
  "inner-wall": FEATURE_INDEX["inner-wall"],
  "wall-inner": FEATURE_INDEX["inner-wall"],
  "perimeter": FEATURE_INDEX["inner-wall"],
  "overhang wall": FEATURE_INDEX["overhang-wall"],
  "overhang-wall": FEATURE_INDEX["overhang-wall"],
  "overhang perimeter": FEATURE_INDEX["overhang-wall"],
  "sparse infill": FEATURE_INDEX["sparse-infill"],
  "sparse-infill": FEATURE_INDEX["sparse-infill"],
  "infill": FEATURE_INDEX["sparse-infill"],
  "internal infill": FEATURE_INDEX["sparse-infill"],
  "internal solid infill": FEATURE_INDEX["internal-solid-infill"],
  "internal-solid-infill": FEATURE_INDEX["internal-solid-infill"],
  "solid infill": FEATURE_INDEX["internal-solid-infill"],
  "floating vertical shell": FEATURE_INDEX["internal-solid-infill"],
  "floating-vertical-shell": FEATURE_INDEX["internal-solid-infill"],
  "top surface": FEATURE_INDEX["top-surface"],
  "top-surface": FEATURE_INDEX["top-surface"],
  "top solid infill": FEATURE_INDEX["top-surface"],
  "top shell": FEATURE_INDEX["top-surface"],
  "bottom surface": FEATURE_INDEX["bottom-surface"],
  "bottom-surface": FEATURE_INDEX["bottom-surface"],
  "bottom solid infill": FEATURE_INDEX["bottom-surface"],
  "bottom shell": FEATURE_INDEX["bottom-surface"],
  "bridge": FEATURE_INDEX["bridge"],
  "bridge infill": FEATURE_INDEX["bridge"],
  "internal bridge": FEATURE_INDEX["bridge"],
  "gap fill": FEATURE_INDEX["gap-fill"],
  "gap-fill": FEATURE_INDEX["gap-fill"],
  "gap infill": FEATURE_INDEX["gap-fill"],
  "ironing": FEATURE_INDEX["ironing"],
  "support": FEATURE_INDEX["support"],
  "support material": FEATURE_INDEX["support"],
  "support transition": FEATURE_INDEX["support"],
  "tree support": FEATURE_INDEX["support"],
  "support interface": FEATURE_INDEX["support-interface"],
  "support-interface": FEATURE_INDEX["support-interface"],
  "support material interface": FEATURE_INDEX["support-interface"],
  "skirt": FEATURE_INDEX["skirt"],
  "skirt/brim": FEATURE_INDEX["skirt"],
  "brim": FEATURE_INDEX["brim"],
  "prime tower": FEATURE_INDEX["prime-tower"],
  "prime-tower": FEATURE_INDEX["prime-tower"],
  "wipe tower": FEATURE_INDEX["prime-tower"],
  "custom": FEATURE_INDEX["custom"],
  "custom gcode": FEATURE_INDEX["custom"],
  "travel": IDX_TRAVEL,
  "other": IDX_OTHER,
};

function mapFeature(raw: string): number {
  const norm = raw.trim().toLowerCase().replace(/_/g, " ").replace(/\s+/g, " ");
  const mapped = FEATURE_ALIASES[norm];
  return mapped !== undefined ? mapped : IDX_OTHER;
}

class LayerBuilder {
  z: number;
  hasExplicitZ: boolean;
  explicitHeight: number;
  count = 0;
  private cap: number;
  private pos: Float32Array;
  private feat: Uint8Array;
  private tool: Uint8Array;
  private width: Float32Array;

  constructor(z: number, hasExplicitZ: boolean, initialCap = 256) {
    this.z = z;
    this.hasExplicitZ = hasExplicitZ;
    this.explicitHeight = 0;
    this.cap = initialCap;
    this.pos = new Float32Array(initialCap * 6);
    this.feat = new Uint8Array(initialCap);
    this.tool = new Uint8Array(initialCap);
    this.width = new Float32Array(initialCap);
  }

  private grow(nextCap: number): void {
    const nextPos = new Float32Array(nextCap * 6);
    nextPos.set(this.pos);
    this.pos = nextPos;

    const nextFeat = new Uint8Array(nextCap);
    nextFeat.set(this.feat);
    this.feat = nextFeat;

    const nextTool = new Uint8Array(nextCap);
    nextTool.set(this.tool);
    this.tool = nextTool;

    const nextWidth = new Float32Array(nextCap);
    nextWidth.set(this.width);
    this.width = nextWidth;

    this.cap = nextCap;
  }

  push(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    featureIdx: number,
    toolIdx: number,
    lineWidth: number,
  ): void {
    const idx = this.count;
    if (idx === this.cap) {
      this.grow(this.cap * 2);
    }

    const o = idx * 6;
    this.pos[o] = x0;
    this.pos[o + 1] = y0;
    this.pos[o + 2] = z0;
    this.pos[o + 3] = x1;
    this.pos[o + 4] = y1;
    this.pos[o + 5] = z1;
    this.feat[idx] = featureIdx;
    this.tool[idx] = toolIdx;
    this.width[idx] = lineWidth;
    this.count = idx + 1;

    if (!this.hasExplicitZ && z1 > this.z) {
      this.z = z1;
    }
  }

  appendFrom(other: LayerBuilder): void {
    const add = other.count;
    if (add === 0) return;
    const needed = this.count + add;
    if (needed > this.cap) {
      let nextCap = this.cap;
      while (nextCap < needed) nextCap *= 2;
      this.grow(nextCap);
    }
    this.pos.set(other.pos.subarray(0, add * 6), this.count * 6);
    this.feat.set(other.feat.subarray(0, add), this.count);
    this.tool.set(other.tool.subarray(0, add), this.count);
    this.width.set(other.width.subarray(0, add), this.count);
    this.count = needed;
  }

  build(prevZ: number): GcodeLayer {
    const n = this.count;
    const height =
      this.explicitHeight > 0
        ? this.explicitHeight
        : Math.max(0, this.z - prevZ);
    return {
      z: this.z,
      height,
      positions: this.pos.slice(0, n * 6),
      feature: this.feat.slice(0, n),
      tool: this.tool.slice(0, n),
      width: this.width.slice(0, n),
    };
  }
}

/** Fast ASCII float parser starting at index `pos` in `line`, stopping at whitespace or ';'. */
function parseNum(line: string, pos: number, end: number): number {
  let i = pos;
  while (i < end && (line.charCodeAt(i) === 32 || line.charCodeAt(i) === 9)) i++;
  let sign = 1;
  if (i < end) {
    const c = line.charCodeAt(i);
    if (c === 45) {
      sign = -1;
      i++;
    } else if (c === 43) {
      i++;
    }
  }
  let val = 0;
  let hasDigits = false;
  while (i < end) {
    const c = line.charCodeAt(i);
    if (c >= 48 && c <= 57) {
      val = val * 10 + (c - 48);
      hasDigits = true;
      i++;
    } else {
      break;
    }
  }
  if (i < end && line.charCodeAt(i) === 46) {
    i++;
    let factor = 0.1;
    while (i < end) {
      const c = line.charCodeAt(i);
      if (c >= 48 && c <= 57) {
        val += (c - 48) * factor;
        factor *= 0.1;
        hasDigits = true;
        i++;
      } else {
        break;
      }
    }
  }
  if (!hasDigits) return Number.NaN;
  if (i < end && (line.charCodeAt(i) === 101 || line.charCodeAt(i) === 69)) {
    // Fallback to parseFloat for scientific notation.
    return Number.parseFloat(line.slice(pos, end));
  }
  return sign * val;
}

export function createParser(opts?: { travel?: boolean }): {
  push(chunk: string): void;
  finish(): ParsedGcode;
} {
  const includeTravel = Boolean(opts?.travel);

  let remainder = "";

  // Motion & extruder state
  let x = 0;
  let y = 0;
  let z = 0;
  let e = 0;
  let absXYZ = true;
  let absE = true;

  // Slicer metadata state
  let currentFeature = IDX_OTHER;
  let currentTool = 0;
  let maxTool = 0;
  let currentWidth = 0;
  let inWipe = false;
  let sawLayerMarker = false;
  let spiralMode = false;
  let configLayerHeight = 0.2;
  let consecutiveMicroZ = 0;

  let colors: string[] | undefined;
  const warningCounts = new Map<string, number>();

  function addWarning(msg: string): void {
    warningCounts.set(msg, (warningCounts.get(msg) ?? 0) + 1);
  }

  // Bounds across emitted segments
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let hasSegments = false;

  const builders: LayerBuilder[] = [];
  let activeLayer: LayerBuilder | null = null;
  let fallbackLayerBaseZ = 0;

  function ensureLayer(zHint: number, explicitZ: boolean): LayerBuilder {
    if (!activeLayer) {
      activeLayer = new LayerBuilder(zHint, explicitZ);
      fallbackLayerBaseZ = zHint;
      builders.push(activeLayer);
    }
    return activeLayer;
  }

  function startNewLayer(zHint: number, explicitZ: boolean): void {
    if (activeLayer && activeLayer.count === 0) {
      if (explicitZ) {
        activeLayer.z = zHint;
        activeLayer.hasExplicitZ = true;
      }
      fallbackLayerBaseZ = zHint;
      return;
    }
    activeLayer = new LayerBuilder(zHint, explicitZ);
    fallbackLayerBaseZ = zHint;
    builders.push(activeLayer);
  }

  function recordBounds(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
  ): void {
    hasSegments = true;
    if (x0 < minX) minX = x0;
    if (x1 < minX) minX = x1;
    if (x0 > maxX) maxX = x0;
    if (x1 > maxX) maxX = x1;
    if (y0 < minY) minY = y0;
    if (y1 < minY) minY = y1;
    if (y0 > maxY) maxY = y0;
    if (y1 > maxY) maxY = y1;
    if (z0 < minZ) minZ = z0;
    if (z1 < minZ) minZ = z1;
    if (z0 > maxZ) maxZ = z0;
    if (z1 > maxZ) maxZ = z1;
  }

  function emitSegment(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    isExtrusion: boolean,
  ): void {
    if (isExtrusion) {
      if (!sawLayerMarker) {
        if (!activeLayer) {
          ensureLayer(z1, false);
        } else {
          const dz = z1 - z0;
          if (dz > 1e-5 && dz < 0.05 && (x1 !== x0 || y1 !== y0)) {
            consecutiveMicroZ++;
            if (consecutiveMicroZ >= 5) {
              spiralMode = true;
            }
          } else if (dz === 0) {
            consecutiveMicroZ = 0;
          }

          if (spiralMode) {
            const step = configLayerHeight > 0.05 ? configLayerHeight : 0.2;
            if (z1 - fallbackLayerBaseZ >= step - 1e-4) {
              startNewLayer(z1, false);
            }
          } else if (z1 > activeLayer.z + 0.001) {
            startNewLayer(z1, false);
          }
        }
      }
      const layer = ensureLayer(z1, false);
      layer.push(x0, y0, z0, x1, y1, z1, currentFeature, currentTool, currentWidth);
      recordBounds(x0, y0, z0, x1, y1, z1);
    } else if (includeTravel) {
      const layer = ensureLayer(z1, false);
      layer.push(x0, y0, z0, x1, y1, z1, IDX_TRAVEL, currentTool, 0);
      recordBounds(x0, y0, z0, x1, y1, z1);
    }
  }

  function handleComment(comment: string): void {
    const trimmed = comment.trim();
    if (trimmed.length === 0) return;
    const upper = trimmed.toUpperCase();

    if (upper === "LAYER_CHANGE" || upper === "CHANGE_LAYER") {
      if (!sawLayerMarker) {
        sawLayerMarker = true;
        if (builders.length > 0) {
          const first = builders[0];
          for (let i = 1; i < builders.length; i++) {
            first.appendFrom(builders[i]);
          }
          builders.length = 1;
          first.z = 0;
          first.hasExplicitZ = false;
          first.explicitHeight = 0;
          activeLayer = first;
          fallbackLayerBaseZ = 0;
          return;
        }
      }
      startNewLayer(z, false);
      return;
    }

    if (upper.startsWith("Z:")) {
      const v = Number.parseFloat(trimmed.slice(2));
      if (Number.isFinite(v)) {
        const layer = ensureLayer(v, true);
        layer.z = v;
        layer.hasExplicitZ = true;
      }
      return;
    }

    if (upper.startsWith("Z_HEIGHT:")) {
      const v = Number.parseFloat(trimmed.slice(9));
      if (Number.isFinite(v)) {
        const layer = ensureLayer(v, true);
        layer.z = v;
        layer.hasExplicitZ = true;
      }
      return;
    }

    if (upper.startsWith("HEIGHT:")) {
      const v = Number.parseFloat(trimmed.slice(7));
      if (Number.isFinite(v) && v > 0 && activeLayer) {
        activeLayer.explicitHeight = v;
      }
      return;
    }

    if (upper.startsWith("LAYER_HEIGHT:")) {
      const v = Number.parseFloat(trimmed.slice(13));
      if (Number.isFinite(v) && v > 0 && activeLayer) {
        activeLayer.explicitHeight = v;
      }
      return;
    }

    if (upper.startsWith("TYPE:")) {
      currentFeature = mapFeature(trimmed.slice(5));
      return;
    }

    if (upper.startsWith("FEATURE:")) {
      currentFeature = mapFeature(trimmed.slice(8));
      return;
    }

    if (upper.startsWith("WIDTH:")) {
      const v = Number.parseFloat(trimmed.slice(6));
      if (Number.isFinite(v) && v >= 0) currentWidth = v;
      return;
    }

    if (upper.startsWith("LINE_WIDTH:")) {
      const v = Number.parseFloat(trimmed.slice(11));
      if (Number.isFinite(v) && v >= 0) currentWidth = v;
      return;
    }

    if (upper === "WIPE_START") {
      inWipe = true;
      return;
    }

    if (upper === "WIPE_END") {
      inWipe = false;
      return;
    }

    // Config block entries (header or footer)
    const eq = trimmed.indexOf("=");
    if (eq > 0) {
      const key = trimmed.slice(0, eq).trim().toLowerCase();
      const val = trimmed.slice(eq + 1).trim();
      if (key === "filament_colour" || key === "filament_color") {
        const parsed = val
          .split(/[;,]/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
        if (parsed.length > 0) {
          colors = parsed;
        }
      } else if (key === "spiral_mode" || key === "spiral_vase") {
        if (val === "1" || val.toLowerCase() === "true") {
          spiralMode = true;
        }
      } else if (key === "layer_height") {
        const lh = Number.parseFloat(val);
        if (Number.isFinite(lh) && lh > 0) {
          configLayerHeight = lh;
        }
      }
    }
  }

  function processLine(line: string): void {
    const len = line.length;
    if (len === 0) return;

    let start = 0;
    while (start < len && (line.charCodeAt(start) === 32 || line.charCodeAt(start) === 9)) {
      start++;
    }
    if (start >= len) return;

    const first = line.charCodeAt(start);
    if (first === 59) {
      // Pure comment line starting with ';'
      handleComment(line.slice(start + 1));
      return;
    }

    // Find inline comment if any
    const semi = line.indexOf(";", start);
    const codeEnd = semi >= 0 ? semi : len;

    // Parse command letter + number
    const cmdChar = first >= 97 && first <= 122 ? first - 32 : first;
    if (cmdChar === 71) {
      // 'G'
      const code = parseNum(line, start + 1, codeEnd);
      if (code === 0 || code === 1) {
        let hasX = false;
        let hasY = false;
        let hasZ = false;
        let hasE = false;
        let xVal = 0;
        let yVal = 0;
        let zVal = 0;
        let eVal = 0;

        let i = start + 1;
        while (i < codeEnd && line.charCodeAt(i) !== 32 && line.charCodeAt(i) !== 9) i++;
        while (i < codeEnd) {
          while (i < codeEnd && (line.charCodeAt(i) === 32 || line.charCodeAt(i) === 9)) i++;
          if (i >= codeEnd) break;
          let ch = line.charCodeAt(i);
          if (ch >= 97 && ch <= 122) ch -= 32;
          const v = parseNum(line, i + 1, codeEnd);
          if (Number.isFinite(v)) {
            if (ch === 88) {
              hasX = true;
              xVal = v;
            } else if (ch === 89) {
              hasY = true;
              yVal = v;
            } else if (ch === 90) {
              hasZ = true;
              zVal = v;
            } else if (ch === 69) {
              hasE = true;
              eVal = v;
            }
          }
          i++;
          while (i < codeEnd && line.charCodeAt(i) !== 32 && line.charCodeAt(i) !== 9) i++;
        }

        const nx = hasX ? (absXYZ ? xVal : x + xVal) : x;
        const ny = hasY ? (absXYZ ? yVal : y + yVal) : y;
        const nz = hasZ ? (absXYZ ? zVal : z + zVal) : z;

        let deltaE = 0;
        if (hasE) {
          if (absE) {
            deltaE = eVal - e;
            e = eVal;
          } else {
            deltaE = eVal;
            e += eVal;
          }
        }

        const moved = nx !== x || ny !== y || nz !== z;
        if (moved) {
          const isExtrusion = !inWipe && deltaE > 1e-6;
          emitSegment(x, y, z, nx, ny, nz, isExtrusion);
        }
        x = nx;
        y = ny;
        z = nz;
      } else if (code === 2 || code === 3) {
        // G2 (CW) / G3 (CCW) arc
        let hasX = false;
        let hasY = false;
        let hasZ = false;
        let hasE = false;
        let hasI = false;
        let hasJ = false;
        let hasR = false;
        let xVal = 0;
        let yVal = 0;
        let zVal = 0;
        let eVal = 0;
        let iVal = 0;
        let jVal = 0;
        let rVal = 0;

        let i = start + 1;
        while (i < codeEnd && line.charCodeAt(i) !== 32 && line.charCodeAt(i) !== 9) i++;
        while (i < codeEnd) {
          while (i < codeEnd && (line.charCodeAt(i) === 32 || line.charCodeAt(i) === 9)) i++;
          if (i >= codeEnd) break;
          let ch = line.charCodeAt(i);
          if (ch >= 97 && ch <= 122) ch -= 32;
          const v = parseNum(line, i + 1, codeEnd);
          if (Number.isFinite(v)) {
            if (ch === 88) {
              hasX = true;
              xVal = v;
            } else if (ch === 89) {
              hasY = true;
              yVal = v;
            } else if (ch === 90) {
              hasZ = true;
              zVal = v;
            } else if (ch === 69) {
              hasE = true;
              eVal = v;
            } else if (ch === 73) {
              hasI = true;
              iVal = v;
            } else if (ch === 74) {
              hasJ = true;
              jVal = v;
            } else if (ch === 82) {
              hasR = true;
              rVal = v;
            }
          }
          i++;
          while (i < codeEnd && line.charCodeAt(i) !== 32 && line.charCodeAt(i) !== 9) i++;
        }

        const nx = hasX ? (absXYZ ? xVal : x + xVal) : x;
        const ny = hasY ? (absXYZ ? yVal : y + yVal) : y;
        const nz = hasZ ? (absXYZ ? zVal : z + zVal) : z;

        let deltaE = 0;
        if (hasE) {
          if (absE) {
            deltaE = eVal - e;
            e = eVal;
          } else {
            deltaE = eVal;
            e += eVal;
          }
        }

        const isExtrusion = !inWipe && deltaE > 1e-6;
        const cw = code === 2;

        let cx = x + iVal;
        let cy = y + jVal;
        let validArc = hasI || hasJ;

        if (!validArc && hasR && rVal !== 0) {
          const dx = nx - x;
          const dy = ny - y;
          const d = Math.hypot(dx, dy);
          const absR = Math.abs(rVal);
          if (d > 1e-6 && d <= 2 * absR + 1e-6) {
            const h = Math.sqrt(Math.max(0, absR * absR - (d * d) / 4));
            const mx = (x + nx) * 0.5;
            const my = (y + ny) * 0.5;
            // Choose center side based on CW/CCW and sign of R
            const flip = (cw ? -1 : 1) * (rVal > 0 ? 1 : -1);
            cx = mx + (flip * -dy * h) / d;
            cy = my + (flip * dx * h) / d;
            validArc = true;
          }
        }

        if (validArc) {
          const radius = Math.hypot(x - cx, y - cy);
          if (radius > 1e-6) {
            const a0 = Math.atan2(y - cy, x - cx);
            const a1 = Math.atan2(ny - cy, nx - cx);
            let da = a1 - a0;
            const fullCircle = Math.hypot(nx - x, ny - y) < 1e-5;
            if (cw) {
              if (fullCircle) da = -2 * Math.PI;
              else if (da >= 0) da -= 2 * Math.PI;
            } else {
              if (fullCircle) da = 2 * Math.PI;
              else if (da <= 0) da += 2 * Math.PI;
            }

            const arcLen = Math.abs(da) * radius;
            const steps = Math.max(
              2,
              Math.min(
                256,
                Math.max(Math.ceil(arcLen / 0.5), Math.ceil(Math.abs(da) / 0.175)),
              ),
            );

            let px = x;
            let py = y;
            let pz = z;
            for (let s = 1; s <= steps; s++) {
              const t = s / steps;
              const qx = s === steps ? nx : cx + radius * Math.cos(a0 + da * t);
              const qy = s === steps ? ny : cy + radius * Math.sin(a0 + da * t);
              const qz = s === steps ? nz : z + (nz - z) * t;
              if (qx !== px || qy !== py || qz !== pz) {
                emitSegment(px, py, pz, qx, qy, qz, isExtrusion);
              }
              px = qx;
              py = qy;
              pz = qz;
            }
          } else if (nx !== x || ny !== y || nz !== z) {
            emitSegment(x, y, z, nx, ny, nz, isExtrusion);
          }
        } else if (nx !== x || ny !== y || nz !== z) {
          emitSegment(x, y, z, nx, ny, nz, isExtrusion);
        }

        x = nx;
        y = ny;
        z = nz;
      } else if (code === 90) {
        absXYZ = true;
      } else if (code === 91) {
        absXYZ = false;
      } else if (code === 92) {
        let anyAxis = false;
        let i = start + 1;
        while (i < codeEnd && line.charCodeAt(i) !== 32 && line.charCodeAt(i) !== 9) i++;
        while (i < codeEnd) {
          while (i < codeEnd && (line.charCodeAt(i) === 32 || line.charCodeAt(i) === 9)) i++;
          if (i >= codeEnd) break;
          let ch = line.charCodeAt(i);
          if (ch >= 97 && ch <= 122) ch -= 32;
          const v = parseNum(line, i + 1, codeEnd);
          if (Number.isFinite(v)) {
            if (ch === 88) {
              x = v;
              anyAxis = true;
            } else if (ch === 89) {
              y = v;
              anyAxis = true;
            } else if (ch === 90) {
              z = v;
              anyAxis = true;
            } else if (ch === 69) {
              e = v;
              anyAxis = true;
            }
          }
          i++;
          while (i < codeEnd && line.charCodeAt(i) !== 32 && line.charCodeAt(i) !== 9) i++;
        }
        if (!anyAxis) {
          x = 0;
          y = 0;
          z = 0;
          e = 0;
        }
      }
    } else if (cmdChar === 77) {
      // 'M'
      const code = parseNum(line, start + 1, codeEnd);
      if (code === 82) {
        absE = true;
      } else if (code === 83) {
        absE = false;
      }
    } else if (cmdChar === 84) {
      // 'T<n>' tool change
      const slot = parseNum(line, start + 1, codeEnd);
      if (Number.isInteger(slot) && slot >= 0) {
        if (slot < 64) {
          currentTool = slot;
          if (slot > maxTool) maxTool = slot;
        } else {
          // Slicer sentinel such as Bambu T255 / T1000 (filament unload / virtual tool)
          addWarning(`Ignored non-slot tool command T${slot}`);
        }
      }
    }

    if (semi >= 0) {
      handleComment(line.slice(semi + 1));
    }
  }

  return {
    push(chunk: string): void {
      if (!chunk) return;
      const text = remainder.length > 0 ? remainder + chunk : chunk;
      let start = 0;
      let nl = text.indexOf("\n", start);
      while (nl !== -1) {
        const end = nl > start && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
        if (end > start) {
          processLine(text.slice(start, end));
        }
        start = nl + 1;
        nl = text.indexOf("\n", start);
      }
      remainder = start < text.length ? text.slice(start) : "";
    },

    finish(): ParsedGcode {
      if (remainder.length > 0) {
        const end =
          remainder.charCodeAt(remainder.length - 1) === 13
            ? remainder.length - 1
            : remainder.length;
        if (end > 0) processLine(remainder.slice(0, end));
        remainder = "";
      }

      const layers: GcodeLayer[] = [];
      let prevZ = 0;
      for (let i = 0; i < builders.length; i++) {
        const b = builders[i];
        if (b.count === 0) continue;
        const built = b.build(prevZ);
        layers.push(built);
        prevZ = built.z;
      }

      const warnings: string[] = [];
      for (const [msg, count] of warningCounts) {
        warnings.push(count > 1 ? `${msg} (x${count})` : msg);
      }

      const result: ParsedGcode = {
        layers,
        toolCount: maxTool + 1,
        bounds: hasSegments
          ? { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
          : { min: [0, 0, 0], max: [0, 0, 0] },
        warnings,
      };
      if (colors) {
        result.colors = colors;
      }
      return result;
    },
  };
}

export function parseGcode(
  text: string,
  opts?: { travel?: boolean },
): ParsedGcode {
  const parser = createParser(opts);
  parser.push(text);
  return parser.finish();
}
