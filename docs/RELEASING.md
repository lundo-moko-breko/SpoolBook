# Releasing SpoolBook

Nothing secret goes in this repository. Certificates live in the keychain of the
computer that builds, and CI reads them from GitHub Actions secrets that the
maintainer adds.

## macOS: signed and notarized

A download from the website or GitHub needs a **Developer ID Application**
certificate (not "Apple Distribution", which is for the Mac App Store) and
Apple's notarization, so the app opens without "unidentified developer"
warnings. A stable signature also stops macOS asking again about the keychain,
the camera and the firewall after every build.

### One-time setup (the account holder)

1. **Certificate.** In Keychain Access: Certificate Assistant, *Request a
   Certificate From a Certificate Authority*, saved to disk. Then at
   developer.apple.com, Certificates, **+**, *Developer ID Application* (G2
   Sub-CA), upload the request, download the certificate and double-click it.
   Check it with `security find-identity -v -p codesigning`.
2. **Notary password.** Make an app-specific password at account.apple.com
   (Sign-In and Security, App-Specific Passwords), then store it in the keychain:

   ```sh
   xcrun notarytool store-credentials spoolbook-notary --apple-id YOUR_APPLE_ID --team-id YOUR_TEAM_ID
   ```

   The Team ID is under Membership details at developer.apple.com.

### Build

```sh
APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)" scripts/release-mac.sh
# Intel and Apple silicon in one app:
TARGET=universal-apple-darwin APPLE_SIGNING_IDENTITY="…" scripts/release-mac.sh
```

The script builds with Tauri (which signs with the hardened runtime and
`app/src-tauri/Entitlements.plist`: camera only, no sandbox), checks the
signature, notarizes the DMG with the `spoolbook-notary` profile, staples the
ticket and runs Gatekeeper's check. A universal build needs both Rust targets:
`rustup target add aarch64-apple-darwin x86_64-apple-darwin` (or the Homebrew
equivalents).

Entitlements and usage strings:

- `com.apple.security.device.camera`: the Scan station's camera.
- `NSCameraUsageDescription`, `NSLocalNetworkUsageDescription` and
  `NSBonjourServices` (`_spoolbook._tcp`) in `app/src-tauri/Info.plist`, for the
  camera prompt and for sharing the library on the network.

The first signed and notarized build passed on 2026-12-02 (Apple silicon;
Gatekeeper: "accepted, source = Notarized Developer ID").

### GitHub Actions (later)

Secrets the maintainer adds under Settings, Secrets and variables, Actions:

| Secret | What |
| --- | --- |
| `APPLE_CERTIFICATE` | The Developer ID certificate and key exported as .p12, base64-encoded |
| `APPLE_CERTIFICATE_PASSWORD` | The .p12 export password |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: Name (TEAMID)` |
| `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_P8` | An App Store Connect API key for notarization (Users and Access, Integrations) |

`tauri-apps/tauri-action` reads these names directly.

## Windows (later)

Sign with Azure Trusted Signing or an OV code-signing certificate, set through
`bundle.windows.signCommand` or `certificateThumbprint` in `tauri.conf.json`.
Until then Windows builds are unsigned, and SmartScreen warns on first run.
Windows text reading (`Windows.Media.Ocr`) should be checked unpackaged and as
an MSIX install.
