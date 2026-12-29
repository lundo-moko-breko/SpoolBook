---
chapter: everyday-use
order: 30
---

# Slicer presets

SpoolBook can write filament presets into your slicers (**Cast**) and bring back presets you made there (**Pull**). It works with Orca-family slicers: OrcaSlicer, Bambu Studio, Creality Print, Anycubic Slicer Next, Elegoo Slicer, Snapmaker Orca and others. PrusaSlicer is planned.

## Set up

1. Open **Device Settings › Slicers**. SpoolBook finds installed slicers on its own, and you can set a path by hand.
2. On **Print setup › Slicers** (or **Device Settings › Slicers**), turn on **Cast to slicer** for the slicers you want SpoolBook to write into.

## How a preset is built

Each filament gets a preset per printer. It's built in layers, later ones winning:

1. the slicer's own base preset for that printer: the brand's own, else the generic one for its type
2. when the slicer has nothing of that type for the printer: a close material's preset (ABS for ASA, say), with the material's typical temperatures, cooling and flow limit on top, so every filament has a starting preset on every printer
3. the brand's own preset, if any slicer on this computer has one
4. what your library knows about the filament
5. your own changes

The editor shows where every value came from, with a Reset for each.

## Cast

**Cast what needs it** writes new and out-of-date presets in one go, after making a backup. Presets SpoolBook writes are named like `SB · SUNLU PETG @A1 0.4`, so they're easy to spot in the slicer.

## New project

**New project** on a printer opens its slicer with an empty plate set to that printer, a quality, and a preset for each loaded spool, with its color. Nothing in the slicer's own folders changes. The project is marked the way the slicer marks its own and points each preset back to the slicer's built-in one, so the slicer keeps your printer selected rather than asking for it again.

To adapt an existing `.3mf` project made for another printer, see [How to fit a project to another printer](fit-project-to-printer.md).

## Pull

**Pull** on the **Slicers** tab finds presets you made in a slicer and keeps them in your library, so they're on every computer. Use **Bring changes back** when you update a preset in the slicer later.

## Attune

**Attune…** on **Print setup › Filaments** walks you through calibration tests (temperature, flow ratio, pressure advance, max flow, retraction) and saves the results as an **Attunement** for that printer, filament, and nozzle. Attuned values go into that filament's presets by default when you Cast or Print.
