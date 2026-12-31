---
chapter: how-to
order: 45
title: How to fit a project to another printer
---

# How to fit a project to another printer

When you download a `.3mf` project made for one printer — or want to move one of your own projects to a different machine — SpoolBook can rewrite it for the printer and spools you actually have. Your models, plates, modifiers, and painted faces stay as they are, while the printer, filaments, and limits are fitted to the new machine.

The original file is never changed.

## Two ways in

- **Print setup › Start from › Existing project (.3mf)…**: pick any `.3mf` file on your computer. SpoolBook writes a new file next to the original and opens it in your slicer. Or click **Save the file only** to write it without opening a slicer, or **Save to the Vault…** to write it and then add it to the Vault as a new model. The Vault keeps its own copy, so the file next to the original stays too. **Vault › Tools › Transmogrify a file…** is a shortcut to this. This works in SpoolBook on a computer, where your project files live.
- **Vault**: open a model that has a kept `.3mf` project and click **Fit to a printer…** (or **Tools › Fit this model to a printer…**). In **Fit to a printer**, choose the destination printer and click **Next: process and filaments**. Opening it in a slicer places the fitted copy in the model's **Working copies** so the kept file stays untouched, and offers to save your changes back as a revision for that printer. Clicking **Save to the Vault only** writes the fitted project straight into that printer's branch without opening a slicer. On a computer joined to a Hub, fitting a kept `.3mf` project or building a new project from loose parts runs locally into **Working copies**. Keep it as a new revision to send it to the Hub. When building a project from loose parts, SpoolBook arranges them across as many plates as needed for the chosen printer's bed, and puts any part that is too big or too tall on a plate of its own with a note so you can scale, rotate, or split it in the slicer.

## What stays, and choosing a process

Under **2. Process**, **Start with** defaults to **The file's own settings**. With that selected, the project's layers, walls, infill, speeds, and supports stay as the file has them, within the new printer's limits.

If you pick one of the new printer's own processes from the menu instead, SpoolBook shows a tick box underneath ("Bring the … settings changed for this model"), ticked by default. "Changed for this model" means the specific print settings the project's author adjusted away from the slicer's standard process for this model — such as extra walls, a brim, or custom supports. Leaving it ticked brings only those model overrides onto the new printer's process; unticking it uses the printer's process plain.

You can open the list of changed settings below the menu before you decide. If nothing was changed for this model, or the file doesn't say what was changed, SpoolBook tells you there instead.

## What changes and why

When fitting a project to a new printer, SpoolBook adjusts anything that would be unsafe or tied to the old machine:

- Speeds, accelerations, and jerks higher than the new printer allows are lowered to the printer's limits. Percentage speeds (such as `100%`) stay as they are.
- Settings that belong to the old printer — such as arc fitting, exclude object, height slowdown, timelapse mode, and G-code comment options — use the new printer's own values instead when moving to a different printer.
- Filament and printer tweaks saved inside the file stay behind. Each slot uses your chosen filament preset, and the new printer uses its own machine preset.
- Post-processing scripts are never carried over, because a script embedded in a `.3mf` file can run programs on your computer. Add a script back in the slicer only if it is yours.
- Between Orca-family slicers (such as Bambu Studio, OrcaSlicer, and Anycubic Slicer Next), SpoolBook translates shared setting names where it can. If a setting uses a choice the target slicer doesn't have, SpoolBook leaves it out. When that setting was changed for the model, it tells you, so you can set it in the slicer.
- Filament-number settings (such as a support interface filament) follow your new slot mapping automatically.
- Mixed filaments stay mixed. A mix is made again from the slots its filaments move to, in the same shares, and it still fades with height if it did before. This needs OrcaSlicer 2.5.0 or newer, or Bambu Studio 2.5.3 or newer; for other slicers, you pick one filament to print it in.
- OrcaSlicer reads up to 32 filaments and mixes in a project, and Bambu Studio 2.9 up to 64 mixes. When a project has more mixes than fit, the ones that look most alike share a color, and SpoolBook tells you how many. Mixes that come out the same share one either way.

## Enchantments and matching filaments to slots

Any **Enchantments** (or a recipe's layer height) you pick under **2. Process** apply on top of the file's settings or your chosen process, while speeds still stay within what the printer allows.

SpoolBook maps every filament the project uses to your printer's slots automatically — matching the same base material first, then the nearest color, then the same slot number. You can change any mapping row, or swap what's planned in a slot under **3. Filaments**. Each part and painted face moves to the slot you pick, and unused filaments in the file stay tucked away so they don't take up slots.

## Compare settings

Before opening the slicer, click **Compare settings…** under **2. Process** to see side by side what the **New project** will get beside **The file** and **The printer's process**.

- Settings the author changed for the model are marked **Changed for this model**.
- By default, **Compare settings** lists only where the new project differs from the file. Tick **Also show where only the printer's process differs** to see everything else, or use **Find a setting** to filter by name.
- Click a value in **The file** or **The printer's process** to pick it for that setting. Hand-picked values win over enchantments too. Click the same value again to undo it, click **Undo all picks** to clear all of them, and click **Done** when ready.

## Preview the plates

Click **Preview the plates…** before you open or save the project to see it in 3D: every plate on the new printer's bed, with each part and painted face in the color of the slot it moves to. Mixed filament colors keep their blended color in the preview. Nothing is written, and supports and layers appear only after slicing. The preview is on computers only.

## What to check in the slicer before printing

SpoolBook warns you about mismatches it can spot, but always preview the sliced plate before printing:

- Layer height against the nozzle: if the project was made for a different nozzle size, check that layer heights and line widths suit the nozzle installed on the new printer.
- Supports: if you mapped a filament to a different material (for example PLA to PETG), check support gaps, cooling, and any per-object overrides tuned for the old material.
- Prime tower: check the prime tower's size and position if the bed size, filament count, or materials changed.
- Bed size: confirm every object fits cleanly inside the new printer's build space and sits flat on the plate. Scale, rotate, or split oversized parts in the slicer.

## If something looks wrong

- "The project was set up for a … mm nozzle; … has … mm." The file's line widths and layer height were made for a different nozzle. Pick one of the printer's own processes under **2. Process**, or adjust layer height and line widths in the slicer.
- "The file's … mm layers are thicker than this printer's nozzle allows (… mm)." Pick one of the printer's own processes, or lower the layer height in the slicer.
- "… is bigger than this printer's … build space: scale or split it in the slicer." One or more parts exceed the new bed or height limit; scale, rotate, or split them in the slicer before slicing.
- "The project uses … filaments and … has … in this plan, so some share a slot (and a color)." More project filaments are in use than filled slots on the printer. Remap them or plan extra slots under **3. Filaments**.
- "These materials want different bed temperatures…" or "Mixed materials…" Separate incompatible materials onto different plates, map them to matching materials, or set the plate bed temperature inside the shared range (different materials also bond poorly inside one part).
- "… prints every filament at one nozzle temperature" Check **One nozzle temperature** under **3. Filaments** to confirm the shared temperature and flow limit for the filaments this project uses.
- "Lowered to what this printer allows" or "These changes in the file belong to its old printer, so this printer's own are used." Expected safety adjustments for the new machine; open **Compare settings…** if you want to review them.
- "The file runs a post-processing script when it's sliced. SpoolBook left that out…" Intentional protection against untrusted scripts; add the script back in the slicer only if you wrote or trust it.
- "This file doesn't say which settings were changed for the model, so none come along." Keep **The file's own settings** selected under **2. Process** if you want to preserve everything from the file.
- "Transmogrify works on the computer, where your project files are." Open SpoolBook on the desktop computer that has the `.3mf` file, or fit a model stored in your **Vault**.

See also [Slicer presets](presets.md) and [Vault, 3D viewer, model sites, and trash](vault-and-models.md).
