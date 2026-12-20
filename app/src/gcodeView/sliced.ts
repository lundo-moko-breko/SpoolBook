/**
 * What a sliced file holds for the preview: its plates (each with the
 * slicer's picture, time, grams and filaments), the printer's bed, the
 * filament colors, and a stream of one plate's G-code.
 */
import { entryBytes, entryStream, entryText, zipEntries, type RangeSource, type ZipEntry } from "./zip";

export interface PlateFilament {
  /** The file's filament number, 1-based (the printer slot it feeds from). */
  id: number;
  material: string;
  color: string;
  grams?: number;
}

export interface SlicedPlate {
  index: number;
  /** Bytes of G-code (unpacked). */
  size: number;
  time_s?: number;
  grams?: number;
  filaments: PlateFilament[];
  objects: string[];
  /** The slicer's picture of the plate, a blob: URL, once read. */
  picture?: string;
}

export interface SlicedFileView {
  kind: "gcode.3mf" | "gcode";
  plates: SlicedPlate[];
  /** Filament colors by slot (0-based), from the project's settings. */
  colors: string[];
  /** Bed outline (mm), when the settings say. */
  bed?: [number, number][];
  /** Build height, mm. */
  height?: number;
  printer?: string;
  /** Reads one plate's G-code as text. */
  open(plate: number, opts?: { onRead?: (done: number, total: number) => void; signal?: AbortSignal }): Promise<ReadableStream<string>>;
  /** Frees picture URLs. */
  close(): void;
}

const attr = (tag: string, key: string) => {
  const m = tag.match(new RegExp(`\\s${key}="([^"]*)"`));
  return m ? m[1].replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") : undefined;
};
const meta = (block: string, key: string) => {
  const m = block.match(new RegExp(`<metadata[^>]*key="${key}"[^>]*>`));
  return m ? attr(m[0], "value") : undefined;
};
const num = (s?: string) => {
  const n = s === undefined ? NaN : parseFloat(s);
  return Number.isFinite(n) ? n : undefined;
};
const hex = (c?: string) => {
  const t = (c ?? "").trim().replace(/^#/, "");
  return /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(t) ? `#${t.slice(0, 6).toLowerCase()}` : "";
};

/** Plate details from Metadata/slice_info.config. */
export function plateStats(config: string): Map<number, Omit<SlicedPlate, "size" | "picture">> {
  const out = new Map<number, Omit<SlicedPlate, "size" | "picture">>();
  for (const m of config.matchAll(/<plate>([\s\S]*?)<\/plate>/g)) {
    const b = m[1];
    const index = num(meta(b, "index"));
    if (!index) continue;
    const filaments: PlateFilament[] = [];
    for (const f of b.matchAll(/<filament\s[^>]*>/g)) {
      const id = num(attr(f[0], "id"));
      if (!id) continue;
      filaments.push({ id, material: attr(f[0], "type") ?? "", color: hex(attr(f[0], "color")), grams: num(attr(f[0], "used_g")) });
    }
    const objects = [...b.matchAll(/<object\s[^>]*>/g)].filter((o) => attr(o[0], "skipped") !== "true").map((o) => attr(o[0], "name") ?? "").filter(Boolean);
    out.set(index, { index, time_s: num(meta(b, "prediction")), grams: num(meta(b, "weight")), filaments, objects });
  }
  return out;
}

/** `["0x0","256x0","256x256","0x256"]` (or "0,0") → points. */
export function bedShape(area: unknown): [number, number][] | undefined {
  if (!Array.isArray(area)) return undefined;
  const pts = area.map((p) => String(p).split(/[x,]/).map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite)) as [number, number][];
  return pts.length >= 3 ? pts : undefined;
}

const PLATE_GCODE = /^Metadata\/plate_(\d+)\.gcode$/;

function textStream(bytes: ReadableStream<Uint8Array>): ReadableStream<string> {
  return bytes.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>);
}

/** Opens a sliced file: a .gcode.3mf (any number of plates) or a plain .gcode. */
export async function openSliced(src: RangeSource, name: string): Promise<SlicedFileView> {
  const lower = name.toLowerCase();
  if (lower.endsWith(".bgcode")) throw new Error("Binary G-code (.bgcode) can't be previewed yet. Export plain G-code or a .gcode.3mf.");
  const head = await src.read(0, Math.min(4, src.size));
  const zipped = head[0] === 0x50 && head[1] === 0x4b;
  if (!zipped) {
    if (lower.endsWith(".3mf")) throw new Error("That .3mf isn't readable.");
    // Plain G-code: the colors are in the settings block, near the end.
    const tailLen = Math.min(src.size, 256 * 1024);
    const tail = new TextDecoder().decode(await src.read(src.size - tailLen, tailLen));
    const colors = (tail.match(/;\s*filament_colou?r\s*=\s*([^\n]*)/)?.[1] ?? "").split(/[;,]/).map(hex).filter(Boolean);
    const bed = bedShape((tail.match(/;\s*(?:printable_area|bed_shape)\s*=\s*([^\n]*)/)?.[1] ?? "").split(","));
    const height = num(tail.match(/;\s*(?:printable_height|max_print_height)\s*=\s*([\d.]+)/)?.[1]);
    return {
      kind: "gcode",
      plates: [{ index: 1, size: src.size, filaments: [], objects: [] }],
      colors,
      bed,
      height,
      printer: tail.match(/;\s*printer_model\s*=\s*([^\n]*)/)?.[1]?.trim() || undefined,
      async open(_plate, opts) {
        let at = 0;
        const piece = 4 * 1024 * 1024;
        const raw = new ReadableStream<Uint8Array>({
          async pull(ctl) {
            if (opts?.signal?.aborted) return ctl.error(new DOMException("Stopped", "AbortError"));
            if (at >= src.size) return ctl.close();
            const n = Math.min(piece, src.size - at);
            ctl.enqueue(await src.read(at, n));
            at += n;
            opts?.onRead?.(at, src.size);
          },
        });
        return textStream(raw);
      },
      close() {},
    };
  }
  const entries = await zipEntries(src);
  const byName = new Map(entries.map((e) => [e.name, e] as [string, ZipEntry]));
  const gcodes = entries.map((e) => ({ e, m: e.name.match(PLATE_GCODE) })).filter((x) => x.m).map((x) => ({ e: x.e, index: parseInt(x.m![1], 10) }));
  if (!gcodes.length) throw new Error('This .3mf hasn\'t been sliced. Slice it first, or export it from the slicer as a sliced file (.gcode.3mf).');
  gcodes.sort((a, b) => a.index - b.index);
  const info = byName.get("Metadata/slice_info.config");
  const stats = info ? plateStats(await entryText(src, info).catch(() => "")) : new Map();
  let colors: string[] = [];
  let bed: [number, number][] | undefined;
  let height: number | undefined;
  let printer: string | undefined;
  const ps = byName.get("Metadata/project_settings.config");
  if (ps) {
    try {
      const cfg = JSON.parse(await entryText(src, ps));
      colors = (Array.isArray(cfg.filament_colour) ? cfg.filament_colour : []).map((c: unknown) => hex(String(c)));
      bed = bedShape(cfg.printable_area);
      height = num(String(cfg.printable_height ?? ""));
      printer = typeof cfg.printer_model === "string" && cfg.printer_model ? cfg.printer_model : undefined;
    } catch {
      /* the preview still works without the settings */
    }
  }
  const urls: string[] = [];
  const plates: SlicedPlate[] = [];
  for (const g of gcodes) {
    const s = stats.get(g.index);
    const plate: SlicedPlate = { index: g.index, size: g.e.size, filaments: s?.filaments ?? [], objects: s?.objects ?? [], time_s: s?.time_s, grams: s?.grams };
    const png = byName.get(`Metadata/plate_${g.index}.png`) ?? byName.get(`Metadata/plate_no_light_${g.index}.png`);
    if (png && png.size < 2_000_000) {
      try {
        const b = await entryBytes(src, png);
        plate.picture = URL.createObjectURL(new Blob([b as BlobPart], { type: "image/png" }));
        urls.push(plate.picture);
      } catch {
        /* no picture */
      }
    }
    plates.push(plate);
  }
  return {
    kind: "gcode.3mf",
    plates,
    colors,
    bed,
    height,
    printer,
    async open(plate, opts) {
      const g = gcodes.find((x) => x.index === plate) ?? gcodes[0];
      return textStream(await entryStream(src, g.e, { onRead: opts?.onRead, signal: opts?.signal }));
    },
    close() {
      for (const u of urls) URL.revokeObjectURL(u);
    },
  };
}
