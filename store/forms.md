# App Store Connect & Google Play Console — Form Answers Draft

Draft answers for both stores' compliance, privacy, permission, encryption, and licensing forms. Every answer cites the exact file and line on this branch. Where personal or account details are needed, `[Ryan fills in]` is used.

---

## 1. Categories, Ratings, Audience, Ads, and Purchases

| Field | Apple App Store | Google Play | Code / Basis |
|---|---|---|---|
| Primary category | Utilities | Tools | Companion app for managing 3D printers, filament inventory, and local Hub (`ios/SpoolBook/ContentView.swift`, `android/app/src/main/java/app/spoolbook/phone/ContentView.kt`) |
| Secondary category | Productivity (optional) | — | Workshop inventory and print queue management (`app/src/pages/EditSpools.tsx`, `app/src/pages/Vault.tsx`) |
| Age / Content rating | 4+ (No objectionable content, no user-generated social feed, no gambling, no violence) | Everyone / PEGI 3 (IARC questionnaire: all "No"; note built-in browser sheet can open user-chosen 3D model websites — see Section 2) | Note: Apple's Age Rating questionnaire asks about **Unrestricted Web Access**. Because `SiteSheet` opens third-party 3D model websites (`ios/SpoolBook/SiteSheet.swift:5`, `android/app/src/main/java/app/spoolbook/phone/SiteSheet.kt:12`), check whether Apple classifies that as Unrestricted Web Access (which raises the rating to 17+); if `SiteSheet` is restricted to curated model-site domains or external links, document that during submission. |
| Target audience | General audience (not directed at children under 13) | 13+ / 18+ (Not designed for children; avoids Families Policy requirements) | Workshop tool for 3D printer owners |
| Contains ads | No | No ("No, my app does not contain ads") | No ad SDKs in `ios/project.yml` or `android/app/build.gradle.kts:72-95` |
| In-app purchases / paid features | None (Free) | None (Free) | No StoreKit or Google Play Billing libraries in `ios/project.yml` or `android/app/build.gradle.kts` |
| App requires sign-in / account | No (offline demo works without a server; real mode pairs with user's own local Hub via QR code, no SpoolBook account) | No (mark "All or some functionality is restricted" only if describing Hub pairing, and provide "Try the demo" instructions in App Access) | `ios/SpoolBook/DemoWebView.swift`, `android/app/src/main/java/app/spoolbook/phone/DemoWebView.kt` |

---

## 2. Apple App Privacy & Google Play Data Safety

### What leaves the phone and where it goes

1. **To SpoolBook's developers:** **Nothing.** The phone apps contain no analytics, crash reporting, telemetry, advertising SDKs, or SpoolBook cloud endpoints (`ios/project.yml`, `android/app/build.gradle.kts:72-95`).
2. **To the user's own SpoolBook Hub (local network or user's own VPN):** When paired, the phone sends HTTP/HTTPS requests, WebSocket updates, scanned barcode/NFC payloads, and downloaded model files directly to the user's own computer over TLS with a pinned CA certificate (`ios/SpoolBook/HubWebView.swift:220`, `ios/SpoolBook/HubTrust.swift:17`, `android/app/src/main/java/app/spoolbook/phone/HubTrust.kt:18`). Because this goes strictly to the user's own self-hosted server and never to us, it is **not** data collected by the developer under Apple App Privacy or Google Data safety.
3. **Offline demo mode:** Completely isolated on-device. iOS blocks all `http/https/ws/wss` requests via `WKContentRuleList` and uses `WKWebsiteDataStore.nonPersistent()` (`ios/SpoolBook/DemoWebView.swift:14-27,204-215`). Android sets `blockNetworkLoads = true` and serves only bundled assets (`android/app/src/main/java/app/spoolbook/phone/DemoWebView.kt:170-185,220-241`).
4. **Notifications (`ntfy`):** The phone apps do **not** integrate APNs, Firebase Cloud Messaging, or direct `ntfy` network calls. `Settings > Notifications` (`app/src/components/NotificationSettings.tsx:84-160`) only displays a QR code / `ntfy://` subscription link so the user can subscribe in the separate third-party `ntfy` app. Push delivery happens from the user's desktop Hub to the user's chosen `ntfy` server (default public `ntfy.sh` or self-hosted), Pushover, or webhook (`app/src/api.ts:2266-2274`).
5. **App updates:** Automatic update checks (`app/src/api.ts:2309`, `app/src/components/Updates.tsx:10`) run only on the desktop Tauri app (`if (inTauri)`). The phone apps do not check GitHub or `spoolbook.net` for updates; updates come through the App Store / Google Play.
6. **Model sites opened in the app (`SiteSheet`):** When the user explicitly taps a model site in `app/src/pages/Sites.tsx`, the phone opens a built-in WebView sheet (`ios/SpoolBook/SiteSheet.swift:20`, `android/app/src/main/java/app/spoolbook/phone/SiteSheet.kt:12`) that loads that third-party website directly from the phone. Any browsing data on those third-party sites is governed by those sites' own privacy policies; files the user chooses to save are uploaded only to the user's own paired Hub (`ios/SpoolBook/SiteSheet.swift:270`).
7. **Help link:** The "Help" button on the connection screen opens `spoolbook.net/help/away-from-home-tailscale` in the system browser (`ios/SpoolBook/ConnectionModel.swift:131`, `android/app/src/main/java/app/spoolbook/phone/ConnectionModel.kt`).
8. **Android Play Services ML Kit note:** On Android, live barcode and OCR text scanning uses Google Play Services ML Kit thin clients (`android/app/build.gradle.kts:94-95`: `play-services-mlkit-barcode-scanning:18.3.1` and `play-services-mlkit-text-recognition:19.0.1`). Inference runs on-device, and camera frames are never sent to SpoolBook or Google servers, though Google Play Services manages model downloads and may collect standard Play Services diagnostics per Google's ML Kit Data Disclosure guidance.

### Draft Form Answers

- **Apple App Privacy ("Nutrition Label"):** **Data Not Collected.** (We do not collect any data from this app.)
- **Google Play Data safety:**
  - Does your app collect or share any of the required user data types? **No** — *with one check for Ryan/Claude before submitting:* Google's ML Kit documentation notes that Play Services ML Kit libraries may collect basic library diagnostics/metrics via Google Play Services (App info and performance: Diagnostics, encrypted in transit, not shared). Confirm Google's current ML Kit Data safety disclosure table when filling out the Play Console form so there is no mismatch.
  - Is all of the user data collected by your app encrypted in transit? **Yes** (if ML Kit diagnostics are declared; Hub traffic is also TLS-only with `usesCleartextTraffic="false"` in `android/app/src/main/AndroidManifest.xml:23`).

---

## 3. Permissions & Encryption

### Permission Justifications

| Permission | Platform & Declaration | Code Usage | Plain-Language Reason |
|---|---|---|---|
| Camera | iOS: `ios/SpoolBook/Info.plist:45-46` (`NSCameraUsageDescription`)<br>Android: `android/app/src/main/AndroidManifest.xml:8,13-14` (`CAMERA`, optional hardware) | `ios/SpoolBook/Scanner.swift`, `android/app/src/main/java/app/spoolbook/phone/Scanner.kt` | Scans pairing QR codes, filament barcodes, SpoolBook QR labels, and text on filament boxes/spools on-device. |
| NFC | iOS: `ios/SpoolBook/Info.plist:47-48,60-63` (`NFCReaderUsageDescription`, ISO7816 AID), `ios/SpoolBook/SpoolBook.entitlements`<br>Android: `android/app/src/main/AndroidManifest.xml:9,15` (`NFC`, optional hardware) | `ios/SpoolBook/TagReader.swift:14`, `android/app/src/main/java/app/spoolbook/phone/TagReader.kt:6` | Reads manufacturer/OpenSpool/Anycubic ACE NFC chips in filament spools and writes OpenSpool/ACE tags when requested by the user. *(Note: `Info.plist:48` currently says "It never writes to it" — verify whether iOS writes NFC tags or only reads them; update `Info.plist` if iOS also writes.)* |
| Local Network | iOS: `ios/SpoolBook/Info.plist:49-53` (`NSLocalNetworkUsageDescription`, `_spoolbook._tcp`)<br>Android: `android/app/src/main/AndroidManifest.xml:7` (`ACCESS_LOCAL_NETWORK` for Android 17+) | `ios/SpoolBook/Bridge.swift`, `android/app/src/main/java/app/spoolbook/phone/LocalNetwork.kt`, `android/app/src/main/java/app/spoolbook/phone/ContentView.kt:162-167` | Discovers and connects to the user's own SpoolBook Hub running on their local Wi-Fi network. |
| Vibrate | Android: `android/app/src/main/AndroidManifest.xml:10` (`VIBRATE`) | `android/app/src/main/java/app/spoolbook/phone/Bridge.kt:348-360` | Short haptic feedback when a barcode/QR/NFC tag is scanned, tapped, or fails. |
| Network State | Android: `android/app/src/main/AndroidManifest.xml:5` (`ACCESS_NETWORK_STATE`) | `android/app/src/main/java/app/spoolbook/phone/Bridge.kt:180-276` | Detects offline/online status and Wi-Fi/VPN changes to show the reconnecting bar and retry saved Hub addresses. |
| Internet | Android: `android/app/src/main/AndroidManifest.xml:4` (`INTERNET`) | `android/app/src/main/java/app/spoolbook/phone/HubWebView.kt`, `HubStore.kt`, `SiteSheet.kt` | Connects to the user's paired SpoolBook Hub (LAN or user's VPN) and loads user-opened 3D model websites in `SiteSheet`. |

### Encryption / Export Compliance

- **What encryption is used:** Standard HTTPS/TLS for all communication with the user's paired SpoolBook Hub, verifying a self-signed Hub CA certificate pinned during QR pairing via SHA-256 fingerprint (`ios/SpoolBook/HubTrust.swift:17`, `android/app/src/main/java/app/spoolbook/phone/HubTrust.kt:18`). Android enforces `android:usesCleartextTraffic="false"` (`android/app/src/main/AndroidManifest.xml:23`). iOS sets `NSAllowsLocalNetworking = true` (`ios/SpoolBook/Info.plist:55-58`) for local Hub connections.
- **Apple Export Compliance answer:**
  - Does your app use encryption? **Yes** (standard HTTPS/TLS via Apple's URLSession / WKWebView).
  - Does it qualify for an exemption? **Yes** — uses only standard OS-provided HTTPS/TLS encryption for authentication and data transport (no custom or proprietary cryptographic algorithms).
  - *Optional cleanup for a later code commit:* Add `<key>ITSAppUsesNonExemptEncryption</key><false/>` to `ios/SpoolBook/Info.plist` so App Store Connect does not re-ask on every build.

---

## 4. Donations Audit (Do Not Edit — Findings Only)

Both Apple (App Review Guideline 3.1.1 / 3.2.2) and Google Play (Payments Policy) restrict external donation links inside apps. Every reference to donations in the codebase was audited:

| File & Line | What it does | Shown in iOS / Android phone app? |
|---|---|---|
| `app/src/donate.ts:8` | Defines `DONATE_URL = "https://spoolbook.net/donate"` | Constant only; gated by `canShowDonateUi` |
| `app/src/donate.ts:39-47` | `canShowDonateUi()` returns `false` whenever `!desktop`, `inHub`, `wallLink`, `bridgePrinter`, `isPhone`, or `isFamiliar` | **No** — always returns `false` on phones and Hub clients |
| `app/src/App.tsx:611` | `{!inDemo && !inHub && !wallLink && !bridgePrinter && <DonatePrompt page={page} />}` | **No** — never mounted in `inHub` or `inDemo` |
| `app/src/components/DonatePrompt.tsx:23-140` | Desktop-only "Enjoying SpoolBook?" modal with `Donate…` link | **No** — never rendered on phones |
| `app/src/pages/Settings.tsx:245-306` | `SupportSpoolBook()` section in Settings › About; returns `null` when `inDemo \|\| inHub \|\| wallLink \|\| bridgePrinter \|\| isPhone \|\| !status?.desktop` (`Settings.tsx:251,264-271`) | **No** — hidden on phones and Hub clients |
| `app/src/api.ts:2278-2282` | `donateGet()` returns `{ desktop: false, ... }` in `inDemo` and `inHub` | **No** — forces `desktop: false` |
| `ios/SpoolBook/*.swift` | Zero matches for `donate`, `ko-fi`, `sponsor`, or `patreon` | **No** |
| `android/app/src/main/java/app/spoolbook/phone/*.kt` | Zero matches for `donate`, `ko-fi`, `sponsor`, or `patreon` | **No** |
| `ios/SpoolBook/ConnectionModel.swift:131`, `android/.../ConnectionModel.kt` -> `site/src/layouts/Base.astro:58,78` | The "Help" button opens `spoolbook.net/help/away-from-home-tailscale` in the external browser; the website's shared header/footer includes a `Donate` link | **Indirect (external website only)** — flag for Ryan/Claude review; normally fine for a support webpage opened in the system browser, not an in-app payment flow |

---

## 5. License & Third-Party Inventory (Inside the Phone Apps)

### SpoolBook License Note (For Ryan & Claude)
- SpoolBook is licensed under **AGPL-3.0-only** (`LICENSE`, `app/package.json:5`).
- Apple's App Store Terms of Service impose distribution restrictions that are widely recognized as incompatible with unmodified GPL/AGPL terms unless the copyright holder(s) grant an explicit App Store linking/distribution exception or dual-license the App Store binary. **No exception has been drafted here** — Ryan and Claude will decide how to handle this before App Store release.

### Third-Party Components Inside the Phone Apps

#### A. iOS Native App (`ios/project.yml`, `ios/SpoolBook/*.swift`)
- **Zero third-party Swift/Objective-C libraries.** Uses only Apple system frameworks (`SwiftUI`, `UIKit`, `WebKit`, `Foundation`, `AVFoundation`, `Vision`, `CoreNFC`, `Network`, `Security`, `UserNotifications`).

#### B. Android Native App (`android/app/build.gradle.kts:72-95`)
| Library | Version | License |
|---|---|---|
| `androidx.compose:compose-bom` (`ui`, `ui-graphics`, `material3`, `material-icons-extended`) | `2025.12.00` | Apache-2.0 |
| `androidx.core:core-ktx` | `1.15.0` | Apache-2.0 |
| `androidx.activity:activity-compose` | `1.10.1` | Apache-2.0 |
| `androidx.lifecycle:lifecycle-runtime-ktx` / `lifecycle-runtime-compose` | `2.8.7` | Apache-2.0 |
| `androidx.webkit:webkit` | `1.13.0` | Apache-2.0 |
| `androidx.camera:camera-{core,camera2,lifecycle,view}` | `1.4.2` | Apache-2.0 |
| `com.squareup.okhttp3:okhttp` | `4.12.0` | Apache-2.0 |
| `org.jetbrains.kotlinx:kotlinx-coroutines-android` | `1.10.1` | Apache-2.0 |
| `com.google.android.gms:play-services-mlkit-barcode-scanning` | `18.3.1` | Android Software Development Kit License / Google APIs Terms |
| `com.google.android.gms:play-services-mlkit-text-recognition` | `19.0.1` | Android Software Development Kit License / Google APIs Terms |

*(Test-only dependencies not shipped in the APK: `junit:junit:4.13.2` [EPL-1.0], `org.json:json:20240303` [JSON License].)*

#### C. Bundled Offline Demo Web Assets (`app/dist-demo`, built from `app/package.json:15-26`)
| Package | Version in `app/package.json` | License (verified in `app/node_modules`) |
|---|---|---|
| `react` | `^19.3.1` | MIT |
| `react-dom` | `^19.3.1` | MIT |
| `three` | `0.170.0` | MIT |
| `fflate` | `^0.8.4` | MIT |
| `jspdf` | `4.2.1` | MIT |
| `qrcode-generator` | `2.0.4` | MIT |
| `zxing-wasm` | `3.1.7` | MIT |
| `@zxing/library` | `0.23.0` | Apache-2.0 |
| `@tauri-apps/api` | `^2.13.0` | Apache-2.0 OR MIT |
| `@tauri-apps/plugin-dialog` | `^2.9.0` | MIT OR Apache-2.0 |

*(Note: Verify whether `jspdf` bundles transitive helpers like `html2canvas` [MIT] / `dompurify` [MPL-2.0 OR Apache-2.0] in `dist-demo/assets/` — both are permissive/weak-copyleft and compatible with App Store / Play Store distribution, and `CREDITS.md` should stay in sync.)*

---

## 6. Ordered Checklist — What Only Ryan Can Do

### Before Either Store
1. **Decide AGPL-3.0 + App Store licensing approach** with Claude (copyright holder decision).
2. **Publish `spoolbook.net/privacy`** (by merging the privacy policy commit from this branch) so both stores can fetch `https://spoolbook.net/privacy` during review.
3. **Prepare public contact details:** A developer support email (`[Ryan fills in]`) and physical address if required by store trader/account rules (`[Ryan fills in]`).

### Apple App Store Connect (in order)
1. **Enroll in the Apple Developer Program** (personal or organization account; annual fee) and note the 10-character Team ID (`[Ryan fills in]`).
2. **Complete Agreements, Tax, and Banking** in App Store Connect (Free Apps agreement; EU Digital Services Act trader status declaration if distributing in the EU).
3. **Create the App record** for bundle ID `app.spoolbook.phone`, paste `store/apple/en-US/*.txt`, upload screenshots from `store/pictures/out/`, and complete App Privacy, Age Rating, and Export Compliance forms using Sections 1–3 above.
4. **Build and upload a signed Release build** from Xcode (after running `npm --prefix app run build:demo` and `SPOOLBOOK_TEAM=[Ryan fills in] xcodegen`).
5. **Test via TestFlight** on a real iPhone and iPad, then submit for App Review with `store/apple/en-US/review_notes.txt`.

### Google Play Console (in order)
1. **Register a Google Play Developer account** (one-time fee) and complete identity & payment profile verification.
   - **Privacy heads-up:** For a **personal** developer account, Google Play publicly displays your **legal name, country, and developer email address** on the Google Play store listing (`[Ryan fills in]`).
2. **Create the app** for application ID `app.spoolbook.phone`, paste `store/google/en-US/*.txt`, upload screenshots, feature graphic (`1024x500`), and app icon (`512x512`) from `store/pictures/out/`.
3. **Complete Play Console policy forms:** App Access (mention "Try the demo"), Ads ("No"), Content Rating (IARC), Target Audience, News/COVID/Government/Financial declarations ("No"), Data safety (verify ML Kit disclosure), and Privacy Policy URL.
4. **Build and upload a signed Release AAB** (after `npm --prefix app run build:demo` and configuring release signing keystore — keep keystore private, never commit).
5. **Run the mandatory Closed Test (personal accounts):** Recruit at least **12 testers** who stay opted in for **14 days in a row**, collect feedback, and then apply for Production access in Play Console.
6. **Publish to Production** once Play Console approves production access.
