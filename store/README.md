# App Store and Google Play Store Listing Drafts

This folder holds draft store metadata, compliance form answers, validation checks, and the screenshot generator for the iOS and Android SpoolBook companion apps.

- `apple/en-US/*.txt` — App Store Connect fields (one plain-text file per field).
- `google/en-US/*.txt` — Google Play Console fields (one plain-text file per field).
- `check.mjs` — validates character/byte limits, Apple keyword rules, forbidden words, private-data checks, and every file path cited below (`node store/check.mjs`).
- `forms.md` — draft answers for App Store Connect and Google Play Console forms with `file:line` citations and an ordered checklist for steps only the account owner can perform.
- `pictures/make.mjs` — Playwright script that renders store screenshots from `app/dist-demo` into `store/pictures/out/` (gitignored).

## Feature-to-Code Proof List

Every feature claimed in the store descriptions is backed by code on this branch:

| Claimed feature | Proof file(s) |
|---|---|
| Requires SpoolBook Hub on a computer; pairs by QR code or link | `ios/SpoolBook/ContentView.swift`, `android/app/src/main/java/app/spoolbook/phone/ContentView.kt`, `app/src/pages/Pair.tsx` |
| Offline "Try the demo" with sample spools, Vault, Print log, and pretend printer | `ios/SpoolBook/DemoWebView.swift`, `android/app/src/main/java/app/spoolbook/phone/DemoWebView.kt`, `app/src/demo/backend.ts`, `app/src/demo/demoPrinter.pure.ts` |
| Browse and edit spools by material, color, brand, remaining grams, and location | `app/src/pages/MyFilaments.tsx`, `app/src/pages/EditSpools.tsx`, `app/src/pages/Places.tsx` |
| Camera scanning for barcodes, QR labels, and filament box OCR text | `ios/SpoolBook/Scanner.swift`, `android/app/src/main/java/app/spoolbook/phone/Scanner.kt`, `app/src/pages/Scan.tsx`, `app/src/pages/Labels.tsx` |
| Read and write OpenSpool / Anycubic ACE NFC tags | `ios/SpoolBook/TagReader.swift`, `android/app/src/main/java/app/spoolbook/phone/TagReader.kt`, `app/src/pages/Scan.tsx` |
| Dry boxes, dryers, feed units, and linked humidity/temperature sensors | `app/src/pages/Places.tsx`, `app/src/pages/Settings.tsx` |
| Live printer monitoring, temperatures, slot map, camera feeds, and all-cameras wall | `app/src/pages/Monitor.tsx`, `app/src/pages/MyPrinters.tsx`, `app/src/pages/Home.tsx` |
| Start prints from library with slot mapping, pause/stop prints | `app/src/pages/Monitor.tsx`, `app/src/components/PrintLauncher.tsx` |
| Finished-print photos and layer timelapses in Media | `app/src/pages/Media.tsx` |
| Print log, alerts, and trouble tickets in Lore | `app/src/pages/Lore.tsx`, `app/src/pages/Prints.tsx`, `app/src/pages/Notices.tsx` |
| Plain-folder 3D model Vault (grid/list view, 3D viewer, .3mf plates, G-code preview) | `app/src/pages/Vault.tsx` |
| Save models from supported model sites in built-in browser sheet | `ios/SpoolBook/SiteSheet.swift`, `android/app/src/main/java/app/spoolbook/phone/SiteSheet.kt`, `app/src/pages/Sites.tsx` |
| Encrypted HTTPS with pinned CA certificate and multi-server support | `ios/SpoolBook/HubTrust.swift`, `ios/SpoolBook/HubStore.swift`, `android/app/src/main/java/app/spoolbook/phone/HubTrust.kt`, `android/app/src/main/java/app/spoolbook/phone/HubStore.kt` |
| Automatic local-network discovery (iOS only) | `ios/SpoolBook/HubStore.swift` |
| Printer compatibility via SpoolBook Hub (Bambu Lab, Anycubic, Klipper/Moonraker) | `site/src/data/features.ts`, `crates/spoolbook-scrying/src/lib.rs`, `app/src/pages/MyPrinters.tsx` |
| Prints files sliced in OrcaSlicer or Bambu Studio via SpoolBook Hub | `crates/spoolbook-vault/src/pictures.rs`, `app/src/components/StartPrint.tsx` |
