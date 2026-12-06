# Catalog import

Builds the **Catalog** Lore layer (`lore/catalog/`) from three open filament databases, all MIT licensed:

- [Open Filament Database](https://github.com/OpenFilamentCollective/open-filament-database) (Open Filament Collective, facilitated by SimplyPrint)
- [OpenPrintTag database](https://github.com/OpenPrintTag/openprinttag-database) (Prusa Research)
- [SpoolmanDB](https://github.com/Donkie/SpoolmanDB) (Donkie)

```sh
git clone --depth 1 https://github.com/OpenFilamentCollective/open-filament-database ../ofd
git clone --depth 1 https://github.com/OpenPrintTag/openprinttag-database ../openprinttag-database
git clone --depth 1 https://github.com/Donkie/SpoolmanDB ../SpoolmanDB
python3 tools/catalog/import_catalogs.py --ofd ../ofd --openprinttag ../openprinttag-database --spoolmandb ../SpoolmanDB
cargo run -p spoolbook-cli -- check-lore lore
```

Needs Python 3.9+ and PyYAML. Output is the same on every run for the same inputs. The output is regenerated from scratch each time, so never edit `lore/catalog/` by hand. When the data is wrong, fix it upstream, where everyone benefits, then import again. `lore/catalog/SOURCES.md` records the exact version of each database used and their license notices.

How lines are matched: a line SpoolBook already has (OrcaSlicer's Core or the Community drafts) gets the databases' colors, barcodes and spool weights, and only gains settings it has no value for. Colors merge by name across layers. Lines nobody else has become new `draft` reagents. Every color keeps its id in each database (`catalog`) so corrections can be sent back.

## Weekly refresh

`.github/workflows/catalog-refresh.yml` runs every Monday (or by hand from the Actions tab). It fetches the three databases, runs the import and the Lore check, then `report.py` compares the result with what's checked in. If anything changed and the safety checks pass, it opens (or updates) a pull request from the `catalog/refresh` branch with a report: lines added and gone, colors, barcodes, new brands, and the database versions used. Builds only ever use checked-in data.

A safety check fails when lines drop by more than 5%, barcodes by more than 2%, lines grow by more than 30%, barcodes found on more than one line jump by more than 50, duplicate-looking lines (same brand and matching key, not merged) grow by more than 10 groups, or a brand newly shows up under two spellings. Then the pull request is opened as a draft titled "needs a look" and the run fails, so GitHub emails the repo owner. Intentional big changes (like an importer fix) are made by hand in a normal pull request instead.

The repository needs **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests** turned on.
