import { useEffect, useState } from "react";
import { hubToken } from "./api";

/** How often the page asks the Hub if its stream is still open. */
const CHECK_MS = 2000;
/** How long a camera that wouldn't stream is shown as single pictures before the stream is tried again. */
const RETRY_MS = 60000;

const newId = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36);

/**
 * A printer's live stream through the Hub, for an `<img>`: its address while `on` and the
 * page is visible, else null. While `streaming` is false the caller shows
 * single pictures instead. `failed` is for the image's onError; it stops the stream until
 * it's time to try again.
 *
 * When a stream ends (SpoolBook restarted, the camera went away) browsers keep the last
 * picture and say nothing. So the page asks the Hub every couple of seconds if this stream
 * is still open, and starts a new one when it isn't. A Hub that doesn't answer is asked again.
 */
export function useCameraStream(printer: string, on: boolean): { url: string | null; streaming: boolean; failed: () => void } {
  const [ok, setOk] = useState(true);
  const [seen, setSeen] = useState(() => document.visibilityState === "visible");
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    const f = () => setSeen(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", f);
    return () => document.removeEventListener("visibilitychange", f);
  }, []);
  // A printer with no stream is asked again now and then (a camera that was off may be on).
  useEffect(() => {
    if (ok) return;
    const t = setTimeout(() => setOk(true), RETRY_MS);
    return () => clearTimeout(t);
  }, [ok]);

  const want = on && ok && seen;
  // Every start gets a new id, so the browser never reuses an ended stream.
  useEffect(() => {
    setId(want ? newId() : null);
  }, [want, printer]);

  const base = `/camera/${encodeURIComponent(printer)}/stream`;
  const query = id ? `?t=${encodeURIComponent(hubToken() ?? "")}&v=${id}` : "";
  useEffect(() => {
    if (!want || !id) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    // Twice in a row, in case the question overtakes the stream's own request.
    let gone = 0;
    const check = async () => {
      const ctl = new AbortController();
      const late = setTimeout(() => ctl.abort(), 6000);
      try {
        const res = await fetch(`${base}/open${query}`, { cache: "no-store", signal: ctl.signal });
        const open = res.ok ? (await res.json()).open : undefined;
        gone = open === false ? gone + 1 : 0;
      } catch {
        /* the Hub isn't answering; ask again */
      } finally {
        clearTimeout(late);
      }
      if (stop) return;
      if (gone >= 2) setId(newId());
      else timer = setTimeout(check, CHECK_MS);
    };
    timer = setTimeout(check, CHECK_MS);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [want, id, base, query]);

  return { url: want && id ? base + query : null, streaming: want, failed: () => setOk(false) };
}
