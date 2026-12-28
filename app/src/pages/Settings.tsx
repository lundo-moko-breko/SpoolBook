import WorkflowSettings from "../components/WorkflowSettings";
import VaultSettings from "../components/VaultSettings";
import CameraWatchSettings from "../components/CameraWatch";
import { useWorkshop } from "../workshop";
import Icon from "../components/Icon";
import { NAV } from "../nav";
import { THEMES, useAppearance, useNavPrefs, type Mode } from "../theme";
import { useEffect, useState } from "react";
import HerePicker from "../components/HerePicker";
import { AllSensors, FamiliarList, HomebridgeSettings } from "../components/Sensors";
import { api, bridgePrinter, inDemo, inHub, onComputer, wallLink } from "../api";
import { native } from "../native";
import { DOCK_QUERY } from "../dock";
import { canShowDonateUi, DONATE_URL } from "../donate";
import { NetworkSettingsCard } from "../components/NetworkFinds";
import HubSettings from "../components/HubSettings";
import LogForwardingSettings from "../components/LogForwardingSettings";
import NotificationSettings from "../components/NotificationSettings";
import OsPermissions from "../components/OsPermissions";
import { UpdateSettings } from "../components/Updates";
import SlicerSettings from "../components/SlicerSettings";
import LibraryTab from "./Library";
import type { HubLink } from "../hubLink.pure";
import type { DonateStatus, Status } from "../types";
import { allZones, deviceZone, setTimeZone, showWhen, timeZone } from "../time";
import { readShowMonitor, writeShowMonitor } from "../homeMonitor.pure";

const MODES: { id: Mode; label: string }[] = [
  { id: "system", label: "Match my computer" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

export type SettingsTab = "general" | "computer" | "workflow" | "notifications" | "slicers" | "library" | "models" | "devices" | "connections" | "integrations" | "sensors" | "cameras";

const TABS: { id: SettingsTab; label: string; scope: "computer" | "library" | "both"; blurb: string }[] = [
  { id: "general", label: "General", scope: "computer", blurb: "How SpoolBook looks on this device, its time zone, and where it is." },
  { id: "computer", label: "This computer", scope: "computer", blurb: "What this computer's system lets SpoolBook do, and how to fix it." },
  { id: "workflow", label: "Workflow", scope: "both", blurb: "What this library keeps track of (weighing, labels, drying), and how this device behaves." },
  { id: "notifications", label: "Notifications", scope: "both", blurb: "Push alerts to your phone (ntfy), webhooks, Pushover, and desktop notifications." },
  { id: "slicers", label: "Slicers", scope: "computer", blurb: "Where the slicers are on this computer." },
  { id: "library", label: "Library", scope: "library", blurb: "The library's name and folder, how you keep track, and where its filament data comes from." },
  { id: "models", label: "Models", scope: "both", blurb: "Where the Vault keeps your models on this computer, and the categories their folders follow." },
  { id: "devices", label: "Devices", scope: "library", blurb: "Sharing the library on your network, and the phones, tablets and Familiars paired with it." },
  { id: "connections", label: "Connections", scope: "library", blurb: "Other systems SpoolBook reads from: smart-home bridges now, and later Spoolman, printers and other servers." },
  { id: "integrations", label: "Integrations", scope: "computer", blurb: "Send alerts, tickets, maintenance, prints and Hub audit events to a syslog server or SIEM from this computer." },
  { id: "sensors", label: "Sensors", scope: "library", blurb: "Every temperature and humidity sensor from every connection and Familiar, each linked to a location." },
  { id: "cameras", label: "Camera watch", scope: "library", blurb: "Watching printer cameras for failed prints, and checking the plate is clear before a print." },
];

const TAB_KEY = "spoolbook.settingsTab";

/** Settings in tabs. Each tab says whether it's for this computer or the whole library. */
export default function SettingsPage(props: {
  tab?: string;
  onChanged: (s: Status, opts?: { openedExisting?: boolean }) => Promise<void>;
  hubLink?: HubLink | null;
  onHubLinkChanged?: (link: HubLink) => Promise<void>;
  onOpenWizard?: () => void;
}) {
  const ws = useWorkshop();
  // A phone or tablet only has its own settings: the rest is the computer's.
  const tabs = TABS.filter((t) => (inHub ? t.id === "general" || t.id === "workflow" || t.id === "notifications" : (t.id !== "computer" && t.id !== "slicers" && t.id !== "integrations") || onComputer)).filter((t) => t.scope !== "library" || !!ws.status?.library || t.id === "library");
  const saved = (() => {
    try {
      return localStorage.getItem(TAB_KEY) ?? "";
    } catch {
      return "";
    }
  })();
  const want = (props.tab || saved) as SettingsTab;
  const [tab, setTabState] = useState<SettingsTab>(tabs.some((t) => t.id === want) ? want : "general");
  useEffect(() => {
    if (props.tab && tabs.some((t) => t.id === props.tab)) setTabState(props.tab as SettingsTab);
  }, [props.tab]);
  const setTab = (t: SettingsTab) => {
    setTabState(t);
    try {
      localStorage.setItem(TAB_KEY, t);
    } catch {
      /* private mode */
    }
  };
  const cur = TABS.find((t) => t.id === tab)!;
  return (
    <>
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      {tabs.length > 1 && (
        <div className="settings-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : ""} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
      )}
      <div className="lib-page reading">
        <div className="tab-scope">
          <span className={`scope-badge ${cur.scope}`}>{cur.scope === "computer" ? (inHub ? "This device" : "This computer") : cur.scope === "both" ? "Library and this device" : "Whole library"}</span>
          <span className="small muted">{cur.blurb}{cur.scope === "library" ? " Saved in the library, so every computer that uses it agrees." : ""}</span>
        </div>
        {tab === "general" && <GeneralTab />}
        {tab === "computer" && <OsPermissions />}
        {tab === "workflow" && <WorkflowSettings />}
        {tab === "notifications" && (inDemo ? <p className="muted small">Not in the demo.</p> : <NotificationSettings />)}
        {tab === "slicers" && (inDemo ? <p className="muted small">Not in the demo.</p> : <SlicerSettings />)}
        {tab === "library" && (
          <LibraryTab
            onChanged={props.onChanged}
            hubLink={props.hubLink}
            onHubLinkChanged={props.onHubLinkChanged}
            onOpenWizard={props.onOpenWizard}
          />
        )}
        {tab === "models" && (inDemo ? <p className="muted small">Not in the demo.</p> : <VaultSettings />)}
        {tab === "devices" && (inDemo ? <p className="muted small">Not in the demo.</p> : (
          <>
            <h2>Sharing</h2>
            <HubSettings />
            <h2>Familiars</h2>
            <div className="small muted" style={{ marginBottom: 8 }}>
              A Familiar is a small helper on a computer near your printers. It pairs like a phone (give it the pairing link above) and reports what it hears every few minutes, even with SpoolBook closed. On a Mac it reads Apple Home sensors.
            </div>
            <FamiliarList onSensors={() => setTab("sensors")} />
          </>
        ))}
        {tab === "connections" && (inDemo ? <p className="muted small">Not in the demo.</p> : (
          <>
            {onComputer && (
              <>
                <h2>Printers on your network</h2>
                <NetworkSettingsCard />
              </>
            )}
            <h2>Homebridge</h2>
            <HomebridgeSettings onSensors={() => setTab("sensors")} />
            <h2>Coming later</h2>
            <div className="small muted">Spoolman, Home Assistant and MQTT, printers (Moonraker, Bambu and Anycubic on your network), and other SpoolBook servers. Each will be a connection here with its own test and options.</div>
          </>
        ))}
        {tab === "integrations" && (inDemo ? <p className="muted small">Not in the demo.</p> : <LogForwardingSettings />)}
        {tab === "sensors" && (inDemo ? <p className="muted small">Not in the demo.</p> : <AllSensors />)}
        {tab === "cameras" && (inDemo ? <p className="muted small">Not in the demo.</p> : <CameraWatchSettings />)}
      </div>
    </>
  );
}

/** This device's look, time zone, where it is, sidebar, and About. */
function GeneralTab() {
  const ws = useWorkshop();
  const [look, setLook] = useAppearance();
  const nav = useNavPrefs();
  const theme = THEMES.find((t) => t.id === look.theme);
  const canOpenAddresses = inHub && !!native()?.openAddresses && !native()?.connectionButton;
  return (
    <>
        {canOpenAddresses && (
          <>
            <h2>Hub addresses</h2>
            <div className="small muted" style={{ marginBottom: 8 }}>
              Manage the addresses this phone uses to reach your Hub, check which ones answer now, and pick which one to try first.
            </div>
            <button type="button" className="btn" onClick={() => native()?.openAddresses?.().catch(() => {})}>
              Addresses…
            </button>
          </>
        )}
        <h2>Theme</h2>
        <div className="theme-grid">
          {THEMES.map((t) => (
            <button key={t.id} className={`theme-card ${look.theme === t.id ? "on" : ""}`} onClick={() => setLook({ ...look, theme: t.id })} aria-pressed={look.theme === t.id}>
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
            <button key={m.id} className={(theme?.only ? theme.only === m.id : look.mode === m.id) ? "on" : ""} disabled={!!theme?.only} onClick={() => setLook({ ...look, mode: m.id })}>
              {m.label}
            </button>
          ))}
        </div>
        {theme?.only && <div className="small muted" style={{ marginTop: 6 }}>{theme.name} is always {theme.only}. Your choice comes back with other themes.</div>}
        <div className="small muted" style={{ marginTop: 8 }}>A fuller spellbook mode, with themed names, artwork and effects, and themes you can share or install, are on the plan.</div>

        <TimeZone />
        <HomeMonitorToggle />
        <h2>Where this device is</h2>
        <HerePicker />
        <div className="small muted" style={{ marginTop: 6 }}>Scans and new spools start at this location's default shelf, and on a phone the lists show what's there. Each device keeps its own.</div>

        <h2>Sidebar</h2>
        <div className="small muted" style={{ marginBottom: 8 }}>Untick what you don't use, and move items up or down (kept on this device). Click a section's name in the sidebar to fold it away.</div>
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
                      <button className="btn small ghost" aria-label={`Move ${n.label} up`} title="Move up" disabled={i === 0} onClick={() => nav.move(sec.items, n.id, -1)}>
                        ↑
                      </button>
                      <button className="btn small ghost" aria-label={`Move ${n.label} down`} title="Move down" disabled={i === list.length - 1} onClick={() => nav.move(sec.items, n.id, 1)}>
                        ↓
                      </button>
                    </span>
                  </div>
                ))}
            </div>
          ))}
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          Settings always stays at the bottom.
          {nav.customOrder && (
            <>
              {" "}
              <button className="linkish small" onClick={nav.resetOrder}>
                Reset to the default order
              </button>
            </>
          )}
        </div>

        {onComputer && <UpdateSettings />}
        <h2>About</h2>
        <div className="about-card">
          <img src="/art/filament-wizard.webp" alt="A wizard reading a glowing spellbook, with filament spools floating around her" onError={(e) => (e.currentTarget.style.display = "none")} />
          <div style={{ flex: 1, minWidth: 200 }}>
            <div className="brand-name">SpoolBook</div>
            <div className="brand-tag">Your filament spellbook</div>
            <div className="small muted" style={{ marginTop: 8 }}>Keeps track of your printers, filaments and spools, in a library folder you own.</div>
            <div className="small muted" style={{ marginTop: 8 }}>Icon and artwork generated with ChatGPT for SpoolBook.</div>
          </div>
        </div>
        <SupportSpoolBook />
    </>
  );
}

/** Desktop-only Support SpoolBook row in Settings › About. */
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
