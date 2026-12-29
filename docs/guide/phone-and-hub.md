---
chapter: everyday-use
order: 90
---

# Phone and the Hub

![Diagram showing how SpoolBook Hub connects printers, Familiars, phones, tablets, and other computers](hub-devices-diagram.svg)

The **Hub** lets your phone and tablet use your library. It runs inside the desktop app on one computer and serves SpoolBook to devices on your home network. Nothing is shared until you turn it on.

## Turn on the Hub

1. On the computer that should share the library, open **Hub Settings › Overview**.
2. Turn on **Share this library from this computer**.
3. Under **Address**, choose how phones reach this computer: its `.local` name (automatic), its name on your network's DNS, or an IP address. Labels use this address too, so pick one that won't change.

## Pair a phone

1. In **Hub Settings › Paired devices**, choose **Pair a phone, tablet or Familiar**. A QR code appears.
2. Point the phone's camera at the code and open the link.
3. The Hub uses its own certificate. The pairing page shows how to trust it once on your phone, so the browser stops warning and the camera can scan.
4. Done. The phone shows up under **Paired devices**, where you can remove it later.

If the code won't scan, open the link shown under the code on the phone.

## On the phone

The phone layout has tabs for **Home**, **Scan**, **Spools**, **Printers** and **More**. Every task is guided, one step per screen:

- **Add spools**: scan a barcode (or an NFC tag), confirm what it is, and optionally stick a label on it.
- **Move**: scan a spool, then where it goes.
- **Look up**: scan anything to see what it is.

Set **where you are** on the phone, and lists and new spools start from that place.

## The iPhone app

The iPhone app (in `ios/`) shows the same Hub pages and adds a faster camera scanner and NFC: it reads spool tags and writes your own. It isn't on the App Store yet. Build it with Xcode:

```sh
cd ios
export SPOOLBOOK_TEAM=XXXXXXXXXX   # your Apple developer team ID
xcodegen
open SpoolBook.xcodeproj
```

An Android app is planned.

## Changes from other devices

When the phone changes something, the desktop app updates right away. The library is also read again when the window comes back to the front.

## What other devices can change

A paired phone or a connected computer can change your spools, filaments, places, prints, labels and models, and how you keep track of filament. How the Hub itself runs stays with the computer that runs it: its address and ports, paired devices, notifications, sensors, and where models are kept.

## Related guides

- [How to connect another computer to your Hub](connect-computer-to-hub.md) — Pair a second desktop computer with your Hub
- [How to keep your Hub running](keep-hub-running.md) — Keep the Hub working when SpoolBook's window is closed
- [How to change SpoolBook's ports](change-hub-ports.md) — Change the Hub or Slicer bridge ports
- [How to reach your Hub away from home with Tailscale](away-from-home-tailscale.md) — Reach your Hub when you are away from home
