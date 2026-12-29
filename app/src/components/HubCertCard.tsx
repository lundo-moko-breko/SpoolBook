import { useCallback, useEffect, useRef, useState } from "react";
import { api, inTauri } from "../api";
import { HELP_LINK_TARGETS } from "../helpTargets";
import PageHelpLink from "./PageHelpLink";
import {
  classifyCertAddress,
  classifyHubCertState,
  createLatestGuard,
  daysUntilCertExpiry,
  formatCertDate,
} from "../hubCert.pure";
import type { HubCert, HubCertInfo } from "../types";

const CERT_DIALOG_FILTERS = [
  { name: "Certificates and keys", extensions: ["pem", "crt", "cer", "key"] },
  { name: "All files", extensions: ["*"] },
];

export function HubCertCard(props: { hubOn: boolean }) {
  const { hubOn } = props;
  const [status, setStatus] = useState<HubCert | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Add / replace form state.
  const [formOpen, setFormOpen] = useState(false);
  const [certPath, setCertPath] = useState("");
  const [keyPath, setKeyPath] = useState("");
  const [follow, setFollow] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkedInfo, setCheckedInfo] = useState<HubCertInfo | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Remove confirmation modal state.
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  // Copy feedback for address rows.
  const [copiedAddr, setCopiedAddr] = useState<string | null>(null);

  const checkGuard = useRef(createLatestGuard());

  const refresh = useCallback(async () => {
    try {
      const next = await api.hubCertStatus();
      setStatus(next);
      setLoadError(null);
    } catch (e) {
      setLoadError(String(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, hubOn]);

  const runCheck = useCallback(async (nextCert: string, nextKey: string) => {
    const c = nextCert.trim();
    const k = nextKey.trim();
    if (!c || !k) {
      checkGuard.current.invalidate();
      setChecking(false);
      setCheckedInfo(null);
      setCheckError(null);
      return;
    }
    const token = checkGuard.current.next();
    setChecking(true);
    setCheckedInfo(null);
    setCheckError(null);
    try {
      const info = await api.hubCertCheck(c, k);
      if (!checkGuard.current.isLatest(token)) return;
      setCheckedInfo(info);
      setChecking(false);
    } catch (e) {
      if (!checkGuard.current.isLatest(token)) return;
      setCheckError(String(e));
      setChecking(false);
    }
  }, []);

  const openForm = () => {
    checkGuard.current.invalidate();
    setCertPath(status?.follows?.cert ?? "");
    setKeyPath(status?.follows?.key ?? "");
    setFollow(!!status?.follows);
    setCheckedInfo(null);
    setCheckError(null);
    setActionError(null);
    setChecking(false);
    setFormOpen(true);
    if (status?.follows?.cert && status?.follows?.key) {
      void runCheck(status.follows.cert, status.follows.key);
    }
  };

  const closeForm = () => {
    checkGuard.current.invalidate();
    setFormOpen(false);
    setChecking(false);
    setCheckedInfo(null);
    setCheckError(null);
    setActionError(null);
  };

  const pickFile = async (kind: "cert" | "key") => {
    if (inTauri) {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({
        multiple: false,
        title: kind === "cert" ? "Choose certificate file" : "Choose private key file",
        filters: CERT_DIALOG_FILTERS,
      });
      if (typeof picked !== "string" || !picked) return;
      const nextCert = kind === "cert" ? picked : certPath;
      const nextKey = kind === "key" ? picked : keyPath;
      setCertPath(nextCert);
      setKeyPath(nextKey);
      void runCheck(nextCert, nextKey);
      return;
    }
    // Browser preview fallback so the form and check flow can be exercised without Tauri.
    const sample = kind === "cert" ? "~/certs/fullchain.pem" : "~/certs/privkey.pem";
    const nextCert = kind === "cert" ? sample : certPath;
    const nextKey = kind === "key" ? sample : keyPath;
    setCertPath(nextCert);
    setKeyPath(nextKey);
    void runCheck(nextCert, nextKey);
  };

  const handlePathInput = (kind: "cert" | "key", value: string) => {
    const nextCert = kind === "cert" ? value : certPath;
    const nextKey = kind === "key" ? value : keyPath;
    setCertPath(nextCert);
    setKeyPath(nextKey);
    void runCheck(nextCert, nextKey);
  };

  const handleSave = async () => {
    if (!checkedInfo || saving) return;
    setSaving(true);
    setActionError(null);
    try {
      const next = await api.hubCertSet(certPath.trim(), keyPath.trim(), follow);
      setStatus(next);
      closeForm();
    } catch (e) {
      setActionError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    if (removing) return;
    setRemoving(true);
    setActionError(null);
    try {
      const next = await api.hubCertRemove();
      setStatus(next);
      setConfirmRemove(false);
    } catch (e) {
      setActionError(String(e));
    } finally {
      setRemoving(false);
    }
  };

  const handleCopy = async (address: string) => {
    try {
      await navigator.clipboard.writeText(address);
      setCopiedAddr(address);
      window.setTimeout(() => {
        setCopiedAddr((cur) => (cur === address ? null : cur));
      }, 1500);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  const state = status ? classifyHubCertState(status) : null;
  const daysLeft = status?.cert ? daysUntilCertExpiry(status.cert.until) : null;

  const badge = (() => {
    switch (state) {
      case "active":
        return { label: "Active", cls: "os-perm-status running" };
      case "expiring_soon":
        return { label: "Expires soon", cls: "os-perm-status hub-cert-warn" };
      case "expired":
        return { label: "Expired", cls: "os-perm-status hub-cert-bad" };
      case "broken_with_fallback":
        return { label: "Check failed", cls: "os-perm-status hub-cert-warn" };
      case "broken":
        return { label: "Not loaded", cls: "os-perm-status hub-cert-bad" };
      case "waiting":
        return { label: "Hub off", cls: "os-perm-status" };
      default:
        return null;
    }
  })();

  return (
    <div className="os-perm-group hub-cert-card" style={{ marginTop: 16 }}>
      <div className="os-perm-group-head">
        <span className="os-perm-group-title">Your own certificate</span>
        {badge && <span className={badge.cls}>{badge.label}</span>}
      </div>
      <div style={{ marginBottom: 8 }}>
        <PageHelpLink
          slug={HELP_LINK_TARGETS.useOwnCertificate.slug}
          label="How to use your own certificate"
        />
      </div>

      {loadError && <div className="notice error">{loadError}</div>}
      {actionError && <div className="notice error">{actionError}</div>}

      {status && state === "none" && !formOpen && (
        <>
          <p className="muted" style={{ margin: "0 0 8px" }}>
            Add a certificate if you want to open SpoolBook in a browser without a warning, at a
            name you own. Paired phones, connected computers, and Familiars don&apos;t need this and
            don&apos;t use it — they keep trusting the Hub&apos;s own certificate.
          </p>
          {!hubOn && (
            <div className="notice" style={{ marginBottom: 8 }}>
              Turn the Hub on before adding a certificate.
            </div>
          )}
          <div className="actions">
            <button
              type="button"
              className="btn primary"
              disabled={!hubOn}
              onClick={openForm}
            >
              Add a certificate…
            </button>
          </div>
        </>
      )}

      {status && state !== "none" && !formOpen && (
        <>
          <p className="muted" style={{ margin: "0 0 8px" }}>
            Used when opening SpoolBook in a browser at your own name. Paired phones, connected
            computers, and Familiars don&apos;t need this and don&apos;t use it — they keep trusting
            the Hub&apos;s own certificate.
          </p>

          {state === "waiting" && (
            <div className="notice" style={{ marginBottom: 8 }}>
              The Hub is off or still starting. Your certificate will load once the Hub is running.
            </div>
          )}

          {state === "expiring_soon" && daysLeft !== null && (
            <div className="notice warn-text" style={{ marginBottom: 8 }}>
              {daysLeft <= 1
                ? "This certificate expires within a day — renew or replace it before browsers start showing a warning."
                : `This certificate expires in ${daysLeft} days — renew or replace it before browsers start showing a warning.`}
            </div>
          )}

          {state === "expired" && (
            <div className="notice error" style={{ marginBottom: 8 }}>
              This certificate has expired, so the Hub is using its own certificate again.
            </div>
          )}

          {state === "broken" && status.error && (
            <div className="notice error" style={{ marginBottom: 8 }}>
              {status.error}
            </div>
          )}

          {state === "broken_with_fallback" && status.error && (
            <div className="notice error" style={{ marginBottom: 8 }}>
              {status.error} — the earlier certificate stays in use until this is fixed.
            </div>
          )}

          {status.cert && (
            <dl className="hub-cert-meta">
              <div className="hub-cert-row">
                <dt>Names</dt>
                <dd>{status.cert.names.join(", ")}</dd>
              </div>
              <div className="hub-cert-row">
                <dt>Issuer</dt>
                <dd>{status.cert.issuer}</dd>
              </div>
              <div className="hub-cert-row">
                <dt>Valid until</dt>
                <dd>{formatCertDate(status.cert.until)}</dd>
              </div>
            </dl>
          )}

          {status.cert && status.cert.kept_by_hub.length > 0 && (
            <div className="notice" style={{ marginTop: 8 }}>
              The Hub uses {status.cert.kept_by_hub.join(", ")} itself, so its own certificate stays
              there.
            </div>
          )}

          {status.addresses.length > 0 && (
            <div className="hub-cert-addresses">
              <div className="hub-cert-subhead">Browser addresses</div>
              <ul className="hub-cert-addr-list">
                {status.addresses.map((raw) => {
                  const entry = classifyCertAddress(raw);
                  return (
                    <li key={raw} className="hub-cert-addr-item">
                      {entry.isWildcard ? (
                        <code className="hub-cert-addr-text">{entry.address}</code>
                      ) : (
                        <>
                          <a
                            className="hub-cert-addr-link"
                            href={entry.address}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {entry.address}
                          </a>
                          <button
                            type="button"
                            className="btn small"
                            onClick={() => void handleCopy(entry.address)}
                          >
                            {copiedAddr === entry.address ? "Copied" : "Copy"}
                          </button>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {status.follows && (
            <div className="hub-cert-follows">
              <div className="hub-cert-subhead">Following files (checked every hour)</div>
              <div className="path">Certificate: {status.follows.cert}</div>
              <div className="path">Key: {status.follows.key}</div>
            </div>
          )}

          {!hubOn && (
            <div className="notice" style={{ marginTop: 8 }}>
              Turn the Hub on to replace this certificate.
            </div>
          )}

          <div className="actions" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="btn"
              disabled={!hubOn}
              onClick={openForm}
            >
              Replace…
            </button>
            <button
              type="button"
              className="btn danger"
              onClick={() => setConfirmRemove(true)}
            >
              Remove
            </button>
          </div>
        </>
      )}

      {formOpen && (
        <div className="hub-cert-form">
          <p className="muted" style={{ margin: "0 0 8px" }}>
            Choose the certificate file (full chain) and its private key. Paired phones, connected
            computers, and Familiars don&apos;t need this and keep trusting the Hub&apos;s own
            certificate.
          </p>

          <div className="hub-cert-file-row">
            <label className="field hub-cert-file-field">
              <span>Certificate file</span>
              <input
                type="text"
                value={certPath}
                readOnly={inTauri}
                placeholder="~/certs/fullchain.pem"
                onChange={(e) => handlePathInput("cert", e.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn"
              onClick={() => void pickFile("cert")}
            >
              Choose…
            </button>
          </div>

          <div className="hub-cert-file-row">
            <label className="field hub-cert-file-field">
              <span>Private key file</span>
              <input
                type="text"
                value={keyPath}
                readOnly={inTauri}
                placeholder="~/certs/privkey.pem"
                onChange={(e) => handlePathInput("key", e.target.value)}
              />
            </label>
            <button
              type="button"
              className="btn"
              onClick={() => void pickFile("key")}
            >
              Choose…
            </button>
          </div>

          {checking && <p className="muted" style={{ margin: "6px 0" }}>Checking certificate…</p>}

          {checkError && (
            <div className="notice error" style={{ marginTop: 8 }}>
              {checkError}
            </div>
          )}

          {checkedInfo && (
            <div className="hub-cert-preview">
              <dl className="hub-cert-meta">
                <div className="hub-cert-row">
                  <dt>Names</dt>
                  <dd>{checkedInfo.names.join(", ")}</dd>
                </div>
                <div className="hub-cert-row">
                  <dt>Issuer</dt>
                  <dd>{checkedInfo.issuer}</dd>
                </div>
                <div className="hub-cert-row">
                  <dt>Valid until</dt>
                  <dd>{formatCertDate(checkedInfo.until)}</dd>
                </div>
              </dl>
              {checkedInfo.expired && (
                <div className="notice error" style={{ marginTop: 8 }}>
                  This certificate has already expired.
                </div>
              )}
              {checkedInfo.kept_by_hub.length > 0 && (
                <div className="notice" style={{ marginTop: 8 }}>
                  The Hub uses {checkedInfo.kept_by_hub.join(", ")} itself, so its own certificate
                  stays there.
                </div>
              )}
            </div>
          )}

          <fieldset className="hub-cert-mode">
            <legend className="hub-cert-subhead">How should SpoolBook store it?</legend>
            <label className="hub-cert-radio">
              <input
                type="radio"
                name="hub-cert-mode"
                checked={!follow}
                onChange={() => setFollow(false)}
              />
              <span>
                <strong>Keep a copy in SpoolBook</strong>
                <span className="muted hub-cert-radio-hint">
                  The private key goes into this computer&apos;s keychain.
                </span>
              </span>
            </label>
            <label className="hub-cert-radio">
              <input
                type="radio"
                name="hub-cert-mode"
                checked={follow}
                onChange={() => setFollow(true)}
              />
              <span>
                <strong>Follow these files</strong>
                <span className="muted hub-cert-radio-hint">
                  Useful when a tool like certbot renews them in place. SpoolBook checks again every
                  hour.
                </span>
              </span>
            </label>
          </fieldset>

          <div className="actions" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="btn primary"
              disabled={!checkedInfo || checking || saving || !hubOn}
              onClick={() => void handleSave()}
            >
              {saving ? "Saving…" : "Use this certificate"}
            </button>
            <button type="button" className="btn" disabled={saving} onClick={closeForm}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {confirmRemove && (
        <div className="overlay center" onClick={() => !removing && setConfirmRemove(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h3 style={{ margin: 0 }}>Remove your certificate?</h3>
              <button
                type="button"
                className="modal-x"
                aria-label="Close"
                disabled={removing}
                onClick={() => setConfirmRemove(false)}
              >
                ×
              </button>
            </div>
            <p className="muted" style={{ marginTop: 10 }}>
              The Hub will go back to using its own certificate for browser connections. Paired
              phones, connected computers, and Familiars aren&apos;t affected.
            </p>
            <div className="modal-foot">
              <button
                type="button"
                className="btn"
                disabled={removing}
                onClick={() => setConfirmRemove(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={removing}
                onClick={() => void handleRemove()}
              >
                {removing ? "Removing…" : "Remove"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
