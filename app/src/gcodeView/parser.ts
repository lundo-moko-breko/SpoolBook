/**
 * The G-code parser the preview uses, behind one function, so the stand-in
 * can be swapped for the real parser (app/src/gcode/, its own branch) in this
 * file alone.
 */
import { createParser } from "./stubParser";
import type { ParsedGcode } from "./gcodeTypes";

export type { Feature, GcodeLayer, ParsedGcode } from "./gcodeTypes";
export { FEATURES } from "./gcodeTypes";

/**
 * Parses G-code arriving as a stream of text, giving the page room to breathe
 * between pieces. `signal` stops it.
 */
export async function parseStream(text: ReadableStream<string>, opts: { travel?: boolean; signal?: AbortSignal } = {}): Promise<ParsedGcode> {
  const p = createParser({ travel: opts.travel });
  const r = text.getReader();
  let breath = performance.now();
  for (;;) {
    if (opts.signal?.aborted) {
      await r.cancel().catch(() => {});
      throw new DOMException("Stopped", "AbortError");
    }
    const { done, value } = await r.read();
    if (done) break;
    p.push(value);
    // Let the page draw (progress) now and then.
    if (performance.now() - breath > 40) {
      await new Promise((res) => setTimeout(res, 0));
      breath = performance.now();
    }
  }
  return p.finish();
}
