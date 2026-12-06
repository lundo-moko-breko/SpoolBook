# SpoolBook Familiar

A small helper that runs in the background on a computer near the printers and
reports to the Hub (spec, "Familiars: helpers near the printers"). It pairs with
the Hub using the same one-time link a phone uses, and can only report: the Hub
refuses every other command from a Familiar.

- `crates/spoolbook-familiar`: the helper (Rust; macOS, Windows, Linux/Pi).
  `spoolbook-familiar pair <link>`, `install` (start at login), `status`, `once`, `run`.
  Its token is kept in the keychain (Linux without a keychain: a private file).
  The Hub's certificate is pinned at pairing and checked against the `ca=`
  fingerprint in the link.
- `familiar/mac`: **SpoolBook Home**, a tiny Mac Catalyst app (no Dock icon)
  that reads temperature and humidity from Apple Home, because only a Catalyst
  app may use HomeKit on a Mac. It writes `apple-home.json` to the Familiar's
  folder every minute; the helper sends it on. Read only.

Abilities so far: Apple Home (Mac). Next: Bluetooth hygrometers (all systems),
USB scale, NFC reader (read only), slicer hand-off folders.

## Try it on a Mac

    scripts/familiar-mac.sh     # builds both, installs, opens SpoolBook Home

Allow Home access when asked. Then, on the Hub computer, open Settings, Devices,
Pair a phone, tablet or Familiar, copy the link, and:

    ~/Library/Application\ Support/SpoolBook\ Familiar/bin/spoolbook-familiar pair '<link>'
    ~/Library/Application\ Support/SpoolBook\ Familiar/bin/spoolbook-familiar install

In SpoolBook, Settings, Devices lists the Familiar; link its sensors to locations under Settings, Sensors.

**Signing.** HomeKit needs a provisioning profile, so SpoolBook Home is signed
for development with the team in `project.yml`. Whether Apple allows HomeKit in
a Developer ID (outside the App Store) build is still to be checked; if not, the
Home reader ships through the Mac App Store or TestFlight.
