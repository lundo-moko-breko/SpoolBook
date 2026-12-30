# Credits

SpoolBook stands on the shoulders of open-source software, open filament databases, and community research. Thank you to their authors and contributors.

## Used now

| Project | What SpoolBook uses it for | License |
|---|---|---|
| [OrcaSlicer](https://github.com/SoftFever/OrcaSlicer) | Printer, filament, and process profiles; preset format; bed models; printer cover pictures; and the calibration tests SpoolBook's Calibrate guide walks you through. | AGPL-3.0 |
| [Creality Print](https://github.com/CrealityOfficial/CrealityPrint) | Printers OrcaSlicer does not include yet (such as SPARKX i8) and their cover pictures. | AGPL-3.0 |
| [Open Filament Database](https://github.com/OpenFilamentCollective/open-filament-database) | Open filament catalog: colors, sizes, and barcodes. | MIT |
| [OpenPrintTag database](https://github.com/OpenPrintTag/openprinttag-database) | Open filament packages, tags, and barcodes. | MIT |
| [SpoolmanDB](https://github.com/Donkie/SpoolmanDB) | Open filament catalog: colors and measured spool weights. | MIT |
| [DIY141/Inland-Filament-Profiles](https://github.com/DIY141/Inland-Filament-Profiles) | Community starting filament profiles for Inland filaments. | MIT |
| [SimplyPrint Filament Database](https://simplyprint.io) | Reference filament details used when seeding community catalog entries. | Reference data |
| Filament makers' data sheets | Published temperatures, densities, and spool weights from manufacturers including Micro Center (Inland), JAYO, SUNLU, eSUN, INSLOGIC, Anycubic, and others. | Published specs |
| [three.js and OrbitControls](https://threejs.org) | Interactive 3D plate, model, and G-code viewer. | MIT |
| [fflate](https://github.com/101arrowz/fflate) | Fast ZIP extraction for 3MF and sliced plate files in the plate viewer. | MIT |
| [OpenCascade (OCCT) and cadrum](https://dev.opencascade.org) | Separate STEP helper process (spoolbook-step) that converts STEP CAD models for viewing. | LGPL-2.1-only WITH OCCT-exception-1.0 / MIT |
| [Obico](https://github.com/TheSpaghettiDetective/obico-server) | Camera watch failure-detection model (downloaded from Obico's release when turned on, checksum-checked, and run locally on your computer) and its tuned alert rules. | AGPL-3.0 |
| [FilamentMixer](https://github.com/OrcaSlicer/OrcaSlicer/blob/main/src/libslic3r/FilamentMixerModel.hpp) | Color model by Justin Hayes, as used in OrcaSlicer, that works out what a mix of filaments looks like. | MIT |
| [tract](https://github.com/sonos/tract) | Running the failure-detection model in pure Rust on Apple Silicon and Intel Macs, Windows, Linux, and Raspberry Pi. | MIT / Apache-2.0 |
| [Tauri](https://tauri.app) | Desktop and mobile app framework. | MIT / Apache-2.0 |
| [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) | Generating QR codes for printed spool labels. | MIT |
| [jsPDF](https://github.com/parallax/jsPDF) | Exporting printable label sheets and reports as PDF. | MIT |
| [ZXing (@zxing/library and zxing-wasm)](https://github.com/zxing-js/library) | Reading QR codes and barcodes from a webcam or phone camera. | Apache-2.0 / MIT |
| [Fonts (Grenze and system fonts)](https://github.com/Omnibus-Type/Grenze) | Grenze (bundled via Fontsource) is used for display headings on spoolbook.net. The SpoolBook app uses your device's built-in system fonts. | SIL OFL-1.1 |

## Planned

Not yet bundled or active in SpoolBook. Listed here so our direction and licenses stay clear before anything ships.

| Project | Planned role | License |
|---|---|---|
| [Layerling (fork of SketchForge-3D)](https://layerling.com) | Planned browser CAD for designs kept in the Vault. | AGPL-3.0 |
| [Spoolman](https://github.com/Donkie/Spoolman) | Planned spool inventory sync. | MIT |
| [OpenSCAD and BOSL2](https://openscad.org) | Planned parametric artifact generation (Formulae). | GPL-2.0 / BSD-2-Clause |
| [lib3mf](https://github.com/3MFConsortium/lib3mf) | Planned reading and writing of 3MF files. | BSD-2-Clause |
| [Manifold](https://github.com/elalish/manifold) | Planned mesh checks and repair. | Apache-2.0 |
| [go2rtc](https://github.com/AlexxIT/go2rtc) | Planned camera restreaming. | MIT |

## Community research

Printer and protocol support also drew on community research from [anycubic_ha_local](https://github.com/alexmohr/anycubic_ha_local), [hass-anycubic](https://github.com/delormejonathan/hass-anycubic), and OpenSpool, Bambu, and Klipper communities.

## Artwork

SpoolBook's app icons and wizard illustrations were generated with ChatGPT for SpoolBook, with a few exceptions noted below.

- App icon: an open spellbook with yellow and red filament spools on its covers, prepared for macOS, iOS, tvOS, Android, Windows, and Linux.
- In-app emblem and About hero art: a bearded wizard in a purple hat reading a glowing spellbook surrounded by filament spools, generated with ChatGPT and cleaned up for the app and website.
- Website logo and illustrations: vector tracings of the spellbook and wizard art, plus a wizard head and staff illustration originally drawn by Lundo and traced for the web.
- Help diagrams and sample screenshots: clean vector diagrams drawn specifically for SpoolBook's Help book, and sample screenshots generated from made-up demo library data.

Purely AI-generated images may not be protected by copyright, so the AGPL-3.0 license does not really cover them.

## Shipped package licenses

Full third-party package lists and deduplicated license texts are generated from the lockfiles into `docs/credits.generated.json` and shown on the Credits page in SpoolBook Help and on spoolbook.net/help/credits.

If one of these projects saves you time, consider supporting it too.
