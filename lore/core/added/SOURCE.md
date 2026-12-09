# Added printers

Printers OrcaSlicer doesn't have yet, taken from other slicers' built-in
machine profiles. `printers.json` uses the same shape as
`../orca/printers.json`, plus `added_from` (slicer, file, commit, license) and
optionally `same_hardware_as`.

SpoolBook merges these into the printer catalog, and **Orca wins**: once Orca's
catalog has the same id, the added entry is left out. The weekly Orca refresh
lists those under "Now in Orca" so they can be deleted here.

| Printer | From | Notes |
|---|---|---|
| Creality SPARKX i8 | [Creality Print](https://github.com/CrealityOfficial/CrealityPrint) `resources/profiles/Creality/machine/SPARKX i8 0.4 nozzle.json` at `eda82ef` (AGPL-3.0) | Same frame, plates and 260 × 260 × 255 mm area as the SPARKX i7. Creality ships a 0.4 hardened steel nozzle profile only, so far. Picture from `SPARKX i8_cover.png`. |

## Printer traits and support interfaces

- `printer-traits.json`: facts the slicer profiles don't carry, by catalog id
  (works for Orca's printers too). `mixed_temps: false` means one print can't
  mix materials that need different nozzle temperatures (the SPARKX i8 keeps
  all four filaments in the heated channel). Unset means it can.
- `support-interfaces.json`: which material makes a clean support interface
  for which main material, with a level (draft, tested, proven) and source.
  SpoolBook's Print setup uses both to suggest the interface filament.
- `feeder-limits.json`: filaments a multi-material unit can't feed through its
  automatic path, per unit (Bambu AMS and AMS lite so far), from Bambu Lab's
  wiki: [filament guide](https://wiki.bambulab.com/en/general/filament-guide-material-table),
  [AMS lite FAQ](https://wiki.bambulab.com/en/ams-lite/manual/faq) and
  [TPU guide](https://wiki.bambulab.com/en/knowledge-sharing/tpu-printing-guide).
- Interface pairs cite Prusa's Knowledge Base
  ([combining materials](https://help.prusa3d.com/article/combining-materials-xl_498103),
  [PVA/BVOH](https://help.prusa3d.com/article/water-soluble-materials-pva-bvoh_162860),
  [HIPS](https://help.prusa3d.com/article/hips_167118)) and Lundo's own tests.
- Summaries are in our own words, facts only, with links. tinkeratlas.com is
  not used as a source (its terms forbid reuse).
