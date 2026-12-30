# Contributing to SpoolBook

Thanks for your interest! SpoolBook is early and changes fast, so the most helpful things right now are:

- **Bug reports.** What you did, what you expected, what happened, and your OS and SpoolBook version. Screenshots help.
- **Printer and filament facts.** A label sticker or a maker's data sheet beats a guess. Please say where a value comes from.
- **Label stocks.** If a sheet prints off, share the measurements you used in **Labels › Page layouts** (or the stock's JSON).
- **Ideas.** Open an issue first for anything big, so we can talk about it before you spend time on it.

## Filament data

SpoolBook's catalog is built from open databases. Corrections to brand and color data are usually best made upstream, so everyone benefits:

- [Open Filament Database](https://github.com/OpenFilamentCollective/open-filament-database)
- [SpoolmanDB](https://github.com/Donkie/SpoolmanDB)
- [OpenPrintTag database](https://github.com/OpenPrintTag/openprinttag-database)

SpoolBook picks those changes up in its weekly catalog refresh. Please don't submit machine-generated data to any of them.

## Plug-ins

Made a plug-in, or a pack of filaments or Enchantments? [docs/PLUGINS.md](docs/PLUGINS.md) says how to make one, try it and submit it. A plug-in keeps its own open source license.

## Code

See [Building from source](README.md#building-from-source). Before opening a pull request:

```sh
cargo test --workspace --exclude spoolbook-app   # Rust
cd app && npx tsc --noEmit -p . && npm run build # UI
```

- Keep pull requests focused on one thing.
- Computer-side helpers must work on macOS, Windows and Linux.
- Features that talk to the network, use AI or touch printers are opt-in and off by default.
- Never commit credentials, printer access codes, IP addresses or personal data. Credentials belong in the OS keychain.
- Don't copy text or photos from shops or makers' sites. Facts only, with the source noted.
- Writing your own blank NFC tags is fine. Never forge, clone or unlock makers' signed tags.

By contributing, you agree that your contribution is licensed under the [AGPL-3.0](LICENSE), including its [app store exception](LICENSE-APP-STORES.md) for the phone apps.
