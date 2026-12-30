# Artwork credits

Artwork below was generated with ChatGPT for SpoolBook, except where a row says otherwise.

| File | What it is |
|---|---|
| `assets/icon-master.png` | Wizard art (Dec 2026), the app icon before the book art and now the in-app emblem: a bearded wizard in a purple hat reading a red spellbook, with green, yellow and red filament spools, on a cyan gradient. Made by Lundo; colors flattened, background redrawn and art re-centered by Claude. |
| `assets/icon-book.png` | App icon art (Dec 2026): the open spellbook with a yellow and a red filament spool on its covers, no background. Made by Lundo; trimmed and resized by Claude. |
| `BOOK` in `app/src/components/PageHelpLink.tsx` | Help button beside page titles (Dec 2026): the open spellbook in one color. Art by Lundo; traced to a vector path by Claude. |
| `app/src-tauri/icons/*`, `app/public/icon.png`, `app/public/apple-touch-icon.png`, `app/public/favicon.png`, `ios/.../AppIcon.appiconset`, `assets/icons/tvos/*`, `assets/icons/android/*` | All made from the book art by `scripts/make-icons.py`, each with the backing its platform expects: macOS rounded tile with shadow, iOS light (cyan) / dark (transparent) / tinted (grayscale), tvOS 3-layer parallax stacks and Top Shelf, Android adaptive layers + themed monochrome + legacy PNGs, Windows unplated (book on transparent), Linux rounded square. Backing colors live in `BACKINGS` at the top of the script. |
| `app/public/emblem.png`, `ios/.../Emblem.imageset` | In-app emblem, made from the wizard master by the same script. |
| `assets/view-3d-master.png` | Brushed-metal "3D" letters, no background (Dec 2026). Made by Lundo (the tool used isn't recorded); trimmed and resized by Claude. |
| `app/public/art/view-3d.png` | The small 3D viewer button in the Vault, made from the master by `scripts/make-3d-button.py` (letters closer together, metal brightened). |
| `app/public/art/filament-wizard.webp` | Hero illustration (About section): a wizard reading a glowing spellbook with filament spools floating around. |
| `docs/art/spoolbook-icon-flat.svg` | Flat vector version of the old icon, for single-color or very small uses such as printed labels. |
| `site/src/assets/art/book.svg`, `site/src/assets/art/wizard-reading.svg` | Website logo and home page art: vector versions of `assets/icon-book.png` and `assets/icon-master.png`, traced by Claude. |
| `site/src/assets/art/wizard-head*.svg`, `site/src/assets/art/staff.svg`, `site/src/assets/art/wizard-staff.svg` | Wizard head, staff, and wizard with staff. Made by Lundo (the tool used isn't recorded), cleaned up and traced by Claude. |
| `site/public/og-1200x630.png` | Link preview picture for the website, built from the wizard art. |
| `site/src/assets/screens/*` | App screenshots with made-up sample data, taken by `site/scripts/screenshots.mjs`. The Vault covers in them are drawn by that script. |
| `app/public/help/*.svg`, `site/public/help/*.svg` | Original vector diagrams for the Help book (`hub-devices-diagram.svg`, `tailscale-diagram.svg`, `where-files-live-diagram.svg`). Hand-authored SVG by Gemini for SpoolBook. |

Purely AI-generated images may not be protected by copyright, so the AGPL license does not really cover them. Keep this file up to date when artwork is added or replaced, and note the tool used.
