#!/usr/bin/env python3
"""Build every SpoolBook app icon from assets/icon-master.png.

The master is a full-bleed square (art on the cyan gradient, no corners).
From it this makes:
  - Mac: the tile on Apple's icon grid (824 px rounded square on a 1024 px
    canvas, transparent corners, soft shadow) -> icon.icns and the Linux PNGs
  - small sizes (16-32 px): art zoomed in a little so the hat and book read
  - Windows: icon.ico and the Square*Logo PNGs, filling the canvas
  - iPhone: full square, no transparency (iOS rounds the corners itself)
  - web: favicon and the sidebar emblem

Needs Python 3 with Pillow and numpy:  python3 scripts/make-icons.py
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
MASTER = Image.open(ROOT / "assets/icon-master.png").convert("RGBA")
ICONS = ROOT / "app/src-tauri/icons"
PUBLIC = ROOT / "app/public"
IOS = ROOT / "ios/SpoolBook/Assets.xcassets/AppIcon.appiconset"


def squircle(size, n=5.0, ss=4):
    """Rounded-square mask with smooth (continuous) corners, like Apple's."""
    r = size * ss
    t = (np.arange(r) + 0.5) / r * 2 - 1
    x, y = np.meshgrid(t, t)
    m = (np.abs(x) ** n + np.abs(y) ** n) <= 1
    return Image.fromarray((m * 255).astype(np.uint8)).resize((size, size), Image.LANCZOS)


def art(size, zoom=1.0):
    """The master at `size`, optionally zoomed in around the center."""
    src = MASTER
    if zoom != 1.0:
        w = MASTER.width
        c = round(w / zoom)
        o = (w - c) // 2
        src = MASTER.crop((o, o, o + c, o + c))
    return src.resize((size, size), Image.LANCZOS)


def framed(canvas, tile, zoom=1.0, shadow=False):
    """Rounded tile of size `tile` centered on a transparent `canvas`."""
    t = art(tile, zoom)
    t.putalpha(squircle(tile))
    out = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    o = (canvas - tile) // 2
    if shadow:
        m = Image.new("L", (canvas, canvas), 0)
        m.paste(squircle(tile), (o, o + round(canvas * 0.012)))
        m = m.filter(ImageFilter.GaussianBlur(canvas * 0.014)).point(lambda v: int(v * 0.30))
        sh = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
        sh.putalpha(m)
        out.alpha_composite(sh)
    out.alpha_composite(t, (o, o))
    return out


def mac(size):
    big = framed(1024, 824, shadow=True)
    return big if size == 1024 else big.resize((size, size), Image.LANCZOS)


def full(size):
    """Fills the canvas (small margin); for Windows and Linux store tiles."""
    return framed(1024, 984).resize((size, size), Image.LANCZOS)


def small(size):
    """For 16-32 px: zoomed art, tile fills the canvas."""
    return framed(1024, 1000, zoom=1.12).resize((size, size), Image.LANCZOS)


def main():
    # Mac .icns (all Apple grid) and Tauri/Linux PNGs
    mac(1024).save(ICONS / "icon.icns", sizes=None)
    mac(512).save(ICONS / "icon.png")
    mac(128).save(ICONS / "128x128.png")
    mac(256).save(ICONS / "128x128@2x.png")
    full(64).save(ICONS / "64x64.png")
    small(32).save(ICONS / "32x32.png")

    # Windows store tiles
    for s in (107, 142, 150, 284, 310, 71, 89):
        full(s).save(ICONS / f"Square{s}x{s}Logo.png")
    small(30).save(ICONS / "Square30x30Logo.png")
    small(44).save(ICONS / "Square44x44Logo.png")
    full(50).save(ICONS / "StoreLogo.png")

    # Windows .ico: zoomed art for the tiny sizes, full art above
    ico = {s: small(s) for s in (16, 24, 32)} | {s: full(s) for s in (48, 64, 256)}
    ico[256].save(ICONS / "icon.ico", sizes=[(s, s) for s in ico],
                  append_images=[ico[s] for s in ico if s != 256])

    # iPhone: opaque full square
    art(1024).convert("RGB").save(IOS / "icon-1024.png")
    small(128).save(IOS.parent / "Emblem.imageset/emblem.png")

    # Web: about-page icon, sidebar emblem, favicon
    mac(512).save(PUBLIC / "icon.png")
    small(128).save(PUBLIC / "emblem.png")
    small(64).save(PUBLIC / "favicon.png")


if __name__ == "__main__":
    main()
