#!/bin/sh
# Makes the key that signs SpoolBook's Linux package repositories and stores it
# as the LINUX_SIGNING_KEY secret on GitHub. Run it once, on the maintainer's
# computer. Needs gnupg and a signed-in gh (Mac: brew install gnupg gh).
#
# Everyone who added the repository trusts this one key, so a second key would
# break updates for all of them. Keep the backup file this writes.
set -eu
repo="${REPO:-lundo-moko-breko/SpoolBook}"
backup="${BACKUP:-$HOME/spoolbook-linux-signing-key.asc}"

for tool in gpg gh; do
  command -v "$tool" >/dev/null || { echo "$tool is not installed (Mac: brew install gnupg gh)."; exit 1; }
done
if [ -e "$backup" ]; then echo "$backup already exists. Not making a second key."; exit 1; fi
secrets=$(gh secret list --repo "$repo")
if echo "$secrets" | grep -q '^LINUX_SIGNING_KEY[[:space:]]'; then
  echo "$repo already has a LINUX_SIGNING_KEY. Not replacing it."; exit 1
fi

# A short path: gpg's agent socket has a length limit that macOS temp folders pass.
GNUPGHOME=$(mktemp -d /tmp/sbkey.XXXXXX)
export GNUPGHOME
trap 'gpgconf --kill gpg-agent 2>/dev/null || true; rm -rf "$GNUPGHOME"' EXIT

# RSA, because older dnf/rpm systems don't all read newer key types.
gpg --batch --quiet --passphrase '' --quick-generate-key "SpoolBook Linux packages" rsa4096 sign never
(umask 077 && gpg --batch --armor --export-secret-keys > "$backup")
gh secret set LINUX_SIGNING_KEY --repo "$repo" < "$backup"

echo
echo "Done. The key's fingerprint:"
gpg --batch --with-colons --fingerprint | awk -F: '/^fpr/ { print "  " $10; exit }'
echo "Backup: $backup"
echo "Move the backup into a password manager, then delete the file."
