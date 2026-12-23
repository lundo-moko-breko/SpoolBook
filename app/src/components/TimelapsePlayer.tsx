import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, inHub } from "../api";
import { frameDelayMs, splitFinishIndex } from "../timelapseTiming";
import type { MediaItem, TimelapseFrameMeta } from "../types";
import { portal } from "./portal";
import TimelapseExportDialog from "./TimelapseExportDialog";

const SPEEDS = [5, 10, 15, 30, 60] as const;
type Speed = (typeof SPEEDS)[number];
const SPEED_STORAGE_KEY = "spoolbook.timelapse.fps";
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

function loadSavedSpeed(): Speed {
  try {
    const raw = Number(localStorage.getItem(SPEED_STORAGE_KEY));
    if ((SPEEDS as readonly number[]).includes(raw)) return raw as Speed;
  } catch {
    /* storage unavailable */
  }
  return 15;
}

function formatApproxLength(frames: number, fps: number): string {
  const secs = Math.max(1, Math.round(frames / Math.max(1, fps)));
  if (secs < 60) return `about ${secs} s`;
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return s === 0 ? `about ${m} m` : `about ${m} m ${s} s`;
}

/** Format a timelapse duration in seconds as m:ss. */
export function timelapseDuration(frames?: number | null, fps = 15): string {
  const n = Math.max(0, frames ?? 0);
  const secs = Math.round(n / fps);
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function TimelapsePlayer(props: {
  item: MediaItem;
  title?: string;
  subtitle?: string;
  onVideoExported?: (videoPath: string, sizeBytes: number) => void;
  onClose: () => void;
}) {
  const { item } = props;
  const [frames, setFrames] = useState<string[]>([]);
  const [meta, setMeta] = useState<TimelapseFrameMeta[]>([]);
  const [styleUsed, setStyleUsed] = useState<string | null>(null);
  const [videoPath, setVideoPath] = useState<string | null>(item.video ?? null);
  const [videoSize, setVideoSize] = useState<number | null>(item.video_size ?? null);
  const [encoderAvailable, setEncoderAvailable] = useState<boolean>(true);
  const [encoderNote, setEncoderNote] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [fps, setFps] = useState<Speed>(loadSavedSpeed);
  const [loop, setLoop] = useState(true);
  const [alignOn, setAlignOn] = useState(true);
  const [deflickerOn, setDeflickerOn] = useState(true);
  const [easeEnd, setEaseEnd] = useState(true);
  const [analysing, setAnalysing] = useState(false);
  const [analyseErr, setAnalyseErr] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [currentSrc, setCurrentSrc] = useState<string | null>(null);

  const cacheRef = useRef<Map<string, string>>(new Map());
  const inflightRef = useRef<Set<string>>(new Set());
  const boxRef = useRef<HTMLDivElement>(null);

  const loadFrame = useCallback(async (path: string): Promise<string | null> => {
    const cached = cacheRef.current.get(path);
    if (cached) return cached;
    if (inflightRef.current.has(path)) return null;
    inflightRef.current.add(path);
    try {
      const url = await api.mediaPicture(path);
      cacheRef.current.set(path, url);
      return url;
    } catch {
      return null;
    } finally {
      inflightRef.current.delete(path);
    }
  }, []);

  // Fetch the frame list for this timelapse.
  useEffect(() => {
    let dead = false;
    cacheRef.current.clear();
    inflightRef.current.clear();
    setFrames([]);
    setMeta([]);
    setStyleUsed(null);
    setIndex(0);
    setPlaying(false);
    setCurrentSrc(null);
    setError(null);
    setAnalyseErr(null);
    if (!item.path) {
      setLoadingList(false);
      setError("No timelapse file is linked to this print.");
      return;
    }
    setLoadingList(true);
    api
      .mediaTimelapse(item.path)
      .then((res) => {
        if (dead) return;
        setFrames(res.frames);
        setMeta(res.meta ?? []);
        setStyleUsed(res.style_used ?? null);
        setVideoPath(res.video ?? item.video ?? null);
        setVideoSize(res.video_size ?? item.video_size ?? null);
        setEncoderAvailable(res.encoder_available ?? true);
        setEncoderNote(res.encoder_note ?? null);
        if (res.frames.length === 0) {
          setError(item.reason_detail || "No frames were saved for this timelapse.");
        }
      })
      .catch((e) => {
        if (!dead) setError(String(e).replace(/^Error:\s*/, ""));
      })
      .finally(() => {
        if (!dead) setLoadingList(false);
      });
    return () => {
      dead = true;
    };
  }, [item.path, item.reason_detail]);

  const metaByFile = useMemo(() => {
    const m = new Map<string, TimelapseFrameMeta>();
    for (const entry of meta) m.set(entry.file, entry);
    return m;
  }, [meta]);

  const finishStart = useMemo(() => splitFinishIndex(frames, meta), [frames, meta]);
  const hasFinish = finishStart < frames.length;

  const { hasAlign, hasGain, cropScale } = useMemo(() => {
    let anyAlign = false;
    let anyGain = false;
    let maxDx = 0;
    let maxDy = 0;
    for (const m of meta) {
      if (m.dx !== undefined || m.dy !== undefined) anyAlign = true;
      if (m.gain !== undefined) anyGain = true;
      if (m.align !== "skipped") {
        maxDx = Math.max(maxDx, Math.abs(m.dx ?? 0));
        maxDy = Math.max(maxDy, Math.abs(m.dy ?? 0));
      }
    }
    const scaleX = 1 / Math.max(0.5, 1 - 2 * maxDx);
    const scaleY = 1 / Math.max(0.5, 1 - 2 * maxDy);
    return { hasAlign: anyAlign, hasGain: anyGain, cropScale: Math.max(scaleX, scaleY) };
  }, [meta]);

  const curFile = frames[index]?.split("/").pop() ?? "";
  const curMeta = curFile ? metaByFile.get(curFile) : undefined;

  const imgStyle = useMemo<React.CSSProperties>(() => {
    const style: React.CSSProperties = {};
    if (alignOn && hasAlign && curMeta && curMeta.align !== "skipped") {
      const dx = curMeta.dx ?? 0;
      const dy = curMeta.dy ?? 0;
      style.transform = `scale(${cropScale.toFixed(4)}) translate(${(-dx * 100).toFixed(3)}%, ${(-dy * 100).toFixed(3)}%)`;
    } else if (alignOn && hasAlign && cropScale > 1.0001) {
      style.transform = `scale(${cropScale.toFixed(4)})`;
    }
    if (deflickerOn && hasGain && curMeta?.gain !== undefined) {
      style.filter = `brightness(${curMeta.gain.toFixed(4)})`;
    }
    return style;
  }, [alignOn, deflickerOn, hasAlign, hasGain, curMeta, cropScale]);

  const runAnalyse = async () => {
    if (!item.path || analysing) return;
    setAnalysing(true);
    setAnalyseErr(null);
    try {
      const res = await api.mediaTimelapseAnalyse(item.path);
      setFrames(res.frames);
      setMeta(res.meta ?? []);
      if (res.style_used) setStyleUsed(res.style_used);
    } catch (e) {
      setAnalyseErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setAnalysing(false);
    }
  };

  // Load current frame and progressively preload a small window ahead.
  useEffect(() => {
    if (!frames.length) return;
    let dead = false;
    const path = frames[index];
    const cached = cacheRef.current.get(path);
    if (cached) {
      setCurrentSrc(cached);
    } else {
      loadFrame(path).then((url) => {
        if (!dead && url) setCurrentSrc(url);
      });
    }
    for (let offset = 1; offset <= 4; offset++) {
      const nextIdx = index + offset;
      if (nextIdx < frames.length) {
        void loadFrame(frames[nextIdx]);
      } else if (loop && frames.length > 0) {
        void loadFrame(frames[nextIdx % frames.length]);
      }
    }
    return () => {
      dead = true;
    };
  }, [frames, index, loop, loadFrame]);

  // Advance frames while playing, easing smoothly into real time over finish frames.
  useEffect(() => {
    if (!playing || frames.length <= 1) return;
    const ms = frameDelayMs(index, frames.length, finishStart, fps, easeEnd && hasFinish);
    const t = window.setTimeout(() => {
      setIndex((i) => {
        if (i + 1 < frames.length) return i + 1;
        if (loop) return 0;
        setPlaying(false);
        return i;
      });
    }, ms);
    return () => window.clearTimeout(t);
  }, [playing, index, fps, loop, frames.length, finishStart, easeEnd, hasFinish]);

  // Fullscreen state listener.
  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement === boxRef.current);
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement === boxRef.current) {
      document.exitFullscreen?.().catch(() => {});
    } else {
      boxRef.current?.requestFullscreen?.().catch(() => {});
    }
  };

  const step = useCallback(
    (delta: number) => {
      if (!frames.length) return;
      setPlaying(false);
      setIndex((i) => {
        const next = i + delta;
        if (next < 0) return loop ? frames.length - 1 : 0;
        if (next >= frames.length) return loop ? 0 : frames.length - 1;
        return next;
      });
    },
    [frames.length, loop],
  );

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (exportOpen) return;
      if (e.key === "Escape" && !document.fullscreenElement) {
        props.onClose();
      } else if (e.key === " " && !(e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
        e.preventDefault();
        if (frames.length > 1) setPlaying((p) => !p);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        step(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        step(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.onClose, frames.length, step, exportOpen]);

  const total = frames.length || item.frame_count || 0;
  const maxIdx = Math.max(0, frames.length - 1);
  const styleLabel =
    styleUsed === "steady"
      ? "Steady"
      : styleUsed === "interval_fallback"
        ? "Interval (no layer info)"
        : "";

  return portal(
    <div className="modal-scrim tl-scrim" role="dialog" aria-modal="true" aria-label="Timelapse player" onClick={props.onClose}>
      <div className="modal tl-modal" ref={boxRef} onClick={(e) => e.stopPropagation()}>
        <div className="tl-head">
          <div className="tl-title-wrap">
            <h3>{props.title || item.file || "Timelapse"}</h3>
            <p className="muted small">
              {[props.subtitle, styleLabel, total ? `${total} frame${total === 1 ? "" : "s"}` : "", total ? `${timelapseDuration(total, fps)} at ${fps} fps` : ""].filter(Boolean).join(" · ")}
            </p>
          </div>
          <button type="button" className="btn ghost small" onClick={props.onClose} aria-label="Close">×</button>
        </div>

        <div className="tl-stage">
          {loadingList ? (
            <div className="muted small">Loading timelapse…</div>
          ) : error ? (
            <div className="notice small">{error}</div>
          ) : currentSrc ? (
            <div className="tl-frame-clip">
              <img src={currentSrc} style={imgStyle} alt={`Timelapse frame ${index + 1} of ${frames.length}`} />
            </div>
          ) : (
            <div className="muted small">Loading frame…</div>
          )}
        </div>

        {frames.length > 0 && (
          <div className="tl-controls">
            <div className="tl-scrub-row">
              <input
                type="range"
                className="tl-scrub"
                aria-label="Timelapse position"
                min={0}
                max={maxIdx}
                value={Math.min(index, maxIdx)}
                onChange={(e) => {
                  setPlaying(false);
                  setIndex(Number(e.target.value));
                }}
              />
              <span className="tl-counter small muted">
                {index + 1} / {frames.length}
              </span>
            </div>

            <div className="tl-btn-row">
              <div className="tl-transport">
                <button type="button" className="btn small-btn" onClick={() => step(-1)} aria-label="Previous frame" title="Previous frame (←)">
                  ‹
                </button>
                <button
                  type="button"
                  className="btn primary small-btn tl-play"
                  disabled={frames.length <= 1}
                  onClick={() => {
                    if (!playing && index >= maxIdx) setIndex(0);
                    setPlaying((p) => !p);
                  }}
                >
                  {playing ? "Pause" : "Play"}
                </button>
                <button type="button" className="btn small-btn" onClick={() => step(1)} aria-label="Next frame" title="Next frame (→)">
                  ›
                </button>
              </div>

              <div className="tl-opts">
                <label className="small muted tl-speed">
                  Speed{" "}
                  <select
                    aria-label="Playback speed"
                    value={fps}
                    onChange={(e) => {
                      const next = Number(e.target.value) as Speed;
                      setFps(next);
                      try {
                        localStorage.setItem(SPEED_STORAGE_KEY, String(next));
                      } catch {
                        /* ignore */
                      }
                    }}
                  >
                    {SPEEDS.map((s) => (
                      <option key={s} value={s}>{s} fps</option>
                    ))}
                  </select>
                  {total > 0 && <span className="tl-speed-len">({formatApproxLength(total, fps)})</span>}
                </label>
                <label className="check small">
                  <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
                  Loop
                </label>
                <label className="check small" title="Shift and crop frames to remove camera jitter">
                  <input type="checkbox" checked={alignOn} onChange={(e) => setAlignOn(e.target.checked)} />
                  Align frames
                </label>
                <label className="check small" title="Smooth brightness changes between frames">
                  <input type="checkbox" checked={deflickerOn} onChange={(e) => setDeflickerOn(e.target.checked)} />
                  Deflicker
                </label>
                {hasFinish && (
                  <label className="check small" title="Slow down smoothly into real time over the finish frames">
                    <input type="checkbox" checked={easeEnd} onChange={(e) => setEaseEnd(e.target.checked)} />
                    Ease into real time
                  </label>
                )}
                {!inHub && frames.length > 1 && (
                  <button
                    type="button"
                    className="btn small-btn"
                    disabled={analysing}
                    onClick={runAnalyse}
                    title="Compute frame alignment and deflicker values without modifying saved images"
                  >
                    {analysing ? "Analysing…" : hasAlign || hasGain ? "Re-analyse" : "Analyse"}
                  </button>
                )}
                {!inHub && (
                  <button
                    type="button"
                    className="btn small-btn"
                    disabled={!encoderAvailable}
                    title={!encoderAvailable ? (encoderNote || "Install ffmpeg to export timelapse videos on Linux.") : "Export this timelapse as an H.264 .m4v video"}
                    onClick={() => {
                      setPlaying(false);
                      setExportOpen(true);
                    }}
                  >
                    {videoPath ? "Re-export…" : "Export video…"}
                  </button>
                )}
                {!inHub && videoPath && (
                  <button
                    type="button"
                    className="btn small-btn"
                    onClick={() => {
                      api.mediaReveal(videoPath).catch((e) => setAnalyseErr(String(e).replace(/^Error:\s*/, "")));
                    }}
                  >
                    {isMac ? "Show in Finder" : "Show in folder"}
                  </button>
                )}
                {inHub && videoPath && (
                  <a
                    className="btn small-btn"
                    href={api.mediaVideoDownloadUrl(videoPath, true)}
                    download
                  >
                    Download video
                  </a>
                )}
                <button type="button" className="btn small-btn" onClick={toggleFullscreen}>
                  {isFullscreen ? "Exit full screen" : "Full screen"}
                </button>
              </div>
            </div>
            {!inHub && !encoderAvailable && encoderNote && (
              <div className="small muted">{encoderNote}</div>
            )}
            {analyseErr && <div className="small warn-text">{analyseErr}</div>}
          </div>
        )}

        {item.gaps ? (
          <div className="muted small tl-gaps">
            Note: {item.gaps} missed frame{item.gaps === 1 ? "" : "s"} while the camera was unavailable.
          </div>
        ) : null}
      </div>
      {exportOpen && (
        <TimelapseExportDialog
          item={item}
          title={props.title}
          initialFrames={frames}
          initialMeta={meta}
          initialVideo={videoPath}
          initialVideoSize={videoSize}
          initialEncoderAvailable={encoderAvailable}
          initialEncoderNote={encoderNote}
          initialAlign={alignOn}
          initialDeflicker={deflickerOn}
          onVideoExported={(vp, sz) => {
            setVideoPath(vp);
            setVideoSize(sz);
            props.onVideoExported?.(vp, sz);
          }}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>,
  );
}
