# Inland filament (Micro Center)

Inland isn't in OrcaSlicer's filament library, so SpoolBook needs its own Inland reagents. Collected 2026-12-01.

## Sources

| Source | What it has | Use |
|---|---|---|
| [DIY141/Inland-Filament-Profiles](https://github.com/DIY141/Inland-Filament-Profiles) | 24 PrusaSlicer `.ini` profiles, 16 Inland lines (ABS, CF-Nylon, CF-PLA, Glass PLA, Lite PLA, Nylon, PETG, PETG+, PLA, PLA+, PP, Pro-PLA, Silk PLA, TPU, Tough PLA, Twinkling PLA) plus some Polymaker and Proto-Pasta. Sourcing not stated | **No license found**, so it is not bundled or copied. Good test case for SpoolBook's PrusaSlicer INI *import*, done by the user on their own copy |
| Lundo's summary table (below) | Temperature ranges and notes for ~20 Inland lines | Draft reference. Values need checking against spool labels and Micro Center pages before they become Lore |
| Lundo's own tuned presets (Bambu Studio, Anycubic Slicer Next) | Inland PLA, Inland Basic PLA, Inland PLA Galaxy Frosty | Highest trust: these become attunements for his companions |
| [3D Filament Profiles](https://www.fabbaloo.com/?p=241845) | Community spool data, including empty spool weights | Reference for spool weights |

## Draft line table (unverified)

| Line | Nozzle °C | Bed °C | Notes |
|---|---|---|---|
| PLA (standard) | 215–230 | 60–80 | 30–200 mm/s; many print at 200–210 to reduce stringing |
| PLA Basic | 210–230 | 40–60 | Budget everyday line |
| PLA+ / PLA Pro / Tough PLA | 205–225 | 60–80 | Tougher, less brittle; density ~1.24 |
| High Speed PLA / PLA+ | 190–200 (check) | 25–61 (check) | High-flow; rated 30–500 mm/s. Temp range looks low for high-speed use |
| Silk / Mystic Silk / Rainbow | 190–220 | 60–80 | Some spools want 235–245 for best sheen |
| Matte / Dual Matte / Lite | ~205 | 50–70 | Lite PLA has plant-fiber filler |
| Chameleon / Glitter / Galaxy | 190–230 | 50–80 | Use ≥ 0.4 mm nozzle for glitter |
| Glow / Neon / UV | 205–230 | 60–80 | **Glow is abrasive: hardened nozzle** |
| Carbon Fiber PLA | 215–230 | 60–80 | Hardened nozzle |
| LW / Glass / Cosplay PLA | 205–230 | 60–80 | LW foams at higher temps; Glass PLA clearer at upper range |
| PETG / Translucent / Pure | 220–250 | 70–90 | Dry before printing; stringy |
| PETG+ / High Speed PETG | 210–250 | 80–100 | Tolerates more fan |
| PETG-CF / GF / ESD | 230–260 | 80–100 | Hardened nozzle |
| ABS / ABS+ / Glow ABS | 220–260 | 80–110 | Enclosure + ventilation |
| ASA / PolyLite ASA | 230–260 | 90–110 | UV resistant |
| PA / CF-Nylon | 240–270 | 80–110 | Very hygroscopic; hardened for CF |
| PC / Tough PC | 250–280 | 90–115 | Enclosure, high hotend temp |
| PP | ~160 (check, likely wrong) | ~90 | Use PP tape on the bed |
| TPU 95A | 210–230 | 40–60 | 20–40 mm/s, minimal retraction |

## Notes for the Lore

- Inland is sourced from several manufacturers (e.g. eSUN, Polymaker), so ranges vary by batch and color. Reagents should allow **per-spool overrides** read from the label.
- Fast CoreXY printers often need +5–15 °C over label ranges for flow. That's the Speed Dial enchantment's job, not the reagent's.
- Empty spool weights: cardboard ~140–185 g, plastic ~185–240 g. Stored per spool for remaining-weight tracking.
- **Rule to add:** glow-in-the-dark filaments (PLA, PETG, ABS) are abrasive, so warn on brass or stainless nozzles. Lundo owns glow PETG.
