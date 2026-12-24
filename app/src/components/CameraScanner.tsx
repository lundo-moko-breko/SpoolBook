import { useEffect, useRef, useState } from "react";
import { inDemo } from "../api";

/** What the scanner read, in words: "UPC", "EAN", "QR code", "Code 128". */
export const FORMAT_NAME: Record<string, string> = {
  ean_13: "EAN",
  ean_8: "EAN-8",
  upc_a: "UPC",
  upc_e: "UPC-E",
  code_128: "Code 128",
  qr_code: "QR code",
  data_matrix: "Data Matrix",
};
const FORMATS = Object.keys(FORMAT_NAME);

type Decoder = (src: HTMLCanvasElement) => Promise<{ text: string; format: string } | null>;

/** zxing-wasm's names for the formats we read, to ours. */
const WASM_FORMAT: Record<string, string> = { EAN13: "ean_13", EAN8: "ean_8", UPCA: "upc_a", UPCE: "upc_e", Code128: "code_128", QRCode: "qr_code", DataMatrix: "data_matrix" };

/** ZXing-C++ compiled to WebAssembly: the reader many native apps use, served by the app itself (works offline). */
async function wasmDecoder(): Promise<Decoder> {
  const [{ readBarcodes, prepareZXingModule }, { default: wasmUrl }] = await Promise.all([import("zxing-wasm/reader"), import("zxing-wasm/reader/zxing_reader.wasm?url")]);
  await prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path) }, fireImmediately: true });
  const formats = Object.keys(WASM_FORMAT) as ("EAN13" | "EAN8" | "UPCA" | "UPCE" | "Code128" | "QRCode" | "DataMatrix")[];
  return async (src) => {
    const img = src.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, src.width, src.height);
    const [hit] = await readBarcodes(img, { formats, tryHarder: true, tryRotate: true, maxNumberOfSymbols: 1 });
    return hit?.isValid && hit.text ? { text: hit.text, format: WASM_FORMAT[hit.format] ?? String(hit.format).toLowerCase() } : null;
  };
}

/** The phone's own barcode reader where there is one (Android Chrome), else ZXing-C++ (WebAssembly), else ZXing in JavaScript. */
async function makeDecoder(): Promise<Decoder> {
  const BD = (globalThis as { BarcodeDetector?: { new (o: { formats: string[] }): { detect(s: CanvasImageSource): Promise<{ rawValue: string; format: string }[]> }; getSupportedFormats?: () => Promise<string[]> } }).BarcodeDetector;
  if (BD) {
    try {
      const supported = (await BD.getSupportedFormats?.()) ?? FORMATS;
      const formats = FORMATS.filter((f) => supported.includes(f));
      if (formats.length) {
        const d = new BD({ formats });
        return async (src) => {
          const [hit] = await d.detect(src);
          return hit ? { text: hit.rawValue, format: hit.format } : null;
        };
      }
    } catch {
      /* fall back to ZXing */
    }
  }
  try {
    return await wasmDecoder();
  } catch {
    /* no WebAssembly: the JavaScript port */
  }
  const z = await import("@zxing/library");
  const hints = new Map<number, unknown>([
    [z.DecodeHintType.POSSIBLE_FORMATS, [z.BarcodeFormat.EAN_13, z.BarcodeFormat.EAN_8, z.BarcodeFormat.UPC_A, z.BarcodeFormat.UPC_E, z.BarcodeFormat.CODE_128, z.BarcodeFormat.QR_CODE]],
    [z.DecodeHintType.TRY_HARDER, true],
  ]);
  const reader = new z.MultiFormatReader();
  reader.setHints(hints);
  return async (src) => {
    try {
      const res = reader.decodeWithState(new z.BinaryBitmap(new z.HybridBinarizer(new z.HTMLCanvasElementLuminanceSource(src))));
      return { text: res.getText(), format: String(z.BarcodeFormat[res.getBarcodeFormat()]).toLowerCase() };
    } catch {
      return null; // nothing in this frame
    }
  };
}

/** A UPC/EAN spaced the way it's printed, so it's easy to compare with the box. */
export function showBarcode(text: string): string {
  if (/^\d{12}$/.test(text)) return `${text[0]} ${text.slice(1, 6)} ${text.slice(6, 11)} ${text[11]}`;
  if (/^\d{13}$/.test(text)) return `${text[0]} ${text.slice(1, 7)} ${text.slice(7)}`;
  return text;
}

/**
 * The camera as a scanner, for QR labels and product barcodes. It reads only
 * what's inside the aiming box, at full camera resolution, and says what it
 * read straight away. A photo works too, for when live video won't focus.
 */
/** A JPEG no bigger than `max` pixels on its long side, small enough to send to the Hub. */
async function shrink(src: CanvasImageSource & { width?: number; height?: number; videoWidth?: number; videoHeight?: number }, max = 2400): Promise<Blob> {
  const w = src.videoWidth || src.width || 0, h = src.videoHeight || src.height || 0;
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height);
  return new Promise((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error("Couldn't take the picture."))), "image/jpeg", 0.9));
}

/**
 * The camera as a scanner. `assist` asks the computer (Apple Vision on a Mac,
 * through the Hub on a phone) to read the aiming box when the phone's own
 * reader hasn't found anything for a moment.
 */
export default function CameraScanner(props: {
  onScan: (text: string, format?: string) => void;
  onLabel?: (image: Blob) => Promise<void>;
  assist?: (image: Blob) => Promise<{ text: string; format: string } | null>;
  /** Set to a function that takes a still of the whole picture, for reading everything on a label. */
  grab?: { current: (() => Promise<Blob>) | null };
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState<{ text: string; format: string; at: number } | null>(null);
  const [slow, setSlow] = useState(false);
  const [track, setTrack] = useState<MediaStreamTrack | null>(null);
  const [torch, setTorch] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [photoBusy, setPhotoBusy] = useState(false);
  const decoder = useRef<Promise<Decoder> | null>(null);
  const onScan = useRef(props.onScan);
  onScan.current = props.onScan;
  const assist = useRef(props.assist);
  assist.current = props.assist;
  const [helping, setHelping] = useState(false);
  const last = useRef({ text: "", at: 0 });

  const report = (text: string, format: string) => {
    // The same code stays in view for a while: count it once, until it's been
    // out of view for a couple of seconds (then it's a new box with the same code).
    if (text === last.current.text && Date.now() - last.current.at < 2500) {
      last.current.at = Date.now();
      return;
    }
    last.current = { text, at: Date.now() };
    setSeen({ text, format, at: Date.now() });
    setSlow(false);
    navigator.vibrate?.(60);
    onScan.current(text, format);
  };

  useEffect(() => {
    if (!props.grab) return;
    props.grab.current = () => (video.current?.videoWidth ? shrink(video.current) : Promise.reject(new Error("The camera isn't ready yet.")));
    return () => {
      if (props.grab) props.grab.current = null;
    };
  }, [props.grab]);

  useEffect(() => {
    if (inDemo) return;
    decoder.current ??= makeDecoder();
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let slowTimer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const canvas = document.createElement("canvas");
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        const v = video.current!;
        v.srcObject = stream;
        await v.play().catch(() => {});
        const t = stream.getVideoTracks()[0];
        const caps = (t.getCapabilities?.() ?? {}) as { focusMode?: string[] };
        if (caps.focusMode?.includes("continuous")) t.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] }).catch(() => {});
        setTrack(t);
        const decode = await decoder.current!;
        slowTimer = setTimeout(() => setSlow(true), 8000);
        let busy = false;
        let assistBusy = false;
        let assistAt = 0;
        let assistOff = false;
        timer = setInterval(async () => {
          if (busy || !v.videoWidth) return;
          busy = true;
          try {
            // The part of the frame inside the aiming box (the video is cropped to fill its frame).
            const ew = v.clientWidth, eh = v.clientHeight, vw = v.videoWidth, vh = v.videoHeight;
            const scale = Math.max(ew / vw, eh / vh);
            const bw = (ew * 0.84) / scale, bh = (eh * 0.6) / scale;
            const sx = (vw - bw) / 2, sy = (vh - bh) / 2;
            // Small enough to be quick, big enough for thin bars.
            const k = Math.min(1, 1280 / bw);
            canvas.width = Math.round(bw * k);
            canvas.height = Math.round(bh * k);
            canvas.getContext("2d", { willReadFrequently: true })!.drawImage(v, sx, sy, bw, bh, 0, 0, canvas.width, canvas.height);
            const hit = await decode(canvas).catch(() => null);
            if (hit) report(hit.text, hit.format);
            // Nothing for a moment: let the computer have a look, about once a second.
            else if (assist.current && !assistOff && !assistBusy && Date.now() - assistAt > 1200 && Date.now() - last.current.at > 2500) {
              assistBusy = true;
              assistAt = Date.now();
              setHelping(true);
              const ask = assist.current;
              new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.85))
                .then((b) => (b ? ask(b) : null))
                .then((h) => {
                  if (!h) return;
                  // The computer only looks every second or two, so "out of view" means longer here.
                  if (h.text === last.current.text && Date.now() - last.current.at < 10000) last.current.at = Date.now();
                  else report(h.text, h.format);
                })
                .catch(() => {
                  // Not on a Mac, or the Hub is gone: stop asking.
                  assistOff = true;
                  setHelping(false);
                })
                .finally(() => (assistBusy = false));
            }
          } finally {
            busy = false;
          }
        }, 100);
      } catch (e) {
        const msg = String(e).replace(/^\w*Error: /, "");
        setError(
          /secure|https/i.test(msg) || !navigator.mediaDevices
            ? "The camera needs a secure (https) page. Open SpoolBook through the Hub's https address."
            : /denied|allowed|permission/i.test(msg)
              ? "SpoolBook isn't allowed to use the camera. Allow it in the browser's site settings, then try again."
              : `The camera didn't start: ${msg}`,
        );
      }
    })();
    return () => {
      stopped = true;
      clearInterval(timer);
      clearTimeout(slowTimer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const caps = (track?.getCapabilities?.() ?? {}) as { torch?: boolean; zoom?: { min: number; max: number } };
  const setTrackOption = (c: Record<string, unknown>) => track?.applyConstraints({ advanced: [c as MediaTrackConstraintSet] }).catch(() => {});

  // A still photo: the phone's camera app focuses close up far better than live video.
  const fromPhoto = async (file: File) => {
    setPhotoBusy(true);
    setError(null);
    try {
      decoder.current ??= makeDecoder();
      const decode = await decoder.current;
      const img = await createImageBitmap(file);
      const k = Math.min(1, 2000 / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * k);
      c.height = Math.round(img.height * k);
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      const hit = await decode(c);
      if (hit) {
        last.current = { text: "", at: 0 };
        report(hit.text, hit.format);
      } else setError("No barcode or QR code found in that photo. Fill the photo with the barcode, keep it sharp and avoid glare.");
    } catch (e) {
      setError(`Couldn't read that photo: ${String(e).replace(/^\w*Error: /, "")}`);
    } finally {
      setPhotoBusy(false);
    }
  };

  // Label text (a maker's SKU or serial) is read by the computer, from the live picture or a photo.
  const [labelBusy, setLabelBusy] = useState(false);
  const readLabel = async (get: () => Promise<Blob>) => {
    if (!props.onLabel) return;
    setLabelBusy(true);
    setError(null);
    try {
      await props.onLabel(await get());
    } catch (e) {
      setError(String(e).replace(/^\w*Error: /, ""));
    } finally {
      setLabelBusy(false);
    }
  };

  if (inDemo) {
    return (
      <div className="scan-camera">
        <div className="notice small">Not in the demo.</div>
      </div>
    );
  }

  const fresh = seen && Date.now() - seen.at < 1500;
  return (
    <div className="scan-camera">
      <div className="scan-view">
        <video ref={video} muted playsInline autoPlay />
        <div className={`scan-aim ${fresh ? "locked" : ""}`}>
          <i className="c tl" /><i className="c tr" /><i className="c bl" /><i className="c br" />
          {!fresh && <i className="aim-line" />}
        </div>
        <div className="scan-status">
          {seen ? (
            <>
              Read {FORMAT_NAME[seen.format] ?? seen.format} <b className="mono">{showBarcode(seen.text)}</b>
            </>
          ) : slow ? (
            "Nothing yet. Move back a little so it's sharp, try 2×, or take a photo."
          ) : (
            "Hold the barcode or QR code inside the box"
          )}
          {helping && !fresh && <span className="scan-help">Your computer is helping</span>}
        </div>
      </div>
      <div className="scan-tools">
        {caps.zoom && caps.zoom.max >= 2 && (
          <button className={`btn small ${zoom > 1 ? "on" : ""}`} onClick={() => { const z = zoom > 1 ? Math.max(1, caps.zoom!.min) : 2; setZoom(z); setTrackOption({ zoom: z }); }}>
            2×
          </button>
        )}
        {caps.torch && (
          <button className={`btn small ${torch ? "on" : ""}`} onClick={() => { setTorch(!torch); setTrackOption({ torch: !torch }); }}>
            Light
          </button>
        )}
        {props.onLabel && (
          <>
            <button className="btn small" disabled={labelBusy || !track} onClick={() => readLabel(() => shrink(video.current!))} title="Reads the printed text too, like a maker's SKU or serial number">
              {labelBusy ? "Reading…" : "Read the label's text"}
            </button>
            <label className="btn small" title="A photo of a label: barcodes and printed text">
              Photo of a label
              <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) readLabel(async () => shrink(await createImageBitmap(f))); }} />
            </label>
          </>
        )}
        <label className="btn small">
          {photoBusy ? "Reading…" : "Take a photo instead"}
          <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) fromPhoto(f); }} />
        </label>
      </div>
      {error && <div className="notice error small">{error}</div>}
    </div>
  );
}

let audio: AudioContext | null = null;
/** A short beep: higher when it worked, lower when it didn't. */
export function beep(ok: boolean) {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = ok ? 1250 : 330;
    g.gain.value = 0.06;
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + (ok ? 0.08 : 0.2));
  } catch {
    /* no sound available */
  }
}
