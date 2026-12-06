# Slicer presets

SpoolBook can write filament presets into your slicers (**Cast**) and bring back presets you made there (**Pull**). It works with Orca-family slicers: OrcaSlicer, Bambu Studio, Creality Print, Anycubic Slicer Next, Elegoo Slicer, Snapmaker Orca and others. PrusaSlicer is planned.

## Set up

1. Open **Settings › Slicers**. SpoolBook finds installed slicers on its own, and you can set a path by hand.
2. On **Presets › Slicers**, turn on **Cast to a slicer** for the slicers you want SpoolBook to write into.

## How a preset is built

Each filament gets a preset per printer. It's built in layers, later ones winning:

1. the slicer's own base preset for that printer
2. the brand's own preset, if any slicer on this computer has one
3. what your library knows about the filament
4. your own changes

The editor shows where every value came from, with a Reset for each.

## Cast

**Cast to a slicer** writes new and out-of-date presets in one go, after making a backup. Presets SpoolBook writes are named like `SB · SUNLU PETG @A1 0.4`, so they're easy to spot in the slicer.

## Pull

**Bring in from a slicer** finds presets you made in a slicer and keeps them in your library, so they're on every computer.

## Calibrate

**Calibrate** walks you through OrcaSlicer's tests (temperature, flow rate, pressure advance, max flow rate, retraction) and saves the results as an **Attunement** for that printer, filament and nozzle. Using them in cast presets is coming next.
