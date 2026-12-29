#!/bin/sh
# Puts the plug-ins in plugins/ into everyone's list. Run it on the Mac that has the
# update key, from an up-to-date main, after merging plug-ins you looked over:
#
#   scripts/publish-plugins.sh
#   DRY_RUN=1 scripts/publish-plugins.sh   # everything except signing and publishing
#
# It checks every plug-in again, shows what is new, asks you, signs the list with the
# update key (macOS asks first) and uploads it. Until this runs, a merged plug-in
# isn't offered to anyone. It never runs a plug-in's code. See docs/PLUGINS.md.
set -eu
REPO="lundo-moko-breko/SpoolBook"
CHANNEL="plugins"   # the release whose plugins.json the app reads
cd "$(dirname "$0")/.."

if [ -z "${DRY_RUN:-}" ]; then
  git fetch -q origin main
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "This isn't the newest main. Run: git checkout main && git pull"; exit 1; }
  [ -z "$(git status --porcelain)" ] || { echo "There are changes here that aren't on GitHub. Publish from a clean main."; exit 1; }
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' INT TERM HUP

# What is out now. Only a release without a list, or no release, counts as "nothing yet":
# a failed download must not look like that.
was=""
if assets=$(gh release view "$CHANNEL" --repo "$REPO" --json assets -q '.assets[].name' 2>"$tmp/error"); then
  if echo "$assets" | grep -qx plugins.json; then
    gh release download "$CHANNEL" --repo "$REPO" --dir "$tmp" --pattern plugins.json --pattern plugins.json.sig
    mv "$tmp/plugins.json" "$tmp/was.json"
    mv "$tmp/plugins.json.sig" "$tmp/was.json.sig"
    # What is new is worked out from this list. Someone who got into the GitHub account
    # could have changed it to hide something, so it counts only with our signature.
    cargo run -q -p spoolbook-cli -- plugin verify "$tmp/was.json" || { echo "The published list isn't signed with the update key. Somebody may have changed it. Nothing was published."; exit 1; }
    was="--was $tmp/was.json"
  fi
elif ! grep -qi "not found" "$tmp/error"; then
  cat "$tmp/error"; exit 1
fi

# shellcheck disable=SC2086 # two words, or none
cargo run -q -p spoolbook-cli -- plugin list plugins "$tmp/out" --serial "$(date +%s)" $was

if [ -n "${DRY_RUN:-}" ]; then echo "Dry run: nothing was signed or published."; exit 0; fi
printf 'Did you read the code of everything above that is new or updated? Type yes to publish: '
read -r answer
[ "$answer" = "yes" ] || { echo "Nothing was published."; exit 1; }

echo "Signing. macOS asks before the update key is used: enter your Mac password and click Allow."
pair=$(security find-generic-password -s "SpoolBook update key" -w) || { echo "Couldn't read the update key. Nothing was published."; exit 1; }
(cd app && TAURI_SIGNING_PRIVATE_KEY="${pair#* }" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${pair%% *}" npx --no-install tauri signer sign "$tmp/out/plugins.json" >/dev/null)
unset pair
cargo run -q -p spoolbook-cli -- plugin verify "$tmp/out/plugins.json"

gh release view "$CHANNEL" --repo "$REPO" >/dev/null 2>&1 || gh release create "$CHANNEL" --repo "$REPO" --prerelease \
  --title "Plug-ins" --notes "SpoolBook reads the files here for its list of checked plug-ins. There's nothing to download by hand: use Hub Settings, Plug-ins, Add plug-ins."
# The plug-ins first, so the list never names one that isn't there.
for f in "$tmp/out"/*.sbplugin; do
  if [ -e "$f" ]; then gh release upload "$CHANNEL" "$f" --repo "$REPO" --clobber; fi
done
gh release upload "$CHANNEL" "$tmp/out/plugins.json" "$tmp/out/plugins.json.sig" --repo "$REPO" --clobber
echo "Published."
