#!/bin/sh
# Builds and installs the SpoolBook Familiar on this Mac, for testing:
#   - spoolbook-familiar (the helper) into ~/Library/Application Support/SpoolBook Familiar/bin
#   - SpoolBook Home.app (the Apple Home reader) into ~/Applications
# Then pair it and start it at login:
#   ~/Library/Application\ Support/SpoolBook\ Familiar/bin/spoolbook-familiar pair '<link>'
#   ~/Library/Application\ Support/SpoolBook\ Familiar/bin/spoolbook-familiar install
#
# Needs Xcode (DEVELOPER_DIR if it's on another drive) and XcodeGen. The Home
# reader is signed for development with your team (HomeKit needs a
# provisioning profile); the helper is signed with APPLE_SIGNING_IDENTITY if set.
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$HOME/Library/Application Support/SpoolBook Familiar"

echo "Building the helper"
cd "$ROOT"
cargo build --release -p spoolbook-familiar
mkdir -p "$DEST/bin"
cp target/release/spoolbook-familiar "$DEST/bin/spoolbook-familiar"
if [ -n "${APPLE_SIGNING_IDENTITY:-}" ]; then
  codesign --force --options runtime --sign "$APPLE_SIGNING_IDENTITY" "$DEST/bin/spoolbook-familiar"
fi

echo "Building SpoolBook Home (Mac Catalyst)"
if ! xcodebuild -version >/dev/null 2>&1; then
  echo "The helper is installed, but SpoolBook Home (the Apple Home reader) needs Xcode."
  echo "If Xcode is on another drive, connect it and run again with, for example:"
  echo "  DEVELOPER_DIR=/Volumes/<drive>/Applications/Xcode.app/Contents/Developer $0"
  exit 0
fi
cd "$ROOT/familiar/mac"
xcodegen -q
# Apple won't create the HomeKit app id from a Mac-only build, so the first
# time, build once for iPhone/iPad (nothing is installed from it).
if [ ! -f build/.app-id-ready ]; then
  xcodebuild -project SpoolBookHome.xcodeproj -scheme SpoolBookHome -configuration Debug \
    -destination 'generic/platform=iOS' -derivedDataPath build \
    -allowProvisioningUpdates -allowProvisioningDeviceRegistration -quiet build && mkdir -p build && touch build/.app-id-ready
fi
# HomeKit needs a development profile that lists this Mac. The first build
# registers this Mac as a device on your Apple developer team (one of the
# yearly Mac slots); later builds reuse it.
xcodebuild -project SpoolBookHome.xcodeproj -scheme SpoolBookHome -configuration Debug \
  -destination 'platform=macOS,variant=Mac Catalyst' -derivedDataPath build \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration -quiet build
APP="build/Build/Products/Debug-maccatalyst/SpoolBook Home.app"
mkdir -p "$HOME/Applications"
rm -rf "$HOME/Applications/SpoolBook Home.app"
cp -R "$APP" "$HOME/Applications/"
echo "Opening SpoolBook Home: allow Home access when macOS asks."
open "$HOME/Applications/SpoolBook Home.app"
# SpoolBook Home starts at login too, hidden.
osascript -e 'tell application "System Events" to make login item at end with properties {path:"'"$HOME"'/Applications/SpoolBook Home.app", hidden:true}' >/dev/null 2>&1 || true
echo "Done. Now pair: \"$DEST/bin/spoolbook-familiar\" pair '<link from Settings, Devices>'"
