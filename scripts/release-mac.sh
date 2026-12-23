#!/bin/sh
# Builds SpoolBook for macOS, signed with your Developer ID and notarized by Apple.
# Nothing secret lives in the repo: the certificate is in your keychain, and the
# notary password is in a notarytool keychain profile (see docs/RELEASING.md).
#
#   APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)" scripts/release-mac.sh
#
# Optional: NOTARY_PROFILE (default spoolbook-notary), TARGET (e.g. universal-apple-darwin).
# To add the DMG to a GitHub release (needs the gh CLI, signed in):
#   RELEASE_TAG=v0.1.0 TARGET=universal-apple-darwin APPLE_SIGNING_IDENTITY="…" scripts/release-mac.sh
set -eu
: "${APPLE_SIGNING_IDENTITY:?Set APPLE_SIGNING_IDENTITY to your Developer ID Application identity (security find-identity -v -p codesigning)}"
PROFILE="${NOTARY_PROFILE:-spoolbook-notary}"
cd "$(dirname "$0")/../app"

# Uploading to a release: check the version and the release first, before the long build.
if [ -n "${RELEASE_TAG:-}" ]; then
  VERSION=$(sed -n 's/^  "version": "\(.*\)",/\1/p' src-tauri/tauri.conf.json | head -1)
  if [ "v$VERSION" != "$RELEASE_TAG" ]; then
    echo "This build is $VERSION but RELEASE_TAG is $RELEASE_TAG. Check out the tag first: git checkout $RELEASE_TAG"
    exit 1
  fi
  gh release view "$RELEASE_TAG" >/dev/null || { echo "No $RELEASE_TAG release on GitHub yet. Push the tag and wait for the Release workflow."; exit 1; }
fi

# Tauri signs the app and DMG with APPLE_SIGNING_IDENTITY (hardened runtime and
# Entitlements.plist come from tauri.conf.json). We notarize below with the
# keychain profile instead of handing Tauri a password. CI=true skips the
# cosmetic Finder step that lays out the DMG window, which can fail over SSH.
unset APPLE_ID APPLE_PASSWORD APPLE_API_KEY APPLE_API_ISSUER 2>/dev/null || true
# The STEP converter, built by the "STEP helper" workflow, goes inside the app and
# is signed with it.
( cd .. && scripts/fetch-step-helper.sh "${TARGET:-$(rustc -vV | sed -n 's/^host: //p')}" )
STEP_CONF=(--config src-tauri/tauri.step.conf.json)
if [ -n "${TARGET:-}" ]; then
  CI=true NODE_ENV= npx tauri build --target "$TARGET" "${STEP_CONF[@]}"
  OUT="src-tauri/../../target/$TARGET/release/bundle"
else
  CI=true NODE_ENV= npx tauri build "${STEP_CONF[@]}"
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

if [ -n "${RELEASE_TAG:-}" ]; then
  echo "Uploading to the $RELEASE_TAG release…"
  # The same app, packed the way SpoolBook's updater takes it. Packed here, after
  # stapling, so the copy inside carries Apple's ticket too.
  ARCH="${TARGET:-$(rustc -vV | sed -n 's/^host: //p')}"
  PACKED="$OUT/macos/SpoolBook_${VERSION}_${ARCH%%-*}.app.tar.gz"
  COPYFILE_DISABLE=1 tar -czf "$PACKED" -C "$(dirname "$APP")" "$(basename "$APP")"
  gh release upload "$RELEASE_TAG" "$DMG" "$PACKED" --clobber
  echo "Once the release page is complete: scripts/publish-update.sh $RELEASE_TAG"
  echo "Uploaded. Check the release page: gh release view $RELEASE_TAG --web"
fi
