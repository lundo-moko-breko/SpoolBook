# SpoolBook

*Your filament spellbook.* Website: [spoolbook.net](https://spoolbook.net) · Help: [spoolbook.net/help](https://spoolbook.net/help)

SpoolBook keeps track of your 3D printing: every spool you own, where it is, what's loaded in which printer, the slicer settings that work for it, and the models you print. It can set up a project for a printer, slice it, send it to the printer over your network, watch the print live, save finished pictures and timelapses, and take the grams off the right spools. It's a desktop app for macOS, Windows and Linux, with a phone companion for scanning spools at the shelf and watching prints.

> **Early days.** SpoolBook is under active development and changes fast. It's usable, but expect rough edges, and back up your library folder.

![My filaments: spools by material, with colors, where each spool is and how long it's been out of dry storage](docs/images/my-filaments.png)

## What it does

**Filament and storage**
- **Your filaments and spools.** Add filaments from a catalog of thousands (built from OrcaSlicer and the open filament databases), or from a product barcode or product page. Each spool is tracked on its own: opened, weighed, dried, loaded, used up. Costs and notes are optional.
- **Locations, containers and dry boxes.** Organize sites, rooms, shelves, portable dry boxes, filament dryers and powered feed units (AMS, ACE, CFS) with move history, dryer temperature limits and material storage humidity targets. SpoolBook nudges you when an open spool has been out of dry storage too long or a dryer runs hotter than a spool can handle.
- **Bluetooth humidity sensors.** Passively read temperature and humidity from Bluetooth dry-box hygrometers (Govee, Xiaomi/PVVX, SwitchBot), link a sensor from its container with a quick breath test, print optional sensor QR labels, and keep stable sensor IDs across computers.
- **Slicer presets.** Write tuned filament presets into Orca-family slicers (OrcaSlicer, Bambu Studio, Creality Print, Anycubic Slicer Next, Elegoo Slicer and others), and pull back presets you made there. A guided calibration walks you through temperature, flow and pressure advance tests and keeps the results per printer and nozzle.
- **Shopping list.** Keep a list of filament to buy, next to what you already have, with suggestions when something runs low and store links.
- **Labels and NFC tags.** Print QR labels on common sticker sheets (Avery and A4) or label printers, with your own templates. Write OpenSpool or Anycubic ACE tags from the phone, or use a maker's own chip to identify a spool. Labels are optional: nothing needs one.

**Printers and printing**
- **My printers.** Pick yours from hundreds of models, with their feed systems (AMS, ACE, CFS and others), heads and nozzles (dual nozzles, tool changers, INDX, nozzle changers) and plates. Plan printers marked On order, and optionally find printers on your network.
- **Print setup, Enchantments and Transmogrify.** Choose a printer, process, build plate, filament for each slot and quick Enchantments (bed adhesion brims, mouse ears, fuzzy skin, draft shield and more), and open a new project in your slicer. **Transmogrify** takes an existing `.3mf` and sets it up for another printer, mapping only the filaments the model uses.
- **Print from SpoolBook.** Send prints over your local network to Anycubic printers (LAN Mode), Bambu Lab printers (LAN Only with Developer Mode) and Klipper printers (Moonraker), with slot mapping and printer options. No cloud login.
- **Slicer bridge.** Print from OrcaSlicer through SpoolBook: a Start print card opens (also in Orca's Device tab), and Orca's Filament Sync (2.5+) reads what's loaded. Per-printer queues and watch folders for sliced files.
- **Printer monitor and camera watch.** Live status, temperature history, one shared camera relay per printer, a contrast-aware filament map whose spools spin with the feed line, and all cameras on one screen. Local spaghetti detection (using Obico's open model on your own computer) alerts you or pauses if you allow it, and detects when the plate is cleared.
- **Media: finished pictures, timelapses and video export.** Automatically save a finished-print picture, record steady layer timelapses with frame alignment and deflicker, crop print pictures as model covers, trim timelapses and export `.m4v` videos using your system's encoder.
- **G-code layer preview.** Inspect sliced `.gcode` and `.gcode.3mf` files layer by layer before sending them to a printer.
- **Lore and notifications.** Takes the grams off the right spools after a print and keeps **Lore** together: Print log with finished pictures, trouble tickets, alert history, maintenance reminders, private notes, CSV/PDF reports and built-in offline Help. Get alerts from the glowing wizard's staff in the app, native desktop notifications, phone push via **ntfy** (QR code setup), Pushover or webhooks — with quiet hours and delivery logs.

**Models (the Vault)**
- **A plain-folder model store** in a folder you choose (your computer, a NAS), one folder per model with readable file names, so you can browse it without SpoolBook. Add `.3mf`, STL, STEP, OBJ, folders and zips, start an empty model from just a name, or link folders that stay where they are.
- **Folder tree, categories and list columns.** Browse your store's folder tree beside the grid or an open model, drag models between folders with undo, filter by category/genre/scale, and resize, choose and save custom list columns.
- **STEP files built in.** Import `.step` and `.stp` CAD files with the bundled OpenCascade converter (no separate install needed) with automatic mesh rebuilds when a file changes.
- **Revisions, variants and `.3mf` project viewer.** Track revisions and variants, open working copies in a slicer, inspect parts in the 3D viewer and preview multi-plate `.3mf` projects with real bed dimensions and filament colors.
- **Slice in SpoolBook** with OrcaSlicer (live progress and per-plate stats), then print. Sliced files come back into the Vault with a wrong-printer check first.
- **Watchers, Model sites and Trash.** Watch folders add new downloads into an Incoming review list, Model sites lets you browse MakerWorld, Printables and Thingiverse inside SpoolBook, and Trash lets you restore deleted Vault models and Media.

**Phone and home**
- **Phone and Hub.** Turn on the Hub on one computer and pair your phone's browser with a QR code to scan, add, move and look up spools, slice models and watch printers from the shelf. Native iOS and Android apps are in testing.
- **Home sensors, OS permissions and updates.** Read humidity and temperature from Homebridge, Apple Home or Bluetooth hygrometers. Keep the Hub computer awake while serving phones or watching printers, check OS permissions in **Settings › This computer**, forward events to syslog/SIEM, and check for signed SpoolBook updates.

| Printer monitor | Vault | On the phone |
|---|---|---|
| ![Printer monitor showing live print progress, temperatures, camera and loaded filament slots](docs/images/printer-monitor.png) | ![Vault showing 3D models organized by category with thumbnails and tags](docs/images/vault.png) | ![The phone layout, showing printers with their loaded spools](docs/images/phone.png) |

## Getting started

Download the latest preview from [Releases](https://github.com/lundo-moko-breko/SpoolBook/releases) or [spoolbook.net](https://spoolbook.net):

- **macOS:** Universal `.dmg` (Apple silicon and Intel), signed and notarized by Apple.
- **Windows:** 64-bit `.exe` or `.msi` installer (not code-signed yet; if Windows SmartScreen warns about an unknown publisher, choose *More info* › *Run anyway*).
- **Linux** (64-bit Intel/AMD and ARM64): `.AppImage` (make executable and run), `.deb`, or the Debian/Ubuntu `apt` repository below.

Back up your library folder before trying a new preview. You can also build from source (below).

### Debian and Ubuntu: install with apt

On 64-bit Intel, AMD or ARM (`arm64`) computers with Debian 12, Ubuntu 22.04 or newer (and distros based on them), add the SpoolBook repository once:

```sh
sudo wget -O /etc/apt/keyrings/spoolbook.asc https://spoolbook.net/linux/apt/spoolbook.asc
sudo wget -O /etc/apt/sources.list.d/spoolbook.sources https://spoolbook.net/linux/apt/spoolbook.sources
sudo apt update && sudo apt install spool-book
```

New releases then arrive with your normal updates (`sudo apt update && sudo apt upgrade`). Already installed the `.deb` by hand? The same commands switch it to apt and keep your settings.

To remove SpoolBook and the repository:

```sh
sudo apt remove spool-book
sudo rm /etc/apt/sources.list.d/spoolbook.sources /etc/apt/keyrings/spoolbook.asc
```

### Help and guides

All guides are available online at [spoolbook.net/help](https://spoolbook.net/help) and offline inside SpoolBook under **Lore › Help**:

- [Getting started](docs/guide/getting-started.md) — Install, library folder, first printer, spools and phone pairing
- [Connect a printer](docs/guide/connect-a-printer.md) — Bambu Lab, Anycubic LAN Mode and Klipper/Moonraker setup
- [Print from OrcaSlicer](docs/guide/print-from-orcaslicer.md) — Slicer keys, Filament Sync, supported printers and watch folders
- [Phone and the Hub](docs/guide/phone-and-hub.md) — Turn on the Hub, pair phones and trust the certificate
- [Phone notifications with ntfy](docs/guide/phone-notifications.md) — Push alerts, quiet hours, Pushover and webhooks
- [Reach SpoolBook away from home with Tailscale](docs/guide/away-from-home-tailscale.md) — Access your Hub and alerts off your home Wi-Fi
- [Labels and NFC tags](docs/guide/labels-and-nfc.md) — QR sticker sheets, label printers and NFC tags
- [Slicer presets](docs/guide/presets.md) — Cast, Pull and guided calibration
- [Bluetooth hygrometers](docs/guide/ble-hygrometers.md) — Dry-box temperature and humidity sensors

## Your data

Your library is a folder of plain files that you choose: on your computer, a NAS, or a cloud-synced folder (iCloud Drive, OneDrive, Google Drive, Dropbox). Once a day SpoolBook checks for a new version, which you can turn off in Settings. Nothing else is sent anywhere unless you turn it on. Secrets (printer access codes, notification tokens and Hub keys) stay in your computer's OS keychain and are never written into the library folder. Optional connections (the Hub, network printer discovery, home sensors) are off until you switch them on.

## Building from source

Needs Rust (1.92+) and Node.js (20+). On Linux, also Tauri's [system packages](https://v2.tauri.app/start/prerequisites/).

```sh
cd app
npm install
npm run tauri dev        # the desktop app, with hot reload
npm run tauri build      # a release .app / .dmg (macOS) or .msi / .exe (Windows)
```

| Folder | What's there |
|---|---|
| `crates/spoolbook-core` | The logic: library storage, SQLite index, record types, catalog layers, OrcaSlicer profile import. `cargo test` runs without a UI |
| `crates/spoolbook-cli` | `spoolbook` command line: `import-orca`, `check-lore`, `dump-lore`, `sensors ble-scan` |
| `crates/spoolbook-hub` | The Hub: serves the app to phones on your network, with pairing, camera relay and the slicer bridge |
| `crates/spoolbook-vault` | The Vault: model store, revisions, working copies, watchers, Trash |
| `crates/spoolbook-step` | Standalone OpenCascade STEP-to-STL converter bundled as a sidecar |
| `crates/spoolbook-*` | Helpers: code and label reading, sensors, slicers, printer connections (scrying), network discovery, camera watch |
| `app/` | React + TypeScript UI (Vite), and the Tauri shell in `app/src-tauri` |
| `ios/` | The iPhone app (XcodeGen): the Hub's app in a web view, plus camera and NFC |
| `android/` | The Android app: Hub web view, camera and NFC (in testing) |
| `site/` | The [spoolbook.net](https://spoolbook.net) static website (Astro) |
| `lore/` | Bundled catalog data: printers, filaments and dryers/storage units |
| `docs/` | Guides, the design spec ([SPEC.md](docs/SPEC.md)) and research notes |

For quick UI work in a browser, without Tauri: `cargo run -p spoolbook-cli -- dump-lore lore /tmp/sb-preview`, then `SPOOLBOOK_PREVIEW_DIR=/tmp/sb-preview npm run dev` in `app/` and open `http://localhost:1420`. Changes aren't saved in this mode.

## The names

SpoolBook uses plain words for everyday things (filament, printer, spool) and a few spellbook names for its own features:

| Name | Means |
|---|---|
| **Lore** | The workshop's memory: Print log, tickets, alerts, maintenance reminders, notes, reports, catalog data and built-in Help |
| **Cast** / **Pull** | Write presets into a slicer / bring presets back from one |
| **Attunement** | Your calibration results for a printer, filament and nozzle |
| **Enchantments** | Quick print adjustments (brims, mouse ears, fuzzy skin, draft shield and more) |
| **Rune** | An NFC tag on a spool |
| **Familiar** | A small helper program or device that reports to SpoolBook (an Apple Home reader, a sensor) |
| **Vault** | Your model store: models, their files, revisions and projects |
| **Transmogrify** | Set up an existing project for another printer |
| **Scroll** | A shareable bundle of filaments, presets or calibrations (planned) |

## Contributing

Issues and ideas are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## Credits

SpoolBook builds on OrcaSlicer, the Open Filament Database, SpoolmanDB, OpenPrintTag, OpenCascade, Obico's open detection model and more. See [CREDITS.md](CREDITS.md), and [docs/ECOSYSTEM.md](docs/ECOSYSTEM.md) for related projects and how SpoolBook works with them.

## License

SpoolBook is licensed under the [GNU Affero General Public License v3.0](LICENSE), with an [exception](LICENSE-APP-STORES.md) that lets the phone apps be offered in app stores. It includes printer and filament profiles from [OrcaSlicer](https://github.com/SoftFever/OrcaSlicer), also AGPL-3.0.
