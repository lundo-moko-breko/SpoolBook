# Related projects

Open projects SpoolBook works with, learns from or reuses, so we cooperate
instead of reinventing. One row per project; keep it current. Licenses were
read from each project's GitHub page on 2026-12-07; "check" means not
confirmed yet. Where we reuse data or code, the project is also credited in
[CREDITS.md](../CREDITS.md).

| Project | License | What it is | How SpoolBook relates | Status |
|---|---|---|---|---|
| [Spoolman](https://github.com/Donkie/Spoolman) | MIT | Self-hosted spool inventory server with a REST API; Moonraker and OctoPrint report filament use to it | Optional two-way backend (SPEC §3b); the Hub may offer a Spoolman-compatible API subset when no real Spoolman is set | Planned |
| [SpoolmanDB](https://github.com/Donkie/SpoolmanDB) | MIT | Community filament catalog | Catalog source, imported and credited | In use |
| [Open Filament Database](https://github.com/OpenFilamentCollective/open-filament-database) | MIT | Community filament catalog with colors, sizes, barcodes | Catalog source | In use |
| [OpenPrintTag](https://github.com/OpenPrintTag) and its database | check | NFC-V filament tag format (Prusa-led) and package catalog | Tag format to read and write; catalog source | Format planned |
| [OpenSpool](https://openspool.io) ([source](https://github.com/spuder/OpenSpool), [ESPHome page](https://devices.esphome.io/devices/openspool)) | Apache-2.0 software, CERN-OHL-S-2.0 hardware, CC-BY-4.0 docs | NTAG filament tag format, and an ESP32 reader that sets Bambu AMS slots | Tag format we read and write | In use |
| TigerTag | check | NFC filament tag format | Tag format to read and write | Planned |
| [SpoolmanScale](https://github.com/Niko11111/SpoolmanScale) ([docs](https://niko11111.github.io/SpoolmanScale-Docs/)) | GPL-3.0 | ESP32-S3 touch screen + PN532 NFC + load cell; DIY, kit announced | Target device for the Hub's Spoolman-compatible API | Planned |
| FilaMan, SpoolEase | check | ESP32 scale and NFC stations | Same as SpoolmanScale if they use the Spoolman API | To research |
| [Rinkhals](https://github.com/jbatonnet/Rinkhals) ([community](https://github.com/rinkhals-community/Rinkhals)) | check | Community firmware for Anycubic Kobra printers: Klipper, Moonraker, ACE as an `mmu` object | Kobra live status today; slot push later. Watching [#264](https://github.com/rinkhals-community/Rinkhals/issues/264) (ACE 2 Pro drying), [#89](https://github.com/rinkhals-community/Rinkhals/issues/89) (gate map on S1 Max + ACE 2 Pro) | In use |
| [Moonraker](https://github.com/Arksine/moonraker) / [Klipper](https://github.com/Klipper3d/klipper) | GPL-3.0 | Printer firmware and its web API | Printer API we read (no code reused) | In use |
| [open-bamboo-networking](https://github.com/ClusterM/open-bamboo-networking) | AGPL-3.0 | Open replacement for Bambu's network plugin | Bambu LAN protocol reference | Reference |
| Bambu-Research-Group RFID-Tag-Guide | check | Research on Bambu's tags | Background only: SpoolBook never unlocks, clones or writes Bambu tags | Reference |
| [Obico](https://github.com/TheSpaghettiDetective/obico-server) | AGPL-3.0 | Self-hostable print failure detection (spaghetti) | Camera watch: its model (downloaded on opt-in) and alert rules, run in SpoolBook with tract | In use |
| [go2rtc](https://github.com/AlexxIT/go2rtc) | MIT | Camera restreamer | Camera sharing through the Hub | Planned |
| [ntfy](https://github.com/binwiederhier/ntfy) | Apache-2.0 / GPL-2.0 (dual) | Self-hostable push notifications with iPhone and Android apps | First way to get alerts on phones | Planned |
| [Apprise](https://github.com/caronc/apprise) | BSD-2-Clause | One library for many notification services | Email, chat and webhook alerts from the Hub | To research |
| [OrcaSlicer](https://github.com/SoftFever/OrcaSlicer) | AGPL-3.0 | Slicer | Printer and filament profiles, printer pictures, calibration models (read from the install, credited) | In use |

## Spoolman: overlap and stance

Spoolman and SpoolBook overlap on inventory (filaments, vendors, spools, weight
left, locations, labels, usage from Klipper printers). SpoolBook adds the phone
tools, NFC writing, presets and casting, calibration, the printer monitor and
the Hub. Stance: **cooperate**. Be a good Spoolman client (optional backend,
"Move to Spoolman" / "Stop using Spoolman", never counting a print twice), and
call our API "Spoolman-compatible", never "Spoolman". MIT code and data can be
used in SpoolBook with credit; SpoolBook's AGPL code can't go into an MIT
project without it becoming AGPL.
