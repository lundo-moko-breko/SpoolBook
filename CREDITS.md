# Credits

SpoolBook stands on the shoulders of these open-source projects. Thank you to their authors and contributors.

| Project | What SpoolBook uses it for | License |
|---|---|---|
| [OrcaSlicer](https://github.com/SoftFever/OrcaSlicer) | Printer, filament and process profiles; preset format; bed models; printer cover pictures (downscaled, `app/public/printers/`); the calibration tests SpoolBook's Calibrate guide walks you through (temperature, flow rate, pressure advance, max flowrate, retraction) | AGPL-3.0 |
| [Creality Print](https://github.com/CrealityOfficial/CrealityPrint) | Printers Orca doesn't have yet (SPARKX i8) and their cover pictures (`lore/core/added/`) | AGPL-3.0 |
| [Layerling](https://layerling.com) ([source](https://github.com/henmedia/layerling)), a fork of SketchForge-3D | Browser CAD for designs kept in the Vault and shared in the Workshop | AGPL-3.0 |
| [Spoolman](https://github.com/Donkie/Spoolman) | Spool inventory sync | MIT |
| [SpoolmanDB](https://github.com/Donkie/SpoolmanDB) | Filament catalog: colors, measured spool weights (planned) | MIT |
| [Open Filament Database](https://github.com/OpenFilamentCollective/open-filament-database) | Filament catalog: colors, sizes, barcodes (planned) | MIT |
| [OpenPrintTag database](https://github.com/OpenPrintTag/openprinttag-database) | Filament packages and barcodes (planned) | MIT |
| [OpenSCAD](https://openscad.org) and [BOSL2](https://github.com/BelfrySCAD/BOSL2) | Formulae (parametric artifacts) | GPL-2.0 / BSD-2 |
| [lib3mf](https://github.com/3MFConsortium/lib3mf) | Reading and writing 3MF | BSD-2 |
| [Manifold](https://github.com/elalish/manifold) | Mesh checks and repair | Apache-2.0 |
| [three.js](https://threejs.org) | Plate viewer | MIT |
| [Obico](https://github.com/TheSpaghettiDetective/obico-server) | Camera watch: its failure-detection model (downloaded from Obico's release when you turn watching on, checksum-checked, run on your own computer) and its tuned alert rules | AGPL-3.0 |
| [tract](https://github.com/sonos/tract) | Running the failure-detection model in pure Rust (Apple Silicon and Intel Macs, Windows, Linux, Raspberry Pi) | MIT / Apache-2.0 |
| [go2rtc](https://github.com/AlexxIT/go2rtc) | Camera restreaming | MIT |
| [Tauri](https://tauri.app) | Desktop and mobile app framework | MIT / Apache-2.0 |
| [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) | QR codes on labels | MIT |
| [jsPDF](https://github.com/parallax/jsPDF) | Label sheets as PDF | MIT |
| [ZXing](https://github.com/zxing-js/library) | Reading QR codes and barcodes from a webcam | Apache-2.0 |

Licenses listed are as understood at the time of writing; each is re-checked before the project is bundled or linked.

Community research that informed printer support: the Anycubic LAN projects ([anycubic_ha_local](https://github.com/alexmohr/anycubic_ha_local), [hass-anycubic](https://github.com/delormejonathan/hass-anycubic)), OpenSpool, and the Bambu and Klipper communities.

If one of these projects saves you time, consider supporting it too.
