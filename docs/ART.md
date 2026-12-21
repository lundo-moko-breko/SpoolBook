# Artwork credits

Artwork below was generated with ChatGPT for SpoolBook, except where a row says otherwise.

| File | What it is |
|---|---|
| `assets/icon-master.png` | Wizard art (Dec 2026), the app icon before the book art and now the in-app emblem: a bearded wizard in a purple hat reading a red spellbook, with green, yellow and red filament spools, on a cyan gradient. Made by Lundo; colors flattened, background redrawn and art re-centered by Claude. |
| `assets/icon-book.png` | App icon art (Dec 2026): the open spellbook with a yellow and a red filament spool on its covers, no background. Made by Lundo; trimmed and resized by Claude. |
| `app/src-tauri/icons/*`, `app/public/icon.png`, `app/public/apple-touch-icon.png`, `app/public/favicon.png`, `ios/.../AppIcon.appiconset`, `assets/icons/tvos/*`, `assets/icons/android/*` | All made from the book art by `scripts/make-icons.py`, each with the backing its platform expects: macOS rounded tile with shadow, iOS light (cyan) / dark (transparent) / tinted (grayscale), tvOS 3-layer parallax stacks and Top Shelf, Android adaptive layers + themed monochrome + legacy PNGs, Windows unplated (book on transparent), Linux rounded square. Backing colors live in `BACKINGS` at the top of the script. |
| `app/public/emblem.png`, `ios/.../Emblem.imageset` | In-app emblem, made from the wizard master by the same script. |
| `app/public/art/filament-wizard.webp` | Hero illustration (About section): a wizard reading a glowing spellbook with filament spools floating around. |
| `docs/art/spoolbook-icon-flat.svg` | Flat vector version of the old icon, for single-color or very small uses such as printed labels. |

Purely AI-generated images may not be protected by copyright, so the AGPL license does not really cover them. Keep this file up to date when artwork is added or replaced, and note the tool used.
