---
chapter: something-doesnt-work
order: 20
---

# Phone can't reach the Hub

## What you see

SpoolBook on your phone says the Hub is unreachable, stays stuck on reconnecting, or cannot load live printer status.

## Why it happens

- **Hub computer went to sleep or SpoolBook is closed:** Phones talk to the Hub running inside SpoolBook on your computer, not directly to printers.
- **Sharing is turned off:** The Hub switch in **Hub Settings › Overview** is off.
- **Different network:** Your phone is on cellular data or a different Wi-Fi network without Tailscale active.
- **Firewall blocking incoming connections:** Windows Defender or a macOS/Linux firewall is blocking the Hub port.

## What to do

1. Make sure SpoolBook is open on your Hub computer and **Share this library from this computer** is turned on in **Hub Settings › Overview** (or see [How to keep your Hub running](keep-hub-running.md) to run it with the window closed).
2. Turn on **Keep this computer awake while it's the Hub** in **Hub Settings › Overview** so the computer does not sleep mid-print.
3. Check **Device Settings › Permissions** on the Hub computer to verify firewall rules allow incoming local connections.
4. Confirm your phone is on the same Wi-Fi network. If you are away from home, make sure Tailscale is connected on both your phone and the Hub computer (see [How to reach your Hub away from home with Tailscale](away-from-home-tailscale.md)).
5. If your Hub's local IP changed, open **Hub Settings › Paired devices** to check the current address or re-pair with a fresh QR code.
