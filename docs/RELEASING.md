# Releasing SpoolBook

Releases are GitHub **pre-releases** for now (0.1.0, 0.2.0, …), made at
milestones rather than for every change. GitHub Actions builds Windows and
Linux; the Mac build is signed and notarized on the maintainer's Mac, so the
Apple signing key never leaves it. Nothing secret goes in this repository.

## Making a release

1. **Set the version** everywhere it's written (root `Cargo.toml`,
   `app/src-tauri/tauri.conf.json`, `app/package.json` and the lock files):

   ```sh
   scripts/set-version.sh 0.2.0
   ```

   Merge that through a pull request like any change. (`scripts/set-version.sh`
   with no arguments shows what each file says.)
2. **Tag main** and push the tag:

   ```sh
   git checkout main && git pull
   git tag v0.2.0 && git push origin v0.2.0
   ```

   The **Release** workflow (`.github/workflows/release.yml`) checks that the
   tag matches the version, builds the Windows installer (`-setup.exe` and
   `.msi`) and the Linux `.AppImage` and `.deb` for both Intel/AMD (`x86_64`/`amd64`)
   and ARM64 (`aarch64`/`arm64`), and posts them as a pre-release
   named after the tag. It can also be run by hand from the Actions tab for an
   existing tag. It then updates the apt repository (see below).
3. **Add the Mac build** from the Mac, once the release exists:

   ```sh
   git checkout v0.2.0
   RELEASE_TAG=v0.2.0 TARGET=universal-apple-darwin \
     APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)" \
     scripts/release-mac.sh
   git checkout main
   ```

   This builds one app for Apple silicon and Intel, signs and notarizes it (see
   below), and uploads the DMG, and the same app packed for the updater, to the
   release.
4. **Check the release page**: every download is there, and the notes read
   right. Edit the notes on GitHub to list what changed. Keep the changes above the
   **Downloads** line: people see everything above it inside SpoolBook.
5. **Offer it to everyone who has SpoolBook**, from the same Mac:

   ```sh
   git checkout v0.2.0 && (cd app && npm ci --include=dev)
   scripts/publish-update.sh v0.2.0
   git checkout main
   ```

   This checks where every file came from, signs them with the update key and
   publishes the list the app reads. Until then nobody is offered the release.
   See [UPDATES.md](UPDATES.md), also for the key and its backup.

The Mac signature carries the name on the Developer ID certificate. Windows
builds are unsigned for now, so SmartScreen warns on first run; the release
notes say how to get past it. The iPhone app is not released this way: it will
go through TestFlight.

## Linux: the apt repository

Debian and Ubuntu users on 64-bit Intel/AMD (`amd64`) and ARM (`arm64`) can
install and update with apt (the commands are in the README). There is no server
to run:

- The packages are the `.deb` files (`*_amd64.deb` and `*_arm64.deb`) already on
  each GitHub release.
- The signed flat index is on a GitHub release named `apt` and lists both
  architectures in `Packages` / `InRelease`. Older releases without an `arm64`
  `.deb` are indexed for `amd64` only.
- `https://spoolbook.net/linux/…` redirects to both (`site/public/_redirects`).
  People's computers keep that address, so it must keep working even if the
  files move somewhere else.

The **Linux repository** workflow (`.github/workflows/linux-repo.yml`) rebuilds
the index with `scripts/apt-repo.sh` at the end of every release, from the five
newest `vX.Y.Z` releases. Run it by hand from the Actions tab if a `.deb` was
replaced or a release was deleted. Daily test builds never go in.

### One-time setup: the signing key

apt only accepts an index signed by a key the user has added. Make it once, on
the maintainer's computer:

```sh
brew install gnupg gh
scripts/linux-signing-key.sh
```

This stores the key as the `LINUX_SIGNING_KEY` secret and writes a backup file.
Move the backup into a password manager. If the key is lost, every user has to
add a new one by hand. Without the secret, releases still work and only the apt
step is skipped, with a warning.

### Fedora and other dnf/yum systems (later)

Tauri can build an `.rpm` beside the `.deb` (`--bundles rpm`). The same key and
the same address can serve it: a second index made with `createrepo_c` on its
own release, under `https://spoolbook.net/linux/rpm/`.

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

### Signing in GitHub Actions (not used)

Mac builds are not made in CI, so no Apple secrets are stored on GitHub. If that
changes, `tauri-apps/tauri-action` reads `APPLE_CERTIFICATE` (.p12, base64),
`APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY` and an App Store Connect
API key (`APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_P8`).

## Daily Mac test builds

Between releases, `scripts/test-build-mac.sh` can save a signed and notarized
DMG of `main` once a day, for trying on another Mac (Apple silicon or Intel):

```sh
scripts/test-build-mac.sh install     # once a day from 4:00 on, when main changed
FORCE=1 scripts/test-build-mac.sh run # one right now
scripts/test-build-mac.sh uninstall
```

DMGs go to `~/Developer/SpoolBook-test-builds`, named with the version, date and
commit. The newest 7 are kept, and `last-build.log` beside them says how the
last run went. It uses its own clone and never touches the installed app. macOS
hides the notary password while the screen is locked, so a build that comes due
overnight runs within half an hour of the Mac being unlocked.
The script's first lines list the settings.

The **Test builds** workflow does the same for Windows and Linux on GitHub. The
Mac script collects its installers. Set `SHARE_DIR` when installing to also keep
the newest of each in another folder, such as one on a NAS, with older ones moved
to `Archive` inside it:

```sh
SHARE_DIR=/Volumes/Share/SpoolBook scripts/test-build-mac.sh install
```

## Windows (later)

Sign with Azure Trusted Signing or an OV code-signing certificate, set through
`bundle.windows.signCommand` or `certificateThumbprint` in `tauri.conf.json`.
Until then Windows builds are unsigned, and SmartScreen warns on first run.
Windows text reading (`Windows.Media.Ocr`) should be checked unpackaged and as
an MSIX install.

## The STEP converter

SpoolBook ships a separate program, `spoolbook-step` (`crates/spoolbook-step`,
OpenCascade), inside the app. The **STEP helper** workflow builds it for every
platform (Apple silicon, Intel Mac, Windows x64, Linux x86_64 and Linux ARM64)
when its source changes (first build about 30 minutes, then cached) and
the Release workflow builds it before the installers. `scripts/release-mac.sh`
downloads the universal Mac build with `scripts/fetch-step-helper.sh` and Tauri
signs it with the app. Builds made with plain `tauri build` (no
`--config src-tauri/tauri.step.conf.json`) leave it out, and SpoolBook then says
the STEP converter is missing when a STEP part needs a mesh.
