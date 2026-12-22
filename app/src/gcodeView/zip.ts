/**
 * Reads a zip (a .gcode.3mf) a piece at a time: the directory at the end of
 * the file first, then only the entries asked for. A phone reading a 200 MB
 * sliced file from the Hub fetches the directory and the one plate it shows,
 * never the whole file. Deflated entries go through the browser's own
 * DecompressionStream, or fflate where it has none for zips.
 */

/** Something that can hand out pieces of a file. */
export interface RangeSource {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export interface ZipEntry {
  name: string;
  /** 0 stored, 8 deflated. */
  method: number;
  compressedSize: number;
  size: number;
  /** Where the entry's local header starts. */
  headerOffset: number;
}

const u16 = (d: DataView, o: number) => d.getUint16(o, true);
const u32 = (d: DataView, o: number) => d.getUint32(o, true);
const u64 = (d: DataView, o: number) => d.getUint32(o, true) + d.getUint32(o + 4, true) * 2 ** 32;

/** The zip's list of files. Throws when it isn't a zip. */
export async function zipEntries(src: RangeSource): Promise<ZipEntry[]> {
  // The end record is in the last 22 bytes, plus up to 64 KB of comment.
  const tailLen = Math.min(src.size, 22 + 65535 + 20);
  const tailAt = src.size - tailLen;
  const tail = await src.read(tailAt, tailLen);
  const td = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32(td, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("That file isn't a .3mf (it isn't a zip).");
  let count = u16(td, eocd + 10);
  let dirSize = u32(td, eocd + 12);
  let dirAt = u32(td, eocd + 16);
  // Zip64: the real numbers are in the zip64 end record.
  if (dirAt === 0xffffffff || dirSize === 0xffffffff || count === 0xffff) {
    const loc = eocd - 20;
    if (loc < 0 || u32(td, loc) !== 0x07064b50) throw new Error("That zip's directory can't be read.");
    const z64At = u64(td, loc + 8);
    const z = await src.read(z64At, 56);
    const zd = new DataView(z.buffer, z.byteOffset, z.byteLength);
    if (u32(zd, 0) !== 0x06064b50) throw new Error("That zip's directory can't be read.");
    count = u64(zd, 32);
    dirSize = u64(zd, 40);
    dirAt = u64(zd, 48);
  }
  const dir = dirAt >= tailAt && dirAt + dirSize <= src.size ? tail.subarray(dirAt - tailAt, dirAt - tailAt + dirSize) : await src.read(dirAt, dirSize);
  const dd = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  const names = new TextDecoder();
  const out: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= dir.length; n++) {
    if (u32(dd, p) !== 0x02014b50) break;
    const method = u16(dd, p + 10);
    let compressedSize = u32(dd, p + 20);
    let size = u32(dd, p + 24);
    const nameLen = u16(dd, p + 28);
    const extraLen = u16(dd, p + 30);
    const commentLen = u16(dd, p + 32);
    let headerOffset = u32(dd, p + 42);
    const name = names.decode(dir.subarray(p + 46, p + 46 + nameLen));
    // Zip64 extra field: only the values that overflowed are there, in this order.
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const id = u16(dd, e);
      const len = u16(dd, e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) (size = u64(dd, q)), (q += 8);
        if (compressedSize === 0xffffffff) (compressedSize = u64(dd, q)), (q += 8);
        if (headerOffset === 0xffffffff) headerOffset = u64(dd, q);
      }
      e += 4 + len;
    }
    out.push({ name, method, compressedSize, size, headerOffset });
    p = eEnd + commentLen;
  }
  return out;
}

/** Where an entry's data starts (after its local header). */
async function dataAt(src: RangeSource, e: ZipEntry): Promise<number> {
  const h = await src.read(e.headerOffset, 30);
  const hd = new DataView(h.buffer, h.byteOffset, h.byteLength);
  if (u32(hd, 0) !== 0x04034b50) throw new Error(`${e.name} can't be read from the zip.`);
  return e.headerOffset + 30 + u16(hd, 26) + u16(hd, 28);
}

/** Unpacks zip data. Web views before Safari 16.4 (macOS Monterey) can't do it themselves. */
async function inflater(): Promise<ReadableWritablePair<Uint8Array, Uint8Array>> {
  try {
    return new DecompressionStream("deflate-raw") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
  } catch {
    const { Inflate } = await import("fflate");
    const inflate = new Inflate();
    return new TransformStream<Uint8Array, Uint8Array>({
      start(ctl) {
        inflate.ondata = (chunk) => {
          if (chunk.length) ctl.enqueue(chunk);
        };
      },
      transform(chunk) {
        inflate.push(chunk);
      },
      flush() {
        inflate.push(new Uint8Array(0), true);
      },
    });
  }
}

/**
 * An entry's bytes as a stream, read `piece` bytes at a time.
 * `onRead` is told how many of the entry's stored bytes have been fetched.
 */
export async function entryStream(src: RangeSource, e: ZipEntry, opts: { piece?: number; onRead?: (done: number, total: number) => void; signal?: AbortSignal } = {}): Promise<ReadableStream<Uint8Array>> {
  if (e.method !== 0 && e.method !== 8) throw new Error(`${e.name} is packed in a way the preview can't unpack.`);
  const start = await dataAt(src, e);
  const piece = opts.piece ?? 4 * 1024 * 1024;
  let at = 0;
  const raw = new ReadableStream<Uint8Array>({
    async pull(ctl) {
      if (opts.signal?.aborted) {
        ctl.error(new DOMException("Stopped", "AbortError"));
        return;
      }
      if (at >= e.compressedSize) {
        ctl.close();
        return;
      }
      const n = Math.min(piece, e.compressedSize - at);
      const b = await src.read(start + at, n);
      at += n;
      opts.onRead?.(at, e.compressedSize);
      ctl.enqueue(b);
    },
  });
  return e.method === 8 ? raw.pipeThrough(await inflater()) : raw;
}

/** A small entry, whole. */
export async function entryBytes(src: RangeSource, e: ZipEntry): Promise<Uint8Array> {
  const s = await entryStream(src, e, { piece: Math.max(e.compressedSize, 1) });
  const parts: Uint8Array[] = [];
  let n = 0;
  const r = s.getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    parts.push(value);
    n += value.length;
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
}

export async function entryText(src: RangeSource, e: ZipEntry): Promise<string> {
  return new TextDecoder().decode(await entryBytes(src, e));
}

/** A file picked on this device, as a source. */
export function fileSource(f: Blob): RangeSource {
  return { size: f.size, read: async (o, n) => new Uint8Array(await f.slice(o, o + n).arrayBuffer()) };
}
