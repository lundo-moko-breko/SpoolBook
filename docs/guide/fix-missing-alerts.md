---
chapter: something-doesnt-work
order: 30
---

# Notifications aren't arriving

## What you see

A print finishes, pauses, or triggers a warning, but no alert shows up on your phone or desktop.

## Why it happens

- **Destination not enabled:** SpoolBook makes zero outbound notification requests until you turn on a destination (**This computer**, **ntfy**, **Pushover**, or **Webhook**).
- **Quiet hours active:** Alerts are muted during your configured quiet hours.
- **OS notification permission off:** macOS, Windows, iOS, or Android has notifications disabled for SpoolBook or ntfy.
- **Phone not subscribed to the ntfy topic:** The ntfy app on your phone needs to be subscribed to the exact topic shown in SpoolBook.

## What to do

1. Open **Hub Settings › Notifications** and confirm the events you care about (print finished, paused, failed, camera watch) are checked and quiet hours are not silencing them.
2. Click **Send test** next to your destination in **Hub Settings › Notifications** (or **Device Settings › Notifications** for desktop alerts) to confirm the destination itself works.
3. For ntfy on your phone, open **Hub Settings › Notifications** on your Hub computer, click **Show phone QR code** on your ntfy destination, and scan it again to verify the topic matches (see [How to set up phone notifications](phone-notifications.md)).
4. On your computer, check **Device Settings › Permissions** to make sure desktop notifications are allowed.
