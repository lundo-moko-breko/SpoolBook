---
chapter: something-doesnt-work
order: 50
---

# Slicer profiles or sending prints failed

## What you see

OrcaSlicer cannot find your printer when sending a job, SpoolBook does not see your slicer, or cast presets do not appear inside your slicer.

## Why it happens

- **Slicer path not detected:** Your slicer is installed in a custom location or a newer version moved its user profile folder.
- **Hub is off:** Sending sliced prints from OrcaSlicer goes through the local Hub slicer bridge.
- **Slicer needs a restart:** Orca-family slicers only read newly written preset files when the slicer starts up.
- **"Customized Preset" pop-up in Bambu/Orca:** When a `.3mf` project carries a filament preset the slicer does not have saved locally, the slicer shows a one-time confirmation notice.

## What to do

1. Open **Device Settings › Slicers** and verify the path to your slicer and its user data folder. Set the path manually if SpoolBook did not detect it.
2. Make sure the Hub is running in **Hub Settings › Overview** before sending prints from OrcaSlicer (see [How to print from OrcaSlicer](print-from-orcaslicer.md)).
3. After casting presets from **Print setup**, quit and reopen your slicer so it reloads its preset list.
4. For the one-time "Customized Preset" notice, tick **Also add these presets** when opening from SpoolBook, or choose **Don't show again** in the slicer.
