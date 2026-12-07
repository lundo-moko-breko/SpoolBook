# SpoolBook

*Your filament spellbook.*

SpoolBook keeps track of your 3D printing filament: every spool you own, where it is, what's loaded in which printer, and the slicer settings that work for it. It's a desktop app for macOS and Windows, with a phone companion for scanning spools at the shelf.

> **Early days.** SpoolBook is under active development and changes fast. It's usable, but expect rough edges, and back up your library folder.

![My filaments: spools by material, with colors, where each spool is and how long it's been out of dry storage](docs/images/my-filaments.png)

## What it does

- **Your filaments and spools.** Add filaments from a catalog of thousands (built from OrcaSlicer and the open filament databases), or from a product barcode or product page. Each spool is tracked on its own: opened, weighed, dried, loaded, used up. Costs and notes are optional.
- **Locations.** Sites, rooms, shelves, dry boxes and printer slots, so you can always find a spool. SpoolBook nudges you when an open spool has been out of dry storage too long for its material.
- **Printers.** Pick yours from 459 models, with their feed systems (AMS, ACE, CFS and others), nozzles and plates. Optionally find printers on your network.
- **Slicer presets.** Write tuned filament presets into Orca-family slicers (OrcaSlicer, Bambu Studio, Creality Print, Anycubic Slicer Next, Elegoo Slicer and others), and pull back presets you made there. A guided calibration walks you through temperature, flow and pressure advance tests and keeps the results.
- **Labels.** Print QR labels on common sticker sheets (Avery and A4) or label printers, design your own label templates, and set up any sheet layout. Labels are optional: nothing needs one.
- **NFC tags.** Write OpenSpool or Anycubic ACE tags for your spools from the phone, and use a maker's own chip (like Anycubic's) to identify a spool without a sticker.
- **Phone and Hub.** Turn on the Hub on one computer and pair your phone with a QR code. Then scan, add, move and look up spools from the phone. An iPhone app adds NFC.
- **Home sensors.** Read humidity and temperature from Homebridge or Apple Home, per location.

| Label templates | On the phone |
|---|---|
| ![The label template editor, with a round label showing the filament name around the edge](docs/images/label-templates.png) | ![The phone layout, showing printers with their loaded spools](docs/images/phone.png) |

## Getting started

Download the latest preview from [Releases](https://github.com/lundo-moko-breko/SpoolBook/releases): a `.dmg` for Mac (Apple silicon and Intel), an installer for Windows, and an AppImage or `.deb` for Linux. Previews are early builds, so back up your library folder. You can also build it from source (below). The [getting started guide](docs/guide/getting-started.md) walks through the first library, filaments and spools.

More guides:

- [Phone and the Hub](docs/guide/phone-and-hub.md)
- [Labels and NFC tags](docs/guide/labels-and-nfc.md)
- [Slicer presets](docs/guide/presets.md)

## Your data

Your library is a folder of plain JSON files that you choose: on your computer, a NAS, or a cloud-synced folder (iCloud Drive, OneDrive, Google Drive, Dropbox). Nothing is sent anywhere unless you turn it on. Optional connections (the Hub, network printer discovery, home sensors) are off until you switch them on.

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
| `crates/spoolbook-core` | The logic: library storage, record types, catalog layers, OrcaSlicer profile import. `cargo test` runs without a UI |
| `crates/spoolbook-cli` | `spoolbook` command line: `import-orca`, `check-lore`, `dump-lore` |
| `crates/spoolbook-hub` | The Hub: serves the app to phones on your network, with pairing |
| `crates/spoolbook-*` | Helpers: code and label reading, sensors, slicers, network discovery |
| `app/` | React + TypeScript UI (Vite), and the Tauri shell in `app/src-tauri` |
| `ios/` | The iPhone app (XcodeGen): the Hub's app in a web view, plus camera and NFC |
| `lore/` | Bundled catalog data: printers and filaments from OrcaSlicer, and community sets |
| `docs/` | Guides, the design spec ([SPEC.md](docs/SPEC.md)) and research notes |

For quick UI work in a browser, without Tauri: `cargo run -p spoolbook-cli -- dump-lore lore /tmp/sb-preview`, then `SPOOLBOOK_PREVIEW_DIR=/tmp/sb-preview npm run dev` in `app/` and open http://localhost:1420. Changes aren't saved in this mode.

## The names

SpoolBook uses plain words for everyday things (filament, printer, spool) and a few spellbook names for its own features:

| Name | Means |
|---|---|
| **Lore** | The catalog: what SpoolBook knows about materials, printers and slicers |
| **Cast** / **Pull** | Write presets into a slicer / bring presets back from one |
| **Attunement** | Your calibration results for a printer, filament and nozzle |
| **Rune** | An NFC tag on a spool |
| **Familiar** | A small helper program or device that reports to SpoolBook (an Apple Home reader, a sensor) |
| **Scroll** | A shareable bundle of filaments, presets or calibrations (planned) |

## Contributing

Issues and ideas are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## Credits

SpoolBook builds on OrcaSlicer, the Open Filament Database, SpoolmanDB, OpenPrintTag and more. See [CREDITS.md](CREDITS.md), and [docs/ECOSYSTEM.md](docs/ECOSYSTEM.md) for related projects and how SpoolBook works with them.

## License

SpoolBook is licensed under the [GNU Affero General Public License v3.0](LICENSE). It includes printer and filament profiles from [OrcaSlicer](https://github.com/SoftFever/OrcaSlicer), also AGPL-3.0.
