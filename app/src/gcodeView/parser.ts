/**
 * The G-code parser the preview uses (app/src/gcode/), run in its worker so
 * a big plate doesn't freeze the page.
 */
import type { ParsedGcode } from "../gcode/types";

export type { Feature, GcodeLayer, ParsedGcode } from "../gcode/types";
export { FEATURES } from "../gcode/types";

/** Parses G-code arriving as a stream of text, in a worker. `signal` stops it. */
export async function parseStream(text: ReadableStream<string>, opts: { travel?: boolean; signal?: AbortSignal } = {}): Promise<ParsedGcode> {
  const worker = new Worker(new URL("../gcode/worker.ts", import.meta.url), { type: "module" });
  try {
    const done = new Promise<ParsedGcode>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<ParsedGcode>) => resolve(e.data);
      worker.onerror = (e) => reject(new Error(`The G-code couldn't be read: ${e.message || "the reader stopped"}`));
      opts.signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")));
    });
    const r = text.getReader();
    for (;;) {
      if (opts.signal?.aborted) {
        await r.cancel().catch(() => {});
        throw new DOMException("Stopped", "AbortError");
      }
      const { done: end, value } = await r.read();
      if (end) break;
      worker.postMessage({ chunk: value, opts: { travel: opts.travel } });
    }
    worker.postMessage({ done: true });
    return await done;
  } finally {
    worker.terminate();
  }
}
