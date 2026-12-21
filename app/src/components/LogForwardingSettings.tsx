import { useEffect, useState } from "react";
import { api } from "../api";
import { showWhen } from "../time";
import type {
  ForwardCategory,
  ForwardDestStatus,
  ForwardDestination,
  ForwardFormat,
  ForwardSeverity,
  ForwardTransport,
} from "../types";

const CONFIGURABLE_CATEGORIES: { id: Exclude<ForwardCategory, "test">; label: string }[] = [
  { id: "alert", label: "Alerts" },
  { id: "ticket", label: "Tickets" },
  { id: "maintenance", label: "Maintenance" },
  { id: "print", label: "Prints" },
  { id: "stock", label: "Stock" },
  { id: "device", label: "Devices" },
  { id: "audit", label: "Hub audit" },
];

const SEVERITIES: { id: ForwardSeverity; label: string }[] = [
  { id: "debug", label: "Debug (all)" },
  { id: "info", label: "Info" },
  { id: "notice", label: "Notice" },
  { id: "warning", label: "Warning" },
  { id: "error", label: "Error" },
  { id: "critical", label: "Critical" },
  { id: "alert", label: "Alert" },
  { id: "emergency", label: "Emergency" },
];

const FORMATS: { id: ForwardFormat; label: string }[] = [
  { id: "rfc5424", label: "RFC 5424 syslog" },
  { id: "cef", label: "CEF (Common Event Format)" },
  { id: "json_lines", label: "JSON lines" },
];

const TRANSPORTS: { id: ForwardTransport; label: string; defaultPort: number }[] = [
  { id: "udp", label: "UDP", defaultPort: 514 },
  { id: "tcp", label: "TCP (octet-counted)", defaultPort: 601 },
  { id: "tls", label: "TLS (RFC 5425)", defaultPort: 6514 },
];

const DEFAULT_PORTS = new Set(TRANSPORTS.map((t) => t.defaultPort));

function defaultPortFor(t: ForwardTransport): number {
  return TRANSPORTS.find((x) => x.id === t)?.defaultPort ?? 514;
}

function makeId(name: string, existing: ForwardDestination[]): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "dest";
  const taken = new Set(existing.map((d) => d.id));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

function blankDestination(): ForwardDestination {
  return {
    id: "",
    name: "",
    enabled: true,
    host: "127.0.0.1",
    port: 514,
    transport: "udp",
    format: "rfc5424",
    min_severity: "info",
    categories: ["alert", "ticket", "maintenance", "print", "stock", "device", "audit"],
  };
}

function transportLabel(t: ForwardTransport): string {
  if (t === "udp") return "UDP";
  if (t === "tcp") return "TCP";
  return "TLS";
}

function formatLabel(f: ForwardFormat): string {
  if (f === "rfc5424") return "RFC 5424";
  if (f === "cef") return "CEF";
  return "JSON lines";
}

/** Settings › Integrations › Log forwarding (desktop-only). */
export default function LogForwardingSettings() {
  const [dests, setDests] = useState<ForwardDestination[]>([]);
  const [statuses, setStatuses] = useState<ForwardDestStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editing, setEditing] = useState<ForwardDestination | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [portText, setPortText] = useState("514");
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  const refreshStatus = async () => {
    try {
      const st = await api.forwardStatus();
      setStatuses(st);
    } catch {
      /* keep prior status */
    }
  };

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [d, st] = await Promise.all([api.forwardGet(), api.forwardStatus()]);
        if (!alive) return;
        setDests(d);
        setStatuses(st);
      } catch (e) {
        if (alive) setError(String(e));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    const timer = setInterval(() => {
      if (alive) refreshStatus();
    }, 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  const statusById = new Map(statuses.map((s) => [s.id, s]));

  const startAdd = () => {
    const fresh = blankDestination();
    setEditing(fresh);
    setPortText(String(fresh.port));
    setIsNew(true);
    setError(null);
    setNotice(null);
  };

  const startEdit = (d: ForwardDestination) => {
    setEditing({ ...d, categories: [...d.categories] });
    setPortText(String(d.port));
    setIsNew(false);
    setError(null);
    setNotice(null);
  };

  const cancelEdit = () => {
    setEditing(null);
    setError(null);
  };

  const onTransportChange = (next: ForwardTransport) => {
    if (!editing) return;
    const currentPort = Number(portText);
    const shouldSwapPort = DEFAULT_PORTS.has(currentPort) || !portText.trim();
    const nextPort = shouldSwapPort ? defaultPortFor(next) : editing.port;
    if (shouldSwapPort) setPortText(String(nextPort));
    setEditing({
      ...editing,
      transport: next,
      port: nextPort,
    });
  };

  const toggleCategory = (cat: Exclude<ForwardCategory, "test">) => {
    if (!editing) return;
    const has = editing.categories.includes(cat);
    setEditing({
      ...editing,
      categories: has
        ? editing.categories.filter((c) => c !== cat)
        : [...editing.categories, cat],
    });
  };

  const saveEdit = async () => {
    if (!editing) return;
    setError(null);
    setNotice(null);

    const name = editing.name.trim();
    const host = editing.host.trim();
    const port = Number(portText);

    if (!name) {
      setError("Enter a name for this destination.");
      return;
    }
    if (!host) {
      setError("Enter a host or IP address.");
      return;
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      setError("Port must be a whole number between 1 and 65535.");
      return;
    }

    const id = isNew ? makeId(name, dests) : editing.id;
    const nextDest: ForwardDestination = {
      ...editing,
      id,
      name,
      host,
      port,
    };

    const nextList = isNew
      ? [...dests, nextDest]
      : dests.map((d) => (d.id === nextDest.id ? nextDest : d));

    setSaving(true);
    try {
      const saved = await api.forwardSet(nextList);
      setDests(saved);
      setEditing(null);
      setNotice(`Saved "${name}".`);
      await refreshStatus();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const removeDest = async (id: string) => {
    setError(null);
    setNotice(null);
    const target = dests.find((d) => d.id === id);
    const nextList = dests.filter((d) => d.id !== id);
    setSaving(true);
    try {
      const saved = await api.forwardSet(nextList);
      setDests(saved);
      if (target?.tls?.client_cert_ref) await api.forwardClearClientIdentity(target.id).catch(() => undefined);
      setConfirmRemoveId(null);
      if (editing?.id === id) setEditing(null);
      setNotice(target ? `Removed "${target.name}".` : "Destination removed.");
      await refreshStatus();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const setTls = (patch: Partial<NonNullable<ForwardDestination["tls"]>>) => {
    if (!editing) return;
    const cur = editing.tls ?? {};
    setEditing({ ...editing, tls: { ...cur, ...patch } });
  };

  // The certificate and key go straight to the keychain; only a reference is saved.
  const loadClientIdentity = async (file: File | undefined) => {
    if (!editing || !file) return;
    setError(null);
    setNotice(null);
    try {
      const pem = await file.text();
      const ref = await api.forwardSetClientIdentity(editing.id, pem);
      setTls({ client_cert_ref: ref });
      setNotice("Client certificate stored in the keychain. Save the destination to use it.");
    } catch (e) {
      setError(String(e));
    }
  };

  const clearClientIdentity = async () => {
    if (!editing) return;
    setError(null);
    try {
      await api.forwardClearClientIdentity(editing.id);
      setTls({ client_cert_ref: undefined });
      setNotice("Client certificate removed from the keychain. Save the destination to finish.");
    } catch (e) {
      setError(String(e));
    }
  };

  const sendTest = async (d: ForwardDestination) => {
    setError(null);
    setNotice(null);
    setTestingId(d.id);
    try {
      await api.forwardTest(d.id);
      setNotice(`Sent a test event to "${d.name}" (${d.host}:${d.port}).`);
    } catch (e) {
      setError(`Test to "${d.name}" failed: ${String(e)}`);
    } finally {
      setTestingId(null);
      await refreshStatus();
    }
  };

  return (
    <div className="fwd-settings">
      <h2>Log forwarding</h2>
      <p className="small muted" style={{ marginTop: 0 }}>
        Forward SpoolBook alerts, tickets, maintenance completions, prints and Hub audit events to a
        syslog server or SIEM. Settings are kept on this computer only (never synced in the library).
        Private Notes are never forwarded.
      </p>

      {error && <div className="notice error">{error}</div>}
      {notice && <div className="notice">{notice}</div>}

      <div className="actions">
        <button className="btn primary" onClick={startAdd} disabled={saving}>
          Add destination
        </button>
        <button className="btn" onClick={refreshStatus} disabled={loading}>
          Refresh status
        </button>
      </div>

      {editing && (
        <div className="card fwd-form">
          <h3>{isNew ? "New destination" : `Edit destination — ${editing.name || editing.id}`}</h3>

          <div className="form-grid">
            <label className="field wide">
              Name
              <input
                type="text"
                placeholder="e.g. Homelab syslog"
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              />
            </label>

            <label className="field">
              Host
              <input
                type="text"
                placeholder="127.0.0.1 or syslog.lan"
                value={editing.host}
                onChange={(e) => setEditing({ ...editing, host: e.target.value })}
              />
            </label>

            <label className="field">
              Port
              <input
                type="number"
                min={1}
                max={65535}
                value={portText}
                onChange={(e) => setPortText(e.target.value)}
              />
            </label>

            <label className="field">
              Transport
              <select
                value={editing.transport}
                onChange={(e) => onTransportChange(e.target.value as ForwardTransport)}
              >
                {TRANSPORTS.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Format
              <select
                value={editing.format}
                onChange={(e) =>
                  setEditing({ ...editing, format: e.target.value as ForwardFormat })
                }
              >
                {FORMATS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              Minimum severity
              <select
                value={editing.min_severity}
                onChange={(e) =>
                  setEditing({ ...editing, min_severity: e.target.value as ForwardSeverity })
                }
              >
                {SEVERITIES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {editing.transport === "udp" && editing.format === "rfc5424" && (
            <div className="notice small">
              RFC 5424 messages sent over UDP are truncated to 1,024 bytes on a valid UTF-8 boundary
              to avoid datagram fragmentation. Use TCP for longer messages.
            </div>
          )}

          {editing.transport === "tls" && (
            <div className="fwd-tls-box">
              <div className="notice small">
                Certificates are always checked. Paste your server's CA to trust only that CA (a
                private or home CA); leave it empty for servers with a public certificate.
              </div>
              <div className="form-grid">
                <label className="field wide">
                  CA certificate (PEM, optional)
                  <textarea
                    rows={3}
                    placeholder="-----BEGIN CERTIFICATE-----"
                    value={editing.tls?.ca_pem ?? ""}
                    onChange={(e) => setTls({ ca_pem: e.target.value.trim() ? e.target.value : undefined })}
                  />
                </label>
                <label className="field">
                  Server name (optional)
                  <input
                    type="text"
                    placeholder={editing.host || "Name on the server's certificate"}
                    value={editing.tls?.server_name ?? ""}
                    onChange={(e) => setTls({ server_name: e.target.value.trim() ? e.target.value.trim() : undefined })}
                  />
                </label>
                <div className="field">
                  Client certificate (optional)
                  {isNew ? (
                    <span className="small muted">Save the destination first, then add one.</span>
                  ) : editing.tls?.client_cert_ref ? (
                    <span className="fwd-cert-row">
                      <span className="tag fwd-on">In the keychain</span>
                      <button type="button" className="btn" onClick={() => void clearClientIdentity()}>Remove</button>
                    </span>
                  ) : (
                    <label className="btn fwd-cert-pick">
                      Load PEM (certificate + key)…
                      <input
                        type="file"
                        accept=".pem,.crt,.key,.txt"
                        hidden
                        onChange={(e) => { void loadClientIdentity(e.target.files?.[0]); e.target.value = ""; }}
                      />
                    </label>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="fwd-cats">
            <div className="small muted" style={{ marginBottom: 6 }}>
              Categories to forward (Notes are never forwarded)
            </div>
            <div className="fwd-cat-grid">
              {CONFIGURABLE_CATEGORIES.map((c) => (
                <label key={c.id} className="check">
                  <input
                    type="checkbox"
                    checked={editing.categories.includes(c.id)}
                    onChange={() => toggleCategory(c.id)}
                  />
                  <span>{c.label}</span>
                </label>
              ))}
            </div>
          </div>

          <label className="check fwd-enable-check">
            <input
              type="checkbox"
              checked={editing.enabled}
              onChange={(e) => setEditing({ ...editing, enabled: e.target.checked })}
            />
            <span>
              Enabled — forward matching events automatically
            </span>
          </label>

          <div className="actions" style={{ marginTop: 12, marginBottom: 0 }}>
            <button
              className="btn primary"
              onClick={saveEdit}
              disabled={saving}
            >
              {saving ? "Saving…" : "Save destination"}
            </button>
            <button className="btn" onClick={cancelEdit} disabled={saving}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="small muted">Loading destinations…</div>
      ) : dests.length === 0 ? (
        <div className="card">
          <div className="small muted">
            No log forwarding destinations yet. Add one to send SpoolBook events to a local syslog
            collector or SIEM.
          </div>
        </div>
      ) : (
        <div className="fwd-list">
          {dests.map((d) => {
            const st = statusById.get(d.id);
            const isTesting = testingId === d.id;
            const confirming = confirmRemoveId === d.id;
            return (
              <div key={d.id} className="card fwd-card">
                <div className="fwd-card-head">
                  <div className="fwd-card-title">
                    <b>{d.name}</b>
                    <span className={`tag ${d.enabled ? "fwd-on" : ""}`}>
                      {d.enabled ? "Enabled" : "Disabled"}
                    </span>
                    <span className="tag">{transportLabel(d.transport)}</span>
                    <span className="tag">{formatLabel(d.format)}</span>
                  </div>
                  <div className="fwd-card-actions">
                    <button
                      className="btn"
                      onClick={() => sendTest(d)}
                      disabled={isTesting || saving}
                      title="Send a single test event now"
                    >
                      {isTesting ? "Sending…" : "Send test"}
                    </button>
                    <button className="btn" onClick={() => startEdit(d)} disabled={saving}>
                      Edit
                    </button>
                    {confirming ? (
                      <>
                        <button
                          className="btn danger"
                          onClick={() => removeDest(d.id)}
                          disabled={saving}
                        >
                          Confirm remove
                        </button>
                        <button
                          className="btn"
                          onClick={() => setConfirmRemoveId(null)}
                          disabled={saving}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        className="btn danger"
                        onClick={() => setConfirmRemoveId(d.id)}
                        disabled={saving}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                <div className="fwd-meta small muted">
                  <span className="mono">
                    {d.host}:{d.port}
                  </span>
                  <span>Min severity: {d.min_severity}</span>
                  <span>
                    Categories:{" "}
                    {d.categories.length ? d.categories.join(", ") : "none"}
                  </span>
                </div>

                <div className="fwd-stats">
                  <div className="fwd-stat">
                    <span className="small muted">Queued</span>
                    <b>{st?.queued ?? 0}</b>
                  </div>
                  <div className="fwd-stat">
                    <span className="small muted">Sent</span>
                    <b>{st?.sent ?? 0}</b>
                  </div>
                  <div className="fwd-stat">
                    <span className="small muted">Dropped</span>
                    <b>{st?.dropped ?? 0}</b>
                  </div>
                  <div className="fwd-stat fwd-stat-wide">
                    <span className="small muted">Last success</span>
                    <b>{st?.last_ok_at ? showWhen(st.last_ok_at) : "Never"}</b>
                  </div>
                </div>

                {st?.last_error && (
                  <div className="fwd-err small">
                    <b>Last error:</b> {st.last_error}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
