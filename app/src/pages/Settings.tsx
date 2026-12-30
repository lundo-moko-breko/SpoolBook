import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CameraOverlaySettings,
  DeviceScanningSettings,
  FinishedRuleSettings,
  HubTrackingSettings,
} from "../components/WorkflowSettings";
import VaultSettings from "../components/VaultSettings";
import CameraWatchSettings from "../components/CameraWatch";
import { useWorkshop } from "../workshop";
import Icon from "../components/Icon";
import { NAV } from "../nav";
import { THEMES, useAppearance, useNavPrefs, type Mode } from "../theme";
import HerePicker from "../components/HerePicker";
import { AllSensors, FamiliarList } from "../components/Sensors";
import { api, bridgePrinter, inDemo, inHub, inTauri, onComputer, wallLink } from "../api";
import { native } from "../native";
import { DOCK_QUERY } from "../dock";
import { canShowDonateUi, DONATE_URL } from "../donate";
import { NetworkSettingsCard } from "../components/NetworkFinds";
import HubSettings from "../components/HubSettings";
import PlugIns from "../components/PlugIns";
import NotificationSettings from "../components/NotificationSettings";
import { BackgroundHubCard } from "../components/BackgroundHubCard";
import OsPermissions, { KeepAwakeCard } from "../components/OsPermissions";
import { canShowBackgroundHubCard } from "../backgroundHub.pure";
import { UpdateSettings } from "../components/Updates";
import SlicerSettings from "../components/SlicerSettings";
import ServicePortsSettings from "../components/ServicePortsSettings";
import { HubCertCard } from "../components/HubCertCard";
import { movedPortNotice, type HubPorts } from "../servicePorts.pure";
import HelpTab from "../components/lore/Help";
import PageHelpLink from "../components/PageHelpLink";
import { HELP_LINK_TARGETS } from "../helpTargets";
import LibraryTab from "./Library";
import { canShowDesktopHubConnect, type HubLink } from "../hubLink.pure";
import type { DonateStatus, Status } from "../types";
import { allZones, deviceZone, setTimeZone, showWhen, timeZone } from "../time";
import { readShowMonitor, writeShowMonitor } from "../homeMonitor.pure";
import {
  canShowHubSettings,
  extractHelpFocus,
  filterSettingsPages,
  getSettingsPage,
  groupedSettingsPages,
  resolveSettingsPage,
  SETTINGS_AREAS,
  visibleSettingsPages,
  type SettingsArea,
  type SettingsPageId,
  type SettingsVisibilityCtx,
} from "../settingsPages.pure";

const MODES: { id: Mode; label: string }[] = [
  { id: "system", label: "Match my computer" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

const PAGE_KEY = "spoolbook.settingsPage";

/**
 * Split Device Settings and Hub Settings shell.
 * Driven by `SETTINGS_PAGES` in `settingsPages.pure.ts`.
 */
export default function SettingsPage(props: {
  tab?: string;
  onChanged: (s: Status, opts?: { openedExisting?: boolean }) => Promise<void>;
  hubLink?: HubLink | null;
  onHubLinkChanged?: (link: HubLink) => Promise<void>;
  onOpenWizard?: () => void;
}) {
  const ws = useWorkshop();
  const isPhone = typeof matchMedia !== "undefined" && matchMedia(DOCK_QUERY).matches;
  const hubRunningElsewhere = !!(
    ws.hubRecord?.running &&
    ws.status?.device_id &&
    ws.hubRecord.host_device !== ws.status.device_id
  );
  const isHubHost = !inHub && !inDemo && onComputer && props.hubLink?.mode !== "hub" && !hubRunningElsewhere;
  const hubUnreachable = !inHub && props.hubLink?.mode === "hub" && props.hubLink.state !== "online";
  const canOpenAddresses = inHub && !!native()?.openAddresses && !native()?.connectionButton;

  const joined = !inHub && props.hubLink?.mode === "hub";
  const ctx: SettingsVisibilityCtx = {
    joined,
    inHub,
    inDemo,
    onComputer,
    isPhone,
    hasLibrary: !!ws.status?.library,
    isHubHost,
    hubUnreachable,
    canOpenAddresses,
  };

  const pages = useMemo(
    () => visibleSettingsPages(ctx),
    [inHub, inDemo, onComputer, isPhone, ctx.hasLibrary, isHubHost, joined, hubUnreachable, canOpenAddresses],
  );

  const saved = (() => {
    try {
      return localStorage.getItem(PAGE_KEY) ?? "";
    } catch {
      return "";
    }
  })();

  const pageId: SettingsPageId = resolveSettingsPage(props.tab, saved, pages);
  const lastSettingsPageRef = useRef<SettingsPageId>(
    saved && saved !== "help" ? resolveSettingsPage(undefined, saved, pages) : "look-and-layout",
  );
  useEffect(() => {
    if (pageId !== "help") {
      lastSettingsPageRef.current = pageId;
    }
  }, [pageId]);

  const [query, setQuery] = useState("");
  const [hubPorts, setHubPorts] = useState<HubPorts | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const navListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isHubHost) {
      setHubPorts(null);
      return;
    }
    let alive = true;
    api
      .hubPorts()
      .then((res) => {
        if (alive) setHubPorts(res);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isHubHost]);

  const setPageId = (next: SettingsPageId) => {
    try {
      localStorage.setItem(PAGE_KEY, next);
    } catch {
      /* private mode */
    }
    ws.go("settings", next);
  };

  useLayoutEffect(() => {
    document.querySelector(".main")?.scrollTo({ top: 0 });
  }, [pageId]);

  const cur = getSettingsPage(pageId);
  const activeArea: SettingsArea = cur.area;
  const helpFocus = extractHelpFocus(props.tab);
  const showHubArea = canShowHubSettings(ctx) && pages.some((p) => p.area === "hub");

  const searching = query.trim().length > 0;
  const searchHits = useMemo(() => filterSettingsPages(pages, query), [pages, query]);
  const groups = useMemo(
    () =>
      searching
        ? groupedSettingsPages(searchHits)
        : groupedSettingsPages(pages, activeArea),
    [searching, searchHits, pages, activeArea],
  );

  const firstPageOfArea = (area: SettingsArea): SettingsPageId | undefined =>
    pages.find((p) => p.area === area)?.id;

  const handleNavKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && searching) {
      e.preventDefault();
      setQuery("");
      searchRef.current?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const container = navListRef.current;
    if (!container) return;
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>("button.settings-nav-item"));
    if (!buttons.length) return;
    const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const nextIdx =
      e.key === "ArrowDown"
        ? (idx < 0 ? 0 : (idx + 1) % buttons.length)
        : (idx <= 0 ? buttons.length - 1 : idx - 1);
    e.preventDefault();
    buttons[nextIdx].focus();
  };

  const areaInfo = SETTINGS_AREAS[activeArea];
  const areaSub = areaInfo.subtitle({ inHub, isPhone });
  const readOnlyHub = activeArea === "hub" && hubUnreachable;

  // Hub Settings are about a Hub on this computer. Joining another one is a setting of this computer.
  const hubHere = !!ws.hubRecord?.running && ws.hubRecord.host_device === ws.status?.device_id;
  const joinNote = canShowDesktopHubConnect({ inHub, inDemo, isPhone }) && !joined && !hubHere && !ws.status?.library_error ? (
    <div className="notice hub-join-note" role="note">
      Is your Hub on another computer? Join it in this computer's own settings.{" "}
      <button type="button" className="linkish" onClick={() => setPageId("hub-connection")}>Device Settings › Hub connection</button>
    </div>
  ) : null;

  const renderContent = () => {
    switch (pageId) {
      case "look-and-layout":
        return <LookAndLayoutPage />;
      case "scanning-and-labels":
        return (
          <>
            <h2>Where this device is</h2>
            <HerePicker />
            <div className="small muted" style={{ marginTop: 6, marginBottom: 18 }}>
              Scans and new spools start at this location's default shelf, and on a phone the lists show what's there. Each device keeps its own.
            </div>
            <DeviceScanningSettings />
          </>
        );
      case "camera-view":
        return <CameraOverlaySettings />;
      case "device-notifications":
        return inDemo ? <p className="muted small">Not in the demo.</p> : <NotificationSettings section="device" />;
      case "hub-connection":
        return (
          <>
            <div style={{ marginBottom: 10 }}>
              <PageHelpLink
                slug={HELP_LINK_TARGETS.connectComputerToHub.slug}
                label="How to connect another computer to your Hub"
              />
            </div>
            <LibraryTab
              section="connect"
              onChanged={props.onChanged}
              hubLink={props.hubLink}
              onHubLinkChanged={props.onHubLinkChanged}
              onOpenWizard={props.onOpenWizard}
            />
            {canOpenAddresses && (
              <div className="card" style={{ marginTop: 12 }}>
                <h3 style={{ marginTop: 0 }}>Hub addresses</h3>
                <div className="small muted" style={{ marginBottom: 8 }}>
                  Manage the addresses this phone uses to reach your Hub, check which ones answer now, and pick which one to try first.
                </div>
                <button type="button" className="btn" onClick={() => native()?.openAddresses?.().catch(() => {})}>
                  Addresses…
                </button>
              </div>
            )}
            {!inDemo && !inHub && ws.status?.library && (
              <div style={{ marginTop: 12 }}>
                <VaultSettings mode="local" />
              </div>
            )}
          </>
        );
      case "slicers":
        return inDemo ? <p className="muted small">Not in the demo.</p> : <SlicerSettings />;
      case "permissions":
        return <OsPermissions includeKeepAwake={false} />;
      case "help":
        return <HelpTab focus={helpFocus} />;
      case "updates-and-about":
        return (
          <>
            {onComputer && <UpdateSettings />}
            <h2>About</h2>
            <div className="about-card">
              <img
                src="/art/filament-wizard.webp"
                alt="A wizard reading a glowing spellbook, with filament spools floating around her"
                onError={(e) => (e.currentTarget.style.display = "none")}
              />
              <div style={{ flex: 1, minWidth: 200 }}>
                <div className="brand-name">SpoolBook</div>
                <div className="brand-tag">Your filament spellbook</div>
                <div className="small muted" style={{ marginTop: 8 }}>
                  Keeps track of your printers, filaments and spools, in a library folder you own.
                </div>
                <div className="small muted" style={{ marginTop: 8 }}>
                  Icon and artwork generated with ChatGPT for SpoolBook.
                </div>
              </div>
            </div>
            <div style={{ marginTop: 16 }}>
              <LibraryTab
                section="device-id"
                onChanged={props.onChanged}
                hubLink={props.hubLink}
                onHubLinkChanged={props.onHubLinkChanged}
              />
            </div>
            <SupportSpoolBook />
          </>
        );
      case "hub-overview": {
        const portNotice = isHubHost && hubPorts ? movedPortNotice(hubPorts) : null;
        return (
          <>
            {portNotice && (
              <div className="small muted" role="status" style={{ marginBottom: 10 }}>
                {portNotice}{" "}
                <button type="button" className="linkish small" onClick={() => setPageId("advanced-services")}>
                  Advanced services
                </button>
              </div>
            )}
            {joinNote}
            <HubSettings section="overview" />
            {isHubHost && canShowBackgroundHubCard({ onComputer, inHub, inDemo, isPhone, joined }) && (
              <div style={{ marginTop: 16 }}>
                <BackgroundHubCard hubOn={!!ws.hubRecord?.running} />
              </div>
            )}
            {isHubHost && (
              <div style={{ marginTop: 16 }}>
                <KeepAwakeCard />
              </div>
            )}
          </>
        );
      }
      case "paired-devices":
        return (
          <>
            <HubSettings section="paired" />
            {!inHub && ws.status?.library && (
              <div style={{ marginTop: 16 }}>
                <h2>Phone media permissions</h2>
                <CameraWatchSettings section="phone-delete" />
              </div>
            )}
          </>
        );
      case "familiars":
        return (
          <>
            <div className="small muted" style={{ marginBottom: 8 }}>
              A Familiar is a small helper on a computer near your printers. It pairs like a phone (give it the pairing link in Paired devices) and reports what it hears every few minutes, even with SpoolBook closed. On a Mac it reads Apple Home sensors.
            </div>
            <FamiliarList onSensors={() => setPageId("sensors")} />
          </>
        );
      case "hub-library":
        return (
          <>
            {joinNote}
            <LibraryTab
              section="hub"
              onChanged={props.onChanged}
              hubLink={props.hubLink}
              onHubLinkChanged={props.onHubLinkChanged}
              onOpenWizard={props.onOpenWizard}
            />
          </>
        );
      case "what-to-track":
        return <HubTrackingSettings />;
      case "vault":
        return inDemo ? null : <VaultSettings mode="hub" />;
      case "finding-printers":
        return inDemo ? null : <NetworkSettingsCard />;
      case "watching-prints":
        return inDemo ? null : <CameraWatchSettings section="watching" />;
      case "plates-and-pictures":
        return inDemo ? null : (
          <>
            <FinishedRuleSettings />
            <CameraWatchSettings section="plates" />
          </>
        );
      case "plugins":
        return (
          <>
            <div style={{ marginBottom: 10 }}>
              <PageHelpLink
                slug={HELP_LINK_TARGETS.plugins.slug}
                label="How plug-ins work"
              />
            </div>
            <PlugIns onSensors={() => setPageId("sensors")} />
          </>
        );
      case "sensors":
        return inDemo ? null : <AllSensors />;
      case "hub-notifications":
        return inDemo ? null : <NotificationSettings section="hub" />;
      case "advanced-services":
        return inDemo ? null : (
          <>
            <div style={{ marginBottom: 10 }}>
              <PageHelpLink
                slug={HELP_LINK_TARGETS.changeHubPorts.slug}
                label="How to change SpoolBook's ports"
              />
            </div>
            <ServicePortsSettings onChanged={setHubPorts} />
            <HubCertCard hubOn={!inTauri || !!ws.hubRecord?.running} />
          </>
        );
      default:
        return null;
    }
  };

  if (pageId === "help") {
    return (
      <div className="help-page-shell">
        <HelpTab
          focus={helpFocus}
          onBackToSettings={() => {
            const back = lastSettingsPageRef.current;
            setPageId(back === "help" ? "look-and-layout" : back);
          }}
        />
      </div>
    );
  }

  return (
    <>
      <div className="page-head settings-head">
        <div>
          <h1>{areaInfo.label}</h1>
          <div className="small muted">{areaSub}</div>
        </div>
        <div className="settings-search-wrap">
          <input
            ref={searchRef}
            type="search"
            className="search settings-search"
            placeholder="Search Device and Hub Settings…"
            aria-label="Search Device and Hub Settings"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setQuery("");
              } else if (e.key === "ArrowDown") {
                const first = navListRef.current?.querySelector<HTMLButtonElement>("button.settings-nav-item");
                if (first) {
                  e.preventDefault();
                  first.focus();
                }
              }
            }}
          />
          {searching && (
            <button type="button" className="linkish small" onClick={() => setQuery("")}>
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="settings-shell">
        <aside className="settings-nav" aria-label="Settings sections" onKeyDown={handleNavKeyDown}>
          {showHubArea && !searching && (
            <div className="settings-area-switch" role="tablist" aria-label="Settings area">
              <button
                type="button"
                role="tab"
                aria-selected={activeArea === "device"}
                className={activeArea === "device" ? "on" : ""}
                onClick={() => {
                  const id = firstPageOfArea("device");
                  if (id) setPageId(id);
                }}
              >
                Device Settings
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeArea === "hub"}
                className={activeArea === "hub" ? "on" : ""}
                onClick={() => {
                  const id = firstPageOfArea("hub");
                  if (id) setPageId(id);
                }}
              >
                Hub Settings
              </button>
            </div>
          )}

          <div ref={navListRef} className="settings-nav-groups">
            {groups.length === 0 ? (
              <div className="small muted" style={{ padding: "8px 10px" }}>
                No settings match "{query.trim()}".
              </div>
            ) : (
              groups.map(({ group, pages: items }) => (
                <div key={group.id} className="settings-nav-group">
                  <div className="settings-nav-group-label">
                    {searching ? `${SETTINGS_AREAS[group.area].label} › ${group.label}` : group.label}
                  </div>
                  {items.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`settings-nav-item ${pageId === p.id ? "on" : ""}`}
                      aria-current={pageId === p.id ? "page" : undefined}
                      onClick={() => {
                        setPageId(p.id);
                        if (searching) setQuery("");
                      }}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>
        </aside>

        <section className="settings-content reading">
          <div className="tab-scope">
            <span className={`scope-badge ${cur.area === "hub" ? "library" : "computer"}`}>
              {SETTINGS_AREAS[cur.area].label}
            </span>
            <div className="tab-scope-text">
              <div className="small"><b>{cur.name}</b></div>
              <div className="small muted">{cur.description}</div>
            </div>
          </div>

          {readOnlyHub && (
            <div className="notice" role="status" style={{ marginBottom: 14 }}>
              The Hub can't be reached right now. These settings are read-only until it comes back. Device Settings still work.
            </div>
          )}

          {readOnlyHub ? (
            <fieldset disabled className="settings-readonly">
              {renderContent()}
            </fieldset>
          ) : (
            renderContent()
          )}
        </section>
      </div>
    </>
  );
}

/** Device Settings › Look and layout. */
function LookAndLayoutPage() {
  const ws = useWorkshop();
  const [look, setLook] = useAppearance();
  const nav = useNavPrefs();
  const theme = THEMES.find((t) => t.id === look.theme);
  return (
    <>
      <h2>Theme</h2>
      <div className="theme-grid">
        {THEMES.map((t) => (
          <button
            key={t.id}
            className={`theme-card ${look.theme === t.id ? "on" : ""}`}
            onClick={() => setLook({ ...look, theme: t.id })}
            aria-pressed={look.theme === t.id}
          >
            <span className="theme-swatch" style={{ background: t.swatch[0] }}>
              <span style={{ background: t.swatch[1] }} />
              <span style={{ background: t.swatch[2] }} />
            </span>
            <b>{t.name}</b>
            <span className="small muted">{t.blurb}</span>
            {t.only && <span className="small muted">{t.only === "dark" ? "Always dark" : "Always light"}</span>}
          </button>
        ))}
      </div>
      <h2>Light or dark</h2>
      <div className="seg">
        {MODES.map((m) => (
          <button
            key={m.id}
            className={(theme?.only ? theme.only === m.id : look.mode === m.id) ? "on" : ""}
            disabled={!!theme?.only}
            onClick={() => setLook({ ...look, mode: m.id })}
          >
            {m.label}
          </button>
        ))}
      </div>
      {theme?.only && (
        <div className="small muted" style={{ marginTop: 6 }}>
          {theme.name} is always {theme.only}. Your choice comes back with other themes.
        </div>
      )}
      <div className="small muted" style={{ marginTop: 8 }}>
        A fuller spellbook mode, with themed names, artwork and effects, and themes you can share or install, are on the plan.
      </div>

      <TimeZone />
      <HomeMonitorToggle />

      <h2>Sidebar</h2>
      <div className="small muted" style={{ marginBottom: 8 }}>
        Untick what you don't use, and move items up or down (kept on this device). Click a section's name in the sidebar to fold it away.
      </div>
      <div className="nav-prefs">
        {NAV.map((sec) => (
          <div key={sec.id}>
            <div className="nav-prefs-title">{sec.title}</div>
            {nav
              .sorted(sec.items)
              .filter((n) => !(ws.colorsOnly && n.spoolsOnly))
              .map((n, i, list) => (
                <div key={n.id} className="nav-pref-row">
                  <label className="check nav-pref">
                    <input type="checkbox" checked={!nav.hidden.has(n.id)} onChange={() => nav.toggleItem(n.id)} />
                    <Icon name={n.icon} /> {ws.colorsOnly && n.colorsLabel ? n.colorsLabel : n.label}
                  </label>
                  <span className="nav-pref-move">
                    <button
                      className="btn small ghost"
                      aria-label={`Move ${n.label} up`}
                      title="Move up"
                      disabled={i === 0}
                      onClick={() => nav.move(sec.items, n.id, -1)}
                    >
                      ↑
                    </button>
                    <button
                      className="btn small ghost"
                      aria-label={`Move ${n.label} down`}
                      title="Move down"
                      disabled={i === list.length - 1}
                      onClick={() => nav.move(sec.items, n.id, 1)}
                    >
                      ↓
                    </button>
                  </span>
                </div>
              ))}
          </div>
        ))}
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        Device Settings and Hub Settings always stay at the bottom.
        {nav.customOrder && (
          <>
            {" "}
            <button className="linkish small" onClick={nav.resetOrder}>
              Reset to the default order
            </button>
          </>
        )}
      </div>
    </>
  );
}

/** Desktop-only Support SpoolBook row in Device Settings › Updates and About. */
function SupportSpoolBook() {
  const isPhone = typeof matchMedia !== "undefined" && matchMedia(DOCK_QUERY).matches;
  const [status, setStatus] = useState<DonateStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (inDemo || inHub || wallLink || bridgePrinter || isPhone) return;
    let alive = true;
    api
      .donateGet()
      .then((s) => {
        if (alive) setStatus(s);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isPhone]);

  const visible = !inDemo && canShowDonateUi({
    desktop: !!status?.desktop,
    inHub,
    wallLink,
    bridgePrinter,
    isPhone,
  });
  if (!visible || !status) return null;

  const toggleDonated = async (checked: boolean) => {
    setBusy(true);
    try {
      const next = await api.donateSet({ donated: checked });
      setStatus(next);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="about-card" style={{ marginTop: 12, alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
      <div style={{ flex: 1, minWidth: 200 }}>
        <div><b>Support SpoolBook</b></div>
        <div className="small muted" style={{ marginTop: 4 }}>
          SpoolBook is free and open source. If it's useful to you, you can help keep it going.
        </div>
        <label className="check small" style={{ marginTop: 8 }}>
          <input
            type="checkbox"
            checked={status.donated}
            disabled={busy}
            onChange={(e) => toggleDonated(e.target.checked)}
          />{" "}
          I've donated, stop asking
        </label>
        {status.donated && <div className="small muted" style={{ marginTop: 4 }}>Thank you!</div>}
      </div>
      <a className="btn primary" href={DONATE_URL} target="_blank" rel="noopener noreferrer">
        Donate…
      </a>
    </div>
  );
}

/** Which time zone this device shows times in. Times are kept in UTC, so each device can differ. */
function TimeZone() {
  const [picked, setPicked] = useState(() => (timeZone() === deviceZone() ? "" : timeZone()));
  const zones = allZones();
  return (
    <>
      <h2>Time zone</h2>
      <select
        value={picked}
        onChange={(e) => {
          setPicked(e.target.value);
          setTimeZone(e.target.value);
        }}
        style={{ maxWidth: 320 }}
      >
        <option value="">This device's: {deviceZone()}</option>
        {zones.map((z) => (
          <option key={z} value={z}>{z.replace(/_/g, " ")}</option>
        ))}
      </select>
      <div className="small muted" style={{ marginTop: 6 }}>
        Times are saved in UTC and shown in this zone. Now: {showWhen(new Date().toISOString())}.
      </div>
    </>
  );
}

/** Per-device toggle for showing the Printer monitor box on phone Home. */
function HomeMonitorToggle() {
  const storage = typeof localStorage !== "undefined" ? localStorage : null;
  const [show, setShow] = useState(() => readShowMonitor(storage));
  return (
    <>
      <h2>Home</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={show}
          onChange={(e) => {
            setShow(e.target.checked);
            writeShowMonitor(storage, e.target.checked);
          }}
        />
        Show Printer monitor on Home
      </label>
      <div className="small muted" style={{ marginTop: 4 }}>
        Reserves space for your printers so Home icons don't jump while loading. Stored on this device.
      </div>
    </>
  );
}
