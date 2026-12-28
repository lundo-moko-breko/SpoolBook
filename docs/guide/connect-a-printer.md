---
chapter: how-to
order: 10
title: How to connect a printer
---

# Connect a printer

SpoolBook talks to printers directly over your local network — no cloud account required. When a printer is connected, **Printer monitor** shows live progress, temperatures, loaded slots, and (where supported) camera video, and you can start, pause, or stop prints after confirming.

To set up a printer's connection, open the printer under **My printers**, click **Edit**, and find **Read it from the printer** under **Live status**.

## What works on each connection

| Connection | Status & temps | Slots / MMU | Camera | Start, pause & stop | Cloud impact |
| --- | --- | --- | --- | --- | --- |
| **Bambu Lab (local network, access code)** | Yes | Yes (AMS / external) | Yes | Needs LAN Only + Developer Mode | Read-only works with cloud on; LAN Only disables Bambu Handy & cloud |
| **Anycubic LAN Mode** | Yes | Yes (ACE Pro) | Not yet | Yes | Turns off Anycubic cloud and app while LAN Mode is on |
| **Klipper (Moonraker), including Rinkhals** | Yes | Yes (when exposed) | Yes | Yes (Rinkhals uses LAN Mode to print) | Local network only; Rinkhals + LAN Mode uses both |

Printing, pausing, and stopping from SpoolBook always ask you to confirm first unless you explicitly turn on automatic start for slicer jobs in [Print from OrcaSlicer](print-from-orcaslicer.md).

## Bambu Lab (local network, access code)

SpoolBook reads status, AMS slots, and the camera directly from your Bambu Lab printer over your local network. Read-only monitoring works even while Bambu's cloud mode is on.

To **start, pause, or stop prints** from SpoolBook, Bambu Lab requires both **LAN Only Mode** and **Developer Mode** to be turned on at the printer (and a microSD card in the printer for file transfers). Turning on LAN Only Mode disconnects the printer from Bambu Handy and Bambu's cloud services until you turn it back off. See Bambu Lab's official guides for [LAN Only Mode](https://wiki.bambulab.com/en/knowledge-sharing/enable-lan-mode) and [Developer Mode](https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode).

1. On the printer's screen, find its **IP address** and 8-character **Access Code** under **Settings › Network (WLAN)** (or **Settings › LAN Only**, depending on the model).
2. Find the printer's **Serial number** under **Settings › Device**.
3. If you want SpoolBook to start, pause, and stop prints, turn on **LAN Only Mode** and **Developer Mode** on the printer's screen, then note the new **Access Code** (toggling LAN mode generates a new code).
4. In SpoolBook, open the printer and click **Edit**, then scroll to **Live status**.
5. Set **Read it from the printer** to **Bambu Lab (local network, access code)**.
6. Enter the **Address**, **Serial number**, and **Access code** (if you added the printer with **Find on my network**, the address and serial number are already filled in).
7. Click **Test**. You should see the printer's model, current state, and slot count, plus a note to save so the access code is stored in your computer's keychain.
8. Click **Save**.

The access code stays in your computer's OS keychain and is never written into your library folder or sent to paired phones. On Linux that's your desktop's keyring; a Linux computer without one (a server, for example) keeps it in a file only your user account can read. When SpoolBook connects the first time, it pins the printer's TLS certificate; if the printer's certificate ever changes, click **Trust again** next to `Trusted certificate` and re-test.

## Anycubic LAN Mode

Works with Anycubic printers that support LAN Mode (**Kobra S1**, **Kobra S1 Max**, **Kobra X**, **Kobra 3**, and **Kobra 4**). Turning on LAN Mode disconnects the printer from Anycubic's cloud and mobile app until you turn it off.

1. On the printer's screen, open **Settings › Network › LAN Mode** and turn it on.
2. Note the printer's **IP address** on the same screen.
3. In SpoolBook, open the printer, click **Edit**, and scroll to **Live status**.
4. Set **Read it from the printer** to **Anycubic LAN Mode (Kobra S1, S1 Max, Kobra X, 3, 4)**.
5. Enter the printer's **Address** (for example `192.168.1.50`).
6. Click **Test**. You should see the printer's model, current state, and ACE slot count.
7. Click **Save**.

SpoolBook does not need an Anycubic account; the printer hands out a session login kept only in memory. Status, ACE slots, starting prints, pausing, and stopping all work. Anycubic's LAN Mode camera video stream cannot be shown in SpoolBook yet.

## Klipper (Moonraker), including Rinkhals

Works with printers running Klipper and Moonraker on your local network (default port `7125`; see the [Moonraker installation docs](https://github.com/Arksine/moonraker/blob/master/docs/installation.md)).

1. Confirm Moonraker is reachable from your computer by opening `http://<printer-ip>:7125/printer/info` in a browser (replace `<printer-ip>` with your printer's address, such as `192.168.1.50`). You should see JSON output rather than an error page.
2. In SpoolBook, open the printer, click **Edit**, and scroll to **Live status**.
3. Set **Read it from the printer** to **Klipper (Moonraker), including Rinkhals**.
4. Enter the printer's **Address** (leave off `:7125` if Moonraker uses the default port, or add `:port` if your printer uses a different port such as `:4408`).
5. Click **Test**. You should see `Found` followed by the printer's model and current state.
6. Click **Save**.

**Anycubic printers with Rinkhals:** If your Anycubic printer has both Rinkhals and Anycubic LAN Mode turned on, choose **Klipper (Moonraker), including Rinkhals**. SpoolBook reads live status and camera video from Rinkhals and sends print jobs through Anycubic LAN Mode.

## Troubleshooting

- **Test times out or fails:** Make sure your computer and printer are on the same network (not a guest Wi-Fi). On macOS, check **System Settings › Privacy & Security › Local Network** and confirm **SpoolBook** is allowed.
- **Bambu Lab rejects the access code:** Re-check the 8-character code on the printer's screen. Turning LAN Only Mode off and on always generates a new code.
- **Bambu Lab shows status, but starting a print fails:** Confirm both **LAN Only Mode** and **Developer Mode** are turned on at the printer, a microSD card is inserted, and the file is a sliced `.gcode.3mf`.
- **Moonraker connection refused:** Check whether your printer uses a non-default port (for example `4408` on some stock Creality Fluidd setups) and include `:port` in **Address**.

## Next steps

Once your printer is connected, set up [Print from OrcaSlicer](print-from-orcaslicer.md) to send sliced jobs straight from your slicer to SpoolBook.
