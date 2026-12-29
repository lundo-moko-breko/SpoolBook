import { useEffect, useState } from "react";
import { api } from "../api";
import {
  backgroundHubPollMs,
  cleanBackgroundHubError,
  describeBackgroundHub,
  removeBackgroundHubCopy,
} from "../backgroundHub.pure";
import { HELP_LINK_TARGETS } from "../helpTargets";
import type { BackgroundHub } from "../types";
import PageHelpLink from "./PageHelpLink";

/**
 * Hub Settings › Overview card for running the Hub without a window on the
 * Hub's own desktop computer.
 *
 * When `api.backgroundHubStatus()` rejects on initial load (for example before
 * the native commands exist), renders nothing with no error.
 */
export function BackgroundHubCard(props: { hubOn?: boolean }) {
  const [status, setStatus] = useState<BackgroundHub | null>(null);
  const [busy, setBusy] = useState<"install" | "restart" | "remove" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Initial load; silently stay hidden if unsupported/rejected.
  useEffect(() => {
    let alive = true;
    api
      .backgroundHubStatus()
      .then((s) => {
        if (alive) setStatus(s);
      })
      .catch(() => {
        if (alive) setStatus(null);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Poll every 2s while changing/waiting, otherwise every 15s; stop on unmount.
  const pollMs = backgroundHubPollMs(status, busy !== null);
  const hasStatus = status !== null;
  useEffect(() => {
    if (!hasStatus) return;
    let alive = true;
    const id = window.setInterval(() => {
      api
        .backgroundHubStatus()
        .then((s) => {
          if (alive) setStatus(s);
        })
        .catch(() => {
          /* keep existing card state on transient poll errors */
        });
    }, pollMs);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [hasStatus, pollMs]);

  const runAction = async (
    kind: "install" | "restart" | "remove",
    fn: () => Promise<BackgroundHub>,
  ) => {
    setActionError(null);
    setBusy(kind);
    try {
      const next = await fn();
      setStatus(next);
      if (kind === "remove") setConfirmRemove(false);
    } catch (e) {
      setActionError(cleanBackgroundHubError(e));
    } finally {
      setBusy(null);
    }
  };

  const view = describeBackgroundHub(status, props.hubOn ?? true);
  if (view.kind === "hidden") return null;

  const rmCopy = removeBackgroundHubCopy();

  return (
    <section className="card os-perm-group bg-hub-card" aria-label={view.heading}>
      <div className="os-perm-group-head">
        <div className="os-perm-group-title">
          <h2>{view.heading}</h2>
          <span className="tag">Hub computer</span>
        </div>
        <span className={`os-perm-state state-${view.pillTone}`}>{view.pillLabel}</span>
      </div>

      {actionError && (
        <div className="notice error" role="alert" style={{ marginBottom: 8 }}>
          {actionError}
        </div>
      )}

      <div className={`os-perm-row state-${view.pillTone}`}>
        <div className="os-perm-row-main">
          <div className="os-perm-row-head">
            <span className="os-perm-label">{view.body}</span>
          </div>

          {view.extraNote && (
            <p className="os-perm-fix small" style={{ marginTop: 4 }}>
              {view.extraNote}
            </p>
          )}

          {view.error && (
            <div className="notice error" role="alert" style={{ marginTop: 8, marginBottom: 4 }}>
              {view.error}
            </div>
          )}

          {(view.version || view.log) && (
            <div className="small muted bg-hub-meta">
              {view.version && <span>Version {view.version}</span>}
              {view.version && view.log && <span> · </span>}
              {view.log && (
                <span>
                  Log: <span className="path">{view.log}</span>
                </span>
              )}
            </div>
          )}

          <div style={{ marginTop: 6 }}>
            <PageHelpLink
              slug={HELP_LINK_TARGETS.keepHubRunning.slug}
              label="How to keep your Hub running"
            />
          </div>

          {(view.showInstall || view.showRestart || view.showRemove) && (
            <div className="actions" style={{ marginTop: 10, marginBottom: 0 }}>
              {view.showInstall && (
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy !== null}
                  onClick={() => void runAction("install", () => api.backgroundHubInstall())}
                >
                  {busy === "install" ? "Starting…" : view.installLabel}
                </button>
              )}
              {view.showRestart && (
                <button
                  type="button"
                  className={`btn ${view.kind === "needs_restart" || view.kind === "error" ? "primary" : ""}`}
                  disabled={busy !== null}
                  onClick={() => void runAction("restart", () => api.backgroundHubRestart())}
                >
                  {busy === "restart" ? "Restarting…" : view.restartLabel}
                </button>
              )}
              {view.showRemove && (
                <button
                  type="button"
                  className="btn"
                  disabled={busy !== null}
                  title="Until you open SpoolBook again or sign in to this computer"
                  onClick={() => void api.backgroundHubQuit().catch((e) => setActionError(cleanBackgroundHubError(e)))}
                >
                  Quit and Stop the Hub
                </button>
              )}
              {view.showRemove && (
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy !== null}
                  onClick={() => {
                    setActionError(null);
                    setConfirmRemove(true);
                  }}
                >
                  Stop and remove
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {confirmRemove && (
        <div
          className="overlay center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bg-hub-remove-title"
          onClick={(e) => {
            if (e.target === e.currentTarget && busy === null) setConfirmRemove(false);
          }}
        >
          <div className="modal">
            <button
              type="button"
              className="modal-x"
              aria-label="Close"
              disabled={busy !== null}
              onClick={() => setConfirmRemove(false)}
            >
              ×
            </button>
            <h2 id="bg-hub-remove-title">{rmCopy.title}</h2>
            <p className="small">{rmCopy.stays}</p>
            <p className="small muted">{rmCopy.changes}</p>
            <div className="modal-foot">
              <button
                type="button"
                className="btn"
                disabled={busy !== null}
                onClick={() => setConfirmRemove(false)}
              >
                {rmCopy.cancelBtn}
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={busy !== null}
                onClick={() => void runAction("remove", () => api.backgroundHubRemove())}
              >
                {busy === "remove" ? "Removing…" : rmCopy.confirmBtn}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
