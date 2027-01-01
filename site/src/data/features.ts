import { RELEASE } from "../links";

export type ScreenId =
  | "filaments"
  | "filament-spools"
  | "monitor"
  | "printers"
  | "vault"
  | "vault-model-3d"
  | "print-setup"
  | "transmogrify"
  | "enchantment-lab"
  | "lore-print-log"
  | "locations"
  | "phone-home"
  | "phone-monitor"
  | "phone-filaments";

export interface FeatureItem {
  title: string;
  summary: string;
  since: string;
  /** A page that explains it in depth. */
  more?: { href: string; label: string };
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
    lead: "Keep every spool accounted for, from the catalog entry to dry storage, sensors and slicer presets.",
    screen: "filaments",
    screenAlt: "SpoolBook My filaments screen listing spools grouped by material, color and dry storage status",
    items: [
      {
        title: "Your filaments and spools",
        summary: "Add filaments from a catalog of thousands built from OrcaSlicer and the open filament databases, or from a product barcode or product page. Track each spool as it is opened, weighed, dried, loaded and used up.",
        since: "0.3.0",
      },
      {
        title: "Locations, containers and dry boxes",
        summary: "Organize sites, rooms, shelves, portable dry boxes, dryers and powered feed units (AMS, ACE, CFS) with move history, dryer temperature limits and material storage RH targets. SpoolBook warns when a dryer runs hotter than a spool can take or a filament stays out of dry storage too long.",
        since: "0.4.0",
      },
      {
        title: "Bluetooth humidity sensors",
        summary: "Read temperature and humidity passively from Bluetooth dry-box hygrometers (including Govee, Xiaomi/PVVX and SwitchBot). Link a sensor right from its container, identify it with a quick breath test, print optional sensor QR labels and keep stable sensor IDs across computers.",
        since: "0.4.0",
      },
      {
        title: "Shopping list",
        summary: "Keep a list of filament to buy, next to what you already have. SpoolBook suggests what to add when something runs low, and links to the store.",
        since: "0.4.1",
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
    lead: "Set up projects, send prints over your local network, watch them live and record finished pictures and timelapses.",
    screen: "monitor",
    screenAlt: "SpoolBook Printer monitor showing live print progress, temperatures and loaded filament slots",
    items: [
      {
        title: "All your printers, whatever the make",
        summary: "Live status, cameras, queues, loaded spools and print logs for every printer in one app. Bambu Lab and Anycubic printers connect over your local network, and Klipper printers through Moonraker. We're adding more as fast as we can.",
        since: "0.3.0",
      },
      {
        title: "My printers",
        summary: "Pick from hundreds of printer models with their feed systems (AMS, ACE, CFS and others), dual nozzles, tool changers and build plates, plan printers marked On order, and optionally discover printers on your network.",
        since: "0.3.0",
      },
      {
        title: "Transmogrify: projects from other printers",
        summary: "Take a .3mf set up for someone else's printer and rewrite it for yours, in the Orca-family slicer you use. Models, plates, painted colors and the project's own print settings stay, each filament moves to the slot you pick, and Compare settings lets you choose values side by side. Preview the plates on your printer's bed first, then open the project in your slicer, save it as a file or add it to the Vault.",
        since: "0.3.0",
        more: { href: "/transmogrify", label: "How Transmogrify works" },
      },
      {
        title: "Enchantments and recipes",
        summary: "Add ironing, easy supports, a brim or stronger parts to any process as named bundles of settings. Stack them, save the stack as a recipe, and use it on every printer you own.",
        since: "0.3.0",
        more: { href: "/enchantments", label: "How Enchantments work" },
      },
      {
        title: "Print setup",
        summary: "Choose a printer, process, build plate and the filament in each slot, then open a ready project in your slicer. SpoolBook warns when a filament doesn't suit the plate or the feeder.",
        since: "0.3.0",
      },
      {
        title: "Print from SpoolBook",
        summary: "Send prints over your local network to Anycubic printers in LAN Mode, Bambu Lab printers in LAN Only with Developer Mode, and Klipper/Moonraker printers, with slot mapping and printer options. No cloud login.",
        since: "0.3.0",
      },
      {
        title: "Slicer bridge",
        summary: "Print from OrcaSlicer through SpoolBook with a Start print card, Filament Sync (OrcaSlicer 2.5+) that reads what is loaded, per-printer queues and watch folders for sliced files.",
        since: "0.3.0",
      },
      {
        title: "Printer monitor and all cameras",
        summary: "Watch live status, temperature history, one shared camera relay per printer and a contrast-aware filament map whose spools spin with the feed line, or open all cameras on a wall display.",
        since: "0.3.0",
      },
      {
        title: "Media: finished pictures, timelapses and video export",
        summary: "Automatically save a finished-print picture and record steady layer timelapses with frame alignment and deflicker, encoded as .m4v videos automatically. Browse photos and timelapses in Media, crop a print picture as a model cover and trim or export videos using your system's encoder.",
        since: "0.4.0",
      },
      {
        title: "Spool use and Lore",
        summary: "Takes the grams off the right spools after a print, even when the Hub runs without a window, and keeps everything in Lore: Print log with finished pictures, trouble tickets, alert history, maintenance reminders, private notes and CSV/PDF reports.",
        since: "0.4.0",
      },
      {
        title: "Spaghetti detection on your own computer",
        summary: "Camera watch looks for spaghetti, blobs and parts that came loose, using Obico's open detection model on your own computer. Pictures stay there. Alerts show on your computer and phone, and SpoolBook can pause the print if you allow it. It also detects when the plate is cleared.",
        since: "0.4.0",
      },
      {
        title: "Notifications and phone push",
        summary: "The wizard's staff lights up in the app, and Hub Settings › Notifications sends native desktop alerts, phone push alerts via ntfy (with QR code setup and optional snapshots), Pushover or webhooks — with quiet hours, rate limits and delivery logs.",
        since: "0.4.0",
      },
      {
        title: "G-code layer preview",
        summary: "Inspect sliced .gcode and .gcode.3mf files layer by layer, colored by feature or filament slot, before sending them to a printer.",
        since: "0.4.0",
      },
    ],
  },
  {
    id: "vault",
    heading: "Models (the Vault)",
    lead: "Keep every 3D model in a plain folder structure you own, with folder browsing, STEP support, revisions and slicing built in.",
    screen: "vault",
    screenAlt: "SpoolBook Vault showing saved 3D models organized by category with thumbnails and tags",
    items: [
      {
        title: "A plain-folder model store",
        summary: "Store models on your computer or NAS with one readable folder per model so you can browse them without SpoolBook. Add .3mf, STL, STEP, OBJ, folders and zips, or link folders in place.",
        since: "0.3.0",
      },
      {
        title: "Folder tree, categories and list columns",
        summary: "Browse your Vault's folder tree beside the grid or an open model, jump to what you added or edited last, drag models to move folders with undo, filter by categories, genre or scale, and resize, choose and save custom list columns.",
        since: "0.4.0",
      },
      {
        title: "STEP files built in",
        summary: "Import .step and .stp CAD files with the bundled OpenCascade converter — no separate install needed. Build projects, preview parts and rebuild meshes automatically if a STEP file changes.",
        since: "0.4.0",
      },
      {
        title: "Revisions, variants and .3mf project viewer",
        summary: "Track revisions and variants, open working copies in your slicer, inspect parts in the 3D viewer and preview multi-plate .3mf projects with real bed dimensions and mapped filament colors.",
        since: "0.4.0",
      },
      {
        title: "Slice in SpoolBook",
        summary: "Slice with OrcaSlicer right from your library with live progress and per-plate stats, then send straight to a printer. Sliced files come back into the Vault with a wrong-printer check first.",
        since: "0.3.0",
      },
      {
        title: "Painted colors and Try colors in 3D",
        summary: "See painted faces and mixed filament colors on a .3mf project in 3D, then try other colors or your own spools on it without changing the file.",
        since: "0.5.1",
      },
      {
        title: "From loose parts to a print project",
        summary: "Drop several files into one model and make a .3mf for your printer from them. Parts that don't fit together go onto as many plates as they need.",
        since: "0.5.1",
      },
      {
        title: "Copy or leave, and a Trash for whole models",
        summary: "Copy files into the model store, or leave loose parts in your own folder. Move whole models to Trash, and put them back on the Hub's computer.",
        since: "0.5.1",
      },
      {
        title: "Watchers, Model sites and Trash",
        summary: "Watch folders import new downloads into an Incoming review list, Model sites lets you browse MakerWorld, Printables and Thingiverse inside SpoolBook, and Trash lets you restore deleted Vault models and Media.",
        since: "0.4.0",
      },
    ],
  },
  {
    id: "phone",
    heading: "The Hub, other computers and phones",
    lead: "Run one Hub for your workshop, join other computers with a link and carry your spool shelf, cameras and alerts on your phone.",
    screen: "phone-home",
    screenAlt: "SpoolBook phone layout showing quick access to printers, spools and monitoring",
    items: [
      {
        title: "One Hub that keeps running",
        summary: "Run the Hub on one computer and let it keep running in the background after you close the window. Prints still close, take filament off the right spools and raise printer notices, and the Hub waits for a library on a network drive at sign-in.",
        since: "0.5.0",
      },
      {
        title: "Join from other computers",
        summary: "Pair another Mac, Windows or Linux computer once with a link to share the Hub's library, printers, cameras, 3D plate previews and filament lanes. Open Vault models in that computer's own slicer, with a backup on the Hub each time you save, and start prints there too, without typing printer access codes again. Other devices can't change the Hub's own setup.",
        since: "0.5.0",
      },
      {
        title: "Plug-ins",
        summary: "Add features, filament packs and Enchantments on the Hub's computer, and choose what each plug-in may see, change or connect to.",
        since: "0.5.1",
      },
      {
        title: "Phone companion",
        summary: "Pair your phone's browser with a QR code to scan, add, move and look up spools at the shelf, slice models and watch printers and cameras on your local network. Native iOS and Android apps are in testing.",
        since: "0.3.0",
      },
      {
        title: "Setup wizard, Device & Hub Settings and library moves",
        summary: "A guided setup wizard helps you choose a library level or join a Hub. Settings are split into Device Settings and Hub Settings, with port choices, cloud-folder awareness and a guided library move inside the app.",
        since: "0.5.0",
      },
      {
        title: "Built-in Help book and credits",
        summary: "Read step-by-step offline Help guides right inside SpoolBook, from setup and joining a Hub to fitting projects to another printer, cameras and notifications. Credits list everything SpoolBook ships.",
        since: "0.5.0",
        more: { href: "/help", label: "Read the help guides" },
      },
      {
        title: "Your own certificate and reverse proxy",
        summary: "Bring your own PEM certificate and key for browsers and reverse proxies without disturbing paired phones, with optional automatic hourly reload and expiry notices.",
        since: "0.5.0",
      },
      {
        title: "Keep this computer awake",
        summary: "Optionally keep the Hub computer awake while it is serving phones, joined computers or watching printers.",
        since: "0.4.0",
      },
      {
        title: "Home sensors",
        summary: "Read humidity and temperature per location from Homebridge, Apple Home or passive Bluetooth hygrometers.",
        since: "0.3.0",
      },
      {
        title: "OS permissions and signed updates",
        summary: "Check local network, Bluetooth and OS permissions in Device Settings › Permissions, and get notified when a signed SpoolBook update is ready on macOS, Windows or Linux.",
        since: "0.4.0",
      },
      {
        title: "Log forwarding",
        summary: "Forward workshop events to syslog or a SIEM server over UDP, TCP or TLS.",
        since: "0.4.0",
      },
    ],
  },
];
