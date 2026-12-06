#!/usr/bin/env python3
"""OrcaSlicer printer catalog helpers for the weekly refresh.

  latest                        print the newest stable OrcaSlicer release tag (vX.Y.Z)
  current <lore>                print the tag the bundled snapshot was made from
  covers <profiles> <lore> <out> make small WebP printer pictures from Orca's *_cover.png
  compare <before.json> <lore> --out report.md   list printers added, removed and changed
"""
import json
import re
import subprocess
import sys
from pathlib import Path

ORCA = "https://github.com/SoftFever/OrcaSlicer.git"


def latest():
    out = subprocess.run(["git", "ls-remote", "--tags", "--refs", ORCA], check=True, capture_output=True, text=True).stdout
    tags = re.findall(r"refs/tags/(v\d+\.\d+\.\d+)$", out, re.M)  # stable only: no -beta, -rc
    print(max(tags, key=lambda t: tuple(int(x) for x in t[1:].split("."))))


def catalog(lore):
    return json.loads((Path(lore) / "core/orca/printers.json").read_text())


def current(lore):
    print(catalog(lore)["source"]["ref"])


def covers(profiles, lore, out):
    from PIL import Image

    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    made = 0
    for p in catalog(lore)["printers"]:
        src = Path(profiles) / p.get("cover", "")
        if not p.get("cover") or not src.is_file():
            continue
        im = Image.open(src).convert("RGBA")
        im.thumbnail((240, 240), Image.LANCZOS)
        im.save(out / f"{p['id']}.webp", "WEBP", quality=80, method=6)
        made += 1
    print(f"{made} printer pictures in {out}")


def compare(before_path, lore, out):
    before = {p["id"]: p for p in json.loads(Path(before_path).read_text())["printers"]}
    now_cat = catalog(lore)
    now = {p["id"]: p for p in now_cat["printers"]}
    added = sorted(set(now) - set(before))
    removed = sorted(set(before) - set(now))
    changed = sorted(i for i in set(now) & set(before) if now[i] != before[i])
    src = now_cat["source"]
    lines = [
        f"## Printer catalog from OrcaSlicer {src['ref']}",
        "",
        f"Made from [{src['ref']}]({src['url']}/releases/tag/{src['ref']}) (commit `{src.get('commit', '')[:10]}`). "
        f"{len(now)} printers: {len(added)} added, {len(removed)} removed, {len(changed)} changed.",
        "",
    ]
    if added:
        lines += ["### Added", *[f"- {now[i]['model']} (`{i}`)" for i in added], ""]
    if removed:
        lines += ["### Removed", "Printers people already added keep working; they just lose their catalog details until a newer source has them.", *[f"- {before[i]['model']} (`{i}`)" for i in removed], ""]
    if changed:
        lines += ["### Changed", *[f"- {now[i]['model']}: {', '.join(sorted(k for k in set(now[i]) | set(before[i]) if now[i].get(k) != before[i].get(k)))}" for i in changed[:200]], ""]
    added_layer = Path(lore) / "core/added/printers.json"
    if added_layer.is_file():
        retired = [p["model"] for p in json.loads(added_layer.read_text())["printers"] if p["id"] in now]
        if retired:
            lines += ["### Now in Orca", "These were added from other slicers and Orca has them now, so Orca's entry is used. They can be removed from `lore/core/added/printers.json`:", *[f"- {m}" for m in retired], ""]
    lines += ["Review it, then merge. Nothing ships until then."]
    Path(out).write_text("\n".join(lines) + "\n")


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["latest"]:
        latest()
    elif a[:1] == ["current"] and len(a) == 2:
        current(a[1])
    elif a[:1] == ["covers"] and len(a) == 4:
        covers(a[1], a[2], a[3])
    elif a[:1] == ["compare"] and len(a) == 5 and a[3] == "--out":
        compare(a[1], a[2], a[4])
    else:
        sys.exit(__doc__)
