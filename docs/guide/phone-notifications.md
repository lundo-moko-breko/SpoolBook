---
chapter: how-to
order: 30
title: How to set up phone notifications
---

# Phone notifications with ntfy

SpoolBook can send push notifications to your phone when a print finishes, pauses, fails, or needs attention. The easiest way is **ntfy** — a free, open-source notification app with no account required. SpoolBook also supports **This computer** (native desktop alerts), **Pushover**, and **Webhook** destinations.

Only the computer running the Hub sends background notifications, so you do not get duplicates. SpoolBook makes zero outbound notification requests until you turn on a destination.

## 1. Set up ntfy in SpoolBook

1. Install the **ntfy** app on your iPhone or Android phone (see the [ntfy phone app guide](https://docs.ntfy.sh/subscribe/phone/)).
2. On your Hub computer, open **Hub Settings › Notifications**.
3. Under **Destinations**, click **+ ntfy**. SpoolBook creates a destination using `https://ntfy.sh` with a random topic name and opens its QR code.
4. Scan the QR code with your **phone's camera**. It opens the ntfy app and subscribes to your topic.
   - If you prefer to type it by hand, open the ntfy app, tap **+**, and paste the topic name shown under the QR code.
   - Once enabled on your Hub computer, you can also view the QR code and an **Open in ntfy** button from **Hub Settings › Notifications** on your paired phone.
5. Tick the checkbox next to the **ntfy** tag to enable the destination, then click **Save changes**.
6. Click **Send test**. You should see a test notification arrive on your phone within a few seconds, and `Last sent OK` appear on the destination card.

## 2. Choose events and quiet hours

Expand **Events** on any destination card to choose which alerts it sends:

- **Print finished** (on by default)
- **Print failed** (on by default; urgent priority)
- **Printer paused** (on by default; filament runout or manual pause)
- **Camera alert** (on by default; failure detection snapshot)
- **Timelapse ready** (off by default)
- **Dryer finished** (on by default)
- **Sensor out of range** (on by default; humidity or temperature limit)
- **Printer offline** (on by default; fires after **Printer offline alert after** minutes while printing — default `5` minutes)
- **Plate cleared** (off by default)

Under **Privacy and schedule**:

- **Include file names in alerts:** Turn this off if you do not want sliced file names sent to your notification provider. IP addresses, access codes, serial numbers, and folder paths are always stripped.
- **Quiet hours:** Turn on **Quiet hours**, set **From** and **To**, and optionally tick **Let print failures and camera alerts through** so urgent problems still wake you up.

Each destination is rate-limited to 30 alerts per hour, and repeated alerts are deduplicated automatically. Delivery history is logged in **Lore › Alerts › Deliveries**.

## Public ntfy privacy

On the public `https://ntfy.sh` server, **anyone who knows or guesses your topic name can read messages posted to it**.

- Keep the generated random topic private (use **New random** if you ever need to rotate it).
- **Attach snapshots** stays **off by default** on the public ntfy server so camera photos are not uploaded to a public server unless you explicitly turn it on.

## Use your own ntfy server

If you self-host ntfy (see the [ntfy server configuration docs](https://docs.ntfy.sh/config/)):

1. Change **Server URL** on the ntfy destination to your server's address (use `https://` for any server outside your home network; plain `http://` is only allowed for private LAN addresses).
2. If your server requires authentication, paste your access token into **Bearer token (optional, keychain only)** and click **Save**. The token stays in your computer's OS keychain and is never saved in the library folder.
3. Click **Show phone QR code** to subscribe your phone to the self-hosted server and topic, then click **Send test**.
4. You can safely tick **Attach snapshots** on a private server you control.

## Tapping alerts away from home

Tapping a printer alert opens that printer in SpoolBook on your phone. On your home Wi-Fi, that works right away. When you are away from home on cellular data or another Wi-Fi network, your phone needs a private way back to your Hub — see [Reach SpoolBook away from home with Tailscale](away-from-home-tailscale.md).

## Pushover and webhooks

SpoolBook also includes two other destinations under **Hub Settings › Notifications › Destinations**:

- **+ Pushover:** Paste your **User key** and **Application token** (both stored in your computer's OS keychain only), enable the destination, click **Save changes**, and click **Send test**.
- **+ Webhook:** Enter your **Webhook URL** (`https://`, or `http://` on a private LAN). Optionally tick **Include short-lived Hub snapshot link** (sends a short-lived link rather than raw image bytes) and set an **HMAC signing secret** (sent in the `X-SpoolBook-Signature` header, stored in keychain only). Enable the destination, save, and click **Send test**.
