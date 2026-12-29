---
chapter: how-to
order: 70
title: How to change SpoolBook's ports
---

# Change SpoolBook's ports

SpoolBook picks free local ports for the **Hub** and Slicer bridge automatically, so most setups never need to change them. When you need a specific port, open **Hub Settings › Advanced services** on the computer hosting the Hub (this page is only shown on the Hub's computer).

## When to change ports

By default, both ports are set to **Automatic**:

- **Hub port** tries `443` first, then falls back to `8443`, `9443`, and `10443`.
- **Slicer bridge port** tries `7130` through `7133`.

If **Automatic** has to use a fallback port, SpoolBook shows a notice in **Hub Settings › Overview** and **Hub Settings › Advanced services**.

Switch to **Choose a port** when another program needs `443` or `7130`, when your operating system blocks ports below `1024`, or when you want a fixed port for firewall rules, bookmarks, or slicer addresses.

You can also set **Slicer bridge port** to **Off** if you do not send prints from a slicer. The **Hub port** cannot be turned off, and the two services cannot use the same port. Valid port numbers are `1` to `65535`. A port you choose manually is never silently swapped if it is taken.

## Check a port before saving

1. Switch **Hub port** or **Slicer bridge port** to **Choose a port**.
2. Type a port number and click **Check port**.
3. Read the result next to the button:
   - If the port is available, SpoolBook confirms it is free.
   - If another program is already using it, SpoolBook tells you and names that program when your operating system reports it (when the program is owned by another user or hidden by the OS, SpoolBook says another program is using it).
   - If your operating system blocks SpoolBook from using that port (for example, ports under `1024` on systems that restrict them), SpoolBook tells you that ports from `1024` up work.
4. When a checked port is unavailable and SpoolBook finds a nearby free port, a `Use <port>` button appears next to the message. Click it to fill that suggested port into the field.

## Save your changes

Click **Save ports**.

- If a chosen port is already taken or blocked, SpoolBook refuses the save and leaves the Hub running as it was.
- Otherwise, SpoolBook saves the ports and restarts the Hub automatically if it is running.

## What paired phones and computers do afterwards

You do not need to pair your phones or other computers again after changing the **Hub port**, as long as the old port stays free until they check in:

1. SpoolBook keeps up to 3 earlier Hub ports under **Previous ports** and keeps answering on each one that is still free, using the same Hub certificate and paired-device credentials.
2. The next time a paired phone (iOS or Android) or paired desktop computer connects on an earlier port, it learns the Hub's updated addresses automatically and moves over to the new port.
3. Once your devices have connected on the new port, click **Forget old ports** under **Previous ports** so SpoolBook stops listening on the earlier ports.

If an earlier port is no longer free (shown as `(not answering)` under **Previous ports**) or you click **Forget old ports** before a device connects, that device cannot learn the new port from the old one — update its address or pair it again.

If you changed the **Slicer bridge port**, update any slicer printer addresses or browser bookmarks that pointed to the old bridge port.

## Related guides

- [How to use your own certificate](use-own-certificate.md) — Give the Hub your own browser certificate or see [How to put the Hub behind a reverse proxy](reverse-proxy.md)
- [Phone and the Hub](phone-and-hub.md) — Turn on the Hub and pair phones or tablets
- [How to connect another computer to your Hub](connect-computer-to-hub.md) — Pair a second desktop computer with your Hub
- [Send prints from OrcaSlicer](print-from-orcaslicer.md) — Set up the Slicer bridge address in your slicer
