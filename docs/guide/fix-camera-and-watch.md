---
chapter: something-doesnt-work
order: 40
---

# Camera feed or failure watch isn't working

## What you see

The printer camera box in **Printer monitor** stays blank, freezes, or **Camera watch** never flags failures or saves finished-print pictures.

## Why it happens

- **Camera not enabled on the printer:** Some printers require enabling LAN Liveview or camera streaming in the printer's own settings.
- **Another app is holding the camera stream:** Some printer cameras only allow one or two simultaneous streams.
- **Camera watch model not downloaded yet:** Camera watch downloads Obico's model once when you turn it on; if that download was interrupted or turned off, watching stays idle.
- **Camera watch is paused or sensitivity is too low:** Check per-printer watch settings in **Hub Settings › Watching prints**.

## What to do

1. Verify the printer itself is online in **Printer monitor** first (if not, see [Printer won't connect or shows offline](fix-printer-offline.md)).
2. Check that your printer's camera stream is enabled on the printer (for Bambu Lab, enable **LAN Mode Liveview**; for Klipper/Moonraker, verify the webcam URL in your printer config).
3. Close any other slicer or browser tab streaming the same printer camera, then refresh **Printer monitor**.
4. Open **Hub Settings › Watching prints** to confirm Camera watch is enabled for that printer and the detection model status shows ready.
5. For finished-print pictures and timelapses, confirm they are enabled in **Hub Settings › Plates and pictures**.
