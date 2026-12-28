import { useCallback, useEffect, useState } from "react";
import { api, inHub } from "../api";
import { HELP_LINK_TARGETS, openHelp } from "../guides";
import { qrSvgPath } from "../labels";
import { useWorkshop } from "../workshop";
import { showWhen } from "../time";
import type {
  DestinationView,
  EventToggles,
  NotificationSettings as NotificationSettingsData,
  NotificationView,
  NotifyDestination,
  NotifyDestinationKind,
  PhoneNotifyInfo,
} from "../types";

const DEFAULT_NTFY_SERVER = "https://" + "ntfy" + ".sh";

const EVENT_META: { key: keyof EventToggles; label: string; hint: string }[] = [
  { key: "print_finished", label: "Print finished", hint: "Includes finished photo when available" },
  { key: "print_failed", label: "Print failed", hint: "Urgent priority; can bypass quiet hours" },
  { key: "printer_paused", label: "Printer paused", hint: "Filament runout or manual pause" },
  { key: "camera_alert", label: "Camera alert", hint: "Failure detection snapshot; can bypass quiet hours" },
  { key: "timelapse_ready", label: "Timelapse ready", hint: "Off by default" },
  { key: "dryer_finished", label: "Dryer finished", hint: "Filament dryer cycle completed" },
  { key: "sensor_out_of_range", label: "Sensor out of range", hint: "Humidity above limit or temperature near rating" },
  { key: "printer_offline", label: "Printer offline", hint: "Offline during an active print" },
  { key: "plate_cleared", label: "Plate cleared", hint: "Off by default" },
];

const KIND_LABELS: Record<NotifyDestinationKind, string> = {
  desktop: "This computer",
  ntfy: "ntfy",
  webhook: "Webhook",
  pushover: "Pushover",
};

function defaultEvents(): EventToggles {
  return {
    print_finished: true,
    print_failed: true,
    printer_paused: true,
    camera_alert: true,
    timelapse_ready: false,
    dryer_finished: true,
    sensor_out_of_range: true,
    printer_offline: true,
    plate_cleared: false,
  };
}

function isPublicNtfyServer(server: string | null | undefined): boolean {
  const host = (server ?? "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  return host === "" || host === "ntfy" + ".sh";
}

function ntfyQrUrl(server: string | null | undefined, topic: string | null | undefined): string | null {
  const t = (topic ?? "").trim();
  if (!t) return null;
  const raw = (server ?? "").trim() || DEFAULT_NTFY_SERVER;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return `${withScheme.replace(/\/+$/, "")}/${t}`;
}

function QrBox(props: { value: string; size?: number }) {
  const { d, n } = qrSvgPath(props.value);
  const sz = props.size ?? 180;
  return (
    <svg
      className="notify-qr"
      viewBox={`-2 -2 ${n + 4} ${n + 4}`}
      width={sz}
      height={sz}
      shapeRendering="crispEdges"
      role="img"
      aria-label="ntfy subscription QR code"
    >
      <rect x={-2} y={-2} width={n + 4} height={n + 4} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

/** Device Settings › Notifications (`device`), Hub Settings › Notifications (`hub`), or legacy combined (`all`). */
export default function NotificationSettings(props: { section?: "all" | "device" | "hub" } = {}) {
  const section = props.section ?? "all";
  if (inHub) return <PhoneNotificationSettings />;
  return <DesktopNotificationSettings section={section} />;
}

function PhoneNotificationSettings() {
  const ws = useWorkshop();
  const [info, setInfo] = useState<PhoneNotifyInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    api
      .notificationsPhoneInfo()
      .then(setInfo)
      .catch((e) => setError(String(e).replace(/^Error: /, "")));
  }, []);

  const copyTopic = async (topic: string) => {
    try {
      await navigator.clipboard.writeText(topic);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  if (error) return <div className="notice error" role="alert">{error}</div>;
  if (!info) return <div className="small muted">Loading notification settings…</div>;

  const qrUrl = ntfyQrUrl(info.ntfy_server, info.ntfy_topic);

  return (
    <div className="notify-settings">
      <h2>Phone notifications</h2>
      <div className="small muted" style={{ marginBottom: 8 }}>
        <button type="button" className="linkish" onClick={() => openHelp(ws, HELP_LINK_TARGETS.phoneNotifications.slug)}>How to set this up</button>
      </div>
      {info.ntfy_enabled && qrUrl && info.ntfy_topic ? (
        <div className="card notify-phone-card">
          <div className="notify-phone-grid">
            <QrBox value={qrUrl} size={200} />
            <div className="notify-phone-steps">
              <p>Subscribe to your SpoolBook topic in the <b>ntfy</b> app to get push alerts on this phone.</p>
              <ol className="notify-steps-list">
                <li>Install the <b>ntfy</b> app from the App Store or Google Play.</li>
                <li>Scan this with your <b>phone's camera</b>. It opens the ntfy app and subscribes.</li>
                <li>Tap any printer alert to jump straight to that printer in SpoolBook.</li>
              </ol>
              <div className="notify-topic-box">
                <div className="small muted">Or in the ntfy app, tap <b>+</b>, and enter this topic{!info.is_public_ntfy && info.ntfy_server ? " and server" : ""}:</div>
                <div className="notify-topic-box-row">
                  <code className="notify-topic-code">{info.ntfy_topic}</code>
                  <button type="button" className="btn small" onClick={() => void copyTopic(info.ntfy_topic!)}>
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
              </div>
              {!info.is_public_ntfy && info.ntfy_server && (
                <div className="notify-kv small">
                  <span className="muted">Server:</span> <code>{info.ntfy_server}</code>
                </div>
              )}
              {info.ntfy_subscribe_url && (
                <div className="notify-actions">
                  <a className="btn primary" href={info.ntfy_subscribe_url}>Open in ntfy</a>
                </div>
              )}
              {info.is_public_ntfy && (
                <div className="small muted notify-warn">
                  Using the public ntfy server. Anyone who knows this topic name can read alerts; keep it private or switch to a self-hosted server on the desktop app.
                </div>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="card">
          <p className="small muted">
            Phone push notifications are not turned on yet. Open <b>Hub Settings › Notifications</b> in the SpoolBook desktop app on your Hub computer and enable an <b>ntfy</b> destination. The subscription QR code will appear right here.
          </p>
        </div>
      )}

      {info.configured_hosts.length > 0 && (
        <>
          <h2>Outbound hosts</h2>
          <ul className="notify-host-list">
            {info.configured_hosts.map((h) => (
              <li key={`${h.destination_id}-${h.host}`}>
                <b>{h.destination_name}</b> ({KIND_LABELS[h.kind]}): <code>{h.host}</code>
                {h.is_lan_http && <span className="tag">LAN HTTP</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function DesktopNotificationSettings(props: { section: "all" | "device" | "hub" }) {
  const { section } = props;
  const ws = useWorkshop();
  const [view, setView] = useState<NotificationView | null>(null);
  const [draft, setDraft] = useState<NotificationSettingsData | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});
  const [qrOpen, setQrOpen] = useState<Record<string, boolean>>({});
  const [copiedDestId, setCopiedDestId] = useState<string | null>(null);

  const copyDestTopic = async (destId: string, topic: string) => {
    if (!topic) return;
    try {
      await navigator.clipboard.writeText(topic);
      setCopiedDestId(destId);
      window.setTimeout(() => setCopiedDestId((prev) => (prev === destId ? null : prev)), 2000);
    } catch {
      /* clipboard unavailable */
    }
  };

  const load = useCallback(async () => {
    setError(null);
    try {
      const v = await api.notificationsGet();
      setView(v);
      setDraft(v.settings);
      setDirty(false);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const updateDraft = (fn: (prev: NotificationSettingsData) => NotificationSettingsData) => {
    setDraft((prev) => (prev ? fn(prev) : prev));
    setDirty(true);
    setSavedMsg(null);
  };

  const save = async (next?: NotificationSettingsData) => {
    const toSave = next ?? draft;
    if (!toSave) return;
    setSaving(true);
    setError(null);
    setSavedMsg(null);
    try {
      const v = await api.notificationsSave(toSave);
      setView(v);
      setDraft(v.settings);
      setDirty(false);
      setSavedMsg("Notification settings saved.");
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setSaving(false);
    }
  };

  const addDestination = async (kind: NotifyDestinationKind) => {
    if (!draft) return;
    const id = `${kind}-${Date.now().toString(36)}`;
    let dest: NotifyDestination;
    if (kind === "desktop") {
      dest = { id: "desktop", name: "This computer", kind: "desktop", enabled: false, events: defaultEvents() };
    } else if (kind === "ntfy") {
      let topic = "";
      try {
        topic = await api.notificationsGenerateTopic();
      } catch {
        topic = `spoolbook-${Math.random().toString(36).slice(2, 12)}${Math.random().toString(36).slice(2, 12)}`;
      }
      dest = {
        id,
        name: "Phone (ntfy)",
        kind: "ntfy",
        enabled: false,
        events: defaultEvents(),
        ntfy_server: DEFAULT_NTFY_SERVER,
        ntfy_topic: topic,
        include_pictures: false,
      };
      setQrOpen((q) => ({ ...q, [id]: true }));
    } else if (kind === "webhook") {
      dest = {
        id,
        name: "Webhook",
        kind: "webhook",
        enabled: false,
        events: defaultEvents(),
        webhook_url: "",
        include_pictures: true,
      };
    } else {
      dest = {
        id,
        name: "Pushover",
        kind: "pushover",
        enabled: false,
        events: defaultEvents(),
      };
    }
    const next = { ...draft, destinations: [...draft.destinations, dest] };
    setDraft(next);
    setDirty(true);
    await save(next);
  };

  const removeDestination = async (id: string) => {
    if (!draft) return;
    const next = { ...draft, destinations: draft.destinations.filter((d) => d.id !== id) };
    setDraft(next);
    await save(next);
  };

  const updateDest = (id: string, patch: Partial<NotifyDestination>) => {
    updateDraft((prev) => ({
      ...prev,
      destinations: prev.destinations.map((d) => (d.id === id ? { ...d, ...patch } : d)),
    }));
  };

  const toggleEvent = (id: string, key: keyof EventToggles, checked: boolean) => {
    updateDraft((prev) => ({
      ...prev,
      destinations: prev.destinations.map((d) =>
        d.id === id ? { ...d, events: { ...d.events, [key]: checked } } : d,
      ),
    }));
  };

  const regenerateTopic = async (id: string) => {
    try {
      const topic = await api.notificationsGenerateTopic();
      updateDest(id, { ntfy_topic: topic });
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };

  const saveSecret = async (
    destId: string,
    key: "ntfy_token" | "webhook_secret" | "pushover_user" | "pushover_token",
  ) => {
    const fieldKey = `${destId}:${key}`;
    const value = (secretInputs[fieldKey] ?? "").trim();
    if (!value) return;
    setError(null);
    try {
      const v = await api.notificationsSetSecret(destId, key, value);
      setView(v);
      setSecretInputs((prev) => ({ ...prev, [fieldKey]: "" }));
      setSavedMsg("Saved secret in this computer's keychain.");
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };

  const clearSecret = async (
    destId: string,
    key: "ntfy_token" | "webhook_secret" | "pushover_user" | "pushover_token",
  ) => {
    setError(null);
    try {
      const v = await api.notificationsClearSecret(destId, key);
      setView(v);
      setSavedMsg("Removed secret from keychain.");
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };

  const sendTest = async (destId: string) => {
    if (dirty) await save();
    setTestingId(destId);
    setError(null);
    try {
      const res = await api.notificationsTest(destId);
      const v = await api.notificationsGet();
      setView(v);
      setDraft(v.settings);
      setDirty(false);
      if (!res.ok && res.error) setError(res.error);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setTestingId(null);
    }
  };

  if (!draft || !view) {
    return error ? <div className="notice error" role="alert">{error}</div> : <div className="small muted">Loading notification settings…</div>;
  }

  const destViewById = new Map<string, DestinationView>(view.destinations.map((d) => [d.id, d]));
  const hasDesktop = draft.destinations.some((d) => d.kind === "desktop");
  const showDevice = section === "all" || section === "device";
  const showHub = section === "all" || section === "hub";
  const visibleDestinations =
    section === "device" ? draft.destinations.filter((d) => d.kind === "desktop") : draft.destinations;

  return (
    <div className="notify-settings">
      {error && <div className="notice error" role="alert">{error}</div>}
      {savedMsg && <div className="notice ok" role="status">{savedMsg}</div>}

      <div className="card notify-owner-banner">
        <div>
          <b>
            {section === "device"
              ? "Notifications on this computer"
              : view.is_sender_owner
                ? "This computer sends notifications"
                : "Another Hub computer sends notifications"}
          </b>
          <div className="small muted">
            {section === "device" ? (
              <>
                Native alerts on this computer. Shared events, quiet hours, webhooks, Pushover, and ntfy live in{" "}
                <b>Hub Settings › Notifications</b>.
              </>
            ) : view.is_sender_owner ? (
              "Only one computer sends each alert, and every delivery is logged in Lore › Alerts › Deliveries."
            ) : (
              "The computer running the Hub owns background delivery so you don't get duplicates. Changes saved here sync through the library."
            )}{" "}
            <button type="button" className="linkish" onClick={() => openHelp(ws, HELP_LINK_TARGETS.phoneNotifications.slug)}>How to set this up</button>
          </div>
        </div>
        <button type="button" className="btn primary" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "Saving…" : dirty ? "Save changes" : "Saved"}
        </button>
      </div>

      {showDevice && section === "device" && !hasDesktop && (
        <div className="card">
          <p className="small muted" style={{ marginTop: 0 }}>
            Native alerts on this computer are not set up yet.
          </p>
          <button type="button" className="btn primary" onClick={() => void addDestination("desktop")}>
            Turn on alerts on this computer
          </button>
        </div>
      )}

      {showHub && (
        <>
      <h2>Privacy and schedule</h2>
      <div className="card notify-general-card">
        <label className="check">
          <input
            type="checkbox"
            checked={draft.include_file_names}
            onChange={(e) => updateDraft((p) => ({ ...p, include_file_names: e.target.checked }))}
          />
          <span>
            <b>Include file names in alerts</b>
            <span className="small muted"> — IP addresses, access codes, serial numbers, and folder paths are always stripped.</span>
          </span>
        </label>

        <div className="notify-inline-row">
          <label className="notify-field-inline">
            <span>Printer offline alert after</span>
            <input
              type="number"
              min={1}
              max={120}
              value={draft.offline_minutes}
              onChange={(e) => updateDraft((p) => ({ ...p, offline_minutes: Math.max(1, Number(e.target.value) || 5) }))}
              style={{ width: 72 }}
            />
            <span className="small muted">minutes while printing</span>
          </label>
        </div>

        <div className="notify-quiet">
          <label className="check">
            <input
              type="checkbox"
              checked={draft.quiet_hours.enabled}
              onChange={(e) =>
                updateDraft((p) => ({ ...p, quiet_hours: { ...p.quiet_hours, enabled: e.target.checked } }))
              }
            />
            <b>Quiet hours</b>
          </label>
          {draft.quiet_hours.enabled && (
            <div className="notify-quiet-fields">
              <label>
                <span className="small muted">From</span>
                <input
                  type="time"
                  value={draft.quiet_hours.start}
                  onChange={(e) =>
                    updateDraft((p) => ({ ...p, quiet_hours: { ...p.quiet_hours, start: e.target.value } }))
                  }
                />
              </label>
              <label>
                <span className="small muted">To</span>
                <input
                  type="time"
                  value={draft.quiet_hours.end}
                  onChange={(e) =>
                    updateDraft((p) => ({ ...p, quiet_hours: { ...p.quiet_hours, end: e.target.value } }))
                  }
                />
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.quiet_hours.allow_urgent}
                  onChange={(e) =>
                    updateDraft((p) => ({ ...p, quiet_hours: { ...p.quiet_hours, allow_urgent: e.target.checked } }))
                  }
                />
                <span>Let print failures and camera alerts through</span>
              </label>
            </div>
          )}
        </div>
      </div>

        </>
      )}

      {showHub && (
      <div className="notify-section-head">
        <h2>Destinations</h2>
        <div className="notify-add-bar">
          {!hasDesktop && (
            <button type="button" className="btn small" onClick={() => void addDestination("desktop")}>+ This computer</button>
          )}
          <button type="button" className="btn small" onClick={() => void addDestination("ntfy")}>+ ntfy</button>
          <button type="button" className="btn small" onClick={() => void addDestination("webhook")}>+ Webhook</button>
          <button type="button" className="btn small" onClick={() => void addDestination("pushover")}>+ Pushover</button>
        </div>
      </div>
      )}

      <div className="notify-dest-list">
        {visibleDestinations.map((dest) => {
          const dv = destViewById.get(dest.id);
          const secrets = dv?.secrets ?? { ntfy_token: false, webhook_secret: false, pushover_user: false, pushover_token: false };
          const serverVal = dest.ntfy_server ?? DEFAULT_NTFY_SERVER;
          const isPublic = isPublicNtfyServer(serverVal);
          const effectivePics = dest.include_pictures ?? (dest.kind === "ntfy" ? !isPublic : true);
          const qrUrl = dest.kind === "ntfy" ? ntfyQrUrl(serverVal, dest.ntfy_topic) : null;
          const isLanHttp =
            (dest.kind === "ntfy" && serverVal.startsWith("http://")) ||
            (dest.kind === "webhook" && (dest.webhook_url ?? "").startsWith("http://"));

          return (
            <div key={dest.id} className="card notify-dest-card">
              <div className="notify-dest-head">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={dest.enabled}
                    onChange={(e) => updateDest(dest.id, { enabled: e.target.checked })}
                  />
                  <span className="tag">{KIND_LABELS[dest.kind]}</span>
                </label>
                <input
                  type="text"
                  className="notify-name-input"
                  value={dest.name}
                  onChange={(e) => updateDest(dest.id, { name: e.target.value })}
                  aria-label="Destination name"
                />
                <span style={{ flex: 1 }} />
                <button
                  type="button"
                  className="btn small"
                  disabled={testingId === dest.id}
                  onClick={() => void sendTest(dest.id)}
                >
                  {testingId === dest.id ? "Sending…" : "Send test"}
                </button>
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => void removeDestination(dest.id)}
                  aria-label={`Remove ${dest.name}`}
                >
                  Remove
                </button>
              </div>

              {dest.last_result && (
                <div className={`small notify-last-result ${dest.last_result.ok ? "ok" : "err"}`}>
                  {dest.last_result.ok
                    ? `Last sent OK${dest.last_result.http_status ? ` (HTTP ${dest.last_result.http_status})` : ""} · ${showWhen(dest.last_result.at)}`
                    : `Last failed${dest.last_result.http_status ? ` (HTTP ${dest.last_result.http_status})` : ""}: ${dest.last_result.error ?? "Unknown error"} · ${showWhen(dest.last_result.at)}`}
                </div>
              )}

              {dest.kind === "desktop" && (
                <div className="small muted">
                  Shows native alerts on this computer. SpoolBook never triggers an OS notification permission prompt until you enable this or click Send test.
                </div>
              )}

              {dest.kind === "ntfy" && (
                <div className="notify-dest-fields">
                  <label className="notify-field">
                    <span className="small muted">Server URL</span>
                    <input
                      type="url"
                      value={dest.ntfy_server ?? DEFAULT_NTFY_SERVER}
                      onChange={(e) => updateDest(dest.id, { ntfy_server: e.target.value })}
                      placeholder={DEFAULT_NTFY_SERVER}
                    />
                  </label>
                  <label className="notify-field">
                    <span className="small muted">Topic</span>
                    <div className="notify-topic-row">
                      <input
                        type="text"
                        value={dest.ntfy_topic ?? ""}
                        onChange={(e) => updateDest(dest.id, { ntfy_topic: e.target.value })}
                      />
                      <button type="button" className="btn small" onClick={() => void regenerateTopic(dest.id)}>
                        New random
                      </button>
                    </div>
                  </label>
                  {isPublic && (
                    <div className="small notify-warn">
                      Public ntfy server: anyone who guesses this topic name can read alerts. Keep the generated topic private, and pictures stay off by default.
                    </div>
                  )}
                  {isLanHttp && (
                    <div className="small notify-warn">
                      Unencrypted HTTP is only allowed for private/LAN servers. Use HTTPS for any server outside your home network.
                    </div>
                  )}
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={effectivePics}
                      onChange={(e) => updateDest(dest.id, { include_pictures: e.target.checked })}
                    />
                    <span>Attach snapshots (downscaled JPEG, off by default on public ntfy)</span>
                  </label>
                  <SecretField
                    label="Bearer token (optional, keychain only)"
                    saved={secrets.ntfy_token}
                    value={secretInputs[`${dest.id}:ntfy_token`] ?? ""}
                    onChange={(val) => setSecretInputs((p) => ({ ...p, [`${dest.id}:ntfy_token`]: val }))}
                    onSave={() => void saveSecret(dest.id, "ntfy_token")}
                    onClear={() => void clearSecret(dest.id, "ntfy_token")}
                  />
                  {qrUrl && (
                    <div className="notify-qr-wrap">
                      <button
                        type="button"
                        className="linkish small"
                        onClick={() => setQrOpen((q) => ({ ...q, [dest.id]: !q[dest.id] }))}
                      >
                        {qrOpen[dest.id] ? "Hide phone QR code" : "Show phone QR code"}
                      </button>
                      {qrOpen[dest.id] && (
                        <div className="notify-qr-panel">
                          <QrBox value={qrUrl} size={168} />
                          <div className="notify-qr-info">
                            <div className="small">
                              Scan this with your <b>phone's camera</b>. It opens the ntfy app and subscribes.
                            </div>
                            <div className="notify-topic-box">
                              <div className="small muted">Or in the ntfy app, tap <b>+</b>, and enter this topic{!isPublic ? " and server" : ""}:</div>
                              <div className="notify-topic-box-row">
                                <code className="notify-topic-code">{dest.ntfy_topic?.trim()}</code>
                                <button
                                  type="button"
                                  className="btn small"
                                  onClick={() => void copyDestTopic(dest.id, dest.ntfy_topic?.trim() ?? "")}
                                >
                                  {copiedDestId === dest.id ? "Copied" : "Copy"}
                                </button>
                              </div>
                            </div>
                            {!isPublic && (
                              <div className="notify-kv small">
                                <span className="muted">Server:</span> <code>{serverVal.trim()}</code>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {dest.kind === "webhook" && (
                <div className="notify-dest-fields">
                  <label className="notify-field">
                    <span className="small muted">Webhook URL (HTTPS, or private LAN HTTP)</span>
                    <input
                      type="url"
                      value={dest.webhook_url ?? ""}
                      onChange={(e) => updateDest(dest.id, { webhook_url: e.target.value })}
                      placeholder="https://hooks.example.internal/spoolbook"
                    />
                  </label>
                  {isLanHttp && (
                    <div className="small notify-warn">
                      Unencrypted HTTP is only allowed on private/LAN hosts.
                    </div>
                  )}
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={dest.include_pictures ?? true}
                      onChange={(e) => updateDest(dest.id, { include_pictures: e.target.checked })}
                    />
                    <span>Include short-lived Hub snapshot link (never sends raw image bytes)</span>
                  </label>
                  <SecretField
                    label="HMAC signing secret (optional, X-SpoolBook-Signature, keychain only)"
                    saved={secrets.webhook_secret}
                    value={secretInputs[`${dest.id}:webhook_secret`] ?? ""}
                    onChange={(val) => setSecretInputs((p) => ({ ...p, [`${dest.id}:webhook_secret`]: val }))}
                    onSave={() => void saveSecret(dest.id, "webhook_secret")}
                    onClear={() => void clearSecret(dest.id, "webhook_secret")}
                  />
                </div>
              )}

              {dest.kind === "pushover" && (
                <div className="notify-dest-fields">
                  <SecretField
                    label="User key (keychain only)"
                    saved={secrets.pushover_user}
                    value={secretInputs[`${dest.id}:pushover_user`] ?? ""}
                    onChange={(val) => setSecretInputs((p) => ({ ...p, [`${dest.id}:pushover_user`]: val }))}
                    onSave={() => void saveSecret(dest.id, "pushover_user")}
                    onClear={() => void clearSecret(dest.id, "pushover_user")}
                  />
                  <SecretField
                    label="Application token (keychain only)"
                    saved={secrets.pushover_token}
                    value={secretInputs[`${dest.id}:pushover_token`] ?? ""}
                    onChange={(val) => setSecretInputs((p) => ({ ...p, [`${dest.id}:pushover_token`]: val }))}
                    onSave={() => void saveSecret(dest.id, "pushover_token")}
                    onClear={() => void clearSecret(dest.id, "pushover_token")}
                  />
                </div>
              )}

              <details className="notify-events-details">
                <summary className="small">
                  Events ({EVENT_META.filter((m) => dest.events[m.key]).length} of {EVENT_META.length} enabled)
                </summary>
                <div className="notify-events-grid">
                  {EVENT_META.map((m) => (
                    <label key={m.key} className="check notify-event-item" title={m.hint}>
                      <input
                        type="checkbox"
                        checked={dest.events[m.key]}
                        onChange={(e) => toggleEvent(dest.id, m.key, e.target.checked)}
                      />
                      <span>{m.label}</span>
                    </label>
                  ))}
                </div>
              </details>
            </div>
          );
        })}
      </div>

      {showHub && (
        <>
      <h2>Outbound hosts</h2>
      <div className="card">
        {view.configured_hosts.length === 0 ? (
          <div className="small muted">
            No outbound notification hosts are enabled. SpoolBook makes zero outbound notification requests unless you enable a destination above.
          </div>
        ) : (
          <ul className="notify-host-list">
            {view.configured_hosts.map((h) => (
              <li key={`${h.destination_id}-${h.host}`}>
                <b>{h.destination_name}</b> ({KIND_LABELS[h.kind]}): <code>{h.host}</code>
                {h.is_lan_http && <span className="tag">LAN HTTP</span>}
              </li>
            ))}
          </ul>
        )}
        <div className="small muted" style={{ marginTop: 8 }}>
          Secrets are stored only in this computer's OS keychain, never in the library folder. Each destination is rate-limited to 30 alerts per hour, and repeated alerts are deduplicated automatically.
        </div>
      </div>
        </>
      )}
    </div>
  );
}

function SecretField(props: {
  label: string;
  saved: boolean;
  value: string;
  onChange: (v: string) => void;
  onSave: () => void;
  onClear: () => void;
}) {
  return (
    <div className="notify-secret-field">
      <div className="notify-secret-head">
        <span className="small muted">{props.label}</span>
        {props.saved && <span className="tag">Saved in keychain</span>}
      </div>
      <div className="notify-topic-row">
        <input
          type="password"
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder={props.saved ? "Enter new value to replace" : "Paste secret"}
          autoComplete="off"
        />
        <button type="button" className="btn small" disabled={!props.value.trim()} onClick={props.onSave}>
          Save
        </button>
        {props.saved && (
          <button type="button" className="btn small ghost" onClick={props.onClear}>
            Clear
          </button>
        )}
      </div>
    </div>
  );
}
