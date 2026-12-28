import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, bridgePrinter, inHub, wallLink } from "../api";
import {
  DEFAULT_EASE_CURVE,
  DEFAULT_EASE_SECS,
  DEFAULT_HOLD_SECS,
  estimateEasedExportFrames,
  QUALITY_OPTIONS,
  splitFinishIndex,
} from "../timelapseTiming";
import type { EaseCurve, ExportJobStatus, ExportOptions, MediaItem, TimelapseExportMeta, TimelapseFrameMeta, TimelapseTrim, VideoQuality } from "../types";
import { useWatch } from "./CameraWatch";
import { portal } from "./portal";

const FPS_OPTIONS: readonly (15 | 24 | 30)[] = [15, 24, 30];
const LENGTH_PRESETS: readonly (15 | 30 | 60)[] = [15, 30, 60];
const CURVE_OPTIONS: readonly { id: EaseCurve; label: string }[] = [
  { id: "gentle", label: "Gentle" },
  { id: "normal", label: "Normal" },
  { id: "sharp", label: "Sharp" },
];
const MAX_LENGTH_SECS = 600;
type LengthMode = "all" | 15 | 30 | 60 | "custom";

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(totalFrames: number, fps: number): string {
  const secs = totalFrames / Math.max(1, fps);
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const m = Math.floor(secs / 60);
  const s = Math.round(secs % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

export default function TimelapseExportDialog(props: {
  item: MediaItem;
  title?: string;
  initialFrames?: string[];
  initialMeta?: TimelapseFrameMeta[];
  initialTrim?: TimelapseTrim | null;
  initialVideo?: string | null;
  /** How the video there now was made. */
  initialExport?: TimelapseExportMeta | null;
  initialVideoSize?: number | null;
  initialEncoderAvailable?: boolean;
  initialEncoderNote?: string | null;
  initialAlign?: boolean;
  initialDeflicker?: boolean;
  onVideoExported?: (videoPath: string, sizeBytes: number) => void;
  onClose: () => void;
}) {
  const { item } = props;
  const watch = useWatch();
  const defaultEaseSecs = watch?.settings.timelapse_ease_secs ?? DEFAULT_EASE_SECS;
  const defaultEaseCurve = watch?.settings.timelapse_ease_curve ?? DEFAULT_EASE_CURVE;
  const defaultHoldSecs = watch?.settings.timelapse_hold_secs ?? DEFAULT_HOLD_SECS;
  const canDownload = !wallLink && !bridgePrinter;
  // The Hub checks the same: replacing a video on a phone needs the permission to delete one.
  const phoneMayReplace = !inHub || !!watch?.settings.phone_media_delete;
  const defaultLength = watch?.settings.timelapse_length_secs ?? 0;

  const [frames, setFrames] = useState<string[]>(props.initialFrames ?? []);
  const [meta, setMeta] = useState<TimelapseFrameMeta[]>(props.initialMeta ?? []);
  const [loading, setLoading] = useState(!(props.initialFrames && props.initialFrames.length > 0));
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const [fps, setFps] = useState<15 | 24 | 30>(watch?.settings.timelapse_fps ?? 24);
  const [quality, setQuality] = useState<VideoQuality>(watch?.settings.timelapse_quality ?? "standard");
  const [holdSecs, setHoldSecs] = useState<number>(defaultHoldSecs);
  const [easeSecs, setEaseSecs] = useState<number>(defaultEaseSecs);
  const [easeCurve, setEaseCurve] = useState<EaseCurve>(defaultEaseCurve);
  const [lengthMode, setLengthMode] = useState<LengthMode>(defaultLength === 0 ? "all" : defaultLength === 15 || defaultLength === 30 || defaultLength === 60 ? defaultLength : "custom");
  const [customSecs, setCustomSecs] = useState<string>(defaultLength > 0 ? String(defaultLength) : "20");
  const [align, setAlign] = useState(props.initialAlign ?? true);
  const [deflicker, setDeflicker] = useState(props.initialDeflicker ?? true);
  const [easeEnd, setEaseEnd] = useState(true);
  const [trimStart, setTrimStart] = useState(props.initialTrim?.start ?? 0);
  const [trimEnd, setTrimEnd] = useState(
    props.initialTrim?.end ?? Math.max(0, (props.initialFrames?.length ?? 1) - 1),
  );
  const [previewIdx, setPreviewIdx] = useState(
    props.initialTrim?.end ?? Math.max(0, (props.initialFrames?.length ?? 1) - 1),
  );
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [droppedDeadFrames, setDroppedDeadFrames] = useState<number>(0);

  const [encoderAvailable, setEncoderAvailable] = useState<boolean>(props.initialEncoderAvailable ?? true);
  const [encoderNote, setEncoderNote] = useState<string | null>(props.initialEncoderNote ?? null);
  const [videoPath, setVideoPath] = useState<string | null>(props.initialVideo ?? item.video ?? null);
  const [videoSize, setVideoSize] = useState<number | null>(props.initialVideoSize ?? item.video_size ?? null);

  const [job, setJob] = useState<ExportJobStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [exportErr, setExportErr] = useState<string | null>(null);
  const [revealErr, setRevealErr] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const cacheRef = useRef<Map<string, string>>(new Map());
  const pollRef = useRef<number | null>(null);

  const applyMade = (made: TimelapseExportMeta) => {
    if (made.fps === 15 || made.fps === 24 || made.fps === 30) setFps(made.fps);
    if (typeof made.hold_secs === "number" && made.hold_secs >= 0 && made.hold_secs <= 5) setHoldSecs(made.hold_secs);
    if (typeof made.ease_secs === "number" && made.ease_secs >= 1 && made.ease_secs <= 8) setEaseSecs(made.ease_secs);
    if (CURVE_OPTIONS.some((c) => c.id === made.ease_curve)) setEaseCurve(made.ease_curve!);
    if (QUALITY_OPTIONS.some((q) => q.id === made.quality)) setQuality(made.quality!);
    if (made.dropped_dead_frames) setDroppedDeadFrames(made.dropped_dead_frames);
    if (made.target_secs && made.target_secs > 0) {
      if (made.target_secs === 15 || made.target_secs === 30 || made.target_secs === 60) {
        setLengthMode(made.target_secs);
      } else {
        setLengthMode("custom");
        setCustomSecs(String(made.target_secs));
      }
    } else {
      setLengthMode("all");
    }
    setAlign(made.align);
    setDeflicker(made.deflicker);
  };

  // Load timelapse frame list & encoder availability if not already supplied by TimelapsePlayer.
  useEffect(() => {
    if (props.initialFrames && props.initialFrames.length > 0) {
      setFrames(props.initialFrames);
      setMeta(props.initialMeta ?? []);
      if (props.initialExport) applyMade(props.initialExport);
      const last = props.initialFrames.length - 1;
      const s = props.initialTrim ? Math.min(Math.max(0, props.initialTrim.start), last) : 0;
      const e = props.initialTrim ? Math.min(Math.max(props.initialTrim.end, s), last) : last;
      setTrimStart(s);
      setTrimEnd(e);
      setPreviewIdx(e);
      setLoading(false);
      return;
    }
    if (!item.path) {
      setLoading(false);
      setLoadErr("No timelapse file is linked to this item.");
      return;
    }
    let dead = false;
    setLoading(true);
    setLoadErr(null);
    api
      .mediaTimelapse(item.path)
      .then((res) => {
        if (dead) return;
        setFrames(res.frames);
        setMeta(res.meta ?? []);
        const last = Math.max(0, res.frames.length - 1);
        let initStart = 0;
        let initEnd = last;
        if (res.trim && res.frames.length > 0) {
          initStart = Math.min(Math.max(0, res.trim.start), last);
          initEnd = Math.min(Math.max(res.trim.end, initStart), last);
        }
        if (res.video !== undefined) setVideoPath(res.video ?? null);
        if (res.video_size !== undefined) setVideoSize(res.video_size ?? null);
        if (res.encoder_available !== undefined) setEncoderAvailable(res.encoder_available);
        if (res.encoder_note !== undefined) setEncoderNote(res.encoder_note ?? null);
        if (res.export) {
          applyMade(res.export);
          if (!res.trim && res.frames.length > 0) {
            initStart = Math.min(res.export.trim_start, last);
            initEnd = Math.min(Math.max(res.export.trim_end, initStart), last);
          }
        }
        setTrimStart(initStart);
        setTrimEnd(initEnd);
        setPreviewIdx(initEnd);
        if (res.frames.length === 0) {
          setLoadErr("No frames were saved for this timelapse.");
        }
      })
      .catch((e) => {
        if (!dead) setLoadErr(String(e).replace(/^Error:\s*/, ""));
      })
      .finally(() => {
        if (!dead) setLoading(false);
      });
    return () => {
      dead = true;
    };
  }, [item.path]);

  // Load current preview frame image.
  useEffect(() => {
    const path = frames[previewIdx];
    if (!path) {
      setPreviewSrc(null);
      return;
    }
    const cached = cacheRef.current.get(path);
    if (cached) {
      setPreviewSrc(cached);
      return;
    }
    let dead = false;
    api
      .mediaPicture(path)
      .then((url) => {
        cacheRef.current.set(path, url);
        if (!dead) setPreviewSrc(url);
      })
      .catch(() => {
        /* ignore transient frame preview failure */
      });
    return () => {
      dead = true;
    };
  }, [frames, previewIdx]);

  // Alignment / deflicker CSS preview matching TimelapsePlayer.
  const metaByFile = useMemo(() => {
    const m = new Map<string, TimelapseFrameMeta>();
    for (const entry of meta) m.set(entry.file, entry);
    return m;
  }, [meta]);

  const cropScale = useMemo(() => {
    let maxDx = 0;
    let maxDy = 0;
    for (const m of meta) {
      if (m.align !== "skipped") {
        maxDx = Math.max(maxDx, Math.abs(m.dx ?? 0));
        maxDy = Math.max(maxDy, Math.abs(m.dy ?? 0));
      }
    }
    if (maxDx === 0 && maxDy === 0) return 1;
    return Math.max(1 / Math.max(0.5, 1 - 2 * maxDx), 1 / Math.max(0.5, 1 - 2 * maxDy));
  }, [meta]);

  const previewStyle = useMemo<React.CSSProperties>(() => {
    const path = frames[previewIdx];
    const file = path ? path.split("/").pop() || path : "";
    const entry = metaByFile.get(file);
    const style: React.CSSProperties = {};
    if (align && entry && entry.align !== "skipped" && (entry.dx || entry.dy || cropScale > 1)) {
      const dxPct = -((entry.dx ?? 0) * 100);
      const dyPct = -((entry.dy ?? 0) * 100);
      style.transform = `scale(${cropScale.toFixed(4)}) translate(${dxPct.toFixed(3)}%, ${dyPct.toFixed(3)}%)`;
    }
    if (deflicker && entry && entry.gain !== undefined && Math.abs(entry.gain - 1) > 0.002) {
      style.filter = `brightness(${entry.gain.toFixed(3)})`;
    }
    return style;
  }, [frames, previewIdx, metaByFile, align, deflicker, cropScale]);

  // Poll background job status while running.
  const stopPolling = useCallback(() => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  // Close on Escape without letting parent TimelapsePlayer catch it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        e.preventDefault();
        props.onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [props.onClose]);

  const resolvedTargetSecs: number | null = useMemo(() => {
    if (lengthMode === "all") return null;
    if (typeof lengthMode === "number") return lengthMode;
    const parsed = Number(customSecs);
    return Number.isFinite(parsed) && parsed >= 1 && parsed <= MAX_LENGTH_SECS ? parsed : null;
  }, [lengthMode, customSecs]);

  const customInvalid = lengthMode === "custom" && resolvedTargetSecs === null;

  const maxIdx = Math.max(0, frames.length - 1);
  const selectedFrames = frames.length > 0 ? Math.max(1, trimEnd - trimStart + 1) : 0;
  const { selectedMainCount, selectedFinishCount } = useMemo(() => {
    if (frames.length === 0) return { selectedMainCount: 0, selectedFinishCount: 0 };
    const sliced = frames.slice(trimStart, trimEnd + 1);
    const finStart = splitFinishIndex(sliced, meta);
    return { selectedMainCount: finStart, selectedFinishCount: sliced.length - finStart };
  }, [frames, meta, trimStart, trimEnd]);
  const hasFinish = selectedFinishCount > 0;
  const bodyOutFrames = estimateEasedExportFrames(
    selectedMainCount,
    selectedFinishCount,
    fps,
    resolvedTargetSecs,
    hasFinish && easeEnd,
    easeSecs,
    easeCurve,
    holdSecs,
  );
  const holdFrames = Math.round(holdSecs * fps);
  const totalOutFrames = bodyOutFrames + holdFrames;

  const startExport = useCallback(async () => {
    if (!item.path || frames.length === 0 || customInvalid) return;
    setExportErr(null);
    setRevealErr(null);
    setDroppedDeadFrames(0);
    setStarting(true);
    const opts: ExportOptions = {
      fps,
      hold_secs: holdSecs,
      trim_start: trimStart,
      trim_end: trimEnd,
      align,
      deflicker,
      target_secs: resolvedTargetSecs,
      ease_end: hasFinish ? easeEnd : false,
      ease_secs: easeSecs,
      ease_curve: easeCurve,
      quality,
    };
    try {
      const jobId = await api.mediaTimelapseExport(item.path, opts);
      setJob({ job: jobId, state: "running", frame: 0, total: totalOutFrames });
      stopPolling();
      pollRef.current = window.setInterval(async () => {
        try {
          const st = await api.mediaExportStatus(jobId);
          setJob(st);
          if (st.dropped_dead_frames) {
            setDroppedDeadFrames(st.dropped_dead_frames);
          }
          if (st.state !== "running") {
            stopPolling();
            if (st.state === "done" && st.video_path) {
              setVideoPath(st.video_path);
              setVideoSize(st.size_bytes ?? null);
              props.onVideoExported?.(st.video_path, st.size_bytes ?? 0);
            } else if (st.state === "failed") {
              setExportErr(st.error || "Video export failed.");
            }
          }
        } catch (err) {
          stopPolling();
          setExportErr(String(err).replace(/^Error:\s*/, ""));
        }
      }, 250);
    } catch (e) {
      setExportErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setStarting(false);
    }
  }, [
    item.path,
    frames.length,
    customInvalid,
    fps,
    holdSecs,
    easeSecs,
    easeCurve,
    quality,
    trimStart,
    trimEnd,
    align,
    deflicker,
    resolvedTargetSecs,
    hasFinish,
    easeEnd,
    totalOutFrames,
    stopPolling,
    props.onVideoExported,
  ]);

  const cancelExport = useCallback(async () => {
    if (!job || job.state !== "running") return;
    try {
      const st = await api.mediaExportCancel(job.job);
      stopPolling();
      setJob(st);
    } catch (e) {
      setExportErr(String(e).replace(/^Error:\s*/, ""));
    }
  }, [job, stopPolling]);

  const revealVideo = useCallback(async () => {
    if (!videoPath) return;
    setRevealErr(null);
    try {
      await api.mediaReveal(videoPath);
    } catch (e) {
      setRevealErr(String(e).replace(/^Error:\s*/, ""));
    }
  }, [videoPath]);

  const downloadVideo = useCallback(async () => {
    if (!videoPath || downloading) return;
    setDownloading(true);
    setRevealErr(null);
    try {
      await api.downloadMedia(videoPath);
    } catch (e) {
      setRevealErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setDownloading(false);
    }
  }, [videoPath, downloading]);

  const isRunning = starting || job?.state === "running";
  const pct = job && job.total > 0 ? Math.min(100, Math.round((job.frame / job.total) * 100)) : 0;
  const rangeLeftPct = maxIdx > 0 ? (trimStart / maxIdx) * 100 : 0;
  const rangeRightPct = maxIdx > 0 ? (trimEnd / maxIdx) * 100 : 100;
  const deadDropped = job?.dropped_dead_frames ?? droppedDeadFrames;

  return portal(
    <div
      className="modal-scrim tl-export-scrim"
      role="dialog"
      aria-modal="true"
      aria-label="Timelapse video"
      onClick={props.onClose}
    >
      <div className="modal tl-export-modal" onClick={(e) => e.stopPropagation()}>
        <div className="tl-head">
          <div className="tl-title-wrap">
            <h3>{videoPath ? "Change video" : "Make video"}</h3>
            <p className="muted small">{props.title || item.file || "Timelapse"}</p>
          </div>
          <button type="button" className="btn ghost small" onClick={props.onClose} aria-label="Close">×</button>
        </div>

        {loading ? (
          <p className="muted small">Loading timelapse frames…</p>
        ) : loadErr ? (
          <div className="notice error small">{loadErr}</div>
        ) : (
          <>
            <div className="tl-export-preview">
              {previewSrc ? (
                <div className="tl-export-frame-clip">
                  <img
                    className="tl-export-preview-img"
                    src={previewSrc}
                    style={previewStyle}
                    alt={`Preview frame ${previewIdx + 1}`}
                  />
                </div>
              ) : (
                <div className="muted small">Loading preview…</div>
              )}
              <span className="tl-export-preview-tag">
                Frame {previewIdx + 1} / {frames.length}
              </span>
            </div>

            <div className="tl-trim-block">
              <div className="tl-trim-labels small">
                <span>Trim</span>
                <span className="muted">
                  Frame {trimStart + 1} – {trimEnd + 1} ({selectedFrames} frame{selectedFrames === 1 ? "" : "s"})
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
                  value={trimStart}
                  disabled={isRunning || frames.length <= 1}
                  onChange={(e) => {
                    const next = Math.min(Number(e.target.value), trimEnd);
                    setTrimStart(next);
                    setPreviewIdx(next);
                  }}
                />
                <input
                  type="range"
                  className="tl-trim-input tl-trim-end"
                  aria-label="Trim end frame"
                  min={0}
                  max={maxIdx}
                  value={trimEnd}
                  disabled={isRunning || frames.length <= 1}
                  onChange={(e) => {
                    const next = Math.max(Number(e.target.value), trimStart);
                    setTrimEnd(next);
                    setPreviewIdx(next);
                  }}
                />
              </div>
            </div>

            <div className="tl-export-controls-row">
              <div className="tl-export-field">
                <span className="small muted">Frame rate</span>
                <div className="tl-seg" role="group" aria-label="Export frame rate">
                  {FPS_OPTIONS.map((v) => (
                    <button
                      key={v}
                      type="button"
                      className={`btn small-btn${fps === v ? " primary" : ""}`}
                      disabled={isRunning}
                      onClick={() => setFps(v)}
                    >
                      {v} fps
                    </button>
                  ))}
                </div>
              </div>

              <div className="tl-export-field">
                <span className="small muted">Length</span>
                <div className="tl-seg" role="group" aria-label="Export length">
                  <button
                    type="button"
                    className={`btn small-btn${lengthMode === "all" ? " primary" : ""}`}
                    disabled={isRunning}
                    onClick={() => setLengthMode("all")}
                  >
                    All
                  </button>
                  {LENGTH_PRESETS.map((v) => (
                    <button
                      key={v}
                      type="button"
                      className={`btn small-btn${lengthMode === v ? " primary" : ""}`}
                      disabled={isRunning}
                      onClick={() => setLengthMode(v)}
                    >
                      {v}s
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`btn small-btn${lengthMode === "custom" ? " primary" : ""}`}
                    disabled={isRunning}
                    onClick={() => setLengthMode("custom")}
                  >
                    Custom
                  </button>
                  {lengthMode === "custom" && (
                    <label className="tl-len-custom small muted">
                      <input
                        type="number"
                        aria-label="Custom length in seconds"
                        min={1}
                        max={MAX_LENGTH_SECS}
                        step={1}
                        value={customSecs}
                        disabled={isRunning}
                        onChange={(e) => setCustomSecs(e.target.value)}
                      />
                      <span>s</span>
                    </label>
                  )}
                </div>
                {customInvalid && (
                  <span className="small warn-text">Enter a length between 1 and {MAX_LENGTH_SECS} seconds.</span>
                )}
              </div>

              <div className="tl-export-field">
                <span className="small muted">Quality</span>
                <div className="tl-seg" role="group" aria-label="Video quality">
                  {QUALITY_OPTIONS.map((q) => (
                    <button
                      key={q.id}
                      type="button"
                      className={`btn small-btn${quality === q.id ? " primary" : ""}`}
                      disabled={isRunning}
                      onClick={() => setQuality(q.id)}
                    >
                      {q.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="tl-export-field tl-export-field-hold">
                <span className="small muted">End hold ({holdSecs === 0 ? "None" : `${holdSecs}s`})</span>
                <input
                  type="range"
                  aria-label="Hold at the end (seconds)"
                  min={0}
                  max={5}
                  step={0.5}
                  value={holdSecs}
                  disabled={isRunning}
                  onChange={(e) => setHoldSecs(Number(e.target.value))}
                />
              </div>
            </div>

            <div className="tl-export-options-row">
              <div className="tl-export-checks">
                {hasFinish && (
                  <label
                    className="check small"
                    title="Slow down smoothly into real time over the finish frames. Fit-to-length applies only to the main part."
                  >
                    <input
                      type="checkbox"
                      checked={easeEnd}
                      disabled={isRunning}
                      onChange={(e) => setEaseEnd(e.target.checked)}
                    />
                    Ease end
                  </label>
                )}
                <label className="check small">
                  <input
                    type="checkbox"
                    checked={align}
                    disabled={isRunning}
                    onChange={(e) => setAlign(e.target.checked)}
                  />
                  Align
                </label>
                <label className="check small">
                  <input
                    type="checkbox"
                    checked={deflicker}
                    disabled={isRunning}
                    onChange={(e) => setDeflicker(e.target.checked)}
                  />
                  Deflicker
                </label>
              </div>

              {hasFinish && easeEnd && (
                <div className="tl-export-ease-inline">
                  <label className="tl-export-ease-speed small muted">
                    <span>Ease {easeSecs}s</span>
                    <input
                      type="range"
                      aria-label="Ease speed (seconds)"
                      min={1}
                      max={8}
                      step={0.5}
                      value={easeSecs}
                      disabled={isRunning}
                      onChange={(e) => setEaseSecs(Number(e.target.value))}
                    />
                  </label>
                  <div className="tl-seg" role="group" aria-label="Ease curve">
                    {CURVE_OPTIONS.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className={`btn small-btn${easeCurve === c.id ? " primary" : ""}`}
                        disabled={isRunning}
                        onClick={() => setEaseCurve(c.id)}
                      >
                        {c.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {!encoderAvailable && (
              <div className="notice small">
                {encoderNote || "Install ffmpeg on the computer running SpoolBook to make timelapse videos."}
              </div>
            )}
            {videoPath && !phoneMayReplace && (
              <div className="notice small">
                Phones and tablets can't replace a video here. To allow it, turn on "Allow paired phones and tablets to delete media" on the computer (Hub Settings › Watching prints).
              </div>
            )}
            {exportErr && <div className="notice error small">{exportErr}</div>}
            {revealErr && <div className="notice error small">{revealErr}</div>}

            {videoPath && !isRunning && (
              <div className="tl-export-ready">
                <div className="small">
                  <strong>{job?.state === "done" ? "Video made" : "Current video"}</strong>
                  {videoSize ? <span className="muted"> · {formatBytes(videoSize)}</span> : null}
                  {deadDropped > 0 ? (
                    <span className="muted"> · Trimmed {deadDropped} static end frame{deadDropped === 1 ? "" : "s"}</span>
                  ) : null}
                </div>
                <div className="tl-export-ready-actions">
                  {canDownload && (
                    <button type="button" className="btn small-btn" disabled={downloading} onClick={downloadVideo}>
                      {downloading ? "Saving…" : "Download"}
                    </button>
                  )}
                  {!inHub && (
                    <button type="button" className="btn small-btn" onClick={revealVideo}>
                      {isMac ? "Show in Finder" : "Show in folder"}
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="tl-export-footer">
              <div className="tl-export-status-slot">
                {isRunning ? (
                  <div className="tl-export-progress-inline">
                    <div
                      className="tl-export-progress-bar"
                      role="progressbar"
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div className="tl-export-progress-fill" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="tl-export-progress-text small muted">
                      Making {job?.frame ?? 0}/{job?.total ?? totalOutFrames} ({pct}%)
                    </span>
                  </div>
                ) : job?.state === "cancelled" ? (
                  <span className="small muted">Cancelled. Nothing was changed.</span>
                ) : (
                  <span className="tl-export-summary muted small">
                    {formatDuration(totalOutFrames, fps)} · {fps} fps · {totalOutFrames} frames · H.264 .m4v
                    {deadDropped > 0 ? ` · -${deadDropped} static` : ""}
                  </span>
                )}
              </div>

              <div className="tl-export-footer-actions">
                {isRunning ? (
                  <button type="button" className="btn small" onClick={cancelExport}>
                    Stop
                  </button>
                ) : (
                  <>
                    <button type="button" className="btn ghost small" onClick={props.onClose}>
                      Cancel
                    </button>
                    {canDownload && (
                      <button
                        type="button"
                        className="btn primary small"
                        disabled={(!!videoPath && !phoneMayReplace) || !encoderAvailable || frames.length === 0 || customInvalid}
                        onClick={startExport}
                      >
                        {videoPath ? "Make it again" : "Make video"}
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>,
  );
}
