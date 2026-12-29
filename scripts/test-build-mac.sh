#!/bin/sh
# Saves a dated Mac DMG of main every day, so there's always a recent build to
# try on another Mac. One app for Apple silicon and Intel, signed and notarized
# by scripts/release-mac.sh. It never installs, opens or restarts SpoolBook.
# It also collects the Windows and Linux builds GitHub makes (test-builds.yml).
#
#   scripts/test-build-mac.sh install     # one build a day, from 4:00 on (HOUR=2 to change it)
#   scripts/test-build-mac.sh uninstall   # stop; saved builds stay
#   scripts/test-build-mac.sh run         # build now, if main changed since the last one
#   FORCE=1 scripts/test-build-mac.sh run # build now anyway
#
# Builds from its own clone, so your checkouts are left alone. Settings:
#   BUILDS_DIR  where DMGs go           (default ~/Developer/SpoolBook-test-builds)
#   KEEP        how many of each to keep (default 7)
#   SHARE_DIR   also put the newest of each here, for example on a NAS, and move
#               older ones to its Archive folder (default: nowhere)
#   BRANCH      what to build           (default main)
#   HOUR        earliest hour, 0-23     (default 4, install only)
#   APPLE_SIGNING_IDENTITY              (default: the Developer ID in your keychain)
# install remembers the first four. Needs what docs/RELEASING.md lists.
#
# macOS hides the notary password while the screen is locked, so the daily job
# looks every half hour from HOUR on and builds once the Mac is unlocked.
set -eu
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

BUILDS_DIR="${BUILDS_DIR:-$HOME/Developer/SpoolBook-test-builds}"
KEEP="${KEEP:-7}"
BRANCH="${BRANCH:-main}"
SHARE_DIR="${SHARE_DIR:-}"
SLUG="lundo-moko-breko/SpoolBook"
REPO="https://github.com/$SLUG.git"
LABEL="app.spoolbook.test-build"
SUPPORT="$HOME/Library/Application Support/SpoolBook Test Builds"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SRC="$SUPPORT/source"
LOCK="$SUPPORT/running"
FAILED="$SUPPORT/failed"
SHARER="$SUPPORT/SpoolBook Test Builds.app"
MIN_FREE_GB=25

say() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

screen_locked() { ioreg -n Root -d1 -a | grep -A1 CGSSessionScreenIsLocked | grep -q '<true/>'; }

xml() { printf '%s' "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g'; }

developer_id() { security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: .*\)"/\1/p' | head -1; }

# macOS doesn't let a background script write to a network drive, and never asks.
# It does ask for an app, so the daily job shares through this small one.
make_sharer() {
  rm -rf "$SHARER"
  [ -n "$SHARE_DIR" ] || return 0
  astr() { printf '"%s"' "$(printf '%s' "$1" | sed 's/[\\"]/\\&/g')"; }
  osacompile -o "$SHARER" \
    -e "do shell script \"BUILDS_DIR=\" & quoted form of $(astr "$BUILDS_DIR") & \" SHARE_DIR=\" & quoted form of $(astr "$SHARE_DIR") & \" /bin/sh \" & quoted form of $(astr "$SUPPORT/test-build-mac.sh") & \" share >> \" & quoted form of $(astr "$SUPPORT/launchd.log") & \" 2>&1\""
  info="$SHARER/Contents/Info.plist"
  plutil -replace CFBundleIdentifier -string "$LABEL.share" "$info"
  plutil -replace LSUIElement -bool true "$info"   # no Dock icon
  plutil -replace NSNetworkVolumesUsageDescription -string "To copy the SpoolBook test builds to your shared folder." "$info"
  plutil -replace NSRemovableVolumesUsageDescription -string "To copy the SpoolBook test builds to your shared folder." "$info"
  identity=$(developer_id)
  codesign --force --options runtime --sign "${identity:--}" "$SHARER"
}

install_job() {
  HOUR="${HOUR:-4}"
  case "$HOUR" in ''|*[!0-9]*) echo "HOUR must be 0 to 23"; exit 1 ;; esac
  [ "$HOUR" -le 23 ] || { echo "HOUR must be 0 to 23"; exit 1; }
  HOUR=$(expr "$HOUR" + 0) || true   # 08 is 8
  mkdir -p "$SUPPORT" "$BUILDS_DIR" "$(dirname "$PLIST")"
  # A copy, so switching branches in your checkout can't change the nightly job.
  if ! [ "$0" -ef "$SUPPORT/test-build-mac.sh" ]; then
    cp "$0" "$SUPPORT/test-build-mac.sh"
  fi
  chmod 755 "$SUPPORT/test-build-mac.sh"
  make_sharer
  times=""
  h="$HOUR"
  while [ "$h" -le 23 ]; do
    for m in 0 30; do
      times="$times
    <dict><key>Hour</key><integer>$h</integer><key>Minute</key><integer>$m</integer></dict>"
    done
    h=$((h + 1))
  done
  cat > "$PLIST" <<PLIST_END
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/sh</string><string>$(xml "$SUPPORT/test-build-mac.sh")</string><string>daily</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>BUILDS_DIR</key><string>$(xml "$BUILDS_DIR")</string>
    <key>KEEP</key><string>$(xml "$KEEP")</string>
    <key>BRANCH</key><string>$(xml "$BRANCH")</string>
    <key>SHARE_DIR</key><string>$(xml "$SHARE_DIR")</string>
  </dict>
  <key>StartCalendarInterval</key><array>$times
  </array>
  <key>Nice</key><integer>15</integer>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>$(xml "$SUPPORT/launchd.log")</string>
  <key>StandardErrorPath</key><string>$(xml "$SUPPORT/launchd.log")</string>
</dict>
</plist>
PLIST_END
  plutil -lint "$PLIST" >/dev/null
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "A DMG of $BRANCH will be saved to $BUILDS_DIR once a day when something changed: at $HOUR:00, or when the Mac is next unlocked. The newest $KEEP are kept."
  if [ -d "$SHARER" ]; then
    echo "Sharing to $SHARE_DIR: click Allow if macOS asks about \"SpoolBook Test Builds\"."
    open -g "$SHARER"
  fi
}

uninstall_job() {
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -rf "$PLIST" "$SHARER"
  echo "Daily builds are off. Saved builds are still in $BUILDS_DIR."
  echo "The build folder can be deleted to free space: $SUPPORT"
}

# Gets the newest commit into $commit.
fetch() {
  [ -d "$SRC/.git" ] || git clone --quiet "$REPO" "$SRC" || return 1
  cd "$SRC" || return 1
  git fetch --quiet origin "$BRANCH" || return 1
  commit=$(git rev-parse --short=8 FETCH_HEAD)
}

already_saved() { ls "$BUILDS_DIR"/SpoolBook_*_"$commit".dmg >/dev/null 2>&1; }

build() {
  free=$(df -g "$SUPPORT" | awk 'NR==2 {print $4}')
  if [ "$free" -lt "$MIN_FREE_GB" ]; then
    say "Only $free GB free; a build needs $MIN_FREE_GB GB. Stopping."
    return 1
  fi
  git checkout --quiet --force --detach FETCH_HEAD || return 1

  if [ -z "${APPLE_SIGNING_IDENTITY:-}" ]; then
    APPLE_SIGNING_IDENTITY=$(developer_id)
  fi
  [ -n "$APPLE_SIGNING_IDENTITY" ] || { say "No Developer ID certificate in the keychain."; return 1; }
  export APPLE_SIGNING_IDENTITY

  say "Building $BRANCH at $commit"
  out="$SRC/target/universal-apple-darwin/release/bundle"
  rm -rf "$out"
  (cd app && npm ci --include=dev --no-audit --no-fund) || return 1
  (unset RELEASE_TAG CARGO_TARGET_DIR; TARGET=universal-apple-darwin scripts/release-mac.sh) || return 1

  dmg=$(ls -t "$out"/dmg/*.dmg | head -1)
  version=$(sed -n 's/^  "version": "\(.*\)",/\1/p' app/src-tauri/tauri.conf.json | head -1)
  name="SpoolBook_${version}_$(date +%Y-%m-%d_%H%M)_$commit.dmg"
  # Copy under another name first, so a half-copied file never looks finished.
  cp "$dmg" "$BUILDS_DIR/.$name.part" && mv "$BUILDS_DIR/.$name.part" "$BUILDS_DIR/$name" || return 1
  # Leave no second SpoolBook.app for macOS to find: it would show up in
  # Spotlight and in the privacy lists.
  rm -rf "$out" "$SRC/target/universal-apple-darwin/release/SpoolBook.app"
  say "Saved $BUILDS_DIR/$name"
}

# Only files named like SpoolBook_<version>_<date>_<time>_<commit><ending> are
# ever moved or deleted. These are the endings, as patterns. The amd64 files
# had no processor in their names before 0.5.0.
ENDINGS='\.dmg _windows-setup\.exe _linux(-amd64)?\.AppImage _linux(-amd64)?\.deb _linux-arm64\.AppImage _linux-arm64\.deb'

# This script's builds with one ending in a folder, newest first.
saved() {
  ls "$1" | sed -nE "s/^(SpoolBook_[^ ]+_([0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4})_[0-9a-f]{8}$2)\$/\2 \1/p" | sort -r | cut -d' ' -f2
}

# The newest installers GitHub built from main, into BUILDS_DIR.
collect() {
  for system in windows linux linux-arm; do
    case "$system" in
      linux) label=linux-amd64 ;;
      linux-arm) label=linux-arm64 ;;
      *) label=$system ;;
    esac
    # Pull requests build too, forks included: take only this repository's main.
    found=$(gh api "repos/$SLUG/actions/artifacts?name=spoolbook-$system&per_page=50" -q \
      '[.artifacts[] | select(.expired | not) | select(.workflow_run.head_branch == "main" and .workflow_run.head_repository_id == .workflow_run.repository_id)] | max_by(.created_at) | select(.) | "\(.id) \(.workflow_run.head_sha[0:8])"' 2>/dev/null) || continue
    [ -n "$found" ] || continue
    id=${found% *}; sha=${found#* }
    if ls "$BUILDS_DIR"/SpoolBook_*_"$sha"_"$label"* >/dev/null 2>&1; then continue; fi
    tmp=$(mktemp -d)
    if gh api "repos/$SLUG/actions/artifacts/$id/zip" > "$tmp/a.zip" && unzip -q "$tmp/a.zip" -d "$tmp/files"; then
      find "$tmp/files" -type f | while IFS= read -r f; do
        case "$f" in
          *-setup.exe) ending=_windows-setup.exe ;;
          *.AppImage) ending=_$label.AppImage; chmod +x "$f" ;;
          *.deb) ending=_$label.deb ;;
          *) continue ;;
        esac
        version=$(basename "$f" | cut -d_ -f2)
        name="SpoolBook_${version}_$(date +%Y-%m-%d_%H%M)_$sha$ending"
        mv "$f" "$BUILDS_DIR/$name" && say "Saved $BUILDS_DIR/$name"
      done
    else
      say "Couldn't download the $system build."
    fi
    rm -rf "$tmp"
  done
}

prune() {
  for ending in $ENDINGS; do
    saved "$BUILDS_DIR" "$ending" | tail -n "+$((KEEP + 1))" | while IFS= read -r old; do
      rm -f "$BUILDS_DIR/$old"
      say "Removed the old build $old"
    done
  done
}

# The newest of each into SHARE_DIR, older ones into its Archive folder.
share() {
  # A NAS that isn't connected is tried again next time. Never make the folder:
  # that would leave a plain folder where the NAS belongs.
  [ -n "$SHARE_DIR" ] && [ -d "$SHARE_DIR" ] || return 0
  for ending in $ENDINGS; do
    new=$(saved "$BUILDS_DIR" "$ending" | head -1)
    [ -n "$new" ] || continue
    if [ ! -e "$SHARE_DIR/$new" ]; then
      if cp "$BUILDS_DIR/$new" "$SHARE_DIR/.$new.part" && mv "$SHARE_DIR/.$new.part" "$SHARE_DIR/$new"; then
        say "Shared $SHARE_DIR/$new"
      else
        rm -f "$SHARE_DIR/.$new.part"
        say "Couldn't copy $new to $SHARE_DIR."
        continue
      fi
    fi
    saved "$SHARE_DIR" "$ending" | while IFS= read -r old; do
      [ "$old" != "$new" ] || continue
      mkdir -p "$SHARE_DIR/Archive" && mv "$SHARE_DIR/$old" "$SHARE_DIR/Archive/$old" && say "Archived $old"
    done
  done
}

run_job() {
  case "$KEEP" in ''|*[!0-9]*|0) echo "KEEP must be 1 or more"; exit 1 ;; esac
  mkdir -p "$SUPPORT" "$BUILDS_DIR"
  if ! mkdir "$LOCK" 2>/dev/null; then
    if kill -0 "$(cat "$LOCK/pid" 2>/dev/null)" 2>/dev/null; then
      echo "A test build is already running."
      exit 0
    fi
    rm -rf "$LOCK" && mkdir "$LOCK"   # left over from a restart
  fi
  echo $$ > "$LOCK/pid"
  trap 'rm -rf "$LOCK"' EXIT
  trap 'exit 1' INT TERM HUP

  failed=0
  mac_build "$1" || failed=1
  collect
  prune
  if [ "$1" = daily ] && [ -d "$SHARER" ]; then open -g -W "$SHARER"; else share; fi
  exit $failed
}

mac_build() {
  today=$(date +%Y-%m-%d)
  if [ "$1" = daily ]; then
    if ls "$BUILDS_DIR"/SpoolBook_*_"$today"_????_????????.dmg >/dev/null 2>&1; then return 0; fi
    if screen_locked; then return 0; fi
  fi
  fetch || { say "Couldn't get $BRANCH from GitHub."; return 1; }
  if [ -z "${FORCE:-}" ] && already_saved; then
    [ "$1" = daily ] || say "$BRANCH is still $commit, which is already saved."
    return 0
  fi
  # Don't try a commit that failed today again every half hour.
  if [ "$1" = daily ] && [ "$(cat "$FAILED" 2>/dev/null)" = "$today $commit" ]; then return 0; fi

  log="$BUILDS_DIR/last-build.log"
  if build > "$log" 2>&1; then
    rm -f "$FAILED"
    tail -1 "$log"
    return 0
  fi
  rm -rf "$SRC/target/universal-apple-darwin/release/bundle"   # no half-finished app left for Spotlight
  if [ "$1" = daily ] && screen_locked; then
    say "The screen was locked during the build. Trying again later." | tee -a "$log"
    return 0
  fi
  echo "$today $commit" > "$FAILED"
  say "The test build failed. See $log" | tee -a "$log"
  osascript -e 'display notification "The log is in the test builds folder." with title "SpoolBook test build failed"' >/dev/null 2>&1 || true
  return 1
}

case "${1:-}" in
  install) install_job ;;
  uninstall) uninstall_job ;;
  run | daily) run_job "$1" ;;
  share) share ;;   # what the small app runs
  *) sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
