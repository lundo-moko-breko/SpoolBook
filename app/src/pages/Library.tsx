import { useCallback, useEffect, useState } from "react";
import { api, inDemo, inHub, isPreview, onComputer, type ReconcileStats } from "../api";
import { DOCK_QUERY } from "../dock";
import {
  canShowDesktopHubConnect,
  hubModeDetailsCopy,
  libraryModeCopy,
  type HubLink,
} from "../hubLink.pure";
import {
  canShowMoveLibrary,
  cloudHubNoticeCopy,
  normalizeCloudName,
  readCloudHubNoticeDismissed,
  shouldShowCloudHubNotice,
  writeCloudHubNoticeDismissed,
} from "../libraryPlace.pure";
import { HubConnectPanel, HubDisconnectModal } from "../components/HubConnect";
import { LevelMoverSection } from "../components/LevelChooser";
import { MoveLibraryModal } from "../components/MoveLibraryModal";
import PageHelpLink from "../components/PageHelpLink";
import { HELP_LINK_TARGETS } from "../helpTargets";
import type { StashSettings, Status } from "../types";
import { LAYER_LABEL, OPEN_DATA } from "../util";
import { useWorkshop } from "../workshop";
import { labelAddress, saveLabelSettings } from "../labels";
import { CURRENCIES } from "../ledger";
import { formatLibraryFolderError } from "../homeMonitor.pure";
import { showWhen } from "../time";

/** Library Settings, split into Hub Settings › Library, Device Settings › Hub connection, and credits/about helpers. */
export default function LibraryTab(props: {
  section?: "all" | "hub" | "connect" | "credits" | "device-id";
  onChanged: (s: Status, opts?: { openedExisting?: boolean }) => Promise<void>;
  hubLink?: HubLink | null;
  onHubLinkChanged?: (link: HubLink) => Promise<void>;
  onOpenWizard?: () => void;
}) {
  const { onChanged, hubLink, onHubLinkChanged, onOpenWizard } = props;
  const section = props.section ?? "all";
  const showConnect = section === "all" || section === "connect";
  const showHub = section === "all" || section === "hub";
  const showCredits = section === "all" || section === "credits";
  const showDeviceId = section === "all" || section === "device-id";
  const ws = useWorkshop();
  const { status, loaded } = ws;
  const isPhone = typeof matchMedia !== "undefined" && matchMedia(DOCK_QUERY).matches;
  const desktopConnect = canShowDesktopHubConnect({ inHub, inDemo, isPhone });

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [rescanStats, setRescanStats] = useState<ReconcileStats | null>(null);
  const [joined, setJoined] = useState<string | null>(null);

  const [connectOpen, setConnectOpen] = useState(false);
  const [checkingHub, setCheckingHub] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnectBusy, setDisconnectBusy] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);
  const [hubOn, setHubOn] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [cloudNoticeDismissed, setCloudNoticeDismissed] = useState(() =>
    readCloudHubNoticeDismissed(typeof localStorage !== "undefined" ? localStorage : null),
  );

  const rescan = async () => {
    setError(null);
    setRescanning(true);
    try {
      const stats = await api.rescanLibrary();
      setRescanStats(stats);
      await ws.reload();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setRescanning(false);
    }
  };

  const choose = async (mode: "existing" | "new" = "existing") => {
    setError(null);
    setJoined(null);
    const path = await api.pickFolder();
    if (!path) return;
    setBusy(true);
    try {
      const next = await api.setLibrary(path);
      await onChanged(next, { openedExisting: mode === "existing" });
      if (mode === "existing" && next.library) {
        const [printers, stash] = await Promise.all([
          api.listRecords("companion").then((r) => r.records.length).catch(() => 0),
          api.listRecords("stash_filament").then((r) => r.records.length).catch(() => 0),
        ]);
        setJoined(`Joined ${next.library.name} (${printers} printer${printers === 1 ? "" : "s"}, ${stash} filament${stash === 1 ? "" : "s"}).`);
      }
    } catch (e) {
      setError(formatLibraryFolderError(String(e), path));
    } finally {
      setBusy(false);
    }
  };

  const tryAgain = async () => {
    setError(null);
    setBusy(true);
    try {
      await onChanged(await api.status());
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const checkHubAgain = async () => {
    setError(null);
    setCheckingHub(true);
    try {
      const next = await api.hubLinkStatus();
      await onHubLinkChanged?.(next);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setCheckingHub(false);
    }
  };

  const disconnectHub = async () => {
    setDisconnectBusy(true);
    setDisconnectError(null);
    try {
      const next = await api.hubLinkDisconnect();
      setDisconnectOpen(false);
      setConnectOpen(false);
      await onHubLinkChanged?.(next);
    } catch (e) {
      setDisconnectError(String(e).replace(/^Error: /, ""));
    } finally {
      setDisconnectBusy(false);
    }
  };

  const counts = { core: 0, catalog: 0, community: 0, guild: 0, personal: 0 };
  for (const r of loaded?.reagents ?? []) for (const l of new Set(r.hits.map((h) => h.layer))) counts[l]++;

  const modeInfo = libraryModeCopy(hubLink, !!status?.library);
  const inDesktopHubMode = desktopConnect && hubLink?.mode === "hub";
  const hubDetails = inDesktopHubMode && hubLink ? hubModeDetailsCopy(hubLink, showWhen) : null;

  const libraryCloud = normalizeCloudName(status?.library?.cloud);
  const hasLibrary = !!status?.library;
  const showMoveBtn = canShowMoveLibrary({
    onComputer,
    inHub,
    inDemo,
    joined: inDesktopHubMode,
    hasLibrary,
  });
  useEffect(() => {
    if (!showHub || inHub || inDemo || isPhone || inDesktopHubMode || !hasLibrary) {
      setHubOn(false);
      return;
    }
    let active = true;
    api.hubStatus()
      .then((s) => {
        if (active) setHubOn(!!(s.enabled || s.running));
      })
      .catch(() => {
        if (active) setHubOn(false);
      });
    return () => {
      active = false;
    };
  }, [showHub, inDesktopHubMode, isPhone, hasLibrary]);

  const reloadAfterMove = useCallback(async () => {
    const next = await api.status();
    await onChanged(next);
  }, [onChanged]);

  const showCloudNotice = shouldShowCloudHubNotice({
    hubOn,
    cloud: libraryCloud,
    joined: inDesktopHubMode,
    inHub,
    inDemo,
    isPhone,
    dismissed: cloudNoticeDismissed,
  });
  const cloudNotice = showCloudNotice && libraryCloud ? cloudHubNoticeCopy(libraryCloud) : null;

  return (
    <>
      <div>
        {joined && <div className="notice">{joined}</div>}
        {status?.library_error && (
          <div className="notice error" role="alert">
            <strong>SpoolBook can't reach your library folder</strong>
            <div style={{ marginTop: 4 }}>{status.library_error}</div>
            <div className="small" style={{ marginTop: 4 }}>Your library is still set up on this computer. SpoolBook opens it by itself when the folder is back.</div>
            <div className="actions" style={{ marginTop: 8 }}>
              <button type="button" className="btn" disabled={busy} onClick={tryAgain}>{busy ? "Checking…" : "Try again"}</button>
              {showHub && desktopConnect && (
                <button type="button" className="btn" onClick={() => ws.go("settings", "hub-connection")}>Connect to a Hub instead</button>
              )}
            </div>
          </div>
        )}

        {showConnect && desktopConnect && (
          <div className="lib-mode-bar">
            <div className="lib-mode-main">
              <span className={`scope-badge ${modeInfo.mode === "hub" ? "library" : ""}`}>{modeInfo.badge}</span>
              <span className="small muted">{modeInfo.summary}</span>
            </div>
            {onOpenWizard && (
              <button type="button" className="btn small" onClick={onOpenWizard}>
                Open setup wizard…
              </button>
            )}
          </div>
        )}

        {showConnect && inDesktopHubMode && hubLink && hubDetails ? (
          <div className="hub-mode-card">
            <div className="hub-mode-head">
              <div>
                <div className="small muted">{hubDetails.libraryLabel}</div>
                <strong style={{ fontSize: 16 }}>{hubDetails.libraryName}</strong>
              </div>
              <span className={`hub-state-pill is-${hubDetails.statusTone}`}>{hubDetails.statusLabel}</span>
            </div>

            <div className="hub-mode-meta">
              {hubDetails.hubName && (
                <div className="hub-meta-row">
                  <span className="small muted">{hubDetails.hubNameLabel}</span>
                  <span>{hubDetails.hubName}</span>
                </div>
              )}
              <div className="hub-meta-row">
                <span className="small muted">{hubDetails.addressLabel}</span>
                <span className="path">{hubDetails.address}</span>
              </div>
              {hubLink.library_folder && (
                <div className="hub-meta-row">
                  <span className="small muted">Direct library folder</span>
                  <span className="path">{hubLink.library_folder}</span>
                </div>
              )}
              {hubLink.vault_folder && (
                <div className="hub-meta-row">
                  <span className="small muted">Direct Vault folder</span>
                  <span className="path">{hubLink.vault_folder}</span>
                </div>
              )}
              {hubLink.cache_folder && (
                <div className="hub-meta-row">
                  <span className="small muted">Working copies</span>
                  <span className="path">{hubLink.cache_folder}</span>
                </div>
              )}
            </div>

            <div className="actions" style={{ marginTop: 12, marginBottom: 6 }}>
              {hubLink.state === "not_paired" ? (
                <button type="button" className="btn primary" onClick={() => setConnectOpen((v) => !v)}>
                  {hubDetails.pairAgainBtn}
                </button>
              ) : (
                <button type="button" className="btn" disabled={checkingHub} onClick={checkHubAgain}>
                  {checkingHub ? hubDetails.retryingBtn : hubDetails.retryBtn}
                </button>
              )}
              <button type="button" className="btn danger" onClick={() => { setDisconnectError(null); setDisconnectOpen(true); }}>
                {hubDetails.disconnectBtn}
              </button>
            </div>
            <div className="small muted">{hubDetails.keptFolderHint}</div>

            {connectOpen && (
              <div style={{ marginTop: 12 }}>
                <HubConnectPanel
                  defaultNameHint={status?.device_id}
                  onConnected={async (next) => {
                    setConnectOpen(false);
                    await onHubLinkChanged?.(next);
                  }}
                  onCancel={() => setConnectOpen(false)}
                />
              </div>
            )}
          </div>
        ) : showConnect && !inDesktopHubMode && desktopConnect && (
          <div className="card" style={{ marginTop: 12 }}>
            <div className="actions" style={{ marginTop: 0, marginBottom: 6 }}>
              <button type="button" className="btn" disabled={busy} onClick={() => setConnectOpen((v) => !v)}>
                {modeInfo.switchToHubBtn || "Connect to a Hub…"}
              </button>
            </div>
            <div className="small muted">
              {modeInfo.switchToHubHint || "Use a library hosted by SpoolBook Hub on another computer."}
            </div>
            {connectOpen && (
              <div style={{ marginTop: 12 }}>
                <HubConnectPanel
                  defaultNameHint={status?.device_id}
                  onConnected={async (next) => {
                    setConnectOpen(false);
                    await onHubLinkChanged?.(next);
                  }}
                  onCancel={() => setConnectOpen(false)}
                />
              </div>
            )}
          </div>
        )}

        {showHub && !inDesktopHubMode && status?.library ? (
          <>
            <LibraryName onChanged={onChanged} />
            <div className="field" style={{ marginTop: 12 }}>
              Folder
              <span className="path">{status.library.path}</span>
              <span className="from">Where the files live. Every computer that points here shares this library.</span>
            </div>
            {inDemo ? (
              <p className="muted small" style={{ marginTop: 12 }}>Switching folders and rescanning are not in the demo.</p>
            ) : (
              <div className="actions" style={{ marginTop: 12 }}>
                <button className="btn" disabled={busy} onClick={() => choose("existing")}>Switch folder…</button>
                {showMoveBtn && (
                  <button type="button" className="btn" disabled={busy} onClick={() => setMoveOpen(true)}>
                    Move library…
                  </button>
                )}
                <button className="btn" disabled={busy || rescanning || isPreview} onClick={rescan}>
                  {rescanning ? "Rescanning…" : "Rescan library"}
                </button>
                {section === "all" && desktopConnect && modeInfo.switchToHubBtn && (
                  <button type="button" className="btn" disabled={busy} onClick={() => setConnectOpen((v) => !v)}>
                    {modeInfo.switchToHubBtn}
                  </button>
                )}
              </div>
            )}
            {section === "all" && desktopConnect && modeInfo.switchToHubHint && !connectOpen && (
              <div className="small muted" style={{ marginTop: -10, marginBottom: 12 }}>{modeInfo.switchToHubHint}</div>
            )}
            {section === "all" && desktopConnect && connectOpen && (
              <div style={{ marginBottom: 14 }}>
                <HubConnectPanel
                  defaultNameHint={status?.device_id}
                  onConnected={async (next) => {
                    setConnectOpen(false);
                    await onHubLinkChanged?.(next);
                  }}
                  onCancel={() => setConnectOpen(false)}
                />
              </div>
            )}
            {rescanStats && (
              <div className="small muted" style={{ marginTop: 8 }}>
                Scanned {rescanStats.listed.toLocaleString()} {rescanStats.listed === 1 ? "file" : "files"} · {rescanStats.reread.toLocaleString()} updated · {rescanStats.removed.toLocaleString()} removed · {rescanStats.problems.toLocaleString()} {rescanStats.problems === 1 ? "problem" : "problems"} · {rescanStats.ms} ms
              </div>
            )}
            {cloudNotice && (
              <div className="cloud-hub-notice" role="note">
                <strong>{cloudNotice.heading}</strong>
                <p className="small muted">{cloudNotice.body}</p>
                <div className="actions">
                  {showMoveBtn && (
                    <button type="button" className="btn primary" onClick={() => setMoveOpen(true)}>
                      {cloudNotice.moveBtn}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      writeCloudHubNoticeDismissed(typeof localStorage !== "undefined" ? localStorage : null, true);
                      setCloudNoticeDismissed(true);
                    }}
                  >
                    {cloudNotice.dismissBtn}
                  </button>
                  <PageHelpLink
                    slug={HELP_LINK_TARGETS.cloudOrHub.slug}
                    heading={HELP_LINK_TARGETS.cloudOrHub.heading}
                    label="Cloud folder or Hub?"
                  />
                </div>
              </div>
            )}
          </>
        ) : showHub && !inDesktopHubMode ? (
          <>
            {!status?.library_error && <p>
              SpoolBook keeps <strong>your</strong> filaments, printers and calibration in a folder you choose. For one
              or two computers without a Hub, a folder in iCloud Drive, OneDrive, Google Drive or Dropbox syncs on its
              own. If you plan to turn on the Hub for phones or other computers, put the folder on this computer or on a
              NAS instead.{" "}
              <PageHelpLink
                slug={HELP_LINK_TARGETS.cloudOrHub.slug}
                heading={HELP_LINK_TARGETS.cloudOrHub.heading}
                label="Cloud folder or Hub?"
              />
            </p>}
            <div className="actions" style={{ flexDirection: "column", alignItems: "flex-start", gap: 10 }}>
              <div>
                <button className="btn primary" disabled={busy || isPreview} onClick={() => choose("existing")}>{status?.library_error ? "Choose the folder again…" : "Use my existing library…"}</button>
                <div className="small muted" style={{ marginTop: 4 }}>The SpoolBook_Library folder on your NAS or cloud drive, the same one your other computers use.</div>
              </div>
              {/* Not while the folder is only away: a new, empty library is never what's wanted then. */}
              {!status?.library_error && <div>
                <button className="btn" disabled={busy || isPreview} onClick={() => choose("new")}>Start a new library…</button>
                <div className="small muted" style={{ marginTop: 4 }}>An empty folder.</div>
              </div>}
              {section === "all" && desktopConnect && (
                <div>
                  <button type="button" className="btn" disabled={busy} onClick={() => setConnectOpen((v) => !v)}>
                    Connect to a Hub…
                  </button>
                  <div className="small muted" style={{ marginTop: 4 }}>Use a library hosted by SpoolBook Hub on another computer.</div>
                </div>
              )}
            </div>
            {section === "all" && desktopConnect && connectOpen && (
              <div style={{ marginBottom: 14 }}>
                <HubConnectPanel
                  defaultNameHint={status?.device_id}
                  onConnected={async (next) => {
                    setConnectOpen(false);
                    await onHubLinkChanged?.(next);
                  }}
                  onCancel={() => setConnectOpen(false)}
                />
              </div>
            )}
            {isPreview && <div className="notice">Folder picking works in the desktop app (npm run tauri dev).</div>}
          </>
        ) : null}
        {error && <div className="notice error">{error}</div>}

        {showHub && status?.library && <InventoryChoice />}

        {showHub && (
          <>
            <h2>Lore layers</h2>
            <p className="muted small">Later layers win, field by field. Every value shows where it came from.</p>
            <div className="layers-diagram">
              <div style={{ borderColor: "var(--core)" }}>
                <strong>{LAYER_LABEL.core}</strong> · {counts.core.toLocaleString()} filaments · OrcaSlicer's bundled profiles, shipped with SpoolBook
              </div>
              <div style={{ borderColor: "var(--catalog)" }}>
                <strong>{LAYER_LABEL.catalog}</strong> · {counts.catalog.toLocaleString()} filaments · Colors, barcodes and lines from the open filament databases below
              </div>
              <div style={{ borderColor: "var(--community)" }}>
                <strong>{LAYER_LABEL.community}</strong> · {counts.community.toLocaleString()} filaments · Shared starting points, like the Inland set, to be proved over time
              </div>
              <div style={{ borderColor: "var(--personal)" }}>
                <strong>{LAYER_LABEL.personal}</strong> · {counts.personal.toLocaleString()} filaments · Ones you created and your variants, in your library folder
              </div>
            </div>

            {loaded && loaded.issues.length > 0 && (
              <>
                <h2>Needs attention</h2>
                {loaded.issues.map((i) => (
                  <div key={i.layer + i.path} className="notice">
                    <span className={`layer ${i.layer}`}>{LAYER_LABEL[i.layer]}</span> <span className="path">{i.path}</span>
                    <div className="small" style={{ marginTop: 4 }}>{i.message}</div>
                  </div>
                ))}
              </>
            )}
          </>
        )}

        {showCredits && (
          <>
            <h2>Open filament data</h2>
            <p className="muted small">
              SpoolBook's colors, barcodes and many filament lines come from these community projects, all MIT licensed. When something
              is missing or wrong, fixing it there helps everyone who uses them.
            </p>
            <div className="credit-list">
              {OPEN_DATA.map((d) => (
                <div key={d.key}>
                  <strong>
                    {inDemo ? d.name : <a href={d.url} target="_blank" rel="noreferrer">{d.name}</a>}
                  </strong>{" "}
                  <span className="muted small">· {d.by}</span>
                  <div className="small">{d.gives}</div>
                  {!inDemo && (
                    <div className="small">
                      <a href={d.contribute} target="_blank" rel="noreferrer">How to contribute</a> ·{" "}
                      <a href={d.repo} target="_blank" rel="noreferrer">Source</a>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}

        {showDeviceId && (
          <>
            <h2>This computer</h2>
            <div className="small muted">
              Device id <span className="path">{status?.device_id}</span> · Bundled Lore <span className="path">{status?.lore_dir}</span>
            </div>
          </>
        )}
      </div>

      {disconnectOpen && hubLink && (
        <HubDisconnectModal
          link={hubLink}
          busy={disconnectBusy}
          error={disconnectError}
          onConfirm={disconnectHub}
          onCancel={() => setDisconnectOpen(false)}
        />
      )}
      {moveOpen && (
        <MoveLibraryModal
          hubOn={hubOn}
          onReloadLibrary={reloadAfterMove}
          onClose={() => setMoveOpen(false)}
        />
      )}
    </>
  );
}

/** The library's own name, kept in its library.json, so it's the same on every computer. */
function LibraryName(props: { onChanged: (s: Status) => Promise<void> }) {
  const ws = useWorkshop();
  const { status } = ws;
  const current = status?.library?.name ?? "";
  const [name, setName] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = name.trim() !== current && name.trim() !== "";
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // Printed labels link to an address made from the old name: keep it.
      if (ws.labels.some((l) => l.record.printed?.length) && !ws.labelSettings?.record.address) {
        await saveLabelSettings(ws, { address: labelAddress(ws) });
      }
      await props.onChanged(await api.renameLibrary(name.trim()));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <label className="field">
      Library name
      <span style={{ display: "flex", gap: 8 }}>
        <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && changed && save()} style={{ flex: 1 }} />
        <button className="btn" disabled={!changed || busy} onClick={save}>Rename</button>
      </span>
      <span className="from">
        Shown in the sidebar and on every computer that uses this library. It started as the folder's name; renaming it doesn't move or rename the folder.
      </span>
      {error && <div className="notice error">{error}</div>}
    </label>
  );
}

/** How you keep track: level chooser/mover + gentle one-line move-up nudge + currency. */
function InventoryChoice() {
  const ws = useWorkshop();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saveStash = async (patch: Partial<StashSettings>) => {
    setBusy(true);
    setError(null);
    try {
      const s = ws.stashSettings;
      const record: StashSettings = { ...(s?.record ?? {}), id: "stash", ...patch };
      const saved = await api.saveRecord("setting", record, s?.path, s?.version);
      ws.patchRecord("setting", saved);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h2>How you keep track</h2>
      <LevelMoverSection showNudge />
      <div className="small muted" style={{ marginTop: 8 }}>Saved in your library, so it's the same on every computer that uses it.</div>
      <div className="track-opts">
        <label className="field" style={{ margin: 0 }}>
          Currency for prices
          <select value={ws.currency} disabled={busy} onChange={(e) => saveStash({ currency: e.target.value })} style={{ maxWidth: 120 }}>
            {[...new Set([ws.currency, ...CURRENCIES])].map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
        {!ws.colorsOnly && <span className="small muted">Fine-tune individual switches anytime in Hub Settings › What to track.</span>}
      </div>
      {error && <div className="notice error">{error}</div>}
    </>
  );
}
