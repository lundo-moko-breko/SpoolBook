---
chapter: start-here
order: 30
---

# Where your files live

![Diagram showing Bundled Lore inside the app, your Library folder of plain files, and your optional Vault folder for 3D models](where-files-live-diagram.svg)

SpoolBook keeps three kinds of data separate so your own records stay small, portable, and easy to back up.

## 1. Bundled Lore (ships with SpoolBook)

Bundled Lore is the built-in reference catalog of filaments, colors, barcodes, printer profiles, and starter presets. It updates automatically whenever you update SpoolBook. You do not need to back it up or edit it directly.

## 2. Your Library folder

Your Library folder holds everything that belongs to your workshop:

- Your spools, filament variants, and custom filaments
- Your printers, loaded slots, and calibration measurements
- Your print log, alerts, tickets, maintenance schedules, and notes
- Finished-print pictures, snapshots, and timelapses

Each record is stored as its own small plain file inside the folder you chose. You can keep this folder inside iCloud Drive, OneDrive, Google Drive, or a local backup so it stays safe and readable without needing SpoolBook to open it.

You can check or switch your library folder in **Hub Settings › Library**.

## 3. Your Vault folder (3D models)

Large 3D model files (`.3mf`, `.stl`, `.step`, and sliced plates) live in a separate **Vault** folder so they do not bloat your main library folder. Configure where your Vault lives in **Hub Settings › Vault** (and set a local path for this computer in **Device Settings › Hub connection** if needed).

## Cloud folder or Hub

![Diagram comparing a shared cloud folder without a Hub to a SpoolBook Hub with the library on this computer or a NAS](cloud-or-hub-diagram.svg)

Keeping your library folder in iCloud Drive, OneDrive, Google Drive, or Dropbox suits a small setup of one or two computers without a Hub—the cloud drive syncs the files between them.

When you turn on the Hub, other computers and phones join the Hub instead of opening the folder directly. In that setup, keeping the library on this computer or on a NAS avoids cloud-sync conflicts. One computer with its Hub turned on just for a phone can still keep its library in a cloud folder; SpoolBook notices cloud-drive folders and explains the trade-off, but never blocks you.

If your library is already in a cloud folder and you want to move it to this computer or a NAS, see [Move your library to another place](move-library.md).

## Device settings stay on each device

Personal preferences like your theme, light or dark mode, time zone, sidebar order, local slicer paths, and OS permissions stay on each computer or phone separately under **Device Settings**.
