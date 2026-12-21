#!/usr/bin/env python3
"""Build every SpoolBook icon, with a backing made for each platform.

The app icon starts from one piece of art with no background:
assets/icon-book.png (the spellbook, transparent). Each platform then gets
the backing color and shape it expects, and each display setting it offers
(light, dark, tinted, themed) gets its own version. Change the look of every
icon at once by editing BACKINGS below and running the script again.

  Platform   Shape the system wants                What this makes
  ---------  ------------------------------------  ------------------------------
  macOS      824 px rounded square on a 1024 grid  icon.icns, tile + soft shadow
             with transparent corners and shadow
  iOS        full square, the system rounds it     AppIcon: light (opaque),
                                                   dark (transparent), tinted
                                                   (grayscale)
  iPadOS     same as iOS                           same AppIcon set
  tvOS       3:5 layered parallax stack            assets/icons/tvos/*.brandassets
                                                   (back / middle / front) +
                                                   Top Shelf images
  Android    adaptive icon: 108 dp layers, the     assets/icons/android/res:
             launcher cuts the shape; themed       foreground, background,
             (monochrome) icon for Android 13+     monochrome, legacy square and
                                                   round PNGs, Play Store 512 px
  Windows    no plate: the art itself on           icon.ico + Square*Logo.png,
             transparent, like Windows 11 apps     book on transparent
  Linux      rounded square, GNOME style           the Tauri PNGs
  Web/Hub    favicon unplated; iPhone home screen  favicon.png, apple-touch-icon.png
             wants an opaque square

The wizard art (assets/icon-master.png) is still used for the in-app emblem
(sidebar, pairing screen), which stays as it was.

Needs Python 3 with Pillow and numpy:  python3 scripts/make-icons.py
Writes previews too:                   python3 scripts/make-icons.py --preview out/
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

ROOT = Path(__file__).resolve().parent.parent
BOOK = Image.open(ROOT / "assets/icon-book.png").convert("RGBA")
MASTER = Image.open(ROOT / "assets/icon-master.png").convert("RGBA")
ICONS = ROOT / "app/src-tauri/icons"
PUBLIC = ROOT / "app/public"
IOS = ROOT / "ios/SpoolBook/Assets.xcassets/AppIcon.appiconset"
OUT = ROOT / "assets/icons"

# Backings: a diagonal gradient (top-left -> bottom-right) plus a soft glow
# behind the book. Colors are RGB.
BACKINGS = {
    # The SpoolBook cyan, used wherever the system shows a light icon.
    "light": {"from": (3, 238, 224), "to": (34, 193, 255), "glow": (200, 255, 255), "glow_amount": 0.35},
    # Night sky, for places that draw their own dark icon (tvOS dark, previews).
    "dark": {"from": (34, 46, 66), "to": (12, 17, 28), "glow": (60, 110, 130), "glow_amount": 0.45},
}

# How wide the book is, as a share of the icon's usable area.
BOOK_WIDTH = 0.80


# ---------------------------------------------------------------- drawing --

def squircle(size, n=5.0, ss=4):
    """Rounded-square mask with smooth (continuous) corners, like Apple's."""
    r = size * ss
    t = (np.arange(r) + 0.5) / r * 2 - 1
    x, y = np.meshgrid(t, t)
    m = (np.abs(x) ** n + np.abs(y) ** n) <= 1
    return Image.fromarray((m * 255).astype(np.uint8)).resize((size, size), Image.LANCZOS)


def backing(w, h=None, name="light"):
    """Gradient backing with a glow behind where the book sits."""
    h = h or w
    b = BACKINGS[name]
    x, y = np.meshgrid(np.linspace(0, 1, w), np.linspace(0, 1, h))
    k = (x * 0.35 + y * 0.65)[..., None]
    a = np.array(b["from"]) * (1 - k) + np.array(b["to"]) * k
    r = np.sqrt(((x - 0.5) * w / max(w, h)) ** 2 + ((y - 0.47) * h / max(w, h)) ** 2)
    g = (np.clip(1 - r / 0.5, 0, 1) ** 2)[..., None] * b["glow_amount"]
    a = a * (1 - g) + np.array(b["glow"]) * g
    return Image.fromarray(a.clip(0, 255).astype(np.uint8)).convert("RGBA")


def book(width, art=None):
    art = art or BOOK
    return art.resize((width, round(art.height * width / art.width)), Image.LANCZOS)


def shadow_of(layer, blur, drop, strength):
    m = Image.new("L", layer.size, 0)
    m.paste(layer.getchannel("A"), (0, round(drop)))
    m = m.filter(ImageFilter.GaussianBlur(blur)).point(lambda v: int(v * strength))
    s = Image.new("RGBA", layer.size, (0, 0, 0, 0))
    s.putalpha(m)
    return s


def place(w, h=None, scale=BOOK_WIDTH, bg=None, shadow=0.35, art=None, dy=0.0):
    """Book centered on a w x h canvas (transparent unless bg is given)."""
    h = h or w
    canvas = bg.copy() if bg is not None else Image.new("RGBA", (w, h), (0, 0, 0, 0))
    bk = book(round(min(w, h) * scale), art)
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    layer.alpha_composite(bk, ((w - bk.width) // 2, (h - bk.height) // 2 + round(h * dy)))
    if shadow:
        canvas.alpha_composite(shadow_of(layer, min(w, h) * 0.022, min(w, h) * 0.022, shadow))
    canvas.alpha_composite(layer)
    return canvas


def tile(canvas, size, name="light", shadow=True):
    """Rounded tile of `size` on a transparent `canvas` (macOS / Linux)."""
    t = place(size, bg=backing(size, name=name))
    t.putalpha(squircle(size))
    out = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    o = (canvas - size) // 2
    if shadow:
        m = Image.new("L", (canvas, canvas), 0)
        m.paste(squircle(size), (o, o + round(canvas * 0.012)))
        m = m.filter(ImageFilter.GaussianBlur(canvas * 0.014)).point(lambda v: int(v * 0.30))
        sh = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
        sh.putalpha(m)
        out.alpha_composite(sh)
    out.alpha_composite(t, (o, o))
    return out


def gray_book():
    """Grayscale book for tinted icons: light pages and covers, dark lines."""
    a = np.asarray(BOOK).astype(np.float32)
    lum = a[..., :3] @ np.array([0.30, 0.59, 0.11])
    lum = np.clip((lum - 30) / (235 - 30), 0, 1) ** 0.8 * 255
    out = np.dstack([lum, lum, lum, a[..., 3]]).astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def mono_book():
    """One-color book for Android themed icons: the shape lives in alpha.
    Outlines become gaps, so the pages, covers and spools still read."""
    a = np.asarray(BOOK).astype(np.float32)
    lum = a[..., :3] @ np.array([0.30, 0.59, 0.11]) / 255
    alpha = a[..., 3] / 255 * np.clip((lum - 0.12) / 0.5, 0, 1) ** 0.6
    out = np.zeros(a.shape, np.uint8)
    out[..., :3] = 255
    out[..., 3] = (alpha * 255).astype(np.uint8)
    return Image.fromarray(out, "RGBA")


def wizard_emblem(size):
    """The in-app emblem: wizard art zoomed a little, on a rounded tile."""
    w = MASTER.width
    c = round(w / 1.12)
    o = (w - c) // 2
    t = MASTER.crop((o, o, o + c, o + c)).resize((1000, 1000), Image.LANCZOS)
    t.putalpha(squircle(1000))
    out = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    out.alpha_composite(t, (12, 12))
    return out.resize((size, size), Image.LANCZOS)


# --------------------------------------------------------------- platforms --

def mac(size):
    big = tile(1024, 824)
    return big if size == 1024 else big.resize((size, size), Image.LANCZOS)


def linux(size):
    """GNOME-style rounded square, small margin, light shadow."""
    big = tile(1024, 920)
    return big.resize((size, size), Image.LANCZOS)


def unplated(size, scale=0.94):
    """Windows 11 / favicon: the book alone on transparent."""
    big = place(1024, scale=scale, shadow=0.25)
    return big.resize((size, size), Image.LANCZOS)


def write_mac_linux():
    mac(1024).save(ICONS / "icon.icns")
    mac(512).save(ICONS / "icon.png")
    linux(128).save(ICONS / "128x128.png")
    linux(256).save(ICONS / "128x128@2x.png")
    linux(64).save(ICONS / "64x64.png")
    linux(32).save(ICONS / "32x32.png")


def write_windows():
    # Windows 11 app icons have no plate: the art sits on transparent.
    ico = {s: unplated(s, 0.98 if s <= 32 else 0.94) for s in (16, 20, 24, 32, 40, 48, 64, 256)}
    ico[256].save(ICONS / "icon.ico", sizes=[(s, s) for s in ico],
                  append_images=[ico[s] for s in ico if s != 256])
    # MSIX / Start tiles: Microsoft asks for padding around the art in tiles.
    for s in (71, 89, 107, 142, 150, 284, 310):
        unplated(s, 0.66).save(ICONS / f"Square{s}x{s}Logo.png")
    for s in (30, 44):
        unplated(s, 0.96).save(ICONS / f"Square{s}x{s}Logo.png")
    unplated(50, 0.90).save(ICONS / "StoreLogo.png")


def write_ios():
    # Light: opaque square, iOS rounds the corners.
    place(1024, bg=backing(1024)).convert("RGB").save(IOS / "icon-1024.png")
    # Dark: transparent, so iOS draws its own dark backing behind the book.
    place(1024, shadow=0.5).save(IOS / "icon-1024-dark.png")
    # Tinted: grayscale on black; iOS colors it with the user's tint.
    g = place(1024, bg=Image.new("RGBA", (1024, 1024), (0, 0, 0, 255)), art=gray_book(), shadow=0)
    g.convert("RGB").save(IOS / "icon-1024-tinted.png")
    (IOS / "Contents.json").write_text(json.dumps({
        "images": [
            {"filename": "icon-1024.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"},
            {"appearances": [{"appearance": "luminosity", "value": "dark"}],
             "filename": "icon-1024-dark.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"},
            {"appearances": [{"appearance": "luminosity", "value": "tinted"}],
             "filename": "icon-1024-tinted.png", "idiom": "universal", "platform": "ios", "size": "1024x1024"},
        ],
        "info": {"author": "xcode", "version": 1},
    }, indent=2) + "\n")
    # In-app emblem stays the wizard.
    wizard_emblem(128).save(IOS.parent / "Emblem.imageset/emblem.png")


def contents(path, data):
    path.mkdir(parents=True, exist_ok=True)
    (path / "Contents.json").write_text(json.dumps(data, indent=2) + "\n")


INFO = {"author": "xcode", "version": 1}


def write_tvos():
    """tvOS App Icon & Top Shelf brand assets, ready to drag into a tvOS
    target's asset catalog. App icons are 3-layer parallax stacks:
    back = backing, middle = glow + shadow, front = the book."""
    root = OUT / "tvos/App Icon & Top Shelf Image.brandassets"
    assets = []

    def stack(name, w, h, scales):
        st = root / f"{name}.imagestack"
        layers = {}
        for s in scales:
            W, H = w * s, h * s
            back = backing(W, H)
            bk = book(round(H * 0.80 * 1.15))  # book a bit bigger: tvOS crops ~10%
            front = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            front.alpha_composite(bk, ((W - bk.width) // 2, (H - bk.height) // 2))
            middle = shadow_of(front, H * 0.03, H * 0.03, 0.45)
            layers.setdefault("Back", []).append((s, back.convert("RGB")))
            layers.setdefault("Middle", []).append((s, middle))
            layers.setdefault("Front", []).append((s, front))
        contents(st, {"info": INFO, "layers": [{"filename": f"{n}.imagestacklayer"} for n in ("Front", "Middle", "Back")]})
        for n, imgs in layers.items():
            lay = st / f"{n}.imagestacklayer"
            contents(lay, {"info": INFO})
            iset = lay / "Content.imageset"
            iset.mkdir(parents=True, exist_ok=True)
            images = []
            for s, im in imgs:
                fn = f"{n.lower()}@{s}x.png"
                im.save(iset / fn)
                images.append({"filename": fn, "idiom": "tv", "scale": f"{s}x"})
            contents(iset, {"images": images, "info": INFO})

    def flat(name, w, h, scales):
        iset = root / f"{name}.imageset"
        iset.mkdir(parents=True, exist_ok=True)
        images = []
        for s in scales:
            W, H = w * s, h * s
            im = place(W, H, scale=0.8, bg=backing(W, H))
            fn = f"{name.lower().replace(' ', '-')}@{s}x.png"
            im.convert("RGB").save(iset / fn)
            images.append({"filename": fn, "idiom": "tv", "scale": f"{s}x"})
        contents(iset, {"images": images, "info": INFO})

    stack("App Icon - Small", 400, 240, (1, 2))
    assets.append({"filename": "App Icon - Small.imagestack", "idiom": "tv", "role": "primary-app-icon", "size": "400x240"})
    stack("App Icon - App Store", 1280, 768, (1,))
    assets.append({"filename": "App Icon - App Store.imagestack", "idiom": "tv", "role": "primary-app-icon", "size": "1280x768"})
    flat("Top Shelf Image", 1920, 720, (1, 2))
    assets.append({"filename": "Top Shelf Image.imageset", "idiom": "tv", "role": "top-shelf-image", "size": "1920x720"})
    flat("Top Shelf Image Wide", 2320, 720, (1, 2))
    assets.append({"filename": "Top Shelf Image Wide.imageset", "idiom": "tv", "role": "top-shelf-image-wide", "size": "2320x720"})
    contents(root, {"assets": assets, "info": INFO})


ANDROID_DPI = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}


def write_android():
    """Adaptive icon layers (108 dp, art inside the 66 dp safe circle so any
    launcher shape works), a monochrome layer for Android 13+ themed icons,
    and legacy square/round PNGs for older launchers."""
    res = OUT / "android/res"
    # The book is wide, so 54% of 108 dp keeps its corners inside the 66 dp circle.
    fg_scale = 0.54
    for d, k in ANDROID_DPI.items():
        mip = res / f"mipmap-{d}"
        mip.mkdir(parents=True, exist_ok=True)
        s = round(108 * k)
        place(s, scale=fg_scale, shadow=0.35).save(mip / "ic_launcher_foreground.png")
        backing(s).convert("RGB").save(mip / "ic_launcher_background.png")
        place(s, scale=fg_scale, shadow=0, art=mono_book()).save(mip / "ic_launcher_monochrome.png")
        # Legacy (Android 7 and older): 48 dp, rounded square and circle.
        L = round(48 * k)
        big = place(1024, scale=0.78, bg=backing(1024))
        sq = big.copy()
        sq.putalpha(round_rect(1024, 0.17, inset=0.04))
        sq.resize((L, L), Image.LANCZOS).save(mip / "ic_launcher.png")
        rd = big.copy()
        rd.putalpha(circle(1024, inset=0.04))
        rd.resize((L, L), Image.LANCZOS).save(mip / "ic_launcher_round.png")
    any26 = res / "mipmap-anydpi-v26"
    any26.mkdir(parents=True, exist_ok=True)
    xml = ('<?xml version="1.0" encoding="utf-8"?>\n'
           '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
           '    <background android:drawable="@mipmap/ic_launcher_background" />\n'
           '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
           '    <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />\n'
           '</adaptive-icon>\n')
    (any26 / "ic_launcher.xml").write_text(xml)
    (any26 / "ic_launcher_round.xml").write_text(xml)
    # Play Store: 512 px full square, Google Play applies its own mask.
    place(512, scale=0.80, bg=backing(512)).convert("RGB").save(OUT / "android/playstore-icon.png")


def round_rect(size, radius, inset=0.0, ss=4):
    S = size * ss
    m = Image.new("L", (S, S), 0)
    i = round(S * inset)
    ImageDraw.Draw(m).rounded_rectangle((i, i, S - i - 1, S - i - 1), radius=round(S * radius), fill=255)
    return m.resize((size, size), Image.LANCZOS)


def circle(size, inset=0.0, ss=4):
    S = size * ss
    m = Image.new("L", (S, S), 0)
    i = round(S * inset)
    ImageDraw.Draw(m).ellipse((i, i, S - i - 1, S - i - 1), fill=255)
    return m.resize((size, size), Image.LANCZOS)


def write_web():
    mac(512).save(PUBLIC / "icon.png")  # About page
    place(180, bg=backing(180)).convert("RGB").save(PUBLIC / "apple-touch-icon.png")
    unplated(64, 0.98).save(PUBLIC / "favicon.png")
    wizard_emblem(128).save(PUBLIC / "emblem.png")  # sidebar emblem: wizard


# ---------------------------------------------------------------- previews --

def preview(out):
    """Contact sheet: each platform in light and dark settings."""
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    from PIL import ImageFont
    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 22)
        small = ImageFont.truetype("DejaVuSans.ttf", 16)
    except OSError:
        font = small = ImageFont.load_default()

    W, H = 1800, 1500
    sheet = Image.new("RGBA", (W, H), (245, 245, 247, 255))
    dark = Image.new("RGBA", (W // 2, H), (28, 28, 30, 255))
    sheet.alpha_composite(dark, (W // 2, 0))
    d = ImageDraw.Draw(sheet)
    d.text((30, 20), "Light", fill=(20, 20, 20), font=font)
    d.text((W // 2 + 30, 20), "Dark", fill=(235, 235, 235), font=font)

    def put(im, x, y, label, on_dark=False):
        sheet.alpha_composite(im, (x, y))
        d.text((x, y + im.height + 6), label, fill=(235, 235, 235) if on_dark else (40, 40, 40), font=small)

    def ios(img, sz=180):
        t = img.resize((sz, sz), Image.LANCZOS).convert("RGBA")
        t.putalpha(squircle(sz))
        return t

    for side, ox in (("light", 0), ("dark", W // 2)):
        dk = side == "dark"
        y = 70
        put(mac(180), ox + 30, y, "macOS", dk)
        if dk:
            ios_bg = backing(1024, name="dark")
            ios_bg.alpha_composite(Image.open(IOS / "icon-1024-dark.png"))
            put(ios(ios_bg), ox + 240, y, "iOS dark", True)
            tint = Image.open(IOS / "icon-1024-tinted.png").convert("L")
            tinted = ImageOps.colorize(tint, (0, 0, 0), (255, 190, 90)).convert("RGBA")
            put(ios(tinted), ox + 450, y, "iOS tinted", True)
        else:
            put(ios(Image.open(IOS / "icon-1024.png")), ox + 240, y, "iOS / iPadOS", False)
            put(linux(180), ox + 450, y, "Linux", False)
        put(unplated(180), ox + 660, y, "Windows", dk)

        # Android adaptive: circle, squircle, rounded square + themed.
        y = 340
        fg = Image.open(OUT / "android/res/mipmap-xxxhdpi/ic_launcher_foreground.png")
        bg = Image.open(OUT / "android/res/mipmap-xxxhdpi/ic_launcher_background.png").convert("RGBA")
        full = bg.copy()
        full.alpha_composite(fg)
        crop = full.crop((72, 72, 360, 360)).resize((180, 180), Image.LANCZOS)  # 72 dp visible
        for i, (mask, name) in enumerate(((circle(180), "Android circle"), (squircle(180, n=4), "Android squircle"),
                                          (round_rect(180, 0.22), "Android rounded"))):
            c = crop.copy()
            c.putalpha(mask)
            put(c, ox + 30 + i * 210, y, name, dk)
        mono = Image.open(OUT / "android/res/mipmap-xxxhdpi/ic_launcher_monochrome.png").crop((72, 72, 360, 360)).resize((180, 180), Image.LANCZOS)
        th_bg = (60, 50, 30) if dk else (240, 225, 200)
        th_fg = (240, 210, 150) if dk else (90, 70, 30)
        th = Image.new("RGBA", (180, 180), th_bg + (255,))
        col = Image.new("RGBA", (180, 180), th_fg + (255,))
        col.putalpha(mono.getchannel("A"))
        th.alpha_composite(col)
        th.putalpha(circle(180))
        put(th, ox + 660, y, "Android themed", dk)

        # Small sizes as they appear in docks/taskbars.
        y = 610
        x = ox + 30
        for s in (16, 24, 32, 48, 64):
            put(unplated(s, 0.98 if s <= 32 else 0.94), x, y, f"{s}", dk)
            x += s + 40
        x += 40
        for s in (16, 32, 64):
            put(mac(s), x, y, f"mac {s}", dk)
            x += s + 50

    # tvOS row (spans both halves).
    y = 780
    d.text((30, y - 30), "tvOS (parallax layers flattened) and Top Shelf", fill=(40, 40, 40), font=font)
    root = OUT / "tvos/App Icon & Top Shelf Image.brandassets"
    st = root / "App Icon - Small.imagestack"
    flat = Image.open(st / "Back.imagestacklayer/Content.imageset/back@2x.png").convert("RGBA")
    for n in ("Middle", "Front"):
        flat.alpha_composite(Image.open(st / f"{n}.imagestacklayer/Content.imageset/{n.lower()}@2x.png"))
    tv = flat.resize((500, 300), Image.LANCZOS)
    tv.putalpha(round_rect(500, 0.06).resize((500, 300)))
    sheet.alpha_composite(tv, (30, y))
    shelf = Image.open(root / "Top Shelf Image.imageset/top-shelf-image@1x.png").convert("RGBA").resize((800, 300), Image.LANCZOS)
    sheet.alpha_composite(shelf, (560, y))
    d.text((30, y + 320), "Play Store", fill=(40, 40, 40), font=small)
    ps = Image.open(OUT / "android/playstore-icon.png").convert("RGBA").resize((200, 200), Image.LANCZOS)
    ps.putalpha(round_rect(200, 0.2))
    sheet.alpha_composite(ps, (30, y + 350))
    sheet.save(out / "icons-all-platforms.png")


def main():
    write_mac_linux()
    write_windows()
    write_ios()
    write_tvos()
    write_android()
    write_web()
    if len(sys.argv) > 2 and sys.argv[1] == "--preview":
        preview(sys.argv[2])


if __name__ == "__main__":
    main()
