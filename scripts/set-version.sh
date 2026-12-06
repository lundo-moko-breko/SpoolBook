#!/bin/sh
# Sets SpoolBook's version everywhere it is written, or checks they all agree.
#
#   scripts/set-version.sh 0.2.0           # set it
#   scripts/set-version.sh --check 0.2.0   # fail if any file says otherwise
#   scripts/set-version.sh                 # show what each file says
set -eu
cd "$(dirname "$0")/.."
FILES="Cargo.toml app/src-tauri/tauri.conf.json app/package.json"

show() {
  printf 'Cargo.toml                       %s\n' "$(sed -n 's/^version = "\(.*\)"/\1/p' Cargo.toml | head -1)"
  printf 'app/src-tauri/tauri.conf.json    %s\n' "$(sed -n 's/^  "version": "\(.*\)",/\1/p' app/src-tauri/tauri.conf.json | head -1)"
  printf 'app/package.json                 %s\n' "$(sed -n 's/^  "version": "\(.*\)",/\1/p' app/package.json | head -1)"
}

if [ $# -eq 0 ]; then show; exit 0; fi

if [ "$1" = "--check" ]; then
  want="${2:?Give the version to check, like 0.1.0}"
  bad=$(show | awk -v v="$want" '$2 != v')
  if [ -n "$bad" ]; then
    echo "These files don't say $want:"; echo "$bad"
    echo "Run scripts/set-version.sh $want, commit, and tag again."
    exit 1
  fi
  echo "All files say $want."
  exit 0
fi

v="$1"
echo "$v" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$' || { echo "Not a version: $v (use like 0.2.0)"; exit 1; }
# The first 'version = ' line in the root Cargo.toml is [workspace.package].
awk -v v="$v" '!done && /^version = "/ { print "version = \"" v "\""; done=1; next } { print }' Cargo.toml > Cargo.toml.tmp && mv Cargo.toml.tmp Cargo.toml
for f in app/src-tauri/tauri.conf.json app/package.json; do
  awk -v v="$v" '!done && /^  "version": "/ { print "  \"version\": \"" v "\","; done=1; next } { print }' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
done
# Keep the lock files in step.
(cd app && npm install --package-lock-only --ignore-scripts --silent) || echo "Note: run 'npm install' in app/ to update package-lock.json"
cargo update -w -q 2>/dev/null || echo "Note: run 'cargo update -w' to update Cargo.lock"
show
echo "Now commit, then: git tag v$v && git push origin v$v"
