import { useCallback, useEffect, useRef, useState } from "react";
import { api, isPreview } from "../api";
import {
  describeMoveState,
  formatBytes,
  isMoveActive,
  moveDestinationCloudWarning,
  moveProgressAnnouncement,
  moveResultKey,
  normalizeCloudName,
  shouldAnnounceMoveProgress,
  type MoveAnnouncementState,
} from "../libraryPlace.pure";
import { HELP_LINK_TARGETS } from "../helpTargets";
import type { LibraryMoveCheck, LibraryMoveStatus } from "../types";
import PageHelpLink from "./PageHelpLink";

/** The result that was already read and closed, so opening the dialog again starts a new move. */
let seenResult: string | null = null;

/**
 * Dedicated modal dialog for moving a local SpoolBook library to another folder.
 *
 * - On open, checks `api.libraryMoveStatus()` so leaving and returning shows any
 *   running (or finished) move again.
 * - Picking a folder calls `api.libraryMoveCheck(to)` and shows paths, file/byte
 *   totals, free space, cloud-destination warning (when Hub is on), external
 *   Vault note, or blocking problem.
 * - Polls `api.libraryMoveStatus()` every ~1s while active and stops on unmount.
 * - Never offers to delete the old folder from the app.
 */
export function MoveLibraryModal(props: {
  hubOn: boolean;
  onReloadLibrary: () => Promise<void>;
  onClose: () => void;
}) {
  const { hubOn, onReloadLibrary } = props;
  const statusRef = useRef<LibraryMoveStatus | null>(null);
  const { onClose: close } = props;
  const onClose = useCallback(() => {
    if (statusRef.current) seenResult = moveResultKey(statusRef.current);
    close();
  }, [close]);

  const [loadingInit, setLoadingInit] = useState(true);
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [check, setCheck] = useState<LibraryMoveCheck | null>(null);
  const [status, setStatus] = useState<LibraryMoveStatus | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewPath, setPreviewPath] = useState("~/SpoolBook_Library");
  const [announcement, setAnnouncement] = useState("");

  statusRef.current = status;

  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const lastAnnounceRef = useRef<MoveAnnouncementState | null>(null);
  const reloadedDoneRef = useRef(false);

  const recordAnnouncement = useCallback((next: LibraryMoveStatus) => {
    const view = describeMoveState(next);
    const nowMs = Date.now();
    if (shouldAnnounceMoveProgress(lastAnnounceRef.current, { state: next.state, pct: view.pct, nowMs })) {
      lastAnnounceRef.current = { state: next.state, bucket: Math.floor(view.pct / 10), atMs: nowMs };
      setAnnouncement(moveProgressAnnouncement(next));
    }
  }, []);

  // Focus heading on open
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  // Check if a move is already running or finished when opening
  useEffect(() => {
    let active = true;
    api.libraryMoveStatus()
      .then((s) => {
        if (!active) return;
        if (s.state !== "none" && !(seenResult && seenResult === moveResultKey(s))) {
          setStatus(s);
          recordAnnouncement(s);
          if (s.state === "done" && !reloadedDoneRef.current) {
            reloadedDoneRef.current = true;
            void onReloadLibrary();
          }
        }
      })
      .catch(() => {
        /* start fresh */
      })
      .finally(() => {
        if (active) setLoadingInit(false);
      });
    return () => {
      active = false;
    };
  }, [onReloadLibrary, recordAnnouncement]);

  // Poll status ~1/sec while move is active; stop on unmount or terminal state
  const activeMove = status ? isMoveActive(status.state) : false;
  useEffect(() => {
    if (!activeMove) return;
    let alive = true;
    const timer = window.setInterval(async () => {
      try {
        const next = await api.libraryMoveStatus();
        if (!alive) return;
        setStatus(next);
        recordAnnouncement(next);
        if (next.state === "done" && !reloadedDoneRef.current) {
          reloadedDoneRef.current = true;
          await onReloadLibrary();
        }
      } catch (e) {
        if (!alive) return;
        setActionError(String(e).replace(/^Error: /, ""));
      }
    }, 1000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [activeMove, onReloadLibrary, recordAnnouncement]);

  const view = status ? describeMoveState(status) : null;
  const canClose = !starting && (view ? view.canClose : true);

  // Escape closes when safe
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && canClose) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canClose, onClose]);

  const runCheck = async (targetPath: string) => {
    const trimmed = targetPath.trim();
    if (!trimmed) return;
    setActionError(null);
    setStatus(null);
    setChecking(true);
    try {
      const res = await api.libraryMoveCheck(trimmed);
      setCheck(res);
    } catch (e) {
      setCheck(null);
      setActionError(String(e).replace(/^Error: /, ""));
    } finally {
      setChecking(false);
    }
  };

  const pickDestination = async () => {
    setActionError(null);
    const picked = await api.pickAnyFolder("Choose where to move your library");
    if (!picked) return;
    await runCheck(picked);
  };

  const startMove = async () => {
    if (!check || check.problem) return;
    setActionError(null);
    setStarting(true);
    seenResult = null;
    reloadedDoneRef.current = false;
    lastAnnounceRef.current = null;
    try {
      const next = await api.libraryMoveStart(check.to);
      setStatus(next);
      recordAnnouncement(next);
      if (next.state === "done" && !reloadedDoneRef.current) {
        reloadedDoneRef.current = true;
        await onReloadLibrary();
      }
    } catch (e) {
      setActionError(String(e).replace(/^Error: /, ""));
    } finally {
      setStarting(false);
    }
  };

  const stopMove = async () => {
    setActionError(null);
    setStopping(true);
    try {
      await api.libraryMoveStop();
      const next = await api.libraryMoveStatus();
      setStatus(next);
      recordAnnouncement(next);
    } catch (e) {
      setActionError(String(e).replace(/^Error: /, ""));
    } finally {
      setStopping(false);
    }
  };

  const resetToPick = () => {
    setActionError(null);
    setStatus(null);
    setCheck(null);
    reloadedDoneRef.current = false;
  };

  const toCloud = normalizeCloudName(check?.to_cloud);

  return (
    <div
      className="overlay center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="move-library-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && canClose) onClose();
      }}
    >
      <div className="modal move-lib-modal">
        <button
          type="button"
          className="modal-x"
          aria-label="Close"
          disabled={!canClose}
          onClick={onClose}
        >
          ×
        </button>

        <h2 id="move-library-title" ref={headingRef} tabIndex={-1}>
          {view && view.phase !== "idle" ? view.heading : "Move library"}
        </h2>
        {canClose && (
          <div style={{ clear: "both", marginBottom: 10 }}>
            <PageHelpLink
              slug={HELP_LINK_TARGETS.moveLibrary.slug}
              label="How moving works"
              onBeforeOpen={onClose}
            />
          </div>
        )}

        <span className="sr-only" aria-live="polite" role="status">
          {announcement}
        </span>

        {loadingInit ? (
          <p className="small muted">Checking status…</p>
        ) : view && view.phase === "running" && status ? (
          <div className="move-lib-section">
            <p className="small muted">{view.detail}</p>
            <div
              className="move-lib-progress"
              role="progressbar"
              aria-label="Move library progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={view.pct}
            >
              <div className="move-lib-progress-fill" style={{ width: `${view.pct}%` }} />
            </div>
            <div className="move-lib-progress-meta small">
              <span>
                {status.files.toLocaleString()} of {status.files_total.toLocaleString()} files
              </span>
              <span className="muted">
                {formatBytes(status.bytes)} of {formatBytes(status.bytes_total)} ({view.pct}%)
              </span>
            </div>
            <dl className="move-lib-summary">
              <div className="move-lib-row">
                <dt className="small muted">From</dt>
                <dd className="path">{status.from}</dd>
              </div>
              <div className="move-lib-row">
                <dt className="small muted">To</dt>
                <dd className="path">{status.to}</dd>
              </div>
            </dl>
            <div className="modal-foot">
              {view.canClose && (
                <button type="button" className="btn" onClick={onClose}>
                  Hide
                </button>
              )}
              {view.canStop && (
                <button
                  type="button"
                  className="btn danger"
                  disabled={stopping}
                  onClick={stopMove}
                >
                  {stopping ? "Stopping…" : "Stop"}
                </button>
              )}
            </div>
          </div>
        ) : view && view.phase === "done" && status ? (
          <div className="move-lib-section">
            <dl className="move-lib-summary">
              <div className="move-lib-row">
                <dt className="small muted">Library is now in</dt>
                <dd className="path">{status.to}</dd>
              </div>
              <div className="move-lib-row">
                <dt className="small muted">Old folder (backup)</dt>
                <dd className="path">{status.from}</dd>
              </div>
            </dl>
            <p className="small">{view.detail}</p>
            {status.notes && status.notes.length > 0 && (
              <ul className="move-lib-notes small">
                {status.notes.map((note, idx) => (
                  <li key={idx}>{note}</li>
                ))}
              </ul>
            )}
            <div className="modal-foot">
              <button type="button" className="btn primary" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : view && (view.phase === "failed" || view.phase === "stopped") && status ? (
          <div className="move-lib-section">
            {status.error && (
              <div className="notice error" role="alert">
                {status.error}
              </div>
            )}
            <p className="small">{view.detail}</p>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={resetToPick}>
                Pick another folder
              </button>
              <button type="button" className="btn primary" onClick={onClose}>
                Close
              </button>
            </div>
          </div>
        ) : !check ? (
          <div className="move-lib-section">
            <p className="small muted">
              Choose an empty folder where you want your library to live. SpoolBook copies and verifies every file before
              switching over.
            </p>
            <div className="actions" style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn primary"
                disabled={checking || isPreview}
                onClick={pickDestination}
              >
                {checking ? "Checking folder…" : "Choose folder…"}
              </button>
            </div>
            {isPreview && (
              <form
                className="move-lib-preview-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runCheck(previewPath);
                }}
              >
                <label className="field">
                  Destination folder (browser preview)
                  <input
                    type="text"
                    value={previewPath}
                    onChange={(e) => setPreviewPath(e.target.value)}
                    placeholder="~/SpoolBook_Library"
                  />
                </label>
                <button type="submit" className="btn primary" disabled={checking}>
                  {checking ? "Checking…" : "Check folder"}
                </button>
              </form>
            )}
            {actionError && (
              <div className="notice error" role="alert" style={{ marginTop: 12 }}>
                {actionError}
              </div>
            )}
            <div className="modal-foot">
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="move-lib-section">
            <dl className="move-lib-summary">
              <div className="move-lib-row">
                <dt className="small muted">From</dt>
                <dd className="path">{check.from}</dd>
              </div>
              <div className="move-lib-row">
                <dt className="small muted">To</dt>
                <dd className="path">{check.to}</dd>
              </div>
              <div className="move-lib-row">
                <dt className="small muted">Size</dt>
                <dd>
                  {check.files.toLocaleString()} {check.files === 1 ? "file" : "files"} · {formatBytes(check.bytes)}
                </dd>
              </div>
              {typeof check.free === "number" && (
                <div className="move-lib-row">
                  <dt className="small muted">Free space</dt>
                  <dd>{formatBytes(check.free)}</dd>
                </div>
              )}
            </dl>

            {check.vault_elsewhere && (
              <div className="notice" role="status">
                Your Vault is in <span className="path">{check.vault_elsewhere}</span> and stays there.
              </div>
            )}

            {hubOn && toCloud && (
              <div className="notice" role="note">
                {moveDestinationCloudWarning(toCloud)}
              </div>
            )}

            {check.problem ? (
              <div className="notice error" role="alert">
                {check.problem}
              </div>
            ) : (
              <p className="small muted move-lib-prestart">
                Before you start, close SpoolBook on other computers that open this folder, or connect them to the Hub.
                Versions before 0.5.0 don't notice the move.
              </p>
            )}

            {actionError && (
              <div className="notice error" role="alert">
                {actionError}
              </div>
            )}

            <div className="modal-foot">
              <button type="button" className="btn" disabled={starting} onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="btn"
                disabled={checking || starting}
                onClick={isPreview ? resetToPick : pickDestination}
              >
                Pick another folder
              </button>
              {!check.problem && (
                <button
                  type="button"
                  className="btn primary"
                  disabled={starting}
                  onClick={startMove}
                >
                  {starting ? "Starting…" : "Move library"}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
