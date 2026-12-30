import type { HelpTarget } from "./guides.pure.ts";

/**
 * Registry of every `openHelp(...)` / `<PageHelpLink />` target used from app UI screens.
 * Tested by `help.test.ts` so a renamed guide or heading fails the test suite.
 */
export const HELP_LINK_TARGETS = {
  gettingStarted: { label: "Getting started", slug: "getting-started" },
  setupWizard: { label: "Setup wizard", slug: "setup-wizard" },
  settingsIn05: { label: "Where settings moved in 0.5.0", slug: "settings-in-0-5" },
  whereFilesLive: { label: "Where files live", slug: "where-files-live" },
  cloudOrHub: { label: "Cloud folder or Hub", slug: "where-files-live", heading: "cloud-folder-or-hub" },
  moveLibrary: { label: "Move your library", slug: "move-library" },
  myFilaments: { label: "My filaments", slug: "filaments-and-spools" },
  bulkAdd: { label: "Bulk add spools", slug: "filaments-and-spools", heading: "adding-filaments-and-spools" },
  editSpools: { label: "Change several spools", slug: "filaments-and-spools", heading: "change-several-spools-at-once" },
  scanStation: { label: "Scan station", slug: "filaments-and-spools", heading: "scan-station" },
  myPrinters: { label: "My printers", slug: "printers-and-monitor", heading: "my-printers" },
  printerMonitor: { label: "Printer monitor", slug: "printers-and-monitor", heading: "printer-monitor" },
  presets: { label: "Print setup", slug: "presets" },
  fitProjectToPrinter: { label: "Print setup › Start from › Existing project (.3mf)…", slug: "fit-project-to-printer" },
  vault: { label: "Vault", slug: "vault-and-models" },
  modelSites: { label: "Model sites", slug: "vault-and-models", heading: "model-sites" },
  trash: { label: "Trash", slug: "vault-and-models", heading: "trash" },
  mediaAndTimelapses: { label: "Media", slug: "media-and-timelapses" },
  loreAndReports: { label: "Lore", slug: "lore-and-reports" },
  locations: { label: "Locations", slug: "places-and-shopping", heading: "locations" },
  shopping: { label: "Shopping", slug: "places-and-shopping", heading: "shopping-list" },
  labelsAndNfc: { label: "Labels", slug: "labels-and-nfc" },
  connectPrinter: { label: "Printers › Live status", slug: "connect-a-printer" },
  tryPrinter: { label: "Printers › Printer check", slug: "try-an-untested-printer" },
  printFromOrcaslicer: { label: "Printers › Send from your slicer", slug: "print-from-orcaslicer" },
  phoneNotifications: { label: "Hub Settings › Notifications", slug: "phone-notifications" },
  phoneAndHub: { label: "Hub Settings › Overview", slug: "phone-and-hub" },
  keepHubRunning: { label: "Keep the Hub running", slug: "keep-hub-running" },
  awayFromHomeTailscale: { label: "Hub Settings › Paired devices", slug: "away-from-home-tailscale" },
  connectComputerToHub: { label: "Device Settings › Hub connection", slug: "connect-computer-to-hub" },
  changeHubPorts: { label: "Hub Settings › Advanced services", slug: "change-hub-ports" },
  useOwnCertificate: { label: "Hub Settings › Advanced services", slug: "use-own-certificate" },
  reverseProxy: { label: "Hub Settings › Advanced services", slug: "reverse-proxy" },
  plugins: { label: "Hub Settings › Plug-ins", slug: "plug-ins" },
  tryColors: { label: "Try colors", slug: "vault-and-models", heading: "try-colors-on-a-project" },
  credits: { label: "Credits", slug: "credits" },
} as const satisfies Record<string, HelpTarget>;
