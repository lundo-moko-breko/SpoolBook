import { RELEASE } from "../links";

export type ScreenId =
  | "filaments"
  | "filament-spools"
  | "monitor"
  | "printers"
  | "vault"
  | "vault-model-3d"
  | "print-setup"
  | "lore-print-log"
  | "locations"
  | "phone-home"
  | "phone-monitor"
  | "phone-filaments";

export interface FeatureItem {
  title: string;
  summary: string;
  since: string;
}

export interface FeatureGroup {
  id: string;
  heading: string;
  lead: string;
  screen: ScreenId;
  screenAlt: string;
  items: FeatureItem[];
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function isComingSoon(since: string, release: string = RELEASE): boolean {
  return compareVersions(since, release) > 0;
}

export const FEATURE_GROUPS: FeatureGroup[] = [
  {
    id: "filament",
    heading: "Filament",
    lead: "Keep every spool accounted for, from the catalog entry to the shelf and slicer preset.",
    screen: "filaments",
    screenAlt: "SpoolBook My filaments screen listing spools grouped by material, color and dry storage status",
    items: [
      {
        title: "Your filaments and spools",
        summary: "Add filaments from a catalog of thousands built from OrcaSlicer and the open filament databases, or from a product barcode or product page. Track each spool as it is opened, weighed, dried, loaded and used up.",
        since: "0.3.0",
      },
      {
        title: "Locations",
        summary: "Organize sites, rooms, shelves, dry boxes and printer slots so you can find any spool. SpoolBook nudges you when an open spool has been out of dry storage too long for its material.",
        since: "0.3.0",
      },
      {
        title: "Slicer presets",
        summary: "Write tuned filament presets into Orca-family slicers (OrcaSlicer, Bambu Studio, Creality Print, Anycubic Slicer Next, Elegoo Slicer and others) and pull back presets you made there. Guided calibration walks through temperature, flow and pressure advance tests per printer and nozzle.",
        since: "0.3.0",
      },
      {
        title: "Labels and NFC tags",
        summary: "Print QR labels on common Avery and A4 sticker sheets or label printers with your own templates. Write OpenSpool or Anycubic ACE tags from a phone, or read a maker's chip. Labels stay optional.",
        since: "0.3.0",
      },
    ],
  },
  {
    id: "printers",
    heading: "Printers and printing",
    lead: "Set up projects, send prints over your local network, watch them live and deduct the grams afterward.",
    screen: "monitor",
    screenAlt: "SpoolBook Printer monitor showing live print progress, temperatures and loaded filament slots",
    items: [
      {
        title: "All your printers, whatever the make",
        summary: "Live status, cameras, queues, loaded spools and print logs for every printer in one app. Bambu Lab and Anycubic printers connect over your local network, and Klipper printers through Moonraker. We're adding more as fast as we can.",
        since: "0.3.0",
      },
      {
        title: "Printers",
        summary: "Pick from hundreds of printer models with their feed systems (AMS, ACE, CFS and others), dual nozzles, tool changers and build plates, with optional local network discovery.",
        since: "0.3.0",
      },
      {
        title: "Print setup and Transmogrify",
        summary: "Choose a printer, process, build plate and filament for each slot and open a new project in your slicer. Transmogrify adapts an existing .3mf for another printer, mapping only the filaments the model uses.",
        since: "0.3.0",
      },
      {
        title: "Print from SpoolBook",
        summary: "Send prints over your local network to Anycubic printers in LAN Mode and Bambu Lab printers in LAN Only with Developer Mode, with slot mapping and printer options. No cloud login.",
        since: "0.3.0",
      },
      {
        title: "Slicer bridge",
        summary: "Print from OrcaSlicer through SpoolBook with a Start print card, Filament Sync that reads what is loaded, per-printer queues and watch folders for sliced files.",
        since: "0.3.0",
      },
      {
        title: "Monitor and all cameras",
        summary: "Watch live status, temperature history, cameras and a filament map showing which spool feeds which nozzle, or open all cameras on a wall display.",
        since: "0.3.0",
      },
      {
        title: "Spool use and print log",
        summary: "Takes the grams off the right spools after a print, and keeps a log of what worked and what didn't.",
        since: "0.3.0",
      },
      {
        title: "Lore",
        summary: "The workshop's memory: the print log with finished-print pictures, plus tickets, alerts, maintenance reminders, notes and reports in one place.",
        since: "0.4.0",
      },
      {
        title: "Spaghetti detection on your own computer",
        summary: "Camera watch looks for spaghetti, blobs and parts that came loose, using Obico's open detection model on your own computer. Pictures stay there. Alerts show on your computer and phone, and SpoolBook can pause the print if you allow it. It also checks that the plate is clear.",
        since: "0.4.0",
      },
      {
        title: "Notifications",
        summary: "The wizard's staff lights up when a print finishes, fails or needs you.",
        since: "0.4.0",
      },
      {
        title: "G-code layer preview",
        summary: "Inspect sliced .gcode and .gcode.3mf files layer by layer before sending them to a printer.",
        since: "0.4.0",
      },
    ],
  },
  {
    id: "vault",
    heading: "Models (the Vault)",
    lead: "Keep every 3D model in a plain folder structure you own, with revisions, parts and slicing built in.",
    screen: "vault",
    screenAlt: "SpoolBook Vault showing saved 3D models organized by category with thumbnails and tags",
    items: [
      {
        title: "A plain-folder model store",
        summary: "Store models on your computer or NAS with one readable folder per model so you can browse them without SpoolBook. Add .3mf, STL, STEP, OBJ, folders and zips, or link folders in place.",
        since: "0.3.0",
      },
      {
        title: "Revisions, variants and 3D viewer",
        summary: "Track revisions and variants, open working copies in your slicer, browse parts and inspect models in the built-in 3D viewer.",
        since: "0.3.0",
      },
      {
        title: ".3mf project viewer",
        summary: "Inspect multi-plate .3mf projects with real bed dimensions and mapped filament colors before printing.",
        since: "0.4.0",
      },
      {
        title: "Slice in SpoolBook",
        summary: "Slice with OrcaSlicer and send straight to a printer. Sliced files come back into the Vault with a wrong-printer check first.",
        since: "0.3.0",
      },
      {
        title: "Watchers and model sites",
        summary: "Watch folders automatically import new downloads into an Incoming review list, or browse MakerWorld, Printables and Thingiverse inside SpoolBook with the source page kept.",
        since: "0.3.0",
      },
    ],
  },
  {
    id: "phone",
    heading: "Phone and home",
    lead: "Carry your spool shelf and printer status in your pocket on your local network.",
    screen: "phone-home",
    screenAlt: "SpoolBook phone layout showing quick access to printers, spools and monitoring",
    items: [
      {
        title: "Phone and Hub",
        summary: "Turn on the Hub on one computer and pair your phone's browser with a QR code to scan, add, move and look up spools and watch printers from the shelf. Native phone apps are in testing.",
        since: "0.3.0",
      },
      {
        title: "Keep this computer awake",
        summary: "Optionally keep the Hub computer awake while it is serving phones or watching printers.",
        since: "0.4.0",
      },
      {
        title: "Home sensors",
        summary: "Read humidity and temperature per location from Homebridge or Apple Home.",
        since: "0.3.0",
      },
      {
        title: "Log forwarding",
        summary: "Forward workshop events to syslog or a SIEM server over UDP, TCP or TLS.",
        since: "0.4.0",
      },
    ],
  },
];
