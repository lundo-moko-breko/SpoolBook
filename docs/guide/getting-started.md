---
chapter: start-here
order: 10
---

# Getting started with SpoolBook

SpoolBook keeps track of your filament spools, printers, prints, and files on your own computer. Nothing is uploaded to a cloud account, and everything lives in plain files inside a library folder you choose.

## 1. Install SpoolBook

Download the latest release from the SpoolBook download page (`spoolbook.net/download`).

- **macOS:** Open the `.dmg` file and drag **SpoolBook** to **Applications**. The Mac build is universal (Apple silicon and Intel), signed, and notarized by Apple.
- **Windows:** Run the 64-bit installer (Windows 10 or 11). The Windows installer is not code-signed yet, so Windows SmartScreen may show an "unknown publisher" warning. Click **More info**, then **Run anyway** if you want to proceed.
- **Linux:** Use the AppImage (mark it executable and run it), install the `.deb` package, or add the Debian/Ubuntu `apt` repository (64-bit Intel/AMD, Debian 12 / Ubuntu 22.04 and newer — instructions are on `spoolbook.net/download#apt`).

Phones and tablets connect through your browser once you turn on the Hub on your computer.

## 2. Choose your library folder

1. Open SpoolBook.
2. Open **Hub Settings › Library** and click **Start a new library…**, then pick a folder (for example `SpoolBook` in your Documents folder). If you already have a library, click **Use my existing library…** instead.
3. You should see **My printers**, **My filaments**, **Printer monitor**, and **Vault** in the sidebar, all empty and ready to use.

Your library folder holds plain YAML files, photos, and sliced files. Keep it on local storage or a synced folder (see the note below if you use two computers).

## 3. Add your first printer and live connection

1. Open **My printers** and click **+ Add printer**.
2. Pick your printer from the catalog (or click **Find on my network** to spot printers on your local network), give it a nickname, and check its nozzle size and multi-material unit (AMS, ACE Pro, CFS, or spool holder).
3. Under **Live status**, open **Read it from the printer** and pick your printer's connection type:
   - **Bambu Lab (local network, access code)**
   - **Anycubic LAN Mode (Kobra S1, S1 Max, Kobra X, 3, 4)**
   - **Klipper (Moonraker), including Rinkhals**
4. Enter the printer's address (and for Bambu Lab, its serial number and 8-character access code), then click **Test**.
5. When it works, you should see the printer's model, current state, and slot count right next to the **Test** button. Click **Add printer** (or **Save**).

For exact printer menu paths and what each connection supports, see [Connect a printer](connect-a-printer.md).

## 4. Add your first spools

1. Open **My filaments** and click **+ Add filament**.
2. Find your filament in the catalog by brand, material, and color, then add your spools of it.
3. To load a spool, open the printer under **My printers** and click **Load…** on an empty slot.

## 5. Run your first print

You can send prints straight from OrcaSlicer, drop sliced files into a printer's watch folder, or start a print from **Printer monitor** with **Print a file…**.

- To send prints from OrcaSlicer and sync loaded filaments back into the slicer, follow [Print from OrcaSlicer](print-from-orcaslicer.md).
- Prints on a connected printer are recorded for you in **Lore › Print log**. Without a live connection, open the spool after a print and use **Weigh…** to update what is left on it.

## 6. Turn on the Hub and pair your phone

1. Open **Hub Settings › Overview**.
2. Tick **Share this library from this computer**. When it is running, you should see `Running at` followed by your computer's local address.
3. Open **Hub Settings › Paired devices** and click **Pair a phone, tablet or Familiar…** to show a QR code.
4. Point your phone's camera at the QR code, open the link, accept the private-network certificate warning on the first visit, and tap **Pair this device**.
5. Follow the prompt on the pairing page to trust the Hub's certificate so the browser warning goes away, and add the page to your phone's home screen.

Full phone pairing and certificate steps are in [Use SpoolBook on your phone](phone-and-hub.md).

## If something doesn't work

### macOS Local Network permission

If SpoolBook cannot find printers on your network or your phone cannot reach the Hub on a Mac:

1. Open macOS **System Settings › Privacy & Security › Local Network**.
2. Make sure **SpoolBook** is turned on.
3. Quit and reopen SpoolBook, then try **Test** again.

### Printer not found

- Check that the printer and the computer running SpoolBook are on the same local network (not a guest Wi-Fi).
- Try typing the printer's IP address directly (for example `192.168.1.50`) instead of a `.local` name.
- For Bambu Lab, check that the 8-character **Access Code** matches what is currently on the printer's screen (toggling LAN mode generates a new code).
- For Anycubic, make sure **LAN Mode** is turned on at the printer.
- For Klipper, include `:port` after the address if Moonraker is not on port `7125`.

### Phone certificate warning

Because the Hub runs on your own local network rather than a public website, it creates its own certificate authority. On the first visit, your phone's browser warns that the site is not private. Continue past the warning once, then install and trust the Hub's certificate from the pairing page (or **Hub Settings › Paired devices**). See [Use SpoolBook on your phone](phone-and-hub.md) for iPhone and Android steps.

### Two computers on one library

Only one computer should run the Hub for a library at a time. If you sync your library folder across two computers (with iCloud Drive, Syncthing, Dropbox, or a network share), keep **Share this library from this computer** turned on for just one always-on computer, and avoid editing the exact same record on both computers at the same moment. Secrets (printer access codes, notification tokens, and Hub keys) stay in each computer's OS keychain and are never written into the library folder.

## More guides

- [Connect a printer](connect-a-printer.md) — Bambu Lab, Anycubic LAN Mode, and Klipper/Moonraker setup
- [Print from OrcaSlicer](print-from-orcaslicer.md) — Slicer keys, Filament Sync, supported printers, and watch folders
- [Use SpoolBook on your phone](phone-and-hub.md) — Turn on the Hub, pair phones, and trust the Hub certificate
- [Phone notifications with ntfy](phone-notifications.md) — Push alerts on your phone, quiet hours, Pushover, and webhooks
- [Reach SpoolBook away from home with Tailscale](away-from-home-tailscale.md) — Access your Hub and alerts off your home Wi-Fi
- [Labels and NFC tags](labels-and-nfc.md) — Print QR labels and tap NFC tags to open spools
- [Slicer presets](presets.md) — Track and link filament and print presets
- [Bluetooth hygrometers](ble-hygrometers.md) — Read temperature and humidity from dry-box sensors
