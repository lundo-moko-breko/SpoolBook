---
chapter: something-doesnt-work
order: 60
---

# Library folder, sync conflicts, or missing files

## What you see

Recent edits do not show up, **Hub Settings › Library** shows a **Needs attention** notice, or cloud sync created a duplicate conflict file.

Or SpoolBook opens on **Hub Settings › Library** and says **SpoolBook can't reach your library folder**.

## Why it happens

- **Cloud drive still syncing:** iCloud Drive, OneDrive, or Google Drive may still be downloading files or keeping them "online-only" instead of downloaded locally.
- **Two computers edited the same record offline:** Cloud sync keeps both versions as separate files so nothing is silently lost.
- **Drive not connected:** The folder is on a NAS or other drive that isn't connected right now. Your library is still set up on this computer.
- **Folder moved or renamed:** SpoolBook still points to the old folder path.

## When SpoolBook can't reach the folder

1. Connect the drive again. SpoolBook looks every 10 seconds and opens the library by itself, or click **Try again**.
2. If the folder is somewhere else now, click **Choose the folder again…** and pick the one that contains `library.json`.
3. If a Hub on another computer has the library, click **Connect to a Hub instead**, which opens **Device Settings › Hub connection**. See [Connect another computer to your Hub](connect-computer-to-hub.md).

## What to do

1. Open **Hub Settings › Library** and click **Rescan library** to re-read every file in the folder.
2. Check the **Needs attention** section in **Hub Settings › Library** for the exact file path and message explaining any unreadable or conflicting file.
3. If your library lives in iCloud Drive, OneDrive, or Google Drive, set the folder to **Always keep on this device** so files are not evicted to the cloud.
4. If you moved the folder, click **Switch folder…** in **Hub Settings › Library** and point SpoolBook to the new location. See [Where your files live](where-files-live.md) for how Library, Vault, and Bundled Lore fit together.
