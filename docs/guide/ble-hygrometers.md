---
chapter: how-to
order: 50
title: How to connect Bluetooth hygrometers
---

# Bluetooth dry-box hygrometers (LYWSD03MMC setup)

SpoolBook reads Bluetooth Low Energy (BLE) advertisement broadcasts passively from common dry-box hygrometers — no cloud account or pairing required once the sensor broadcasts unencrypted readings.

## Flashing a Xiaomi LYWSD03MMC in your browser

Out of the box, the **Xiaomi MIJIA Thermometer 2 (LYWSD03MMC)** encrypts its Bluetooth broadcasts (Xiaomi MiBeacon). Flashing **pvvx** custom firmware switches it to open **BTHome v2** broadcasts, improves resolution to 0.01 °C / 0.01 % RH, and lets you tune the advertising interval for longer battery life. You can flash back to Xiaomi's stock firmware at any time.

### 1. Check the hardware version first

Before flashing, pop off the back cover and check the silkscreen revision printed on the circuit board (not just the box label):

- **Conventional revisions:** `B1.4`, `B1.7`, `B1.9`, and `B2.0` work with the standard over-the-air (OTA) browser flow.
- **2025+ `B1.5` / `B1.6` revisions:** The [pvvx project notes](https://github.com/pvvx/ATC_MiThermometer) flag `B1.5` and `B1.6` units produced from March 2025 onward for higher power draw and lower-contrast displays, and note that newer stock firmware (such as `2.1.1_0159`) uses a different activation path. Always let the flasher detect the board and offer the matching firmware rather than picking a `.bin` file manually.
- **Battery level:** Put in a fresh CR2032 cell (above 40% charge) before flashing so the radio does not brown out mid-update.

### 2. Flash with TelinkMiFlasher

Use a desktop browser with Web Bluetooth support (**Chrome**, **Edge**, or **Opera** — Safari and Firefox do not support Web Bluetooth) and keep the thermometer right next to your computer.

1. Open [TelinkMiFlasher.html](https://pvvx.github.io/ATC_MiThermometer/TelinkMiFlasher.html).
2. Click **Connect**, pick **LYWSD03MMC** from the browser's Bluetooth dialog, and click **Pair**.
3. Wait for the log to show a connection, then click **Do Activation** to fetch the stock bind key.
4. Click the offered **Custom Firmware** button (the page automatically selects the right binary for your detected hardware), then click **Start Flashing**.
5. Leave the tab open until flashing finishes. The sensor reboots and renames itself to `ATC_XXXXXX`.

Full recovery instructions and stock firmware images are kept in the [pvvx/ATC_MiThermometer repository](https://github.com/pvvx/ATC_MiThermometer).

### 3. Recommended settings for dry boxes

In [TelinkMiFlasher.html](https://pvvx.github.io/ATC_MiThermometer/TelinkMiFlasher.html), click **Connect** again and select your renamed `ATC_XXXXXX` sensor:

- **Advertising type:** **BTHome v2** (the pvvx default; see the [BTHome v2 specification](https://bthome.io/format/)). Leave **Encrypted** unchecked so SpoolBook can read broadcasts passively.
- **Advertising interval:** `2500 ms` (default) to `10000 ms`. Dry-box humidity changes slowly, so a 5–10 second interval stretches CR2032 battery life past a year while still updating quickly when you open the box.
- **Measure interval:** `4`–`10` (multiples of the advertising interval) is plenty for filament storage.
- **LE Long Range:** Leave this **off** unless your receiver explicitly supports Bluetooth 5 Coded PHY. If turned on by mistake, remove and reinsert the battery to drop back to Bluetooth 4.2 mode.
- Click **Send Config** to save your changes.

## Other supported BLE hygrometers

These models broadcast unencrypted temperature, humidity, and battery readings out of the box without flashing:

- **Govee:** `H5074`, `H5075`, `H5072`, `H5100`, `H5101`, `H5102`, `H5104`, `H5105`, `H5174`, `H5177`, `H5179`
- **SwitchBot:** `Meter`, `Meter Plus`, `Outdoor Meter` (see [SwitchBot BLE Open API](https://github.com/OpenWonderLabs/SwitchBotAPI-BLE))

## Testing sensors from the command line

To listen passively for nearby sensors and see decoded readings (or inspect raw advertisement bytes from an unsupported model):

```sh
cargo run -p spoolbook-cli -- sensors ble-scan --seconds 30
cargo run -p spoolbook-cli -- sensors ble-scan --seconds 30 --all
```

On macOS, the Bluetooth permission prompt names the app that started the command (Terminal, iTerm, and so on). Allow Bluetooth for that terminal app in **System Settings → Privacy & Security → Bluetooth**; you can't approve a command-line scan from SpoolBook itself.
