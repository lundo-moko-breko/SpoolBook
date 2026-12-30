/**
 * Short help for each panel: what it's for and how to use it. Kept here, as
 * data, so the same text can feed a Help page later.
 */
export interface PanelHelp {
  title: string;
  about: string;
  steps: string[];
}

export const PRESETS_HELP: Record<string, PanelHelp> = {
  print: {
    title: "Print",
    about: "Opens your slicer with a new, empty project: your printer, process and filaments already set up. Nothing is saved into the slicer unless you tick the box.",
    steps: [
      "Pick the printer, then a process (or one of your recipes) and any enchantments.",
      "Check each slot: it starts from what's loaded. Change a slot to what you plan to load, and pick its preset.",
      "Open in your slicer, then add your models.",
      "Have a project made for another printer? Start from › Existing project (.3mf): match its filaments to your slots (the model's parts and paint move to the slot you pick; each slot keeps its own filament), keep the file's own print settings or start with one of your printer's processes, and SpoolBook writes a transmogrified copy next to it (the original stays as it was).",
      "Bambu-family slicers show a one-time “Customized Preset” notice for filaments the project carries that the slicer doesn't have yet. It's a safety check, not a problem: tick “Also add these presets” to avoid it, or “Don't show again” in the slicer.",
    ],
  },
  overview: {
    title: "Filaments",
    about: "Your filament presets, by filament line: which printers and slicers have one, and which filaments you own still need one.",
    steps: [
      "Use the views to find filaments with presets, ones in stock without, or what's loaded now.",
      "Make a preset for a printer: SpoolBook makes a version for each slicer you use with it.",
      "Attune a preset to calibrate it for your printer and nozzle.",
    ],
  },
  attune: {
    title: "Attune",
    about: "Calibrates a filament on one printer. Values that depend on the nozzle (flow, pressure advance) are kept per nozzle; the rest apply to the whole printer.",
    steps: ["Run a test print, or follow your slicer's own calibration.", "Enter what you measured.", "Presets and projects use it from then on."],
  },
  tune: {
    title: "Make a filament preset",
    about: "Builds a preset for a filament on a printer, from the slicer's own or from a generic one, then makes it for each slicer you use with that printer.",
    steps: ["Pick the printer first, then the filament.", "Pick a style (Balanced, Fast, Slow high quality…).", "Save; change any value later on its workbench."],
  },
  recipes: {
    title: "Enchantments",
    about: "Process add-ons you can stack on any process: ironing, easier supports, cleaner colors and more. Name a process plus enchantments to keep it as a recipe.",
    steps: [
      "Open an enchantment to see and change its settings, or tune it per printer.",
      "In the lab, pick a base process and enchantments; SpoolBook warns when they clash.",
      "Use a recipe from the Print tab, or cast it to all your slicers.",
    ],
  },
  check: {
    title: "Slicers",
    about: "What SpoolBook put into your slicers, and how your library compares with them.",
    steps: [
      "Added by SpoolBook: take presets out to keep the slicer's lists short, or put them back.",
      "Compare: see what differs between the library and each slicer.",
      "Slicers and bring in: pull presets from a slicer into the library.",
    ],
  },
};

export type HelpTopic = {
  id: string;
  title: string;
  body: string; /* plain text, \n\n = paragraph */
  tags?: string[];
};

export const HELP_TOPICS: HelpTopic[] = [
  {
    id: "what-lore-is",
    title: "What Lore is",
    body:
      "Lore is your workshop logbook. It gathers your print log, open and past alerts, printer tickets, maintenance reminders, private notes, and reports in one place.\n\n" +
      "It also holds the Sources, Filaments, and Printers catalogs, plus this Help tab whenever you need a quick answer.",
    tags: ["lore", "logbook", "prints", "alerts", "tickets", "maintenance", "notes", "reports", "sources"],
  },
  {
    id: "print-log",
    title: "Print log",
    body:
      "The print log records each print from your monitored printers along with print time, filament used, your verdict, and notes.\n\n" +
      "When Camera watch is on, SpoolBook also saves a finished-print picture to your library when a print ends and shows a thumbnail right on the print entry (click to zoom).",
    tags: ["print log", "prints", "picture", "photo", "finished", "camera watch", "verdict", "thumbnail"],
  },
  {
    id: "wizard-icon-lore-drawer",
    title: "The wizard icon and the Lore drawer",
    body:
      "Clicking the wizard icon in the top bar opens the Lore drawer for whatever printer, filament, or page you are looking at. You can also open or close the drawer from anywhere with ⌘L (or Ctrl+L on Windows and Linux).\n\n" +
      "To see every alert across the whole workshop, click All notifications in the drawer to jump straight to Lore › Alerts.",
    tags: ["wizard", "icon", "bell", "drawer", "sidebar", "shortcut", "cmd+l", "all notifications", "alerts"],
  },
  {
    id: "macos-local-network",
    title: "Printers show \"Can't reach it\" or \"macOS is blocking SpoolBook\"",
    body:
      "macOS needs Local Network permission before SpoolBook can talk to printers on your network. Open System Settings › Privacy & Security › Local Network, turn SpoolBook on, and reopen SpoolBook.\n\n" +
      "On macOS 27.2 and later, if the list has stale SpoolBook entries, remove them with the − button, then reopen SpoolBook and click Allow when macOS asks again.",
    tags: ["printers", "offline", "can't reach it", "macos", "local network", "privacy", "permission", "blocked", "27.2", "lan"],
  },
  {
    id: "phone-and-hub",
    title: "Using SpoolBook on your phone",
    body:
      "Your phone connects to the Hub running inside SpoolBook on your computer (Mac, Windows, or Linux) rather than talking to printers directly. Pair your phone from Hub Settings › Paired devices › \"Pair a phone, tablet or Familiar\" so it shares the same library.\n\n" +
      "The computer running the Hub needs to stay on and be able to reach your printers for live status, cameras, and updates to come through.",
    tags: ["phone", "mobile", "iphone", "android", "hub", "pair", "pairing", "sync", "devices", "familiar"],
  },
  {
    id: "syslog-siem",
    title: "Sending logs to a syslog or SIEM server",
    body:
      "SpoolBook can forward alerts, tickets, maintenance events, prints, and Hub audit logs to a log server (syslog or SIEM). Open Hub Settings › Plug-ins on the Hub computer to set the destination host, port, and transport.\n\n" +
      "Log forwarding is configured on the Hub computer under Hub Settings › Plug-ins and stays off until you turn it on there.",
    tags: ["syslog", "siem", "logs", "forwarding", "audit", "integrations", "settings"],
  },
  {
    id: "os-permissions",
    title: "Checking this computer's permissions and system settings",
    body:
      "Open Device Settings › Permissions on the Mac, Windows, or Linux machine running SpoolBook to see what the operating system lets SpoolBook do, including Local Network access, Keychain entries, Notifications, Camera, Open at login, firewall ports, and installed background helpers.\n\n" +
      "Each check shows whether it is working or needs attention, explains how to fix it, and gives an Open settings button where the system provides a direct link. This tab is only shown on the computer itself, not on a paired phone.",
    tags: ["this computer", "permissions", "os", "system settings", "local network", "keychain", "notifications", "camera", "firewall", "familiar", "login"],
  },
  {
    id: "keep-awake",
    title: "Keeping this computer awake while it's the Hub",
    body:
      "Turn on Keep this computer awake while it's the Hub in Hub Settings › Overview to prevent system sleep while this computer is sharing your library. Your display can still sleep normally.\n\n" +
      "Keep awake is off by default, stored per computer, and only activates while the Hub is running. Turning the Hub off or quitting SpoolBook releases it immediately. On a laptop, closing the lid can still put the computer to sleep (on macOS, unless plugged in with an external display).",
    tags: ["keep awake", "sleep", "power", "hub", "this computer", "lid", "laptop", "pmset", "systemd-inhibit"],
  },
];

/** Case-insensitive search across title, body, and tags. */
export function filterHelpTopics(topics: readonly HelpTopic[], query: string): HelpTopic[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...topics];
  return topics.filter((t) => {
    const hay = `${t.title}\n${t.body}\n${(t.tags ?? []).join(" ")}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
