# Printer control methods

Every printer model in OrcaSlicer's bundled profiles (458 models, 71 brands), compared against how SpoolBook could connect to it. Full list: [data/printer-control.csv](data/printer-control.csv).

Generated from each model's firmware flavor and Orca `host_type`, then corrected by brand knowledge. Treat it as a starting map: each route gets verified on real hardware before it's marked supported.

## Tiers

| Tier | Meaning | In SpoolBook |
|---|---|---|
| **Official** | Documented by the maker or the open-source project (Moonraker, OctoPrint, PrusaLink, Duet, ESP3D) | On by default |
| **Published** | Vendor-published protocol, less mature (Elegoo SDCP) | On by default |
| **Community / experimental** | Reverse-engineered by the community (Anycubic LAN and cloud, Creality WebSocket, Flashforge LAN, Bambu cloud) | **Available as opt-in options**, labeled "Experimental," with a note on what can break |
| **None** | No network control (plain Marlin) | File export (SD / USB stick), or add an OctoPrint box |

## Totals by primary route

| Route | Models |
|---|---|
| Moonraker API | 181 |
| OctoPrint add-on over USB, or SD card / USB stick | 152 |
| OctoPrint / Moonraker-compatible API | 20 |
| Duet HTTP API | 18 |
| PrusaLink | 15 |
| Bambu LAN | 14 |
| Creality local WebSocket | 13 |
| Flashforge LAN API | 13 |
| ElegooLink Wi-Fi module | 9 |
| ESP3D HTTP | 8 |
| Anycubic LAN Mode MQTT | 7 |
| Elegoo SDCP over WebSocket | 4 |
| MKS WiFi | 2 |
| SimplyPrint | 2 |

## Major brands

| Brand | Models | Primary routes |
|---|---|---|
| Bambulab | 14 | Bambu LAN (14) |
| Creality | 57 | OctoPrint add-on over USB, or SD card / USB stick (21); Creality local WebSocket (13); OctoPrint / Moonraker-compatible API (12); Moonraker API (11) |
| Anycubic | 22 | OctoPrint add-on over USB, or SD card / USB stick (10); Anycubic LAN Mode MQTT (7); Moonraker API (3); OctoPrint / Moonraker-compatible API (2) |
| Elegoo | 18 | ElegooLink Wi-Fi module (9); Moonraker API (5); Elegoo SDCP over WebSocket (4) |
| Snapmaker | 19 | OctoPrint add-on over USB, or SD card / USB stick (18); Moonraker API (1) |
| Prusa | 20 | PrusaLink (15); OctoPrint / Moonraker-compatible API (4); OctoPrint add-on over USB, or SD card / USB stick (1) |
| Qidi | 13 | Moonraker API (10); OctoPrint add-on over USB, or SD card / USB stick (3) |
| Flashforge | 13 | Flashforge LAN API (13) |
| Sovol | 13 | OctoPrint add-on over USB, or SD card / USB stick (7); Moonraker API (6) |
| Voron | 8 | Moonraker API (8) |
| Artillery | 10 | OctoPrint add-on over USB, or SD card / USB stick (5); Moonraker API (3); OctoPrint / Moonraker-compatible API (2) |
| FLSun | 6 | OctoPrint add-on over USB, or SD card / USB stick (3); Moonraker API (3) |
| UltiMaker | 4 | OctoPrint add-on over USB, or SD card / USB stick (4) |

## What each route can do

| Route | Status | Temps | Slots / loaded spools | Camera | Upload | Start | Set slot filament |
|---|---|---|---|---|---|---|---|
| Moonraker (Klipper) | yes | yes | if the printer exposes it (Spoolman, custom objects) | webcam URLs | yes | yes | via Spoolman / macros |
| OctoPrint | yes | yes | via plugins (Spoolman, SpoolManager) | yes | yes | yes | plugins |
| PrusaLink / Prusa Connect | yes | yes | MMU, OpenPrintTag | Connect cameras | yes | yes | n/a |
| Bambu LAN | yes | yes | **AMS slots** | yes | yes | needs Developer Mode | needs Developer Mode |
| Anycubic LAN Mode | yes | yes | **ACE slots** | yes | **no** | files already on printer | reported |
| Anycubic cloud (experimental) | yes | yes | ACE slots | yes (one viewer) | yes | yes | yes |
| Creality WebSocket (experimental) | yes | yes | CFS slots (to verify) | yes | to verify | to verify | to verify |
| Elegoo SDCP | yes | yes | to verify | yes | yes | yes | to verify |
| Duet / ESP3D | yes | yes | n/a | varies | yes | yes | n/a |

## Lundo's printers

| Printer | Recommended route | Experimental options |
|---|---|---|
| Bambu Lab A1 | Bambu LAN (status + AMS slots; Developer Mode for control) | Bambu cloud via Bambu Connect |
| Anycubic Kobra S1 Max | Anycubic LAN Mode (status, ACE slots, camera) or keep cloud and send via Slicer Next | Anycubic cloud (upload, start, set ACE slots) |
| Creality SPARKX i8 | Moonraker / OctoPrint-compatible API: Creality Print's i8 profile sets `host_type: octoprint` (to confirm on the printer) | Creality WebSocket, Creality Cloud |

## Manufacturer support links

Stored on each printer catalog entry as `support` links: `wiki`, `manual`, `support`, `firmware`, `community`. Brand-level links are the default, and model pages override them.

| Brand | Wiki / help center | Status |
|---|---|---|
| Bambu Lab | https://wiki.bambulab.com | known |
| Creality | https://wiki.creality.com | seen in research |
| Anycubic | https://wiki.anycubic.com | seen in research |
| Prusa | https://help.prusa3d.com | seen in research |
| Qidi | https://wiki.qidi3d.com | seen in research |
| Elegoo, Snapmaker, Flashforge, Sovol, Voron, Artillery, FLSun, UltiMaker, Ratrig and others | | to fill in and verify when building the Lore |

Model-level pages (manuals, firmware, part diagrams) are added per model, starting with Lundo's three printers.
