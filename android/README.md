# SpoolBook for Android

A small native Kotlin / Jetpack Compose app that shows your library through the
SpoolBook Hub on your computer (the same web app a phone's browser gets) and
adds what Chrome can't do:

- **Live barcode + label scanner** (CameraX + Google ML Kit Barcode Scanning &
  Text Recognition v2), sitting above the page while you scan.
- **Wider NFC chip support** (`NfcAdapter.enableReaderMode`):
  - **NTAG213 / NTAG215 / NTAG216 & MIFARE Ultralight** (OpenSpool, Anycubic ACE) — read & write (NDEF and raw pages 4–31, with `expectUid` guard).
  - **ISO 15693 / NFC-V** (OpenPrintTag) — read & write NDEF.
  - **MIFARE Classic** (Bambu Lab AMS, Creality CFS — Android-only, unavailable on iOS) — read-only UID & variant detection; never clones, unlocks, or writes a maker's signed tag.
  - **ISO 7816 (ISO-DEP)** and **FeliCa (NFC-F)** — read UID and NDEF.
- **Model sites in a slide-up sheet** (`SiteSheet`): intercepts `.3mf`, `.stl`,
  `.obj`, `.step`, `.stp`, and `.zip` downloads and uploads them straight to the
  Hub's `/api/upload` for Vault Incoming review.
- **No certificate to install:** remembers your Hub's own certificate authority
  (CA) SHA-256 fingerprint on first connection after pairing (`HubTrust`) and
  only trusts certificates signed by that CA from then on.

## Supported Android versions

- **`minSdk = 26` (Android 8.0+)** — covers modern phones (Android 13, 14, 15,
  16+) as well as older repurposed shop tablets.
- **`targetSdk = 36`** / **`compileSdk = 37`** (Gradle 9.6 / AGP 9.5).

## 1-to-1 parity with `ios/`

Every file in `android/app/src/main/java/app/spoolbook/phone/` mirrors its
counterpart in `ios/SpoolBook/` so updates to the iOS app map cleanly onto
Android:

| `ios/SpoolBook/` | `android/.../app/spoolbook/phone/` | Role |
| --- | --- | --- |
| `SpoolBookApp.swift` | `MainActivity.kt` | App entry point & NFC lifecycle |
| `ContentView.swift` | `ContentView.kt` | `PairView`, `HubProbe`, split `ScannerPanel` + `HubWebView`, overlays |
| `Bridge.swift` | `Bridge.kt` | `window.spoolbookNative` JS bridge (`platform: "android"`), network watcher, haptics |
| `HubStore.swift` | `HubStore.kt` | Keystore-encrypted `TokenStore`, `HubAddresses`, parallel `HubProbe` |
| `HubTrust.swift` | `HubTrust.kt` | Hub root CA SHA-256 pinning for WebView & OkHttp |
| `HubWebView.swift` | `HubWebView.kt` | Document-start JS injection, SSL verification, address fallback |
| `Scanner.swift` | `Scanner.kt` | CameraX + ML Kit `ScannerPanel` and `OneShotScanner` |
| `TagReader.swift` | `TagReader.kt` | NFC reader/writer (NTAG, ISO 15693, plus Android MIFARE Classic) |
| `SiteSheet.swift` | `SiteSheet.kt` | In-app model-site sheet + `/api/upload` |

## Build & test

Build the bundled offline demo first if you want "Try the demo" in the app
(Release builds require it):

```sh
npm --prefix app run build:demo
cd android
./gradlew testDebugUnitTest assembleDebug
```

The debug APK is written to `android/app/build/outputs/apk/debug/app-debug.apk`
and can be sideloaded directly with `adb install -r`.
