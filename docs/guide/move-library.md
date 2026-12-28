---
chapter: how-to
order: 80
title: How to move your library to another place
---

# Move your library to another place

SpoolBook can move your library folder to a new location safely—copying and verifying every file before switching this computer over, while keeping the old folder as a backup.

## When you might move your library

- You started with your library in iCloud Drive, OneDrive, Google Drive, or Dropbox, and now want to turn on the Hub with the library on this computer or on a NAS instead.
- You want to move your library onto a larger drive or into a different folder on this computer.

Everything inside the library folder moves together, including Trash and a Vault stored inside the library. If your Vault is in a separate folder outside the library, it stays where it is.

## What to do first on other computers

Before you start a move:

- Close SpoolBook on any other computers that open this library folder directly, or connect them to the Hub first.
- Update or close any computer running a version of SpoolBook older than 0.5.0—older versions do not notice that the library moved and could keep writing to the old folder.
- Start the move from the computer that opens the library folder (and runs the Hub, if the Hub is on). You cannot move a library from a computer that is joined to another computer's Hub.
- Make sure no timelapse is currently being recorded or having its video made, as SpoolBook will not start a move while one is running.

## How to move your library

1. Open **Hub Settings › Library** and click **Move library…**.
2. Click **Choose folder…** and pick an empty folder where you want your library to live.
3. Review the check summary: the current folder, the new folder, the file count, total size, and free space. If SpoolBook reports a problem, fix it or click **Pick another folder**.
4. Click **Move library** to start. SpoolBook copies every file into a hidden folder in the new place, reads each copy back and compares its SHA-256 checksum, briefly pauses writing to copy any last changes, puts the verified copies in place with `library.json` last, and switches this computer to the new folder. For a few seconds more it checks the old folder for late changes; you can close the window meanwhile.
5. While files are copying, you can click **Stop** to cancel. Stopping or hitting an error before the final switch leaves your library untouched in the old folder.
6. When the move finishes, click **Done**. Your library keeps its ID, so paired phones, printed QR or NFC labels, and computers joined to the Hub keep working.

## The old folder

SpoolBook leaves all of your files in the old folder as a backup and never deletes it for you.

Inside the old folder, `library.json` is renamed to `library.moved.json` with where the library went. If another computer running 0.5.0 or newer tries to open the old folder, SpoolBook tells it where the library moved instead of writing there; if it already had the old folder open, it closes it.

Once you have checked that everything looks right in the new place, you can delete the old folder yourself whenever you are ready.

## Going back to the old folder

If you need to go back to the old folder:

1. Quit SpoolBook.
2. In the old folder, rename `library.moved.json` back to `library.json`.
3. Reopen SpoolBook, open **Hub Settings › Library**, click **Switch folder…**, and choose the old folder.

Anything changed in the new place since the move is not in the old folder.
