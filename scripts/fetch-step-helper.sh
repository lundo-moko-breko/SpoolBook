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

# The helper's source as git sees it (a hash of the folder's content). Commits
# can't be compared: a squash merge makes a new one for the same source.
SRC=$(git rev-parse --verify --quiet HEAD:crates/spoolbook-step) || { echo "No crates/spoolbook-step in this checkout." >&2; exit 1; }

# The same hash at another commit; asks GitHub when this clone doesn't have it.
source_at() {
  git rev-parse --verify --quiet "$1:crates/spoolbook-step" \
    || gh api "repos/$REPO/contents/crates?ref=$1" -q '.[] | select(.name == "spoolbook-step") | .sha' 2>/dev/null || true
}

# A successful run of the workflow on a commit that has that same helper source.
RUN=""
for line in $(gh run list --repo "$REPO" --workflow "STEP helper" --status success --limit 40 --json databaseId,headSha -q '.[] | "\(.databaseId):\(.headSha)"'); do
  id=${line%%:*}; sha=${line#*:}
  if [ "$(source_at "$sha")" = "$SRC" ]; then
    RUN=$id; break
  fi
done
[ -n "$RUN" ] || { echo "No finished STEP helper build matches this checkout's crates/spoolbook-step ($SRC). Push it and let the workflow run, or run it by hand: gh workflow run 'STEP helper' --ref <branch>" >&2; exit 1; }

mkdir -p "$OUT"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
gh run download "$RUN" --repo "$REPO" --name "spoolbook-step-$TARGET" --dir "$TMP"
mv "$TMP/spoolbook-step-$TARGET$EXT" "$DEST"
chmod +x "$DEST"
"$DEST" --selftest "$TMP" >/dev/null || { echo "The downloaded converter failed its self-test." >&2; rm -f "$DEST"; exit 1; }
# A universal Tauri build compiles for each kind of Mac first, and wants a
# program for each as well as the universal one.
if [ "$TARGET" = universal-apple-darwin ]; then
  lipo "$DEST" -thin arm64 -output "$OUT/spoolbook-step-aarch64-apple-darwin"
  lipo "$DEST" -thin x86_64 -output "$OUT/spoolbook-step-x86_64-apple-darwin"
fi
echo "STEP converter ready: $DEST (from run $RUN)"
