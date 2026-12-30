---
chapter: everyday-use
order: 50
---

# Media, snapshots, and timelapses

**Media** gathers every camera snapshot, finished-print picture, and timelapse saved by SpoolBook in one gallery.

## What appears in Media

- **Finished-print pictures:** Captured automatically when a monitored print finishes (configure in **Hub Settings › Plates and pictures**).
- **Manual snapshots:** Taken from **Printer monitor** while watching a print.
- **Timelapses:** Captured either one frame per layer (**Steady (one per layer)**) or **Every N seconds** (configured per printer in **Hub Settings › Plates and pictures**). By default, SpoolBook also builds an H.264 `.m4v` video automatically when a timelapse finishes using your **Quality**, **Speed**, **Length**, **Ease speed**, **Curve**, and **Hold at the end** defaults, while keeping every original JPEG frame so you can trim or re-export anytime. If SpoolBook restarts during a print, it picks up the same timelapse where it left off and counts the time away as a single gap; if the print already finished while SpoolBook was closed, it closes the timelapse cleanly with the print's outcome.

## Browsing and managing media

- Filter by printer, model or file name, print result (**Finished**, **Cancelled**, **Failed**), media type (**Finished**, **Snapshot**, **Timelapse**), date range, **Favourites only**, or **Group by model** (stacks pictures and timelapses by Vault model).
- Click any picture or timelapse to view or play it full-size, **Download** it, **Delete** it (moves the item and its sidecar to **Trash** for 30 days), open its Vault model (**Open model**), or jump to its **Open print record** entry in **Lore › Print log**.
- Paired phones and tablets can always play and download media. To let them delete media or replace an already-exported timelapse video, turn on **Allow paired phones and tablets to delete media** in **Hub Settings › Paired devices**.

## Playing and trimming a timelapse

Click any timelapse card to open the player:

- Use the **Video** and **Pictures** toggle at the bottom to switch between the exported `.m4v` video and the raw frame sequence.
- In **Pictures** view, pick a playback **Speed** (5 to 60 fps), toggle **Align frames**, **Deflicker**, and **Ease into real time**, or click **Analyse** (**Re-analyse**) to compute alignment and brightness corrections without touching the saved JPEG frames.
- Click **Trim** to drag the start and end frame sliders, then click **Save trim** (or **Reset trim**). Trimming is non-destructive: all original frames stay on disk, and playback and video export use the saved range.

## Making and exporting a timelapse video

Click **Make video…** (or **Change video…** to replace an existing video) from a timelapse card or inside the player:

1. **Trim**: adjust the start and end frame sliders with a live preview if you want to skip warm-up or bed-clearing frames.
2. **Frame rate**: pick `15 fps`, `24 fps`, or `30 fps`.
3. **Length**: pick **All** (every trimmed frame at your chosen frame rate), `15s`, `30s`, `60s`, or **Custom** (1 to 600 seconds; SpoolBook evenly drops or repeats frames to fit while keeping the first and last frames).
4. **Quality**: pick **Small**, **Standard**, or **High** (see below).
5. **End hold**: hold the final frame for 0 to 5 seconds (in 0.5-second steps).
6. **Ease end**, **Align**, and **Deflicker**: when the timelapse has finish-burst frames, **Ease end** slows smoothly into real time over 1 to 8 seconds with a **Gentle**, **Normal**, or **Sharp** curve and automatically drops static dead frames at the tail. **Align** shifts and crops out camera jitter, and **Deflicker** evens out brightness swings.

When export finishes, click **Download** to save a copy or **Show in Finder** / **Show in folder** on desktop to reveal the `.m4v` file. SpoolBook uses your computer's own H.264 encoder (AVFoundation on macOS, Media Foundation on Windows, or `ffmpeg` on Linux).

### What Small, Standard, and High quality do

All three choices write an H.264 `.m4v` video. They differ in maximum width and target bitrate (scaled by pixel count):

- **Small**: scales down to at most 854 px wide (480p for 16:9) at half the reference bitrate (about 0.8 Mbit/s at 480p). Smallest files for quick sharing or slow links.
- **Standard** (default): keeps up to 1280 px wide (720p for 16:9) at half the reference bitrate (about 1.8 Mbit/s at 720p). Good balance of sharpness and file size for streaming to a phone.
- **High**: keeps full frame width up to 1920 px wide (1080p) at full reference bitrate (about 3.6 Mbit/s at 720p, up to 8 Mbit/s at 1080p). Best detail when saving or editing on a computer.
