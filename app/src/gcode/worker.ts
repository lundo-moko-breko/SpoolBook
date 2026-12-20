import { createParser, parseGcode } from "./parse";
import type { ParsedGcode } from "./types";

type WorkerRequest =
  | { text: string; opts?: { travel?: boolean } }
  | { chunk: string; opts?: { travel?: boolean } }
  | { done: true };

interface WorkerScope {
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: ParsedGcode, transfer: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

let activeParser: ReturnType<typeof createParser> | null = null;

function collectTransfers(parsed: ParsedGcode): Transferable[] {
  const transfers: Transferable[] = [];
  for (let i = 0; i < parsed.layers.length; i++) {
    const layer = parsed.layers[i];
    transfers.push(
      layer.positions.buffer,
      layer.feature.buffer,
      layer.tool.buffer,
      layer.width.buffer,
    );
  }
  return transfers;
}

scope.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if ("text" in msg) {
    activeParser = null;
    const result = parseGcode(msg.text, msg.opts);
    scope.postMessage(result, collectTransfers(result));
    return;
  }

  if ("chunk" in msg) {
    if (!activeParser) {
      activeParser = createParser(msg.opts);
    }
    activeParser.push(msg.chunk);
    return;
  }

  if ("done" in msg && msg.done) {
    const parser = activeParser ?? createParser();
    activeParser = null;
    const result = parser.finish();
    scope.postMessage(result, collectTransfers(result));
  }
};
