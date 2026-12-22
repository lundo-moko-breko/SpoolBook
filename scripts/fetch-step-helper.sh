#!/usr/bin/env bash
# Puts SpoolBook's STEP converter where the Tauri build expects it:
#   app/src-tauri/binaries/spoolbook-step-<target triple>[.exe]
#
# It downloads the program the "STEP helper" workflow built for this commit's
# crates/spoolbook-step (any successful run on a commit whose helper source is
# the same), so a local build doesn't have to compile OpenCascade.
#
#   scripts/fetch-step-helper.sh [target-triple]   (default: this machine's)
#   e.g. scripts/fetch-step-helper.sh universal-apple-darwin
set -euo pipefail
cd "$(dirname "$0")/.."

TARGET="${1:-$(rustc -vV | sed -n 's/^host: //p')}"
OUT=app/src-tauri/binaries
EXT=""; [[ "$TARGET" == *windows* ]] && EXT=".exe"
DEST="$OUT/spoolbook-step-$TARGET$EXT"
REPO="${SPOOLBOOK_REPO:-lundo-moko-breko/SpoolBook}"

# The last commit that changed the helper's source: its build is the one we want.
SRC_COMMIT=$(git log -1 --format=%H -- crates/spoolbook-step)
[ -n "$SRC_COMMIT" ] || { echo "No crates/spoolbook-step in this checkout." >&2; exit 1; }

# A successful run of the workflow on a commit that has that same helper source.
RUN=""
for line in $(gh run list --repo "$REPO" --workflow "STEP helper" --status success --limit 40 --json databaseId,headSha -q '.[] | "\(.databaseId):\(.headSha)"'); do
  id=${line%%:*}; sha=${line#*:}
  if git cat-file -e "$sha^{commit}" 2>/dev/null && [ "$(git log -1 --format=%H "$sha" -- crates/spoolbook-step)" = "$SRC_COMMIT" ]; then
    RUN=$id; break
  fi
done
[ -n "$RUN" ] || { echo "No finished STEP helper build matches this checkout's crates/spoolbook-step ($SRC_COMMIT). Push it and let the workflow run, or run it by hand: gh workflow run 'STEP helper' --ref <branch>" >&2; exit 1; }

mkdir -p "$OUT"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
gh run download "$RUN" --repo "$REPO" --name "spoolbook-step-$TARGET" --dir "$TMP"
mv "$TMP/spoolbook-step-$TARGET$EXT" "$DEST"
chmod +x "$DEST"
"$DEST" --selftest "$TMP" >/dev/null || { echo "The downloaded converter failed its self-test." >&2; rm -f "$DEST"; exit 1; }
echo "STEP converter ready: $DEST (from run $RUN)"
