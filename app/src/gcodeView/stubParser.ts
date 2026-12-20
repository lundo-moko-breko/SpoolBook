/**
 * STAND-IN for app/src/gcode/parse.ts so the preview can be built and tried
 * before the real parser lands. Same `createParser` shape; it reads only what
 * the preview needs (G0/G1 absolute and relative, G92 E, Tn, the Orca and
 * Bambu layer and feature comments). Removed when the real one lands.
 */
import { FEATURES, type Feature, type GcodeLayer, type ParsedGcode } from "./gcodeTypes";

const FEATURE_NAMES: Record<string, Feature> = {
  "outer wall": "outer-wall",
  "external perimeter": "outer-wall",
  "inner wall": "inner-wall",
  perimeter: "inner-wall",
  "overhang wall": "overhang-wall",
  "overhang perimeter": "overhang-wall",
  "sparse infill": "sparse-infill",
  "internal infill": "sparse-infill",
  "internal solid infill": "internal-solid-infill",
  "solid infill": "internal-solid-infill",
  "top surface": "top-surface",
  "top solid infill": "top-surface",
  "bottom surface": "bottom-surface",
  "bridge": "bridge",
  "bridge infill": "bridge",
  "internal bridge": "bridge",
  "gap infill": "gap-fill",
  "gap fill": "gap-fill",
  ironing: "ironing",
  support: "support",
  "support material": "support",
  "support interface": "support-interface",
  "support material interface": "support-interface",
  "support transition": "support",
  skirt: "skirt",
  "skirt/brim": "skirt",
  brim: "brim",
  "prime tower": "prime-tower",
  "wipe tower": "prime-tower",
  custom: "custom",
};
const idx = (f: Feature) => FEATURES.indexOf(f);
const TRAVEL = idx("travel");

class Grow {
  pos: number[] = [];
  feat: number[] = [];
  tool: number[] = [];
  width: number[] = [];
}

export function createParser(opts?: { travel?: boolean }): { push(chunk: string): void; finish(): ParsedGcode } {
  const travel = !!opts?.travel;
  const layers: GcodeLayer[] = [];
  let cur = new Grow();
  let curZ = 0;
  let lastLayerZ = 0;
  let height = 0;
  let x = 0, y = 0, z = 0, e = 0;
  let relXYZ = false, relE = false;
  let feature = idx("other");
  let tool = 0;
  let toolMax = 0;
  let width = 0;
  let colors: string[] | undefined;
  let rest = "";
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let markers = false;

  const close = () => {
    if (!cur.feat.length) return;
    layers.push({ z: curZ, height: height || curZ - lastLayerZ, positions: new Float32Array(cur.pos), feature: new Uint8Array(cur.feat), tool: new Uint8Array(cur.tool), width: new Float32Array(cur.width) });
    lastLayerZ = curZ;
    cur = new Grow();
  };
  const num = (line: string, k: string): number | undefined => {
    const i = line.indexOf(k, 2);
    if (i < 0) return undefined;
    const v = parseFloat(line.slice(i + 1));
    return Number.isNaN(v) ? undefined : v;
  };
  const line = (raw: string) => {
    const l = raw.trim();
    if (!l) return;
    if (l[0] === ";") {
      const c = l.slice(1).trim();
      if (c === "LAYER_CHANGE" || c === "CHANGE_LAYER") {
        markers = true;
        close();
      } else if (c.startsWith("Z:") || c.startsWith("Z_HEIGHT:")) curZ = parseFloat(c.split(":")[1]);
      else if (c.startsWith("HEIGHT:") || c.startsWith("LAYER_HEIGHT:")) height = parseFloat(c.split(":")[1]);
      else if (c.startsWith("TYPE:") || c.startsWith("FEATURE:")) feature = idx(FEATURE_NAMES[c.split(":")[1].trim().toLowerCase()] ?? "other");
      else if (c.startsWith("WIDTH:")) width = parseFloat(c.split(":")[1]);
      else if (!colors && c.startsWith("filament_colour =")) colors = c.split("=")[1].trim().split(";").map((s) => s.trim());
      return;
    }
    const semi = l.indexOf(";");
    const cmd = semi >= 0 ? l.slice(0, semi).trim() : l;
    const word = cmd.split(" ", 1)[0].toUpperCase();
    if (word === "G0" || word === "G1") {
      const nx = num(cmd, "X"), ny = num(cmd, "Y"), nz = num(cmd, "Z"), ne = num(cmd, "E");
      const tx = nx === undefined ? x : relXYZ ? x + nx : nx;
      const ty = ny === undefined ? y : relXYZ ? y + ny : ny;
      const tz = nz === undefined ? z : relXYZ ? z + nz : nz;
      const de = ne === undefined ? 0 : relE ? ne : ne - e;
      if (ne !== undefined) e = relE ? e + ne : ne;
      const moved = tx !== x || ty !== y;
      if (moved && (de > 0 || travel)) {
        const extr = de > 0;
        if (!markers && extr && tz !== curZ) {
          close();
          curZ = tz;
        }
        cur.pos.push(x, y, z, tx, ty, tz);
        cur.feat.push(extr ? feature : TRAVEL);
        cur.tool.push(tool);
        cur.width.push(extr ? width : 0);
        if (extr) {
          for (const [i, v] of [tx, ty, tz].entries()) {
            if (v < min[i]) min[i] = v;
            if (v > max[i]) max[i] = v;
          }
        }
      }
      x = tx;
      y = ty;
      z = tz;
    } else if (word === "G90") relXYZ = false;
    else if (word === "G91") relXYZ = true;
    else if (word === "M82") relE = false;
    else if (word === "M83") relE = true;
    else if (word === "G92") {
      const ne = num(cmd, "E");
      if (ne !== undefined) e = ne;
    } else if (/^T\d+$/.test(word)) {
      tool = parseInt(word.slice(1), 10);
      if (tool > toolMax) toolMax = tool;
    }
  };
  return {
    push(chunk: string) {
      const text = rest + chunk;
      const lines = text.split("\n");
      rest = lines.pop() ?? "";
      for (const l of lines) line(l);
    },
    finish(): ParsedGcode {
      if (rest) line(rest);
      rest = "";
      close();
      if (min[0] === Infinity) {
        min.fill(0);
        max.fill(0);
      }
      return { layers, toolCount: toolMax + 1, bounds: { min, max }, colors, warnings: [] };
    },
  };
}
