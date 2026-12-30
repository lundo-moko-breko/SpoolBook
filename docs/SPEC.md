# SpoolBook spec: data model and architecture

Status: **draft for review** (step 1). Research behind it is in [research/slicers.md](research/slicers.md).

## 1. Goals and non-goals

**Goals**
- One personal library of filaments, printers, gear and calibration that syncs between computers through the user's own cloud drive.
- Generate a **matched pair** of presets (filament + process) for any printer + filament + nozzle + plate + goals, and write it into any Orca-family slicer.
- Read presets back from slicers, so tuning done in a slicer can come home to the library.
- Catch mistakes before they cost a print: the Lore checks every result against what the printer, filament and slicer can really do.
- Share anything as a scroll.

**Non-goals for now**
- No server required. Everything works from local or synced files; the Sanctum server (§7) is optional.
- No G-code generation. Slicers do the slicing.

## 1a. Names in the app

The spell theme is SpoolBook's personality, but it must never get in the way of finding things. The rule (agreed 2026-12-01):

- **Plain words** for anything people need to find their way around: filaments, printers, Lore, Library, Settings, sync, import and export, presets.
- **Spell names** for SpoolBook's own features, which have no common name anyway. The first time one appears on a screen, it gets a short plain subtitle.
- **Flavor** in the small places: empty states, tooltips, success messages ("Cast to OrcaSlicer"), the about screen and the spool art.
- Code and data files keep the theme names (reagent, companion). Users never see them.
- Every user-facing name lives in one terms table, so screens stay consistent.

**Immersive names (planned preference):** an opt-in setting that switches the plain words to their spell names too (Reagents, Companions, Arcanum…), for people who want the full theme. The default stays plain. In immersive mode the plain word stays in a tooltip, so help docs and screenshots still make sense. The setting only changes labels: file names, exports, error details and preset names written into slicers stay the same either way.

| Spell name | Plain meaning | Shown by default as |
|---|---|---|
| Reagent | Filament product | Filament |
| Companion | One of your printers | Printer |
| Stash / Pack | What you own / what a printer carries | My filaments, loaded spools |
| Gear, Armory | Nozzles, plates, mods / catalog of them | Equipment |
| Arcanum | The library folder | Library |
| Lore | Shared knowledge, with draft / tested / proven levels | Lore |
| Attunement | Your calibration for a printer + filament + nozzle | Attunement |
| Enchantment | A print goal (strong, fast, pretty…) | Enchantment |
| Spell, Cast, Pull | Generated preset, writing it to a slicer, reading changes back | Cast, Pull |
| Scroll | Share bundle | Scroll |
| Vault, Artifact, Imbue, Transmogrify | Model versions, a model, a per-printer setup, converting one to another printer | Vault, Transmogrify |
| Seal | Checkout lock | Seal |
| Guild, Wizard, Archmage | Team, user, admin | Guild |
| Runes | NFC tags | Runes |
| Scrying | Live printer data and cameras | Scrying |
| Sanctum | Optional server | Sanctum |
| Incantations, Scriptorium | Sliced files and G-code tools | Incantations |

### Themes and appearance

**Now (per computer, not synced):** Settings has Light, Dark or Match my computer, and color themes: Arcane (the default violet and parchment), Fire Mage (reds and warm ash), Water Summoner (deep blues and sea glass), Necromancer (always dark, ghoulish green) and Holy Cleric (always light, gold and a soft glow). The sidebar sections fold away with an arrow (open by default, remembered), items can be hidden in Settings, and each item has a small spellbook-style SVG icon. Settings and Library and sync sit at the bottom of the sidebar, above the library status line.

**Later:**
- **Spellbook mode:** the immersive names above, plus themed artwork (page banners, empty-state illustrations), and effects such as light beams for Holy Cleric or embers for Fire Mage. Effects respect "reduce motion" and never cover controls or slow the app. Off by default.
- **More themes**, made with the same tokens.
- **Themes in the library:** a theme is a small bundle (`themes/<id>/theme.json` with color tokens for light and dark, optional icons, fonts and artwork, plus a credit and license). Saving one to the library shares it with every computer and guild member using it. A theme store later, alongside Scrolls, for sharing with others.
- **Plug-in themes:** tokens, an icon set (SVG only, no scripts), fonts and art. Themes can't run code. Anything not supplied falls back to the built-in theme, and contrast is checked before a theme is applied.
- **Artwork tools:** Lundo has Meshy.ai, which suits theme artwork, illustrations and 3D models (for example a webcam scanner stand). Small UI icons stay hand-made SVG so they stay sharp and recolor with the theme. Check each tool's license before shipping generated art, and credit it.

## 2. Architecture

```
┌──────────────────────────── SpoolBook (Tauri 2) ────────────────────────────┐
│  UI (TypeScript + React, in the OS web view)                                │
│    Library · Companions · Attunement · Enchant & Cast · Scrolls · Lore        │
│                          │  Tauri commands                                   │
│  spoolbook-core (Rust library, also usable from a CLI and tests)            │
│    store      read/write library folder, conflict detection, backups        │
│    orca       parse, resolve inheritance, flatten, write presets + .info    │
│    prusa      INI writer (later)                                            │
│    slicers    find installed slicers, config roots, account folders         │
│    engine     layer resolution, enchantment rules, Lore validation          │
│    scrolls    pack / unpack share bundles                                   │
│    vault      artifacts, revisions, branches, imbued .3mf (step 5)           │
│    scrying    printer adapters (step 6)                                      │
└──────────────────────────────────────────────────────────────────────────────┘
        │ library folder (iCloud / OneDrive / Google Drive / local)
        │ slicer config folders (read system + user presets, write user presets)
```

- **Tauri 2** uses the OS web view (WebView2 on Windows, WKWebView on macOS), so the app stays small with low memory use.
- All logic lives in **`spoolbook-core`**, a plain Rust crate. That keeps it unit-testable on Linux CI without a UI, and allows a `spoolbook` CLI later.
- UI framework: React (decided 2026-12-01, for easier outside contributions once the project is public).

## 3. The library folder

The user picks a folder. If it's inside iCloud Drive, OneDrive or Google Drive, sync comes for free. **One file per record** keeps cloud conflicts small and readable.

```
SpoolBook Library/
├── library.json                     schema version, library id, settings
├── reagents/
│   ├── jayo/jayo-petg.json
│   ├── inland/inland-pla-plus.json
│   └── ...
├── companions/
│   ├── a1-combo.json
│   ├── sparkx-i8.json
│   └── kobra-s1-max.json
├── attunements/
│   └── a1-combo/jayo-petg/0.4.json  one file per companion + reagent + nozzle
├── enchantments/
│   ├── builtin/                     shipped with the app, read-only, updated with it
│   └── custom/                      yours, or imported from scrolls
├── vault/                           artifacts, revisions, branches, model blobs
├── stash/
│   ├── filaments/<reagent-id>.json  filaments you own and their colors
│   ├── spools/<spool-id>.json       each physical spool: color, weight left, dates, where it is
│   ├── places/<place-id>.json       your storage places: racks, dry boxes, dryers, humidity bins
│   └── items/                       owned nozzles, plates, hotends, mods (Stash or equipped)
├── settings/stash.json              library-wide choices, e.g. "inventory": "colors"
├── parties.json                     location / group tags for companions
└── scrolls/
    ├── inbox/                       drop scrolls here to import
    └── outbox/
```

Local-only, **not** in the synced folder:

```
<app data>/SpoolBook/
├── cache/slicer-profiles/           resolved system profiles from installed slicers
├── backups/<slicer>/<timestamp>/    copy of a slicer's user folder before every cast
└── device.json                      this computer's id and the slicers found on it
```

### Record conventions

- Every record has `id` (stable slug), `schema` (integer), `updated_at` (ISO time) and `updated_by` (device id).
- Unknown fields are kept when re-saving, so a newer app version on another computer doesn't lose data.
- **Conflict detection:** cloud drives create files like `jayo-petg (1).json` or `jayo-petg-conflicted copy.json`. SpoolBook spots these, shows both versions side by side, and lets the user pick.

## 3a. Guilds: several wizards sharing one Arcanum

A **Guild** is a group of people (**Wizards**) sharing one library, the **Arcanum**, through a shared cloud folder, for example a small business with five people and a print farm. There is still no server. The design goal is that **no one's work is ever overwritten or corrupted**, even when two people edit at the same time or a laptop syncs a day late.

### Wizards

- `guild/wizards/<wizard-id>.json`: name, color, role. Each SpoolBook install signs in as one wizard on that device.
- Every change is stamped with the wizard and device, so history shows who did what.

### Writes never collide: per-wizard journals

Cloud drives corrupt or duplicate files when two computers write the same file. So in a guild, **each wizard only ever writes to their own folder**:

```
guild/
├── wizards/
├── journal/
│   ├── merlin/2026-12-01T01-52-10Z_reagent_jayo-petg.json
│   └── morgana/2026-12-01T01-53-44Z_companion_sparky.json
├── seals/                  checkout locks (below)
└── snapshots/              periodic compacted state, written by one elected device
```

- A journal entry is one change: which record, which fields, old and new values, a timestamp (hybrid logical clock), and an optional note.
- Every SpoolBook reads all journals and replays them to build the current state. Changes to **different fields** of the same record combine cleanly.
- If two wizards changed **the same field** without seeing each other's change, both values are kept and SpoolBook shows a **conflict** for someone to resolve. Nothing is silently lost.
- Vault revisions are already immutable, and two wizards saving on the same branch at once simply creates two child revisions, shown as a fork to name or tidy up.
- Journals are compacted into snapshots from time to time, so startup stays fast.

### Checkout: Seals

For work that shouldn't overlap (re-tuning a companion, editing an artifact branch, reorganizing the Lore), a wizard can **place a seal** (check out):

- `guild/seals/<record>.json` says who holds it, on which device, since when, and when it expires (default 8 hours, renewable).
- Others see "Sealed by Morgana since 2:10 PM." Their copy is read-only, with options to **ask for release**, **work on a branch** (artifacts), or **break the seal** (logged, and the holder is notified next time they open SpoolBook).
- Seals are **advisory**. Cloud sync can lag, so two people could briefly both think they hold a seal. The journal design above still guarantees no data loss in that case. The seal just makes overlaps rare.

### Roles

| Role | Can |
|---|---|
| **Archmage** | everything, including managing wizards and breaking any seal |
| **Wizard** | edit the library and Vault, cast, imbue, place seals |
| **Apprentice** | browse, imbue and print, record attunement suggestions for a wizard to accept |

Without a server, roles are enforced by the app, not by cryptography. Someone with direct file access could bypass them. Real protection comes from the cloud drive's own sharing permissions (e.g. share the folder read-only with apprentices). A future web backend could add real accounts.

### Solo use

A single user doesn't see any of this. The library behaves as one wizard's guild, with journals and seals off unless a second wizard joins.

## 3b. Storage backends

All storage goes through one interface in `spoolbook-core` (`Store`: list, read, write-if-unchanged, append journal, put/get blob). That way the same app works on any of these without rewriting features:

| Backend | How | Good for |
|---|---|---|
| **Local / synced folder** | Plain files; iCloud Drive, OneDrive, Google Drive or Dropbox sync them | Solo users, small guilds (default) |
| **S3-compatible object storage** | AWS S3, Backblaze B2, Cloudflare R2, Wasabi, MinIO | Cheap, reliable storage you control, large Vaults |
| **WebDAV** | Nextcloud, ownCloud, many NAS boxes | Self-hosters without a full server |
| **Cloud drive APIs** | Google Drive, OneDrive, Dropbox via their APIs (no desktop sync client needed) | Computers or phones without the sync client |
| **Sanctum server** | SpoolBook's own server (§7) | Teams that need real accounts, permissions and live sync |

**Spoolman as the spool backend (planned).** For people who already run Spoolman (often alongside Klipper and Moonraker), SpoolBook can use it as the home for spools, filaments, vendors and locations instead of keeping its own copies: SpoolBook reads and writes them through Spoolman's API, and keeps only what Spoolman has no place for (labels, feeds and slots, the Journal, Lore, calibration) in the library, linked by Spoolman's ids. Fields SpoolBook adds to a spool or filament go into Spoolman's `extra` fields, so nothing is lost and Spoolman's own tools still work. Both directions stay live: weights Moonraker reports to Spoolman show up in SpoolBook, and spools added in SpoolBook show up in Spoolman. SpoolBook's own data always stays in SpoolBook's library structure; only the parts Spoolman covers are handed to it.

- **Switching on Spoolman:** SpoolBook sends your current filaments, spools, locations and prices into Spoolman, records the Spoolman id on each, shows what it will create before it writes, and from then on Spoolman is the home for those parts.
- **Switching off Spoolman:** SpoolBook pulls the current state back (weights, prices, new spools, anything added in Spoolman) into its own records and carries on without it. Spoolman's data is left as it was.
- Both moves show a preview first ("42 spools, 18 filaments, 3 couldn't be matched") and keep a snapshot of the library's side, so a move can be undone.
- Both are separate from the one-off Spoolman file import and export (§6a).

The guild journal format (§3a) is the same on every backend, so a library can **migrate** from a synced folder to S3 or a Sanctum server without losing history.

## 4. Records

Values below are examples. Temperatures are in °C, speeds in mm/s, volumetric flow in mm³/s.

### 4.1 Reagent (filament product)

```json
{
  "id": "jayo-petg",
  "schema": 1,
  "brand": "JAYO",
  "name": "PETG",
  "family": "PETG",
  "traits": ["standard"],
  "colors": [{ "name": "Black", "hex": "#111111" }],
  "diameter": 1.75,
  "density": 1.27,
  "nozzle_temp": { "min": 240, "max": 260, "recommended": 245 },
  "bed_temp":   { "textured_pei": 70, "smooth_pei": 70, "cool_plate": null, "engineering": 70 },
  "max_volumetric_speed": 12,
  "flow_ratio": 0.98,
  "fan": { "min": 30, "max": 60, "overhang": 100 },
  "drying": { "temp": 65, "hours": 6 },
  "needs_enclosure": false,
  "abrasive": false,
  "support_role": null,
  "sources": [
    { "kind": "orca", "filament_id": "OF63bToB", "preset": "JAYO PETG @base" },
    { "kind": "datasheet", "url": "https://...", "retrieved": "2026-11-30" }
  ],
  "notes": ""
}
```

- `family` is one of the Lore's material families (PLA, PETG, ABS, ASA, PA, TPU, PC, PVA, HIPS...). Anything not set falls back to the family defaults.
- `traits` refine behavior: `silk`, `matte`, `high_speed`, `translucent`, `glow`, `multicolor`, `speckle`, `cf`, `gf`, `plus`, `95a`...
- `support_role` marks support materials: `{ "for_families": ["PLA"], "interface_only": true, "breakaway": true }`. Creality Hyper-Support for PLA would use this.
- **Accurate colors:** each color records where its hex came from (`hex_source`: `manufacturer`, `community`, `measured`, `user` or `estimated`) and links to its entries in the community databases (`catalog`, see Barcodes and the filament catalog). Makers often list color names but rarely hex values, so SpoolBook gathers them, best first: the maker's own published values, the community databases (Open Filament Database, OpenPrintTag, SpoolmanDB), community measurements (a colorimeter or a photo against a reference card, plus HueForge transmission distance where known), and last, a guess from the product photo or name, marked `estimated`. When you add a filament, its brand's listed colors come first, and you can still add your own.
- A color variant is just another entry in `colors`. Make a separate reagent only when the print settings differ.

### 4.2 Companion (printer)

Numbers below come from Orca's SPARKX i7 profile. The i8's real limits are still to be confirmed.

```json
{
  "id": "sparkx-i8",
  "schema": 1,
  "nickname": "Sparky",
  "model": "Creality SPARKX i8",
  "slicers": [
    { "slicer": "creality_print", "machine_preset": "Creality SPARKX i8 0.4 nozzle" },
    { "slicer": "orcaslicer",     "machine_preset": "Creality SPARKX i7 0.4 nozzle", "note": "closest until i8 profile exists" }
  ],
  "build_volume": { "x": 260, "y": 260, "z": 255 },
  "max_nozzle_temp": 300,
  "max_bed_temp": 100,
  "enclosure": "none",
  "chamber_heater": false,
  "extruder": "direct",
  "limits": { "max_speed": 500, "max_accel": 10000, "max_flow": 32 },
  "nozzles": ["0.4-hardened", "0.6-hardened"],
  "plates": ["textured_pei"],
  "multi_material": {
    "kind": "shared_heated_channel",
    "slots": 4,
    "same_temp_required": true,
    "tpu_in_unit": false,
    "purge": "small",
    "prime_tower_recommended": true
  },
  "scrying": { "kind": "moonraker", "host": null }
}
```

`multi_material.kind` drives most of the Lore's multi-material rules:

| kind | Examples | What it implies |
|---|---|---|
| `none` | single spool | one filament per print |
| `single_nozzle_unit` | Bambu AMS / AMS Lite, Anycubic ACE, Creality CFS | any materials, big purges, prime tower or purge-to-infill |
| `shared_heated_channel` | Creality QuarTeks (SPARKX i8) | all loaded materials must share a temperature window, small purges, tower still recommended |
| `multi_nozzle` | dual-nozzle printers | different temps fine, minimal purge, ooze shield |
| `toolchanger` | Snapmaker U1, Prusa XL | near-zero purge, independent temps |

### 4.2a Printer catalog (picker for new companions)

Built from the bundled OrcaSlicer profiles: **458 printer models from 71 brands** at the time of writing (e.g. Creality 57, Anycubic 22, Prusa 20, Snapmaker 19, Elegoo 18, Bambu 14, Qidi / Flashforge / Sovol 13 each, Voron 8).

From Orca's vendor index, model files (`machine/<Model>.json`) and per-nozzle machine presets, each catalog entry gets:

- brand, model name, `model_id`, family, and the **cover image** (`<Model>_cover.png`) and bed model / texture
- supported nozzle diameters, and the default plate type
- build volume (`printable_area`, `printable_height`), plus bed exclusion areas
- speed and acceleration limits (`machine_max_speed_*`, `machine_max_acceleration_*`)
- nozzle type, G-code flavor (Klipper / Marlin / Bambu), host type
- default filaments (`default_materials`) and default print profile, so a new companion starts with working presets

Each catalog entry also carries:

- `control`: the ways SpoolBook can connect to it, each with a tier (official, published, experimental), what it can do (status, slots, camera, upload, start, set slots), and what it requires (e.g. "LAN Mode, disables cloud"). Experimental routes are offered as opt-in options. See [research/printer-control.md](research/printer-control.md) for every Orca model.
- `support`: manufacturer links (wiki, manual, support, firmware, community), brand-level by default with model pages overriding.

Orca doesn't record these, so the Lore adds them, starting with popular models and Lundo's printers: enclosure, chamber heater, max nozzle and bed temperature, multi-material kind and slot count, TPU-in-unit support, and hotend max flow.

**Add a companion** flow: search or browse by brand (with pictures), pick a model, pick nozzles and plates, add a nickname. A model that isn't in the catalog yet (e.g. SPARKX i8) starts from the closest one (SPARKX i7) and is edited from there.

### 4.2b Equipment, Stash, Pack and Parties

A companion is **one physical printer** with its own nickname. Five A1s are five companions that share one catalog model.

**Equipment slots** (what is on the printer right now):

```json
"equipped": {
  "nozzle": "item:nozzle-0.4-hardened-1",
  "plate": "item:plate-textured-pei-2",
  "hotend": null,
  "mods": ["item:enclosure-kit-1"]
}
```

- Changing equipment changes what gets cast: equipping a 0.6 nozzle switches that companion to 0.6 presets and attunements.
- **Mods** can override capabilities (e.g. an enclosure kit sets `enclosure: "passive"`, so the Lore stops warning about ABS).
- **Loaded spools** are not listed on the companion. Each spool records where it is: loaded (`location: { "companion": "a1-combo", "slot": 2 }`), in one of your **storage places** (`location: { "place": "dry-box-1" }`), or, with no location, on the shelf, so a spool can only ever be in one place and two computers can't disagree about it. The companion lists its **feeds**, every way filament reaches the head: `feeds: [{ "id": "main", "name": "AMS Lite", "kind": "unit", "slots": 4 }, { "id": "side-port", "name": "Side port", "kind": "port", "slots": 1, "storage": "desiccant" }]`. Kinds are `unit`, `holder` (spool holder), `port` (side port or hub, fed from a dry box or holder), `direct` (straight to the head, e.g. soft TPU with the top cover off) and `other`. A printer saved without feeds has one, id `main`, made from its `unit` (4 slots) or a spool holder (1 slot). A loaded spool's location names the feed and the slot (`{ "companion": "a1-combo", "feed": "side-port", "slot": 1 }`; no feed means the first one). Removing a feed or slots puts their spools back on the shelf. Several feeds can work at the same time (two AMS units = 8 colors). A feed marked `manual: true` is switched over by hand, like the A1's spool holder or a top-mounted TPU spool on the S1 Max: the companion lists the manual feeds in use in `manual_in_use`, and while one is in use the other feeds on its nozzle show as paused. Printers with more than one nozzle that prints (`heads`, e.g. 2 on an H2D) give each feed a `head`, so an AMS 2 Pro can feed nozzle 1 while an AMS HT or a spool holder feeds nozzle 2. Tool changers (Snapmaker U1, Elegoo Centauri Ultra) start with one spool per nozzle in one click; a unit can then be added to any nozzle (e.g. a 5-slot dryer feeder on nozzle 1, direct spools on 2–4). A box that feeds more than one nozzle is one feed with `slot_heads`, the nozzle for each slot in slot order: `[1, 2]` is 1 to 1 (a side dryer holding a spool for each of two nozzles), `[1, 2, 1, 2]` is two spools per nozzle. A box whose slots all go to one nozzle through a hub (4 to 1) just uses `head`. A manual feed in use on a nozzle pauses only the slots that go to that nozzle.
- **Enclosure** (`enclosure`: `open`, `enclosed` for passive heat from the bed, or `heated` for an active chamber heater), stock or added later. SpoolBook knows the stock enclosure of some common printers from a hand-checked list (Bambu, Creality K1/K2, Qidi, Prusa, Anycubic Kobra S1 and S1 Max, Elegoo Centauri). For the rest it uses hints from the printer catalog, which the OrcaSlicer import fills from each printer's profile: `structure` (`i3` bed slinger, `corexy`, `hbot`, `delta`), `chamber_control` (the profile can set and hold a chamber temperature) and `air_filtration`. A bed slinger counts as open and a frame printer with chamber control as heated; anything else is left for you to set. These profile flags are noisy (a few bed slingers claim chamber control), so the hand-checked list always wins. OrcaSlicer's printer profiles have no bed or nozzle temperature limits, so those still come from the Lore later. When a filament that prints best enclosed (ABS, ASA, PC, nylon and other high-temp families, or `needs_enclosure`) is loaded on an open printer, or one that wants a hot chamber is on a printer without a heater, the slot shows a note. Like the moisture notes, it never blocks anything. Enclosure mods (§4.2b) will set this automatically once gear exists. Loading a spool into a full slot puts the old one back in the Stash. Loaded spools are set by hand at first and by Scrying later.
- **How you keep track** (`settings/stash.json`, `"inventory": "spools"` or `"colors"`). Some people just want a list of the brands and colors they have, without counting spools. With `"colors"`, each color in a stash filament is simply something you have: no spool counts, weights, places, Where view, loaded slots or open-air notes. Spool records already in the library are left alone, so switching back to `"spools"` loses nothing. It lives in the library, not on one computer, so every computer agrees.
- **Storage places** (`stash/places/<id>.json`: `name`, `kind`, optional `slots`, `storage`, `humidity_pct` and `notes`) are named by you. Kinds: shelf or rack, dry box, humidity-controlled bin, filament dryer, vacuum bag, cabinet, other. "On the shelf" is always there and needs no record. A spool taken out of a place whose kind is `dryer` gets today's date as `dried`, and spools can be marked dried by hand. My filaments can group by **Where** (Tools tab), which groups spools by place and printer. `slots` is how many spools fit (none means no limit, like an open shelf); a full place can't take another spool.
- **Moisture awareness.** Places and printer feeds have a `storage` level: `open` (open air), `enclosed` (no desiccant), `desiccant` or `drying` (heated or humidity-controlled). Places default by kind (shelf open, dry box desiccant, dryer drying...). Each feed's `storage` defaults by its kind and unit (spool holder and AMS Lite open, AMS and CFS desiccant, AMS 2 Pro, AMS HT and ACE Pro drying) and can be changed for add-ons like an AMS Lite enclosure or a home-made dry box. Each material has a rough number of days an opened spool is fine in open air (PLA 30, PETG 14, ABS/ASA 21, TPU 7, PC 3, PA and PVA 1, others 14), which a filament can override with `open_air_days`. An enclosure without desiccant counts as three times as long. When an opened spool has been in open air longer than that since it was opened, moved (`moved` date) or dried, SpoolBook shows a note on the spool, the printer and My filaments. It's only for awareness and never blocks anything.

**Items** are things you physically own, stored under `items/` (nozzles, plates, hotends, mods) and `spools/` (spools of a reagent). Each item has a `kind`, an Armory reference (§4.3), optional notes and wear info, and a `location`: either the **Stash** or the companion it is equipped on (its **Pack**). Equipping moves an item from the Stash to a companion, so each part is only in one place.

**Parties** group companions by location or purpose ("Garage," "Office," "Makerspace," "Production Farm"). They're stored in `parties.json`. A companion belongs to at most one party. The library, cast actions and loaded-spool views can filter by party.

### 4.2c Chronicle: companion history and maintenance

Every companion has a **Chronicle**, a timeline of everything that happened to it. Entries are stored one per file under `companions/<id>/chronicle/` (append-only, sync-safe).

| Entry kind | Examples | How it's added |
|---|---|---|
| **Maintenance** | Replaced nozzle, new PTFE tube, belt tension, lubricated rods, cleaned build plate | By hand; parts used can come out of the Stash |
| **Issue** | Clog, layer shift, under-extrusion, AMS jam | By hand, with status (open, fixed), photos, linked prints |
| **Fix** | What resolved an issue | Linked to the issue it closes |
| **Equipment change** | Swapped to 0.6 nozzle, equipped CFS Lite | Automatic |
| **Calibration** | New pressure advance for JAYO PETG | Automatic from attunement |
| **Firmware / slicer update** | Firmware 1.4.2 | By hand, later automatic through Scrying |
| **Usage** | Print hours, filament used, prints completed | Later automatic through Scrying and farm connectors |

**Upkeep reminders:** recurring tasks per companion ("Lubricate Z rods every 200 print hours," "Clean nozzle wipe every 2 weeks"). Defaults come from the printer's Lore entry, and you can add your own. They count down by time or by print hours and show as due on the companion card.

**Printer status, service tickets and parts** (Lundo, 2026-12-04):

- **Status you set:** Ready, Down for maintenance, Down (a part failed), Waiting for parts, Out for repair, Upgrading, Retired, with a reason, since-when and an expected-back date. (In use comes from live status later.) A printer that isn't Ready is skipped by Transmogrify and send-to-printer suggestions, shows its status on its card and in Locations, and live status from Scrying (later) shows beside it, never overwriting what you set.
- **Maintenance jobs:** each piece of work is a Chronicle entry with a type: **routine maintenance**, **repair** (a part failed), or **upgrade** (aftermarket mod). It has a start and end, time spent, notes anyone can add over time, photos, and the parts and supplies used.
- **Service tickets:** a repair can be a ticket: your own number plus the vendor's (support case, RMA), who it's with (vendor, shop, yourself), status (open, waiting on vendor, waiting on parts, in repair, resolved, closed), the resolution, and a thread of dated notes. Closing a ticket sets the printer back to Ready if you want.
- **Parts and costs:** each part or supply has a name, part number (maker's and vendor's), vendor, link, price, quantity, and the order number and date. Parts used come out of the Stash when they're there (§4.3). Spare parts you keep go in the Stash with a reorder point.
- **Parts list per printer model:** the parts you've bought for a model (nozzles, hotends, belts, PTFE, wipers, plates) build a printer's **parts book** with vendor, part numbers and last price, so ordering again is one look. Shared parts lists for a model live in **Lore** (part numbers, compatible alternatives, where to buy, typical lifetime), and you can publish yours to an external Lore repo when you choose (§5); prices, order numbers and anything personal stay private unless you mark them public.
- **Dashboards and reports (later):** uptime and downtime per printer, time to repair, cost of repairs and upkeep per printer and per print hour, most-replaced parts, open tickets, upgrades over time.

The Chronicle answers questions like "when did I last change this nozzle?" or "has Sparky had this clog before?", and on the Sanctum it shows per-printer reliability across a farm.

### 4.2d Character sheet

Every companion gets a fun RPG-style character sheet, built from **real data** where possible.

**Portrait:** defaults to the printer's catalog image (from OrcaSlicer's cover art). You can upload your own custom portrait. Images are stored as Vault blobs, so they sync with the library.

**Identity (yours to write):** nickname, title ("Sparky the Swift"), backstory, alignment ("Chaotic Stringy"), and quirks ("Hates humid days").

**Class** from how the printer is built:

| Real design | Class |
|---|---|
| Bed slinger (i3-style) | Ranger |
| CoreXY | Rogue |
| Delta | Monk |
| Shared heated channel (QuarTeks) | Alchemist |
| Single nozzle + multi-material unit | Enchanter |
| Multi-nozzle / toolchanger | Summoner |

**Stats (1–20)** scaled from real specs and history, with the real number shown on hover:

| Stat | Real data |
|---|---|
| **SIZ** Size | Build volume |
| **SPD** Speed | Max print speed |
| **AGI** Agility | Max acceleration |
| **FIR** Fire | Max nozzle temperature (plus a bonus for an enclosure or chamber heater) |
| **ARC** Arcana | Filament slots / colors |
| **WIS** Wisdom | Smart features: auto-calibration, sensors, camera |
| **CON** Constitution | Reliability from the Chronicle: prints since last issue, success rate |

**Level and XP** from total print hours and filament used (through Scrying, farm connectors or manual logs). **Badges** for milestones: first 100 hours, 1 kg printed, 10 color changes in one print, 30 days without an issue.

The sheet also shows the companion's **equipped gear** (nozzle, plate, mods, loaded spools) as an RPG-style equipment panel, and its party.

### 4.2e Costs, spool details and the Journal

Built first (Dec 2026): the library's currency and a "ask for a weight" switch in `settings/stash.json` (`currency`, `weigh_steps`); a usual `price` and `buy_again` on each filament you own; `price`, `store`, `purchased`, `lot` and `weighings` on spools; Journal entries in `journal/<date>-<random>.json` (`{ id, at, text?, issue?, severity? 1-3, links: { reagent?, color?, spool?, companion?, feed? } }`) with issue counts by printer, filament and feed. Typed weights only for now; scales, density, spool sizes and slicer cost come next.


All optional, like labels. Field names follow Spoolman and OpenPrintTag where they overlap, so import and export stay lossless.

- **Costs.** A filament on your list can have a default price per spool (`price`, `currency`). Each spool can record what you actually paid (`price`), where (`store`) and when (`purchased`); without one it uses the filament's default. From these: cost per kg and per gram, money on the shelf, spend per month, and later the filament cost of a Cast. Your average cost per kg goes into the slicer filament presets SpoolBook writes (Orca and Bambu Studio's `filament_cost`), so the slicer's print cost is right. Store links from the Open Filament Database give a **Reorder** button.
- **Spool details.** `lot` (batch number), `first_used`, `last_used`, alongside today's `opened`, `dried` and `emptied`. Used-up spools stay as history (Spoolman calls this archived).
- **Filament specs** the open databases carry: `density` (grams to meters), `article_number`, `multi_color_hexes` with a direction for silk and dual-color filaments, and from OpenPrintTag the manufacture and expiry dates, actual versus nominal weight, drying temperature and time, Shore hardness, minimum nozzle size, chamber temperature and HueForge TD. **Spool size** (width, outer diameter, hole, spool material: plastic, cardboard, refill) lets SpoolBook warn when a spool won't fit a feed, like a cardboard spool or an oversized one in an AMS Lite.
- **Extra fields.** Any record keeps fields SpoolBook doesn't know (they already pass through), and the app lets you add your own named fields, so a Spoolman import with `extra` fields loses nothing.
- **Weighing at each step (optional).** A spool can be weighed when it's opened, when it goes back into storage, at any time, and empty when it's used up (that gives the real empty-spool weight for that brand and spool type, which makes every later "grams left" more accurate and is exactly what SpoolmanDB asks for). Each reading is a small portable record on the spool, `weighings: [{ "at", "step": "opened|stored|check|used_up", "gross_g", "tare_g", "net_g", "source": "manual|<scale id>" }]`, mapping to Spoolman's used and remaining weight and OpenPrintTag's actual full and empty-container weights. Scales, in order: typed in; USB postal scales on the desktop (HID, e.g. Dymo M-series); network scales on the home network (ESP32 filament scales popular with Spoolman and OpenSpool users), through the Hub; Bluetooth scales through the native phone app (iPhone browsers can't use Bluetooth). Flow on a phone or the scan station: scan the spool, "Place it on the scale", wait for a steady reading, save, next spool.
- **Spool details view.** Click a spool's name (or double-click its row) for everything about it, editable: weights, dates, lot, barcode, notes, its label and the labels it had before. **Used up** asks for an optional closing note, added to the spool's notes, and what happens to its label: retired with the spool, or freed for a refill on the same spool. A label left on a used-up spool counts as free, so linking it to something new doesn't ask. A label still in use asks where it belongs; each label keeps `was`, where it was stuck before.
- **The Journal.** Your own notes, kept in your library under `journal/` (one file per entry, so two computers never collide). An entry links to any of: a filament, a color, a spool, a printer, a feed (AMS Lite, side port, direct) and a nozzle. It can carry an **issue** tag: tangle, brittle, wet, clog, poor adhesion, stringing, warping, diameter off, color mismatch, spool damage, or other, with a severity, an optional photo and the print it happened on. A filament also gets a **would buy again** rating. Journal entries about a printer show in its Chronicle (§4.2c), so it's one timeline. The entry is personal Lore: it never leaves your library unless you share it.
- **What it adds up to.** A filament page shows its issues by printer and by feed ("3 problems, all on the AMS Lite, none direct"); a printer page shows which filaments gave it trouble. Together with costs that's the buying advice: price per kg against how often a filament caused a problem.

### 4.3 Gear: the Armory and your Stash

Two separate lists:

- **Armory** (catalog): every kind of gear SpoolBook knows about, from the Lore plus anything you add. Examples: "Bambu A1 hotend, 0.2 mm stainless," "SPARKX 260 textured PEI plate," "Creality RFID reader," "CFS Lite."
- **Stash** (what you actually own): items that point to an Armory entry, with a quantity or serial, condition and notes. Example: "2 × 0.6 mm hardened steel for A1," "1 × SPARKX smooth PEI plate (scratched corner)."

**Armory entry fields**

```json
{
  "id": "a1-hotend-0.2-stainless",
  "kind": "nozzle",
  "name": "Bambu A1 hotend, 0.2 mm stainless steel",
  "diameter": 0.2,
  "material": "stainless",
  "flow_class": "standard",
  "abrasive_ok": false,
  "max_temp": 300,
  "fits": { "mount": "bambu-a1-hotend" },
  "grants": []
}
```

- `kind`: nozzle, hotend, plate, mod, extruder, other.
- `fits` says what it physically fits, by **mount type** rather than a long list of printers: a nozzle fits a hotend mount (`bambu-a1-hotend`, `e3d-v6`, `creality-k-quick-swap`...), a plate fits a bed size (`sparkx-260`), a mod fits a printer family. Printer catalog entries in the Lore declare the mounts each model has, so compatibility works across companions automatically (SPARKX i7 and i8 both have `sparkx-260`, so their plates swap).
- `grants` lists capabilities a mod adds (`rfid:creality`, `enclosure:passive`).
- Plates also map to the slicer's plate keys (`textured_plate_temp`, `hot_plate_temp`, `cool_plate_temp`, `eng_plate_temp`, `supertack_plate_temp`), and fork plate names are mapped per slicer.

**Equipping by drag and drop**

The companion's character sheet shows an **equipment diagram** with slots: hotend/nozzle, plate, extruder, mods, and filament slots. Drag an item from the Stash onto it:

- Slots that fit **glow**. Slots that don't fit stay dimmed, and hovering explains why ("0.2 mm A1 nozzle doesn't fit the Kobra S1 hotend").
- Dropping onto an occupied slot swaps the old item back into the Stash.
- The equip is logged in the Chronicle, and spells for that companion switch to the new nozzle or plate automatically.
- The Lore still checks combinations: loading a CF filament with a brass or stainless nozzle equipped gets a warning.

### 4.4 Attunement (calibration for a combo)

```json
{
  "id": "a1-combo/jayo-petg/0.4",
  "schema": 1,
  "companion": "a1-combo",
  "reagent": "jayo-petg",
  "nozzle": "0.4-hardened",
  "current": {
    "flow_ratio": 0.965,
    "pressure_advance": 0.042,
    "max_volumetric_speed": 14,
    "nozzle_temp": 245,
    "retraction_length": 0.8,
    "bed_temp": 70
  },
  "history": [
    { "at": "2026-12-05T19:20:00Z", "field": "pressure_advance", "value": 0.042,
      "method": "Orca PA tower", "note": "sharp corners at 0.04-0.045" }
  ]
}
```

Only filled fields override. Attunement always beats enchantments for **calibrated** values (flow ratio, PA, retraction). Max volumetric speed works as a **ceiling** that enchantments cannot exceed.

### 4.5 Enchantment (print goal)

An enchantment is a small, readable list of rules. No scripting language: just operations on named settings, with limits written as references.

```json
{
  "id": "fine-detail",
  "schema": 1,
  "name": "Fine Detail",
  "category": "quality",
  "description": "Thin layers, slow outer walls, Arachne walls for crisp small features.",
  "applies_to": { "families": ["*"] },
  "conflicts_with": ["haste", "swift"],
  "rules": [
    { "set": "process.layer_height", "value": "nozzle.diameter * 0.3" },
    { "set": "process.wall_generator", "value": "arachne" },
    { "scale": "process.outer_wall_speed", "by": 0.6 },
    { "clamp": "process.outer_wall_speed", "min": 30 },
    { "set": "process.seam_position", "value": "aligned" }
  ]
}
```

Operations: `set`, `scale`, `add`, `clamp` (`min` / `max`), `enable`, `disable`. Values can be numbers, strings, or simple expressions over `nozzle.*`, `reagent.*`, `companion.*`, `attunement.*` and `limits.*`.

**Speed Dial** is a built-in enchantment that takes a level (Steady, Standard, Swift, Haste) and adjusts speed, volumetric speed and temperature **together**:

1. Target speed for the level = a fraction of the companion's max speed.
2. Flow needed = layer height × line width × speed.
3. Flow ceiling = lowest of: attunement MVS, reagent MVS (adjusted for temperature), hotend `max_flow`.
4. If the flow needed is above the ceiling, raise the nozzle temperature toward `reagent.nozzle_temp.max` (each +5 °C allows a little more flow, per family curve in the Lore). Then cap speed so flow ≤ ceiling.
5. Check cooling: if the minimum layer time would be broken, the Lore adds a warning or raises the fan.
6. Report which limit set the ceiling, e.g. "capped by JAYO PETG max flow (12 mm³/s)".

Built-in starter set: **Steady / Standard / Swift / Haste** (Speed Dial), **Fine Detail**, **Crisp Text** (accurate walls for embossed or engraved text), **Strong** (more walls, higher infill, hotter), **Easy-Remove Supports**, **Clean Supports** (support interface material when available), **Purge into Infill**, **Vase**.

### 4.6 Spell (the output)

A spell is computed, not edited by hand. It is the matched **filament preset + process preset** for one companion + reagent + gear + enchantments, ready to cast into one slicer.

Resolution order, where later layers win:

1. Slicer system presets for the companion's machine and nozzle (base filament + process)
2. Material family defaults (Lore)
3. Reagent values
4. Gear (nozzle size, plate temperatures)
5. Enchantments, in the order applied
6. Attunement (calibrated values; MVS as ceiling)
7. Manual overrides on this spell

Then **Lore validation**: clamp to companion limits, then warn or block (see §5).

Cast names follow one pattern so pairs are easy to spot in the slicer, for example:
`JAYO PETG · Swift · A1 0.4` (filament) and `Swift · JAYO PETG · A1 0.4` (process).

Every cast is recorded in a cast log: inputs, a hash of the output, target slicer and folder. That allows **pull**: if the user tweaks the preset in the slicer, SpoolBook sees the diff and offers to save it as attunement or a manual override.

### 4.7 Scroll (share bundle)

A `.spoolscroll` file is a zip:

```
manifest.json      { "format": "spoolscroll", "version": 1, "author": "...", "created": "...",
                     "contents": [{ "type": "reagent", "id": "..." }, ...] }
reagents/...       same files as the library
enchantments/...
attunements/...    optional, and only for the companion *models* (not your printer's nickname or host)
companions/...      optional, with personal fields (scrying host, nickname) stripped
```

Importing shows a preview with what's new, changed or conflicting before anything is written.

### 4.8 Artifacts and the Vault

An **artifact** is a printable thing you keep: the model parts plus its history. The **Vault** is where artifacts live, with versions, branches, tags and smart folders. A `.3mf` for a particular printer is not the artifact itself. It's an **imbued copy** that SpoolBook generates from the artifact on demand.

#### What an artifact stores

> **Planned change (2026-12-06):** model files move to a readable folder layout in a model store that can live apart from the library. See §6f. The records below stay; only where files sit changes.
>
> **Built, step 1 (2026-12-14):** the model store and the Vault page. Each model is a folder in the store (§6f layout), indexed by an `artifacts/<id>.json` record in the library and mirrored to `.spoolbook/model.json` with a small `.spoolbook/thumb.png`, so the store describes itself and a lost index can be rebuilt from it. Models come in as a `.3mf`, an STL/STEP/OBJ, a folder or a `.zip`, copied in (the original stays as it is) or linked where they are. Revisions are `.3mf` projects: the newest on a branch keeps the plain name and older ones are kept as `_r<n>`. Revision and branch lists live in the record for now (one file per revision is not needed while revisions are append-only). Next steps: imbuements, then bringing an edited file back as a revision with what changed.

```
vault/
├── blobs/<sha256>.{stl,3mf,step,png}      model files, stored once by content (dedup across versions)
└── artifacts/<artifact-id>/
    ├── artifact.json                      name, description, tags, custom metadata, default branch
    ├── revisions/<rev-id>.json            one file per revision (see below)
    └── branches.json                      branch name → head revision, e.g. "metric", "imperial"
```

A **revision** records:

- `parents`: the revision(s) it came from (usually one), so history forms a tree
- `parts`: each model part with its blob hash, name, transform and default filament slot
- `plates`: simple plate layout (which parts on which plate, positions)
- `notes`: your change notes ("Added embossed label," "Wall 2 mm → 2.4 mm")
- `source`: how it was made (conjured from STLs, imported from `.3mf`, edited in a slicer)
- `created_at`, `created_by` (device)

Revisions are never changed after they're saved. Model files are stored once by content hash, so ten revisions that share the same base mesh cost one copy.

#### Branches

Any revision can start a **branch**. For example, a tool artifact could have:

```
main      r1 ── r2 ── r3 (rounded handle)
                  └── imperial  r4 (1/4" hex) ── r5 (1/2" hex)
metric    branches from r2 ── r6 (6 mm hex)
```

Each branch moves forward on its own. Branches are **not merged**, because merging 3D models automatically isn't meaningful. You can copy parts or settings from one branch into a new revision on another.

#### Bringing changes back in

Open an imbued `.3mf` in Orca, add text to a model, save, and then **import it as a new revision**:

- Pick the artifact and branch (SpoolBook suggests them, since every imbued copy carries the artifact id and revision in its metadata).
- SpoolBook compares parts and shows what changed: added, removed, modified meshes, and moved objects.
- Add change notes and save. Settings changes found in the file can optionally become attunement or overrides.

You can also import any outside `.3mf` or `.stl` as a new revision of an existing artifact.

#### Imbuements: one revision, many printers

An **imbuement** is a saved recipe for printing one revision on one companion:

```json
{
  "id": "imb-7f3a",
  "artifact": "hex-key-holder",
  "revision": "r5",
  "companion": "sparky",
  "slicer": "creality_print",
  "slots": { "1": "jayo-petg-black", "2": "sunlu-petg-white" },
  "enchantments": ["fine-detail", "speed-dial:swift"],
  "layout": { "plate_1": [{ "part": "body", "x": 130, "y": 130, "rot_z": 0 }] },
  "spell_hash": "…",
  "lore_report": { "warnings": 0, "blocks": 0 }
}
```

- You can create an imbuement for **any revision on any branch, for any companion**. That's also what Transmogrify does: pick a revision that's imbued for one companion and create an imbuement for another, copying slot and enchantment choices where they still fit.
- Imbuements are saved records. The `.3mf` file they produce is a cached output that can be deleted and rebuilt anytime.
- When a branch gets a new revision, its imbuements show "newer revision available" and can be **carried forward** in one click, with the Lore checks rerun.
- The artifact page shows an **imbuement grid**: revisions down the side, companions across the top, with a status in each cell (ready, warnings, blocked, not made).

Building and opening an imbuement:

1. Build a `.3mf` for the companion's slicer with the spell embedded in `project_settings.config`. Slicer presets stay untouched unless you also choose **cast**.
2. Run the Lore checks (build volume, slots, same-temperature rule, enclosure...).
3. **Open it in the companion's slicer** (SpoolBook knows where each slicer is installed).

Each built file carries the artifact id, revision and imbuement id in its metadata, so a file edited in the slicer and brought back is recognized.

#### Plate viewer

The artifact viewer shows the plates in 3D, using the companion's real bed (OrcaSlicer ships a bed model and texture for most printers):

- Parts in their reagent colors, on each plate as a tab.
- The printable area and build height drawn as a box, and anything outside it highlighted in red.
- **Compare view:** two imbuements side by side, such as the same revision on the A1 Mini and the SPARKX i8, or two revisions on the same printer.
- Simple layout edits (move, rotate on the plate, auto-center, basic grid) saved into the imbuement.
- Thumbnails come from the `.3mf` where available, so the Vault grid loads fast.
- **Transmogrify preview** (built): **Preview the plates…** in Print setup shows an existing `.3mf` on the chosen printer's bed, in the colors of the slots its filaments move to, before anything is written.
- **Painting** (Lundo, 2026-12-29; planned, not started): first, show a model's painted colors in the viewer, which today draws each part in one color. Then painting tools that supplement OrcaSlicer's rather than replace them. Maybe eventually, wrap a texture around a model and turn it into a painting scheme for the filaments at hand.
- **Mixed filaments** (built): Transmogrify and Fit to printer keep the mixes OrcaSlicer (2.5.0 and newer) and Bambu Studio (2.5.3 and newer) save in a project. A mix is one more filament slot after the printer's own, made of the slots its filaments move to; painted faces and parts follow it. When there are more mixes than the slicer reads (32 filaments and mixes in OrcaSlicer 2.5, 64 mixes in Bambu Studio 2.9), the closest-looking ones share a color, so no number goes past the limit. Snapmaker Orca, Creality Print and PrusaSlicer save mixes in ways of their own, which SpoolBook doesn't read yet.
- **Color mixing** (Lundo, 2026-12-29; planned): show what a model could look like from a few mixed filaments. On a four-color printer, that is cyan, yellow and magenta with white, black or gray in the fourth slot, shown side by side so the best fourth filament is easy to pick. SpoolBook could also suggest good, easy mixes from the filaments already loaded. The previews would build on what the catalog keeps for each filament: its measured color (see Accurate colors) and its HueForge TD, how far light passes through it (see Filament specs).

Built with three.js in the app's web view, which loads STL and 3MF natively.

#### Tags, metadata and smart folders

- **Tags:** free-form (`gift`, `workshop`, `tested`, `needs-supports`).
- **Metadata:** built-in fields (category, designer, source URL, license, units) plus your own custom fields.
- **Smart folders:** saved searches on tags and metadata, such as "tested + workshop," "imperial branch," or "printed on Sparky in the last month." An artifact can show up in many smart folders without copies.

#### Limits

- SpoolBook places objects simply (centered or basic grid). Packing, support painting and per-object modifiers stay in the slicer (color painting tools are planned, see Plate viewer).
- Mesh editing (like adding text) happens in the slicer or CAD tool. SpoolBook versions the results.
- Model files can be large. The Vault lives in the synced library folder by default, with an option to keep `blobs/` in a separate local or synced folder.
- The Vault deliberately **does not use git internally**, because git repositories inside iCloud, OneDrive or Google Drive folders corrupt easily. Its own one-file-per-revision layout syncs safely.

## 5. Lore

The Lore is SpoolBook's own knowledge, shipped as data files with the app and updated with releases.

- **Material families:** temperature ranges, bed temperatures per plate, needs enclosure, hygroscopic, drying, abrasive, typical MVS and how it rises with temperature, cooling needs, and good support pairings (e.g. PETG interface for PLA on single-nozzle units).
- **Printers:** capability defaults by model (build volume, limits, enclosure, multi-material kind) used when creating a companion.
- **Slicers:** config roots, account folder rules, plate names, keys each fork does not understand.

**Checks** (each a warning or a block, with a reason and a suggested fix):

| Check | Example |
|---|---|
| Temperature | ABS needs 260 °C but companion max is 250 °C → block |
| Enclosure | ASA on an open-frame printer → warning |
| Abrasive | CF filament with a brass nozzle → block |
| Shared heated channel | PLA + PETG loaded together on SPARKX i8 → block, suggest a same-temperature support |
| TPU in unit | TPU routed through AMS Lite → warning (unless the reagent is made for that unit, like Anycubic TPU for ACE) |
| Build volume | Model larger than the plate (Transmogrify) → block |
| Slots | Project uses 6 colors, companion has 4 → ask to merge |
| Flow | Requested speed exceeds the flow ceiling → clamp and explain |

### Lore (one area, tabs)

Lore is one area in **My workshop** (after Model sites) with tabs, replacing the separate Catalog section:

- **Catalog folds into Lore:** Filaments, Printers, Print log, Alerts, and Sources live as tabs inside Lore, remembering the last tab per device (defaulting to Filaments), with room for Tickets, Notes, and Reports as they land. Model sites moves into **My workshop** after Vault.
- **Tickets & Under Maintenance:** Break/fix tickets are their own section in Lore. A printer down for repair shows **Under Maintenance** across the UI (monitor, printer lists, queue, and print launcher) and is taken offline for the queue until the ticket closes.
- **Recommended maintenance:** Routine upkeep (hour, print, or day reminders) stays separate from break/fix tickets and never marks a printer offline.
- **Private first, sharing later:** Notes, articles, and tickets start private in the user's library; sharing comes later, leading to community filament Attunements and Enchantments browsers.
- **Alerts history:** Alerts default to 12-month retention with a compact printer/print issue log in Lore, and **Log and Clear** keeps a lasting notice on the affected item.
- **First reports:** Printer report (uptime, productivity, material cost) and Materials report (cost and usage trends, plus a Keep stocked minimum and reorder alert).
- **Delivery order:** `L1` Lore shell (tabs & redirects) → `L2` Tickets & Under Maintenance → `L3` Alerts history → `L4` Recommended maintenance → `L5` Notes & articles → `L6` Reports → `L7` Workshop sidebar & Model sites tab.

### Lore layers: everyone can add Lore

Lore is made of small **entries**, one file each: a material fact ("Overture 95A TPU: 220–235 °C"), a printer capability ("SPARKX i8: shared heated channel, 4 slots"), a check rule ("PLA + PETG together on a shared heated channel → block"), or a tip or guide ("Printing threads upright"). Each entry has an id, kind, scope, values, sources, author and version.

Entries come in layers. Later layers win, and the app always shows where a fact came from:

1. **Core Lore:** ships with SpoolBook, curated.
2. **Community Lore:** entries approved from the Great Library (below), delivered as updates.
3. **Guild Lore:** shared by a guild.
4. **Personal Lore:** your own additions and overrides.

Adding Lore is a normal editor in the app (with a "propose a fix" button on any Lore fact you disagree with). Lore travels in scrolls like everything else.

### Proving: better starting points over time

Every reagent (and other Lore entry) carries a **confidence** block:

```json
"confidence": { "level": "draft", "proved_by": 0, "printers_tested": [] }
```

| Level | Meaning |
|---|---|
| **draft** | Collected from a community profile or summary; not yet checked |
| **tested** | At least one user printed with it successfully and confirmed |
| **proven** | Confirmed by several users across several printer models |
| **verified** | A Loremaster checked it against the spool label or data sheet |

How entries get proved:

- After a print or calibration, SpoolBook asks a one-tap question: **"Did these settings work?"** A yes with the companion's model marks a proof. Attunement results (flow ratio, pressure advance, max flow, temperature) are recorded with it.
- With the user's opt-in, proofs and attunements are shared **anonymously** to the Great Library: printer model, nozzle, reagent and values, never names or locations.
- The Great Library aggregates them: per printer family, the **median** of proven values becomes a better recommended starting point ("Inland PETG on Bambu A1, 0.4 mm: 245 °C, flow 0.97, from 38 proofs"). Outliers are dropped.
- Starting points then carry their evidence, so a user can see why SpoolBook recommends a value and how many people proved it.

### The Great Library (future)

A central, web-based Lore exchange.

- **Submit:** send a personal Lore entry (with sources, and optionally anonymized attunement data as evidence) to the Great Library.
- **Review:** other users test and vote on it, adding comments or their own data. Scores weigh how many people confirmed it and on which printers.
- **Promote:** entries that pass a score threshold and a **Loremaster** (maintainer) review move into Community Lore. The best become Core Lore in a future release.
- **Trust:** user reputation grows with accepted submissions, so new accounts can't flood it.
- **Core is protected:** only Loremasters change Core Lore, through review. Community votes can promote an entry, never edit Core directly. A Community entry that contradicts Core is flagged for Loremaster review instead of overriding it. Personal and Guild overrides only ever affect their own owners.

Phasing:

1. **Now:** personal and guild Lore layers, Lore scrolls.
2. **First Great Library:** a public GitHub repository of Lore files. Submissions are pull requests, CI validates the schema and runs the checks, reactions and reviews act as votes, and maintainers merge. Cheap, transparent, and easy to run.
3. **Later:** a web Great Library on the Sanctum with in-app submit, voting and scores. The Lore file format stays the same, so nothing is migrated.

### Publishing Lore outside the app (future)

Personal and Guild Lore normally live in the library. As an option, a layer can also be **stored in, or published to, another system**, so people who don't use SpoolBook can read it:

- **Read-only site:** export a Lore layer as a static website (Markdown pages built into HTML, with search), pushed to GitHub Pages, a NAS share or any web host. One page per material, filament and printer, plus tips and guides, with links between them and the source and confidence level shown on each fact. SpoolBook re-publishes on demand or on a schedule.
- **Wiki:** two-way with a wiki (for example Wiki.js, BookStack, MediaWiki or a GitHub wiki). SpoolBook writes pages from Lore entries and reads edits back as proposed changes for review, never as silent overwrites. Freeform pages stay in the wiki; structured facts (temperatures, check rules) stay in Lore files.
- **Git repository:** a Lore layer can be a git repository of the same Lore files, which is also the first form of the Great Library. Others can read it on GitHub and suggest changes as pull requests.
- **Markdown folder:** plain `.md` files with front matter, for Obsidian or similar tools.
- **From the Hub (later):** a read-only Lore view at a link you can share on your network or, through the Sanctum, outside it.

Rules: the Lore files in the library stay the source of truth. Publishing is opt-in per layer and per entry, and private items are never included: the Journal, costs, printer addresses, credentials and personal notes stay private unless marked public. Each published page says where it came from and when it was exported, and keeps the credits for community and catalog sources (Open Filament Database, SpoolmanDB, OpenPrintTag, OrcaSlicer profiles). A page can offer a "share this tip upstream" link that opens a reviewed submission to the right community database or the Great Library.

## 6. Slicer integration (summary)

Details and verification status are in [research/slicers.md](research/slicers.md).

- **Detect:** find installed slicers and their config roots, list account folders, and pick the active one.
- **Read:** resolve system presets (with `inherits`) from the slicer install, and read user presets.
- **Cast (write):** close-the-slicer check, back up the user folder, write preset JSON + `.info` sidecar, and log the cast. If anything fails, fall back to an import file with instructions.
- **Pull:** diff user presets against the cast log.
- **PrusaSlicer:** INI writer, same model, after the Orca family works.

### Pull and Cast v1 (built 2026-12-04)

- **Switches:** Settings, Slicers has **Watch presets** and **Cast to slicer** for each Orca-family slicer found. Both are off until turned on, and kept per computer.
- **Safety:** the `spoolbook-slicers` crate only opens `user/<account>/{filament,process,machine}/*.json|.info` and `system/**/<kind>/*.json`. Names that look like login, account or token files (`*.conf`, `user_info.json`, "token", "login", "account"...) are refused even there, and links are never followed. Account folder names (they are slicer account ids) are logged in the library only as a short hash.
- **Presets page** (My workshop): every watched slicer's user presets, each marked *Not in the library*, *In the library*, *Changed since you pulled it*, *Cast by SpoolBook*, or *Changed in the slicer since the cast*, with the changed settings listed. **Pull** makes a spec; **Bring changes back** updates it and adds the change to its history.
- **Specs** live in `presets/<kind>/<id>.json`: name, base (`inherits`), the settings it changes (Orca's string form), source (slicer, hashed account, file, hash) and history.
- **Cast** picks a slicer, preset folder (signed out or an account; the most recently used first), name and base. The base defaults to the same name, else the closest name the target slicer has; Cast is blocked until a base the slicer has is chosen. Before writing it lists settings the base doesn't have ("may be ignored"), printers the slicer doesn't know, and whether the slicer is open (presets appear after a restart). It backs up that preset folder on this computer (newest 20 kept), writes the JSON and `.info` (Bambu's `base_id` is the system preset's `setting_id`, others use the base name), and logs the cast in `casts/<device id>.json`. A preset SpoolBook didn't write is only replaced when you tick Replace.
- **Slicer standards** (Lundo, 2026-12-04): each slicer's built-in presets are read where the slicer keeps them (`<config>/system`, then the app's own `Resources/profiles`), never copied into the library, so they follow slicer updates. The Presets page lists them per slicer, kind and printer. **Match on another printer** pairs a standard with the one that does the same job elsewhere (process: same layer height, then same quality word; filament: same type, then same brand and name); a pick by hand is kept in `settings/preset-pairs.json`. Transmogrify will use these pairs: take your changes over the source standard, lay them on the target's, clamp to the target's limits, never carry printer-only settings (start G-code, bed shape), and show kept / adjusted / not carried over before writing.
- **Your filaments as presets** (Lundo 2026-12-04; built: Presets, For my filaments): each library filament links to a preset per slicer (the slicer's own vendor preset when it has one, else the generic one for its type; reviewable), and SpoolBook generates a tuned preset per filament × printer ("SB · SUNLU PETG @A1 0.4"), colored like the spool. A preference picks what's cast: filaments in stock (default), only what's loaded, or by hand (`settings/presets.json`, with bases picked by hand). Each row shows the preset it's built on and how it was found (brand's own, generic for its type, same type, your pick) and whether it's not cast yet, up to date, out of date, changed in the slicer or someone else's; **Cast N presets** writes the new and out-of-date ones after one backup. Values set: nozzle temperatures and range, bed per plate, max volumetric speed, flow ratio, density, diameter, fans, cost per kg (from spool price and weight), the spool's color, vendor and type, and `compatible_printers`. Still to do: hide used-up ones (after asking), cast automatically when stock changes, clamp to printer limits, and attunement values once calibrations exist.
- **Layers and the editor** (Lundo, 2026-12-04; built): a filament's preset on a printer is built from, later winning: the target slicer's base for that printer (the brand's own if it has one, else its generic) → the brand's own preset from any other Orca-family slicer on this computer, its filament settings only (temperatures, plates, flow, max flow, cooling, density, shrink…; `FILAMENT_KEYS`) → your library's data → your own changes. Each row says what it's built on and where the brand values came from. **Edit…** opens tabs (Temperatures, Flow, Cooling, Filament, G-code, All settings) with each value's source (Slicer, Brand preset, Library, Yours) and Reset. Your changes are saved as a tuned preset record per filament × slicer × printer (`presets/filament/…`, with `reagent_id`, `slicer`, `printer`, `variant`, `default`, `values` = your changes, history). **Save as a variant** keeps several (e.g. Fast); one is the **★ Default** for that filament on that printer, which Transmogrify and Send to slicer will use for each loaded slot (fallback: newest cast, then a freshly built one).
- **Presets page layout** (Lundo, 2026-12-04; built, replaced by the Presets rebuild below): three task buttons on top (Tune a filament: filament → printer → style → workbench; Cast to a slicer; Bring in from a slicer) and four tabs: **Overview** (your filaments × your printers in one slicer; each cell is the default preset's state, ★ variant and style; click to open the workbench; extra printer columns can be added), **My presets** (tuned presets grouped by filament or printer, plus pulled presets with Cast…), **Slicers** (a card per slicer with the Watch/Cast switches, counts and Pull), **Standards**. One search box with chips (styles, "not cast", "needs update", "default", materials; a printer name narrows the Overview's columns). The **workbench** shows one filament on one printer: its variants and the layer stack on the left, the tabbed editor in the middle, default, state, Cast and history on the right. Later: layer toggles, Compare two presets side by side, a Convert-for-another-printer task.
- **Variants follow Main** (Lundo, 2026-12-04; built): every saved preset stores only its changes, style and base name, and is rebuilt from the layers at each cast (the cast file still `inherits` the slicer's base). A variant also builds on Main's changes and base (layer "main", under its own changes), so editing Main flows through, unless it's set to stand alone (`detached`, which copies what it had). **Duplicate** copies a preset under a new name, following Main or standing alone, to give it a different base or style. Later: flag when Main changes a setting a variant overrides (keep mine / take Main's).
- **Defaults in the filament view** (built): the filament detail shows Slicer presets: slicer, printer, the default (★ variant, style, how many saved, last change) and whether it's in the slicer, with Open into the workbench.
- **Deeper Orca integration** (Lundo, 2026-12-04; future, routes 1 and 2 first): (1) Orca's command line, run wherever Orca is installed (desktop, Familiar, Hub): re-slice a stored project after a preset or calibration change (new version), Transmogrify and slice in one go, make calibration prints, check a preset by slicing a test model. (2) The starter .3mf opened in Orca. Light G-code edits (spool ids, pauses, color changes, notes, summaries) are done by SpoolBook itself (Scriptorium), no slicer needed. Also: a post-processing script in cast process presets to capture sliced G-code; the Hub as an OctoPrint-compatible print host. Later maybe: upstream proposals (a filament-source feed). A fork is possible (Orca is AGPL like SpoolBook) but costly to keep up.
- **Tuning styles** (Lundo, 2026-12-04; built): a variant starts from a style: Balanced, High quality, Fast, Large prints, Strong or Draft. A style is a set of changes, not a whole preset (`spoolbook_slicers::style_values`): e.g. Fast is +10 °C (held inside the filament's range) and ×1.3 max flow; Large prints adds typical shrinkage for the material, less cooling, +5 °C bed and a warm chamber for ABS/ASA/PC/PA. Layers are now slicer base → brand preset → library data → style → (calibration) → your changes. Process-side settings (layer height, speeds, walls) come with the matched process presets, planned. In the RPG theme styles could be called Stances.
- **Calibration loop** (Lundo, 2026-12-04; next, = Attunement): from the default preset, **Calibrate** makes a test print (flow ratio, pressure advance, temperature tower, max volumetric speed, retraction; built on OrcaSlicer's calibration approach, credited). You print it and enter, tap or photograph the best result; it's saved as a calibration for that filament × printer × nozzle (date, spool, lot) and becomes a layer between library data and your changes, with history and undo. **First version built 2026-12-05:** record kind `attunement` (`attunements/<printer>/<id>.json`: companion, reagent, nozzle size and type, `current`, `history` with value, previous, method, what was read, note, spool). **Calibrate** (on each printer and filament page) picks printer, filament, nozzle (the one on it now) and optional spool, then walks through the tests in OrcaSlicer's / Bambu Studio's Calibration menu with suggested settings from the filament's data: temperature tower, flow rate pass 1 and 2 (new = ratio the test used × (100 + block) / 100), pressure advance (pattern value, or tower start + height × step; Bowden ranges on request), max flow (start + height × step, times a safety margin, 90% by default) and retraction. The Calibrations card lists them with history and Undo per setting. Calibrated values are a layer in cast presets (source "Calibrated", over the style, under Main and yours): flow ratio, pressure advance (and enables it), max volumetric speed, nozzle temperature, retraction length and speed. A slicer printer preset finds its calibration through your printers of that model (catalog machine presets) and the nozzle size in its name. Lore counts filaments you calibrated as Tested. Later: SpoolBook makes the test prints itself (Orca CLI), photo reading of the result, "Did these settings work?" proofs, sharing.
- **Loaded slots in the slicer** (planned): never by editing the slicer's settings file (it holds the login token). Instead, **Send to slicer** writes a starter `.3mf` with the loaded spools' presets and colors in slots 1–N and opens it. Later: a Spoolman-compatible feed from the Hub for Orca's Spoolman sync (check Orca's support first), and printer-side slot data through Moonraker.
- **Projects carry their filaments** (Lundo, 2026-12-04): any `.3mf` SpoolBook stores or transmogrifies embeds the presets for the actual spools in its slots, and records which spools it used (for usage suggestions).
- **SpoolBook's slots beat the printer's labels** (Lundo, 2026-12-04): printers with a short brand list (the S1 Max calls a SUNLU spool "Anycubic PLA") only give a hint. On a disagreement SpoolBook asks once: Keep SpoolBook's (default), Use the printer's, or Fix it; each slot also has an override that stays until changed or a new spool is scanned in. Casts and Send to slicer always use the real filament's preset.
- **Next:** the Familiar watches presets on other computers and casts there; PrusaSlicer INI; casting computed spells (reagent + printer + enchantments) once Attunement and Enchantments land.

### Presets rebuild (Lundo, 2026-12-08, agreed)

Replaces the **Presets page layout** above, the three-area version in PR 10, and the standalone recipes of PR 10. Plan doc with the same content: the "SpoolBook Presets redesign" Claude Doc. Built in five stages, one PR each.

- **Navigation:** the sidebar item is **Print setup** (renamed from Presets, Lundo, 2026-12-08: the page is more than presets). It sits second in My workshop (My printers, Print setup, Printer monitor…); Settings › General › Sidebar can move items up or down, kept per device, with Reset to the default order. Four tabs and nothing else that looks like navigation: **Print** (default) · **Filaments** · **Enchantments** · **Slicers**. No task cards above the tabs; actions are buttons inside a tab and never turn into tabs; a detail view opens inside its tab with a Back button.
- **Stage 1, Print:** pick a printer; pick a process (a slicer's own, by layer height and quality, or one of your recipes); slots fill in from the loaded spools with each filament's ★ default (attuned) preset, and any slot can be changed to what you plan to load. Picking the printer's manual spool holder asks "Switch <printer> to the spool holder?": **Switch now** flips the printer's Manual switch, **Just planning** changes nothing; then pick the spool or filament for it. Pick the main material, and when an enchantment needs one, which filament (or head, on multi-head printers) prints the support interface. **Open in <slicer>**: the printer's preferred slicer big with its icon, the other compatible ones smaller beside it. It writes a project file with everything inside (slot colors from the real or planned spools); nothing is cast for good unless **Also add these presets to the slicer** is ticked (filament and process), and those then show in Slicers. The last process and slots are remembered per printer.
- **Stage 2, Filaments:** a big list by filament line, each preset a sub-row (Balanced ★, Fast, High quality…), with a column per printer showing the slicers set for it and whether the preset is made there. Views: All presets · In inventory, no preset · Loaded in printers now. **Make preset** keeps today's dialog but starts with the printer and makes (saves in the library, doesn't cast) a version for every slicer that printer uses. Every filament line in inventory gets a **Balanced** preset automatically (background job when a filament, printer or slicer is added): the slicer's own brand preset where one exists ("Slicer's own"), else a generic one adjusted with library data ("Made from Generic PETG"), else generic marked "calibrate me" with a **Fill in what you know** form. Calibrated versions can be built on a slicer's own preset. Color variants only when color matters for that filament; color stays out of library casts.
- **Where settings live** (follows the hardware; each value shows its level): filament line (density, cost, shrinkage, drying, temperature range, datasheet data) · printer and filament, any nozzle (print and bed temperatures, cooling) · printer, nozzle and filament (flow ratio, pressure advance, max volumetric speed, retraction) · color variant (only when added).
- **Stage 3, Enchantments (the lab):** pick a base (the slicers' own processes by layer height and quality: 0.08, 0.12, 0.16, 0.20, 0.24, 0.28; matched to each printer's built-in in each slicer), add enchantments (§4.5: HQ supports, support interface material, ironing, precise walls, HQ top surface, easy supports, strong, purge level low waste / default / clean colors, seams, elephant's foot, adhesion, overhangs, bridging, your own), name the result (a **recipe**). SpoolBook builds a version for every printer and slicer in the background. Each enchantment declares the settings it changes: two that set the same one warn and say which wins (order matters), ones that cancel out are blocked (vase with supports or ironing), hardware limits warn (interface material needs a second slot or head). A filament can adjust an enchantment ("adjusted for PETG"), and a recipe can offer **Change filament to match**. `*0.7` scales the printer's own value.
- **Stage 4, Attune:** each preset gets an Attune section per printer and nozzle (flow ratio, pressure advance, max volumetric speed, temperature, retraction) with status and date; run SpoolBook's test project or be walked through the slicer's own tool. Results are saved at the level above; the attuned version is the default for Cast and Print. Variants build on it.
- **Stage 5, Slicers:** Pull, Cast one or all, **Take out** presets SpoolBook added (backup first; only "SB ·" presets are touched), compare states (new in slicer, changed in slicer, changed in library, missing, same), and the presets folder in use per slicer (Bambu Studio beta included).
- **Print tab follow-up** (Lundo, 2026-12-08, built): enchantments fold to the picked ones plus "Show all enchantments (N)" past 8 (open or folded remembered per device). An enchantment that prints the support interface in a second filament (no gap) adds a **Support material** box: Interface only (default) or Base and interface, and which slot prints it (support filaments first: PVA, BVOH, HIPS, breakaway). With none loaded it warns and plans one into an empty slot, with "Load … into … before printing". The project gets `support_interface_filament` (and `support_filament` for base too) as the slot's 1-based number. Each slot has a **Preset** column: Balanced (or the ★ default) first, then its variants; a slicer without that variant uses the default. Unchecked "Also add these filament presets", the slicer shows the project's presets while it's open but keeps nothing; only the project file is written (in SpoolBook's own `projects` folder).
- **Support interfaces that know the printer** (Lundo, 2026-12-08, built): Lore `core/added/support-interfaces.json` lists which material makes a clean interface for which (PLA ↔ PETG, PETG for ABS/ASA, support filaments made for PLA/PETG, PVA/BVOH, HIPS), each with a level and source; `core/added/printer-traits.json` adds facts the slicer profiles lack, by catalog id, laid under the catalog entry (the SPARKX i8 has `mixed_temps: false`: all four filaments sit in the heated channel). A printer record can override `mixed_temps`. The interface picker lists fitting slots first (✓) and greys out the rest with the reason; on a printer that can't mix temperatures only same-temperature support filaments fit.
- **What a feeder can take** (Lundo, 2026-12-09, built): Lore `core/added/feeder-limits.json`, separate from bonding: per unit, what its automatic path can't feed, what its maker doesn't recommend, fiber fills that wear it, and materials it takes only dried. First entries: Bambu AMS and AMS lite, from Bambu Lab's wiki (filament guide, AMS lite FAQ, TPU guide). ACE, CFS, MMU, AMS 2 Pro/HT: none yet ("check the manual"). A filament named for a unit ("TPU for ACE") counts as fit for it. Interface pairs cite Prusa's Knowledge Base (combining materials, PVA/BVOH, HIPS) and Lundo's tests; PETG under ABS/ASA is conditional. Sources are makers' own pages only (Lundo, 2026-12-09): tinkeratlas.com is not used. Print setup shows the reason on the slot and points to the spool holder or port. Later: use drying records and box humidity for the dry-first check, and the same check when loading or moving a spool into a slot.
- **One nozzle temperature** (Lundo, 2026-12-09, built): on a printer with `mixed_temps: false` (SPARKX i8 QuarTeks, and future heads like it), Print setup works out the nozzle range every filament in the project shares (makers' data-sheet ranges first, else the catalog's), picks the main filament's own temperature kept inside it (you can nudge it), and limits flow to what the slowest filament melts there (its max flow scaled to 60% at the bottom of its range: a rule of thumb until Attune has numbers for the pair). The project sets every filament to that temperature and flow. No shared range: a warning. Later: Attune results for the printer and pair win; cooling per temperature. Creality's announced "Hyper Support" is matched by name; it gets a catalog entry and data once Creality publishes them (no deals until then).
- **Open at the top** (Lundo, 2026-12-08, built): the Open buttons, the add-to-slicer box and a one-line summary sit beside "1. Choose printer" and stretch to the same height; on narrower windows they sit under it and stay pinned at the top, and on phones they're a bar at the bottom. Print setup tabs use the window's width (up to about 1600 px) with the About panel on the right.
- **Panel help** (Lundo, 2026-12-08, built): each Presets tab has a short "About" with 2–3 steps, as a side column on wide screens (folds to a "?", remembered per device) and an "About this tab" line on phones. The text lives in `app/src/help.ts` so it can feed a Help page later.
- **Transmogrify from the Print tab** (Lundo, 2026-12-08; built 2026-12-09): a **Start from** choice at the top of Print: **New empty project** (today's behaviour) or **Existing project (.3mf)**, from a file or a recent one. SpoolBook reads its plates, objects, printer, process and filament slots, then applies the printer, process, enchantments and slot filaments (with presets) picked below.
  - **The file's own print settings stay by default** (Lundo, 2026-12-28, built): step 2 starts on "The file's own settings" and every process setting in the project goes to the new printer, with enchantments on top. A pulldown offers the printer's own processes instead; the settings the project lists as changed for the model (`different_settings_to_system`) still come along unless unticked. On another printer, speeds, accelerations and jerks are lowered to its limits, and settings that describe the printer (arc fitting, height slowdown, timelapse…) stay the printer's. Filament numbers follow the slot map, and Bambu Studio's and Orca's names for the same setting are both written. Changes to filament and printer settings stay behind and are listed. Post-processing scripts are never carried over. Enchantments picked for a new project aren't applied to an existing one. **Compare settings…** (built) lists every setting where the file, the printer's process and the new project differ; clicking the file's or the printer's value uses it for that setting, over enchantments.
  - Filament mapping: old slots to new by material, then color, in a table you can change.
  - Keeps models, plates, per-object modifiers, paint and color assignments.
  - Warns about what doesn't carry over: an object bigger than the new bed, more colors than slots, per-object settings the target slicer doesn't know, a different nozzle size.
  - Always writes a **new** file ("<name> · transmogrified for <printer>.3mf", next to the original or in the library) and never changes the original, then opens it in the chosen slicer.
  - How (built): only `Metadata/project_settings.config` is replaced (built the same way as a new project), the model is marked as the target slicer's, and anything sliced for the old printer (plate G-code, slice results) is left out. Every other file is copied as it is. The new project has exactly one filament per slot of the original, in its order, because painted faces and objects point at slots by number. A slot whose filament has no preset to build on gets a generic one, so the numbers still line up. A support material the original didn't use goes last. If the original's folder can't be written to, the copy goes into SpoolBook's projects folder. On a phone through the Hub it's off, since the files are on the computer.

## 6a. Interoperability

SpoolBook's own files stay the source of truth. These are import/export bridges, roughly in priority order.

| Standard | What it is | SpoolBook support |
|---|---|---|
| **Spoolman** + **SpoolmanDB** | Open-source spool inventory server with a REST API, used by Moonraker, OctoPrint and Home Assistant. SpoolmanDB is its community filament database. | Two-way sync of spools and filaments; import SpoolmanDB as a catalog source (see Barcodes and the filament catalog) |
| **Open Filament Database** | Community catalog of brands, filaments, colors, sizes and barcodes (MIT) | Main catalog source for colors and barcodes; share back via its web editor |
| **OpenPrintTag** | Prusa's open NFC spool tag standard (2025), shipping on Prusament spools | Read and write tags: tap a spool to add it to the Stash or load it on a companion |
| **OpenSpool** | Open NFC tag format popular with Bambu AMS users (ESP32 readers) | Read and write |
| **TigerTag** / **OpenTag** | Other open NFC filament tag formats, some on retail spools | Read, write if simple |
| **Bambu / Creality CFS / Anycubic ACE RFID** | Vendor spool tags, read by the printer | Read-only via Scrying (the printer reports what it read) |
| **OrcaSlicer / Bambu Studio presets** | JSON presets | Native (casting) |
| **PrusaSlicer INI** | INI presets and config bundles | Export, later import |
| **3MF** | Project format | Native (artifacts) |
| **CSV** | Spreadsheets | Import and export reagents, spools and attunements |

NFC reading and writing on desktop needs a USB NFC reader. The main route will be a phone app (below).

**Spoolman, in order:** (1) import from a Spoolman server's API or its export, mapping vendors, filaments, spools, locations, prices, lot numbers, comments and `extra` fields; (2) export back in the same shape; (3) optional live two-way sync with a Spoolman server, so weights Moonraker or OctoPrint report there show up in SpoolBook; (4) Spoolman as the spool backend (§3b), for people who want SpoolBook's extras on top of the Spoolman they already run.

**Filament used, from the printer.** When printer connections arrive (Scrying), SpoolBook reads how much filament each print used and takes it off the loaded spool: Klipper printers through Moonraker (its print history and job filament totals, and Moonraker's own Spoolman link where set up), and likewise through each other printer route that reports it (Bambu LAN, OctoPrint, PrusaLink). With a Spoolman backend, Moonraker already reports there, so SpoolBook just reads it and never counts the same print twice. Plus CSV import and export of filaments, spools, costs and the Journal, the easy way in for people tracking filament in a spreadsheet. Later: check whether SimplyPrint's filament manager API allows sync. Comes with the Hub.

### Runes: NFC tags and the phone app

In SpoolBook, an NFC spool tag is a **rune**, and writing one is **inscribing** it.

- **Read:** tap a spool to identify it, add it to the Stash, or load it onto a companion slot.
- **Inscribe:** write a tag in any supported format (OpenPrintTag, OpenSpool, TigerTag/OpenTag), including your own blank stickers for spools that came without tags. The tag holds the reagent and spool id, plus that format's standard fields (material, color, temperatures, weight).
- **Phone app (SpoolBook Runes):** built from the same Tauri 2 codebase for iOS and Android using Tauri's NFC plugin. It focuses on runes: scan, inscribe, quick spool edits (remaining weight, location). It reaches the library either through the same cloud folder or by pairing with the desktop app on the local network (QR code).
- Tag hardware to confirm per format: NTAG215/216 stickers (OpenSpool) and ISO 15693 / ICODE SLIX2 (OpenPrintTag). iPhones can read and write both through Core NFC. Android support is broad.
- **Desktop USB readers:** supported through PC/SC (Rust `pcsc` crate, built into macOS and Windows). Reader choice matters: ACR122U-class readers handle NTAG (OpenSpool) but not ISO 15693, so OpenPrintTag needs an ISO 15693-capable reader such as the ACR1552U. A tested-readers list will live in the docs.
- **Vendor-native runes (verify per printer):** where a printer's own tag format is open, SpoolBook inscribes that format so the printer reads third-party spools natively. Anycubic ACE tags are reported to be plain NTAG, and Creality CFS tags have been decoded by community tools. The SPARKX i8 uses the same RFID format as the i7, but its reader is an optional add-on, so it is modeled as a **mod** on the companion: either the standalone Creality RFID reader, or a **CFS Lite**, which has the reader built in. A mod declares the capabilities it grants (`grants: ["rfid:creality"]`), and native runes are only offered when some equipped mod grants them. Bambu tags are cryptographically signed, so SpoolBook will **not** create or clone them. Instead, a tap on your own rune sets the AMS slot's filament over the local network (the OpenSpool approach; likely needs LAN / Developer Mode).
- **Ideas for tags (Lundo, 2026-12-07):**
  - **Bambu spools, for tracking only.** Bambu chips are MIFARE Classic, which iPhones can't read; the A1's AMS Lite already reads them and reports each tray's tag serial and tray id over the local network. Through Bambu LAN (Scrying), SpoolBook links that serial to the spool, so a Bambu spool is recognized whenever it's loaded. A USB reader or an Android phone can also read the serial. Reading the chip's sectors (keys derived from the serial) and writing Bambu tags stay out, per the rule above.
  - **Tag templates instead of clones.** For open, unsigned formats (OpenSpool, TigerTag, Anycubic ACE), save what a tag says as a template ("Anycubic PLA Basic Red"), then write it to a blank chip for another spool with that spool's own brand, color and temperatures filled in. Signed or locked maker tags (Bambu) are never copied; a Bambu printer gets the spool's filament set on its slot over LAN instead.
  - **Rewrite for the printer it's going into.** When a spool with a chip is loaded into a feeder that reads a different format (an OpenSpool chip going into the ACE), Smart Scan offers "Rewrite for this printer": the ACE format with the nearest valid Anycubic SKU for the material, and the spool's real color and temperatures. The chip's serial (UID) is fixed by the chip and is what SpoolBook tracks, so nothing needs padding into the maker's fields. Optional, per Workflow: write it back to OpenSpool when it's unloaded. Formats overlap on the chip (ACE raw pages from page 4, NDEF from page 4), so a chip holds one format at a time; on NTAG215/216 the spool's SpoolBook id can also go in the user pages after the ACE block as a backup.
  - **More formats over time:** OpenPrintTag (NFC-V), Creality CFS (needs a USB reader or Android), Snapmaker and Qidi as they're documented.
- Platform order: **iPhone first** (Lundo's phone), then Android.
- Distribution: iOS needs an Apple Developer account ($99/year) for TestFlight or the App Store. Android can be side-loaded for free, or published on Google Play ($25 one-time).

### Barcodes and the filament catalog

Goal: add new spools as you unbox them with one scan, mark them used up the same way, and pick from a brand's **real** named colors instead of guessing.

**Scanning**

- **Desktop:** a USB or Bluetooth handheld barcode scanner types the code followed by Enter, like a keyboard. The app keeps a "Scan" box listening, so no driver or plugin is needed. Webcam scanning is a later option.
- **Phone:** the Runes app scans barcodes with the camera (Tauri's official barcode-scanner plugin) as well as NFC tags.
- Codes are UPC-A, EAN-13 and EAN-8. All are stored as a normalized 14-digit **GTIN**.

**What a barcode identifies.** A GTIN identifies a *product package* (brand + line + color + spool size), not one physical spool. Every 1 kg Inland PLA+ Black shares a code. So:

- **Unboxing:** scan → "Add 1 spool" (or ×N) of that reagent and color to the Stash.
- **Used up:** scan → if you own one open spool of it, mark it empty. If several, pick one (oldest open spool first). For exact per-spool tracking, put a rune (NFC) or a printed SpoolBook QR label on the spool when adding it. QR labels are the cheap option and any phone camera reads them.
- **QR codes** printed on spools or boxes usually hold a product link. SpoolBook matches the link (or the product id in it) the same way as a barcode.
- **Shop mode:** a full-screen scan loop for unboxing a delivery. Each scan adds a spool with a big confirmation and Undo. In remove mode each scan marks a spool used up.
- This needs **individual spools** (`stash/spools/<spool-id>.json`), built in step 2:

```json
{ "id": "sunlu-petg-black-3", "reagent_id": "sunlu-petg", "color": "Black",
  "weight_g": 1000, "spool_weight_g": 160, "remaining_g": 652, "gtin": "00012345678905",
  "added": "2026-12-01", "opened": "2026-12-03", "dried": "2026-12-05", "emptied": null,
  "location": { "companion": "a1-combo", "slot": 2 } }
```

  The id is the filament, the color and a number. New spools take the next free number, and the save is refused if another computer took it first, so the next number is tried. Size, empty-spool weight and barcode come from the catalog package when known. **Weigh** takes a kitchen-scale reading minus the empty spool. **Used up** keeps the spool as history. Libraries made before this counted spools per color (`spools` in the stash filament); those become individual spools when you choose "Track them one by one" or edit that filament's counts, and the count is set to 0.

**Data model additions** (reagent §4.1):

```json
"colors": [{
  "name": "Black",
  "hex": "#111111",
  "hex_source": "manufacturer",
  "packages": [{ "weight_g": 1000, "spool_weight_g": 180, "gtin": "00012345678905" }],
  "catalog": { "ofd": "inland/PLA/pla_plus/black", "spoolmandb": "inland_pla+_black_1000_175_plastic", "openprinttag": "<package uuid>" }
}]
```

- `hex_source` is `manufacturer`, `community`, `measured` or `user`, shown as a small badge so people know how far to trust a swatch.
- `catalog` links the color to entries in the community databases below, for updates and for submitting back.

**Lookup order when a code is scanned**

1. Your own library (codes you've already scanned or entered).
2. The bundled catalog in the Lore (offline): barcodes and colors imported from the community databases below.
3. Optionally, online lookup in the Open Filament Database API (setting, off when offline).
4. Unknown: "What is this?" The user picks brand, product and color once, and SpoolBook remembers the code. It then offers to **share it back** (below).

General UPC lookup services are not used: they're paid or rate-limited and have poor filament coverage.

**Community filament databases** (all MIT, checked 2026-12-01)

| Database | What it has | How people contribute |
|---|---|---|
| **[Open Filament Database](https://github.com/OpenFilamentCollective/open-filament-database)** (Open Filament Collective, facilitated by SimplyPrint) | Brands → materials → filaments → color variants (`color_hex`) → sizes, with optional `gtin`/`ean` per size, plus stores. Static REST API and bulk JSON/SQLite downloads. About 35,000 data files; barcodes on roughly 4,000 so far. Inland is present, with few barcodes yet. | Web editor at openfilamentdatabase.org. Sign in with GitHub (PR from your fork) or SimplyPrint (PR opened by their bot, credited to you, no GitHub account needed, rate-limited per IP). Validated in-page before submitting. |
| **[OpenPrintTag database](https://github.com/OpenPrintTag/openprinttag-database)** (Prusa-led) | Brands, materials (`primary_color.color_rgba`), and **packages**: physical products with GTINs (about 19,000 per its README). A package's id is derived from brand + GTIN. The OpenPrintTag NFC format also carries `gtin`. | GitHub PR (web editor, a local UI editor, or YAML). Asks for GTINs when available. |
| **[SpoolmanDB](https://github.com/Donkie/SpoolmanDB)** (Spoolman's catalog) | Per-manufacturer JSON: name, material, density, weights with **measured** empty-spool weight, diameters, temps, colors with `hex`, finish and translucency. No barcode field. Compiled to one `filaments.json`. | GitHub PR only: one manufacturer per PR, **source links required**, no AI-generated values, spool weights must be weighed, and scraper scripts aren't accepted (data only). |

Plan: import Open Filament Database first (widest data, has barcodes and sizes), merge OpenPrintTag packages for more barcodes, and use SpoolmanDB for measured spool weights. Imports are scripts **we** run and review, written into `lore/community/` with source and retrieval date, and shipped with Lore updates. The app itself never scrapes manufacturer sites: scrapers break, some sites forbid it, and store-page hex values are often marketing renders.

**Share back (the CDDB idea)**

When a user enters something the catalog doesn't have (a new barcode, a missing color, or a measured empty-spool weight: when a spool is marked used up, SpoolBook can ask "Put the empty spool on a scale?"), SpoolBook offers to submit it to the community databases, so the next person's scan just works.

- **Opt-in and reviewed every time.** SpoolBook shows exactly what would be sent and to which database. Nothing is sent automatically, and it can be turned off for good.
- **Only real data.** Each value carries where it came from: "scanned from the spool in hand", "weighed on a scale", "copied from <URL>". Values SpoolBook estimated or defaulted are never submitted. This matches SpoolmanDB's and the others' rules.
- **Routes, per database:**
  - Open Filament Database: hand off to its web editor (best case prefilled; verify whether it accepts prefill), where the user signs in with GitHub or SimplyPrint.
  - OpenPrintTag and SpoolmanDB: open a GitHub pull request from the user's own account (GitHub device sign-in), with the change and source links already written in that project's format. Or export the file for the user to submit themselves.
- SpoolBook never submits under a shared SpoolBook account, so credit and responsibility stay with the person who did the work.
- Before building: read each project's current contribution rules again, and tell the maintainers what we're planning (an app sending PRs to them should be welcome, not a surprise).
- Later, a Guild or a Sanctum server can share learned codes inside the team right away, while the public submission is pending.

**Color picker.** When adding filament of a known brand, show that brand's named colors as swatches with their `hex_source` badge, filtered by material and line, plus "custom color". Later in the phone app: "match color" from a photo of the spool next to a printed reference card (cameras aren't accurate enough without one), saved as `measured`.

### Portals: model sites (import into the Vault)

Each model site is a **Portal**. SpoolBook shows the site's **live pages and live data**, never scraped copies. Details to verify per site when built.

> **Built, first step (2026-12-16):** Catalog › **Model sites** (desktop): MakerWorld, Printables, Thingiverse, Thangs, Cults3D and MyMiniFactory, plus any pasted link. Each opens in its own SpoolBook window (the site's own pages; they get no access to SpoolBook's commands). Links that open a new window open in the same one, and Back, Forward, Reload and Home are on the Model sites page. A download is saved to the app's `site-downloads/<site>/` folder and opens Add model with the model page as its source link. Phones open the site in the browser. Not built yet: API portals, per-portal sign-in settings, combined search, source update checks.

**Supported portals (first set)**

| Portal | Route |
|---|---|
| **Thingiverse** | Official API |
| **Cults3D** | Official API |
| **MyMiniFactory** | Official API |
| **MakerWorld** (Bambu) | Live site in the portal window |
| **Printables** (Prusa) | Live site in the portal window |
| **Makeronline** (Anycubic) | Live site in the portal window |
| **Creality Cloud** | Live site in the portal window |
| **Nexprint** (Elegoo) | Live site in the portal window |
| **Thangs** | Live site in the portal window |
| **Any site** | Drag in a downloaded file, or paste a link to attach it as the source |

If a site later publishes an official API, its portal moves to the API route.

**Preferences → Portals**

- Turn each portal **on or off**.
- **Sign in** per portal: an API token for API portals, or a normal site login inside the portal window (cookies kept per portal and per wizard).
- Choose which enabled portals take part in **combined search**.
- Credentials and sessions live in the OS keychain and the app's local profile, never in the synced library.

**Searching**

- **Single portal:** opens that site's own live search page in the portal window (or SpoolBook's results view for API portals).
- **Combined search:** API portals return results straight from their APIs into one merged list. Live-site portals each open their own search page for the same query in tabs beside it. Nothing is scraped.

**Importing**

- API portals: an *Add to Vault* button on each result.
- Live-site portals: you click download on the site as usual, and SpoolBook catches the file and creates a new artifact, or a new revision of one it recognizes from the same model page.
- Printer-brand sites often offer ready-made `.3mf` projects for their printers. SpoolBook imports those as a revision already imbued for the matching companion, ready to Transmogrify.

**Source link and updates**

Every imported artifact keeps its **source**: portal, model page URL and model id, designer, license, file names and dates, and the import date. Then:

- **API portals:** SpoolBook checks watched artifacts for updated files on a schedule you choose and shows "Update available." Accepting it imports the new files as a **new revision** on the artifact's `upstream` branch, with the designer's change notes when the site has them. Your own edits stay on their own branch.
- **Live-site portals:** *Check source* opens the model's page in the portal window, and **Check all sources** opens every watched model page from those portals as tabs, so you can skim them in one sitting (with a reminder schedule you choose). Downloading from a page is recognized as an update to the same artifact and offered as a new revision on `upstream`.
- The Vault shows the license clearly and **warns when a NonCommercial model is sent to a farm** or tagged for selling.

### Print farm software

SpoolBook is not a farm manager (no job queues or scheduling). It should feed them well-tuned files and filament data, and pull back what was printed. API details to verify per product when this is built.

| Software | Type | Integration |
|---|---|---|
| **SimplyPrint** | Cloud farm manager, multi-brand, has a public API and filament/NFC management | Push imbued `.3mf` files and filament definitions; sync spools; pull print history into the Vault ("printed on") |
| **Printago** | Cloud farm manager, strong Bambu focus | Push imbued `.3mf` and presets; pull job history |
| **Bambu Farm Manager** | Bambu's local farm tool | File handoff (imbued `.3mf` with Bambu presets) |
| **Prusa Connect** | Prusa's cloud | File handoff; spool data via OpenPrintTag |
| **OctoPrint / FDM Monster / Moonraker (Mainsail, Fluidd)** | Open source, self-hosted | Upload files; spools through Spoolman; status through Scrying |
| **Obico** | Failure detection (open source, self-hostable) | Read print outcomes to mark artifact revisions as tested or failed |
| **3DPrinterOS, AutoFarm3D** | Commercial farm / education platforms | Later, file handoff first |

The farm connector is another output target next to "cast to slicer" and "imbue `.3mf`": **send to farm**.

## 6b. Incantations: sliced files, G-code tools and sending jobs (future)

A sliced file (`.gcode`, Bambu `.gcode.3mf`, Prusa `.bgcode`) is an **Incantation**: the exact words spoken to a printer. Incantations are stored in the Vault under the imbuement that produced them.

### Getting sliced files back into SpoolBook

1. **Watched folder:** export G-code from the slicer into SpoolBook's inbox folder. It's matched to its imbuement by the metadata SpoolBook embedded in the `.3mf`.
2. **"Print" to SpoolBook:** SpoolBook runs a small local print-host endpoint that speaks the OctoPrint upload API. Add it in the slicer as a physical printer / print host ("SpoolBook"), and the slicer's *Send* button delivers the file straight into the Vault.
3. **Post-processing hook:** Orca-family slicers can run a post-processing script after slicing. SpoolBook can install one that copies each result into the Vault.

### The Scriptorium (G-code tools)

The **Scriptorium** is SpoolBook's G-code workshop:

- **Cantrips:** saved, reusable G-code snippets, like small spells. Built-in ones cover the common jobs, and you can write your own:
  - Pause at a layer or height to insert magnets, nuts or bearings (with optional park position and a reminder message)
  - Filament or color change at a layer
  - Temperature or fan change at a height
  - Beep, light flash or camera snapshot
- Cantrips are written once and rendered per firmware flavor from the Lore (Klipper `PAUSE`, Marlin `M600`/`M0`, Bambu `M400 U1`...), so one "Pause for magnets" works on every companion.
- **Insert by height**, picked in a layer preview, and saved with the imbuement so it's **re-applied automatically** when the artifact is re-sliced.
- A layer-by-layer preview with the inserted cantrips marked, plus a plain-text view for direct edits.
- Output: export the modified file (before direct printing exists), or send it to a printer.
- File formats: plain G-code first. Bambu `.gcode.3mf` needs its checksum files rebuilt after edits, and Prusa binary `.bgcode` needs decoding and encoding. Both are handled before those printers are supported.

### Sending print jobs

Built on Scrying's printer connections, for companions that allow it:

| Printers | Route |
|---|---|
| Klipper / Moonraker (incl. SPARKX i8 with local web interface) | Upload and start through the Moonraker API |
| Anycubic Kobra S1 / S1 Max, stock firmware | Community reports (Lundo, 2026-12-04) say OrcaSlicer can send jobs to a stock S1 Max by its IP with Orca's standard Klipper (Moonraker) host setting; to test on Lundo's stock S1 Max before relying on it, read-only first. Community firmware for the S1 Max opens full Klipper access including ACE data; SpoolBook supports it as an opt-in, experimental route and never asks people to flash it. |
| OctoPrint | Upload and start through its REST API |
| Prusa | PrusaLink |
| Bambu (A1...) | Local network file upload + start command; likely needs LAN / Developer Mode |
| Anycubic Kobra S1 / S1 Max (LAN Mode) | Status, temps, ACE slots (material, color, remaining), camera, pause / resume / stop over the local MQTT broker. Starting a file **already on the printer** is reported to work; **uploading files over LAN is not** (community findings, Dec 2026). Until that changes, send through Anycubic Slicer Next or USB, and SpoolBook still does everything else |
| Farm software | Through the farm connectors (§6a) |

Before starting, SpoolBook checks the job against the companion's current state: correct nozzle equipped, the right reagents loaded in the right slots (via Scrying or runes), and any open Chronicle issues. A print is never started without the user confirming.

### Printer monitor (Scrying, first version, 2026-12-06)

**Printer monitor** (My workshop, and the phone's Printers tab) shows every printer that has live status set up, read through this computer; phones read through the Hub and never talk to printers themselves. Read-only: nothing changes what a printer does.

- **Setup:** a printer's Edit has **Live status**: Off, or Klipper (Moonraker), including Anycubic printers on the community Rinkhals firmware. The address is typed, or left blank to follow the one Find on my network linked; **Test** asks the printer before saving. Stored as `scrying: { kind, host? }` on the printer record.
- **Each card:** state (idle, printing, paused, finished, cancelled, error, can't reach it), file, progress bar, layer, time in and left with the finish time, grams used of the total, nozzle, bed and chamber temperatures, the printer's own filament slots (ACE through Rinkhals' `mmu` object: material, color, name, active slot) beside the SpoolBook spool loaded in each, the file's picture, a camera snapshot that refreshes, and recent prints from the printer's history.
- **Reading:** only while the page is open, every 3 seconds, all printers at once; answers under 1.5 s old are shared, so a phone and the desktop together don't double the traffic. `crates/spoolbook-scrying` turns each kind of printer into one shape; `spoolbook scry <address>` reads a printer once from the command line.
- **Finished doesn't stick (built Dec 7):** Klipper keeps saying `complete` (or `cancelled`) until the next print starts or the file is reset, so the monitor would say Finished for days. SpoolBook notes when it first saw the print end and, by the library's rule, shows Idle with "Last print finished 2 h ago". **Bed cleared** on the printer's screen does it right away. **Since 0.5.0** (`finished.rs`, Hub Settings › Plates and pictures) one rule holds for the whole library: when the camera sees an empty plate (default; printers without the plate check use the time), after a set time (default 30 min, or until the next print), or whichever comes first. The Hub works it out and **Bed cleared** counts on every device. The printer's own `state` still goes out unchanged beside `ended`, so older phones and the print records keep working. Time alone never counts as an empty plate: a slicer's job set to start by itself then opens the Start print sheet instead. Nothing is sent to the printer; resetting the printer's own file (`SDCARD_RESET_FILE`) could be an option later.
- **Next:** Bambu (local connection with the access code; status, AMS, camera; commands only with Developer Mode, opt-in), then the filament a finished print used as a suggestion on the loaded spools, print records (§6f), notifications, and pause/stop with a confirm.

### Monitor layout and the filament map (Dec 2026)

Printer setup for many heads (Lundo Dec 15; built Dec 16): Printers › Edit has one "Heads and nozzles" section. "How it prints" picks the kind (`Companion.head_kind`): one head with one nozzle, one head with two nozzles (`dual`: H2D; both nozzles in one head, taking turns, so they never print at once; the monitor draws one head outline round both), independent heads (IDEX with copy/mirror modes, an H2D), tool changer (U1, MX Pro, XL), one nozzle with a channel per filament (`nozzle_channels`, SPARKX i8 = 4), INDX (Bondtech: one smart head that docks thin induction-heated nozzle tools, each with its own filament, e.g. on a Prusa Core One, typically 4 to 8; stored as one "head" per tool so feeds map to tools), or a nozzle changer (usually one head with one nozzle mount, its nozzle swapped from a rack of spares; set what is on the head now, spares on the Nozzles and plates card). `heads` counts nozzles that print and each feed maps to one of them; the kind says how they sit (one head or several, moving on their own or not). A two-nozzle head with a changer is a later combination. IDEX is not INDX: IDEX is two full heads on their own carriages with copy and mirror modes.

Independent heads also covers two newer layouts (Lundo, Dec 15), both set as "Independent heads" with their head count, no new kind needed: (1) four full heads sharing one X rail on a Cartesian bed slinger (Co-Print), IDEX widened to 4; (2) a CoreXY-style printer with two heads, each on its own linear rail driven by induction motors, where each rail moves as a whole along X. Later, when such a printer reports it: which heads are parked, copy/mirror or multi-copy mode, and each head's position. Both can print with several heads at once, so the monitor should light every active nozzle and show progress per head when reported (today it marks one active nozzle). Catalog entries for them only from maker data. Then the head count (2 to 9) or the channel count, and per head the nozzle that sits on it now: size, type (brass, hardened steel, stainless, tungsten carbide, ruby, plated copper) and high flow, so sizes can differ head by head. Each head shows which feeds (or which slots of a shared box) reach it. Saving matches each pick to a nozzle you own or adds one to the gear list, and writes `installed.nozzles`; "Other nozzle sizes you own" keeps the spare-size chips. The monitor's size badge and nozzle tooltip read the head's nozzle; a loaded abrasive filament (the filament's Abrasive flag, or CF/GF/metal/glow/wood in its material) on a head whose nozzle is known to be brass or copper gets a warning on the filament map and in Start print. Still planned: the wrong-nozzle check per extruder against the sliced file, preset choice per nozzle, the INDX dock and nozzle changer rack drawn on the monitor (head plus a dock strip, swap animation), IDEX copy/mirror mode shown when reported, and nozzle size reported by the printer.

- **Print box** carries the status (stage, percent, layer, progress bar), the file, confirmed options, time left with the finish time, time printing and grams. On phones it sits right under the camera, and a slim sticky bar (percent, layer, time left) shows once it scrolls away. The Temperatures box is temperatures only; printers with no chamber sensor (Bambu A1, A1 mini, P1P, P1S, any printer marked open-frame) show no chamber reading.
- **Filament map:** the nozzles across the top (each with its name and a temperature line that is always there, "off" when not heating; the drawing goes grey, orange, red as it heats and pulses while it climbs to target). Feeders below, slots in two columns around a center alley with the spools on the alley side (phones: one column, alley on the left). Slot cards: material and amount left, then filament name and color, then the label code or "not linked".
- **Lines:** every loaded slot has a short strand leaving the bottom of what's wound on the spool. The slot loaded in a nozzle runs a line in its color up that nozzle's lane in the alley into the nozzle, whose tip takes the color. Printing: the line flows and the spool turns. A filament change pulls the old line back to its spool, then runs the new one up. Reduced motion: no movement, color only.
- **Several nozzles:** each nozzle has its own lane, so every loaded nozzle stays connected; lines turn toward their nozzle in an order that never crosses. Feeders say which nozzle they go to (the printer's Feeds `head`). Shown with `Live.nozzle_slots` (the slot loaded in each nozzle) and `Live.active_nozzle` (the one printing; the others are drawn dimmer).
  - Bambu H2D: two nozzles; each AMS (and each external spool) feeds the left or right one. Reading per-nozzle slots from the printer's report is still to do (verify against OpenBambuAPI and a real H2D report).
  - Snapmaker U1 and other toolchangers (Klipper toolchanger, Prusa XL): one feed per tool, all loaded at once; per-tool slots from Moonraker's toolchanger/extruder objects, still to do.
  - IDEX and multi-tool Klipper: the same lanes, from the printer's tool list; an unknown slot-to-nozzle mapping draws to nozzle 1 until the printer says.
  - **One spool per nozzle** (U1, InfiMech MX Pro's 8 holders): the holders sit two to a row around the alley like a loop, the first half down the left and the rest up the right, so with lanes in nozzle order no line crosses. On phones they're listed in nozzle order with the lanes the other way round, again with no crossings.
  - **Up to 9 nozzles fit across the top:** more than 4 get narrower columns, and on phones they show as numbers, with only the current temperature when there are more than 4. The full name and temperatures are in the tooltip.
  - **Nozzle size** sits on each heater block (.2, .25, .4, .6, .8), taken from the nozzle installed on that head in SpoolBook (Printers › Edit › gear). Still to do: the size the printer reports (Bambu sends a nozzle diameter), and nozzle changers (H2C-style, two heads plus a rack): the mounted nozzle on its head and a strip showing the nozzles waiting in the rack.
  - **Channel nozzle** (Creality SPARKX i8 QuarTeks: four filaments in their own channels inside one heated nozzle, meeting only in the last millimeter): drawn bigger and see-through. Each loaded slot runs around its side of the nozzle, in at the top and down its own channel to the one tip. All four stay drawn (parked ones dimmer); the one being pushed is bright and flows, the tip takes its color, and a little gear turns a quarter step on each change (about the 1 s gear flop). Slot N = channel N. `Companion.nozzle_channels` sets it; the SPARKX i8 defaults to 4. Because all four sit in the heat, a warning shows under the nozzle when the loaded filaments' nozzle ranges have no temperature in common (PLA with PETG).
  - Lay out what the printer reports and how its feeds are set up, never from a model name: one nozzle with a shared unit gets the alley; one spool per nozzle gets the loop; several nozzles sharing units get grouped feeders, each with its "to nozzle N" lane.
  - Preview fixtures: A1 (AMS + spool holder), S1 Max (ACE), H2D (two nozzles), U1 (four tools), MX Pro (eight tools).

## 6c. Scrying glass: cameras

The companion's page can show a live camera view:

- **Printer cameras:** Bambu LAN camera, Anycubic LAN camera (H.264, on demand; turns the chamber light on), Moonraker webcams (crowsnest / mjpg-streamer), OctoPrint webcam, Creality and Anycubic cameras where a local stream is available.
- **Standard cameras:** any IP camera speaking **ONVIF** (auto-discovery on the local network), **RTSP**, **MJPEG** or **HLS** URLs, and USB webcams on the same computer.
- A camera can be attached to a companion or to a party (a room camera watching several printers).
- The desktop web view can't play RTSP directly, so streams go through a small bundled restreamer (such as go2rtc, MIT licensed) that converts them to WebRTC.
- Snapshots can be attached to Chronicle entries (issues, finished prints) and timelapses saved with an Incantation.
- **Through the Hub (Lundo, 2026-12-07):** the Hub (or a Familiar near the printers) pulls each camera once and shares it out, so phones, the desktop and a wall screen don't each open their own stream to the printer. Built-in printer cameras are often low quality, so any better camera (ONVIF/RTSP/USB) can be assigned to a printer instead of or beside its own.
- **Recording for QA (opt-in, per printer):** record each print (full stream, or a frame every N seconds), and **timelapses** with one frame per layer from the printer's layer-change events (Moonraker) instead of the printer's own timelapse. Kept with the print record in the model store, with a size limit and auto-delete after N days, and a keep flag for prints worth keeping (failures, client jobs).
- **Watching for failures, on your own hardware first (opt-in):** a local model looks at frames every few seconds for spaghetti, blobs on the nozzle, detached parts, and big changes such as a door or cover moving, or the bed empty mid-print. Starting points: Obico's open failure-detection model (AGPL, self-hostable, runs on a CPU), small YOLO-style detectors through ONNX Runtime (Core ML on Macs, DirectML on Windows, CPU anywhere), and a simple "this frame changed a lot from the last good one" check. An occasional second opinion from a small local vision-language model (through Ollama or similar) for odd cases. Results are suggestions: a notification with the frame, and pause only if the person turned that on for that printer (and only through printers that allow it).
- **AI Familiars:** the Hub has a switch for camera analysis, and any Familiar can offer processing time ("AI module": which models, how many cameras, GPU or Neural Engine if it has one). The Hub hands frames to whichever Familiar has room, so one small Hub plus a gaming PC or a Mac mini can watch many printers. Nothing leaves the network.
- **What watching looks for, and where results go:** spaghetti or a detached print, blobs on the nozzle, no extrusion (clog, runout), bed not clear before a print starts, first-layer problems, a door or cover open or fallen off, and smoke (an alert only, never a stand-in for smoke detectors). A failure seen at layer N becomes a suggested outcome on the print record, which feeds the filament-used share (§6e). Check each model's and dataset's license before shipping it (Obico's server code is AGPL-3.0; its model weights are checked separately). Optional accelerators: Coral, Hailo, Jetson, NVIDIA GPUs. Cameras and recordings stay on the network; room cameras are marked as such.
- **Camera watch, first version (Lundo, 2026-12-16; built):** Settings › Camera watch.
  - **Off until turned on**, library-wide. One computer watches: the Hub's by default, or "Watch from this computer instead" (`settings/camera-watch.json`: `on`, `runs_on`, `every_secs` 5–30, `sensitivity`, `plate_check`). The watching computer downloads Obico's model once (about 200 MB, from Obico's GitHub release `ml-models-2026-11-23`, SHA-256 checked, kept in its own app folder, never the library), loads it, times one picture and says how many printers it can watch at the chosen interval.
  - **Model and runner:** crate `spoolbook-watch`. Obico's ONNX model (AGPL-3.0, like SpoolBook) run with tract, a pure-Rust runner, so nothing else is installed and it runs the same on Apple Silicon and Intel Macs, Windows, Linux and a Pi. Pre- and post-processing as Obico's `ml_api/lib/onnx.py` (416×416, boxes above 0.08, overlap 0.45); its scores match ONNX Runtime's. About 0.4 s a picture on a small 4-core cloud machine.
  - **Alert rules:** Obico's own (`backend/lib/prediction.py`, `FD_1ST_GEN_PARAMS`): the first 30 pictures of a print never alert; a smoothed score (span 12) minus the camera's long-run level (7,200 pictures, kept across restarts); under 0.38 fine, over 0.78 alert, between only when 3.8× the print's own recent level; pause at 1.75× the alert level. Sensitivity scales the score (fewer alerts 0.8, normal 1.0, more alerts 1.2).
  - **Per printer** (`watch` in the printer record): watched or not (default on for every printer with live status and a camera), its own sensitivity, and **Pause the print when sure** (off by default; only through printers SpoolBook can already pause).
  - **Alerts:** the monitor shows a flashing red card under the camera with the picture and the model's boxes: **Pause**, **Ignore this print** (no more alerts until it ends), **Not a problem** (the picture is kept in `watching/false-alarms/` to tune on later; nothing is sent anywhere). After SpoolBook paused a print: **Not a problem, resume** or **Close**. Camera tiles on All cameras and the monitor list get a red border and a "Spaghetti?" label. Each alert writes a notice (kind `camera_problem`, §6g; `warning`, or `critical` once paused) that links to the printer, and clears it when the alert is dealt with. The Print log suggests 👎 for a print with an alert that wasn't marked "Not a problem".
  - **Files** (library, so every computer and phone sees the same): `watching/runner.json`, `watching/printers/<id>.json` (state, the open alert, the last 50), `watching/frames/<id>/<alert>.jpg`, `watching/feedback/<alert>.json` (what someone did, from any computer).
  - **Is the plate clear?** One **empty-plate picture per plate** (`watching/plates/<printer>/<plate>.jpg`, keyed by the plate installed in Printers › Edit). Switching to a plate that has one uses it. With none yet, Start print shows the live camera and asks "Plate empty? Take the picture"; it's never taken without that OK, because the plate setting often changes before the plate is swapped. Before each print started from SpoolBook the camera is compared with it (no model: shrunk, grey, evened out for brightness, differing patches found). It only warns: "Something may still be on the plate" with both pictures and the patches marked, or "can't tell" when the camera, bed or light moved a lot. When the light alone changed, it offers to take a new empty picture. Thin flat leftovers (a skirt, a purge line) are below what it can see.
  - **After the first real test (Lundo, 2026-12-16):** a spaghetti test on the A1 didn't alert: the failure was small in the A1's wide view. Added (1) a **watch area** per printer (`watch.area`, drawn on the live camera from the monitor): the model looks at that part only, so a small failure is bigger in the 416×416 it sees; (2) a **Camera watch box on the monitor**: state, last look, that picture's score and box count, the smoothed level against the alert line, a level line, and **Check now**, which runs the model on the camera now (on the watching computer, through `watching/tests/<id>.json` when asked from another) and shows every box, near misses (0.02–0.08) faint; (3) a new camera's normal level counts only after 360 pictures, is fixed when a print starts, and doesn't learn from pictures that look like a failure, so an early failure can't raise its own bar (Obico's servers have years per camera; a new SpoolBook camera has none).
  - **Not yet:** nozzle blobs the printer camera can't see (needs a nozzle view and a model of our own), no extrusion, first layer, layer shifts, a second opinion from a local vision-language model, frames from Anycubic LAN Mode's video (needs the Hub video pipeline), and Familiars taking watching jobs (below).
- **Familiars sharing the Hub's background jobs (Lundo, 2026-12-16; plan):** each Familiar lists what it can do: USB cameras, the camera watch (with its speed from the timing above), Bluetooth sensors, a home bridge (Apple Home, Homebridge), slicer hot folders. The Hub hands out jobs as leases with a heartbeat. A USB camera's job stays on the computer it's plugged into, and Bluetooth stays where the radio reaches; camera watching goes to whoever has room. If a Familiar stops answering, its jobs go back to the Hub or another Familiar. A Familiar sends back only results and flagged pictures. Settings › Devices shows each Familiar's jobs, with "keep this job here". The camera watch's `runs_on` is the first step: today it names one computer running SpoolBook.
- **Later, optional:** a paid cloud plug-in for people without spare hardware, clearly separate, off by default, after the on-premise tools.
- **Room cameras and room monitors (Lundo, 2026-12-07):** any camera (ONVIF, RTSP, or a USB webcam plugged into the Hub or a Familiar) can belong to a **room** (or any location) instead of a printer, to watch the whole area. A location can have **Room monitor** ticked: a screen for that room with its cameras, its temperature and humidity sensors, and a monitor box for each printer in it. Later a **multiviewer** you open on purpose (a wall screen or spare monitor): a grid of room and printer cameras with status overlays.
- **Anycubic LAN Mode camera (Lundo, 2026-12-15):** for Anycubic printers without Rinkhals. The printer starts its camera on request over MQTT and serves H.264 as HTTP-FLV on port 18088. The Hub opens it, passes it through without re-encoding, repackaged for browser playback (MSE, ManagedMediaSource on iOS 17+), to the desktop, phones and OrcaSlicer's Device tab. When Rinkhals is on the printer, its camera is used instead. The stream stops when nobody is watching.
- **Video processing on the Hub (optional, per printer):** a setting "Process video on the Hub: off / while printing / always". One camera feed per printer on the Hub (an FFmpeg sidecar, LGPL build, for H.264, FLV and RTSP; native code for MJPEG and Bambu's JPEG stream) is shared out to live viewers, **recording** (per print or continuous, segment files, size and age limits, stored in the app folder or a chosen path), **Hub-made timelapses** (a frame per layer change or every N seconds, assembled at print end and attached to the print record), and **frame grabs** for the failure watcher, thumbnails and the All cameras wall. It runs only while something needs it, decodes keyframes only for frame grabs, and uses hardware decoding (VideoToolbox on Macs) where available.
- **Timelapse videos (built for 0.5.0):** when a timelapse finishes, the computer that recorded it lines up the pictures and makes an H.264 `.m4v` beside them, once the finished picture has been added. The player shows the video first and streams it from the Hub; the pictures stay, one tap away, and are used when a device can't play the video. An older timelapse without a video gets one the first time it's opened. Hub-wide settings: make videos automatically, quality (small, standard, high), speed, length, and how the end eases out; **Change video…** makes one again with other choices. One video is made at a time. A paired phone may have a missing video made; replacing one needs the permission to delete media.
  - **Encoders:** only what the system has, so SpoolBook ships no codec: AVFoundation on a Mac, Media Foundation on Windows, and the `ffmpeg` package on Linux, ARM included (libx264, OpenH264, or the board's own encoder). A Linux Hub without ffmpeg says so and plays the pictures. The phone apps only play videos.
- **Order:** current fixes, then LAN video playback, then the Hub video pipeline with frame grabs (the failure watcher builds on it), then recording and timelapse.

### Alerts (Lundo, 2026-12-07)

The Hub decides when something is worth telling you and sends it out the ways you pick; each kind of alert can go to different places, with quiet hours.

- **What:** print finished, failed, paused or in error; camera watching saw a problem; filament running low in a loaded slot; drying done; desiccant due or a dry box's humidity climbing; a printer or Familiar went offline; the Hub itself is unreachable (sent by a phone or Familiar that notices).
- **iPhone push:** Apple only delivers push through the app maker's key, so a self-hosted Hub can't push straight to the SpoolBook iPhone app on its own. Options, simplest first: **ntfy** (open source, self-hostable, has an iPhone app; the Hub posts to a topic), **Pushover**; then SpoolBook's own push, through a small relay run by the project that only forwards encrypted alerts (opt-in, later). On iPhone, a **Live Activity** can show a print's progress on the lock screen.
- **Rules:** severity (info, warning, critical); per printer or room; who gets it (per person once guilds arrive); quiet hours that critical alerts skip; no repeats of the same alert; **acknowledge** to silence; escalation (no acknowledgement in N minutes → the next channel). Also: printer offline mid-print, room temperature out of range, storage nearly full. Room cameras get a privacy flag and can stop recording on a schedule.
- **Other ways out:** email (SMTP), Discord, Slack, Telegram, Home Assistant notifications, MQTT, and plain webhooks; the **Apprise** library (open source) covers dozens of services through one URL each, worth building on. All configured on the Hub, credentials in the OS keychain.

## 6d. Open-source tools to build on

| Tool | License | Use in SpoolBook |
|---|---|---|
| **lib3mf** | BSD | Read and write `.3mf` correctly (artifacts, imbuing, Transmogrify) |
| **Manifold** | Apache-2.0 | Fast mesh checks and repair, booleans, bounding boxes for fit checks |
| **three.js** | MIT | Plate viewer |
| **OpenSCAD** (+ BOSL2 library) | GPL-2 / BSD-2 | **Formulae** (parametric artifacts, below), run as an external program |
| **CadQuery / build123d** | Apache-2.0 | Python-based Formulae, STEP export (later) |
| **OrcaSlicer CLI** | AGPL-3.0 | **Headless slicing**: produce Incantations from an imbuement without opening the slicer GUI (later) |
| **Gridfinity generators** (OpenSCAD) | MIT | Showcase Formula set: storage bins and baseplates sized to each companion's plate |
| **Layerling** | AGPL-3.0 | Browser-based CAD for printable parts (Tinkercad-like, STEP/3MF/STL export, self-hostable with Docker). Design source for artifacts, see below |
| **Spoolman** | MIT | Inventory sync (§6a) |
| **go2rtc** | MIT | Camera restreaming (§6c) |
| **Calibration generators** (Orca's built-in tests, Ellis' PA pattern) | AGPL / GPL | Generate calibration prints whose results feed Attunement |

External programs (OpenSCAD, the Orca CLI) are invoked, not linked, which keeps licensing simple.

### Formulae: parametric artifacts

A **Formula** is an artifact whose source is a parametric model (OpenSCAD `.scad` first, CadQuery later) instead of a fixed mesh.

- SpoolBook reads the model's **Customizer parameters** and shows them as a form (numbers, sliders, dropdowns, text).
- A saved **parameter set** ("metric," "imperial," "M3 version," "fits the A1 Mini") maps naturally onto artifact **branches**. Each render becomes a revision with its parameters recorded.
- Rendering uses the OpenSCAD command line (with the Manifold backend for speed), producing STL / 3MF that flows into imbuing as usual.
- **Companion-aware parameters:** a Formula can reference the target companion (`plate_x`, `plate_y`, `nozzle_diameter`), so things like Gridfinity baseplates or tolerance tests fit each printer automatically.
- Text parameters cover common needs like embossed labels and names without opening a CAD program.

### Layerling: the Vault as a shared design store

[Layerling](https://layerling.com) is an open-source (AGPL-3.0), browser-based CAD tool for 3D-printable parts (a fork of SketchForge-3D). It works offline and can be self-hosted. It changes almost daily, so SpoolBook integrates through its **files and its shared-folder feature**, not its internals.

**What Layerling offers (Dec 2026)**

- `.lyl` design files hold shapes, sketches, CAD data, imported sources and undo history. The format isn't documented, so SpoolBook stores `.lyl` files as opaque blobs and never edits them.
- A self-hosted Layerling can share designs from a folder on disk (`LAYERLING_SHARED_PROJECTS_DIR`). Saving checks the file's revision first and refuses to overwrite someone else's newer save. It has **no logins**: anyone who can reach the server can open the shared designs.
- Exports: STL, 3MF (keeps each body's color), STEP.

**How SpoolBook uses it**

1. **Solo:** an artifact can have a `.lyl` as its **design source**. "Edit in Layerling" opens it (layerling.com, an installed copy, or self-hosted). Saves and 3MF exports into a SpoolBook watched folder are offered as **new revisions** with change notes. Body colors map onto filament slots when imbuing.
2. **Workgroup (the "Workshop"):** a guild runs a self-hosted Layerling whose shared folder is a SpoolBook-managed **Workshop folder**. Everyone designs in Layerling. SpoolBook watches the Workshop and snapshots each save into the Vault as a revision (who, when, notes), so designs get full history, branches, tags, imbuing and printing.
   - The Workshop folder is separate from `vault/`, so Layerling never writes into SpoolBook's own storage.
   - Seals still apply: sealing an artifact marks its Workshop file as checked out, on top of Layerling's own overwrite check.
3. **Sanctum bundle (later):** the Sanctum's Docker setup can include a Layerling container with the Workshop mounted, **behind the Sanctum's login**, which adds the accounts and permissions Layerling doesn't have.
4. **Later:** Layerling's local AI (MCP) interface could generate or adjust designs for a companion ("make this bin fit Sparky's plate").

**Credit and good citizenship**

- Layerling (and SketchForge-3D) are credited in `CREDITS.md`, the app's About → "Works with" page, and next to every "Edit in Layerling" button, with links to the project and its donation page.
- The name is used only to describe the integration. No Layerling logo or branding without the maintainer's permission.
- When the Sanctum bundles Layerling, it keeps Layerling's AGPL source-code link (`NEXT_PUBLIC_SOURCE_CODE_URL`) intact.
- Before shipping the integration, open a GitHub Discussion with the Layerling maintainer to share the plan, ask about a stable way to open a specific design (e.g. a URL parameter), and offer fixes upstream instead of patching around Layerling.

## 6e. Labels, scanning and the Hub

Planned with Lundo on 2026-12-01. Everything here is **optional**: nobody has to label anything, and every action still works by hand.

### Label codes

- Each labeled thing (spool, printer slot, printer, place, item) gets a short **label code**, e.g. `K7Q2MX`: 6 characters from an alphabet without look-alikes (no 0/O, 1/I/L), stored lowercase. Each label is its own record, `labels/<code>.json`: `{ "id": "k7q2mx", "target": { "kind": "slot", "id": "a1-combo", "feed": "main", "slot": 2 }, "printed": [{ "at", "address", "layout" }] }`. No `target` means a blank label. The label points at the thing rather than the other way round, so linking a label never rewrites a spool, codes survive renames, and a new code is saved as new so two computers can never hand out the same one.
- A label is a QR code plus the code in plain text. The QR holds a link, `HTTPS://<HUB ADDRESS>/L/<CODE>`, so a phone's camera app opens it. It's written in capitals so the QR can use its compact alphanumeric mode (a version 2 code, 25×25 modules, fits a 12 mm label); host names and SpoolBook's paths ignore case. The address comes from `settings/labels.json` (`address`), defaulting to the library's name plus `.local`. SpoolBook's own scanners read the code alone and ignore the address, so a label never stops working in the app.
- **Blank labels:** print sheets of unassigned codes ahead of time; stick one on and pair it on its first scan ("what is this?"), or scan a spool's product barcode and then a blank label to add the spool and label it in one go.
- **Box and spool (optional):** prints two copies of a spool's label, one for the sealed box and one kept with it for the spool when it's opened. The first scan of the spool copy can mark it opened. By default sealed spools aren't labeled; the maker's UPC adds them (§6a Barcodes).
- **Reprinting:** each printed label records the address it was printed with. If the Hub's address changes, SpoolBook lists the out-of-date labels and reprints them in a batch.

### Printing

- PDF layouts for easy-to-buy laser and inkjet sticker sheets (US Letter and A4), with "start at label N" for part-used sheets. Built in: Avery 5167, 5160, 94102 (¾ in squares, QR with the code under it), L7651 and L7160. A **test page** prints every label's outline to hold against a sheet, and per-sheet nudges (move, and spacing) are saved in `settings/labels.json` under `nudge`. Sheets whose maker doesn't publish margins (94102) are marked as a best guess.
- Label printers that have system drivers (Brother QL, Dymo) print the same PDF at the tape size. Bluetooth printers that only print from their own app (Niimbot, Phomemo) get PNGs at the right size.
- Designs: full spool label (QR, filament, color swatch, temperatures, code), compact (QR and code only, 12 mm and up), printer slot, place, and blank.

### Scanning

- **Desktop:** USB and Bluetooth barcode scanners (they type like a keyboard) and webcams. A printable handle model turns a USB webcam into a handheld scanner.
- **Phone and tablet pages** served by a Hub: iPhone first, Android supported, and a tablet "workbench" layout for a shop station. Live camera scanning needs HTTPS, so the Hub makes its own certificate that a phone trusts once; a take-a-photo fallback needs none.
- **Flows:** batch add from maker barcodes; move (spool first, or destination first then several spools); quick actions (dried today, opened, used up, weight left); look up; stocktake of a shelf or box. Every scan beeps, vibrates and can be undone.
- **Linking from the thing:** every printer, printer slot, storage place and spool shows its label code, or a **+ Link label** button. It takes the code typed in, a USB scanner read or the camera; a label already on something else asks before it moves, and a thing can be unlinked to free its label.
- **Where it lives:** the sidebar's **Tools** section holds task pages: **Bulk add spools** and the **Scan station** (move, dried, opened, used up, look up). Bulk add: scan a maker barcode and it adds a spool (or N, for multipacks); scan a blank label right after to link it, or skip labels and print them for the batch at the end. A barcode the catalog doesn't know is taught once (pick the filament and color) and kept on that color in your list as `gtins`, so every computer knows it.
- Native phone and tablet apps come later (step 7, Runes) and use the same codes and Hub connection.

### Scan, thing first (Lundo, 2026-12-08, agreed)

Replaces the phone's separate tools as the main way in; built as its own PR.

- **Start:** three big ways in: **Camera** (QR and barcodes), **NFC**, and an empty search box (faint placeholder only, never an example code). **More…** opens bulk operations.
- **Camera:** full screen with an aiming box. On a read it beeps and buzzes, freezes the frame with the code outlined, and says in words what it read ("Label RDZU4C · Anycubic PETG White #3", "Blank label RDZU4C", "Barcode … · <catalog match>"): **Next** or **Scan again**. Device settings: **Trusted scan** (skip the confirm; off by default) and **Mute scan sound**.
- **Result:** the thing, where it is and its state (sealed, open, drying, loaded in <printer> slot N, about N g left), with the actions that fit as big buttons: blank label → Link it; spool → Open, Move, Dry, Load, Use up; place (shelf, dryer, box) → **Place things here** or **Move its contents**, each with "scan several"; printer slot → what's in it, Load, Unload. **More…** for the rest.
- **Next step, its own screen:** e.g. Move → "Where to?" with the same Camera / NFC / Type-or-pick, plus recent places. Questions only when they apply: leaving a dryer → "Mark as dried?"; unloading with little left → "Used up, or back to the shelf (about 80 g)?".
- **Trail:** every screen shows this session's steps in plain lines ("Spool #7 moved Dryer 1 → Shelf A · Dried"). Each step is its own Journal entry with its own Undo.
- **Bulk operations** (Scan › More…): **Bulk move** (destination once, then keep scanning) and **Bulk add to inventory** (with QR labels, NFC tags and weighing). Room for bulk dry and stocktake later.
- **For the phone review (later):** filament views as one big list with pop-up details (no multi-panel on phones), phone tools stay in tablet mode, printer slots show the loaded filament's name and color, not only the slot's code.

### App modes and the Hub

The **Hub** is the Sanctum's first version (§7), built on the same core.

| Mode | What it does | Broadcasts? |
| --- | --- | --- |
| Folder (default) | Reads and writes a library folder: local, a NAS share, or cloud-synced. | No |
| Connected | Uses a Hub instead of a folder; keeps a local copy so it opens read-only when the Hub is away. The folder setting is kept aside, not deleted. | No |
| Hub | Serves libraries to apps, phones and tablets. Runs in the app, or installed from the app as a background service at boot (launchd, Windows service, systemd). | Yes |

- Nothing listens or broadcasts unless Hub mode is on. LAN only by default; every request needs a paired device token; tokens and the certificate key live in the OS keychain.
- **Discovery:** a Hub announces a ZeroConf (DNS-SD) service carrying its library's name and id. Each Hub takes its own host name from its library (e.g. `lundos-workshop.local`); a custom DNS name (e.g. on a UDM router) can override it for labels. Phones get the exact address from the pairing QR.
- **Without a window** (0.5.0, first step built): the desktop program started with `--service` runs the Hub and all the background work with no window, from the same settings folder. Only one program per computer does that work (`background.lock` in the settings folder); an app opened beside the service leaves it to the service. This is for a computer that never opens the window (a server, a NAS).
- **The person's own certificate** (0.5.0; `spoolbook-hub/src/own_cert.rs`, `hub_cert.rs`): PEM certificate chain and key, checked before saving (they belong together, for servers, has host names, not expired). It is chosen by the name a caller asks for. Paired phones, joined computers and Familiars trust only the Hub's own authority, so names the Hub uses itself, IP addresses and callers that name nothing always keep the Hub's own certificate, also when a wildcard covers them. SpoolBook keeps a copy (key in the keychain) or follows the two files and reads them again every hour, for a program that renews them; if the new files are bad, the older certificate stays in use. Once expired it is no longer used. A desktop notification comes daily from 14 days before. Managed only on the Hub's computer. Not yet: .pfx/.p12, getting certificates by itself (ACME, 0.5.1).
- **Closing prints without a window** (0.5.0; `runs.rs`): prints started from SpoolBook are closed, and their filament taken off the spools, by the program that does the background work, every 20 seconds while one is open. Before, the window did it, so a Hub kept running without one left prints open. The print record is saved first, so two computers on one library can't both take the filament. The same look raises the notices about printers (a print ended, paused, an error; `notices.rs`). Notices about lasting things (low spool, maintenance, restock, open too long, models to look at) still need a computer's window, and appear when one is opened.
- **Finding printers from a joined computer** (0.5.0; `network.rs`): the Hub does the looking, since it is the one that has to reach the printers, and answers with everything it and its Familiars saw. One look at a time; whoever asks meanwhile gets the same answer. Joined computers only, not phones; the switch and hidden finds are changed on the Hub's computer.
- **Files from a joined computer** (0.5.0; `spoolbook-hub/src/uploads.rs`): commands that take a file (`FILE_COMMANDS`: adding to the Vault, starting or queuing a print) never take a path from another device. The joined computer sends the file (`POST /api/files`, computers only) and gets a ticket that only it can use, for 2 hours; the Hub puts its own path in place of the ticket. Up to 1 GB a file and 4 GB waiting per computer; the folder is emptied when the Hub starts. What a joined computer may do beyond a phone is `COMPUTER_ALLOWED`. A device says itself what it is when pairing, so nothing there changes a setting or deletes.
- **Keep the Hub running** (0.5.0; `background.rs`): the app itself stays on when its window closes, and starts without one at sign-in (`--background`, from `~/Library/LaunchAgents/app.spoolbook.hub.plist`; that file being there is the switch). One program with one copy of the settings, so nothing can undo the other's changes, and desktop notifications keep working. It only stays while this computer has its Hub on and hasn't joined another. Closing the window or Quit (⌘Q) leaves it on and out of the Dock; opening SpoolBook brings the window back; **Quit and Stop the Hub** (⌥⌘Q) ends it, and so does shutting down. The system starts it again after a crash (only when it started it), not after it was quit. After an update the window opens again. macOS is told not to slow it down; the computer may still go to sleep. A copy on a disk image can't be set up. Windows uses the value `SpoolBook` in the user's Run key, Linux `~/.config/autostart/app.spoolbook.hub.desktop` (with the AppImage's own path). There, opening SpoolBook again starts a second program, which finds `without-window` in the settings folder, leaves `show-window` for the first one and ends; if nobody takes it within 4 seconds, it opens normally. Closing the window says once per run, in a notification, that the Hub keeps running. **Quit and Stop the Hub** is also in the card. At start the Hub waits for the library folder and tries every 10 seconds, because a network drive is often connected later than SpoolBook starts. Opening a library chosen before never creates a new one: a drive that isn't connected can leave an empty folder in its place.
- **Start the Hub before anyone signs in** (planned, after 0.5.0; for a computer without a screen, or one nobody signs in to): a second choice beside starting at sign-in, set up once with an administrator's password that the system asks for and SpoolBook never sees. It runs `--service` as the person's own user, never as root: a LaunchDaemon with `UserName` on the Mac, a systemd user service with lingering on Linux, a task at startup on Windows. Still one program at a time: when the person signs in and SpoolBook opens, the service hands over, and it comes back when they sign out. The keychain is locked before sign-in, so the secrets the Hub needs are copied to a file only that user can read; the page says that this is less safe, and turning the option off removes the copy. It also connects the library's network share at startup, because nothing else does before sign-in: the share's address and sign-in are part of the setup, and the Hub waits until the share is there. A Mac with FileVault still needs its password after a restart before anything can run, and the page says so. To test first: the Local Network permission for a service that isn't root, Bluetooth sensors, and Credential Manager on Windows.
- **What another device may change** (0.5.0): phones and joined computers change the everyday things: spools, filaments, places, prints, labels, models, and the shared choices for tracking, print reasons, labels, Lore, recipes, presets, Vault columns and camera watch (`DEVICE_SETTINGS` in `lib.rs`). Everything else under `settings/` is refused from another device, whatever id, kind or path it is sent with, and so is deleting any setting: the Hub itself, notifications, printer search, sensors, the model store, and anything added later. The labels' address and whether phones may delete pictures keep the value set on the Hub's computer. Per-person rights come with users.
- **Joining from another computer** (0.5.0, built): the same one-time link phones use. The Hub's certificate must match the fingerprint in the link before the code is sent, and only that certificate is trusted afterwards. The token stays in the keychain and never reaches the pages. While joined, no library folder is open on that computer and it can't be a Hub; disconnecting goes back to the folder from before. A joined computer may do what a phone may (its device kind is `computer`). Every page asks the Hub: `app/src/hubRoutes.pure.ts` says which commands go to the Hub and which are about this computer, and any other command is refused, so nothing reaches the closed library by accident. Videos, sliced files and downloads come over the same pinned connection (`hub_link_bytes`, `hub_link_save`). Hub Settings leaves out what only the Hub's own computer can set. Not yet from a joined computer: starting prints, adding models to the Vault, Trash, sensors, notifications and slicer presets that need the library. `crates/spoolbook-link`, `app/src-tauri/src/hub_link.rs`.
- **A cloud folder or a Hub** (0.5.0): a library in iCloud Drive, OneDrive, Google Drive or Dropbox suits a small setup without a Hub. With a Hub, the other computers join it and nobody else opens the folder. One computer with its Hub on for a phone may keep its library in a cloud folder. SpoolBook tells which cloud drive a folder is in from its path (`crates/spoolbook-core/src/cloud.rs`; `library_look`, `get_status`) and explains it; it never blocks.
- **Moving the library** (0.5.0, built, screens to come): `library_move_check`, `_start`, `_status`, `_stop`. Every file is copied into a hidden folder in the new place, read back and compared by SHA-256, Trash and the Vault inside the library included. Then writing pauses for a moment, the last changes are copied, the copies are put in place with `library.json` last, and this computer switches. Any failure before that leaves everything as it was. The library keeps its id, so phones, labels and joined computers keep working. The old folder keeps all its files; its `library.json` becomes `library.moved.json` with where it went, so a computer that opens it is told instead of writing there, and one that had it open closes it. Refused while a timelapse is recorded or its video made, and from a computer that doesn't run the library's Hub. A SpoolBook older than 0.5.0 that has the old folder open doesn't notice, so other computers should be updated or closed first. `crates/spoolbook-core/src/moving.rs`, `app/src-tauri/src/library_move.rs`.
- **Ports** (0.5.0, built; Hub Settings › Advanced services): automatic unless chosen. The Hub starts with 443, then 8443, 9443, 10443; the slicer bridge with 7130 to 7133. A port chosen by hand is used or refused, never swapped quietly, and is checked before it is saved; a taken one comes back with the other program's name, when the system tells it, and a free port close by. After a change the Hub also answers on up to three earlier ports, so paired devices find it and learn the new one; label links carry no port, so they need 443. `hub_ports`, `hub_ports_check`, `hub_ports_set`. Anything later that listens (plug-ins, companion apps) takes its port through the same check.
- **One Hub per library**, enforced by a lock in the library. Starting a second offers to connect to the first, or to move the Hub here. An app in Folder mode that sees a Hub for any library offers to connect.
- **Storage per library:** direct, cache with write-through, or cache with write-behind (for S3). The Hub shows both locations and how far behind the remote is. Storage types follow §3b.
- A Hub can serve several libraries, and an app can connect to libraries on more than one Hub.
- **Builds:** universal macOS (Intel and Apple silicon; the desktop app needs macOS 11+), Windows, Linux; later Docker and Raspberry Pi images.
- **Later:** moving a Hub to another machine, invite links with roles, requests to another person's Hub (e.g. a client submitting a print job), and remote access through the full Sanctum.

### Phasing

1. Label codes, printing, blank sheets, and desktop scanning (USB scanner, webcam).
2. The Hub inside the desktop app, discovery, pairing, phone and tablet pages, box and spool labels.
   - **Built first (step-3/hub):** a sharing switch (off by default, now in Library and sync), HTTPS on port 443 (8443 if 443 is taken) with the Hub's own CA (key in the OS keychain, certificate in the app's folder; leaf certificates for the `.local` name and LAN IPs, remade at each start), ZeroConf `_spoolbook._tcp` with the library's host name, one-time pairing QR (10 minutes, one device per code), per-device tokens stored only as hashes and removable on the sharing computer, an allowlist of commands phones may run (status, catalogs, list, save and delete records; choosing or renaming the library and saving files stay on the computer), the same web app served to phones with a slide-in menu, label links `/L/<code>` opening a look-up, and iPhone profile and Android certificate downloads for trusting the CA. `crates/spoolbook-hub` holds the server; `cargo run -p spoolbook-hub --example serve` runs one without the desktop app.
   - **Where it lives (Lundo, 2026-12-02):** sharing is about the whole library, so it's in **Settings, Devices** (a Whole library tab; was Library and sync, Sharing until 2026-12-04). Every computer sees who shares the library ("Shared from Lundos-Mac-mini at …" or "Not shared yet") from `settings/hub.json` in the library (`host_device`, `host_name`, `running`, `urls`, paired device names, `updated_at`; no tokens or keys). The computer that shares it gets the switch "Share this library from this computer", pairing and the device list with Remove. Another computer refuses to start a second Hub for the same library and offers "Share from this computer instead" if the first is gone (devices pair again). Keys stay in each computer's keychain. Settings keeps only per-person, per-screen things (theme, sidebar, About).
   - **Address for phones and labels (Lundo, 2026-12-02):** Sharing has one address picker: the library's `.local` name (automatic, follows renames), this computer's `.local` name, its name on the network's own DNS (e.g. `studio-mac.home.lan`), an IP (with a warning to reserve it), or any other name (e.g. `spoolbook.home.lan`). It's stored as `address` in `settings/labels.json`, so every computer and every label print uses it. The Hub adds it to its certificate and pairing QR, and restarts to pick up a change. A warning shows if the Hub fell back to a port other than 443, since label links carry no port. Labels whose last print used another address are listed ("N printed labels point at …") with **Print these again…**, which opens the label printer on exactly those codes: same codes, so a reprint just goes over the old sticker.
   - **Later:** start at login as a background service, move hosting with paired devices kept, a port setting, and the old address answering or redirecting after a change.
   - **Next:** phone-first scan screen (camera open by default, big buttons), a weigh step from a scan, tablet workbench layout, and box and spool label pairs.
   - **Camera scanning (Lundo's first phone test, 2026-12-02):** the first scanner read nothing from a filament box that the Google app read at once, and showed nothing while it tried. Now: full-resolution video (1080p ideal) with continuous focus, reading only the aiming box, at about 10 frames a second; only the formats on filament (UPC/EAN, Code 128, QR) with ZXing's try-harder mode; the phone's own `BarcodeDetector` where the browser has one (Android Chrome); a box that turns green on a read, a buzz, and the read shown at once ("Read EAN 6 974662 351838"); 2× zoom and a light where the camera allows; a hint after 8 seconds with nothing; and **Take a photo instead**, which uses the phone's camera app (much better close-up focus) and reads the still. An unknown barcode offers **Search the web for <code>** (a plain link; SpoolBook sends nothing anywhere) before picking the filament once. Native apps later use Apple's and Google's own scanners.
   - **Other codes on boxes (Lundo's Anycubic box, 2026-12-02):** some boxes carry no UPC/EAN at all. Anycubic's sticker has a Code 128 and a QR holding `G2630-M3264856095` (a lot or serial number), with the product code `AHPLCY-107` printed as text only. Google found it by reading the text. The scanner now says what it read ("Code 128 "G2630-M3264856095" isn't a SpoolBook label or a product barcode") and, when a spool is waiting for a label, uses the code as that spool's label (a label record with `aliases`), so scanning the box finds the spool with no sticker of ours. Look up names a product barcode's filament and how many spools you have, without adding one. Later: read printed product codes with the phone's own text recognition in the native apps (Apple Live Text / VisionKit, Google ML Kit); the web can't do it well.
   - **Teaching product codes (2026-12-02):** Anycubic's PLA box and spool carry no UPC/EAN anywhere. The spool sticker reads "SKU: AHPLCY-107, Color: Cyan, S/N: A14260103165" and holds an RFID "ID Chip" (what the ACE Pro reads); the box side repeats the SKU with PLA, 1.75 mm, 1 kg, 190–230 °C, 330 m. A typed or scanned code that looks like a product code (letters, digits, dashes) can now be taught like an unknown barcode: pick the filament and color once, it's kept on that color's `gtins` list (codes match without regard to case or leading zeros), and it adds spools from then on. A code unique to one spool (S/N, lot sticker) becomes that spool's label instead.
   - **Reading label text (built for macOS, 2026-12-02):** `crates/spoolbook-vision` runs Apple Vision (barcodes plus accurate text recognition, no language correction so codes stay intact) on a photo; the `read_label` command takes a base64 JPEG and is allowed for paired phones, so a phone's photo is read on the Mac. The Scan station's camera gets **Read the label's text** (the live picture) and **Photo of a label**. `parseLabelText` picks out SKU, S/N, color, material, weight, diameter and temperatures, the scan log says what the label reads, and the best code is then used: one that's already known, else a serial for a spool waiting for its label, else the SKU (taught once if new).
   - **Other systems (research, 2026-12-02):** Windows has its own text reader, `Windows.Media.Ocr` (the `windows` crate, features Media_Ocr and Graphics_Imaging; it needs package identity, so an MSIX install, which is how Windows builds would ship anyway). Linux and the Pi fall back to Tesseract. Windows also has a camera barcode decoder behind its point-of-sale API; optional, since SpoolBook's own scanner works everywhere. Manual stand-ins today: Live Text on a Mac, Snipping Tool text actions or PowerToys Text Extractor on Windows. A handheld 2D barcode scanner works the same on every system (it types into the scan box).
   - **Online lookup (plan, opt-in):** Google Lens has no API, and Google's Custom Search JSON API is closed to new users and ends 2027-01-01. The closest match to what the Google app showed is Gemini with Grounding with Google Search (about 5,000 grounded requests a month free, then about $14 per 1,000), or Claude with web search. Off by default, with the user's own key: send only the code or text read (the photo only if the user chooses), show the answer with its sources, and save nothing until the user confirms; then it's remembered in the library and can be offered to the open databases so nobody needs to look it up again. Google Cloud Vision (OCR plus web detection, 1,000 a month free) finds pages rather than answers, so it's second choice. ML Kit does barcodes and text on-device in a future Android app.
   - **RFID/NFC tags (plan):** many spools carry a tag (Anycubic ACE, Bambu AMS, Creality CFS, OpenPrintTag). Read them with Core NFC in the native iPhone app and Web NFC / native on Android, a USB reader (ACR122U-style, PC/SC through the `pcsc` crate, the same on Mac, Windows and Linux) on computers, and ask printers what their feeders detected per slot through printer integration. Read only: never write, clone or forge vendor tags, and never extract keys.
   - **Product codes:** keep the maker's product code (SKU/MPN, e.g. Anycubic `AHPLCY-107`) next to barcodes on catalog packages and on your colors, imported where the open databases have it, searchable and matchable when typed. Barcode coverage in the open data is thin (72 of 215 Anycubic colors have one), so teaching a code and sharing it upstream matters.
   - **Phone and tablet screens (plan):** phones paired to a Hub get their own layout instead of the desktop pages squeezed down. A bottom tab bar:
     - **Scan:** the camera open and large, with the aiming box. Modes as big buttons: Look up, Add spools (batch, with values that stick between scans), Move (scan a spool, then a place or printer slot), Weigh. The result card shows what was read and what it matched, with the next steps as buttons, and the last five scans stay visible with Undo.
     - **Spools:** search with color swatches; tap for a detail card with quick actions (Open, Dried, Move, Used up, Weigh).
     - **Printers:** what's loaded where; tap a slot to swap or unload.
     - **Tasks:** step-by-step jobs ("Put the spool on the scale…", "Scan the slot…").
     - **More:** the library, settings, catalogs and this device's pairing.
     **Built first (2026-12-02):** the bottom tab bar (Scan, Spools, Printers, More, where More opens the full menu), phones on the Hub start on Scan with the camera open, and bigger touch targets. Still to come: the Spools detail card with quick actions, the Printers slot view, Tasks, and the two-column tablet layout.
     **Home page (Lundo, 2026-12-02):** phones on the Hub land on Home, a jump page of big tiles for the jobs done with a phone in hand: Add spools (batch), Look up, Move, Opened, Dried, Used up, Read a label, Printers, My filaments. Each opens the Scan station already set for that job with the camera on. The tab bar is Home, Scan, Spools, Printers, More. Next: single-task flows built for the phone (one big camera, short steps, a big confirm button, a running tally, Undo), Weigh, Find a spool, and a label print queue.
     **Camera target and host help (2026-12-02):** the aiming box has corner brackets, a dimmed surround, a sweeping scan line while searching, and a green pulse on a read. The phone reads with ZXing-C++ compiled to WebAssembly (`zxing-wasm`, served by the app so it works offline; the browser's own `BarcodeDetector` first where there is one, ZXing in JavaScript as a last resort). When the phone finds nothing for a moment, it sends the aiming box (a small JPEG, about once a second) to the computer, which reads it with Apple Vision (`read_label`), and shows "Your computer is helping". On Windows the same helper uses `rxing` (ZXing in pure Rust) for codes and `Windows.Media.Ocr` for text; Linux reads codes with `rxing` (Tesseract for text later). Lundo's rule (2026-12-02): every computer-side helper (code and text reading, the Hub, network naming, start at login, NFC) must work on macOS and Windows, and CI tests the Hub and the readers on both. Still to do for Windows: announcing the Hub with the system's DNS-SD (`DnsServiceRegister`) rather than `mdns-sd`, and running the Hub at login or as a service.

     **Guided phone tools (Lundo, 2026-12-03):** on a phone, each job is a short guided flow, one question per screen, with big buttons and the scanner as its own window, instead of the all-in-one Scan station (which stays for desktops and scanner guns). Every scan window offers the camera, NFC (in the app) and Search, so nothing depends on a code being readable. The common pattern, like warehouse and home-inventory apps (Sortly, Homebox, mobile pick-and-put flows): pick what, confirm it, pick where, confirm, done; settings that would otherwise be asked every time can be set once for the batch.
- **Add spools.** Start screen with batch options: *Same details for all* (price, store, date, lot; set once, or left blank) or ask after each scan; *Same place for all* (Shelf by default) or ask each time; *Add a SpoolBook QR label* (have a sticker sheet ready). Then the loop: scan the box or spool (barcode, label text, or its chip) → "Is this correct?" with what it is and why, or the best guesses, or search → optionally read its chip / scan its barcode too so both are tied to it → if QR labels are on, a scan window for the sticker you just put on it → details and place if not set for the batch → "Added, 3 in this batch" with Scan next or End batch. Nothing is saved until the end: End batch shows the list (remove any), then Save or Cancel, then back to the start. Codes and chips learned along the way are remembered for next time.
- **Move.** Scan (or search) what's moving. If that's a place or printer slot holding several spools, show what's there and let the person pick, scan or search the spool. Then scan or search where it goes. Then a confirmation with a from → to picture and Move or Cancel, then Move another.
- **Opened, Dried, Used up, Look up** follow the same pattern: scan, confirm, done, next.
- Later: NFC stickers with a QR printed on them (one sticker, both ways to scan).

**Multi-spool packs (2026-12-05):** some boxes hold several rolls under one code (a CMYK 4-pack, a black and white 2-pack), and the rolls are often sold on their own too, with their own codes. A pack is a library record, `stash/packs/<id>.json`: a name, the box's codes, and the rolls inside (filament, color with its hexes, count, grams per roll, and the roll's own code when known), plus an optional usual price. Scanning a box code that belongs to a pack shows what's inside; confirming adds one spool per roll (each spool keeps `pack`), teaches each roll's own code on its color, and splits the pack price across the rolls by filament weight (to the cent, adding back up to the whole). Labels then go one per roll, as in Bulk add. An unknown code can be taught as a pack ("It's a box with several spools…") instead of as a single filament. Packs sit in your library for now; shipping known packs in the Lore, and suggesting them to the open databases, come later.

**Add from a product page (2026-12-05):** My filaments › Tools › "From a product page…" takes a store page you copy in your own browser (Select All, Copy, paste) plus its optional link. SpoolBook picks out facts only (title, store SKU, maker part, UPC, color, material, diameter, weight, nozzle and bed temperatures, spool size, cardboard or refill), guesses the filament (a known SKU or UPC first, else the line whose name the title holds), and you confirm the filament and color. Saving lays a personal copy of that filament over the catalog's: the color (new or existing) gains the package (weight, diameter, UPC, spool size) and the store SKU, the temperatures are used if you tick them (on by default when the line has none), and the page is credited as a `vendor_page` source with the link and date. It can also add spools. Nothing is fetched, and the page's descriptions and photos are never kept.

**Specs, tags and store prices (2026-12-05):** a filament can also carry `hardness` (as stated: "Shore 62D", "Rockwell R110"), `print_speed` {min, max} mm/s, `tensile_mpa`, `elongation_pct`, `diameter_tolerance` (± mm) and `fiber_pct`, shown in a Specs card. Facts a page states in its description become tags with plain explanations (esd, uv_resistant, weather_resistant, heat_resistant, chemical_resistant, uv_color_change, glow, foaming, multi_filament, sandable, needs_drying, cf/gf with `abrasive`), never the store's words. A color's store listing (`retail`) keeps the price seen there: `price: {now, regular?, currency, seen}` (`regular` when it was on sale). A spool with no price paid and no usual price for its filament falls back to that store price in costs, labelled with the store and date. A line a store lists without selling yet has `status: "upcoming"`: pickers leave it out unless asked, the catalog lists it last, and its barcodes still match a scan.

**Working out what a box is (2026-12-03):** Lundo's first real test on his iPhone showed scan messages drawn over the camera (a style clash), the same code reported again and again, the camera pushed below the Bulk add form, and nothing working out what the box was. Now the camera comes first on phones (what it found right under it, the "applies to every scan" values folded into one line, no keyboard popping up), a code counts once until it has been out of view, and repeated messages are counted ("×3") rather than repeated. When a code isn't a product barcode SpoolBook knows, the computer reads everything in the picture at once (all codes and the printed text) and `identify()` (app/src/identify.ts) weighs the clues: a catalog or taught code is certain; otherwise the brand, product line ("Basic", "Matte"), material and color named on the label each add to a guess, a code shaped like one already taught for another color of a filament points at it, other makers are ruled out when a maker is named, and filaments you already have get a small nudge. The best few come back with their reasons on an "Is this it?" card. Confirming adds the spool and teaches the product codes (never serials), so next time the SKU alone is enough.

     **Native iPhone app (started 2026-12-03, `ios/`):** a SwiftUI app that shows the Hub's own web app in a web view and adds `window.spoolbookNative` (types in `app/src/native.ts`). Pairing: scan the computer's pairing QR with the phone's scanner; the app pins the Hub's CA on that first connection (on your own network, right after pairing) and trusts only certificates it signs, so nothing is installed on the phone and there's no "Not Secure". The Scan page, inside the app, opens VisionKit's DataScannerViewController as a panel above the page instead of the web camera: each new code goes to the page with the printed text around it, so `identify()` works on the phone alone; "Read the label" sends everything in view. "Read a spool's chip" uses Core NFC (read only: ID plus NDEF records) and links the chip's ID to a spool like a box serial (`nfc:<uid>` alias); OpenPrintTag records are noted and decoded later. The pairing token lives in the iPhone keychain, not the web view's storage. The pairing link carries the Hub's other addresses (`#<code>&alt=host,host`) and `/api/hub` lists them, so when a name doesn't resolve on the phone (a `.local` name without Local Network permission, a VLAN) the app tries the next; a Bonjour browse on launch asks for Local Network access up front, and the error page says when it's off. Built with XcodeGen (`ios/project.yml`, team ID from `SPOOLBOOK_TEAM`), bundle `app.spoolbook.phone`, iOS 17+. Next: Bluetooth scales, OpenPrintTag decoding, TestFlight. Android: Chrome on Android has Web NFC (NDEF only), so the Hub page itself can read standard tags like OpenPrintTag there (makers' own tags likely not); the native Android client (Tauri 2 Android, or a small Kotlin app with ML Kit's scanner and full NFC, mirroring the iPhone app) is still open. Test setup (2026-12-02): Windows 11 ARM VM in VMware Fusion on Lundo's M4 Max (VS 2022 Build Tools with C++, rustup with x86_64 and aarch64 MSVC targets, Node LTS, Git), a Windows x64 VM on an Intel Mac mini, Android Studio with an ARM64 emulator, and a real Android phone later for camera and NFC.

**Reaching the Hub away from home (plan, 2026-12-03):** Lundo wants options beyond a home VPN, ideally services where the computer makes an outgoing connection and the phone reaches it through the service, so nothing is opened on the router. In order:
1. **Tailscale** (free personal plan; WireGuard; outgoing connections only). The Hub notices a running Tailscale (`tailscale status --json` or its local API) and its MagicDNS name (`*.ts.net`) and offers it in the address picker. When the tailnet has HTTPS turned on, it fetches a real certificate with `tailscale cert <name>` and serves it for that name (picked by SNI, the Hub's own CA for the rest), so phones need no profile. Later, the Hub joins a tailnet by itself through `libtailscale` with an auth key, so only the phone needs the Tailscale app. Headscale and NetBird are the self-hosted alternatives; ZeroTier is documented as another option.
2. **Cloudflare Tunnel** (`cloudflared`, free, needs a domain on Cloudflare): a public HTTPS address in front of the Hub, with Cloudflare Access (email code or SSO) in front of SpoolBook's own pairing. A guided setup in Library and sync. Pairing tokens are still required, and the Hub trusts `X-Forwarded-*` headers only from localhost.
3. **SpoolBook Relay** (later, optional): a small open-source relay the Hub keeps an outgoing WebSocket to. The phone connects to the relay, and the relay only passes the encrypted stream through (TLS end to end to the Hub, with the CA the app pinned at pairing), so it can't read anything. Self-hostable, maybe a hosted one like Home Assistant's Nabu Casa.
4. **CloudKit** for the iPhone app: a private iCloud "mailbox" for scans and tasks, so changes made away (even offline) reach the Hub, woken by CloudKit push subscriptions. iCloud Drive is just another place a library folder can live. Complements the above.
5. **Hand-off folder** (Lundo, 2026-12-03): for phones that reach a cloud-synced folder (iCloud Drive, Dropbox, OneDrive, Google Drive, Syncthing) but not the Hub. A mailbox inside the library, `handoff/`, built so a sync service can never produce a conflict:
   - `handoff/inbox/<device>/<time>-<random>.json`: each device writes only in its own folder, and only new files (write to a temporary name, then rename). A file is one action, like "spool A3 used up", "3 spools of Anycubic PLA Basic Cyan added" or "label K7Q2MX linked to spool A9", with the record versions it was based on. Signed with the device's pairing key, so the computer can tell it's from a paired device.
   - The computer (the Hub, or the desktop app whenever it's open) is the only writer to the library. It applies inbox files in time order, flags real clashes (the same spool changed on both sides) for you to settle instead of guessing, then moves each file to `handoff/done/`.
   - `handoff/outbox/`: the computer writes a read-only snapshot for phones (your spools, places, labels, and the filaments you own), plus a reply per action ("applied", or why not). Phones never edit it.
   - Nothing is ever edited in place by two writers, so no locks and no conflicted copies. The cost is delay: changes show up as fast as the sync service moves files.
   - Phones need the native app for this (iOS: a folder picked once in Files; Android: the storage picker). A browser can't watch a folder.
   - Each action has an ID, so a file a sync service delivers twice is applied once. Files still syncing (half-written, or an iCloud placeholder) are skipped and tried again later. If the computer is off, actions wait in the inbox.
   - Besides the iPhone app, other SpoolBook computers that aren't the Hub (a laptop away from home) can write to the inbox, and so could a few Apple Shortcuts ("Used up", "Move spool", "Add spools") that scan a code and save a file to iCloud Drive, with no app needed.
   - Details: files are named `<ISO time>_<ulid>.json`. Actions are a small set (add_spools, move, used_up, weigh, opened, dried, label_link, teach_code), each with `event_id`, `device_id`, a per-device `seq`, `created_at` and the base versions of the records it touches. One processor per library: the Hub named in `hub.json`, else a desktop app when no Hub claims it. It keeps an applied-events log (`handoff/applied/<device>.log`) so double delivery does nothing, applies through the normal write-if-unchanged path, and on a real clash (spool already used up, slot changed) writes a `needs_review` receipt shown in the app rather than applying. Receipts in `handoff/done/<device>/` are pruned after a while. Processing watches the folder and also rescans on a timer (cloud providers' file events are unreliable), on macOS and Windows.
   - With this in place, CloudKit (option 4) becomes optional: the hand-off folder covers most of it without tying anyone to Apple.
Every Hub-side piece works on macOS and Windows. Never: port forwarding by default, UPnP, or exposing the Hub publicly without an access layer in front.
     Tablets, and folding phones opened out, use two columns: the list on the left, the detail or the camera on the right. Desktop pages stay as they are; the phone layout is picked by screen width in Hub mode, with a switch to the full layout.
     **Screen sizes, locked in (Lundo, 2026-12-07):** the phone layout is built to fit the iPhone Duo's outer screen, which gives the app **373 × 644** points (measured from a screenshot). Below **430** px a few things get tighter (the location pin is an icon, smaller tiles); the phone layout runs up to **600** px; from 600 up (the Duo's inner screen at 669, iPad mini at 744) it's the full layout with the sidebar. `app/tests/layout/check.mjs` opens the main pages at 373×644, 393×852, 669×951 and 744×1133 and fails when anything spills off the right edge; CI runs it.
     **Phone Home and tab bar (Lundo, 2026-12-07):** the tab bar is **More, Home, Scan, Printers, Spools**, with More on the left where its menu slides out. Home: a wide **Monitor** box with one dot per watched printer colored by state and a warning line when one is paused or in error (tap: the monitor list, with a filter); small squares for **favorite printers** (★ on a printer's monitor screen, kept per device), or the last opened when none are picked, as many as fit one row; **Scan**; **Quick actions** (the old tile grid, on its own screen; later, a set you choose); **Printers**; **Spools**; and **Activity** (prints that ended, spools added, opened, dried, moved, used up, notes). **Scan** from the tab bar is a smart look-up: a spool in a dryer offers **Move it** first; a feeder slot offers **Load filament** (scan the spool going in); a printer offers **Monitor** and **Printer info** (later, Send a print). **Edit spools became the Spools view of My filaments (Lundo, 2026-12-29):** one page with a Filaments | Spools switch and a side panel with Filters and Tools tabs like the Vault's (a drawer when there isn't room). Spools are one line each: a phone shows color, filament, place and amount left, with **Select** for tick boxes; wider lists add columns as they fit. With spools ticked, the actions are beside the list on a computer and in a bar under it on touch screens. The tab bar's Spools is now Filaments, and old links to Edit spools open the Spools view.
     **Smart Scan (Lundo, 2026-12-07):** after any scan, a card with one line on why ("Loaded in Kobra, ACE slot 2 · 640 g left (64%) · opened 12 days ago"), the **two likeliest actions** as big buttons (likeliest on the left), and a full-width **More options…** opening a sheet with the rest plus Details. A place or slot scanned in the last minute counts as where the next spool goes ("Move to Dry box 1" comes first). The "low" cutoff is a setting (Settings › Library, default 15%); "needs drying" uses each material's open-air days. Conditions, ✓ = built:
     **Workflow preferences (Lundo, 2026-12-07):** one place, Settings › **Workflow**, where people choose how much SpoolBook tracks and asks. Every flow and Smart Scan reads from it: a feature that's off disappears (no Weigh buttons when weighing is off), and turning one off never deletes data. Two levels: **Library** (what this workshop tracks, shared by every device and member; saved in `settings/stash.json` › `workflow`) and **This device** (how this phone, laptop or scan station behaves; kept on the device). Later, per person for guild members. **Starting presets** set everything at once: Simple (QR only, no weighing), Tinkerer (everything), Print farm (start/end weighing, stricter); later, device roles (Phone, Desktop, Scan station). ✓ = built:
     - Library: ✓ weighing off / when I want / start and end / every change, ✓ weigh the empty spool, ✓ low cutoff (%), later grams; which to trust (scale, printer-reported use, both); typed, camera-read or connected scale; empty-spool weight from catalog, once per brand, or every spool. ✓ QR on/off, ✓ NFC on/off; later which formats to write and write on add. **Reusable spools** (later): hub ring vs empty spool weight, track the reusable spool as its own item with its own spool-body label or refill under the same label, when empty → empty-spool inventory, recycle or toss (cardboard defaults to recycle). ✓ Drying on/off; later dryer presets per material, "N hours in the dryer = dried", reminders. ✓ Desiccant on/off; later type and color-check reminders per box. ✓ Opened/sealed on/off. Later: locations off/simple/full tree and required on add, inventory checks; loaded slots by hand or from the printer, filament deducted automatically/ask/manual, failed prints counted as waste; costs off/per spool/per print/per job with tax and shipping, energy (kWh price, printer watts), machine rate, waste, hide prices on shared screens; restock alerts, preferred store, shopping list; default label template and print after Add; commercial features (off by default); confirmations strict/normal/minimal.
     - This device: ✓ smart suggestions on/off, ✓ how long a scanned place counts as "where it goes", ✓ scan beep, ✓ phone opens on Home or Scan. Later: "just do it" when there's one obvious action, continuous scanning, camera or NFC first, haptics, default place for new items, Home tiles and density, units (g/kg/oz/lb, °C/°F, mm/in; library default, device override), notifications and quiet hours, kiosk mode (limited actions, no prices).
     - **Stored one way, shown your way (Lundo, 2026-12-07):** the library always stores metric and UTC: grams, millimetres, °C, %RH, ISO dates and UTC moments, money as a number plus its ISO currency. Each person or device picks how they're shown (g/kg/oz/lb, mm/in, °C/°F, time zone, date style), so libraries shared across countries never disagree and files stay comparable with Spoolman, OpenPrintTag and slicer presets (all metric).
     - **NFC level (Lundo, 2026-12-07), one Workflow choice:** Off (QR stickers only) · Read (recognize maker chips and link them to the spool by serial) · Write our own (OpenSpool + the spool's link on our stickers) · Rewrite for the printer (ACE and other open formats when a spool is loaded, optionally back to OpenSpool when unloaded). Same idea per printer: read loaded slots from the printer where its integration allows, and push the spool's filament to the slot (AMS over LAN, ACE by tag) where it can, each a switch.
     - **Scale and NFC stations that already exist:** DIY ESP32 builds such as SpoolmanScale (ESP32-S3 touch screen, PN532 NFC, load cell; reads and writes OpenSpool and ACE tags) talk to Spoolman's REST API. Plan: the Hub can offer an opt-in, LAN-only, token-protected **Spoolman-compatible API subset** (spools, filaments, vendors, use and measure) mapped onto SpoolBook's records, so those devices work with SpoolBook as they are. Our own Familiar firmware can come later.
     - **Spoolman backend keeps SpoolBook's workflows (Lundo, 2026-12-07):** with Spoolman as the backend, every SpoolBook flow (Smart Scan, Move, Weigh, Used up, labels, NFC) works the same; only where spools, weights and locations are stored changes. And the other way: changes made in Spoolman or by Spoolman's own tools (Moonraker, scales) show up in SpoolBook. Switching on and off is a guided step with a preview and undo.
     - **Rinkhals binds ACE slots from tags (Rinkhals 20261203_01, #233; Lundo runs it):** with `[mmu_ace] sku_spool_id` on, Rinkhals reads a Spoolman spool **number** from the tag, checks it with Spoolman (exists, not archived, material matches) and binds that ACE gate to it. Tag formats: `openspool` (OpenSpool JSON `"spool_id":"25"`, needs OpenCubic firmware on the ACE), `spoolkid_ac` (`SM25`), `anycubic_style` (our own Anycubic-format tag with SKU `<vendor>H<filament>-<number>`, e.g. `THPLBK-25`, 19 characters at most; works with the stock ACE). Stock Anycubic tags are never read as an ID. How SpoolBook uses it:
       1. **Spool numbers:** every spool gets a short number (1, 2, 3…), kept forever, shown in Spool details; the Hub's Spoolman-compatible API uses it as the spool id. With a real Spoolman as backend, its ids are used instead.
       2. **Point Moonraker at the Hub:** `[spoolman] server: http://<hub>:<port>` in `moonraker.custom.conf` (Settings › Connections shows the exact lines to copy; we never change the printer for you). Rinkhals then checks spools against SpoolBook, and Moonraker's usage reports (`use`) arrive at the Hub, so grams used per print come in by themselves (§6e filament used per print, source 1).
       3. **Writing the tag:** "Write a tag" for a spool going into the ACE offers **Anycubic style with spool number** (stock ACE) or OpenSpool with `spool_id` (OpenCubic ACE), with our vendor code mapped in `sku_vendor_prefixes`. One format per chip.
       4. **Reading back:** the monitor already reads each gate's `spool_id` from the `mmu` object, so a bound gate shows the SpoolBook spool, and the spool counts as loaded in that slot.
       5. **No token for printers:** Moonraker's `[spoolman]` client sends no auth and speaks plain HTTP, so the printer side of the compatible API runs on its own LAN port (Spoolman's 7912), only for allowed addresses (configured printers are allowed by default), read and `use` only, never delete. The token-protected API stays for other devices.
       6. **No double counting:** grams that arrive through `use` calls are the printer-reported source; the print log reconciles them by job and never takes the same print off again from the printer's history.
       7. **Tag choice:** Anycubic style keeps the slot's name readable without Spoolman, so it's the default; SpoolKid style (`SM<number>`) also works with the stock ACE. Rewriting a factory Anycubic tag's SKU replaces the product code the ACE shows, so it's offered on our own stickers, or per spool with a warning.
       Status: planned, first target of the compatible API; needs the spool numbers first. Before building, check Moonraker's `components/spoolman.py` and Rinkhals' matcher and `spoolman-support.md` for the exact calls and checks rather than guessing.
     - **Anycubic without Rinkhals:** stock Kobra S1 / S1 Max in **LAN Mode** (local MQTT over TLS, docs/research/slicers.md §5): status, ACE slots and camera, pause/stop; no file upload over LAN yet. Read-only first, same monitor as Moonraker. Cloud-mode printers stay with Anycubic's apps; turning on LAN Mode turns off Anycubic's cloud features. Never use slicer login files or tokens (some community Home Assistant integrations do: not that route); only credentials that come from the printer or your own setup. Research (auth, TLS, topics for status, ACE and history, licenses) goes in ECOSYSTEM.md before building.
     - **Integrations group in the Hub's settings:** Spoolman backend (off / use my Spoolman at an address) and the Spoolman-compatible API (off / on, token, LAN only, with each connected device's status and links to the device projects and the OpenSpool spec). Either/or: with a real Spoolman set, the Hub doesn't imitate one and devices point at the real Spoolman. Related projects, licenses and status: [ECOSYSTEM.md](ECOSYSTEM.md).
     - **Pushing to the slot on Rinkhals:** Happy-Hare-style `MMU_GATE_MAP` can set material, color, temperature and spool id per ACE gate; opt-in and confirmed. ACE 2 Pro drying: show its status if Rinkhals exposes it; no dryer control until Rinkhals has it.
     - **Filament used per print (Lundo, 2026-12-07):** grows with the features; the best source available wins, and each print record keeps which one it used. (1) **Printer-reported** through live integration (Moonraker `print_stats`/history and per-slot `filament_used`, Bambu per-tray numbers): exact per slot, partial use on failure included. (2) **Slicer estimate** from the G-code or `.gcode.3mf` SpoolBook cast or sent (header lines like `; filament used [g]` and `Metadata/slice_info.config`, grams per filament and plate), kept with the job: marked **succeeded** takes off the full amounts; **failed** or **cancelled** takes off what was printed up to where it stopped (the printer's progress or layer, else the person enters a % or layer), read from the G-code's per-layer extrusion (`;LAYER_CHANGE`, M73) rather than a straight share. (3) **No file:** ask for an estimate, or weigh before and after if weighing is on. (4) **Scale check:** the next weighing corrects the spool, and the difference is logged as an adjustment, never silently. Failed-print grams count as waste. Never count twice when Moonraker already reports to Spoolman. The Workflow switch decides whether deductions apply automatically, are asked first, or are left to you.
     - Spools: ✓ loaded, over the cutoff → Unload and move | Weigh; ✓ loaded, at or under it → Used up | Weigh; ✓ loaded and that slot is printing now (live) → Monitor | Details, with "don't unload mid-print"; ✓ in a dryer → Move | Mark dried; ✓ on a shelf, opened, past its open-air days → Move to the dryer | Load; ✓ opened → Load into a printer | Weigh; ✓ sealed → Open and load | Move; ✓ never weighed → Weigh first; ✓ low on a shelf → Used up | Weigh; ✓ used up → Restore | Details. Later: chip data differs from the record → Update from tag | Rewrite tag; Write tag / Link QR under More; refill on the same label; shopping list.
     - Unknown codes: ✓ maker chip not linked → Add spool | Link to a spool I have; ✓ blank chip → Link to a spool | Add; ✓ SpoolBook label not linked → Link to a spool | Link to a place or slot; ✓ known barcode, none owned → Add spool | See the filament; ✓ unknown barcode → Teach it | Search the web; ✓ code from another library → a warning only. Later: Add spool prefilled from the chip, multi-pack boxes → Add pack.
     - Places, printers, slots: ✓ shelf or box → Move spools here | Move some out (contents listed, tap one for its actions); ✓ dryer → Mark all dried | Move spools here; ✓ empty slot → Load filament | Printer info / Monitor; ✓ loaded slot → Swap | Unload and move; ✓ printer → Monitor | Info when printing, paused or in error (with the problem), Info | Monitor when idle, plus Load a slot. Later: Sync from printer when the live slot disagrees, inventory check, log maintenance, Send print, gear labels (nozzle, plate → Install on printer | Info), Familiars and sensors (Status | Settings), and reordering or pinning actions per condition.
3. The headless Hub as a service on Mac, Windows and Linux, cached and remote storage, several libraries, stocktake.
4. Docker and Pi images, moving the Hub, guest access, native apps, then the full Sanctum.

### Ideas from Lundo (2026-12-04), planned

- **Help system** (Lundo, 2026-12-04; later, after more features land): a Help button at the bottom of the sidebar by Settings, opening comprehensive help: how-tos per page and task, the glossary of spell names, troubleshooting. Written as plain files in the repo so the same help also feeds the MCP server (a help/search tool), letting a user's own Claude answer "how do I…" from SpoolBook's real docs.
- **Bring your own AI** (Lundo, 2026-12-04; future, opt-in, off by default). SpoolBook works fully without it; rules stay the core logic, and AI only adds help on top. Lundo: it's a tool to help users, not to run the software; voluntary, open, and it follows the rules. Two routes:
  1. **SpoolBook as an MCP server** (first): a local server, run by the app or a Familiar, exposing read tools (filaments, spools, printers, presets, Lore, Journal) and a few guarded write tools that always ask in the app before changing anything. You use it from Claude Desktop, Claude Code or any MCP client with your own account, so SpoolBook never holds an AI credential.
  2. **In-app assistant with your own API key**: Anthropic first, a provider setting for others later (OpenAI-compatible endpoints, local models such as Ollama). The key lives only in the OS keychain, never in the library or the repo; there's a spending cap and a per-request preview of what will be sent; private data (addresses, IPs, prices) is left out unless you allow it. Uses: troubleshoot a print from a photo plus Journal and Chronicle context, explain a preset change, read a data sheet PDF into filament values (drafted, always reviewed, never submitted to open databases), suggest Lore, draft a service ticket.

- **Printer pictures** (built 2026-12-04): every catalog printer shows OrcaSlicer's cover picture for its model (`app/public/printers/<catalog id>.webp`, 240 px WebP made from the pinned v2.5.3 profiles' `*_cover.png`; AGPL, credited), falling back to a plain printer icon. You can use your own picture instead (shrunk to 320 px, stored as a data URL in the printer's record so it syncs) and go back to the default. Later, separate from the picture: an **avatar** (character portrait) shown as a small round badge beside it.
- **Find printers on my network** (Lundo, 2026-12-04; planned after step 3, Familiar and app on macOS, Windows and Linux, and the Hub): opt-in, off by default, local subnet only, gentle and infrequent. Discovery from what printers announce: Bambu SSDP (model, name, serial), mDNS/Bonjour (OctoPrint, PrusaLink, Moonraker hosts) plus a Moonraker `/server/info` check, Elegoo SDCP discovery, more vendors later. Then read the MAC from the ARP/neighbour table (OUI maker as a clue, not proof). Suggests linking a find to a printer you already added (model, serial, name) or adding a new one pre-filled from the catalog; nothing is linked without your OK. The printer remembers its MAC and serial, so when DHCP moves it, SpoolBook finds it again and updates the address (within a subnet; across VLANs by serial or name); the printer page shows address, MAC and last seen. Addresses and MACs stay in the library, never in the repo. Optional later: a UniFi connection that reads the DHCP client list. **Built 2026-12-04 (first version):** `crates/spoolbook-discovery` listens for Bambu SSDP (UDP 2021), sends Elegoo SDCP discovery (UDP 3000), browses mDNS for OctoPrint and Moonraker, and checks printer ports (Moonraker 7125 confirmed by `/server/info`, Creality 9999/4408, Anycubic LAN 9883+18910, Bambu 8883+990/6000) on the neighbours this computer knows, or every address on its subnets with "Check every address" (cut to a /24 above a /22). Port-only finds are marked "likely". The switch is in Settings, Connections (off by default); finds live in Add printer, "Find on my network" (Look now, Link, Add as new, Hide), with a count badge on Add printer, never a banner (Lundo, 2026-12-04); a linked printer keeps `network` (ip, mac, serial, name, last seen) and follows its address. Familiars: `spoolbook-familiar module network on` (and `network-sweep`) looks every 15 minutes and reports finds to the Hub; `spoolbook-familiar scan [--sweep]` looks once. Later: OUI maker names, Creality and Anycubic model details once their LAN replies are known.

- **Toolchangers and tool slots** (Lundo, 2026-12-04; for the InfiMech MX Pro and similar). A printer can have several toolheads, each with its own installed nozzle (the owned-gear card already keeps one installed nozzle per head). Each head is fed by its own spool holder, so the MX Pro is 8 heads fed by 8 side holders (4 left, 4 right), modeled as 8 one-spool feeds. Its optional sealable side enclosures are dry boxes, tracked with desiccant and humidity like other dry storage. A head slot can also hold a non-filament tool (InfiMech's planned 10 W laser module), shown as "laser in head N" and skipped when matching filament. The MX Pro itself is not in OrcaSlicer yet; it is never guessed from another model and is added only from a real profile (OrcaSlicer or InfiMech's Orca build) or from what the owner enters. Later catalog source: machine profiles shipped with installed slicers (vendor Orca forks), read the same way as Creality Print's SPARKX i8.

- **Locations views** (built 2026-12-04): a Boxes / Tree / Map switch, remembered per device. Tree is a folder hierarchy (locations, printers with loaded spools, feeds, spools) with search and drag-to-move for spools and locations, beside the location's detail. Map uses the whole width: sites and rooms as big panels with shelves, boxes and printers nested inside, spools as little spools. Later: custom icons or portraits for locations, printers and Familiars (upload, or pick from the RPG icon set), and a close-up of a printer drawn with its loaded slots (colors, amount left) or a dry box with its spools.

- **Read the scale with the camera.** On the phone's weigh step, a **Read scale** button opens the camera, reads the number off the scale's display (on-device text recognition on iPhone, or the Hub's reader for the web page), finds the unit (g, kg, oz, lb), and shows it on the confirm card to accept or fix. A stopgap until connected scales (Familiar USB scale, ESP32 HX711). Seven-segment displays need their own test set.
- **Lore gets its own browser in Catalog.** A Lore page under the Catalog section to browse and search notes by filament, printer, material and proof level (draft / tested / proven), next to the filament and printer catalogs. **First version built 2026-12-04 (read only):** Catalog › Lore lists every filament entry with its proof level (counts per level as filters), layers, sources and notes; filters for layer, source, material, tested-on printer and "with notes"; a Sources tab (how many filaments each source feeds) and a Problems tab (Lore files that didn't read cleanly). Clicking an entry opens it in Filaments. Own notes, editing and sharing stay in step 4.
- **Model search lives in Catalog.** The future search across common 3D model sites (with source and license shown) goes in the Catalog section too.
- **Locations icon** is a wizard's tower (done, 2026-12-04).
- **Label Template Editor.** Its own screen, opened from a button in the Labels page's top bar, separate from making and printing labels. It lists the label presets (built-in ones are read only). **Duplicate** one to make your own, then edit it in a visual editor: drop in fields and drag or nudge their position and size. Fields: QR code, barcode, tag number (short code), assigned item or device name, library name, location name, and custom text. Each field has font size, alignment and on/off. A live preview at real size and a test print. Templates are saved in the library, so every computer uses the same ones. **Built 2026-12-05 (first version, PR 11):** Labels › Templates… lists built-in templates (Automatic, QR with words beside it, QR and code, Round: words around the edge, Round: QR and code) and yours; Duplicate (Automatic copies the layout of the stock you preview on), drag fields and their corners, arrow-key nudges, mm sizes, font size or fit, align, bold, on/off, your own text, round edge text top or bottom; Use for new sheets sets the library's default; each print can pick another template; Test print makes a sheet of the sample label. Fields: QR, code, what it's on, color or detail, temperatures, what · color, link, where it is, library name, your own text. Barcode field later. **Custom sheets** (Lundo, 2026-12-05): in All labels, filter by search, in use or blank, what they're on and sheet, tick codes and Make a sheet from these: a reprint sheet with the same codes (deleting it never deletes codes).

### Speed: a SQLite index (planned, after Transmogrify)

Lundo (2026-12-09) noticed the app slowing as the library grows, and phone batch scans writing back slowly. Today `Library::list_records` lists the folder and reads and parses every record file on each call. The UI calls a full reload after nearly every save, and each write is a versioned read-check-write. On a NAS share that cost is paid once per scanned item.

- **Files stay the real copy.** The JSON folder stays canonical: readable, sync- and cloud-drive-safe, shareable. SQLite is an index and cache only.
- **Where the database lives.** It is local, in the app's data folder (the Hub's on a Hub), never on a network share, because SQLite over SMB is unsafe. It is built with rusqlite (bundled). There is one row per record (kind, id, path, version, mtime, size, json), plus indexed columns for hot lookups (code, reagent, place, slot, state).
- **Reads.** All reads are served from SQLite. On start, the app reconciles by listing the folders and re-reading only files whose mtime or size changed. After that it polls every few seconds, because file-system events don't fire for edits made by other computers on a share. Settings › Library gets a **Rescan library** button.
- **Writes.** A save goes into SQLite at once, so the UI is instant. A background writer then flushes changes to the files in order, keeping today's version checks. A file changed elsewhere shows up as a conflict, the same as today. A small "Saving to library… (n)" indicator shows the queue. The queue survives a restart, and the writer flushes on quit.
- **Batches.** Bulk scan and bulk move send one request. That becomes one transaction and one journal entry with sub-entries, and Undo works on the whole batch or on a single item.
- **Hub mode gains the most.** Phones and Familiars ask the Hub, and the Hub answers from its index. Desktop Folder mode uses the same cache.
- **Quick wins before the index.** After a save, patch the one record in the UI instead of reloading the whole library. Cache parsed records in memory, keyed by path and mtime. Add the batch save endpoint for scans.
- **Measure.** Log timings for list and write, and add a synthetic 500-spool library test, before and after.

## 6f. Prints, shops, model storage and reports (future)

Planned with Lundo, 2026-12-06. Nothing here is built yet.

### Print records

Every print attempt becomes a record (`prints/<id>.json`):

- what: the artifact, branch and revision, and the imbued `.3mf` or G-code it came from
- where: the printer, and the spool in each slot with the grams it used (the slicer's estimate first, then corrected by a weighing or by what the printer reports)
- when and how long
- **outcome**: `completed`, `failed` or `cancelled` (the same states Moonraker and OctoPrint use), with a reason and the grams wasted
- photos and notes, and optionally a shop, client and job

Grams used by a failed or cancelled print count as **waste** on the spool, so reports can tell filament used for good parts from filament lost. Printers fill most of this in once Scrying (§6) and sending jobs (§6b) exist: Moonraker keeps a job history (file, status, filament used, duration), Bambu reports over its local connection, and Orca-family `.3mf` files carry grams and time per plate. Until then, a print can be logged by hand in a few taps. A printer's Chronicle (§4.2c) shows its prints and success rate.

### Print log, logging level and verdicts (Lundo, 2026-12-07)

**First step (next to build):** a Prints page that reads each printer's own job history (Moonraker `/server/history/list`; Bambu and others as their routes land) plus the jobs SpoolBook watches start and end, and keeps them as print records in the library (`prints/<yyyy>/<id>.json`, deduped by printer + the printer's job id). Filters: all printers, one printer, room or site (from where the printer sits in Locations), status, date range, filament, and later client and rating. Totals on top: jobs, hours, grams, success %. Each printer's monitor screen gets its own history tab, and Home's activity lists finished prints.

**Built Dec 7 (first part):** sidebar **Print log**. Opening it (or "Get from printers") reads the last 50 jobs from each monitored printer and saves new ones as print records (`prints/<yyyy>/<printer>-<job>.json`, `source: "printer"`); records still printing are brought up to date later, and your verdict and notes are never overwritten. Filters: printer, room (the room above where the printer sits, shown when there are two or more), outcome, and period (7/30/90/365 days or all). Totals: prints, printing time, filament, and "came out right" % (your 👎 overrides the printer's "finished"). Each row has 👍 (good) / 👎 (failed). **Then (same day, Lundo's ask: "the printer did it perfect but I used the wrong orientation"):** verdicts 👍 good / 🤷 usable / 👎 failed beside the printer's own outcome; clicking a row opens quick reasons by cause (Printer, Material, Slicer settings 🔧, Model and setup 🔧, Me and process; editable library-wide in `settings/prints.json` `reasons`, stored on the print as `"<cause>:<words>"`), a note, and `fix_needed` (set by any 🔧 reason) with Mark fixed (`fixed`, UTC). Filters for verdict, cause and Open fixes; a later print of the same file shows "Last time: … (not marked fixed)". Success % counts 👍 only, else the printer's outcome. When models (artifacts) land, open fixes attach to the model revision by file name. Still to do: photo (phone too), the same reminder on the live monitor card, logging level, the per-printer history tab, Home activity, jobs SpoolBook watches start and end, costs.

**Two things are kept apart:**

- **What the printer says**, filled in automatically: completed, cancelled, error, with times and filament.
- **What you say** (your verdict): good, usable, failed. So "the printer finished, but the part is bad" is recorded as it really is.

**Logging level** (Settings › Workflow, whole library, with a per-printer override):

| Level | What is kept | What you're asked |
|---|---|---|
| Off | nothing | nothing |
| Basic (default) | the printer's record | nothing |
| Outcome | + your verdict | 👍 / 👎 after each print |
| Quality | + quick reasons, notes, photo, 1–5 score | 👍 / 👎, then reason buttons on 👎 (or "could be better") |
| Business | + shop, client and job, with costs | all of the above; a client job must be assigned |

Asking is never in the way: a small card on Home, the monitor and phone Tasks after a print ends, with Later. Tapping **Bed cleared** asks too, so the verdict happens when you pick the part up.

**Quick reasons** are buttons grouped by **who/what caused it**, so reports can add them up and the fix goes to the right place. The list is editable (add, rename, hide), with these to start:

- **Printer:** didn't stick / warped, clog or under-extrusion, layer shift, stringing, nozzle or bed problem, filament feed (ACE / AMS), stopped (power, network, firmware)
- **Material:** wet filament, ran out, brittle or bad batch
- **Slicer settings:** supports failed, supports hard to remove, wrong profile or temperatures, seams or surface
- **Model / project:** orientation, model errors (thin walls, non-manifold), scale, fit or tolerance, needs a redesign
- **Me / process:** wrong color or filament picked, wrong file or plate, bed not cleared, client changed the design

A **model** or **slicer** reason becomes a **"fix needed"** note on that artifact revision (§6f models as projects): it shows on the model until a new revision marks it fixed, and SpoolBook shows the open notes the next time you go to print that model. A **material** reason can mark the spool (wet → suggest drying; bad batch → note on the filament). A **printer** reason goes into its Chronicle (§4.2c), so repeat problems show per printer. A **Reprint** button links the new job to the failed one.

**Costs and billing** build on the same records once shops exist: each print gets material (spool price per gram × grams), machine time (per-printer hourly rate: wear plus power from watts × hours × kWh price), labor minutes, and failure overhead (per shop: a client pays for failed attempts, or you absorb them). Failed grams count as waste, prorated to how far the print got (§6e filament used per print). A job's invoice groups its billable prints; Reports add cost per model, success rate per printer / filament / profile, waste, and the most common reasons. CSV first; invoicing connections later.

### Personal and shops

**Personal mode is the default.** A new library is just for you: no shops, clients, jobs, pricing, portals or store connections appear anywhere in the app. They are opt-in: a **Commercial features** switch in Settings › Library adds the Shops UI, and turning it off hides it again without deleting any shop data. A personal user never sees business options or wording. Each part (shops, client portal, web store connections) also has its own switch, so someone selling a few prints to friends doesn't see order inboxes.

Anyone who prints for others can turn on shops and add one or more:

- A shop has **clients**, **jobs** (an order: one or more prints for a client), pricing (material markup, machine hourly rate, labor, extras) and its own reports.
- Spools, printers and Lore stay shared across Personal and every shop, because they're the same physical things. A job is charged for the filament and machine time its prints used.
- Client details are private data: they never go into Lore, Scrolls or anything published (§5, §6a), and a shop can be exported on its own.

One library holds everything, with one exception: model files can live in a separate store (below).

### Connecting a shop to a web store (future)

A shop can take orders from outside SpoolBook and turn them into jobs:

- **Web stores**: Shopify, WooCommerce, Etsy and Tindie through their APIs and webhooks, or your own site through a simple order intake API. A paid order becomes a job for that customer, with the product's artifact, variant, filament and color already picked. Status flows back (accepted, printing, shipped) so the store can tell the customer.
- **Upload and quote**: a small public order page, hosted by the Sanctum (§7), where people upload STL, 3MF or STEP files, pick material and color from what's in stock, and get an instant quote from the shop's pricing. Payment through the store or a payment provider (Stripe), never handled by SpoolBook itself.
- **Print marketplaces and farm tools**: later, the same import from services that pass print orders on (for example print-on-demand networks), and from farm tools (§6a).
- **New orders inbox**: every incoming order lands in the shop's inbox. The owner reviews it, quotes or accepts, then slices and prints. Status and, if wanted, photos go back to the store.
- **Outbound catalog**: optionally, the shop publishes the models it may sell for the store to list. Client-owned models and NonCommercial licenses are left out automatically.
- **Client portal**: each client can have a private catalog of the models they own in that shop. From it they can reorder (pick a variant, material, color and quantity), upload new models (which become theirs and join their catalog), and see order status and past jobs. Access is per client, by private link or login. The portal shows two shelves: **Yours**, the client's own models that nobody else sees, and **Shop catalog**, the larger set of shop models this client may order from. The owner sets what each client, or group of clients, can see there: the whole outbound catalog, chosen collections, or single models (for example parts made for one industry). Client-owned models never appear in anyone else's portal, and NonCommercial models are never offered for sale. Portal orders land in the same New orders inbox, and it is served the same way as the order page (Sanctum or a store-side route), never from the home Hub.

- **Print requests in the Vault** (Lundo, 2026-12-29; planned, with shops and user accounts): a **Print requests** entry beside **Recently edited** in the Vault's Folders tab, so reviewers see the queue where the models are. Each request names the model, the exact plate and the settings the person wants (printer, process, filament and color, quantity), who asked and when. A reviewer opens it, then accepts it, changes it or turns it down with a note. An accepted request goes to a printer's queue; nothing prints on its own. Portal and store orders land in the same list, and it stays hidden while there is only one user and no shop.

Rules for anything coming in from outside:

- The home Hub is never opened to the internet. Orders arrive through the hosted Sanctum, or SpoolBook polls the store's API from inside the network.
- Uploaded files are kept apart until checked (size, file type, mesh is sound and fits a printer) and a person accepts the job. Nothing prints automatically.
- Each order's files go into that customer's folder in the model store (`Shops/<shop>/Clients/<client>/…`), owned by the customer, so they're never offered for other jobs.
- Store keys and webhook secrets live in the OS keychain or the Sanctum's secret store, never in the library.
- Customer details are kept to what the job needs (name, contact, shipping) and stay inside that shop.

This comes after shops, jobs and print records exist, since it builds on them.

### Ownership and licenses

Every artifact has an **owner** and a **license**:

- **Owner**: you, or a client. A client-owned artifact only appears in that client's jobs. Printing it for anyone else asks first and is logged.
- **License**: an SPDX id (`CC-BY-4.0`, `CC-BY-NC-4.0`, `LicenseRef-commercial-purchased`…), from the source site when imported through a Portal. A NonCommercial model in a shop job gets a warning (this extends the warning in §6a).

These are written into each `.3mf`'s own metadata (Title, Designer, Description, Copyright, LicenseTerms), so they travel with the file.

### Models as projects (Lundo, 2026-12-07)

A model isn't always one `.3mf`. Many come as a **project folder**: a set of STLs or STEPs, a readme, assembly instructions, pictures, sometimes a parts list (BOM). SpoolBook keeps such a folder as it came (in `source/`), and each model gets a **product page**: pictures, the readme and assembly instructions shown as documents, the parts list, the license and where it came from. Alongside the source files sit a base `.3mf`, its revisions, and the `.3mf` versions made per printer and per settings (`variants/`, `prints/`), all inside the one model.

### Model storage: readable folders, its own place

Model files are large and the rest of the library is small JSON, so they can be stored apart. The **model store** is set per library: by default a `Models/` folder inside the library, or any other place.

The model store uses folders people can read, instead of the content-hashed `blobs/` layout in §4.8:

```
Models/
├── Personal/<collection>/<model>/
│   ├── model.json        SpoolBook's metadata: id, owner, license, tags, source, branches and revisions
│   ├── source/           the original files as downloaded or designed
│   ├── variants/         your versions: a base .3mf, then one per branch or revision
│   └── prints/           imbued copies per printer (a cache: can be deleted and rebuilt)
└── Shops/<shop>/
    ├── Clients/<client>/<model>/…
    └── Shared/<model>/…   models a shop may print for anyone
```

- Tags, categories and smart folders sit on top of the folders, so a model can show up in many places without copies.
- Files identical across revisions can be hard-linked or deduplicated by the store where it supports it, instead of SpoolBook renaming everything to hashes.
- **Per computer path.** Each computer can say where the model store is mounted on it (`/Volumes/Models` on a Mac, `M:\` on Windows, `/mnt/models` on Linux), kept in that computer's settings, like slicer paths. Records refer to a file by store id, path inside the store and sha256, so a moved or remapped store still resolves, and a changed file is noticed.
- **Moving the model store** to another place copies files, checks them, then switches over, with a preview.

#### Folders, file names and classifications (planned, Dec 9)

People browse the model store in Finder or Explorer without SpoolBook, often on a different NAS or share than the Library, so folder and file names have to say what things are. They stay compact and free of spaces, so they also work in URLs, scripts and the shell.

**Folders follow the model's classification.** There are two levels:

```
models/
├── personal/                      ownership (fixed)
│   └── tools/                     tier 1: category
│       └── 3d-printer-tools/      tier 2: subcategory (optional)
│           └── hex-key-holder/    the model (one folder each)
├── for-sale/<shop>/<category>/<subcategory>/<model>/   one shop to start: default-store
└── client-owned/<client>/<category>/<subcategory>/<model>/
```

- **Ownership** is fixed: Personal, For sale, Client owned. The last two appear when Commercial features are on. Client-owned models sit under the client's folder, so they're never offered for other jobs. For-sale models sit under a shop: there's one, `default-store` ("Default store", renameable), and more are added when several store connections exist (Lundo, Dec 9).
- **Tier 1 categories** and their **tier 2 subcategories** are a list you can edit in Settings › Models. Each has a display name and a folder name: lowercase, hyphens, no spaces ("Home and Decor" → `home-and-decor`). The folder name is made automatically and can be changed. The starter list:
  - Tools: 3D printer tools, Power tools, Hand tools, Jigs, Measurement, Adapters
  - Home and decor: Organization, Kitchen, Garden, Lighting, Wall art
  - Art: Sculptures, Figures, Lithophanes, Signs
  - Toys and games: Fidgets, Puzzles, Board games, Articulated, Vehicles
  - Cosplay: Armor, Props, Helmets, Accessories
  - Gadgets and electronics: Enclosures, Mounts, Cable management
  - Printer parts and upgrades: Mods, Spare parts, Spool holders
  - Repairs and replacement parts
  - Other (always present)
- Tier 2 is optional. A model can sit directly in its category folder.
- **Tags** are metadata only and never become folders: free tags like "gift", "tested" or "multicolor", searchable and usable in smart folders.
- Changing a model's classification moves its folder. This is previewed, journaled and can be undone.

**Inside a model's folder**, the printable files sit side by side, with everything else in subfolders:

```
hex-key-holder/
├── hex-key-holder.3mf                     the base
├── hex-key-holder_imperial.3mf            a variant (branch)
├── hex-key-holder_imperial_r5.3mf         a kept revision of it
├── hex-key-holder_imperial_r5_BL-A1.3mf   made for a printer model (imbued: a cache)
├── source/                                the download or design files, untouched
├── images/                                cover and print photos
├── readme/                                readme, license, the designer's notes
├── guides/                                assembly or print instructions, BOMs
└── .spoolbook/model.json                  ids, classification, tags, source, history (hidden)
```

- **File names:** `<model>_<variant>_<revision>_<printer code>_<material>_<process>`, with only the parts that differ from the base (`swing-bin_AC-KobraS1M_petg.3mf`, `swing-bin_BL-A1_pla_016hq.3mf`). `_` separates the parts and `-` sits inside a part. Everything is lowercase except the printer code. The names are safe for Windows, macOS, SMB and URLs, and a path stays under 240 characters. The pattern can be changed in Settings › Models with tokens (`{model}`, `{variant}`, `{revision}`, `{printer}`, `{material}`, `{process}`).
- **Printer codes** name the printer model, not your nickname, so a farm with ten A1s shares one file per model. They're short: a brand code plus a compact model name.
  - Brands: `BL` Bambu Lab, `AC` Anycubic, `CR` Creality, `PR` Prusa, `EL` Elegoo, `QD` Qidi, `SM` Snapmaker, `FF` Flashforge, `IM` InfiMech, `VR` Voron.
  - Examples: `BL-A1`, `BL-A1Mini`, `BL-P1S`, `BL-H2D`, `AC-KobraS1M`, `AC-Kobra3`, `CR-SparkXi8`, `CR-K2Plus`, `PR-MK4S`, `PR-CoreOne`.
  - The codes live in the Lore printer catalog. A printer without one gets a code made from its name, which you can edit. A nozzle other than 0.4 mm is added to the code (`BL-A1-06`). The code also shows, small, on printer tiles.
- Print records still say which actual printer (nickname) printed a file. The file name only says which printer model it's ready for.
- Every file SpoolBook writes carries the model id, revision and imbuement in its 3MF metadata. A file someone renames or moves by hand is found again on the next scan: first by id, then by sha256. Deleting `.spoolbook/` loses nothing that can't be rebuilt from the files and the Library index.
- The Library keeps only the index: titles, classification, tags, which file is which variant and printer, print history and cost. Paths are relative to a named model store, so each computer maps its own mount point.
- Transmogrify writes `<name>_<printer code>.3mf`, next to the original or, inside the model store, in the model's folder. Today it writes "· transmogrified for <nickname>".

**Starting an empty model (built, 2026-12-28).** Add model › **New empty model** needs only a name (category and notes are optional). It makes the model's folder in the store with its `.spoolbook/model.json` and nothing else; its record has `source.kind: "new"`. Projects, parts, pictures and documents are added later from the model's page, or put in the folder by hand and found with **Check files**. The first `.3mf` becomes `r1` on `main` and brings its pictures, notes and credits, as it would have when added directly. A model with no cover gets one from its first project, picture or part.

**Bringing in existing model folders.** There are two ways:

- **Ingest:** the files are copied into the store's layout (classified, renamed, subfolders sorted). This is previewed, and the original folder is left as it was until you remove it.
- **Link:** the folder stays where it is and SpoolBook indexes it in place, without renaming or moving anything. Linked models show in the app like any other. In the store's own tree, the model's folder is a placeholder holding `LOCATION.txt` (where the linked folder really lives, its path on each computer that has one, "linked, managed by SpoolBook") and a clickable shortcut (`.url` on Windows, `.webloc` on a Mac). That way, someone browsing the share natively knows to look elsewhere. We use a text file instead of a symlink because the store is often a NAS share used from both Macs and Windows PCs. A symlink made on a Mac usually shows up broken or as an odd file on Windows over SMB, and Windows symlinks need admin or developer mode, so a text file is the one thing that works everywhere. Symlinks stay an advanced option for local disks on Mac and Linux. A linked folder can be ingested later.
- Still open: review of the printer codes and the starter categories.

#### Where file reads and writes happen

| Mode | Model files go through |
|---|---|
| **Folder** (default) | This computer, straight to the folder (local, NAS share, synced folder) |
| **Connected to a Hub** | The Hub does the file work; phones and other computers send and receive through it |
| **Direct** (large stores) | Each computer talks to the storage itself, with its own credentials from the OS keychain, while the Hub or library keeps only the metadata |

Backends for the model store are the same interface as §3b: a folder (local, SMB/NFS share on a NAS or SAN), S3-compatible object storage (with presigned URLs, so big files skip the Hub), WebDAV or Nextcloud, and later SFTP. Plain FTP only over TLS, never in the clear. Storage credentials live only in each computer's OS keychain, never in the library. Thumbnails and `model.json` are cached locally, and big files can be cached too, so browsing a large remote store stays quick.

### Watchers: folders that feed the Vault (Lundo, 2026-12-16, planned)

> **Built, part 1 (2026-12-16):** watchers (the sheet, folder, move or copy, waiting until a file settles, ledger, `_spoolbook-failed/`, details, name patterns with a live preview, dry run, Run now, Take over, Retry) and Incoming review (tag, Vault filter, count on the Vault menu item, banner with Mark reviewed). Records are `watchers/<id>.json` in the Library. Sidecars and Make a project come next.

A **watcher** keeps an eye on a folder and brings new model files into the Vault on its own: a Downloads folder, a share a designer drops files into, a slicer's export folder. Each watcher knows what to do with what it finds: which category and tags to give, how to name the model, whether to read a sidecar file with details, and whether to make a `.3mf` project from bare STLs. Everything a watcher brings in can be marked **Incoming review**, so you can check and fix the details later.

#### Where it lives in the app

- The Vault toolbar gets a **Watchers** button next to **Add model**. It opens a sheet listing the watchers: name, folder, which computer runs it, state (watching, paused, can't reach the folder), last run, how many files it has taken, and any errors. From there you add, edit, pause, run now or delete a watcher.
- **Add watcher** is a short guided sheet:
  1. **Folder.** Pick the folder. Options: include subfolders; which file types to take (`.3mf`, `.stl`, `.obj`, `.step`/`.stp`, `.zip`, ticked by default except `.zip`); and how files group into models: **each file is a model** (default; files with the same base name stay together, see sidecars below) or **each subfolder is a model** (like adding a folder by hand).
  2. **What to do with the files.** **Move into the Vault** (default: the original is removed only after the copy is checked by size and sha256) or **Copy** (the original stays). **Wait until a file stops changing** for 10 seconds (adjustable), so half-copied files and downloads are left alone; `.part`, `.crdownload`, `.download`, `.tmp`, `~$…` and dot files are always skipped. **If the file is already in the Vault** (same sha256): skip it (default), or add it anyway.
  3. **Details.** Ownership, category and subcategory (the same pickers as the model page, so tier 2 can be left empty), tags, and a tick box **Mark as Incoming review** (on by default). A tick box **Read sidecar files** (JSON or XML, below) with a **Download a sample** link.
  4. **Name.** A name pattern with a live preview (below).
  5. **Make a project.** For STL, OBJ and STEP files: leave them as source files, **put them on a plate as they are**, or **auto-orient and arrange** (see "Making a .3mf from STLs").
- When a watcher is made and the folder already has files, it asks once: **take the files already here**, or **only new files from now on**. A watcher made for another computer (the Hub) leaves what's there on that computer's first look.
- **Dry run** shows what the watcher would do with the files there now (model names, folders, sidecars found) without touching anything.
- Phones see the list and can pause, resume or run a watcher; adding and editing happen on a computer, since they need a folder picker.

#### Which computer runs a watcher

- A watcher runs on **one** machine, named in its record, so two computers looking at the same share never race for a file. With a Hub, the Hub runs it by default (it's always on); the folder is then a path on the Hub's machine, picked through the Hub. Without a Hub, it's the computer that made it. Another computer can **take over** a watcher (for example when a Mac is retired).
- The folder is a per-computer path, like the model store, so the same watcher can move to a machine that mounts the share somewhere else.
- The folder is looked at every 30 seconds (adjustable). A file is taken once two looks in a row see the same size and time and it hasn't changed for the wait time: Finder and Explorer keep a copied file's old time, so the time alone doesn't say a copy has finished. Looking works the same on local disks and network shares (SMB, NFS), where the OS's file events are often missed. Using those events on local disks, for a quicker pickup, can come later.
- Each watcher keeps a **ledger** (path, size, modified time, sha256, what it became) in its library record, so a file is never taken twice, even in Copy mode.
- When a file can't be taken (unreadable, bad zip, store unreachable), the watcher records why and, in Move mode, moves it into `_spoolbook-failed/` inside the watched folder with a short `.txt` saying why, so someone looking at the share natively can see what happened. **Retry** puts it back.

#### Name patterns

The pattern makes the model's **name** (its title). The folder and file names follow from it with the store's usual rules (lowercase, hyphens, `_` between parts, §6f "Folders, file names and classifications").

Patterns use `[Token]` parts, picked from a list so nobody has to type them, with plain text in between. For example `[Category]-[FilenameNoExt]_watch` turns `Cable Clip.stl` in category Tools into **Tools-Cable Clip_watch**, stored in a folder `tools-cable-clip-watch/` (folder names use only dashes).

| Token | Gives |
|---|---|
| `[FilenameNoExt]` | the file name without extension (`Cable Clip`) |
| `[FilenameWithExt]` | the file name with it (`Cable Clip.stl`) |
| `[Ext]` | the extension (`stl`) |
| `[Folder]` | the subfolder it came from inside the watched folder (empty at the top) |
| `[Category]`, `[Subcategory]`, `[Ownership]` | from the watcher's details or the sidecar |
| `[WatcherName]` | the watcher's name |
| `[IngestDate]`, `[IngestDateTime]`, `[IngestTime]` | `2026-12-16`, `2026-12-16_0715`, `0715`, in the device's time zone (stored times stay UTC) |
| `[Counter]` | a running number per watcher (`001`) |
| `[Sidecar:field]` | any sidecar field, such as `[Sidecar:title]` or `[Sidecar:designer]` |

- The default pattern is `[Sidecar:title]` falling back to `[FilenameNoExt]` (a token can have a fallback: `[Sidecar:title|FilenameNoExt]`).
- An empty token drops out with the separator next to it, so `[Subcategory]-[FilenameNoExt]` with no subcategory is just the file name.
- Characters that aren't safe in file names are removed. If a model with the same folder already exists, `-2`, `-3`… is added.

#### Sidecar files

A **sidecar** is a small file next to a model that tells SpoolBook about it. It's optional: watchers work without one. The same format will be the body of a future upload API, so scripts, sites and other tools can hand SpoolBook a model with its details.

- **Pairing.** `Model.stl` and `Model.json` (or `Model.xml`) are a pair by base name. A sidecar can also list files by name (`files`), which is how one sidecar covers several parts, pictures and a readme. In "each subfolder is a model" mode, a `model.json` or `model.xml` in the subfolder describes the whole model.
- **Recognized** only when it has `"spoolbook_sidecar": 1` (JSON) or a `<spoolbook_sidecar version="1">` root (XML). Any other JSON or XML is kept as an ordinary document in `readme/`.
- **Fields** (all optional): `title`, `description`, `ownership`, `category`, `subcategory`, `client`, `shop`, `tags`, `designer`, `license` (SPDX id), `source_url`, `notes`, `variant`, `external_id` (the sender's own id, kept for round trips), `print` hints (`printer` code, `material`, `supports`, `plates`), and `files` (each with `path` and optionally `role`: part, image, doc, readme; `qty`, `group`, `material`, `color`, `notes`, like Edit parts).
- **Which wins.** Sidecar values fill in first and the watcher's details fill the rest (a watcher option can flip this). The watcher's tags are always added. A category the Vault doesn't know is kept as written, and the model is marked Incoming review with a note, so nothing is lost.
- **A broken sidecar** doesn't stop the file: the model is still taken, the sidecar is kept in `readme/`, and the model is marked Incoming review with what was wrong.
- **Samples.** The Watchers sheet has **Download a sample** (JSON and XML). The same files are in the repo: `docs/samples/model-sidecar.json`, `docs/samples/model-sidecar.xml`, with a JSON Schema in `docs/samples/model-sidecar.schema.json`.

#### Incoming review

- **Incoming review** is a built-in tag (`incoming-review`), shown as a chip with its own icon. It can't be renamed or deleted from the tag list.
- The Vault gets an **Incoming review** filter and a count badge on the Vault sidebar item, so new arrivals stand out.
- A model with the tag shows a banner: where it came from (watcher, file, when), any notes (unknown category, broken sidecar, orientation guessed), and **Mark reviewed**, which removes the tag. Several models can be marked reviewed at once.
- You can also add the tag by hand to anything you want to come back to.

#### Making a .3mf from STLs

> **Built (2026-12-16):** the **Make a .3mf project** card on a model with STL, OBJ or STEP parts (**On a plate, as they are** or **Auto-orient with OrcaSlicer**), and the watcher option (none, as they are, auto-orient). The result is the base `.3mf` when there's none, else a new revision on main. Auto-orient runs `--orient 1 --arrange 1 --export-3mf` without `--load-settings`, so Orca arranges on its default bed; Print setup fits it to a printer afterwards. STEP parts go to Orca as they are (one of each).

SpoolBook can already build a `.3mf` from STL parts (New project for a printer, `vault_parts_project`), and Orca's command line can orient and arrange. Both are used:

- **Make a project** is a tool on any model that has STL, OBJ or STEP parts, and a watcher option. The result becomes the model's base `.3mf` (r1) when it has none, otherwise a new revision, and the source files stay in `source/`.
- **Put them on a plate as they are** keeps each part's orientation from the file, drops it onto the bed and lays the parts out in a simple grid, using SpoolBook's own builder. No slicer is needed. Works for STL and OBJ.
- **Auto-orient and arrange** runs OrcaSlicer's command line without slicing, with the chosen printer's machine profile so the bed is right: `--load-settings <machine>.json --orient 1 --arrange 1 --export-3mf <out>.3mf <parts>`. `--allow-rotations` lets arrange turn parts on the plate. This also handles STEP files, which SpoolBook's own builder can't read. The `orient` and `arrange` options exist in Orca's current code (`PrintConfig.cpp`); they still have to be checked on Lundo's OrcaSlicer 2.5.4 on the Mac and on a Linux Hub (which may need `xvfb`) before building, the same way slicing was checked in PR 36. If Orca isn't found or fails, SpoolBook falls back to "as they are" and says so.
- Auto-orient picks the position with the least overhang, which isn't always what you want (figures, text that should face up), so it's off by default, and models it touched get the Incoming review note "orientation chosen automatically".
- The printer for the plate is a watcher setting (default: your default printer, or a generic 256 mm bed). The base `.3mf` stays a plain project; Print setup still makes the per-printer copy.

#### Later: automation pipelines

A watcher is a fixed recipe: take a file, fill in details, name it, maybe make a project. Later this grows into **pipelines**: a trigger, then steps, with conditions.

- **Triggers:** a watcher took a file, a tag was added (for example adding `make-3mf` to any model), a model was added by hand or by the upload API, a print finished.
- **Steps:** set details, make a project, auto-orient, render pictures, slice for a printer, add to the print queue, copy to a printer's SD card (offline printers), notify, call a webhook.
- **Conditions:** file type, category, tag, sidecar field, size.
- Watchers' options become the first steps of a pipeline, so an existing watcher turns into a pipeline without being set up again.
- The upload API (a Hub endpoint that takes a file plus a sidecar) is a watcher with no folder, and goes through the same steps.

#### Build order

1. Watchers: the sheet, folder, move/copy, wait-until-stable, ledger, details, name patterns with preview, Incoming review tag, filter and badge, dry run.
2. Sidecars: JSON and XML reading, pairing, samples and the download link.
3. Make a project: the tool on models, then the watcher option; Orca orient/arrange after checking its flags on 2.5.4.
4. Later: pipelines and the upload API.

### Standards used

- **3MF Core metadata** (Title, Designer, Description, Copyright, LicenseTerms, CreationDate) in every file SpoolBook writes.
- **3MF Production extension** UUIDs, to recognize the same build and parts across variants.
- **SPDX license ids** for licenses.
- **Moonraker's job history** as the model for print records and their states.
- **schema.org `3DModel` / `CreativeWork`** names for any extra descriptive fields in `model.json`.

There's no common standard for shops, clients and jobs (print-farm tools like SimplyPrint each have their own), so those are SpoolBook's own plain JSON, with CSV export.

### Reports

A Reports page built from spools, prints and jobs, with filters by date, material, brand, printer, shop and client:

- filament bought vs used vs wasted, by month, material or brand
- spend, and cost per print or per job (material plus machine time)
- success rate per printer, filament or model
- per-client and per-shop totals
- used-up spools, with each spool's history (bought, opened, dried, weighed, prints, used up). My filaments › Spools has a "Used up" filter, and they show per filament under "Show used up spools".

Reports can be saved, and every table exports to CSV.

## 6g. Notifications (Lundo, 2026-12-16)

Builds on "Alerts" (§6e). One list of things that want your attention, the same on every device, and later sent out the ways you pick.

### Step 1: in the app (built)

- **The wizard:** a wizard's bust holding a staff, right of the SpoolBook banner on the desktop and right of the page title in the phone's top bar. The orb on the staff glows and pulses while anything is waiting, in the color of the most urgent notice (purple news, amber warning, red critical, faster pulse for critical), with a small count. Still with reduced motion turned on.
- **Notifications page:** newest first; each notice has a button to the page that fixes it (the printer, the Print log, the filament, the Vault) and **Clear**; **Clear all**; cleared ones stay a week under "Show cleared this week" with **Bring back**, then are tidied away.
- **Where they live:** `notices/<id>.json` in the library (record kind `notice`), so the Hub, every computer on the library and every paired phone read the same list, and clearing on one clears everywhere. The id is the notice's key: the same thing seen twice, or by two computers, is one notice (a create refuses an existing id); a finished print seen by two computers within 3 hours counts once.
- **Two sorts:** *events* (a print finished, stopped, paused, a printer error) stay until cleared; *conditions* (a loaded spool running low, models waiting in the Vault) go away by themselves once fixed. A cleared pause or error is removed once it's over, so the next one can be raised.
- **Who raises them:** the computer that keeps the library (the Hub, or a desktop on the folder), every 20 s, like settling filament after a print. Phones and viewers only read. First sources: print finished / stopped (from the monitor's `ended`), print paused, printer error, a spool in a printer at or under the library's low mark (Settings › Workflow), Vault Incoming review.
- **Kinds** (`NOTICE_KINDS`, one row each in Settings later): print_done, print_failed, print_paused, printer_error, printer_offline, camera_problem, spool_low, drying_done, desiccant_due, humidity, vault_review, watcher_problem, other. Levels: info, warning, critical.

### Step 2: Settings › Notifications

- A row per kind with where it goes: **None**, **In app** (always on), **Push**, **Email**; quiet hours that critical notices skip; per printer or room later.
- The Hub (or the library computer) does the sending, once per notice, and notes on the notice where it went (`sent: {push: at, email: at}`), so two computers don't both send.

### Step 3: push

- **ntfy** first: a server URL (ntfy.sh or self-hosted) and a topic per library, an access token in the keychain; works on Mac, Windows and Linux desktops (ntfy desktop or browser) and on iPhone/Android through the ntfy app. A notice's link opens SpoolBook on the right page where the device can.
- **Apple:** macOS notifications from the desktop app (Notification Center, no server needed); then the iPhone/iPad app (needs a push relay through the app's Apple key, see §6e Alerts), and a Live Activity for a running print.
- Later: Android app push, Pushover, Apprise for everything else.

### Step 4: email

- SMTP settings (server, port, TLS, user; password in the keychain), a test button, and a daily digest option for info-level notices.

## 6h. Plug-ins and the data interface (Lundo, 2026-12-28)

The maker's guide is [PLUGINS.md](PLUGINS.md). Built in the first step:

- **Page:** Hub Settings › Plug-ins. One collapsible box per plug-in: on/off, state, settings, what it may do (each line can be switched off), what it did lately, update, remove (keep or delete its settings). Homebridge and Log forwarding are boxes too, built in and not removable.
- **Package:** a `.sbplugin` file (a zip) with `plugin.json`, `main.js`, `README.md`, `LICENSE`, an icon, `reagents/` and `enchantments/`. Nothing else is accepted. What is read in review is what runs: there is no compiled code. A pack of filaments or Enchantments has no code at all.
- **Running:** each plug-in's JavaScript runs in a program of its own, in an engine that gives it no way to files, the network, the keychain or the library. Its only way out is a message to SpoolBook, which answers what `plugin.json` names and the person allowed. Limits on memory, time, size and number of requests; Off kills the program. The engine is the only wall so far: the program itself runs with the person's rights, and on a Mac it is SpoolBook's own signed program (see Next).
- **Packs only add:** a filament whose id is already known is left out, and its values must be numbers in a sensible range. Changing one from a pack saves a whole copy of your own.
- **One data interface** (`crates/spoolbook-data`), for plug-ins now and the API later: named topics to read (spools, filaments, printers, prints, sensors, places) with a fixed list of fields each, and named narrow changes (a spool's weight, sensor readings, a message) that are checked strictly before anything is saved. The API should add sign-in and its own permissions on top of this, not a second set of shapes.
- **Checked list:** plug-ins are submitted as pull requests to `plugins/`, checked by a workflow that never runs them, reviewed and merged by the maintainer, then signed on the maintainer's Mac with the update key. The app takes only a signed list that isn't older than the last one, and only packages whose checksum is in it. A withdrawn plug-in is turned off everywhere. A file from elsewhere installs only after a clear warning. SpoolBook registers the `.sbplugin` ending with the system, and opening one leads to that same question.
- **Sharing Enchantments (Lundo, 2026-12-28).** Print setup › Enchantments › Share makes a pack of your own ones, as a file or as a filled-in submission form. Only settings on a fixed list can be in one, never G-code or `post_process`, which would run programs. The computer with the plug-in writes them to `settings/shared-enchantments-<device>.json`, so phones and joined computers have them too; your own copy wins over a shared one.
- **Off by default:** without a plug-in installed, nothing runs, and GitHub is contacted only when Add plug-ins is opened.

Next:

- **Shutting the engine in with the system (needed before other people's plug-ins with code are listed).** A hole in the JavaScript engine must not reach the person's files or SpoolBook's passwords. A small program of its own instead of SpoolBook itself, signed without any keychain rights, that gives up everything before it reads any code: a sandbox profile on macOS, seccomp and Landlock on Linux, a restricted token and a job on Windows. A test on each system tries to open a file, connect, start a program and read the keychain from inside, and has to fail. Whether the keychain answers the engine today isn't tested.
- **Choosing the computer (Lundo, 2026-12-28; plan).** Each plug-in's box gets "Runs on": the Hub or a Familiar. The plug-in's program starts there, its messages go to the Hub over the Familiar's paired connection, and the Hub still checks and answers all of them, so what it may do and what gets saved is decided in one place. The format needs no change: a plug-in never learns or chooses which computer it is on. Its web requests are then made from that computer, so it can reach what only that computer reaches; the Familiar applies the same address rules. One computer runs a plug-in at a time, with a lease like the other shared jobs (§6c).
- **Moving without losing anything (plan).** The Hub keeps the settings, what was allowed, and the plug-in's memory, so changing "Runs on" moves only the program. For a second Hub (planned separately), these are copied between the two paired Hubs, passwords over that encrypted connection from keychain to keychain. They are never put in the library folder: anyone who can write there could otherwise install code. A signed package is fetched again; one from a file is sent along with its checksum.
- **A page of its own in the sidebar (Lundo, 2026-12-29; plan, not in the first version).** See "Plug-in pages" below.
- Managing plug-ins from a paired phone or computer; themes as plug-ins; Spoolman and Tailscale as built-in boxes with an off switch.

### Plug-in pages (Lundo, 2026-12-29; plan)

A plug-in can bring a page of its own, opened from an icon in the sidebar. Lundo's example is an app like Layerling behind an icon.

**What people see**

- A **Plug-ins** group in the sidebar, only there when a plug-in has a page. It folds, and its items can be moved and hidden per device like the others.
- Showing a page is a line of its own under "What it may do" ("Show a page in the sidebar"), with the maker's reason. It can be refused at install and switched off later; the rest of the plug-in keeps working. Off, removed or withdrawn, the icon goes too.
- SpoolBook draws a bar above the page with the plug-in's icon and name, and a menu to its settings. The page can't cover the bar or fill the screen, so it can't pass itself off as SpoolBook asking for a password.

**Two kinds**

1. **A page in the package:** the plug-in's own HTML, scripts, styles and pictures in a `page/` folder, readable source like `main.js`. For things made for SpoolBook.
2. **An app that runs somewhere else,** like a self-hosted Layerling: the plug-in names a setting that holds its address, and SpoolBook shows that address. The app stays unmodified, is credited, and gets **no data at all** from SpoolBook. Handing it a model is a separate step a person takes, through the files and shared folder already planned for Layerling (§6). SpoolBook doesn't install or run containers for it.

**Keeping a page apart**

- It sits in a sandboxed frame with an origin of its own: no access to SpoolBook's page, storage, sign-in or commands, no pop-ups, and no moving the main window elsewhere.
- A page from the package loads only its own files. Its content policy blocks every connection, and SpoolBook's own policy lets the frame show nothing but that page, so it can't send data out by going to another address.
- Its only way to data is a message to SpoolBook. The Hub answers it exactly like a request from `main.js`: same topics, same permission lines, same limits (`crates/spoolbook-data`). A page never gets more than its plug-in has. Passwords in its settings aren't given to a page.
- **To prove before it ships,** on every system: a test page tries the desktop app's commands, the iPhone app's bridge (some of its calls don't check today that they come from the main page), SpoolBook's storage, a web request, WebRTC and going to another address. Each has to fail. If WebRTC can't be blocked everywhere, a page that reads data counts as one that can send it, and the install question says so.

**Phones and joined computers**

- The Hub hands out the page over its paired connection, so phones, tablets and joined computers show the same one. On a phone it's under More. Withdrawing it on the Hub stops it for all of them.
- The page has to fit a phone. SpoolBook tells it the size and the theme's colors.
- What a page shows is what its plug-in may read, which can be more than the person looking may see. So each page has "Who can open it", at first only people who can manage the Hub, and a request also needs the rights of the person who is looking.
- An outside app is opened by the device itself, so it has to be reachable from there. A plain `http://` app can't be shown inside the Hub's secure page, and some apps refuse to be framed. Then the icon opens it in the browser instead.

**The system sandbox**

A page runs in the web view, which the system already shuts in, and not in the plug-in engine. So it neither needs nor replaces the sandbox around the engine. Pages do count as code: other people's aren't listed until the engine's sandbox is built *and* the tests above pass, and `plugin list` has to look for `page/` as well as `main.js`. An address-only plug-in has no code, but it is reviewed as one that shows an outside website.

**The format can take it**

- Pages come with `"api": 2`. Today's SpoolBook already answers a higher number with "This plug-in needs a newer SpoolBook", and leaves such plug-ins out of the list without losing the others.
- `"api": 1` plug-ins stay valid and unchanged. Nothing in today's format has to be reserved or renamed.
- A sketch: `"pages": [{ "id": "main", "label": "Bench scale", "why": "…", "show": "page/index.html" }]`, or `"setting": "address"` instead of `show`.

**Order:** the engine's sandbox, then pages for our own plug-ins, then other people's, then outside apps. Outside apps could come earlier, because they get no data.

### What plug-ins offer to automation (Lundo, 2026-12-30; plan)

Today a plug-in reads, changes and connects, but nothing in SpoolBook can use what it knows or can do, apart from temperature and humidity readings. With automation (planned for 0.5.3) a plug-in can **offer** three things, each named in `plugin.json`:

| | For example | In a workflow |
| --- | --- | --- |
| **Reading** | Air quality 12 µg/m³; dryer door open | A trigger ("goes above") or a condition ("is below") |
| **Event** | A bin was emptied; a button was pressed | A trigger |
| **Function** | Turn on the fan, with a speed; weigh now, which gives back grams | An action. What it gives back can be used in later steps |

A sketch of the format:

```json
"offers": {
  "readings": [{ "id": "air", "label": "Air quality", "type": "number", "unit": "ug/m3", "stale_minutes": 10 }],
  "events": [{ "id": "door-opened", "label": "Dryer door opened", "fields": [] }],
  "functions": [{ "id": "fan", "label": "Set the fan", "why": "Clears fumes after a print.",
                  "inputs": [{ "key": "speed", "label": "Speed", "type": "number", "unit": "%", "min": 0, "max": 100 }],
                  "returns": [] }]
}
```

- **Typed, so SpoolBook can draw and check it.** Inputs use the shapes settings already have (number, switch, choice, text), plus pickers for a printer, spool or place. Units come from a fixed list, so °C and °F or grams and kilograms aren't mixed up. SpoolBook checks what goes in *and* what comes back.
- **SpoolBook's own things are described the same way:** a print ended, a spool is low, a sensor's humidity, send a notification. Automation then works from one catalog and has no special case for plug-ins, and the later API can offer the same catalog. The shapes belong in `crates/spoolbook-data`.
- **In the code:** one new function, `onCall(id, inputs)`, and two new things to `write`: a reading and an event. Only offered ones are accepted.
- **Ids keep their meaning.** If an update takes away an offer, or changes its inputs or unit, the workflows that use it are paused and the person is asked to look at them.

**Who may call a function**

- A person pressing it, or a workflow a person made. **Plug-ins can't call each other.** Otherwise one that may only read could get another to act, or pass data to one that may connect to the internet. A workflow can join two plug-ins, and then the editor says that data goes from one to the other.
- Each function is a line of its own under "What it may do" and can be switched off.
- A function runs with its own plug-in's permissions and never gets its caller's. A person needs the rights for what it does. A workflow has the rights of whoever last saved it, checked at each run.
- **A plug-in's word isn't trusted on how harmless a function is.** SpoolBook works that out from the permissions: one that can connect may act on something outside SpoolBook, and is shown that way.

**Anything that acts on a printer**

- Goes through SpoolBook's own printer commands, a permission apart from reading and given per printer. SpoolBook applies its own limits every time, whatever the plug-in asks.
- Pausing is one permission. Starting, heating and moving are another, off at first. A print never starts by itself unless the plate is known to be clear.
- A plug-in that connects to a printer or its smart plug directly goes around those checks. Review looks for that, and the install question says it.

**When something goes wrong**

- A reading that is too old, or a plug-in that is off, makes a condition *unknown*. The workflow then doesn't act, and says why. It never counts as yes or no.
- An action isn't repeated by itself after a failure or a timeout, because it may have happened.
- Workflows that set each other off are stopped after a few rounds, and each has a limit on runs per hour.
- Every run is in a log: what started it, what was checked, what it did. "Try it" shows what would happen without doing it.

**Workflows** (decided, Lundo, 2026-12-30): first a plain list, **When / Only if / Then**. It is saved as steps with ids, where an "if" step can hold two lists of its own (then, otherwise). The list view makes only simple ones at first. A flow chart comes later, for branches, waiting and longer chains. It shows and edits the same workflows, without converting them. The Vault's pipelines (§6f, "automation pipelines") use this too and don't become a second system.

**Checked against today's format:** nothing has to change now.

- `offers` comes with a higher `"api"` number. Today's SpoolBook says such a plug-in needs a newer one, and leaves it out of the list without losing the others. `"api": 1` plug-ins keep working unchanged.
- `events` (what wakes a plug-in) and `actions` (buttons in its box) keep their meaning. A button isn't offered to automation by itself: its maker expected a person to press it. To offer it, they add a function.
- Temperature and humidity sent through `sensors.readings` can be used by automation as they are, without a new version of the plug-in.
- One cost: when a plug-in moves to a higher number, people on an older SpoolBook aren't offered its updates until they update SpoolBook. Withdrawing it still reaches them.

**Order:** SpoolBook's own readings, events and actions first, with the list view. Then readings and events from plug-ins, then functions, and printer commands last. Other people's plug-ins with code still wait for the system sandbox.

### Our own plug-ins next: home automation (Lundo, 2026-12-30; plan)

Once the plug-in system is out and settled, SpoolBook gets more plug-ins of its own, starting with other home automation systems. They are made like anyone's, in `plugins/`, so they also show makers how it's done and where the format falls short.

- **Home Assistant** first. Reading its temperature and humidity sensors needs only its web address and a token, which today's format can do. Other kinds of sensors, and switching things on and off, need offered readings and functions (above).
- **MQTT** (Zigbee2MQTT, ESPHome, Tasmota) needs a connection that stays open, which plug-ins don't have yet. The Hub would hold it, as planned for printer connections in §6i, step 3.
- **Others,** such as openHAB, Hubitat or Homey, by what people ask for. Each one's current interface and terms are checked before it is built.
- Homebridge stays built in for now, with its box on the Plug-ins page.

## 6i. Untested printers: check, report, fix (Lundo, 2026-12-28)

SpoolBook has been tried on a handful of printers and knows of hundreds. People with the others should be able to try theirs, send back what a fix needs, and hear when there's something new to test. All of it is opt in, and they see everything they share.

**How it goes round**

1. **Check.** Printers › Edit › Check my printer… asks the printer read-only questions, whatever its maker (`spoolbook-probe`).
2. **Look.** The person sees what SpoolBook understood, marks it right or wrong, and reads the whole report. Private details are hidden before they see it, and each part can be left out.
3. **Send.** Only on Send, to a private inbox on spoolbook.net (`inbox/`). No account; the app keeps a key for that one report.
4. **Sort.** New reports are grouped by printer, connection and SpoolBook version, and compared with those already known.
5. **Fix.** The answers in the report become a test, the connection is changed until it reads them, and the maintainer reviews it like any other change.
6. **Tell.** The report gets an answer. The sender's SpoolBook asks for news every few hours and shows a notification. Then back to 1.

A printer joins the tested list (`TESTED` in `app/src/tester.pure.ts`) once a tester says it reads right.

### Step 1: check, report, inbox, answers (built)

Steps 1 to 3 and 6 above, `scripts/printer-reports.mjs` to read and answer, and the guide "Try a printer nobody has tested". Rules:

- The check never sends a command that moves, heats, starts, stops or takes control. It asks only the address typed, and only on the person's own network.
- Hiding happens twice: by the field's name and by what the value looks like. When unsure, it hides.
- Not offered to phones or through the Hub: it reaches into the computer's network.

### Step 2: sorting by itself (planned)

A daily job reads what's new, groups it, and writes up each group: which printer, what's wrong, which fix it needs. For a clear case it prepares the test and a draft pull request. It never merges, publishes or answers a tester by itself.

What a report says comes from a stranger: the job reads it as data, runs with no access beyond the inbox and a draft pull request, and checks again for private details before anything from a report goes into the public code.

### Step 3: small fixes without waiting for a release (planned, after plug-ins)

A connection becomes a plug-in (§6h): a file that says what to ask a printer and how to read the answer, run apart from SpoolBook, limited to that printer's address. So one printer's fix can go out by itself.

- **Test fixes** are signed like every plug-in, and offered only to people who sent a report for that printer and turned on "Try test fixes". SpoolBook asks before installing one.
- **Going back** is one press, and a bad one can be withdrawn for everyone.
- When testers say it's right, it goes to everyone with that printer, then into SpoolBook.
- **Open connections:** the Hub holds the WebSocket or MQTT connection, only to an address the plug-in's file names or the person typed, and hands each message to the plug-in as an event. Each run has a time limit.
- **Live state** is a new checked kind of data in `crates/spoolbook-data`, tied to a printer the person picked.
- **Printer commands** are their own permission, apart from reading.
- **Test versions** sit in a separate `testing` list inside the same signed list, with a plain version number higher than the released one.
- Test fixes read only. One that starts, pauses or stops prints needs its own yes from the person, each time, and more than one tester.

## 7. Sanctum: the optional server

The **Sanctum** is a SpoolBook server you can self-host or use as a hosted service. SpoolBook stays **offline-first**: the desktop and phone apps keep a full local copy and work without it. The Sanctum adds what files alone can't do well.

### What it adds

- **Real accounts and permissions:** sign-in with local passwords or OIDC (Google, Microsoft, Authentik, Keycloak). Guild roles are enforced by the server, not just the app.
- **Live sync:** clients push their journal entries and pull everyone else's since their last cursor, with a WebSocket for instant updates. Seals become real locks.
- **Storage of your choice:** metadata in PostgreSQL (or SQLite for a small home server). Model blobs on local disk or any S3-compatible bucket.
- **Your own data in the cloud:** each user's companions, Chronicle, Vault, attunements and personal Lore are stored privately on the Sanctum (or a hosted one), with sharing to a guild or the public only when chosen.
- **Web app:** the same UI as the desktop app, served in a browser, for browsing the Vault, Lore and inventory from anywhere.
  - **Web client from the Hub (planned, Lundo, Dec 9).** A Hub or server install can serve the full SpoolBook UI to browsers on the network, for people without the native app. Settings › Web server:
    - on or off, port, and which network interface to listen on
    - HTTP or HTTPS; for HTTPS, the Hub's own self-signed certificate (the one phones already pin) or an imported one (PEM certificate + key, or PKCS#12), with its expiry shown and a reminder before it runs out
    - who may sign in: paired devices first, then accounts and roles when multi-user lands
  - **What a browser can't do,** and what it gets instead: no local files, so Open in slicer and Cast become **Download** (the `.3mf` project or a preset bundle to import), and imports (projects, preset packs, model files) become **Upload**. No slicer launching and no watched folders. Features that need the native app are labelled so, rather than hidden.
  - Later: import and export connectors for model sites and shop listings (metadata only, within each site's terms; see Portals).
- **Updates feed:** Lore updates, enchantment packs, refreshed vendor profiles, and server-side data sheet parsing, delivered to clients (the "web backend" idea from the start of planning).
- **Scroll hub:** an optional public or guild-only place to share and discover scrolls.
- **Print-farm hub (later):** a Sanctum on the same network as the printers can run the Scrying adapters for every companion, so loaded spools and status are known even when no desktop app is open.

### How it's built

- Rust (`axum`) server reusing `spoolbook-core`, so validation, Lore checks and spell building are identical to the desktop app.
- Sync protocol = the guild journal (§3a) over HTTPS: `POST /journal`, `GET /journal?since=<cursor>`, `PUT /blobs/<sha256>`, `GET /blobs/<sha256>`, plus `/seals` and `/auth`.
- Shipped as a **Docker image** with a `docker-compose.yml` (server + Postgres + optional MinIO). Runs on a NAS, a Raspberry Pi 5-class box, a VPS or a cloud host.
- **AGPL-3.0** fits well here: anyone who hosts a modified Sanctum for others must share their changes.

### Phasing

The Sanctum comes after the desktop app is solid (step 8). Its first, small version is the Hub (§6e), which serves phones, tablets and other apps on the local network. The storage interface (§3b) and journal format are built in step 2, so adding the server later is a new backend, not a rewrite.

## 8. Open questions for Lundo

1. ~~License~~ **Decided 2026-11-30: AGPL-3.0**, with a donation link (GitHub Sponsors / Ko-fi). See research §2.
2. ~~UI framework~~ **Decided 2026-12-01: React** (TypeScript, built with Vite), chosen for future contributors.
3. **Units:** metric only, or also show °F?
4. **Exports wanted:** could you export one filament and one process preset from each of your slicers, plus one saved `.3mf` project from each? That confirms the folder paths and `.info` details marked "verify".
5. **Barcode sharing:** OK for SpoolBook to offer submitting new barcodes and colors back to the community databases (opt-in, reviewed each time)? Which first: Open Filament Database (easiest for users) or OpenPrintTag?

### Drying and desiccant, kept without fuss (Lundo, 2026-12-03)

- **Mark dried on Move.** Leaving a dryer (a place of kind dryer): "Mark dried today" is on, and can be unticked. Leaving something that *can* dry (a feed like ACE 2 Pro or AMS 2 Pro, or a place ticked "Can dry"): offered, off. Elsewhere: not asked. Loading a spool that's been in open air past its material's limit shows "Dry it first?" (a note, never a block). Spools keep `dried` (the day) and `dried_at` (UTC).
- **Desiccant.** Places and feeds can hold desiccant (on by default for dry boxes, vacuum bags and filament units rated desiccant or drying; a checkbox where you edit them). Each keeps `desiccant: { changed (UTC), every_days (default 30), readings[] }`. Look up on a place or printer shows its desiccant with **Fresh desiccant in** and an optional humidity reading; the Desiccant tile does just that; Home lists what's due under "Needs attention". Nudges only.
- **Suggestions log** (Lundo, 2026-12-04). When SpoolBook works out a change but can't be sure it happened (it saw a sliced file use 42 g of PETG Grey #3 but doesn't know when or whether it printed), it doesn't change anything. It adds a suggestion: "Take 42 g off PETG Grey #3 (from Bracket v4, sliced 11:20 PM)" with **Do it**, **Change** (edit the amount or the spool first, e.g. it printed to 80%), **Snooze** and **Ignore**. Suggestions wait in a log (Home "Needs attention", and the phone's Tasks tab), each keeps where it came from, and what was done or ignored stays in the history so it can be undone. Same pattern for any guess: a spool seen in an ACE slot, a print that probably finished, desiccant due. As connections get better (slicer hand-off, then the printer reporting the finished print and its real usage), the same suggestions can be applied automatically, with a per-kind switch "Apply on its own when the printer confirms it" (off by default) and still undoable.
- **Time.** Moments are stored in UTC; each device shows them in its own time zone (Settings > Time zone, default the device's). Days ("today") are the day in that zone.
- Later: in-dryer timers, "Sealed", weigh on unload, reading humidity from the printer (ACE 2 Pro) when its API allows.

### Places inside places, and boxes that feed a printer (Lundo, 2026-12-03)

- **Capabilities are checkboxes.** Desiccant starts ticked only for dry boxes and vacuum bags; a printer's feeds (an ACE 2 Pro with a printed desiccant holder) start unticked. "Dries" starts ticked only for units that have a dryer built in.
- **Nesting.** A place can sit inside another (`in`): Room › Shelf › Dry box. Names read with their path ("Cereal box 3 (Garage › Shelf 2)"). Kinds (room, shelf, dry box, dryer...) only suggest defaults. Removing a place moves what's inside it up one level.
- **Move a whole box.** Scanning a place in Move offers "Move it itself, with its spools": its spools stay in it, only the box's `in` changes.
- **Dock a box to a printer slot** (a cereal-box dry box feeding the A1 through a bowden tube): the box records `docked`, and the spool feeding from it loads into the slot with `location.box`. With several spools in it, Move asks which one feeds. Unloading that spool, loading another into the slot, or moving the box on puts the spool back in the box.

### Later: sensors and alerts

- Humidity and temperature from home automation, linked to a place or feed: Home Assistant (REST/WebSocket) first, MQTT (Zigbee2MQTT, ESPHome, Tasmota), maybe Govee or SwitchBot; printer-reported humidity (ACE 2 Pro, AMS) when reachable.
- The Hub (server mode) keeps readings (a small graph per box) and checks rules ("over 20% RH for 2 h", "desiccant due").
- Alerts out: ntfy or Pushover, back to Home Assistant, email; phone-app push later (needs an Apple push relay).

### A phone without a Hub: folder mode (planned, Lundo 2026-12-03)

- First launch of the iPhone app offers: **Connect to a Hub**, **Open a library folder**, or **Create a new library**. The folder can be in iCloud Drive, Dropbox, OneDrive, Google Drive or a NAS share, picked with the Files picker (the app keeps lasting access with a security-scoped bookmark).
- A library made on the phone is the normal library layout, so the desktop app opens the same folder as is.
- The phone reads the records, but writes only small hand-off files in the library's inbox (the hand-off design above), so two devices never fight over one file and nothing is locked. A desktop or Hub applies them; until then the phone shows them as "waiting".
- The phone does the guided tools (Add, Move, Look up, marks, desiccant). Label PDFs, imports and slicer work stay on the desktop.
- **Turn it into a Hub later**: on the desktop, open the folder and switch on Hub mode. The data stays where it is; phones using the folder see "This library now has a Hub" and pair.
- Needs: the web app bundled inside the iPhone app (not only loaded from a Hub), and a small library reader/writer in the app (Swift) behind the same `api` calls.
- Device integrations to come: docs/research/devices.md.

### Label stock catalog (Lundo, 2026-12-07)

Sheet stocks move from code to a data list (brand, product number plus the other numbers it is sold under, shape, size, count, grid, margins, pitch, page size, and whether the margins are published or our best guess). The picker shows only **My stocks** (the ones you pinned or made) by default, with **Find a stock**: search by number, any alias matches, filter by shape and size. Pinning adds it to My stocks; nothing else clutters the list. **Duplicate & adjust** (built: "my copy" + Test page in Page layouts) makes your own from any stock, saved in the library. A one-time importer can bring in gLabels' Avery templates (GPL-3.0, compatible with our AGPL-3.0, credited in CREDITS.md); it is a script run by us, never hand-copied. **Built Dec 7 (first part):** sheets measured from Avery's own template PDFs (Lundo sent them): 5224 (1 in round, 48), Presta 97197 (1 in square, 48), 94082 (1¼ in round, 48) and 94505 (30), 94091 (1½ in round, 30) and 94506 (20), 22805 (1½ in square, 24) and 94106 (20), 22806 / 22807 (2 in square / round, 12), 5366 (folder strips for shelves and bins); 5160 confirmed, 5167 column spacing fixed (2.05 in). Each keeps Avery's "template compatibility" numbers as aliases, so typing the number on the box finds it (Print labels and Page layouts). Built-in templates sized for them (round 1¼ in and up, round 2 in, square 1½ in and up, square 2 in), each stock opening on the one that fits. `tests/labels/check.mjs` (CI) checks every sheet fits its page. Still to do: pinned "My stocks", round/square toggle for sheets sharing a grid, bleed, stock data as JSON, the gLabels importer. 94066, 94072 and 94102 re-measured from their PDFs the same day (94066 and 94072 had been off; 94102's guess was right).

**Paper printer profiles (Lundo, built Dec 7):** a printer's own scaling is fixed once, not per sheet. Office printers often stretch or shrink the page slightly (Lundo's Brother laser prints a 5224 sheet about 2 mm narrow by the last column at 100%), so labels drift more the further they are from the corner. A **profile** (name, optional print-dialog printer name, Across %, Down %, Move right/down mm) is applied only when the PDF is made: positions and label sizes scale from the page's top-left corner, then shift. Label stocks are never changed, and "As designed (no correction)" is always on the list. Profiles live in `settings/labels.json` `paper_printers`, so every computer printing to that printer shares them; each computer remembers the one it used last; Duplicate lets people keep their own. "Work out %" turns a measured drift (last column / bottom row off by N mm on a test page) into the percentage. Reprints from the Labels page reuse the profile the variant last printed with, and each label's `printed[]` entry records it. Test pages draw a 100 mm ruler (scaled by the profile, so it should measure 100 mm once the profile is right) and ask PDF viewers not to scale (`PrintScaling: None`). Per-stock nudges stay as a small extra on top.

**Template per kind (built Dec 7):** in Templates, each template has "Use for … labels on: Spools / Printers / Printer slots / Shelves and places / Other things / Blank labels", set per shape (round, or square and rectangle). A sheet that mixes printers, slots and spools prints each label with its kind's template when it fits the stock, else the usual default; picking one template for a sheet still overrides all. Later: per-kind pickers on the print panel, a per-label override, and starter Printer / Slot / Shelf templates.

### Labels workspace and Places section (Lundo, 2026-12-03)

- **Labels** (its own page): your stickers as an inventory of *sheets* (codes made together, saved in `settings/labels.json` `sheets`). **Add more labels** defaults to N blank labels on the chosen stock with a start position; it can optionally also make labels for printers, slots, places and spools that have none (all unticked by default), shown as a list where any row can be removed before anything is made. Each sheet lists its codes with a picker to link, relink or unlink each one, and ✕ to delete a code. A sheet can be printed several ways (*variants*: other stock, each with its own start position), so 30 codes can be ¾ in squares and also three pages of 2×4 in shelf labels; faces are drawn at print time, so a code linked later prints its thing's name. Older printings show up as sheets from the labels' print history.
- **Places** (its own page): rooms at the top as boxes with their shelves, boxes and printers inside, plus what's not in a place; open any place for its contents (places, printers, filament), desiccant, label and settings; add a place inside it or put a printer there (`Companion.in`).
- Later, with the immersive names option: themed names for kinds (a room could be a Spell Lab, a shelf a Spell Tower).

### Sites, default shelves and where you are (Lundo, 2026-12-03)

- **Locations** is the word in the app (it was "Places"; records stay in `stash/places/`). Nesting is Site › Room › Shelf › Box.
- A **site** is a building or address (`kind: "site"`, optional `address`). One site can be the **default site** (`default: true`).
- Any shelf, cabinet or rack can be the **default shelf** for its site or room (`default: true`; one per site or room, saving one clears the others). A new site comes with a Shelf that is its default.
- Spools never put anywhere (no `location`) count as on the library's default shelf, the default site's. With no default shelf set up, the Locations page offers "Set up Home and its shelf": a Home site and a Shelf, both defaults you can rename or change, and it moves the top-level locations you already have into Home.
- **Where you are** is a per-device choice (`localStorage` `spoolbook.here`, like the time zone): a site or room, picked from the 📍 chip in the phone's top bar, in Settings, or "I'm here" on a site or room. Add and Move start at that place's default shelf (a room without one uses its site's). On a phone, My filaments and My printers show only what's there, with "All locations" a tap away; computers start at all locations with the same filter.
- Printers and feeds can sit in sites, rooms, shelves and cabinets, not in dryers or dry boxes (docking a box is how a dry box feeds a printer).
- Later: pick the site from the phone's location, if the person allows it.
- Later (Lundo, 2026-12-03): **Apple Home rooms.** An opt-in switch in the iPhone app. A location's settings get an "Apple Home room" picker (HomeKit's rooms in the person's home), and the room's temperature and humidity sensors are read with HomeKit and saved to that location as readings (source "Apple Home"), feeding the same humidity history and nudges as manual readings. Limits: HomeKit is iPhone/iPad only (the Mac app can't read it) and iOS only lets an app read it while the app is open, so readings refresh when the phone app is opened, not around the clock. Round-the-clock readings and alerts come from the Hub through Home Assistant or Homebridge (which can see the same HomeKit sensors). Needs the HomeKit capability and a permission prompt. Planned order: (1) a Homebridge connector in the Hub (reads accessories from Homebridge's Config UI X API; address and login entered by the person, kept in the keychain; works on Mac and Windows, around the clock); (2) Apple Home in the iPhone app; (3) a small Mac Catalyst "SpoolBook Home" helper on the Hub Mac, if macOS keeps HomeKit readings coming in the background; (4) Home Assistant and MQTT for everyone else.

### Homebridge sensors (built 2026-12-03)

- Settings, Homebridge (on the computer): address (port 8581 is added if left out), a Homebridge user and password, how often to check (5 minutes). Test and save signs in (`/api/auth/login`, or `/api/auth/noauth` with no user), lists accessories (`/api/accessories`, needs Homebridge's insecure mode) and keeps the address in `settings/sensors.json` and the login in this computer's keychain (`SpoolBook Hub` / `homebridge-<library id>`).
- Each temperature or humidity accessory is listed with its values and a location picker; linking writes `sensor: { source, id, name }` on the place (one place per sensor). Ids are `homebridge:<bridge>:<accessory>`.
- The computer running the Hub (or the open app when no Hub runs) checks linked sensors and appends a line per sensor to `sensors/readings/<UTC day>.jsonl` (`t`, `id`, `c`, `rh`). Phones read them through the Hub (`sensor_readings`).
- A location shows its sensor's humidity and temperature now and a week of humidity (°F for en-US); its box shows "💧 41% · 65°F".

### Familiars: helpers near the printers (Lundo, 2026-12-03, planned)

A **Familiar** is a small helper that sits near the printers and feeds the Hub what it hears. It pairs with the Hub like a phone does (code or QR, then a token), shows up under Library and sync with what it can do, and is optional.

- **Software Familiar.** Any computer that isn't the Hub can run one: installing SpoolBook offers "Use this computer as a helper for <Hub>". macOS (universal, so old Intel minis work), Windows, and Linux (a Raspberry Pi). Modules, each switched on separately: Bluetooth sensor listener (hygrometers), USB scale (HID), USB NFC reader (PC/SC, read only), USB or Bluetooth barcode scanner (keyboard mode), and on a Mac the Apple Home reader (the Catalyst helper). Lundo's case: a wall-mounted dual-core i7 mini with a 27" display, within 10 feet of the printers.
- **Hardware Familiar.** An ESP32-S3 board in a printed case, flashed from the app (ESP Web Tools over USB). ESPHome-based firmware so it stays open and Home Assistant can use it too. Optional parts: Bluetooth proxy for hygrometers (no extra part), SHT41 temperature and humidity, HX711 + load cell scale, NFC reader (read only, never writes or clones vendor tags): a PN5180, which also reads the ISO 15693 tags OpenPrintTag uses, or a cheaper PN532 for NTAG only, a QR/barcode scanner module (GM65/GM861 class, serial) or a USB scanner through the S3's USB host, a small screen and a buzzer for "scanned, put it in slot 2". About $20–40 in parts. A printable case (and a dry-box lid version) goes with it.
- **The software Familiar is its own small background app** (Lundo, 2026-12-03): installable from any SpoolBook computer, and when that computer isn't the Hub it talks to the Hub over the network, so it keeps reporting while the computer is on even with SpoolBook closed. macOS first (Catalyst, so it can read Apple Home: Lundo's Meross MSH300HK hub is paired to Apple Home directly, which Homebridge can't read), Windows later. Each power is asked for separately, with the OS permission prompts it needs (Home data, Bluetooth, folders).
- **Slicer hand-off and hot folders** (a later Familiar power, ties to §6b/6c): SpoolBook sends an artifact to a slicer by writing it (e.g. a Bambu Studio .3mf) into a watched hand-off folder and opening it in the slicer. The Familiar watches that folder (and the slicer's export folder, with permission): when the project is saved or G-code is sliced, it brings the new version back into the library as a new revision of the artifact, with the G-code (Incantation), optionally enhanced (Cantrips), so the library keeps every version.
  From a sliced file it reads print time, grams per filament and the presets used, to suggest "take 42 g off PETG Grey #3 when printed" and link the print to its spools. Nothing is overwritten; you choose which version is current. It watches only folders the person picks.
- **Watch slicer presets** (Lundo, 2026-12-04; a manual switch per slicer, off by default, ties to §4.5 and step 3 push/pull): when on, the Familiar watches that slicer's user preset folders (filament, process, printer) and offers new or changed presets ("Found 2 new filament presets in Orca: PETG Grey Fast, TPU 95A slow", Import). An imported preset becomes a neutral spec in the Library (an Enchantment, or a reagent/companion preset), with version history and credit ("built by Lundo from Orca, v3"). Specs translate between slicers: Orca-family JSON with `inherits` chains (Bambu Studio, Orca, Anycubic Next, Creality Print), PrusaSlicer INI, Cura `.inst.cfg` later; settings a slicer lacks are listed as "not carried over", never dropped silently.
  **Cast to slicer** writes SpoolBook's own presets (and translated ones) into the user preset folder, named and tagged as ours so later casts update them; it never overwrites a preset it didn't write without asking. Slicers read presets at start, so it says "Bambu Studio is open: the presets appear after a restart". Cloud sync of user presets is left to the slicer; SpoolBook never talks to slicer clouds.
  Guardrail, even with the switch on: only preset files inside preset folders are read or written. Login and account files are on a hard block list and never read or copied (`AnycubicSlicerNext.conf`, Creality's `user_info.json`, and any slicer app `.conf` or file holding sign-in tokens).
- Both kinds send readings and scans to the Hub over the network; the Hub keeps the history and the alerts. The headline use: set a spool on a hardware Familiar and it reads the tag or QR, weighs it and updates the spool, no phone needed. Order: software Familiar on Mac/Windows (Bluetooth hygrometers, USB scale) → Pi → hardware v1 (sensor + scale) → NFC and QR. Study and credit existing open ESP32 spool projects.

### Familiar v1 (built 2026-12-04)

- `crates/spoolbook-familiar`: the helper, a background program with no window (macOS, Windows, Linux). `spoolbook-familiar pair '<link>'` uses the phone pairing link; the link now carries `ca=<fingerprint>` (first 16 bytes of the Hub CA's SHA-256), so the helper downloads the CA, checks it and pins it. It pairs as `kind: "familiar"`; the Hub then allows it only `get_status` and `familiar_report`, and tells the app which device called (`_device`, added by the Hub, never by the caller). Token in the keychain (`SpoolBook Familiar` / `hub-<library id>`; a private file on a Linux with no keychain). `install` starts it at login: a LaunchAgent, the Windows Run key, or a systemd user service.
- Reports every few minutes (the Hub answers with `every_min`): version, OS, abilities, sensors, notes. The app keeps the last report in `sensors/familiars/<device id>.json` and adds readings for linked sensors to `sensors/readings/`, like Homebridge. Settings, Familiars lists each one with its sensors and a location picker per sensor; a location's card says "Apple Home".
- **Apple Home on a Mac**: `familiar/mac` builds **SpoolBook Home**, a Mac Catalyst app with no Dock icon (only Catalyst apps may use HomeKit on a Mac). It asks once for Home access, reads every reachable accessory's temperature, humidity and low battery each minute, and writes `apple-home.json` in the Familiar's folder; ids are `apple-home:<accessory id>`. The helper starts it when the file goes stale. `scripts/familiar-mac.sh` builds and installs both for testing. Still to check: whether HomeKit is allowed in a Developer ID build (else the Home reader ships through the App Store).
- Next: install and pair from the app (Library and sync, "Use this computer as a Familiar"), Bluetooth hygrometers, Windows and Pi packages.

### Settings in tabs (Lundo, 2026-12-04)

Settings is one page with tabs (the separate Library and sync item is gone; old links open the Library tab), each marked **This computer** or **Whole library**:
- **General** (this computer): theme, light or dark, time zone, where this device is, sidebar, About. A phone or tablet sees only this tab.
- **Slicers** (this computer): each known slicer, found in the usual places (Mac `/Applications`, `~/Applications`; Windows Program Files; Linux PATH) with its version and presets folder, or set by hand ("Change…", "Find it again"; kept in this computer's settings, `slicer_paths`). Only checks that files exist and reads a Mac app's version; never opens login files. Next: a hand-off folder per slicer and the Watch presets / Cast to slicer switches.
- **Library** (library): name, folder, how you keep track, currency, Lore layers, open data. Links that used to open Library and sync open this tab.
- **Devices** (library): sharing (the Hub), pairing (the QR code with its link shown as text and Copy link, for when a code won't scan and for Familiars), paired devices, the label address, and the Familiars that report.
- **Connections** (library): Homebridge now; later Spoolman, Home Assistant/MQTT, printers, other SpoolBook servers, each with a test and options.
- **Sensors** (library): every sensor from every connection and Familiar, each with a location picker; linked sensors not heard right now are listed. Later: alert levels.
Later: a **Familiar** tab (this computer) to make this computer a helper and switch its abilities. Themed names in immersive mode: Connections → Portals, Sensors → Scrying.

### Phone dialogs (2026-12-03)

- Dialogs are put straight on `<body>` (`portal()`): inside the page's scrolling box, iOS kept them under the top and tab bars with Save and Cancel out of reach. On a phone they are full screen with Save and Cancel pinned to the bottom.
- The Prev / Next / Done bar shows while the keyboard is up (the keyboard covers the page in Safari and shrinks the window in the iPhone app) and on a pull-down, so Next steps into pull-downs too and opens their list where allowed. The iPhone app hides iOS's own ^ v ✓ bar, whose arrows skip pull-downs.
- Tapping a printer on a phone opens it as its own screen with "‹ All printers".
