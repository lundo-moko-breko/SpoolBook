import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, bridgePrinter, inHub, inTauri, wallLink } from "../api";
import { DEFAULT_EASE_CURVE, DEFAULT_EASE_SECS, frameDelayMs, splitFinishIndex } from "../timelapseTiming";
import type { ExportJobStatus, MediaItem, TimelapseExportMeta, TimelapseFrameMeta, TimelapseTrim } from "../types";
import { useWatch } from "./CameraWatch";
import { portal } from "./portal";
import TimelapseExportDialog, { formatBytes } from "./TimelapseExportDialog";
import TimelapseVideo from "./TimelapseVideo";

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
  onDeleted?: () => void;
  onClose: () => void;
}) {
  const { item } = props;
  const watch = useWatch();
  const canDownload = !wallLink && !bridgePrinter;
  const canDelete = !inHub || (!wallLink && !bridgePrinter && !!watch?.settings.phone_media_delete);
  const easeSecs = watch?.settings.timelapse_ease_secs ?? DEFAULT_EASE_SECS;
  const easeCurve = watch?.settings.timelapse_ease_curve ?? DEFAULT_EASE_CURVE;

  const [frames, setFrames] = useState<string[]>([]);
  const [meta, setMeta] = useState<TimelapseFrameMeta[]>([]);
  const [styleUsed, setStyleUsed] = useState<string | null>(null);
  const [videoPath, setVideoPath] = useState<string | null>(item.video ?? null);
  const [videoSize, setVideoSize] = useState<number | null>(item.video_size ?? null);
  const [made, setMade] = useState<TimelapseExportMeta | null>(null);
  const [videoRound, setVideoRound] = useState(0);
  const [videoErr, setVideoErr] = useState<string | null>(null);
  const [view, setView] = useState<"video" | "pictures">(item.video ? "video" : "pictures");
  const [making, setMaking] = useState<ExportJobStatus | null>(null);
  // Someone who started using the pictures isn't switched away from them.
  const touchedRef = useRef(false);
  const askedRef = useRef(false);
  const canMake = !wallLink && !bridgePrinter && !!item.path && item.status !== "recording";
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

  const [savedTrim, setSavedTrim] = useState<TimelapseTrim | null>(null);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(0);
  const [trimOpen, setTrimOpen] = useState(false);
  const [trimSaving, setTrimSaving] = useState(false);
  const [trimNote, setTrimNote] = useState<string | null>(null);

  const [downloading, setDownloading] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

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
    setSavedTrim(null);
    setTrimStart(0);
    setTrimEnd(0);
    setTrimNote(null);
    setConfirmDelete(false);
    setMade(null);
    setVideoErr(null);
    setMaking(null);
    setView(item.video ? "video" : "pictures");
    touchedRef.current = false;
    askedRef.current = false;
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
        setMade(res.export ?? null);
        if (res.video) setView("video");
        if (res.export_job) setMaking({ job: res.export_job, state: "running", frame: 0, total: 0 });
        setVideoSize(res.video_size ?? item.video_size ?? null);
        setEncoderAvailable(res.encoder_available ?? true);
        setEncoderNote(res.encoder_note ?? null);
        const last = Math.max(0, res.frames.length - 1);
        const tr = res.trim ?? null;
        setSavedTrim(tr);
        const s = tr ? Math.min(Math.max(0, tr.start), last) : 0;
        const e = tr ? Math.min(Math.max(tr.end, s), last) : last;
        setTrimStart(s);
        setTrimEnd(e);
        setIndex(s);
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

  const videoReady = useCallback((path: string, size: number) => {
    setVideoPath(path);
    setVideoSize(size);
    setVideoRound((n) => n + 1);
    setVideoErr(null);
    if (!touchedRef.current) {
      setPlaying(false);
      setView("video");
    }
    props.onVideoExported?.(path, size);
    // How it was made, so changing it starts from there.
    if (item.path) api.mediaTimelapse(item.path).then((res) => setMade(res.export ?? null)).catch(() => {});
  }, [item.path, props.onVideoExported]);

  // An older timelapse without a video gets one the first time it's opened.
  const makeItself = (inHub || inTauri) && canMake && !loadingList && !videoPath && frames.length > 1 && encoderAvailable && !making && watch?.settings.timelapse_video === true;
  useEffect(() => {
    if (!makeItself || askedRef.current) return;
    askedRef.current = true;
    api
      .mediaTimelapseExport(item.path!)
      .then((job) => setMaking({ job, state: "running", frame: 0, total: 0 }))
      .catch(() => {/* still recording, or the Hub is busy: the pictures play */});
  }, [makeItself, item.path]);

  const makingJob = making?.state === "running" ? making.job : null;
  useEffect(() => {
    if (!makingJob) return;
    let dead = false;
    const t = window.setInterval(() => {
      api
        .mediaExportStatus(makingJob)
        .then((st) => {
          if (dead) return;
          setMaking(st);
          if (st.state === "done" && st.video_path) videoReady(st.video_path, st.size_bytes ?? 0);
        })
        .catch(() => {});
    }, 1000);
    return () => {
      dead = true;
      window.clearInterval(t);
    };
  }, [makingJob, videoReady]);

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

  const maxIdx = Math.max(0, frames.length - 1);
  const playStart = frames.length > 0 ? Math.min(Math.max(0, trimStart), maxIdx) : 0;
  const playEnd = frames.length > 0 ? Math.min(Math.max(playStart, trimEnd), maxIdx) : 0;

  // Load current frame and progressively preload a small window ahead.
  useEffect(() => {
    if (!frames.length || view === "video") return;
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
    const span = Math.max(1, playEnd - playStart + 1);
    for (let offset = 1; offset <= 4; offset++) {
      const nextIdx = index + offset;
      if (nextIdx <= playEnd) {
        void loadFrame(frames[nextIdx]);
      } else if (loop && span > 0) {
        const wrapped = playStart + ((nextIdx - playStart) % span);
        if (frames[wrapped]) void loadFrame(frames[wrapped]);
      }
    }
    return () => {
      dead = true;
    };
  }, [frames, index, loop, loadFrame, playStart, playEnd, view]);

  // Advance frames while playing within [playStart, playEnd], easing smoothly into real time over finish frames.
  useEffect(() => {
    if (!playing || frames.length <= 1 || playEnd <= playStart) return;
    const ms = frameDelayMs(index, playEnd + 1, finishStart, fps, easeEnd && hasFinish, easeSecs, easeCurve);
    const t = window.setTimeout(() => {
      setIndex((i) => {
        if (i + 1 <= playEnd) return i + 1;
        if (loop) return playStart;
        setPlaying(false);
        return i;
      });
    }, ms);
    return () => window.clearTimeout(t);
  }, [playing, index, fps, loop, frames.length, finishStart, easeEnd, hasFinish, easeSecs, easeCurve, playStart, playEnd]);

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
        if (next < playStart) return loop ? playEnd : playStart;
        if (next > playEnd) return loop ? playStart : playEnd;
        return next;
      });
    },
    [frames.length, loop, playStart, playEnd],
  );

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (exportOpen) return;
      if (e.key === "Escape" && !document.fullscreenElement) {
        props.onClose();
      } else if (view === "video") {
        return;
      } else if (e.key === " " && !(e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
        e.preventDefault();
        if (frames.length > 1) {
          setPlaying((p) => {
            if (!p && (index < playStart || index >= playEnd)) setIndex(playStart);
            return !p;
          });
        }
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
  }, [props.onClose, frames.length, step, exportOpen, index, playStart, playEnd, view]);

  const saveTrim = async () => {
    if (!item.path || trimSaving) return;
    setTrimSaving(true);
    setAnalyseErr(null);
    setTrimNote(null);
    try {
      const fullRange = trimStart === 0 && trimEnd === maxIdx;
      const res = await api.mediaTimelapseTrim(item.path, fullRange ? null : trimStart, fullRange ? null : trimEnd);
      setSavedTrim(res.trim ?? null);
      setTrimNote(fullRange ? "Trim cleared (using all frames)." : `Trim saved (frames ${trimStart + 1}–${trimEnd + 1}). Original frames are kept.${videoPath ? " Use Change video… to make the video again with it." : ""}`);
    } catch (e) {
      setAnalyseErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setTrimSaving(false);
    }
  };

  const resetTrim = async () => {
    if (!item.path || trimSaving) return;
    setTrimStart(0);
    setTrimEnd(maxIdx);
    setIndex(0);
    setTrimNote(null);
    if (!savedTrim) return;
    setTrimSaving(true);
    setAnalyseErr(null);
    try {
      await api.mediaTimelapseTrim(item.path, null, null);
      setSavedTrim(null);
      setTrimNote("Trim reset to all frames.");
    } catch (e) {
      setAnalyseErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setTrimSaving(false);
    }
  };

  const handleDownload = async () => {
    if (!videoPath || downloading) return;
    setDownloading(true);
    setAnalyseErr(null);
    try {
      await api.downloadMedia(videoPath);
    } catch (e) {
      setAnalyseErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setDownloading(false);
    }
  };

  const handleDelete = async () => {
    if (!item.path || deleting) return;
    setDeleting(true);
    setAnalyseErr(null);
    try {
      await api.mediaDelete(item.path);
      props.onDeleted?.();
      props.onClose();
    } catch (e) {
      setAnalyseErr(String(e).replace(/^Error:\s*/, ""));
      setDeleting(false);
    }
  };

  const total = frames.length || item.frame_count || 0;
  const trimmedCount = frames.length > 0 ? Math.max(1, playEnd - playStart + 1) : total;
  const isTrimmed = savedTrim !== null || (frames.length > 1 && (playStart > 0 || playEnd < maxIdx));
  const trimDirty =
    (savedTrim === null && (playStart > 0 || playEnd < maxIdx)) ||
    (savedTrim !== null && (savedTrim.start !== playStart || savedTrim.end !== playEnd));
  const rangeLeftPct = maxIdx > 0 ? (playStart / maxIdx) * 100 : 0;
  const rangeRightPct = maxIdx > 0 ? (playEnd / maxIdx) * 100 : 100;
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
              {[
                props.subtitle,
                styleLabel,
                total ? `${total} frame${total === 1 ? "" : "s"}` : "",
                view === "video" ? formatBytes(videoSize) : trimmedCount ? `${timelapseDuration(trimmedCount, fps)} at ${fps} fps` : "",
                savedTrim ? `trimmed ${savedTrim.start + 1}–${savedTrim.end + 1}` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <button type="button" className="btn ghost small" onClick={props.onClose} aria-label="Close">×</button>
        </div>

        <div className="tl-stage">
          {view === "video" && videoPath ? (
            <TimelapseVideo
              path={videoPath}
              stamp={`${videoSize ?? 0}-${videoRound}`}
              poster={item.last_frame}
              label={props.title || "Timelapse"}
              onFail={(why) => {
                setVideoErr(why);
                setView("pictures");
              }}
            />
          ) : loadingList ? (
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

        {(frames.length > 0 || videoPath) && (
          <div className="tl-controls">
            {videoErr && view === "pictures" && (
              <div className="small muted">The video didn't play, so these are its pictures. {videoErr}</div>
            )}
            {making?.state === "running" && (
              <div className="small muted" role="status">
                Making the video{making.total > 0 && making.frame > 0 ? `: ${Math.min(99, Math.round((making.frame / making.total) * 100))}%` : "…"}
              </div>
            )}
            {making?.state === "failed" && <div className="small warn-text">The video couldn't be made: {making.error}</div>}
            {view === "pictures" && (<>
            <div className="tl-scrub-row">
              <input
                type="range"
                className="tl-scrub"
                aria-label="Timelapse position"
                min={playStart}
                max={playEnd}
                value={Math.min(Math.max(index, playStart), playEnd)}
                onChange={(e) => {
                  touchedRef.current = true;
                  setPlaying(false);
                  setIndex(Number(e.target.value));
                }}
              />
              <span className="tl-counter small muted">
                {index + 1} / {frames.length} · {timelapseDuration(index - playStart, fps)}
              </span>
            </div>

            {trimOpen && frames.length > 1 && (
              <div className="tl-trim-block" style={{ marginTop: 4 }}>
                <div className="tl-trim-labels small">
                  <span>
                    Trim: Frame {playStart + 1} ({timelapseDuration(playStart, fps)}) – Frame {playEnd + 1} ({timelapseDuration(playEnd + 1, fps)})
                  </span>
                  <span className="muted">
                    {trimmedCount} frame{trimmedCount === 1 ? "" : "s"} · {timelapseDuration(trimmedCount, fps)}
                  </span>
                </div>
                <div className="tl-trim-slider">
                  <div className="tl-trim-track" aria-hidden="true">
                    <div
                      className="tl-trim-range"
                      style={{ left: `${rangeLeftPct}%`, width: `${Math.max(0, rangeRightPct - rangeLeftPct)}%` }}
                    />
                  </div>
                  <input
                    type="range"
                    className="tl-trim-input tl-trim-start"
                    aria-label="Trim start frame"
                    min={0}
                    max={maxIdx}
                    value={playStart}
                    onChange={(e) => {
                      setPlaying(false);
                      const next = Math.min(Number(e.target.value), playEnd);
                      setTrimStart(next);
                      setIndex(next);
                      setTrimNote(null);
                    }}
                  />
                  <input
                    type="range"
                    className="tl-trim-input tl-trim-end"
                    aria-label="Trim end frame"
                    min={0}
                    max={maxIdx}
                    value={playEnd}
                    onChange={(e) => {
                      setPlaying(false);
                      const next = Math.max(Number(e.target.value), playStart);
                      setTrimEnd(next);
                      setIndex(next);
                      setTrimNote(null);
                    }}
                  />
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 4 }}>
                  <button
                    type="button"
                    className="btn small-btn primary"
                    disabled={trimSaving || !trimDirty}
                    onClick={saveTrim}
                  >
                    {trimSaving ? "Saving…" : "Save trim"}
                  </button>
                  <button
                    type="button"
                    className="btn small-btn"
                    disabled={trimSaving || !isTrimmed}
                    onClick={resetTrim}
                  >
                    Reset trim
                  </button>
                  <span className="small muted">Keeps all original frames; playback and export use this range.</span>
                </div>
                {trimNote && <div className="small muted">{trimNote}</div>}
              </div>
            )}

            </>)}
            <div className="tl-btn-row">
              {videoPath && (
                <div className="tl-seg" role="group" aria-label="Show the video or its pictures">
                  {(["video", "pictures"] as const).map((v) => (
                    <button
                      key={v}
                      type="button"
                      className={`btn small-btn${view === v ? " primary" : ""}`}
                      aria-pressed={view === v}
                      onClick={() => {
                        touchedRef.current = v === "pictures";
                        setVideoErr(null);
                        setPlaying(false);
                        setView(v);
                      }}
                    >
                      {v === "video" ? "Video" : "Pictures"}
                    </button>
                  ))}
                </div>
              )}
              {view === "pictures" && (
              <div className="tl-transport">
                <button type="button" className="btn small-btn" onClick={() => step(-1)} aria-label="Previous frame" title="Previous frame (←)">
                  ‹
                </button>
                <button
                  type="button"
                  className="btn primary small-btn tl-play"
                  disabled={frames.length <= 1 || playEnd <= playStart}
                  onClick={() => {
                    touchedRef.current = true;
                    if (!playing && (index < playStart || index >= playEnd)) setIndex(playStart);
                    setPlaying((p) => !p);
                  }}
                >
                  {playing ? "Pause" : "Play"}
                </button>
                <button type="button" className="btn small-btn" onClick={() => step(1)} aria-label="Next frame" title="Next frame (→)">
                  ›
                </button>
              </div>
              )}

              <div className="tl-opts">
                {view === "pictures" && (<>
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
                  {trimmedCount > 0 && <span className="tl-speed-len">({formatApproxLength(trimmedCount, fps)})</span>}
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
                {frames.length > 1 && !wallLink && !bridgePrinter && (
                  <button
                    type="button"
                    className={`btn small-btn${trimOpen || savedTrim ? " primary" : ""}`}
                    onClick={() => setTrimOpen((o) => !o)}
                  >
                    {trimOpen ? "Done trimming" : savedTrim ? "Trim…" : "Trim"}
                  </button>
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
                </>)}
                {canMake && frames.length > 0 && (
                  <button
                    type="button"
                    className="btn small-btn"
                    disabled={!encoderAvailable || making?.state === "running"}
                    title={!encoderAvailable ? (encoderNote ?? undefined) : "Choose the quality, speed, length and trim, and make the video again"}
                    onClick={() => {
                      setPlaying(false);
                      setExportOpen(true);
                    }}
                  >
                    {videoPath ? "Change video…" : "Make video…"}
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
                {canDownload && videoPath && (
                  <button
                    type="button"
                    className="btn small-btn"
                    disabled={downloading}
                    onClick={handleDownload}
                  >
                    {downloading ? "Saving…" : "Download"}
                  </button>
                )}
                {canDelete && item.path && (
                  <button
                    type="button"
                    className="btn small-btn danger"
                    disabled={deleting}
                    onClick={() => setConfirmDelete((v) => !v)}
                  >
                    Delete
                  </button>
                )}
                {view === "pictures" && (
                  <button type="button" className="btn small-btn" onClick={toggleFullscreen}>
                    {isFullscreen ? "Exit full screen" : "Full screen"}
                  </button>
                )}
              </div>
            </div>
            {confirmDelete && (
              <div className="notice error small" role="alert" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                <span style={{ flex: 1 }}>
                  Move this timelapse to Trash? This moves its frames folder, sidecar{videoPath ? ", and exported video" : ""} to Trash for 30 days and clears its link from the print log.
                </span>
                <button type="button" className="btn small-btn danger" disabled={deleting} onClick={handleDelete}>
                  {deleting ? "Moving…" : "Move to Trash"}
                </button>
                <button type="button" className="btn small-btn" disabled={deleting} onClick={() => setConfirmDelete(false)}>
                  Cancel
                </button>
              </div>
            )}
            {canMake && !videoPath && !encoderAvailable && encoderNote && (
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
          initialTrim={savedTrim ?? (playStart > 0 || playEnd < maxIdx ? { start: playStart, end: playEnd } : null)}
          initialExport={made}
          initialVideo={videoPath}
          initialVideoSize={videoSize}
          initialEncoderAvailable={encoderAvailable}
          initialEncoderNote={encoderNote}
          initialAlign={alignOn}
          initialDeflicker={deflickerOn}
          onVideoExported={(vp, sz) => {
            touchedRef.current = false;
            videoReady(vp, sz);
          }}
          onClose={() => setExportOpen(false)}
        />
      )}
    </div>,
  );
}
