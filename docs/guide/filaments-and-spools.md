---
chapter: everyday-use
order: 10
---

# Filaments, spools, and tracking levels

SpoolBook separates a **filament** (brand, material, and color) from the individual **spools** you own. That way you can hold three spools of the same matte black PLA and still see the combined total or track each roll separately.

![My filaments screen showing filament rows, color swatches, and spool counts](/help/screens/help-filaments.webp)

## Adding filaments and spools

- Open **My filaments** in the sidebar to search the built-in catalog or add a custom filament.
- Use **Bulk add spools** (or **Bulk add colors** when using **Just brands and colors**) under **Tools** to scan barcodes or add a whole shelf in one session.
- Attach a QR label or NFC tag to each roll so you can look it up or move it in one scan (see [Labels and NFC tags](labels-and-nfc.md)).

### Worked example: Bulk add spools

Suppose a box of six rolls arrives from the same store and you want them all on your dry shelf with QR stickers:

1. Open **Bulk add spools** under **Tools**.
2. Under **Applies to every scan**, fill in **Price each**, **Bought from**, **Bought on**, **Lot or batch**, and **Put them** (for example, Dry Box A).
3. Tick **Link a QR label to each** if you have blank stickers ready (or leave it unticked and print stickers at the end), and set **Spools per scan** to `1` (or up to `20` if you are scanning one box barcode for several identical rolls).
4. Scan the first roll's UPC/EAN barcode. If SpoolBook has not seen that barcode before, pick the matching filament once so SpoolBook remembers it for future scans (you can also save a multi-roll box as a pack).
5. If **Link a QR label to each** is ticked, scan a blank SpoolBook QR sticker to link it right away.
6. Repeat for the rest of the box. When you finish, check **This batch** and print QR stickers for any unlabelled rolls in one sheet.

## Finding filaments and spools

**My filaments** has two views, with a switch at the top:

- **Filaments** groups what you own by material. Pick one to see its colors, spools, prices and presets.
- **Spools** lists every spool on its own line. Click a column's name to sort by it. Wider windows show more columns.

The search box looks through both. The side panel has two tabs:

- **Filters** narrows either view to spools that are loaded, running low or sealed, or by material, place or color. **Used up** is there in the Spools view. The number beside each filter is how many spools you'd see.
- **Tools** has bulk add, product pages, locations and labels, and lets you group filaments by brand, color or place instead.

On a phone or a small tablet, tap **Filters** to slide the panel out. On a phone, the switch between Filaments and Spools is there too, and **Large** gives the spool list bigger rows with each spool's label code.

## Change several spools at once

Tick spools in the **Spools** view to change them together: price, store, purchase date, lot, opened date, dried date, location, or used up. On a phone, tap **Select** first to get the tick boxes. On a computer, hold Shift to tick everything in between. Remaining grams are updated per spool (when you weigh a roll or when a connected printer finishes a print), not in bulk here.

### Worked example: Change several spools

Suppose you just dried four PETG spools and moved them into a sealed tote:

1. Open **My filaments** and switch to **Spools**.
2. Pick **PETG** under **Filters**, or search for the spools.
3. Tick the four spools you dried.
4. Click **Dried today** (**Dried** on a phone or tablet).
5. Under **Put them**, pick your sealed tote and click **Apply to 4 spools**. On a phone or tablet, tap **Move…** and pick the tote.

An **Undo** button appears after each change. Use **Delete…** only for mistakes, because it deletes permanently.

Adjust the running-low threshold in **Hub Settings › What to track** so low colors appear automatically on **Shopping**.

## Scan station

Open **Scan station** under **Tools** to move spools, log drying or opening dates, mark rolls used up, or look up a spool with a USB/Bluetooth barcode scanner, your webcam (**Use camera**), typed codes, or phone camera and NFC (**Read a spool's chip**).

### Worked example: Scan station

Suppose you are putting five spools away onto a shelf after printing:

1. Open **Scan station** under **Tools** and pick **Move** mode.
2. Scan the shelf's QR label first, then scan each of the five spools one after another — SpoolBook moves every spool to that shelf without making you re-scan the shelf each time (or scan one spool first and then its destination).
3. Switch mode to **Dried today**, **Opened today**, **Used up**, or **Look up** for single-scan updates. You can also move a Bluetooth sensor by scanning its QR label and then a dry box's label.
4. Every scan appears in the log below with an **Undo** button if you scanned the wrong roll.

Configure per-device scan behavior — including **Where this device is** (default shelf), how long a scanned place counts for the spools you scan after it, and **Trusted scan** — in **Device Settings › Scanning and labels**.

## Tracking levels

SpoolBook adapts to how much detail you want to maintain. Switch levels at any time in **Hub Settings › What to track**:

- **Just brands and colors:** Keep a list of the brands and colors you own without counting individual rolls.
- **Simple:** Count individual spools, know where each one is, and use QR labels. No weighing or drying prompts.
- **Print farm:** Adds NFC chips, weighing a spool when you open it and when it is used up, drying, desiccant, and opened dates. Marks a spool low at 20%.
- **Tinkerer:** Everything Print farm tracks, with a weight at every change. Marks a spool low at 15%.
- **Your own mix:** Toggle individual features on or off to match your workshop.
