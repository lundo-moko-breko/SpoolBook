# Plug-ins

One folder for each plug-in in SpoolBook's list of checked plug-ins. The folder's name is the plug-in's `id`.

- **Making one:** [docs/PLUGINS.md](../docs/PLUGINS.md). The examples here are good to copy from: [print-webhook](print-webhook) talks to another program, [weekly-summary](weekly-summary) summarizes prints once a week, [low-filament-list](low-filament-list) lists spools below a chosen weight, and [print-finished-note](print-finished-note) logs a one-line note when each print ends.
- **Submitting one:** add a folder here and [open a pull request](../docs/PLUGINS.md#submit-it). Not used to Git? [Use the form](https://github.com/lundo-moko-breko/SpoolBook/issues/new?template=plug-in.yml).

Being here doesn't put a plug-in in the app yet. That happens when the maintainer signs the new list.

`withdrawn.json` names plug-ins that must stop running, and why. Everyone's SpoolBook turns them off within a few hours of being online: `[{ "id": "the-plug-in", "up_to": "1.2.0", "why": "What people will read." }]`. Leave `up_to` out for every version.
