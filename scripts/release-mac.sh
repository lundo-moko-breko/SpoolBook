#!/bin/sh
# Builds SpoolBook for macOS, signed with your Developer ID and notarized by Apple.
# Nothing secret lives in the repo: the certificate is in your keychain, and the
# notary password is in a notarytool keychain profile (see docs/RELEASING.md).
#
#   APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)" scripts/release-mac.sh
#
# Optional: NOTARY_PROFILE (default spoolbook-notary), TARGET (e.g. universal-apple-darwin).
set -eu
: "${APPLE_SIGNING_IDENTITY:?Set APPLE_SIGNING_IDENTITY to your Developer ID Application identity (security find-identity -v -p codesigning)}"
PROFILE="${NOTARY_PROFILE:-spoolbook-notary}"
cd "$(dirname "$0")/../app"

# Tauri signs the app and DMG with APPLE_SIGNING_IDENTITY (hardened runtime and
# Entitlements.plist come from tauri.conf.json). We notarize below with the
# keychain profile instead of handing Tauri a password. CI=true skips the
# cosmetic Finder step that lays out the DMG window, which can fail over SSH.
unset APPLE_ID APPLE_PASSWORD APPLE_API_KEY APPLE_API_ISSUER 2>/dev/null || true
if [ -n "${TARGET:-}" ]; then
  CI=true NODE_ENV= npx tauri build --target "$TARGET"
  OUT="src-tauri/../../target/$TARGET/release/bundle"
else
  CI=true NODE_ENV= npx tauri build
  OUT="src-tauri/../../target/release/bundle"
fi

DMG=$(ls -t "$OUT"/dmg/*.dmg | head -1)
APP=$(ls -d "$OUT"/macos/*.app | head -1)
echo "Checking the signature on $APP"
codesign --verify --deep --strict --verbose=2 "$APP"
echo "Sending $DMG to Apple's notary service (a few minutes)…"
xcrun notarytool submit "$DMG" --keychain-profile "$PROFILE" --wait
xcrun stapler staple "$DMG"
xcrun stapler staple "$APP"
spctl --assess --type open --context context:primary-signature --verbose "$DMG" || true
spctl --assess --type execute --verbose "$APP"
echo "Done: $DMG"
