# Core Lore: OrcaSlicer snapshot

Generated from OrcaSlicer's bundled profiles (`resources/profiles`), pinned to
**v2.5.3** (commit `40c05129f566f3aef354ef4f9a6b3761fc678365`).
OrcaSlicer is AGPL-3.0, like SpoolBook. See [CREDITS.md](../../../CREDITS.md).

- `reagents/<brand>/<id>.json`: one reagent per filament product. Orca often has
  many printer-specific versions of a product ("Bambu PLA Basic @BBL A1",
  "... @BBL X1C"). SpoolBook keeps the most generic one as the starting values
  and lists the printers that have tuned versions under `sources[].tuned_for`.
  The tuned versions themselves are used when casting presets into a slicer.
- `printers.json`: the printer catalog (458 models, 71 brands), with control
  routes merged in from `docs/research/data/printer-control.csv`.

**Don't edit these files by hand.** They're regenerated on each OrcaSlicer update:

```sh
git clone --depth 1 --branch v2.5.3 --filter=blob:none --sparse https://github.com/SoftFever/OrcaSlicer.git orca
git -C orca sparse-checkout set resources/profiles
cargo run -p spoolbook-cli --release -- import-orca orca/resources/profiles lore/core/orca \
  --ref v2.5.3 --commit "$(git -C orca rev-parse HEAD)" \
  --control docs/research/data/printer-control.csv
```

Corrections belong in a higher layer (Community or your own), which wins field by field.
