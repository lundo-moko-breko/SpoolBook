import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, inHub } from "../api";
import { estimateEasedExportFrames, splitFinishIndex } from "../timelapseTiming";
import type { ExportJobStatus, ExportOptions, MediaItem, TimelapseFrameMeta } from "../types";
import { portal } from "./portal";

const FPS_OPTIONS: readonly (15 | 24 | 30)[] = [15, 24, 30];
const HOLD_OPTIONS: readonly (0 | 2 | 4)[] = [0, 2, 4];
const LENGTH_PRESETS: readonly (15 | 30 | 60)[] = [15, 30, 60];
type LengthMode = "all" | 15 | 30 | 60 | "custom";

function formatBytes(bytes?: number | null): string {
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
  initialVideo?: string | null;
  initialVideoSize?: number | null;
  initialEncoderAvailable?: boolean;
  initialEncoderNote?: string | null;
  initialAlign?: boolean;
  initialDeflicker?: boolean;
  onVideoExported?: (videoPath: string, sizeBytes: number) => void;
  onClose: () => void;
}) {
  const { item } = props;
  const [frames, setFrames] = useState<string[]>(props.initialFrames ?? []);
  const [meta, setMeta] = useState<TimelapseFrameMeta[]>(props.initialMeta ?? []);
  const [loading, setLoading] = useState(!(props.initialFrames && props.initialFrames.length > 0));
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const [fps, setFps] = useState<15 | 24 | 30>(24);
  const [holdSecs, setHoldSecs] = useState<0 | 2 | 4>(2);
  const [lengthMode, setLengthMode] = useState<LengthMode>("all");
  const [customSecs, setCustomSecs] = useState<string>("20");
  const [align, setAlign] = useState(props.initialAlign ?? true);
  const [deflicker, setDeflicker] = useState(props.initialDeflicker ?? true);
  const [easeEnd, setEaseEnd] = useState(true);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState(Math.max(0, (props.initialFrames?.length ?? 1) - 1));
  const [previewIdx, setPreviewIdx] = useState(Math.max(0, (props.initialFrames?.length ?? 1) - 1));
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);

  const [encoderAvailable, setEncoderAvailable] = useState<boolean>(props.initialEncoderAvailable ?? true);
  const [encoderNote, setEncoderNote] = useState<string | null>(props.initialEncoderNote ?? null);
  const [videoPath, setVideoPath] = useState<string | null>(props.initialVideo ?? item.video ?? null);
  const [videoSize, setVideoSize] = useState<number | null>(props.initialVideoSize ?? item.video_size ?? null);

  const [job, setJob] = useState<ExportJobStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [exportErr, setExportErr] = useState<string | null>(null);
  const [revealErr, setRevealErr] = useState<string | null>(null);

  const cacheRef = useRef<Map<string, string>>(new Map());
  const pollRef = useRef<number | null>(null);

  // Load timelapse frame list & encoder availability if not already supplied by TimelapsePlayer.
  useEffect(() => {
    if (props.initialFrames && props.initialFrames.length > 0) {
      setFrames(props.initialFrames);
      setMeta(props.initialMeta ?? []);
      const last = props.initialFrames.length - 1;
      setTrimStart(0);
      setTrimEnd(last);
      setPreviewIdx(last);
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
        setTrimStart(0);
        setTrimEnd(last);
        setPreviewIdx(last);
        if (res.video !== undefined) setVideoPath(res.video ?? null);
        if (res.video_size !== undefined) setVideoSize(res.video_size ?? null);
        if (res.encoder_available !== undefined) setEncoderAvailable(res.encoder_available);
        if (res.encoder_note !== undefined) setEncoderNote(res.encoder_note ?? null);
        if (res.export) {
          if (res.export.fps === 15 || res.export.fps === 24 || res.export.fps === 30) {
            setFps(res.export.fps);
          }
          if (res.export.hold_secs === 0 || res.export.hold_secs === 2 || res.export.hold_secs === 4) {
            setHoldSecs(res.export.hold_secs);
          }
          if (res.export.target_secs && res.export.target_secs > 0) {
            if (res.export.target_secs === 15 || res.export.target_secs === 30 || res.export.target_secs === 60) {
              setLengthMode(res.export.target_secs);
            } else {
              setLengthMode("custom");
              setCustomSecs(String(res.export.target_secs));
            }
          } else {
            setLengthMode("all");
          }
          setAlign(res.export.align);
          setDeflicker(res.export.deflicker);
          if (res.frames.length > 0) {
            const s = Math.min(res.export.trim_start, last);
            const e = Math.min(Math.max(res.export.trim_end, s), last);
            setTrimStart(s);
            setTrimEnd(e);
            setPreviewIdx(e);
          }
        }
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
  }, [item.path, props.initialFrames, props.initialMeta]);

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
    return Number.isFinite(parsed) && parsed >= 1 && parsed <= 3600 ? parsed : null;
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
  );
  const holdFrames = holdSecs * fps;
  const totalOutFrames = bodyOutFrames + holdFrames;

  const startExport = useCallback(async () => {
    if (!item.path || frames.length === 0 || customInvalid) return;
    setExportErr(null);
    setRevealErr(null);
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
    };
    try {
      const jobId = await api.mediaTimelapseExport(item.path, opts);
      setJob({ job: jobId, state: "running", frame: 0, total: totalOutFrames });
      stopPolling();
      pollRef.current = window.setInterval(async () => {
        try {
          const st = await api.mediaExportStatus(jobId);
          setJob(st);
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

  const isRunning = starting || job?.state === "running";
  const pct = job && job.total > 0 ? Math.min(100, Math.round((job.frame / job.total) * 100)) : 0;
  const rangeLeftPct = maxIdx > 0 ? (trimStart / maxIdx) * 100 : 0;
  const rangeRightPct = maxIdx > 0 ? (trimEnd / maxIdx) * 100 : 100;

  return portal(
    <div
      className="modal-scrim tl-export-scrim"
      role="dialog"
      aria-modal="true"
      aria-label="Export timelapse video"
      onClick={props.onClose}
    >
      <div className="modal tl-export-modal" onClick={(e) => e.stopPropagation()}>
        <div className="tl-head">
          <div className="tl-title-wrap">
            <h3>Export video</h3>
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
                <div className="tl-frame-clip">
                  <img src={previewSrc} style={previewStyle} alt={`Preview frame ${previewIdx + 1}`} />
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

            <div className="tl-export-grid">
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
                <span className="small muted">Hold last frame</span>
                <div className="tl-seg" role="group" aria-label="Hold last frame">
                  {HOLD_OPTIONS.map((v) => (
                    <button
                      key={v}
                      type="button"
                      className={`btn small-btn${holdSecs === v ? " primary" : ""}`}
                      disabled={isRunning}
                      onClick={() => setHoldSecs(v)}
                    >
                      {v === 0 ? "None" : `${v} s`}
                    </button>
                  ))}
                </div>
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
                  All frames
                </button>
                {LENGTH_PRESETS.map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`btn small-btn${lengthMode === v ? " primary" : ""}`}
                    disabled={isRunning}
                    onClick={() => setLengthMode(v)}
                  >
                    {v} s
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
                      max={3600}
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
                <span className="small warn-text">Enter a length between 1 and 3600 seconds.</span>
              )}
            </div>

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
                  Ease into real time at the end
                </label>
              )}
              <label className="check small">
                <input
                  type="checkbox"
                  checked={align}
                  disabled={isRunning}
                  onChange={(e) => setAlign(e.target.checked)}
                />
                Align frames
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

            <div className="tl-export-summary muted small">
              Output: {formatDuration(totalOutFrames, fps)} at {fps} fps ({totalOutFrames} output frames
              {resolvedTargetSecs !== null ? ` sampled from ${selectedFrames} source frames` : ""}
              {holdSecs > 0 ? `, incl. ${holdSecs}s end hold` : ""}) · H.264 .m4v (up to 1080p)
            </div>

            {!encoderAvailable && (
              <div className="notice small">
                {encoderNote || "Install ffmpeg to export timelapse videos on Linux."}
              </div>
            )}

            {isRunning && (
              <div className="tl-export-progress">
                <div className="tl-export-progress-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                  <div className="tl-export-progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <div className="tl-export-progress-meta small muted">
                  <span>Encoding frame {job?.frame ?? 0} of {job?.total ?? totalOutFrames}</span>
                  <span>{pct}%</span>
                </div>
              </div>
            )}

            {job?.state === "cancelled" && (
              <div className="small muted">Export cancelled.</div>
            )}
            {exportErr && <div className="notice error small">{exportErr}</div>}
            {revealErr && <div className="notice error small">{revealErr}</div>}

            {videoPath && !isRunning && (
              <div className="tl-export-ready">
                <div className="small">
                  <strong>{job?.state === "done" ? "Video exported" : "Exported video ready"}</strong>
                  {videoSize ? <span className="muted"> · {formatBytes(videoSize)}</span> : null}
                </div>
                <div className="tl-export-ready-actions">
                  {inHub ? (
                    <a
                      className="btn small-btn"
                      href={api.mediaVideoDownloadUrl(videoPath, true)}
                      download
                    >
                      Download video
                    </a>
                  ) : (
                    <button type="button" className="btn small-btn" onClick={revealVideo}>
                      {isMac ? "Show in Finder" : "Show in folder"}
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="tl-export-footer">
              {isRunning ? (
                <button type="button" className="btn small" onClick={cancelExport}>
                  Cancel export
                </button>
              ) : (
                <>
                  <button type="button" className="btn ghost small" onClick={props.onClose}>
                    Close
                  </button>
                  {!inHub && (
                    <button
                      type="button"
                      className="btn primary small"
                      disabled={!encoderAvailable || frames.length === 0 || customInvalid}
                      onClick={startExport}
                    >
                      {videoPath ? "Re-export video" : "Export .m4v"}
                    </button>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>,
  );
}
