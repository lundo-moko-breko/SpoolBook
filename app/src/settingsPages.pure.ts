/**
 * Single source of truth for the split Device Settings and Hub Settings navigation.
 *
 * Renaming, reordering, or moving a page between groups or areas is a one-line
 * edit in `SETTINGS_PAGES` below.
 */

export type SettingsArea = "device" | "hub";

export type SettingsGroupId =
  | "appearance"
  | "this-computer"
  | "help-about"
  | "hub-devices"
  | "library"
  | "printing"
  | "connections"
  | "administration";

export type SettingsPageId =
  // Device Settings
  | "look-and-layout"
  | "scanning-and-labels"
  | "camera-view"
  | "device-notifications"
  | "hub-connection"
  | "slicers"
  | "permissions"
  | "help"
  | "updates-and-about"
  // Hub Settings
  | "hub-overview"
  | "paired-devices"
  | "familiars"
  | "hub-library"
  | "what-to-track"
  | "vault"
  | "finding-printers"
  | "watching-prints"
  | "plates-and-pictures"
  | "plugins"
  | "sensors"
  | "hub-notifications"
  | "advanced-services";

/** All 12 legacy SettingsTab ids from before the split. */
export const OLD_SETTINGS_TAB_IDS = [
  "general",
  "computer",
  "workflow",
  "notifications",
  "slicers",
  "library",
  "models",
  "devices",
  "connections",
  "integrations",
  "sensors",
  "cameras",
] as const;

export type OldSettingsTabId = (typeof OLD_SETTINGS_TAB_IDS)[number];

export interface SettingsVisibilityCtx {
  inHub: boolean;
  inDemo: boolean;
  onComputer: boolean;
  isPhone: boolean;
  hasLibrary: boolean;
  /** True when this computer is running the Hub (not a phone, demo, browser-from-Hub, or joined computer). */
  isHubHost: boolean;
  /** True on a computer that gets its library from a Hub: what only the Hub's own computer can set is left out. */
  joined?: boolean;
  /** True when the app is connected to a Hub that is currently unreachable. */
  hubUnreachable?: boolean;
  /** True on a phone app that opens Hub addresses from Settings (not browser or own connection button). */
  canOpenAddresses?: boolean;
}

export interface SettingsGroupDef {
  id: SettingsGroupId;
  area: SettingsArea;
  label: string;
}

export interface SettingsPageDef {
  id: SettingsPageId;
  area: SettingsArea;
  group: SettingsGroupId;
  name: string;
  description: string;
  /** Legacy tab ids (or "help") that redirect to this page. */
  oldTabs: string[];
  /** Extra keywords for the unified search across both areas. */
  searchWords: string[];
  /** Controls whether this page currently works and should appear in this context. */
  visible: (ctx: SettingsVisibilityCtx) => boolean;
}

export const SETTINGS_AREAS: Record<
  SettingsArea,
  { id: SettingsArea; label: string; subtitle: (ctx: Pick<SettingsVisibilityCtx, "inHub" | "isPhone">) => string }
> = {
  device: {
    id: "device",
    label: "Device Settings",
    subtitle: (ctx) => (ctx.inHub || ctx.isPhone ? "Only this device changes." : "Only this computer changes."),
  },
  hub: {
    id: "hub",
    label: "Hub Settings",
    subtitle: () => "Changes reach everyone.",
  },
};

export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  // Device Settings
  { id: "appearance", area: "device", label: "How it looks and works" },
  { id: "this-computer", area: "device", label: "This computer" },
  { id: "help-about", area: "device", label: "Help and About" },
  // Hub Settings
  { id: "hub-devices", area: "hub", label: "Hub and devices" },
  { id: "library", area: "hub", label: "Library" },
  { id: "printing", area: "hub", label: "Printing" },
  { id: "connections", area: "hub", label: "Connections" },
  { id: "administration", area: "hub", label: "Administration" },
];

/**
 * Single gate for whether Hub Settings appears in navigation.
 * Always true for now; this is not access control (the Hub checks permissions itself).
 */
export function canShowHubSettings(_ctx?: Partial<SettingsVisibilityCtx>): boolean {
  return true;
}

export const SETTINGS_PAGES: readonly SettingsPageDef[] = [
  // ---- Device Settings: How it looks and works ----
  {
    id: "look-and-layout",
    area: "device",
    group: "appearance",
    name: "Look and layout",
    description: "Theme, light or dark, time zone, Home monitor box, and sidebar order.",
    oldTabs: ["general"],
    searchWords: ["theme", "dark", "light", "appearance", "time zone", "timezone", "sidebar", "home", "monitor"],
    visible: () => true,
  },
  {
    id: "scanning-and-labels",
    area: "device",
    group: "appearance",
    name: "Scanning and labels",
    description: "Where this device is, scan suggestions, beep, trusted scan, and label templates.",
    oldTabs: [],
    searchWords: ["scan", "here", "location", "beep", "sound", "trusted", "chain", "templates", "starts on"],
    visible: () => true,
  },
  {
    id: "camera-view",
    area: "device",
    group: "appearance",
    name: "Camera view",
    description: "What the status overlay shows over printer cameras on this device.",
    oldTabs: [],
    searchWords: ["overlay", "all cameras", "wall", "full screen", "text size", "opacity", "hide"],
    visible: () => true,
  },
  {
    id: "device-notifications",
    area: "device",
    group: "appearance",
    name: "Notifications",
    description: "Alerts on this device and the phone code for ntfy.",
    oldTabs: [],
    searchWords: ["alerts", "desktop", "ntfy", "qr", "phone", "push", "subscribe"],
    visible: (ctx) => !ctx.inDemo,
  },

  // ---- Device Settings: This computer ----
  {
    id: "hub-connection",
    area: "device",
    group: "this-computer",
    name: "Hub connection",
    description: "Connect this device to a Hub, manage Hub addresses, and set this computer's model folder.",
    oldTabs: [],
    searchWords: ["hub", "connect", "pair", "address", "model folder", "vault path", "wizard", "disconnect"],
    visible: (ctx) => !ctx.inDemo && (ctx.onComputer || (ctx.inHub && !!ctx.canOpenAddresses)),
  },
  {
    id: "slicers",
    area: "device",
    group: "this-computer",
    name: "Slicers",
    description: "Where slicers are on this computer, Watch presets, and Cast to slicer.",
    oldTabs: ["slicers"],
    searchWords: ["orca", "orcaslicer", "bambu studio", "anycubic", "prusa", "cura", "presets", "cast", "watch"],
    visible: (ctx) => ctx.onComputer,
  },
  {
    id: "permissions",
    area: "device",
    group: "this-computer",
    name: "Permissions",
    description: "What this computer's system lets SpoolBook do, and how to fix it.",
    oldTabs: ["computer"],
    searchWords: ["local network", "keychain", "camera", "login", "firewall", "os", "macos", "windows", "linux"],
    visible: (ctx) => ctx.onComputer,
  },

  // ---- Device Settings: Help and About ----
  {
    id: "help",
    area: "device",
    group: "help-about",
    name: "Help",
    description: "Guides, quick answers, and credits for open filament data.",
    oldTabs: ["help"],
    searchWords: ["guide", "docs", "support", "troubleshoot", "credits", "open filament data", "spools", "faq"],
    visible: () => true,
  },
  {
    id: "updates-and-about",
    area: "device",
    group: "help-about",
    name: "Updates and About",
    description: "Updates, version info, device ID, and Support SpoolBook.",
    oldTabs: [],
    searchWords: ["version", "update", "about", "donate", "support spoolbook", "device id", "bundled lore"],
    visible: () => true,
  },

  // ---- Hub Settings: Hub and devices ----
  {
    id: "hub-overview",
    area: "hub",
    group: "hub-devices",
    name: "Overview",
    description: "Share this library on your network and keep this computer awake while it runs the Hub.",
    oldTabs: ["devices"],
    searchWords: ["share", "hub", "awake", "sleep", "power", "running", "server", "port", "moved"],
    visible: (ctx) => !ctx.joined && !ctx.inDemo && !ctx.inHub,
  },
  {
    id: "paired-devices",
    area: "hub",
    group: "hub-devices",
    name: "Paired devices",
    description: "Pair phones, tablets, and Familiars, manage Hub addresses, and media delete permissions.",
    oldTabs: [],
    searchWords: ["pair", "qr", "phone", "tablet", "addresses", "tailscale", "revoke", "remove", "delete media"],
    visible: (ctx) => !ctx.joined && !ctx.inDemo && !ctx.inHub,
  },
  {
    id: "familiars",
    area: "hub",
    group: "hub-devices",
    name: "Familiars",
    description: "Small helpers on computers near your printers that report sensors and network finds.",
    oldTabs: [],
    searchWords: ["familiar", "helper", "apple home", "forget"],
    visible: (ctx) => !ctx.joined && !ctx.inDemo && !ctx.inHub,
  },

  // ---- Hub Settings: Library ----
  {
    id: "hub-library",
    area: "hub",
    group: "library",
    name: "Library",
    description: "Library name, folder, rescan, currency, Lore layers, and items needing attention.",
    oldTabs: ["library"],
    searchWords: ["folder", "rename", "rescan", "currency", "lore layers", "needs attention", "switch folder"],
    visible: (ctx) => !ctx.inHub,
  },
  {
    id: "what-to-track",
    area: "hub",
    group: "library",
    name: "What to track",
    description: "Option chooser, weighing, running low, QR labels, NFC, opened dates, drying, and desiccant.",
    oldTabs: ["workflow"],
    searchWords: ["level", "simple", "guided", "weigh", "low", "qr", "nfc", "opened", "drying", "desiccant", "colors only"],
    visible: (ctx) => ctx.hasLibrary,
  },
  {
    id: "vault",
    area: "hub",
    group: "library",
    name: "Vault",
    description: "Where models are kept and the categories their folders follow.",
    oldTabs: ["models"],
    searchWords: ["models", "store", "categories", "subcategories", "folders", "3mf", "stl"],
    visible: (ctx) => !ctx.inDemo && !ctx.inHub && ctx.hasLibrary,
  },

  // ---- Hub Settings: Printing ----
  {
    id: "finding-printers",
    area: "hub",
    group: "printing",
    name: "Finding printers",
    description: "Find printers on your network and check every address.",
    oldTabs: ["connections"],
    searchWords: ["discover", "scan", "network", "sweep", "ip", "lan", "bambu", "anycubic", "moonraker"],
    visible: (ctx) => !ctx.inDemo && ctx.onComputer && ctx.isHubHost,
  },
  {
    id: "watching-prints",
    area: "hub",
    group: "printing",
    name: "Watching prints",
    description: "Watch printer cameras for failed prints and pause when sure.",
    oldTabs: ["cameras"],
    searchWords: ["camera watch", "spaghetti", "obico", "failure", "pause when sure", "sensitivity", "watch area"],
    visible: (ctx) => !ctx.inDemo && !ctx.inHub && ctx.hasLibrary,
  },
  {
    id: "plates-and-pictures",
    area: "hub",
    group: "printing",
    name: "Plates and pictures",
    description: "When a finished print goes back to Idle, empty-plate check, finished print picture, wait time per printer, and timelapses.",
    oldTabs: [],
    searchWords: ["finished", "idle", "bed cleared", "plate check", "empty plate", "finished picture", "timelapse", "video", "quality", "fps", "speed", "length", "ease"],
    visible: (ctx) => !ctx.inDemo && !ctx.inHub && ctx.hasLibrary,
  },

  // ---- Hub Settings: Connections ----
  {
    id: "plugins",
    area: "hub",
    group: "connections",
    name: "Plug-ins",
    description: "Add plug-ins, choose what each may do, and set up Homebridge and log forwarding.",
    oldTabs: ["integrations"],
    searchWords: ["plugin", "add-on", "extension", "homebridge", "syslog", "siem", "log forwarding", "integrations", "audit"],
    visible: (ctx) => !ctx.joined && !ctx.inDemo && !ctx.inHub && ctx.hasLibrary,
  },
  {
    id: "sensors",
    area: "hub",
    group: "connections",
    name: "Sensors",
    description: "Bluetooth listening, all temperature and humidity sensors, and changed sensor IDs.",
    oldTabs: ["sensors"],
    searchWords: ["bluetooth", "ble", "temperature", "humidity", "hygrometer", "relink", "changed id"],
    visible: (ctx) => !ctx.joined && !ctx.inDemo && !ctx.inHub && ctx.hasLibrary,
  },
  {
    id: "hub-notifications",
    area: "hub",
    group: "connections",
    name: "Notifications",
    description: "Events, quiet hours, file names, offline time, ntfy, webhook, Pushover, and outbound hosts.",
    oldTabs: ["notifications"],
    searchWords: ["ntfy", "webhook", "pushover", "quiet hours", "offline", "file names", "outbound", "hosts", "alerts"],
    visible: (ctx) => !ctx.joined && !ctx.inDemo && ctx.hasLibrary,
  },

  // ---- Hub Settings: Administration ----
  {
    id: "advanced-services",
    area: "hub",
    group: "administration",
    name: "Advanced services",
    description: "Hub and Slicer bridge ports, port checks, previous ports, and your own browser certificate.",
    oldTabs: [],
    searchWords: [
      "port",
      "ports",
      "bridge",
      "slicer bridge",
      "advanced",
      "restart",
      "old ports",
      "certificate",
      "cert",
      "https",
      "tls",
      "ssl",
      "domain",
      "pem",
      "key",
    ],
    visible: (ctx) => !ctx.inDemo && !ctx.inHub && ctx.onComputer && ctx.isHubHost,
  },
];

const PAGE_BY_ID = new Map<string, SettingsPageDef>(SETTINGS_PAGES.map((p) => [p.id, p]));

const OLD_TAB_TO_PAGE = new Map<string, SettingsPageId>();
for (const p of SETTINGS_PAGES) {
  for (const old of p.oldTabs) OLD_TAB_TO_PAGE.set(old, p.id);
}

/** Looks up a page definition by its id. */
export function getSettingsPage(id: SettingsPageId): SettingsPageDef {
  return PAGE_BY_ID.get(id)!;
}

/** Maps a new page id, legacy SettingsTab id, or "help" to its canonical SettingsPageId. */
export function resolveSettingsPageId(raw?: string | null): SettingsPageId | null {
  if (!raw) return null;
  const clean = raw.trim().toLowerCase();
  if (!clean) return null;
  if (clean.startsWith("help:")) return "help";
  if (PAGE_BY_ID.has(clean)) return clean as SettingsPageId;
  return OLD_TAB_TO_PAGE.get(clean) ?? null;
}

/** Resolves the active settings page from incoming tab prop, saved preference, and visible pages. */
export function resolveSettingsPage(
  rawProp: string | null | undefined,
  saved: string | null | undefined,
  visiblePages: readonly SettingsPageDef[],
): SettingsPageId {
  const tryPick = (candidate?: string | null): SettingsPageId | null => {
    const id = resolveSettingsPageId(candidate);
    if (id && visiblePages.some((p) => p.id === id)) return id;
    return null;
  };
  // A page this device doesn't have: stay in the area that was asked for.
  const asked = PAGE_BY_ID.get(resolveSettingsPageId(rawProp) ?? "")?.area;
  const near = asked && visiblePages.find((p) => p.area === asked)?.id;
  return tryPick(rawProp) ?? near ?? tryPick(saved) ?? visiblePages[0]?.id ?? "look-and-layout";
}

/** Extracts the help slug/heading if focus was "help:<slug>". */
export function extractHelpFocus(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  return raw.startsWith("help:") ? raw.slice("help:".length) : undefined;
}

/** Visible pages for the given runtime context. */
export function visibleSettingsPages(ctx: SettingsVisibilityCtx): SettingsPageDef[] {
  return SETTINGS_PAGES.filter((p) => (p.area === "hub" ? canShowHubSettings(ctx) : true) && p.visible(ctx));
}

/** Groups with at least one visible page, optionally filtered to one area. */
export function groupedSettingsPages(
  pages: readonly SettingsPageDef[],
  area?: SettingsArea,
): { group: SettingsGroupDef; pages: SettingsPageDef[] }[] {
  const out: { group: SettingsGroupDef; pages: SettingsPageDef[] }[] = [];
  for (const g of SETTINGS_GROUPS) {
    if (area && g.area !== area) continue;
    const items = pages.filter((p) => p.group === g.id);
    if (items.length) out.push({ group: g, pages: items });
  }
  return out;
}

/** Case-insensitive search across both Device and Hub Settings. */
export function filterSettingsPages(
  pages: readonly SettingsPageDef[],
  query: string,
): SettingsPageDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...pages];
  const terms = q.split(/\s+/).filter(Boolean);
  return pages.filter((p) => {
    const group = SETTINGS_GROUPS.find((g) => g.id === p.group)?.label ?? "";
    const area = SETTINGS_AREAS[p.area].label;
    const hay = `${area} ${group} ${p.name} ${p.description} ${p.searchWords.join(" ")}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

/**
 * Valid breadcrumb strings for Device Settings and Hub Settings, derived from
 * the table so tests can catch stale "Settings › ..." references.
 */
export function validBreadcrumbPrefixes(): string[] {
  const out: string[] = [];
  for (const p of SETTINGS_PAGES) {
    out.push(`${SETTINGS_AREAS[p.area].label} › ${p.name}`);
  }
  return out;
}

const VALID_PAGE_NAMES_BY_AREA: Record<SettingsArea, string[]> = {
  device: SETTINGS_PAGES.filter((p) => p.area === "device")
    .map((p) => p.name)
    .sort((a, b) => b.length - a.length),
  hub: SETTINGS_PAGES.filter((p) => p.area === "hub")
    .map((p) => p.name)
    .sort((a, b) => b.length - a.length),
};

/**
 * Finds stale "Settings › ..." references and misdirected "Device Settings › X" /
 * "Hub Settings › X" breadcrumbs whose page name does not match a real page in
 * `SETTINGS_PAGES` for that area. Ignores OS "System Settings › ..." and
 * printer-screen strings ("On the printer: Settings › ...").
 */
export function findStaleSettingsBreadcrumbs(source: string): { line: number; text: string }[] {
  const hits: { line: number; text: string }[] = [];
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.includes("Settings ›")) continue;
    let stale = false;

    // 1. Verify every "Device Settings › X" or "Hub Settings › X" names a real page in that area.
    const areaRe = /(Device|Hub) Settings ›\s*/g;
    let m: RegExpExecArray | null;
    while ((m = areaRe.exec(line)) !== null) {
      const area = m[1].toLowerCase() as SettingsArea;
      const rest = line.slice(m.index + m[0].length);
      if (/^(\.\.\.|…|\$\{|<)/.test(rest)) continue;
      const valid = VALID_PAGE_NAMES_BY_AREA[area].some((name) => {
        if (!rest.startsWith(name)) return false;
        const next = rest[name.length];
        return next === undefined || !/[A-Za-z0-9]/.test(next);
      });
      if (!valid) {
        stale = true;
        break;
      }
    }

    // 2. Flag bare "Settings › ..." (not System/Device/Hub Settings and not printer-screen strings).
    if (!stale) {
      const bareRe = /Settings ›/g;
      let bm: RegExpExecArray | null;
      while ((bm = bareRe.exec(line)) !== null) {
        const before = line.slice(0, bm.index);
        if (/(?:System|Device|Hub)\s+$/i.test(before)) continue;
        if (/printer.*Settings ›|Settings ›\s*(Network|Device|LAN Only)/i.test(line)) continue;
        stale = true;
        break;
      }
    }

    if (stale) hits.push({ line: i + 1, text: line.trim() });
  }
  return hits;
}
