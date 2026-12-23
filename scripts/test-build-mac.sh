#!/bin/sh
# Saves a dated Mac DMG of main every day, so there's always a recent build to
# try on another Mac. One app for Apple silicon and Intel, signed and notarized
# by scripts/release-mac.sh. It never installs, opens or restarts SpoolBook.
#
#   scripts/test-build-mac.sh install     # one build a day, from 4:00 on (HOUR=2 to change it)
#   scripts/test-build-mac.sh uninstall   # stop; saved builds stay
#   scripts/test-build-mac.sh run         # build now, if main changed since the last one
#   FORCE=1 scripts/test-build-mac.sh run # build now anyway
#
# Builds from its own clone, so your checkouts are left alone. Settings:
#   BUILDS_DIR  where DMGs go           (default ~/Developer/SpoolBook-test-builds)
#   KEEP        how many to keep        (default 7)
#   BRANCH      what to build           (default main)
#   HOUR        earliest hour, 0-23     (default 4, install only)
#   APPLE_SIGNING_IDENTITY              (default: the Developer ID in your keychain)
# install remembers the first three. Needs what docs/RELEASING.md lists.
#
# macOS hides the notary password while the screen is locked, so the daily job
# looks every half hour from HOUR on and builds once the Mac is unlocked.
set -eu
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

BUILDS_DIR="${BUILDS_DIR:-$HOME/Developer/SpoolBook-test-builds}"
KEEP="${KEEP:-7}"
BRANCH="${BRANCH:-main}"
REPO="https://github.com/lundo-moko-breko/SpoolBook.git"
LABEL="app.spoolbook.test-build"
SUPPORT="$HOME/Library/Application Support/SpoolBook Test Builds"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SRC="$SUPPORT/source"
LOCK="$SUPPORT/running"
FAILED="$SUPPORT/failed"
MIN_FREE_GB=25

say() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }

screen_locked() { ioreg -n Root -d1 -a | grep -A1 CGSSessionScreenIsLocked | grep -q '<true/>'; }

xml() { printf '%s' "$1" | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g'; }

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
}

uninstall_job() {
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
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
    APPLE_SIGNING_IDENTITY=$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application: .*\)"/\1/p' | head -1)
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

  # Only files this script names are ever deleted. The date in the name sorts them.
  ls "$BUILDS_DIR" | grep -E '^SpoolBook_.+_[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4}_[0-9a-f]{8}\.dmg$' \
    | awk '{ d = $0; sub(/_[0-9a-f]+\.dmg$/, "", d); print substr(d, length(d) - 14) "\t" $0 }' \
    | sort -r | tail -n "+$((KEEP + 1))" | cut -f2- \
    | while IFS= read -r old; do
        rm -f "$BUILDS_DIR/$old"
        say "Removed the old build $old"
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

  today=$(date +%Y-%m-%d)
  if [ "$1" = daily ]; then
    if ls "$BUILDS_DIR"/SpoolBook_*_"$today"_????_????????.dmg >/dev/null 2>&1; then exit 0; fi
    if screen_locked; then exit 0; fi
  fi
  fetch || { say "Couldn't get $BRANCH from GitHub."; exit 1; }
  if [ -z "${FORCE:-}" ] && already_saved; then
    [ "$1" = daily ] || say "$BRANCH is still $commit, which is already saved. Nothing to do."
    exit 0
  fi
  # Don't try a commit that failed today again every half hour.
  if [ "$1" = daily ] && [ "$(cat "$FAILED" 2>/dev/null)" = "$today $commit" ]; then exit 0; fi

  log="$BUILDS_DIR/last-build.log"
  if build > "$log" 2>&1; then
    rm -f "$FAILED"
    tail -1 "$log"
    exit 0
  fi
  rm -rf "$SRC/target/universal-apple-darwin/release/bundle"   # no half-finished app left for Spotlight
  if [ "$1" = daily ] && screen_locked; then
    say "The screen was locked during the build. Trying again later." | tee -a "$log"
    exit 0
  fi
  echo "$today $commit" > "$FAILED"
  say "The test build failed. See $log" | tee -a "$log"
  osascript -e 'display notification "The log is in the test builds folder." with title "SpoolBook test build failed"' >/dev/null 2>&1 || true
  exit 1
}

case "${1:-}" in
  install) install_job ;;
  uninstall) uninstall_job ;;
  run | daily) run_job "$1" ;;
  *) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
