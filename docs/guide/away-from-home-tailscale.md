---
chapter: how-to
order: 40
title: How to reach your Hub away from home with Tailscale
---

# Reach SpoolBook away from home with Tailscale

![Diagram showing a phone away from home connecting through an encrypted Tailscale tunnel to the Hub computer at home and local printers](tailscale-diagram.svg)

SpoolBook's Hub runs on your home network only. **SpoolBook does not have a built-in Tailscale feature yet.**

Two details in the Hub matter before you set anything up:

- The Hub intentionally skips VPN interfaces (including Tailscale's `100.x` addresses) when listing its own addresses.
- When you type a custom value in **Hub Settings › Paired devices › Address**, the Hub adds DNS hostnames to its HTTPS certificate, **not** typed IP addresses.

Because of that, there are two ways to reach SpoolBook over Tailscale. Start with **Option 1** — it is the setup we use and have tested on an iPhone away from home.

**Security note:** Never expose the Hub to the public internet with router port forwarding or Tailscale Funnel. The Hub is designed for your private network and private VPN only.

## Option 1: Share your home network with a Tailscale subnet router (tested on iPhone)

With a subnet router, your phone reaches your Hub at its normal home address whether you are at home or out in public, and nothing else changes in SpoolBook.

1. **Set up a Tailscale subnet router at home:** Install Tailscale on any always-on computer at home (it does not have to be the computer running SpoolBook), advertise your home network's subnet (for example `192.168.1.0/24`), and approve the route in the Tailscale admin console. See [Tailscale subnet routers](https://tailscale.com/docs/features/subnet-routers).
2. **Set the Hub's Address in SpoolBook:** Open **Hub Settings › Paired devices › Address** on your Hub computer and enter either:
   - Your Hub computer's name on your home network's DNS server (for example `spoolbook.home.example`), or
   - Your Hub computer's fixed home LAN IP address (for example `192.168.1.10`) if you do not run home DNS.
3. **If you use a home DNS name, add Split DNS in Tailscale:** In the Tailscale admin console, open **DNS › Add nameserver › Custom**, enter your home DNS server's IP address, turn on **Restrict to search domain**, and enter your home domain (for example `home.example`). See [Tailscale DNS and Split DNS](https://tailscale.com/docs/reference/dns-in-tailscale).
   - Note: `.local` names (mDNS/Bonjour) do not work over Tailscale. Use a real home DNS domain or your Hub's home IP address.
4. **Turn on VPN On Demand on iPhone:** In the Tailscale iOS app, tap your profile picture, open **VPN On Demand**, turn it on for cellular and Wi-Fi, and add your home Wi-Fi network as an exception (never connect on home Wi-Fi). Your iPhone then uses your home network directly at home and Tailscale automatically everywhere else. See [Tailscale VPN On Demand (iOS and macOS)](https://tailscale.com/docs/features/client/ios-vpn-on-demand).
   - Tailscale's VPN On Demand feature is currently available on iOS and macOS only; on Android, toggle Tailscale on when you leave home.
5. **Test it:** Turn Wi-Fi off on your phone (so it uses cellular data) and open SpoolBook. You should see your printers and spools load just as they do at home.

**Watch out for public Wi-Fi address clashes:** If your home network uses a very common range such as `192.168.1.0/24` and a coffee shop or hotel Wi-Fi uses the same range, traffic can collide on Wi-Fi. Switching to cellular data (or using a less common home subnet) avoids the clash.

## Option 2: Tailscale on the Hub computer with MagicDNS (not tested yet)

If you do not want to run a subnet router, you can install Tailscale directly on the Hub computer and use its MagicDNS name. **We have not tested this setup end to end yet.**

1. Install Tailscale on your Hub computer and on your phone, and make sure **MagicDNS** is enabled in the Tailscale admin console.
2. In SpoolBook on the Hub computer, open **Hub Settings › Paired devices › Address** and enter your Hub computer's full MagicDNS name (for example `spoolbook-hub.tailnet-name.ts.net`). Because this is a DNS name, the Hub includes it in its HTTPS certificate.
3. Pair your phone again from **Hub Settings › Paired devices › Pair a phone, tablet or Familiar…**.
4. Keep in mind that any new QR or NFC labels you print will use that `.ts.net` address, so scanning them only works on devices where Tailscale is turned on.

## Familiars on another network (not tested yet)

A SpoolBook Familiar (`spoolbook-familiar`) is a small background helper that pairs with your Hub using the pairing link from **Hub Settings › Paired devices › Pair a phone, tablet or Familiar…** and reports local sensors or network scans back to the Hub over HTTPS (pinning the Hub's certificate at pairing time).

- **Same subnet router + Split DNS setup:** A Familiar on another network can reach the Hub using the same Tailscale subnet router and Split DNS setup as Option 1. We have reached our computers over Tailscale, but we have not tested running a Familiar on a separate network from its Hub yet.
- **Tailscale on both computers:** For just one or two computers, running Tailscale on both the Hub and the Familiar computer may be simpler than setting up a subnet router. This is also untested, and the same Hub certificate rules apply (use a DNS name in **Hub Settings › Paired devices › Address**, not a typed `100.x` IP).
- **What Familiars do today:** Familiars only report readings to the Hub. Sharing print work or running multiple Hubs across computers is not built.

## Related guides

- [Use SpoolBook on your phone](phone-and-hub.md) — First-time Hub setup, phone pairing, and certificate trust
- [Phone notifications with ntfy](phone-notifications.md) — Get push alerts that open straight into SpoolBook
