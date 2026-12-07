# Devices to work with (first pass, 2026-12-03)

Cheap, easy-to-buy hardware SpoolBook could support, easiest first. Everything
computer-side must work on macOS and Windows. Nothing here is verified on real
hardware yet; each entry says how it talks and what we'd build.

| Kind | Device (rough price) | How it talks | What SpoolBook does | Effort |
|---|---|---|---|---|
| Barcode scanner | Any USB or Bluetooth handheld that "types" ($20–40) | Keyboard | Already works: the Scan station's code field takes it. Add a "scanner mode" that keeps focus and ignores stray keys | Small |
| Scale | USB postal scales: DYMO M5/M10/M25, Stamps.com and other "USB HID POS" scales ($30–60) | USB HID, the standard scale report (usage page 0x8D): weight, unit, stable flag | Read the weight live in Weigh steps and Add spools ("put it on the scale"), tare from the empty-spool weight | Small–medium (one HID reader on the computer; the Hub relays to phones) |
| Scale | Bluetooth kitchen/coffee scales with an open protocol (e.g. Decent, Bookoo) | Bluetooth LE | Read from the iPhone app directly | Medium |
| Scale | DIY: load cell + HX711 + ESP32 with ESPHome (~$15), even built into a dry box | Wi-Fi: Home Assistant or MQTT | Same as sensors below; continuous weight per box | Medium (with the sensor work) |
| Label printer | Brother QL (QL-800, QL-820NWB…) with DK tape | Prints from the PDF today; direct raster protocol is documented by Brother | Direct printing without a dialog, auto tape size | Medium |
| Label printer | DYMO LabelWriter | Prints from the PDF today; DYMO Connect SDK | Same | Medium |
| Label printer | Niimbot, Phomemo (Bluetooth) | Community-documented Bluetooth protocols | From the phone | Large, later |
| NFC | Phone (iPhone app, Android Chrome) | Core NFC / Web NFC | Done for reading (read only) | — |
| NFC | ACR122U USB reader (~$35) | PC/SC (standard smart-card interface, Mac and Windows) | Read tags at a desk | Small–medium |
| NFC tags | NTAG215/216 stickers, some with a QR printed on | — | Link like a label (`nfc:<uid>`) | Done |
| Humidity | Xiaomi LYWSD03MMC (~$5, with custom firmware), Govee, SwitchBot, Inkbird | Bluetooth LE, or through Home Assistant | Link a sensor to a place or feed; readings, graph, alerts | Medium (Home Assistant/MQTT first) |
| Humidity | Same Bluetooth sensors (Xiaomi LYWSD03MMC with pvvx/ATC firmware, Govee H5075/H5074, ThermoPro TP357/TP393, Inkbird IBS-TH2), heard by the Hub itself | Passive Bluetooth LE advertisements: CoreBluetooth on macOS, WinRT Bluetooth LE on Windows; an ESPHome `bluetooth_proxy` (~$8 ESP32) relays boxes out of range | No hub, no pairing: the Hub lists sensors it hears, you match each to a dry box | Medium |
| Humidity | Meross MS100 on a Meross hub, Aqara T1, Sonoff SNZB-02, SwitchBot Meter | Through Apple Home / Homebridge (Lundo's setup), or Home Assistant | Homebridge connector on the Hub; Apple Home in the iPhone app | Medium |
| Humidity | UniFi Protect UP-Sense (~$30–40, temperature, humidity, light, motion) | UniFi Protect API (needs a console running Protect), or the Homebridge UniFi Protect plugin | Same as above | Medium |
| Humidity | DIY ESP32 + SHT31/SHT41 (~$6–8) with ESPHome, can share the board with a load-cell scale | Wi-Fi: ESPHome API, MQTT or Home Assistant | Same as above | Medium |
| Humidity | Printer units that report it (ACE 2 Pro, AMS 2 Pro, AMS HT) | Printer's own LAN API | Read with the printer integration | With printer work |

## Scale and NFC stations built for filament managers (2026-12-07)

Existing open projects people build or buy, worth working with instead of reinventing. Licenses and status for all related projects: [ECOSYSTEM.md](../ECOSYSTEM.md).

| Project | Hardware | Talks to | Sold? | License | SpoolBook plan |
|---|---|---|---|---|---|
| [SpoolmanScale](https://github.com/Niko11111/SpoolmanScale) ([docs](https://niko11111.github.io/SpoolmanScale-Docs/)) | ESP32-S3 touch screen (WT32-SC01 Plus), PN532 NFC, NAU7802 + 2 kg load cell | Spoolman REST API, FilaMan, BamBuddy | DIY (about €60–75 of parts); kit announced | GPL-3.0 | Works once the Hub offers the Spoolman-compatible API |
| [OpenSpool](https://openspool.io) ([source](https://github.com/spuder/OpenSpool), [ESPHome page](https://devices.esphome.io/devices/openspool)) | ESP32 + PN532, NTAG215 tags | Sets Bambu AMS slots over MQTT; defines the OpenSpool tag format | DIY | Apache-2.0 (hardware CERN-OHL-S) | We already read and write the OpenSpool tag format; credit it |
| FilaMan, SpoolEase | ESP32 scale/NFC stations | Spoolman or their own servers | DIY | check | Same as SpoolmanScale if they use the Spoolman API |
| [Spoolman](https://github.com/Donkie/Spoolman) | Server (Python, web UI) | REST API, Moonraker and OctoPrint plugins | Free, self-hosted | MIT | Optional two-way backend (§3b) and an API subset the Hub can offer |

**Hub preference (planned):** Settings › Connections › "Spoolman-compatible API": off by default; when on, LAN only, with a token per device, and a list of the scales and stations that have connected.

## Suggested order

1. **USB scale** (one cheap DYMO M10 covers most HID scales) and **scanner mode** for keyboard scanners.
2. **Sensors**: a Homebridge connector on the Hub, then Apple Home in the iPhone app, a Bluetooth listener on the Hub, then Home Assistant / MQTT; alerts out (ntfy, Home Assistant, email). Cheap sensors are least accurate at the 5–15% RH of a good dry box, so alerts follow the trend (rising means the desiccant is spent), tied to the desiccant reminders.
3. **Brother QL** direct printing.
4. **ACR122U** desk NFC.
5. Bluetooth scales and label printers from the phone app.
