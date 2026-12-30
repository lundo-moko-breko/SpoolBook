---
chapter: everyday-use
order: 30
---

# Print setup, presets, enchantments, and attuning

**Print setup** is where SpoolBook prepares your slicers, filament presets, print recipes, and calibration values. It runs on the computer where your slicers are installed.

SpoolBook works with Orca-family slicers: OrcaSlicer, Bambu Studio, Creality Print, Anycubic Slicer Next, Elegoo Slicer, Snapmaker Orca, and others. PrusaSlicer is planned.

## Set up your slicers

1. Open **Device Settings › Slicers**. SpoolBook finds installed slicers on its own, or you can pick a slicer path by hand.
2. Open **Print setup › Slicers** (or **Device Settings › Slicers**) and turn on **Cast to slicer** for each slicer you want SpoolBook to write into.

The **Slicers** tab has four views: **Added by SpoolBook** (everything SpoolBook wrote), **Compare** (side-by-side differences), **Slicers and bring in** (**Pull** and **Bring changes back**), and **Standards** (material defaults).

## Filaments and the preset workbench

Open **Print setup › Filaments** to manage filament presets for every printer.

- Every filament you own gets a **Balanced** preset automatically on each printer.
- Click **+ Make a preset** to add another style for a printer and filament: **Balanced**, **High quality**, **Fast**, **Large prints**, **Strong**, or **Draft**.
- Click a filament's slicer chip to open the preset workbench.

### How a preset is built

Each filament preset is built in layers, with later layers overriding earlier ones:

1. the slicer's own base preset for that printer (the brand's own, or the generic preset for that material)
2. if the slicer has no preset for that material on that printer, a close material's preset (ABS for ASA, say) with that material's typical temperatures, cooling, and flow limit on top
3. the brand's own preset, if any slicer on this computer has one
4. what your library knows about the filament
5. the chosen style (**Balanced**, **Fast**, **Strong**, and so on)
6. calibrated values from **Attune**
7. your own changes (and **Main** changes when building a variant)

Inside the workbench, switch between **Temperatures**, **Flow**, **Cooling**, **Filament**, **G-code**, and **All settings**. Every field shows which layer set it, with a reset button for each. From the workbench you can also **Make default**, **Save as a variant**, **Duplicate**, toggle **Build on Main's changes**, or toggle **Include color when casting**.

### Cast and Pull

- **Cast what needs it**: writes new and out-of-date presets into your slicers in one go, after making a backup. Pick a scope: **Filaments in stock**, **Only what's loaded**, or **Ones I pick**. Written presets are named like `SB · Generic PETG @Maple 0.4`.
- **Pull**: on **Print setup › Slicers**, finds presets you made in a slicer and saves them in your library so every computer has them. Use **Bring changes back** later if you edit one in the slicer.
- **New project**: on a printer, opens its slicer with an empty plate set to that printer, a quality, and a preset for each loaded spool with its color. Nothing in the slicer's own folders changes. To adapt an existing `.3mf` project made for another printer, see [How to fit a project to another printer](fit-project-to-printer.md).

## Enchantments and recipes

Open **Print setup › Enchantments** to build reusable print-setting tweaks and combine them into recipes (sometimes called brews).

- An **enchantment** pairs one goal with a handful of process settings (such as slower outer walls or extra top layers). Numeric values can scale relative to each printer's own base value (for example `*0.7` means 70% of that printer's normal speed). Tune an enchantment for **Every printer** or override it on one printer's tab.
- A **recipe** stacks a base layer height, an optional main filament (which adjusts material-specific settings like support gaps for PETG), and one or more enchantments in order.
- Click **Share…** on **Print setup › Enchantments** to package your own enchantments into a `.sbplugin` file for others or submit them to SpoolBook's plug-in list. Enchantments installed from plug-ins appear under **Shared by others** (see [Plug-ins](plug-ins.md)).

### Build a recipe

1. Click **+ New recipe** on **Print setup › Enchantments**.
2. Pick a base layer height, then choose a main filament if the recipe is meant for a specific material.
3. Add enchantments in order. SpoolBook flags clashes or blocked combinations and shows the combined result under **What it sets**.
4. Name the recipe and click **Save recipe**. Use **See it per printer** to check the exact numbers each printer will get.

To put a recipe in your slicers as a process preset (`SB · <name> @<printer>`), tick **In every slicer** on its card under **My recipes** and click **Cast to all slicers**. Leave **In every slicer** unticked to keep it out of your slicer menus and pick it only for single jobs on the **Print** tab.

## Attune step by step

**Attune** walks you through calibration test prints and saves the measured results for a specific printer, filament, and nozzle. Attuned values feed into that filament's presets automatically whenever you Cast or Print.

1. Open **Print setup › Filaments** and click **Attune** on a filament (or start from a printer or filament page).
2. **What to calibrate**: pick the printer, its nozzle, and the filament. What's loaded on that printer is listed first.
3. **Which test, in which slicer**: pick the test (temperature, flow pass 1, flow pass 2, pressure advance, max volumetric speed, or retraction) and the slicer to print it from.
4. **Print the test**: follow the steps shown to set up the slicer's own test. For flow pass 1 and 2 in an Orca-family slicer, you can choose **SpoolBook makes the test** instead: SpoolBook builds the test plate and opens it in the slicer. Slice it, print it, then click **I printed it**.
5. **Read the print**: inspect the finished test and enter what you read. SpoolBook works out the new value, which you can change before you save. It keeps a history, with an **Undo** for the last change to each setting.
