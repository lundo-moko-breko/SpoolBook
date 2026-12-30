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

### Suggested color mixes

When a printer has at least two solid-color spools of the same material loaded (for example, two PLA spools), open **Suggested color mixes** under **Loaded** to see extra shades you can make without changing spools, or pick a target color to find the closest mix.

A mix is a virtual filament made by alternating two or three physical spools of the same material in thin layers so the eye reads a blended color. The swatches are estimates calculated from your spools' listed colors: real filament pigments, opacity, layer height, and room lighting will shift the finished print, so print a small test swatch when a shade matters.

To use a mix in OrcaSlicer (2.5.0 or newer):

1. Make sure the same physical filaments are in your project's filament list in OrcaSlicer.
2. With no mixes yet, once two filaments are in the project, click "Add Mixed Filament" under the filament list (the "Mixed Filament" heading appears after the first mix). Pick the slots in the order SpoolBook lists them and enter the percentage shares.
3. Assign that mixed filament slot to an object, part, feature, or painted area just like a physical spool.
4. For finer blending, turn on "Mixed color sublayer" under Process › Quality in OrcaSlicer 2.5.0 and 2.5.5, or under Multimaterial › Multicolor in OrcaSlicer's development version (see the [OrcaSlicer 2.5.0 release notes](https://www.orcaslicer.com/wiki/releases/release_2_5_0_alpha) and [Multicolor settings](https://www.orcaslicer.com/wiki/print_settings/multimaterial/multimaterial_settings_multicolor)).

Printing mixed filaments requires OrcaSlicer 2.5.0 or newer, or Bambu Studio 2.5.3 or newer.

## Printer monitor

When your printers are connected, **Printer monitor** displays:

- Current job name, progress percentage, layer count, and time remaining
- Nozzle and bed temperatures
- Loaded filament slots
- Live camera view (click to expand or open **All cameras**)

Adjust what text appears over camera feeds on this device in **Device Settings › Camera view**.

### Set a fan

Open a printer in **Printer monitor**, then press **Set…** beside a fan in the **Fans** box. Each fan the printer lets SpoolBook change has the button: part cooling, aux and chamber fans on Anycubic printers in LAN Mode, and the part fan and named fans on Klipper printers. SpoolBook can't set fans on Bambu Lab printers yet.

The speed stays until the print's own G-code changes it, so set the fan back when you're done. On the Anycubic Kobra S1 Max, **Chamber** is the air filter fan.

## Camera watch (failure detection)

SpoolBook can watch your printer cameras locally for spaghetti or detached prints using Obico's open-source failure-detection model running on your own computer.

- Turn it on and adjust alert sensitivity in **Hub Settings › Watching prints**; draw a per-printer watch area from the **Camera watch** box on **Printer monitor** (**Set a watch area**).
- Optionally enable **Pause the print when sure** so SpoolBook pauses a print automatically when a failure is detected with high confidence (on printers SpoolBook can pause: Anycubic LAN Mode, Bambu LAN with Developer Mode, or Klipper).

## Finished, and back to Idle

When a print ends, the printer shows **Finished** or **Cancelled** for a while, then **Idle** with when the last print ended. Choose when in **Hub Settings › Plates and pictures**, under **After a print ends**. It is the same on every computer and phone:

- **When the camera sees an empty plate**: needs the empty-plate check below. Printers without it use the time you set.
- **After a set time**: from 10 minutes to 4 hours, or until the next print.
- **Whichever comes first**.

**Bed cleared** on the printer's page does it right away, for everyone. Nothing is sent to the printer.

Time alone never counts as an empty plate. If prints from your slicer start by themselves, SpoolBook asks first until the camera sees an empty plate or someone presses **Bed cleared**.

## Empty-plate check and finished pictures

In **Hub Settings › Plates and pictures**, you can turn on:

- **Empty-plate check** (**Check the plate is clear before each print started from SpoolBook**) to compare the live camera with an empty-plate picture you save first and warn without stopping the print.
- **Finished-print picture** (**Save a finished-print picture to the library when a print ends**) to save a snapshot to **Media** and **Lore › Print log** when each job completes (with a per-printer wait time configurable under **Printers**).
