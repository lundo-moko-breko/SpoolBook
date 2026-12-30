# Making plug-ins

A plug-in adds something to SpoolBook: a connection to another program, a sensor, a reminder, or a pack of filaments or Enchantments. It's a folder with a few files. You need a text editor and a little JavaScript, and no JavaScript at all for filaments and Enchantments.

**Only want to share your Enchantments?** SpoolBook makes the files for you: **Print setup › Enchantments › Share…**

Copy one of these to start: [print-webhook](../plugins/print-webhook), [weekly-summary](../plugins/weekly-summary), [low-filament-list](../plugins/low-filament-list) or [print-finished-note](../plugins/print-finished-note).

## The files

| File | |
| --- | --- |
| `plugin.json` | What it is, its settings, and everything it may ask for |
| `main.js` | The code. Left out in a pack of filaments or Enchantments |
| `README.md` | What people read before they install it |
| `LICENSE` | An open source license |
| `icon.svg` or `icon.png` | Optional |
| `reagents/<id>.json` | Optional: filaments |
| `enchantments/<id>.json` | Optional: Enchantments |

Nothing else can be in it. Together they can be 2 MB, and `main.js` 512 KB.

## plugin.json

```json
{
  "api": 1,
  "id": "print-webhook",
  "name": "Print webhook",
  "version": "1.0.0",
  "summary": "Tells another program when a print ends.",
  "author": { "name": "Lundo", "url": "https://example.com" },
  "license": "MIT",
  "access": [{ "read": "prints", "why": "To know when a print ends." }],
  "network": [{ "setting": "address", "why": "This is where the message goes." }],
  "events": ["print.ended"],
  "every_minutes": 60,
  "actions": [{ "id": "test", "label": "Send a test" }],
  "settings": [{ "key": "address", "label": "Address", "type": "url", "required": true }]
}
```

- `id`: lowercase letters, digits and dashes. It never changes.
- `name`: what people see. It can't have "SpoolBook" in it.
- `access`: the data it reads or changes, below. `why` is shown to people before they install it.
- `network`: where it may connect. `"host": "api.example.com"` is a fixed website, over HTTPS. `"setting": "address"` is the address a person types in that `url` setting, which can be on their own network.
- `events`: `print.ended` (needs to read `prints`) and `spool.changed` (needs to read `spools`).
- `every_minutes`: 1 to 1440, for `onTimer`.
- `actions`: up to 5 buttons.
- `settings`: SpoolBook draws the form. `type` is `text`, `password`, `number`, `switch`, `choice` or `url`. Also `help`, `placeholder`, `default`, `required`, `min` and `max` for numbers, and `choices` (`[{ "value": "a", "label": "A" }]`). Two more keep a long form tidy, and both can be left out:
  - `group`: settings with the same one, like `"group": "Low spools"`, stand together under that heading. Those without come first.
  - `tab`: `"tab": "Messages"` puts a setting on that tab. Up to 6 tabs, in the order you write them. If one setting has a tab, all need one. A group stays inside its tab.
- Passwords are kept in the computer's keychain. After installing from a file over a plug-in that's there, they have to be typed again.

## main.js

Export the functions you need. SpoolBook calls them one at a time:

| | |
| --- | --- |
| `onStart()` | It was installed or turned on, its settings changed, or SpoolBook started |
| `onTimer()` | Every `every_minutes` |
| `onEvent(name, data)` | Something in `events` happened |
| `onAction(id)` | A button was pressed. The text you return is shown |

Everything else is in `spoolbook`:

```js
spoolbook.settings.address            // what the person filled in
spoolbook.read("spools")                                          // omit options when not needed
spoolbook.read("prints", { since: "2026-12-01T00:00:00Z" })
spoolbook.write("notices", { key: "low", title: "Black PETG is low" })  // level defaults to "info"
spoolbook.fetch(url, { method: "POST", headers: {}, body: "" })   // { status, headers, body }
spoolbook.memory.set({ last: 5 })     // kept until next time, 256 KB
spoolbook.memory.get()                // null the first time
spoolbook.log("Sent")                 // shows in its box; console.log does the same
```

These answer directly, so there's nothing to `await`. They throw an `Error` when something isn't allowed or doesn't work. An error you don't catch shows in the plug-in's box, so throw one with words that help.

It's plain modern JavaScript. There are no imports, packages, files, timers or `window`, and times are in UTC. A job has 2 minutes, and 15 seconds between two calls to `spoolbook`. Use 64 MB of memory at most, and 120 calls of each kind a minute: 400 together, and 30 of them `write`. `fetch` doesn't follow redirects and takes answers up to 4 MB.

Don't count on which computer it runs on. Today that's the Hub's; later, people will be able to choose another one. Keep what must last in `memory`.

## The data

The same shapes will be used for SpoolBook's API. Fields that aren't known are left out. New fields can appear.

**Read** (`"access": [{ "read": "spools", … }]`), always a list:

| | Fields |
| --- | --- |
| `spools` | `id` `filament` (ID; read `filaments` for display names) `color` `hex` `weight_g` `spool_weight_g` `remaining_g` (may be omitted when unknown) `added` `opened` `dried` `used_up` `location` (`printer` `feed` `slot` or `place` IDs) |
| `filaments` | Those you own: `id` `brand` `name` `family` `material` `diameter` `density` `nozzle_temp` `bed_temp` `chamber_temp` `drying` |
| `printers` | `id` `name` `brand` `model`, and now: `online` `state` `progress` `layer` `layers` `elapsed_s` `remaining_s` `temps` |
| `prints` | The newest 500, or those after `{ since }`: `id` `printer` (ID; read `printers` for its name) `file` (no separate model name) `status` `verdict` `start` `end` (no duration field; compute from `start` and `end`) `used_g` |
| `sensors` | Readings of the last `{ days }` (1 to 31): `sensor` `at` `temperature_c` `humidity_pct` |
| `places` | `id` `name` `kind` `slots` `storage` `humidity_pct` |

Prices, notes, clients, addresses and codes are never handed out.

**Write** (`"access": [{ "write": "notices", … }]`):

| | |
| --- | --- |
| `spools.weight` | `{ spool, remaining_g }`: filament left, without the spool itself |
| `sensors.readings` | `[{ sensor, name, temperature_c, humidity_pct }]`: your own sensors. People link them to a place under Sensors |
| `notices` | `{ key, title, text, level }`: a message. `title` is one line of up to 100 characters, `text` up to 500: longer ones are refused. `level` is `info` (when left out) or `warning`. The same `key` replaces the last one. 20 at a time, and 30 an hour |

## Filaments

Put each filament in `reagents/<id>.json`, in the same form as [SpoolBook's own](../lore/core). Its `id` starts with your plug-in's id and a dash. It needs `brand`, `name`, `family`, and `sources` that say where the values come from. Use facts from the maker's data sheet; don't copy text or pictures.

A pack only adds filaments. One whose `id` SpoolBook or the person already has is refused by the check, and skipped by the app. Every value must be a number a printer could use: `flow_ratio` 0.5 to 1.5, `fan` 0 to 100, and temperatures that fit the material. `variant_of`, barcodes and store numbers aren't allowed. Each source needs a `kind` (like `data_sheet`) and a `name`, and its `url` must be an https link.

If a filament belongs in every SpoolBook, an open filament database is a better home: see [CONTRIBUTING.md](../CONTRIBUTING.md#filament-data).

## Enchantments

An Enchantment is a goal and the few slicer settings that reach it. Put each in `enchantments/<id>.json`:

```json
{
  "id": "smooth-minis-top",
  "name": "Smooth mini tops",
  "about": "Irons only the top, slowly, for small figures.",
  "values": { "ironing_type": "top", "ironing_flow": "12%", "outer_wall_speed": "*0.7" },
  "materials": { "PETG": { "ironing_flow": "8%" } }
}
```

- The `id` starts with your plug-in's id and a dash.
- A value is a number, a percentage, a choice in the slicer's own words, or `*0.7` for 70% of the printer's own value.
- `materials` changes values for one material, and `slicers` for one slicer (`null` leaves a setting out there).
- Only settings that shape a print can be shared: the ones SpoolBook has plain words for, listed in [enchantment.rs](../crates/spoolbook-plugins/src/enchantment.rs). Settings that hold G-code or start programs are refused.

They show up under **Shared by others** for everyone who uses that library, phones included. Someone who changes one gets a copy of their own.

## Try it

With [Rust](https://rustup.rs) and this repository:

```sh
cargo run -p spoolbook-cli -- plugin check my-plugin   # says everything that's wrong
cargo run -p spoolbook-cli -- plugin pack my-plugin    # makes my-plugin-1.0.0.sbplugin
```

`plugin check` validates `plugin.json`, required permissions for `events`, folder contents, file sizes, and banned names (such as "SpoolBook" in `name`). It never runs `main.js`, so runtime issues like undeclared `spoolbook.fetch(...)` hosts or endless loops are caught by SpoolBook when the plug-in runs, not by the checker.

Without them, zip the files themselves (not their folder) and change `.zip` to `.sbplugin`.

Then in SpoolBook: **Hub Settings › Plug-ins › Install from a file**. Or double-click the file, once SpoolBook is installed.

## Submit it

1. Add your folder to `plugins/`, named after its `id`.
2. Open a pull request with [this checklist](https://github.com/lundo-moko-breko/SpoolBook/compare?expand=1&template=plug-in.md).
3. A check on GitHub reads it and says what to fix. It never runs your code.
4. The maintainer reads the code, tries it and merges it.
5. It shows up in everyone's **Add plug-ins** when the next list is published. For plug-ins with code, that waits until [the system shuts them in](#how-it-is-kept-safe).

For an update, raise `version` and do the same. Not used to Git? [Use the form](https://github.com/lundo-moko-breko/SpoolBook/issues/new?template=plug-in.yml).

It won't be accepted if its code can't be read, if it asks for more than it needs, if it sends data somewhere people wouldn't expect, or if it gets around a maker's locks or signed tags.

## How it is kept safe

- **It runs apart.** Each plug-in's code runs in a program of its own, inside a JavaScript engine that gives it no way to files, the network, passwords or your library. The only password it gets is one you type into its own settings. A plug-in that hangs or uses too much is stopped, and SpoolBook carries on.
- **SpoolBook is the only way out.** The code can only ask, and SpoolBook answers what `plugin.json` names and you allowed. Each line can be switched off, and its box shows when it was last used.
- **Data is checked both ways.** Only the fields above go out. What comes in must fit exactly, or nothing is saved.
- **Connections are made by SpoolBook,** only to the places listed. A website's name that leads into your home network is refused.
- **The list is signed** with the same key as SpoolBook's updates, on the maintainer's Mac. Neither a pull request nor someone who gets into the GitHub account can add to it. SpoolBook checks each download against it.
- **A bad one can be called back.** When you have plug-ins, SpoolBook gets the list every 6 hours, and before it installs a file. It turns off a withdrawn one and shows the reason.

What this can't do yet: the JavaScript engine is the only wall around the code. The operating system doesn't shut that program in, so it runs with the same rights as SpoolBook. Someone who finds a hole in the engine could get to what SpoolBook can get to, perhaps its passwords too. Until the system shuts it in as well ([planned](SPEC.md#6h-plug-ins-and-the-data-interface-lundo-2026-12-28)), the list holds only plug-ins made by SpoolBook's maintainer. You can submit yours now; it's listed once that is done.

What it can't do at all: a plug-in you allow to read your prints *and* connect to a website can send those prints there. That's why it asks first, why each submission is read by a person, and why a file from elsewhere comes with a warning.

## For the maintainer

- **Don't list other people's plug-ins until the system shuts the engine in** (SPEC §6h, Next). `plugin list` leaves them out and says so. Packs of filaments or Enchantments have no code, so they can go in.
- Read all of `main.js` and `plugin.json`. The check's summary on the pull request shows what it asks for, what's new, and code that looks hidden. The summary also says when a pull request touches anything outside `plugins/<id>/`. Look at the files yourself too: a pull request can change the check.
- After merging, on the Mac with the update key: `DRY_RUN=1 scripts/publish-plugins.sh` to look, then `scripts/publish-plugins.sh`.
- To call one back: add it to `plugins/withdrawn.json`, merge, publish. If it's bad, take its folder away too.
