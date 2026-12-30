#!/usr/bin/env python3
"""Make the small 3D-viewer button art (app/public/art/view-3d.png) from
assets/view-3d-master.png (Lundo's brushed-metal "3D", transparent).

At button size the art's dark sides and wide gap turn to mud, so the two
letters are moved closer together, the metal is brightened a little and the
faint shadow edges are dropped. Needs Pillow: python3 scripts/make-3d-button.py
"""
from pathlib import Path
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
HEIGHT = 72  # drawn about 18 px tall, so sharp on 3x and 4x screens
GAP = 0.04   # space between the letters, as a part of the height

art = Image.open(ROOT / "assets/view-3d-master.png").convert("RGBA")
alpha = art.getchannel("A").point(lambda a: a if a > 40 else 0)
art.putalpha(alpha)

# The letters are split by the empty columns between them.
box = alpha.getbbox()
cols = [alpha.crop((x, box[1], x + 1, box[3])).getbbox() is not None for x in range(box[0], box[2])]
first_end = cols.index(False)
second = first_end + cols[first_end:].index(True)
three = art.crop((box[0], box[1], box[0] + first_end, box[3]))
dee = art.crop((box[0] + second, box[1], box[2], box[3]))
gap = round((box[3] - box[1]) * GAP)
out = Image.new("RGBA", (three.width + gap + dee.width, box[3] - box[1]))
out.paste(three, (0, 0))
out.paste(dee, (three.width + gap, 0))

out = out.resize((round(out.width * HEIGHT / out.height), HEIGHT), Image.LANCZOS)
r, g, b, a = out.split()
curve = lambda v: round(255 * (v / 255) ** 0.8)
rgb = Image.merge("RGB", [c.point(curve) for c in (r, g, b)]).filter(ImageFilter.UnsharpMask(1.2, 80, 2))
out = Image.merge("RGBA", (*rgb.split(), a))
out.save(ROOT / "app/public/art/view-3d.png", optimize=True)
print(out.size)
