#!/bin/sh
# The key that signs SpoolBook's updates. It lives in this Mac's keychain, with a
# copy in the Passwords app, and never on GitHub. Lose both and nobody's
# SpoolBook can update itself again: they'd all have to download it by hand.
#
#   scripts/update-key.sh create    # make the key (once, ever) and print its public half
#   scripts/update-key.sh backup    # copy it into the Passwords app, and check the copy
#   scripts/update-key.sh restore   # put it back on a Mac from the Passwords app
#
# The key itself is never printed. macOS asks before anything reads it.
set -eu
SERVICE="SpoolBook update key"
cd "$(dirname "$0")/.."

stored() { security find-generic-password -s "$SERVICE" -w; }   # "<password> <key>"
exists() { security find-generic-password -s "$SERVICE" >/dev/null 2>&1; }

# Reads the pair from stdin, so it's never in a command line others can see.
# -T "" means no program may read it without asking first.
store() {
  IFS= read -r pair
  printf 'add-generic-password -a spoolbook -s "%s" -D "update signing key" -T "" -w "%s"\n' "$SERVICE" "$pair" | security -i >/dev/null
  exists || { echo "The keychain didn't take it. Unlock this Mac and try again."; exit 1; }
}

private_dir() {
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' INT TERM HUP
}

tauri() { (cd app && npx --no-install tauri "$@"); }

wait_enter() { printf '%s' "$1"; read -r _; }

# Reads the password, then the key, as you copy them from the Passwords app.
paste_pair() {
  wait_enter "In the Passwords app, copy the entry's password, then press Return here. "
  p=$(pbpaste | tr -d '[:space:]')
  wait_enter "Now select and copy all of the entry's notes, then press Return here. "
  k=$(pbpaste | tr -d '[:space:]')
  printf '' | pbcopy
}

case "${1:-}" in
  create)
    exists && { echo "There is already an update key in this keychain. Making another would cut off everyone who has SpoolBook."; exit 1; }
    private_dir
    pw=$(openssl rand -hex 24)
    tauri signer generate --ci -p "$pw" -w "$tmp/key" >/dev/null
    printf '%s %s\n' "$pw" "$(cat "$tmp/key")" | store
    echo "The update key is in the keychain. Its public half, for tauri.conf.json:"
    cat "$tmp/key.pub"; echo
    echo "Now run: scripts/update-key.sh backup"
    ;;
  backup)
    pair=$(stored) || { echo "No update key here, or macOS wasn't allowed to read it."; exit 1; }
    echo "In the Passwords app, click +, and name the entry: $SERVICE"
    printf '%s' "${pair%% *}" | pbcopy
    wait_enter "The password is copied. Paste it into the entry's Password field, then press Return here. "
    printf '%s' "${pair#* }" | pbcopy
    wait_enter "The key is copied. Paste it into the entry's Notes and save, then press Return here. "
    printf '' | pbcopy
    echo "Now to check the copy."
    paste_pair
    if [ "$p $k" = "$pair" ]; then echo "The backup is complete and matches."; else echo "The copy doesn't match. Run this again."; exit 1; fi
    ;;
  restore)
    exists && { echo "There is already an update key in this keychain."; exit 1; }
    private_dir
    paste_pair
    echo test > "$tmp/test"
    TAURI_SIGNING_PRIVATE_KEY="$k" TAURI_SIGNING_PRIVATE_KEY_PASSWORD="$p" tauri signer sign --app-version 0.0.0 "$tmp/test" >/dev/null || { echo "That password and key don't go together."; exit 1; }
    node scripts/update-manifest.mjs verify 0.0.0 "$tmp/test"
    printf '%s %s\n' "$p" "$k" | store
    echo "The update key is back in the keychain."
    ;;
  *) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
