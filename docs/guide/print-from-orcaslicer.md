---
chapter: how-to
order: 20
title: How to print from OrcaSlicer
---

# Print from OrcaSlicer

You can send sliced files straight from OrcaSlicer to SpoolBook. Instead of going straight to the printer, OrcaSlicer sends the job to SpoolBook's Hub, opens SpoolBook's **Start print** card in the slicer's **Device** tab so you can confirm slots and options, and then shows that printer's live monitor while it prints.

Before you start:

- Connect the printer in SpoolBook first ([Connect a printer](connect-a-printer.md)). The **Send from your slicer** box only appears on printers with a live connection (**Bambu Lab**, **Anycubic LAN Mode**, or **Klipper (Moonraker)**).
- Turn on the Hub in **Hub Settings › Overview** (**Share this library from this computer**). Slicers send through the Hub's local slicer bridge.

## 1. Make a slicer key in SpoolBook

1. Open your printer under **My printers** and click **Edit**.
2. Scroll to **Send from your slicer**.
3. If OrcaSlicer runs on another computer on your network, change **The slicer runs on** from **This computer** to your computer's network address.
4. Click **Make a slicer key**.
5. You should see three copyable fields: **Host**, **API key** (shown once), and **Device UI**.

Each key is scoped to that single printer and only allows watching or controlling that printer and saving print records. Clicking **Make a slicer key** again replaces and stops the old key.

## 2. Connect OrcaSlicer to SpoolBook

1. In OrcaSlicer, select your printer's preset and click the **Wi-Fi icon** next to it (**Connection**).
   - **Bambu Lab printers:** OrcaSlicer hides the Wi-Fi icon until you turn on **Use 3rd-party print host** — see the Bambu Lab section below first.
2. Set **Host type** to **OctoPrint**.
3. Paste SpoolBook's **Host** into **Hostname, IP or URL** (it looks like `http://<hub-address>:7130/p/<printer-id>`).
4. Paste SpoolBook's **API key** into **API Key / Password**.
5. Paste SpoolBook's **Device UI** into **Device UI**.
6. Click **Test**. You should see a success message from OrcaSlicer. Click **OK** to save.

## 3. Send your first print

1. Slice a model in OrcaSlicer and click **Print** (or **Send**).
2. Switch to OrcaSlicer's **Device** tab. You should see SpoolBook's **Start print** card with the job's filaments matched to your loaded slots.
3. Review the slot mapping and options, then click **Start**. The **Device** tab switches to SpoolBook's live monitor for that printer.

### Ask me vs. Start right away

In the same **Edit** window, right below **Send from your slicer**, you can choose **When the slicer says Print**:

- **Ask me (show the sheet)** (default): Always opens the **Start print** card so you can check slots and press **Start**.
- **Start right away if everything matches**: Starts the print automatically only when the printer is online, not under maintenance, the file fits the printer, the plate is idle or marked clear, and every filament in the file matches a distinct loaded slot by material and color. If anything does not match, SpoolBook pauses on the **Start print** card and tells you why.

Using **Upload** (Send without printing) always opens the **Start print** card.

If the printer is busy, choose the slots and options on the card and click **Queue it**. When the print is done, **Plate cleared, start next** starts the queued file with those choices. If you close the card without choosing, the file waits as **not set up**, and the queue's button shows the card before anything starts.

## 4. Filament Sync from SpoolBook (OrcaSlicer 2.5 and later)

OrcaSlicer 2.5 and later ([OrcaSlicer 2.5.0 release notes](https://www.orcaslicer.com/wiki/releases/release_2_5_0)) support pulling loaded spools, colors, and presets straight into OrcaSlicer's **Prepare** tab via the Moonraker printer agent.

1. Finish steps 1 and 2 above first.
2. In OrcaSlicer, turn on **Advanced** view, open your printer preset's **Basic information** tab, set **Printer Agent** to **Moonraker**, and save the preset.
3. On OrcaSlicer's **Prepare** tab, click the **Sync** button next to **Filaments**.
4. Each slot fills with the filament loaded in SpoolBook, in its color, using the matching filament preset (or the generic preset for that material).

In SpoolBook, open **Filament Sync from SpoolBook** under **Send from your slicer** and click **What Sync will send** to preview each slot and which OrcaSlicer preset it maps to. SpoolBook never edits your OrcaSlicer presets on disk; you can switch **Printer Agent** back at any time.

## Setup by printer family

### Bambu Lab

- **OrcaSlicer:** Turn on **Advanced** view, open your printer preset's **Basic information** tab, tick **Use 3rd-party print host**, and save the preset. The Wi-Fi icon now appears so you can paste SpoolBook's **Host**, **API key**, and **Device UI**.
- **Printer settings:** Starting prints from SpoolBook requires **LAN Only Mode** and **Developer Mode** on at the printer (see [Connect a printer](connect-a-printer.md)).
- **Bambu Studio:** Bambu Studio does not have a 3rd-party print host setting. Use **Watch folder** in the printer's **Edit** window (export a `.gcode.3mf` into that folder and it joins the printer's queue, then moves to `Added`), or click **Print a file…** on **Printer monitor**.

### Anycubic

- **OrcaSlicer:** Follow steps 1 and 2 above directly. Make sure **LAN Mode** is turned on at the printer.
- **Anycubic Slicer Next:** Based on OrcaSlicer, so it should offer the same **OctoPrint** connection dialog for **Host**, **API key**, and **Device UI**. We have not tried it yet. If you prefer not to change the slicer connection, you can also export a sliced file into the printer's **Watch folder**.

### Klipper (Creality, Elegoo, Qidi, Sovol, Voron, and others)

Any printer running Klipper with an accessible Moonraker API (port `7125`, or another port such as `4408` on some stock Creality Fluidd setups) connects to SpoolBook and takes prints from OrcaSlicer through the steps above.

- **Creality:** K2 / K2 Plus expose stock Moonraker on port `7125`. Ender-3 V3 / V3 Plus expose Fluidd/Moonraker on port `4408` (enter `192.168.1.50:4408` in SpoolBook's **Address**). K1 series printers need root access with Moonraker installed.
- **Elegoo:** Neptune 4 / Pro / Plus / Max and OrangeStorm Giga run Klipper + Moonraker. Note that the **Elegoo Centauri** uses Elegoo's SDCP protocol (port `3030`), not Moonraker, so it is not natively connected yet.
- **Qidi:** Q1 Pro, Q2 / Q2C, X-Smart 3 / 5, X-Plus 3 / 4 / 5, and X-Max 3 / 4 expose Moonraker on port `7125`.
- **Sovol:** SV06 ACE / Plus ACE, SV07 Plus, SV08 / SV08 MAX, and Sovol Zero expose Moonraker on port `7125`.
- **Voron, RatRig, FLSun (S1 / T1 / V400), Snapmaker U1:** Standard Klipper/Moonraker on port `7125`.

## Printer compatibility table

We mark a model **Tried by us** only when we have tested it hands-on. Everything else is **Should work** based on its documented protocol.

| Maker and models | Connection in SpoolBook | Send from OrcaSlicer | Status & notes |
| --- | --- | --- | --- |
| **Bambu Lab A1** | Bambu Lab (local network, access code) | Yes (`Use 3rd-party print host`) | **Tried by us.** Needs LAN Only + Developer Mode to print. |
| **Bambu Lab** (A1 mini, P1P, P1S, P2S, X1, X1C, X1E, H2D, H2S, H2C) | Bambu Lab (local network, access code) | Yes (`Use 3rd-party print host`) | **Should work.** Same local protocol; needs LAN Only + Developer Mode to print. |
| **Anycubic Kobra S1 Max** | Anycubic LAN Mode (or Rinkhals) | Yes | **Tried by us** with OrcaSlicer. Anycubic Slicer Next should work. LAN Mode turns off Anycubic cloud; camera needs Rinkhals. |
| **Anycubic** (Kobra S1, Kobra X, Kobra 3 / 3 V2 / 3 Max, Kobra 4) | Anycubic LAN Mode | Yes (OrcaSlicer or Anycubic Slicer Next) | **Should work.** Same LAN Mode protocol. |
| **Creality** (K2 / K2 Plus; Ender-3 V3 / Plus; rooted K1 series) | Klipper (Moonraker) | Yes | **Should work.** K2 uses `:7125`; stock Ender-3 V3 uses `:4408`; K1 requires root. |
| **Elegoo** (Neptune 4 series, OrangeStorm Giga) | Klipper (Moonraker) | Yes | **Should work.** Centauri uses SDCP (`3030`) and is not supported yet. |
| **Qidi** (Q1 Pro, Q2 / Q2C, X-Smart 3 / 5, X-Plus 3 / 4 / 5, X-Max 3 / 4) | Klipper (Moonraker) | Yes | **Should work.** Moonraker on `:7125`. |
| **Sovol** (SV06 ACE / Plus ACE, SV07 Plus, SV08 / MAX, Zero) | Klipper (Moonraker) | Yes | **Should work.** Moonraker on `:7125`. |
| **Voron, RatRig, FLSun (S1 / T1 / V400), Snapmaker U1** | Klipper (Moonraker) | Yes | **Should work.** Standard Moonraker on `:7125`. |

## Printers we don't know

If your printer is not in the table above:

1. **Check if it runs Klipper and Moonraker:** Find your printer's IP address on your router or printer screen, then open `http://<printer-ip>:7125/printer/info` in a browser. If you see JSON text, pick **Klipper (Moonraker), including Rinkhals** in SpoolBook and follow the steps above.
2. **Add it as a custom printer:** In **My printers**, click **+ Add printer**, pick the closest catalog model and rename the **Model** field to your printer's name. Set its nozzle size and filament feeds to match.
3. **If your printer cannot connect directly yet** (for example PrusaLink, Elegoo Centauri SDCP, Flashforge LAN HTTP, or USB-only Marlin printers): **Send from your slicer** and **Watch folder** do not appear without a live connection, because SpoolBook cannot start the print on that printer. You can still:
   - Import your sliced files or projects into **Vault** to keep models, notes, and presets together.
   - Export and print from your slicer as usual.
   - Open the spool and use **Weigh…** after a print, so what is left on it stays accurate.

## Troubleshooting

- **Test fails in OrcaSlicer:** Confirm the Hub is running in **Hub Settings › Overview**, **Host type** is set to **OctoPrint**, and **Host** starts with `http://` (the local slicer bridge uses plain HTTP, not HTTPS).
- **Wrong address when slicing from another computer:** Change **The slicer runs on** in **Send from your slicer** from **This computer** (`127.0.0.1`) to your Hub computer's LAN address, then copy the new **Host** and **Device UI**.
- **401 / Unauthorized after regenerating a key:** Making a new slicer key immediately invalidates the previous one. Paste the new **API key** and **Device UI** into OrcaSlicer and press **OK**.
- **Port 7130 or firewall blocked:** The slicer bridge listens on port `7130` by default and automatically tries `7131`, `7132`, and `7133` if `7130` is busy (if all four are taken, the Hub runs without the slicer bridge). Always copy the exact **Host** shown in SpoolBook, and allow SpoolBook through your computer's firewall if OrcaSlicer runs on a different machine.
