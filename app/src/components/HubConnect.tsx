import { useEffect, useState } from "react";
import { api, inDemo, inHub } from "../api";
import { DOCK_QUERY } from "../dock";
import {
  classifyHubConnectError,
  connectPanelCopy,
  defaultComputerName,
  disconnectConfirmCopy,
  hubAwayBannerModel,
  validateComputerName,
  validatePairingLink,
  type HubConnectError,
  type HubLink,
  type HubLinkPreview,
} from "../hubLink.pure";
import { showWhen } from "../time";

export interface VerifiedHubConnection {
  link: string;
  preview: HubLinkPreview;
  computerName: string;
}

/**
 * Connect-to-a-Hub panel: paste a pairing link, check it to reveal the Hub's
 * library name and address, edit this computer's name, and either connect
 * immediately (`onConnected`) or pass the verified details forward in the setup
 * wizard (`onVerified`, writing nothing yet).
 *
 * The pairing link's `#...` secret is kept only in component state during the
 * flow, cleared on connect/cancel, and never logged, stored, or echoed in errors.
 */
export function HubConnectPanel(props: {
  defaultNameHint?: string | null;
  initialLink?: string;
  initialPreview?: HubLinkPreview | null;
  initialComputerName?: string;
  submitLabel?: string;
  hideHeading?: boolean;
  onConnected?: (link: HubLink) => Promise<void>;
  onVerified?: (data: VerifiedHubConnection) => void;
  onCancel?: () => void;
}) {
  const copy = connectPanelCopy();
  const [linkInput, setLinkInput] = useState(props.initialLink ?? "");
  const [checking, setChecking] = useState(false);
  const [preview, setPreview] = useState<HubLinkPreview | null>(props.initialPreview ?? null);
  const [computerName, setComputerName] = useState(
    () => props.initialComputerName?.trim() || defaultComputerName(props.defaultNameHint),
  );
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<HubConnectError | null>(null);

  const cancel = () => {
    setLinkInput("");
    setPreview(null);
    setError(null);
    props.onCancel?.();
  };

  const resetLink = () => {
    setLinkInput("");
    setPreview(null);
    setError(null);
  };

  const checkLink = async () => {
    setError(null);
    const validated = validatePairingLink(linkInput);
    if (!validated.ok) {
      setError(validated.error);
      return;
    }
    setChecking(true);
    try {
      const info = await api.hubLinkCheck(validated.link);
      if (info.already_connected) {
        setPreview(null);
        setError({
          kind: "already_connected",
          message: copy.alreadyConnectedMessage,
          canRetry: true,
        });
        return;
      }
      setPreview(info);
    } catch (e) {
      setPreview(null);
      setError(classifyHubConnectError(e));
    } finally {
      setChecking(false);
    }
  };

  const submit = async () => {
    if (!preview) return;
    if (error && !error.canRetry) return;
    setError(null);
    const nameErr = validateComputerName(computerName);
    if (nameErr) {
      setError({ kind: "other", message: nameErr, canRetry: true });
      return;
    }
    if (props.onVerified) {
      props.onVerified({
        link: linkInput.trim(),
        preview,
        computerName: computerName.trim(),
      });
      return;
    }
    if (!props.onConnected) return;
    setConnecting(true);
    try {
      const next = await api.hubLinkConnect(linkInput.trim(), computerName.trim());
      setLinkInput("");
      setPreview(null);
      await props.onConnected(next);
    } catch (e) {
      setError(classifyHubConnectError(e));
    } finally {
      setConnecting(false);
    }
  };

  const blockedByCert = error?.canRetry === false;

  return (
    <div className="hub-connect-card">
      {!props.hideHeading && (
        <div className="hub-connect-head">
          <h3>{copy.title}</h3>
          <p className="small muted">{copy.whereToFind}</p>
        </div>
      )}

      {!preview ? (
        <>
          <label className="field">
            {copy.linkLabel}
            <input
              type="text"
              value={linkInput}
              autoComplete="off"
              spellCheck={false}
              placeholder={copy.linkPlaceholder}
              disabled={checking}
              onChange={(e) => {
                setLinkInput(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !checking && !blockedByCert) checkLink();
              }}
            />
          </label>
          <div className="actions" style={{ marginTop: 12, marginBottom: 0 }}>
            {!blockedByCert ? (
              <button type="button" className="btn primary" disabled={checking} onClick={checkLink}>
                {checking ? copy.checkingBtn : copy.checkBtn}
              </button>
            ) : (
              <button type="button" className="btn" onClick={resetLink}>
                {copy.changeLinkBtn}
              </button>
            )}
            {props.onCancel && (
              <button type="button" className="btn" disabled={checking} onClick={cancel}>
                {copy.cancelBtn}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="hub-preview-summary">
            <div className="small muted" style={{ marginBottom: 6 }}>{copy.foundHeading}</div>
            <div className="hub-meta-row">
              <span className="muted small">{copy.libraryLabel}</span>
              <strong>{preview.library_name}</strong>
            </div>
            <div className="hub-meta-row">
              <span className="muted small">{copy.addressLabel}</span>
              <span className="path">{preview.address}</span>
            </div>
          </div>

          <label className="field" style={{ marginTop: 12 }}>
            {copy.computerNameLabel}
            <input
              type="text"
              value={computerName}
              maxLength={60}
              disabled={connecting || blockedByCert}
              onChange={(e) => {
                setComputerName(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !connecting && !blockedByCert) submit();
              }}
            />
            <span className="from">{copy.computerNameHint}</span>
          </label>

          <div className="actions" style={{ marginTop: 12, marginBottom: 0 }}>
            {!blockedByCert && (
              <button type="button" className="btn primary" disabled={connecting} onClick={submit}>
                {connecting ? copy.connectingBtn : (props.submitLabel ?? copy.connectBtn)}
              </button>
            )}
            <button
              type="button"
              className="btn"
              disabled={connecting}
              onClick={resetLink}
            >
              {copy.changeLinkBtn}
            </button>
            {props.onCancel && (
              <button type="button" className="btn" disabled={connecting} onClick={cancel}>
                {copy.cancelBtn}
              </button>
            )}
          </div>
        </>
      )}

      {error && (
        <div className="notice error" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>
          {error.message}
        </div>
      )}
    </div>
  );
}

/**
 * Quiet top-of-window banner in desktop Hub mode when the Hub is unreachable
 * or this computer is no longer paired. Never shown on phones or in demo.
 */
export function HubAwayBanner(props: {
  link: HubLink | null;
  onRetry: () => Promise<void>;
  onPairAgain: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const isPhone = typeof matchMedia !== "undefined" && matchMedia(DOCK_QUERY).matches;
  const model = hubAwayBannerModel(props.link, { inHub, inDemo, isPhone }, showWhen);

  if (!model) return null;

  const handleAction = async () => {
    if (model.kind === "not_paired") {
      props.onPairAgain();
      return;
    }
    setBusy(true);
    try {
      await props.onRetry();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`model-folder-line hub-away-banner ${model.kind === "not_paired" ? "is-error" : ""}`} role="status">
      <span className="hub-away-text">{model.text}</span>
      <button type="button" className="btn small" disabled={busy} onClick={handleAction}>
        {busy ? model.busyLabel : model.actionLabel}
      </button>
    </div>
  );
}

/**
 * Confirmation modal before disconnecting a desktop computer from a Hub.
 * Explains that it goes back to its previous folder and deletes nothing.
 */
export function HubDisconnectModal(props: {
  link: HubLink;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const copy = disconnectConfirmCopy(props.link);
  const [unsent, setUnsent] = useState({ all: 0, safe: 0 });
  useEffect(() => {
    api.vaultUnsent().then((l) => setUnsent({ all: l.length, safe: l.filter((c) => c.backed_up).length })).catch(() => {});
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !props.busy) props.onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);

  return (
    <div
      className="overlay center"
      role="dialog"
      aria-modal="true"
      aria-label={copy.title}
      onClick={(e) => {
        if (e.target === e.currentTarget && !props.busy) props.onCancel();
      }}
    >
      <div className="modal" style={{ maxWidth: 460 }}>
        <button type="button" className="modal-x" aria-label="Close" disabled={props.busy} onClick={props.onCancel}>
          ×
        </button>
        <h2>{copy.title}</h2>
        <p className="small">{copy.body}</p>
        {unsent.all > 0 && (
          <div className="notice" role="note">
            <b>{unsent.all === 1 ? "A changed working copy on this computer isn't a revision yet." : `${unsent.all} changed working copies on this computer aren't revisions yet.`}</b>{" "}
            {unsent.safe === unsent.all
              ? "The Hub has a backup, and another computer can keep it as a new revision. Changes you make after disconnecting aren't backed up."
              : `The Hub doesn't have ${unsent.all === 1 ? "your last changes" : "all of your last changes"}. Stay connected for a moment, or choose Keep as new revision in the Vault first.`}{" "}
            If you disconnect, {unsent.all === 1 ? "the copy shows" : "the copies show"} again when this computer joins the same Hub.
          </div>
        )}
        {props.error && (
          <div className="notice error" role="alert" style={{ marginTop: 10 }}>
            {props.error}
          </div>
        )}
        <div className="modal-foot">
          <button type="button" className="btn" disabled={props.busy} onClick={props.onCancel}>
            {copy.cancelBtn}
          </button>
          <button type="button" className="btn danger" disabled={props.busy} onClick={props.onConfirm}>
            {props.busy ? copy.disconnectingBtn : copy.confirmBtn}
          </button>
        </div>
      </div>
    </div>
  );
}
