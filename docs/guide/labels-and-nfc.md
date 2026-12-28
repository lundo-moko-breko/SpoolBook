---
chapter: everyday-use
order: 80
---

# Labels and NFC tags

![Labels screen with a sheet of spool stickers open, its print settings, and a round QR label](/help/screens/help-labels.webp)

Labels are optional. You can track every spool without a single sticker. When you want them, QR labels make finding and moving spools a one-scan job.

## QR labels

Each label carries a QR code and a short code in plain text (like `K7Q2MX`). The QR code opens the spool on any phone. SpoolBook's own scanner reads it too, or you can type the code.

- **Make a sheet**: on **Labels**, choose **+ Add more labels**, pick how many and the stock, and print. Labels start blank and link to whatever you scan them with first. You can also link them ahead of time.
- **Print again**: **Sheet from existing labels** lets you filter, tick the codes you want, and make a reprint sheet on any stock.
- **Labels for places and printers**: a label can sit on a shelf, a dry box, a printer or a printer slot. Scanning it shows what's there.

### Stocks

SpoolBook knows common Avery sheets (US Letter and A4), round labels and label printers (Brother, Dymo, Niimbot and similar). If your sheet isn't listed, or the print is a little off, open **Page layouts…** to set:

- the page size
- the label size and shape
- how many labels across and down
- the margins and gaps

Then print a **Test page** on plain paper and hold it against a sheet up to the light.

### Templates

**Templates…** sets what goes where on a label. Drag fields to move them and drag the corner to size them. Each field can show any value:

- name, brand, material, color
- temperatures, weight
- where it is, store, lot
- dates (bought, opened, dried)
- your own text

On round labels, text can run along the top or bottom edge. Built-in templates can be changed, and **Reset to original** brings them back. Pick the one new sheets use with **Use for new sheets**.

## NFC tags

On the phone app, a spool's **NFC tag** section can write a tag for it:

- **OpenSpool** (NTAG215 or NTAG216): open data that many printers and tools read, plus a link that opens the spool.
- **Anycubic ACE** (any NTAG): the format Anycubic's ACE units read.

SpoolBook always remembers the chip's serial number, so scanning the tag finds the spool even if its data changes.

### A maker's own chip

Some spools come with a chip from the maker (Anycubic, for example). Scan it in **Add spools** and SpoolBook guesses the filament and color from it, then links the chip to that spool. No sticker of your own is needed.

SpoolBook never copies, forges or unlocks makers' signed tags (Bambu Lab's, for example).

The **Labels** page lists QR stickers and NFC chips separately.
