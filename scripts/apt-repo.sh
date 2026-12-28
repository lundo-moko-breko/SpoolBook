#!/bin/sh
# Builds the signed index of SpoolBook's apt repository.
#
#   scripts/apt-repo.sh DEBS OUT
#
# DEBS holds the packages the way GitHub releases serve them, one folder per tag
# (DEBS/v0.5.0/SpoolBook_0.5.0_amd64.deb, DEBS/v0.5.0/SpoolBook_0.5.0_arm64.deb).
# OUT gets the files for the release
# named "apt". The signing key must be the only secret key in GnuPG's home.
# Needs apt-utils and gnupg. How it fits together: docs/RELEASING.md.
set -eu
debs="${1:?Give the folder with the packages}"
out="${2:?Give the folder for the index}"
mkdir -p "$out"
out=$(cd "$out" && pwd)
cd "$debs"

# Paths in the index are relative to https://spoolbook.net/linux/.
apt-ftparchive packages . | sed 's|^Filename: \./|Filename: |' > "$out/Packages"
grep -q '^Package: ' "$out/Packages" || { echo "No packages found in $debs"; exit 1; }
gzip -9nk -f "$out/Packages"

cd "$out"
rm -f InRelease spoolbook.asc spoolbook.sources
release=$(mktemp)
trap 'rm -f "$release"' EXIT
apt-ftparchive \
  -o APT::FTPArchive::Release::Origin=SpoolBook \
  -o APT::FTPArchive::Release::Label=SpoolBook \
  -o APT::FTPArchive::Release::Suite=stable \
  -o APT::FTPArchive::Release::Codename=apt/ \
  -o "APT::FTPArchive::Release::Architectures=amd64 arm64" \
  release . > "$release"
gpg --batch --yes --digest-algo SHA512 --clearsign -o InRelease "$release"
gpg --batch --yes --armor --export > spoolbook.asc

cat > spoolbook.sources <<'SOURCES'
Types: deb
URIs: https://spoolbook.net/linux/
Suites: apt/
Architectures: amd64 arm64
Signed-By: /etc/apt/keyrings/spoolbook.asc
SOURCES
