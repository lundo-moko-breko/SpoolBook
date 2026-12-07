# Slicer research

Findings from step 1 (2026-11-30). Items marked **verify** must be checked on a real install before step 3 writes anything.

## 1. One format for the whole Orca family

OrcaSlicer, Bambu Studio, Creality Print 6, Anycubic Slicer Next, Elegoo Slicer, Snapmaker Orca, Flashforge's Orca fork and Qidi Studio all descend from Bambu Studio / OrcaSlicer and use the same preset format:

- One JSON file per preset, of `type` `filament`, `process` or `machine`.
- Every value is a **string**, or an **array of strings** (one entry per extruder or extruder variant). Numbers are never bare: `"nozzle_temperature": ["245"]`.
- Presets form an inheritance chain through `inherits`. A file only lists the keys it changes.
- `from` is `system` for bundled presets and `user` for user presets.
- `instantiation: "false"` marks abstract base presets that are never shown to the user (e.g. `fdm_filament_pet`, `JAYO PETG @base`).
- `filament_id` identifies a filament across printers (`OF63bToB` for JAYO PETG). `setting_id` identifies one concrete preset.
- `compatible_printers` limits which machine presets a filament or process shows up for. Empty means "all".

Example chain from OrcaSlicer's bundled library:

```
fdm_filament_common            (abstract, every default)
 └─ fdm_filament_pet           (abstract, PETG family defaults)
     └─ JAYO PETG @base        (abstract, vendor values: 240–260 °C, MVS 12, flow 0.98)
         ├─ JAYO PETG @BBL A1 0.4 nozzle        (concrete, A1-only tweaks)
         └─ JAYO PETG @Creality K2 Pro 0.4 nozzle
```

**Design consequence:** SpoolBook stores its own clean model, and resolves an inheritance chain into a full flat preset only when it imports or casts. User presets it writes inherit from the slicer's own system preset for that printer where one exists, so the slicer still recognizes the printer and its defaults.

### Keys that matter most to SpoolBook

| Area | Keys |
|---|---|
| Identity | `name`, `inherits`, `filament_id`, `filament_vendor`, `filament_type`, `compatible_printers` |
| Temperatures | `nozzle_temperature`, `nozzle_temperature_initial_layer`, `nozzle_temperature_range_low/high`, `temperature_vitrification` |
| Plates | `cool_plate_temp`, `eng_plate_temp`, `hot_plate_temp`, `textured_plate_temp`, `supertack_plate_temp` (+ `_initial_layer`) |
| Flow | `filament_flow_ratio`, `filament_max_volumetric_speed`, `pressure_advance`, `enable_pressure_advance` |
| Cooling | `fan_min_speed`, `fan_max_speed`, `fan_cooling_layer_time`, `slow_down_layer_time`, `overhang_fan_speed`, `close_fan_the_first_x_layers` |
| Retraction | `filament_retraction_length`, `filament_retraction_speed` |
| Physical | `filament_density`, `filament_diameter`, `filament_cost`, `filament_soluble`, `filament_is_support` |
| Machine limits | `machine_max_speed_*`, `machine_max_acceleration_*`, `printable_area`, `printable_height`, `nozzle_type`, `multicolor_method` |

Newer Orca builds add `filament_extruder_variant` with per-variant arrays (Direct Drive Standard / High Flow, Bowden...). The importer must handle both single values and variant arrays.

## 2. Bundled vendor library

OrcaSlicer's repo ships `resources/profiles/`: about 70 vendors, about 15,000 JSON files, 94 MB. That covers printers from Bambu, Creality (including **SPARKX i7**), Anycubic (including **Kobra S1 / S1 Max**), Elegoo, Snapmaker, Prusa, Qidi, Flashforge, Sovol, Voron, Ratrig and more. The shared `OrcaFilamentLibrary` has vendor filaments, including SUNLU, JAYO, Overture, Bambu, Elegoo, Polymaker and eSUN. Anycubic and Creality filaments live under their printer vendors.

Coverage of Lundo's brands: SUNLU, JAYO, Overture, Anycubic and Bambu are present. **Inland is not**, so it will be added by hand or from data sheets.

There is no SPARKX i8 profile yet. Creality Print will ship one. The i7 profile already uses Creality's multi-color G-code (`M8200`, `multicolor_method`), so it's a good reference.

### License

OrcaSlicer, including its bundled profiles, is **AGPL-3.0**.

**Decision (2026-11-30): SpoolBook is AGPL-3.0 too.** That means SpoolBook can bundle Orca's profile library directly, with attribution, as long as SpoolBook's source stays available under the same license. Donations and even paid builds are fine under AGPL.

How the library is sourced:

1. **Bundled snapshot:** a pinned copy of OrcaSlicer's `resources/profiles` (tag recorded in the repo), so SpoolBook works with no slicer installed and has the big library up front.
2. **Installed slicers:** when a slicer on the user's computer has newer or fork-specific system profiles (e.g. Creality Print's SPARKX i8), those are used for that slicer.
3. SpoolBook's own data (Lore, enchantments, Inland entries) is original work, also AGPL-3.0.

Consequences: ship as direct download, Homebrew and winget rather than the Mac App Store, which conflicts with GPL-family licenses. Keep a `NOTICE`/credits file naming OrcaSlicer and its profile contributors.

## 3. User preset locations

User presets live under `<config root>/user/<account folder>/{filament,process,machine}/`.

| Slicer | Windows config root | macOS config root | Account folder | Confidence |
|---|---|---|---|---|
| OrcaSlicer | `%APPDATA%\OrcaSlicer` | `~/Library/Application Support/OrcaSlicer` | `default` when logged out; OrcaCloud UUID when logged in (2.4+); legacy 10-digit Bambu ID | Official wiki |
| Bambu Studio | `%APPDATA%\BambuStudio` | `~/Library/Application Support/BambuStudio` | Bambu account ID (numeric) or `default` | Forum, **verify macOS** |
| Creality Print 6 | `%APPDATA%\Creality\Creality Print\6.0` (6.1 and 6.2 still use `6.0`) | **verify** | `default` or account ID | Forum, **verify** |
| Creality Print 5 | `%APPDATA%\Creality\Creative3D\5.0\server_1\orca\user\parampack\...` | **verify** | different layout | Forum, legacy only |
| Anycubic Slicer Next | **verify** (likely `%APPDATA%\AnycubicSlicerNext`) | **verify** | **verify** | None yet |
| Elegoo Slicer, Snapmaker Orca, Flashforge, Qidi Studio | **verify** | **verify** | **verify** | None yet |
| PrusaSlicer | `%APPDATA%\PrusaSlicer\filament\*.ini` | `~/Library/Application Support/PrusaSlicer/filament/*.ini` | none (INI format) | Well known |

### Verified on Lundo's Mac (macOS, Dec 2026)

| Slicer | User preset folder | Notes |
|---|---|---|
| OrcaSlicer | `~/Library/Application Support/OrcaSlicer/user/<account>/{filament,process,machine}` | Three account folders side by side: `default`, an OrcaCloud UUID, and a legacy 10-digit Bambu ID |
| Bambu Studio | `~/Library/Application Support/BambuStudio/user/<bambu-id>/…` | Plus `default` |
| Anycubic Slicer Next | `~/Library/Application Support/AnycubicSlicerNext/user/<anycubic-id>/…` | Plus `default`. Upgrades leave `user_backup-v<version>/` copies. A `system/` folder caches vendor profiles. `AnycubicSlicerNext.conf` holds the login token: **SpoolBook must never read or copy it** |
| Creality Print 7.3 | `~/Library/Application Support/Creality/Creality Print/7.3/user/<creality-id>/{filament,process,machine,local_device}` | Plus `default`. **Version folder changes with major versions** (7.3 here; 6.x used `6.0`), so detect it rather than hard-coding. `system/Creality/` holds vendor profiles. `user_info.json` holds account data: never read or copy it |

**Packed vendor presets (OrcaSlicer 2.5+).** OrcaSlicer 2.5 no longer ships vendor presets as JSON: each vendor is one `<Vendor>.opc` file, both in the app (`Contents/Resources/profiles/`) and in `system/`. Format (`PresetCacheFormat.cpp`, cache version 2): 20-byte header (magic `ZCRO`, version, body size, CRC-32), then a cereal binary body: version, vendor name and profile version, a dictionary of option names, types and enum names, the vendor's printer models, then process, filament and machine presets, each with its own settings only, `inherits`, `include` templates, `instantiation`, `setting_id`, `filament_id`. `spoolbook-slicers::opc` reads it. Verified on Orca 2.5.3: BBL 2.8.0.16 (2476 presets), Anycubic 2.4.0.11 (402), OrcaFilamentLibrary 2.4.0.26 (1441).

**How each slicer marks its own project (Dec 2026).** Bambu Studio 2.8 writes `Application` `BambuStudio-02.08.04.61` and `Metadata/slice_info.config` with `X-BBL-Client-Version`. Anycubic Slicer Next 2.0.0.7 writes `BambuStudio-2.0.0.7` (its own version, not zero-padded) and `X-ACNext-Client-Version`; SpoolBook projects without that mark (and claiming Bambu Studio 2.0) made it ask which printer to use. `project_settings.config` names each preset (`printer_settings_id`, `print_settings_id`, `filament_settings_id`), its system parent (`inherits_group`: process, each filament, printer) and the keys changed from it (`different_settings_to_system`, same order). Bambu Studio also needs `filament_self_index` to cover every filament, or it opens only the shapes.

Every user preset has a **`.info` sidecar** next to its `.json`, in `key = value` form:

```
sync_info = update          (empty, or "update" when pending cloud sync)
user_id = <account id>
setting_id = PFUS10a3dc228f161c   (may be empty for unsynced presets)
base_id = GFSL99_05         (Bambu: system preset id; Anycubic: base preset name)
updated_time = 1772964541   (Unix seconds)
```

User preset JSON is small: it lists only changed keys plus `inherits`, `name`, `from: "User"`, `filament_settings_id` and a `version` string. Example (Bambu Studio): `Inland PLA @BBL A1` inherits `Generic PLA @BBL A1` and sets max volumetric speed 24, textured plate 60 °C, cost 18. Creality Print also writes `base_id` inside the preset JSON itself (e.g. `"base_id": "GFSA04"`), and its `.info` can have `updated_time = 0`.

Real presets found: Inland PLA / Basic PLA, SUNLU PETG and PETG Cryogrip (Bambu A1); Inland PLA Galaxy Frosty, SUNLU PETG, a PLA support-interface filament, a Z-offset machine variant and four process presets including ABS-with-PETG-support (Kobra S1 Max).

### Known pitfalls

- **Files copied in by hand are not always picked up.** Bambu Studio and Creality Print users report presets dropped into the user folder not appearing. Likely causes are a missing `.info` sidecar file (sync metadata: `sync_info`, `user_id`, `setting_id`, `base_id`, `updated_time`), the slicer being open while files change, or writing into the wrong account folder. **Verify** on Lundo's installs.
- **Cloud sync can overwrite or delete.** Bambu Studio has been reported to strip keys it doesn't recognize, and to delete presets during cloud sync. SpoolBook must never be the only copy of anything, and must detect when an account folder is cloud-synced.
- **Account folder changes** when the user logs in or out, so the same slicer can have several user folders.

### Cast strategy (for step 3)

1. **Direct write** (preferred): with the slicer closed, write the JSON preset plus a matching `.info` file into the active account folder. Back up the folder first.
2. **Import bundle** (fallback, always works): produce a preset file or bundle and show the user the slicer's *File → Import → Import Configs* steps.

No admin rights should be needed. Every config root is inside the user's home folder.

## 4. Project files (.3mf) for Transmogrify

An Orca-family project `.3mf` is a zip containing:

- `3D/3dmodel.model`: geometry and object transforms (3MF core spec).
- `Metadata/project_settings.config`: JSON with the flattened printer, process and filament settings used.
- `Metadata/model_settings.config`: per-object and per-plate assignments, including filament slot per part.
- `Metadata/slice_info.config`, `Metadata/plate_*.png`: slice results and thumbnails.

To be confirmed against real files from each of Lundo's slicers in step 5.

## 5. Anycubic LAN Mode (Kobra S1 / S1 Max)

Findings from community Home Assistant integrations, Dec 2026 ([anycubic_ha_local](https://github.com/alexmohr/anycubic_ha_local), [hass-anycubic](https://github.com/delormejonathan/hass-anycubic), [anycubic-lan on PyPI](https://pypi.org/project/anycubic-lan/)). Check their licenses before reusing any code; use them as protocol documentation.

- **Enable:** printer screen → Settings → Network → LAN Mode.
- **Cost:** the printer disconnects from Anycubic's cloud: no app remote access, cloud files, history or remote printing. One report says the cloud account drops the printer and it must be re-added after turning LAN Mode off.
- **Protocol:** `GET :18910/info`, then a signed `POST /ctrl`, then AES-decrypt broker credentials, then MQTT over TLS on port **9883**. Credentials rotate on printer restart. No Anycubic account needed.
- **Read:** status, nozzle / bed / chamber temps, progress, layers, time left, file name, errors, firmware; **ACE slots** (material, color, remaining %), ACE humidity and temperature.
- **Control:** pause, resume, stop, lights, ACE drying and auto-feed. Start a file already on the printer: reported. Preheat / jog: conflicting reports. **File upload over LAN: not supported.**
- **Camera:** H.264 stream, usually port 18088, starts on demand and turns on the chamber light.
- **Models:** Kobra S1 confirmed (firmware 2.7.2.7, ACE Pro). S1 Max, Kobra X, Kobra 3 family and Kobra 4 reported working. Kobra 2 and older use an older handshake.

### Anycubic cloud mode (LAN Mode off)

From [hass-anycubic](https://github.com/delormejonathan/hass-anycubic) and [hass-anycubic_cloud](https://github.com/WaresWichall/hass-anycubic_cloud), Dec 2026. Unofficial and undocumented by Anycubic.

- **Auth:** an access token from Anycubic Slicer Next's config file, valid about 90 days. Newer Slicer Next builds **encrypt** it, and the only workaround found is reading it from a memory dump. SpoolBook will not do that. A web-site token works for slow polling only, with no control.
- **Can do:** upload and start prints, start files already on the printer, read and **set ACE slots** (material + color), sub-second status push over MQTT, history and lifetime totals, cloud camera (Agora WebRTC; only one viewer session at a time).
- **Risks:** Anycubic has tried to block third-party MQTT access before. Commands aren't a published API. Logins can be revoked when the account signs in elsewhere. One integration has been abandoned.

**Plan:** SpoolBook treats Anycubic cloud as an optional, *experimental* adapter, where the user pastes a token themselves. The dependable route with cloud on: SpoolBook prepares the imbued `.3mf` (or casts presets), opens it in Anycubic Slicer Next, and you press Send there.

## 6. SPARKX i8 profile (Creality Print 7.3)

Creality Print 7.3 ships `SPARKX i8 0.4 nozzle` (machine) and 9 i8 filament presets, including **Generic Support for PLA**, Hyper PLA / PETG, CR-PLA / PETG / Silk and Hyper PLA-Translucent. Only a 0.4 mm nozzle profile so far (the i7 has 0.2 / 0.4 / 0.6 / 0.8).

| Key | Value |
|---|---|
| `printer_model` | SPARKX i8 |
| `printable_area` / height | 260 × 260, 255 mm (same as i7) |
| `nozzle_type` | hardened_steel |
| `gcode_flavor` | klipper |
| `host_type` | **octoprint** (the i7 uses `crealityprint`), which suggests an OctoPrint/Moonraker-compatible local API on the i8 |
| `multicolor_method` | 1 |
| max speed / accel | 500 mm/s, 10,000 mm/s² |
