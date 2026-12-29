---
chapter: everyday-use
order: 40
---

# Vault, 3D viewer, model sites, and trash

**Vault** organizes your 3D models and sliced plates right from a folder on your computer or NAS, with a built-in 3D viewer so you can inspect files before slicing or printing.

![Vault showing models as pictures, with folders on the left and tags to filter by on top](/help/screens/help-vault.webp)

## Organizing models in the Vault

- Point SpoolBook to your model folder in **Hub Settings › Vault**.
- Browse models in **Grid** or sortable **List** view, and filter by ownership, category, subcategory, or search terms.
- Drag and drop models onto category branches in the tree to organize them.

## Built-in 3D and G-code viewer

Click any `.3mf`, `.stl`, `.step`, or sliced plate file in the Vault to inspect it in 3D:

- Orbit, pan, and zoom around the model or build plate.
- For sliced `.gcode.3mf` plates, scrub through layers and inspect filament assignments.
- STEP files (`.step` / `.stp`) are converted locally to cached STL meshes by the bundled `spoolbook-step` helper.

To fit a kept `.3mf` project in the Vault to another printer, see [How to fit a project to another printer](fit-project-to-printer.md).

## Model sites

**Model sites** opens MakerWorld, Printables, Thingiverse, Thangs, Cults3D, MyMiniFactory, or any pasted model link in its own SpoolBook window (or sheet in the iPhone app). When you download a model there, SpoolBook catches the file, sends it to your Vault, and keeps the model's page as its source so the designer gets credit.

## Trash

Deleting a Vault file, picture, or timelapse moves it to **Trash** under **Tools** first so you can restore it or empty Trash when you are sure. Media items are removed automatically after 30 days; Vault files stay in Trash until you delete them.
