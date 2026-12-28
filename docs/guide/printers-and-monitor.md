---
chapter: everyday-use
order: 20
---

# Printers, live monitor, and camera watch

**My printers** holds your printer profiles, nozzles, AMS or multi-color slots, and connection details. **Printer monitor** shows live progress, temperatures, and camera feeds while you print.

![Printer monitor showing three printers: one printing with its progress and temperatures, one idle, and one it can't reach](/help/screens/help-monitor.webp)

## My printers

- Add a printer from the bundled catalog or create a custom profile.
- Record what nozzle size is installed and which spool is loaded in each slot.
- Connect a printer over your local network for live status and camera feeds using [How to connect a printer](connect-a-printer.md).

## Printer monitor

When your printers are connected, **Printer monitor** displays:

- Current job name, progress percentage, layer count, and time remaining
- Nozzle and bed temperatures
- Loaded filament slots
- Live camera view (click to expand or open **All cameras**)

Adjust what text appears over camera feeds on this device in **Device Settings › Camera view**.

## Camera watch (failure detection)

SpoolBook can watch your printer cameras locally for spaghetti or detached prints using Obico's open-source failure-detection model running on your own computer.

- Turn it on and adjust alert sensitivity in **Hub Settings › Watching prints**; draw a per-printer watch area from the **Camera watch** box on **Printer monitor** (**Set a watch area**).
- Optionally enable **Pause the print when sure** so SpoolBook pauses a print automatically when a failure is detected with high confidence (on printers SpoolBook can pause: Anycubic LAN Mode, Bambu LAN with Developer Mode, or Klipper).

## Empty-plate check and finished pictures

In **Hub Settings › Plates and pictures**, you can turn on:

- **Empty-plate check** (**Check the plate is clear before each print started from SpoolBook**) to compare the live camera with an empty-plate picture you save first and warn without stopping the print.
- **Finished-print picture** (**Save a finished-print picture to the library when a print ends**) to save a snapshot to **Media** and **Lore › Print log** when each job completes (with a per-printer wait time configurable under **Printers**).
