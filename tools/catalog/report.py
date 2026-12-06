#!/usr/bin/env python3
"""Summarize the Catalog layer, compare two snapshots and refuse risky updates.

    python3 tools/catalog/report.py stats lore/catalog > before.json
    ... run import_catalogs.py ...
    python3 tools/catalog/report.py compare before.json lore/catalog --out report.md

`compare` writes a Markdown report for the pull request and exits with code 1
when a safety check fails, so a bad upstream change or an importer bug never
lands without a person looking at it first.
"""
import argparse
import collections
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from import_catalogs import bkey, line_key  # the importer's own matching rules

# Safety limits for one refresh. Generous on purpose: databases grow, they
# rarely shrink, and the importer's duplicate rate should stay about the same.
MAX_LINE_DROP = 0.05  # lose more than 5% of lines
MAX_BARCODE_DROP = 0.02  # lose more than 2% of barcodes
MAX_SHARED_BARCODE_JUMP = 50  # barcodes on more than one line grow by more than this
MAX_LINE_GROWTH = 0.30  # more than 30% new lines in one week looks like a split bug
MAX_DUP_GROUP_JUMP = 10  # groups of lines with the same matching key grow by more than this
MAX_NO_HEX_JUMP = 100  # colors with no color at all grow by more than this (an import that drops them)


def stats(catalog):
    lines, colors, no_hex, multi = {}, 0, 0, 0
    gtins = collections.defaultdict(set)
    brands = collections.Counter()
    groups = collections.defaultdict(list)
    spellings = collections.defaultdict(set)
    for f in sorted(glob.glob(f"{catalog}/reagents/*/*.json")):
        r = json.load(open(f))
        cs = r.get("colors", [])
        colors += len(cs)
        lines[r["id"]] = {"brand": r["brand"], "name": r["name"], "colors": len(cs), "new": "confidence" in r}
        brands[r["brand"]] += 1
        if not r.get("variant_of"):
            groups[(bkey(r["brand"]), line_key(r["brand"], r["name"], r.get("family", "")))].append(r["id"])
            spellings[bkey(r["brand"])].add(r["brand"])
        for c in cs:
            if len(c.get("hexes") or []) > 1:
                multi += 1
            elif not c.get("hex"):
                no_hex += 1
            for p in c.get("packages", []):
                if p.get("gtin"):
                    gtins[p["gtin"].lstrip("0")].add(r["id"])
    shared = sum(1 for ids in gtins.values() if len(ids) > 1)
    return {
        "lines": lines,
        "colors": colors,
        "no_hex": no_hex,
        "multicolor": multi,
        "barcodes": sorted(gtins),
        "shared_barcodes": shared,
        "brands": dict(brands),
        # Lines the importer would have matched but didn't merge: likely duplicates.
        "dups": sorted(sorted(v) for v in groups.values() if len(v) > 1),
        # One brand written two ways, e.g. "Esun" and "eSUN".
        "brand_spellings": sorted(sorted(v) for v in spellings.values() if len(v) > 1),
    }


def compare(before, after):
    out, fails = [], []
    nb, na = len(before["lines"]), len(after["lines"])
    gb, ga = set(before["barcodes"]), set(after["barcodes"])
    added = sorted(set(after["lines"]) - set(before["lines"]))
    removed = sorted(set(before["lines"]) - set(after["lines"]))
    changed = sorted(i for i in set(after["lines"]) & set(before["lines"]) if after["lines"][i]["colors"] != before["lines"][i]["colors"])

    out.append("| | Before | After | Change |\n|---|---:|---:|---:|")
    for label, b, a in (("Filament lines", nb, na), ("Colors", before["colors"], after["colors"]),
                        ("Barcodes", len(gb), len(ga)), ("Barcodes on more than one line", before["shared_barcodes"], after["shared_barcodes"]),
                        ("Colors with no color value", before.get("no_hex", 0), after["no_hex"]),
                        ("Multicolor colors (several values)", before.get("multicolor", 0), after["multicolor"]),
                        ("Brands", len(before["brands"]), len(after["brands"]))):
        out.append(f"| {label} | {b:,} | {a:,} | {a - b:+,} |")

    def listing(title, ids, src):
        if not ids:
            return
        out.append(f"\n**{title}** ({len(ids)})\n")
        for i in ids[:40]:
            l = src["lines"][i]
            out.append(f"- {l['brand']} {l['name']} (`{i}`)")
        if len(ids) > 40:
            out.append(f"- …and {len(ids) - 40} more")

    listing("New lines", added, after)
    listing("Lines gone", removed, before)
    if changed:
        out.append(f"\n**Lines with a different number of colors:** {len(changed)}")
    new_brands = sorted(set(after["brands"]) - set(before["brands"]))
    if new_brands:
        out.append(f"\n**New brands:** {', '.join(new_brands)}")

    if nb and (nb - na) / nb > MAX_LINE_DROP:
        fails.append(f"Lines dropped from {nb:,} to {na:,} (limit {MAX_LINE_DROP:.0%}).")
    if gb and len(gb - ga) / len(gb) > MAX_BARCODE_DROP:
        fails.append(f"{len(gb - ga):,} barcodes disappeared (limit {MAX_BARCODE_DROP:.0%}).")
    if after["shared_barcodes"] - before["shared_barcodes"] > MAX_SHARED_BARCODE_JUMP:
        fails.append(f"Barcodes on more than one line went from {before['shared_barcodes']} to {after['shared_barcodes']}: likely new duplicates.")
    if "no_hex" in before and after["no_hex"] - before["no_hex"] > MAX_NO_HEX_JUMP:
        fails.append(f"Colors with no color value went from {before['no_hex']:,} to {after['no_hex']:,}: the import may be dropping colors.")
    new_dups = [d for d in after["dups"] if d not in before.get("dups", [])]
    if new_dups:
        out.append(f"\n**New duplicate-looking lines** ({len(new_dups)})\n")
        out += [f"- {', '.join(f'`{x}`' for x in d)}" for d in new_dups[:40]]
    if len(after["dups"]) - len(before.get("dups", after["dups"])) > MAX_DUP_GROUP_JUMP:
        fails.append(f"Duplicate-looking line groups went from {len(before['dups'])} to {len(after['dups'])} (limit +{MAX_DUP_GROUP_JUMP}).")
    new_spellings = [sp for sp in after["brand_spellings"] if sp not in before.get("brand_spellings", after["brand_spellings"])]
    if new_spellings:
        fails.append("A brand now appears under two names: " + "; ".join(" / ".join(sp) for sp in new_spellings) + ". Add an alias in import_catalogs.py.")
    if nb and (na - nb) / nb > MAX_LINE_GROWTH:
        fails.append(f"Lines grew from {nb:,} to {na:,} in one refresh (limit {MAX_LINE_GROWTH:.0%}): check for split or duplicate lines.")
    return "\n".join(out), fails


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("stats")
    s.add_argument("catalog")
    c = sub.add_parser("compare")
    c.add_argument("before")
    c.add_argument("catalog")
    c.add_argument("--out")
    a = ap.parse_args()
    if a.cmd == "stats":
        json.dump(stats(a.catalog), sys.stdout)
        return
    before = json.load(open(a.before))
    after = stats(a.catalog)
    body, fails = compare(before, after)
    sources = os.path.join(a.catalog, "SOURCES.md")
    versions = ""
    if os.path.exists(sources):
        versions = "\n".join(l for l in open(sources) if l.startswith("| ["))
    text = "## Catalog refresh\n\n" + body
    if versions:
        text += "\n\n**Database versions used**\n\n| Database | By | License | Version used |\n|---|---|---|---|\n" + versions
    if fails:
        text += "\n\n### Safety checks failed\n\n" + "\n".join(f"- {f}" for f in fails)
        text += "\n\nThis pull request is a draft until someone looks at the importer output and the upstream changes. Fix the importer or the data upstream, then run the refresh again."
    else:
        text += "\n\nAll safety checks passed. Review the new lines, then merge to ship them in the next build."
    if a.out:
        open(a.out, "w").write(text + "\n")
    print(text)
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
