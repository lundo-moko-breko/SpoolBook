---
chapter: something-doesnt-work
order: 10
---

# Printer won't connect or shows offline

## What you see

A printer card shows **Can't reach it**, **Offline**, or **macOS is blocking SpoolBook**, even though the printer is powered on and connected to Wi-Fi.

## Why it happens

- **OS Local Network permission (macOS):** macOS blocks apps from talking to devices on your local network until you grant Local Network access.
- **Wrong IP address or DHCP change:** The printer received a new IP address from your router after a reboot.
- **LAN Only / Developer Mode turned off (Bambu Lab):** Bambu printers reject local MQTT connections unless LAN Only mode is enabled on the printer screen.
- **Different Wi-Fi network or VLAN:** Your Hub computer and printer are on separate subnets (for example, a guest Wi-Fi or isolated IoT VLAN).

## What to do

1. On a Mac, open **Device Settings › Permissions** and check **Local Network**. If blocked, open **System Settings › Privacy & Security › Local Network**, turn SpoolBook on, and reopen SpoolBook. On macOS 27.2+, remove any duplicate stale SpoolBook rows with the `−` button first, then reopen SpoolBook and click **Allow**.
2. Open **Hub Settings › Finding printers** and run a network scan to see if the printer's IP address changed.
3. Open the printer in **My printers**, click **Edit**, and verify the IP address, access code, and serial number (or Moonraker URL) under **Live status**.
4. Confirm your computer and printer are on the same local network, then see [How to connect a printer](connect-a-printer.md) for brand-specific steps.
