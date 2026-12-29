#!/bin/sh
# Tells everyone's SpoolBook about a release. Run it on the Mac that has the update
# key, last, once the release page has every download and its notes read right:
#
#   scripts/publish-update.sh v0.4.0
#   DRY_RUN=1 scripts/publish-update.sh v0.4.0   # everything except publishing
#
# It downloads the release's files and refuses to sign them unless
#   - GitHub vouches that the Windows and Linux ones came from this repository's
#     Release workflow, run on that tag;
#   - the Mac one is signed with your Developer ID and notarized by Apple.
# Then it signs them with the update key (macOS asks you first), checks the
# signatures with the public key inside the app, and publishes the list the app
# reads. Until this runs, nobody is offered the release. See docs/UPDATES.md.
set -eu
TAG="${1:?Give the release tag, like v0.4.0}"
VERSION="${TAG#v}"
REPO="lundo-moko-breko/SpoolBook"
CHANNEL="updates"   # the release whose latest.json the app reads
cd "$(dirname "$0")/.."

scripts/set-version.sh --check "$VERSION" >/dev/null || { echo "Check out the tag first: git checkout $TAG"; exit 1; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' INT TERM HUP

SETUP="SpoolBook_${VERSION}_x64-setup.exe"
MSI="SpoolBook_${VERSION}_x64_en-US.msi"
APPIMAGE="SpoolBook_${VERSION}_amd64.AppImage"
APPIMAGE_ARM="SpoolBook_${VERSION}_aarch64.AppImage"
MAC="SpoolBook_${VERSION}_universal.app.tar.gz"

echo "Downloading the $TAG files…"
for f in "$SETUP" "$MSI" "$APPIMAGE" "$APPIMAGE_ARM" "$MAC"; do
  gh release download "$TAG" --repo "$REPO" --dir "$tmp" --pattern "$f" || { echo "$f isn't on the $TAG release yet."; exit 1; }
done

for f in "$SETUP" "$MSI" "$APPIMAGE" "$APPIMAGE_ARM"; do
  gh attestation verify "$tmp/$f" --repo "$REPO" --signer-workflow "$REPO/.github/workflows/release.yml" \
    --source-ref "refs/tags/$TAG" --deny-self-hosted-runners >/dev/null || { echo "GitHub can't vouch for $f. Not signing anything."; exit 1; }
  echo "Built by the Release workflow: $f"
done

mkdir "$tmp/mac"
tar -xzf "$tmp/$MAC" -C "$tmp/mac"
app="$tmp/mac/SpoolBook.app"
team=$(security find-identity -v -p codesigning | sed -n 's/.*"Developer ID Application: .*(\([A-Z0-9]*\))"/\1/p' | head -1)
[ -n "$team" ] || { echo "No Developer ID certificate in the keychain."; exit 1; }
codesign --verify --deep --strict -R "=anchor apple generic and identifier \"app.spoolbook.desktop\" and certificate leaf[subject.OU] = \"$team\"" "$app" || { echo "The Mac app isn't signed by you. Not signing anything."; exit 1; }
xcrun stapler validate "$app" >/dev/null || { echo "The Mac app isn't notarized. Not signing anything."; exit 1; }
found=$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")
[ "$found" = "$VERSION" ] || { echo "The Mac app says it is $found."; exit 1; }
echo "Signed by you and notarized: $MAC"

# The notes, up to the list of downloads.
gh release view "$TAG" --repo "$REPO" --json body -q .body | tr -d '\r' | awk '/^[#* ]*Downloads[* ]*$/ {exit} {print}' > "$tmp/notes.md"

echo "Signing. macOS asks before the update key is used: enter your Mac password and click Allow."
pair=$(security find-generic-password -s "SpoolBook update key" -w) || { echo "Couldn't read the update key. Nothing was published."; exit 1; }
for f in "$SETUP" "$MSI" "$APPIMAGE" "$APPIMAGE_ARM" "$MAC"; do
  (cd app && TAURI_SIGNING_PRIVATE_KEY="${pair#* }" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${pair%% *}" npx --no-install tauri signer sign --app-version "$VERSION" "$tmp/$f" >/dev/null)
done
unset pair

node scripts/update-manifest.mjs build "$VERSION" "$tmp/notes.md" "$tmp/latest.json" \
  "darwin-aarch64=$tmp/$MAC" "darwin-x86_64=$tmp/$MAC" \
  "windows-x86_64-nsis=$tmp/$SETUP" "windows-x86_64-msi=$tmp/$MSI" \
  "linux-x86_64-appimage=$tmp/$APPIMAGE" "linux-aarch64-appimage=$tmp/$APPIMAGE_ARM"

echo; echo "What people will see:"; echo; cat "$tmp/notes.md"; echo
if [ -n "${DRY_RUN:-}" ]; then echo "Dry run: nothing was published."; exit 0; fi

gh release view "$CHANNEL" --repo "$REPO" >/dev/null 2>&1 || gh release create "$CHANNEL" --repo "$REPO" --prerelease \
  --title "Update list" --notes "SpoolBook reads the file here to learn about new versions. There's nothing to download by hand: get SpoolBook from the newest release instead."
gh release upload "$CHANNEL" "$tmp/latest.json" --repo "$REPO" --clobber
echo "Published. Everyone's SpoolBook will offer $VERSION within a day."
