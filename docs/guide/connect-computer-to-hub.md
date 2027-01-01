---
chapter: how-to
order: 60
title: How to connect another computer to your Hub
---

# Connect another computer to your Hub

A second desktop computer can open your library over your home network through SpoolBook's **Hub**, instead of pointing at a synced folder. Only one computer hosts the Hub at a time; the second computer joins it as a paired device.

## 1. Copy a pairing link on the Hub's computer

1. On the computer running the Hub, open **Hub Settings › Paired devices**.
2. Click **Pair a phone, tablet or Familiar…**.
3. Under the QR code, click **Copy link**.

Each pairing link works once and expires after 10 minutes.

## 2. Start connecting on the second computer

- During first-time setup in **Set up SpoolBook**, choose **Join an existing system**.
- If SpoolBook is already set up on this computer, open **Device Settings › Hub connection** and click **Connect to a Hub instead** (or **Connect to a Hub…** if no library is open yet). You can also reopen the guided flow with **Open setup wizard…**. (**Hub Settings** are about a Hub on this computer. The note at the top of **Overview** and **Library** there takes you to the right page.)

This option is only for the desktop app on another computer — not phones, the demo, or a browser tab opened from the Hub.

## 3. Check the link and confirm the Hub

1. Paste the link into **Pairing link** and click **Check link**.
2. SpoolBook does not show check words or a confirmation code to compare by hand. Instead, it fetches the Hub's certificate and checks it automatically against the certificate fingerprint inside the pairing link before sending the one-time code.
3. When the certificate matches, the screen shows **Hub found** with the Hub's **Library** name and **Address** so you can confirm it is the right computer.
4. Enter a **Name for this computer** (up to 60 characters — this is the name shown under **Hub Settings › Paired devices** on the Hub), then click **Next** in the setup wizard or **Connect** in **Device Settings**.

If the certificate does not match, SpoolBook blocks connecting and hides the connect button. Do not connect — copy a new link on the Hub's computer and click **Use a different link**. If the link has expired, was already used, or the Hub cannot be reached, SpoolBook reports the problem and lets you try a fresh link.

## 4. Library folder, Vault folder, and working copies

In the setup wizard's join flow, SpoolBook asks two optional folder questions:

- **Library folder:** Whether this computer can open the Library folder itself. Leave it on **No (default)** to read and write through the Hub over the network. Choose **Yes, choose the folder** only if this computer has direct file access to the exact same library folder the Hub uses (for example, a mounted NAS share). If you pick a folder for a different library, SpoolBook rejects it and offers **Continue without direct library folder**.
- **Vault folder:** Whether this computer can open the Vault folder itself. Leave it on **No (default)** to fetch models through the Hub when needed, or choose **Yes, choose the folder** to open models directly from a shared Vault folder.

For now SpoolBook only remembers these folders: a joined computer still gets everything through the Hub, whatever you choose here.

Whenever either Library or Vault is set to **No (default)**, SpoolBook asks where to keep temporary local **Working copies** of models or files opened from the Hub: **Default place** (SpoolBook's standard local cache folder) or **Choose a folder**. If both folders are direct, this step is skipped.

Nothing is saved until you click **Connect** on the **Ready to connect** screen, and **Back** works until pairing succeeds. After connecting, **Device Settings › Hub connection** lists any **Direct library folder**, **Direct Vault folder**, and **Working copies** folder you chose.

## When the Hub is offline or this computer is removed

- If the Hub computer is offline or unreachable, a banner at the top of the window says the Hub cannot be reached and offers **Try again**; you can also click **Check again** in **Device Settings › Hub connection**. SpoolBook also keeps checking for the Hub automatically in the background (even while you are typing in a field, without losing what you typed) and reconnects as soon as it answers. While the Hub is unreachable, **Hub Settings** is read-only until it comes back, while **Device Settings** still works.
- If this computer is removed under **Hub Settings › Paired devices** on the Hub, SpoolBook notices right away: the banner shows **Pair again** and **Device Settings › Hub connection** shows **Pair again…**. Copy a fresh pairing link on the Hub and pair again — your saved folder choices and previous local folder are kept.

## Disconnect from the Hub

Open **Device Settings › Hub connection**, click **Disconnect**, and confirm in the dialog. Disconnecting returns this computer to the local library folder it used before (and restarts its own Hub if it was hosting one before), or to the library chooser if it had none. Nothing is deleted on the Hub or on this computer.

## Open a Vault model in a slicer

On a joined computer, a model opens in the slicer on that computer:

1. Open the model in the **Vault** and click **Open in** followed by your slicer's name, for example OrcaSlicer. SpoolBook gets the file from the Hub, so a big one takes a moment.
2. Change it and save in the slicer as usual. The copy shows up under **Working copies**, marked **On this computer**.
3. To keep your changes, choose **Keep as new revision**. SpoolBook sends the file to the Hub, and every computer sees it. The revision before it stays.

Until you keep it, your copy isn't a revision, and SpoolBook reminds you at the top of the **Vault**, on the model, and before you disconnect from the Hub.

### Backups of your working copies

Each time you save in the slicer, SpoolBook sends a backup of the copy to the Hub a few seconds later. The copy is then marked **Backed up**. If the Hub is away, the backup goes there once it's back. SpoolBook has to be open on that computer.

The Hub keeps only the last backup of each copy. It goes away when you keep the copy as a new revision or throw it away.

The Hub's computer and the other joined computers show it on the model, under **Open on other computers**, with the name of the computer it's open on. If that computer has a problem, click **Keep as new revision…** next to the backup on any of them. The copy on the first computer stays as it is, but changes saved there after the last backup aren't in the new revision. On the Hub's computer you can also throw a backup away.

A copy you saved is never replaced: opening the same model again opens your copy until you keep it or throw it away. If the button isn't there, choose where the slicer is in **Device Settings › Slicers**.

## What a joined computer can and can't do

A joined computer shows your spools, filaments, printers, locations, labels, models, and pictures from the Hub, and what you change is saved there. **Device Settings** stay about this computer.

### What works on a joined computer

- View and edit your spools, filaments, locations, labels, print log, alerts, and model details.
- Open a Vault `.3mf` project in this computer's slicer, save changes, get automatic **Backed up** working copies, and save them back with **Keep as new revision**.
- Add one or more model files to the **Vault** (by picking files or dragging and dropping them, up to 1 GB per file; zip a folder first to add a whole folder).
- Make a `.3mf` from loose parts, fit a kept `.3mf` project in the **Vault** to a printer, start a print, or add one to a printer's queue with a file from this computer (SpoolBook sends the file to the Hub first, so a big one takes a moment).
- Move a model to **Trash**, view **Watchers…**, and run **Find on my network** to link or add printers the Hub discovers.

### What stays on the Hub's computer

- Removing models from the **Vault**, adding or changing **Watchers…**, linking a folder without copying it, showing a model's folder, and overwriting a revision instead of adding a new one.
- Viewing **Trash**, restoring items, and emptying Trash.
- Setting up printer connections, turning a printer connection on, and hiding a printer.
- Managing **Plug-ins**, pairing and removing devices, sensors, **Homebridge**, **Log forwarding**, and notifications. **Hub Settings** leaves these pages out on a joined computer.
- Renaming or moving the library, and using slicer presets kept in your library.

When something isn't possible from a joined computer yet, SpoolBook says so and nothing is changed.

## Related guides

- [Phone and the Hub](phone-and-hub.md) — Turn on the Hub and pair phones or tablets
- [How to change SpoolBook's ports](change-hub-ports.md) — Change the Hub or Slicer bridge ports
- [How to reach your Hub away from home with Tailscale](away-from-home-tailscale.md) — Reach your Hub when you are off your home network
