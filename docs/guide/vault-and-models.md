---
chapter: everyday-use
order: 40
---

# Vault, 3D viewer, model sites, and trash

**Vault** organizes your 3D models, multi-part kits, project revisions, and sliced plates right from a folder on your computer or NAS, with a built-in 3D viewer.

![Vault showing models as pictures, with folders on the left and tags to filter by on top](/help/screens/help-vault.webp)

## Organizing models in the Vault

- Point SpoolBook to your model folder in **Hub Settings › Vault**.
- Browse models in **Grid** or sortable **List** view, and filter by ownership, category, subcategory, or search terms.
- The shortcuts above the folders jump to **All models**, **Incoming review** (when there are models to check), **Recently added** and **Recently edited**. **Recently edited** shows the models changed last (in **Grid** view, newest change first), such as a new revision, a new file, or changed details. A model you only added shows under **Recently added** until you change it.
- Drag and drop models onto category branches in the tree to organize them.

## Folders and Tools

The panel beside your models has two tabs, like file folders. Click **‹** to put the panel away; its tabs stay at the edge of the page, and clicking one brings it back. On a phone, the **Folders and tools** button opens it.

- **Folders**: the shortcuts and your folder tree.
- **Tools**:
  - **Fit this model to a printer…** shows when a model with a project or parts is open.
  - **Transmogrify a file…** picks any `.3mf` on your computer and opens it in **Print setup**, ready to fit to a printer. See [How to fit a project to another printer](fit-project-to-printer.md).
  - **Preview G-code…** shows a sliced file from this device layer by layer.
  - **Watchers…** sets up folders that bring new models in on their own. You can view watchers from a phone or a joined computer too; adding or changing them is done on the Hub's computer.
  - **Vault view** sets what **Recently added** shows (the newest 20 or 50, or the last 7, 30 or 90 days) and how many models **Recently edited** shows. Each device keeps its own choice.

**Transmogrify a file…** is on computers only.

## Models with several parts

When a model folder contains multiple STL, 3MF, or STEP parts, open the model to use the parts browser:

- Folders fold and expand, and **Find a part** filters by name. Switch between **Pictures** and **List** views.
- Tick one or more parts and click Edit part… (or Edit N parts…) to set how many to print, a group name, material, color, print status (**To print**, **Printed**, **Failed**, or **Done**), supports, or notes.
- For STEP files (`.step` / `.stp`), SpoolBook converts them locally to cached STL meshes with the bundled `spoolbook-step` helper. Use **Rebuild mesh** if you want to regenerate a part's mesh.
- Tick the parts you want to print and click **New project for a printer** to pick a printer, assign a loaded filament slot to each part when more than one slot is loaded, arrange the quantities across as many plates as needed for that printer's bed, and open the new project in your slicer. Choosing **On a plate, as they are** arranges them across 256 mm plates instead. If a single part is too big or too tall for the bed, SpoolBook still puts it on a plate of its own and shows a note so you can scale, rotate, or split it in the slicer.

## Adding files to a model

Open a model on a computer and click **+ Add parts…** for more 3D files, **+ Add documents…** for guides and notes, or **+ Add pictures…**. By default, SpoolBook copies the files into the model's folder in your Vault and leaves your originals untouched. A linked folder model stays in your own folder, so add files to it there.

When you drop or choose several model files at once in **Add a model to the Vault**, SpoolBook adds each file as its own model by default. Tick **Put them all in one model** to keep all of those STL, OBJ, STEP, or 3MF files as parts of a single model instead (folders and `.zip` files stay separate models). With that checked, you can also tick **Then make a .3mf for a printer** and pick a printer so SpoolBook opens **New project for a printer** right after the files finish adding, with all loose STL, OBJ, and STEP parts selected.

### Copy or leave files where they are

On the Hub's computer, you can choose **Keep the files** when adding loose 3D part files (`.stl`, `.obj`, `.step`, `.stp`, `.ply`, `.amf`) or a folder:

- **Copy into the model store** (default): SpoolBook copies the files into your model store. `.3mf` projects, `.zip` archives, documents, and pictures are always copied. On joined computers and phones, uploaded files are always copied.
- **Leave them where they are**: SpoolBook notes where each file sits on disk instead of making a second copy. SpoolBook never edits, renames, moves, or deletes your original files. Removing a linked file or moving a model to Trash removes only SpoolBook's entry and leaves your originals untouched.

### Moved files and backups

- If you move, rename, or delete a linked file, or disconnect the drive it lives on, SpoolBook shows it as **Not found** when you open the model. Click **Locate…** on the Hub's computer to point SpoolBook to the file's new location (SpoolBook checks that it is the same file kind and asks before accepting a file whose contents changed).
- You can bring a single linked file, all linked files of a model, or a linked folder into the model store anytime with **Copy into the store**. SpoolBook verifies the copy and leaves your original untouched.
- Linked files do not live inside your model store folder, so a backup of the model store does not include them. Back up their own folders separately, or use **Copy into the store** to keep a copy inside the model store.

## Working copies and revisions

Opening a kept `.3mf` project in a slicer always opens a working copy, so your saved revision never changes on its own.

- When you save changes in the slicer, SpoolBook marks the working copy as **Changed** and lets you choose what to do with it:
  - **Keep as new revision**: saves your work as the next revision. Pick a **Branch** (such as `main` or a printer code) and add **What changed** notes. The previous revision stays safely renamed with its revision number.
  - **Overwrite**: replaces the kept file it came from. The older copy moves to `.spoolbook/trash` for 30 days.
  - **Throw away**: deletes the working copy, with the changes in it. The kept file isn't touched.
- Copies someone is working on at another computer show under **Open on other computers**. See [Connect a computer to a Hub](connect-computer-to-hub.md) for how these backups work.
- Click a kept file to rename it, add a label or notes, set its status (**Tested**, **Good**, **Failed**, or **Archived**), star it with **Use this one first**, or delete it to `.spoolbook/trash` (kept for 30 days; the newest revision on `main` cannot be deleted).

## Slicing and starting a print

- Click **Slice…** on a project to slice a copy with your configured slicer CLI. Choose **Every plate** or **One plate**, decide whether to stop on warnings or allow mixed filament temperatures, or click **Change filaments first…** before slicing.
- Finished `.gcode.3mf` plates appear under **Ready to print**, grouped by printer. If you edit and keep a newer project revision after slicing, SpoolBook flags the old plate with **Older revision** so you know to slice again.
- Click **Print…** on any ready plate to send it to a compatible printer. On a phone, SpoolBook queues the print through your Hub and opens the start options.

## Built-in 3D and G-code viewer

Click any `.3mf`, `.stl`, `.step`, or sliced plate file in the Vault to inspect it in 3D. On a model's page, the metal **3D** button beside each project under **Projects and revisions** opens it straight away:

- Orbit, pan, and zoom around the model or build plate.
- For `.3mf` projects, switch between plates and see each part with its filament and painted colors (including mixed filament colors).
- Click the two-triangles icon beside the **×** to fill the whole SpoolBook window. Its arrows then point inward: click it again (or press Esc) to go back to a sheet. The G-code preview, the project sheet and **Compare settings** have it too.
- For sliced `.gcode.3mf` plates, scrub through layers and inspect filament assignments.

Very detailed models are simplified in the 3D viewer to stay responsive, and files past the viewer's size limit show a message instead (the file itself is untouched).

To fit a kept `.3mf` project in the Vault to another printer, see [How to fit a project to another printer](fit-project-to-printer.md).

## Model sites

**Model sites** opens MakerWorld, Printables, Thingiverse, Thangs, Cults3D, MyMiniFactory, or any pasted model link in its own SpoolBook window (or sheet in the iPhone app). When you download a model there, SpoolBook catches the file, sends it to your Vault, and keeps the model's page as its source so the designer gets credit. On a computer, the **Back**, **Forward** and **Reload** buttons are in the window's bottom left corner.

## Trash

Deleting a model, Vault file, picture, or timelapse moves it to **Trash** under **Tools** first so you can restore it or delete it for good when you are sure.

- **Remove from the Vault** stops listing the model, while leaving its files in the model store.
- **Move to Trash** moves the model and its stored files to Trash. For a linked model (where your files live in your own folder), only the Vault entry goes to Trash (shown as **Linked: only the entry**) and your own files stay where they are.

### Restore or delete items in Trash

1. Open **Trash** under **Tools** on the Hub's computer.
2. Filter the list with **All**, **Vault models**, **Vault files**, **Pictures**, or **Timelapses**.
3. Click **Restore** to put an item back where it came from, or click **Delete now** and then **Delete permanently** to remove one item for good.
4. Click **Empty trash** and confirm to permanently delete everything in Trash at once.

- Pictures and timelapses show how many days remain and are removed automatically after 30 days. Vault models and Vault files stay until you delete them.
- Any computer or phone connected to the Hub can move a model to Trash. Viewing Trash, restoring items, and emptying Trash happen on the Hub's computer.

## Try colors and painted models

In the computer app, open any `.3mf` project in the 3D viewer (click **3D** beside the project) and click **Try colors** to preview other filament colors on parts and painted faces without changing the file, the Vault, or your library.

### Compare a fourth color (CMYK projects)

When a project has cyan, magenta, yellow, and at least one other filament, **Try colors** opens on **Compare 4th color**:

1. All four views turn together: **As in the file**, **White**, **Black**, and **Gray**.
2. If the project includes both black and white, choose which slot to test from **Color to try**.
3. Switch to **Play with colors** whenever you want to adjust individual colors or mixes.

### Play with colors and painted areas

1. Click any painted area or part on the 3D model to highlight and scroll to its filament in the list on the right.
2. Use the color swatch to try any color, or pick one of your own spools from **Use a spool…** (each filament and color is listed once, same material first).
3. For mixed filaments, drag the share sliders, swap base filaments, or click **Add 3rd filament** to see the painted faces and parts update live.
4. Use **Undo**, **Back to the file's colors**, and **Compare (hold)** to check against the original, then click **Back to viewer** when you are done. Nothing is saved when you close the view.

Colors on screen are an estimate. Printed mixes depend on the filament, layer height, and light.
