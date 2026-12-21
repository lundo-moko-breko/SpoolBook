# Platform icons

Made by `python3 scripts/make-icons.py` from `assets/icon-book.png`. Don't edit these by hand.

- `android/res/` — drop into the Android app's `app/src/main/res/`. `mipmap-anydpi-v26/ic_launcher.xml` is an adaptive icon (background, foreground, and a monochrome layer for Android 13+ themed icons); the `ic_launcher.png` / `ic_launcher_round.png` files are for older launchers. `android/playstore-icon.png` is the 512 px store icon.
- `tvos/App Icon & Top Shelf Image.brandassets` — drag into a tvOS target's asset catalog. App icons are 3-layer parallax stacks (Front book, Middle shadow, Back cyan backing).

The Mac, Windows, Linux, iPhone/iPad and web icons are written straight into `app/src-tauri/icons`, `ios/…/AppIcon.appiconset` and `app/public`.
