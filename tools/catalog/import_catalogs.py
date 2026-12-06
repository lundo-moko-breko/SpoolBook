#!/usr/bin/env python3
"""Build SpoolBook's Catalog Lore layer from the open filament databases.

    python3 tools/catalog/import_catalogs.py \
        --ofd ../open-filament-database --openprinttag ../openprinttag-database \
        --spoolmandb ../SpoolmanDB [--lore lore]

Reads local clones of:
  * Open Filament Database (Open Filament Collective / SimplyPrint), MIT
  * OpenPrintTag database (Prusa Research), MIT
  * SpoolmanDB (Donkie), MIT

and writes lore/catalog/reagents/<brand>/<id>.json plus lore/catalog/SOURCES.md.
Filament lines SpoolBook already knows (from Core or Community) get their
colors, barcodes and spool data added, and only fill settings the line has no
value for. Lines nobody else has become new draft reagents. Every value keeps
a link back to the entry it came from, so changes can be sent upstream.

Needs Python 3.9+ and PyYAML.
"""
import argparse
import datetime as dt
import glob
import json
import os
import re
import shutil
import subprocess
import sys

import yaml

TODAY = dt.date.today().isoformat()
# Date of each database's latest commit, used as "retrieved" so a re-run with
# unchanged sources changes nothing (and a weekly refresh diff stays readable).
DB_DATE = {}

SRC = {
    "ofd": {
        "name": "Open Filament Database",
        "by": "Open Filament Collective (facilitated by SimplyPrint)",
        "repo": "https://github.com/OpenFilamentCollective/open-filament-database",
        "site": "https://openfilamentdatabase.org/",
    },
    "openprinttag": {
        "name": "OpenPrintTag database",
        "by": "Prusa Research and contributors",
        "repo": "https://github.com/OpenPrintTag/openprinttag-database",
        "site": "https://openprinttag.org/",
    },
    "spoolmandb": {
        "name": "SpoolmanDB",
        "by": "Donkie and contributors",
        "repo": "https://github.com/Donkie/SpoolmanDB",
        "site": "https://donkie.github.io/SpoolmanDB/",
    },
}

# ---------------------------------------------------------------- helpers


def slug(s):
    s = s.replace("+", " plus ").replace("&", " and ").lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-")


BRAND_ALIAS = {"prusa": "prusament", "prusapolymers": "prusament"}


def bkey(name):
    """Brand key: "ROSA3D Filaments", "Rosa3D" and "rosa3d" all give "rosa"."""
    k = re.sub(r"[^a-z0-9]", "", (name or "").lower().replace("3d", ""))
    k = re.sub(r"(filaments|filament|tech|polymers)$", "", k) or k
    return BRAND_ALIAS.get(k, k)


STOP = {"filament", "filaments", "3d", "printer", "printing", "print", "mm", "175", "1", "75", "kg", "1kg", "spool", "the",
        "in", "of", "original", "standard", "series", "regular"}
SYN = {"hs": ["high", "speed"], "hyper": ["hyper"], "matt": ["matte"], "silky": ["silk"], "grey": ["gray"], "glow-in-the-dark": ["glow"], "dark": ["dark"], "phosphorescent": ["glow"],
       "luminous": ["glow"], "carbon": ["cf"], "fiber": [], "fibre": [], "glass": ["gf"], "pla+": ["pla", "plus"]}


def tokens(text):
    t = (text or "").lower()
    t = re.sub(r"(?<=[a-z0-9])\+(?=[a-z])", " ", t)  # "PC+ABS" is "PC-ABS"; "PLA+" stays "pla plus"
    t = t.replace("+", " plus ").replace("-", " ").replace("_", " ")
    out = []
    for w in re.findall(r"[a-z0-9]+", t):
        if w in STOP:
            continue
        for x in SYN.get(w, [w]):
            # "cf08" and "cf-8" compare equal; "pa6" stays one token
            m = re.fullmatch(r"(cf|gf|rcf)0*(\d+)", x)
            parts = [m.group(1), m.group(2)] if m else [x]
            out.extend(str(int(q)) if q.isdigit() else q for q in parts)
    return out


MATERIAL_WORDS = ("pla", "petg", "pet", "abs", "asa", "tpu", "tpe", "pa", "pc", "pp", "pva", "hips", "pvb", "pps", "ppa",
                  "peek", "pei", "pekk", "pctg", "cpe", "cope", "nylon", "flex", "bvoh", "pe", "pcl", "ppsu", "pvdf", "peba")


def has_material_word(text):
    return any(any(w == m or (w.startswith(m) and w[len(m):len(m) + 1].isdigit()) for m in MATERIAL_WORDS) for w in tokens(text))


def line_key(brand, name, material=""):
    bt = set(tokens(brand))
    ts = {w for w in tokens(f"{name} {material}") if w not in bt}
    if "glow" in ts:
        ts.discard("dark")  # "Glow in the Dark PETG" is "Glow PETG"
    return " ".join(sorted(ts))


def family(material):
    m = (material or "").upper().replace(" ", "")
    head = re.split(r"[-+/(]", m)[0] if m else ""
    if head.startswith("PA") and (head == "PA" or head[2:].isdigit() or head in ("PAHT", "PA6", "PA12")):
        return "PA"
    if head in ("NYLON", "PAHT"):
        return "PA"
    if head in ("TPE", "TPU", "FLEX"):
        return "TPU"
    if head in ("PLA", "PETG", "ABS", "ASA", "PC", "PET", "HIPS", "PVA", "PP", "PVB", "PPS", "PPA", "PEEK", "PEI", "PCTG", "BVOH", "CPE", "PE"):
        return head
    for f in ("PETG", "PLA", "ABS", "ASA", "TPU", "PC", "PA"):
        if f in m:
            return f
    return head or "PLA"


TRAIT_MAP = {
    "silk": "silk", "matte": "matte", "translucent": "translucent", "transparent": "translucent", "glow": "glow",
    "glitter": "glitter", "imitates_wood": "wood", "contains_wood": "wood", "imitates_metal": "metal",
    "contains_metal": "metal", "imitates_marble": "speckle", "imitates_stone": "speckle", "coextruded": "multicolor",
    "gradual_color_change": "multicolor", "contains_carbon_fiber": "cf", "contains_glass_fiber": "gf",
    "foaming": "foaming", "water_soluble": "soluble", "high_flow": "high_speed", "abrasive": "abrasive",
    "temperature_color_change": "color_change", "iridescent": "silk", "pearlescent": "silk",
}
NAME_TRAITS = [
    (("silk",), "silk"), (("matte", "matt"), "matte"), (("marble", "rock", "stone", "granite"), "speckle"),
    (("galaxy", "sparkle", "glitter", "starlight", "twinkling", "stars"), "glitter"), (("glow", "luminous"), "glow"),
    (("translucent", "transparent", "clear"), "translucent"), (("wood",), "wood"), (("metal", "metallic"), "metal"),
    (("hs", "hf", "hyper", "speed", "rapid", "fast"), "high_speed"), (("plus", "pro"), "plus"), (("tough",), "tough"),
    (("rainbow", "dual", "tri", "multicolor", "gradient"), "multicolor"), (("cf",), "cf"), (("gf",), "gf"),
    (("support",), "support"), (("lw", "aero"), "foaming"),
]


def name_traits(text):
    words = set(tokens(text)) | set(re.findall(r"[a-z0-9]+", (text or "").lower()))
    out = []
    for keys, t in NAME_TRAITS:
        if any(k in words for k in keys) and t not in out:
            out.append(t)
    for w in words:
        if re.fullmatch(r"\d\da", w) and w not in out:
            out.append(w)
    return out


def r5(x):
    return int(round(x / 5.0) * 5)


def hexnorm(h):
    if not h:
        return None
    h = str(h).strip().lower()
    if not h.startswith("#"):
        h = "#" + h
    if re.fullmatch(r"#[0-9a-f]{8}", h):
        return h[:7]
    return h if re.fullmatch(r"#[0-9a-f]{6}", h) else None


# Multicolor type: split strand (dual, tri, coextruded; "coaxial") or
# changing along the length (rainbow; "longitudinal", "gradual_color_change").
PATTERN = {"coextruded": "split", "coaxial": "split", "gradual_color_change": "gradient", "longitudinal": "gradient"}


def set_hexes(c, hexes, pattern=None):
    """Several colors for one color: `hexes` and its first as `hex`, with the type when known."""
    hs = [h for h in (hexnorm(x) for x in hexes or []) if h]
    hs = list(dict.fromkeys(hs))
    if len(hs) > 1:
        c["hexes"] = hs
        c["hex"] = c.get("hex") or hs[0]
        c["traits"] = sorted(set(c.get("traits") or []) | {"multicolor"})
        if pattern:
            c["pattern"] = pattern
    elif hs and not c.get("hex"):
        c["hex"] = hs[0]


def git_head(path):
    try:
        return subprocess.check_output(["git", "-C", path, "rev-parse", "HEAD"], text=True).strip()
    except Exception:
        return "unknown"


def git_date(path):
    try:
        return subprocess.check_output(["git", "-C", path, "log", "-1", "--format=%cs"], text=True).strip()
    except Exception:
        return TODAY


def ckey(name):
    return re.sub(r"\s+", " ", (name or "").strip().lower().replace("grey", "gray"))


# ---------------------------------------------------------------- the build


class Line:
    """One filament line (a reagent) being assembled from the databases."""

    def __init__(self, brand, name, fam, material, existing=None):
        self.brand, self.name, self.family, self.material = brand, name, fam, material
        self.existing = existing  # merged Core/Community record, if SpoolBook already has this line
        self.fields = {}
        self.colors = {}  # ckey -> color dict
        self.traits = []
        self.sources = []
        self.from_db = set()

    def fill(self, key, value):
        """Set a setting only if nobody has it yet (existing Lore wins)."""
        if value is None or value == {} or value == []:
            return
        if self.existing is not None and self.existing.get(key) is not None:
            return
        self.fields.setdefault(key, value)

    def add_traits(self, ts):
        for t in ts:
            if t not in self.traits:
                self.traits.append(t)

    def add_color(self, c):
        k = ckey(c["name"])
        have = self.colors.get(k)
        if have is None:
            self.colors[k] = c
            return
        for f, v in c.items():
            if f == "packages":
                pk = have.setdefault("packages", [])
                for p in v:
                    same = next((q for q in pk if (p.get("gtin") and q.get("gtin") == p.get("gtin"))
                                 or (not p.get("gtin") and not q.get("gtin") and q.get("weight_g") == p.get("weight_g"))), None)
                    if same:
                        for pf, pv in p.items():
                            same.setdefault(pf, pv)
                    else:
                        pk.append(p)
            elif f == "catalog":
                have.setdefault("catalog", {}).update({a: b for a, b in v.items() if a not in have.get("catalog", {})})
            elif have.get(f) is None and v is not None:
                have[f] = v
        if len(have.get("hexes") or []) > 1:
            have["traits"] = sorted(set(have.get("traits") or []) | {"multicolor"})

    def add_source(self, db, ref, url):
        self.from_db.add(db)
        s = {"kind": "catalog", "name": SRC[db]["name"], "ref": ref, "url": url, "license": "MIT", "retrieved": DB_DATE.get(db, TODAY)}
        if s not in self.sources and len([x for x in self.sources if x["name"] == s["name"]]) < 3:
            self.sources.append(s)


class Builder:
    def __init__(self, lore):
        self.lore = lore
        self.by_key = {}  # (brandkey, linekey) -> existing id
        self.existing = {}  # id -> merged existing record
        self.brand_names = {}  # brandkey -> display name
        self.lines = {}  # id -> Line
        self.load_existing()

    def load_existing(self):
        files = sorted(glob.glob(f"{self.lore}/core/**/reagents/**/*.json", recursive=True))
        files += sorted(glob.glob(f"{self.lore}/community/**/reagents/**/*.json", recursive=True))
        for f in files:
            r = json.load(open(f))
            rid = r["id"]
            merged = self.existing.setdefault(rid, {})
            for k, v in r.items():
                if v is not None:
                    merged[k] = v
        for rid, r in self.existing.items():
            if r.get("variant_of"):
                continue
            bk = bkey(r["brand"])
            self.brand_names.setdefault(bk, r["brand"])
            self.by_key.setdefault((bk, line_key(r["brand"], r["name"], r.get("family", ""))), rid)

    def brand_display(self, *names):
        for n in names:
            if n and bkey(n) in self.brand_names:
                return self.brand_names[bkey(n)]
        n = next(x for x in names if x)
        self.brand_names[bkey(n)] = n
        return n

    def line(self, brand, name, material):
        fam = family(material)
        disp = name.strip()
        if not has_material_word(disp):
            disp = f"{material} {disp}".strip() if disp else material
        k = (bkey(brand), line_key(brand, disp, fam))
        rid = self.by_key.get(k)
        if rid is None:
            stripped = re.sub(rf"^{re.escape(brand)}\s+", "", disp, flags=re.I)
            cand = f"{slug(brand)}-{slug(stripped)}"
            rid = cand if cand in self.existing and not self.existing[cand].get("variant_of") else None
        if rid is None:
            stripped = re.sub(rf"^{re.escape(brand)}\s+", "", disp, flags=re.I)
            rid = f"{slug(brand)}-{slug(stripped)}"
            self.by_key[k] = rid
        ln = self.lines.get(rid)
        if ln is None:
            ex = self.existing.get(rid)
            if ex:
                ln = Line(ex["brand"], ex["name"], ex.get("family", fam), ex.get("material"), ex)
            else:
                ln = Line(brand, disp, fam, material if material and material.upper() != fam else None)
            self.lines[rid] = ln
        return rid, ln

    # -------------------------------------------------- Open Filament Database
    def ofd(self, root):
        data = os.path.join(root, "data")
        n = 0
        for bdir in sorted(os.listdir(data)):
            bpath = os.path.join(data, bdir)
            if not os.path.isfile(os.path.join(bpath, "brand.json")):
                continue
            bj = json.load(open(os.path.join(bpath, "brand.json")))
            sub = None
            if bj.get("parent_brand") and os.path.isfile(os.path.join(data, bj["parent_brand"], "brand.json")):
                # Sub-brands such as PolyLite belong to their maker (Polymaker), as in OrcaSlicer.
                sub = bj.get("name")
                bj = json.load(open(os.path.join(data, bj["parent_brand"], "brand.json")))
            brand = self.brand_display(bj.get("name"), bdir)
            for fpath in sorted(glob.glob(f"{bpath}/*/*/filament.json")):
                fdir = os.path.dirname(fpath)
                material = os.path.basename(os.path.dirname(fdir))
                fj = json.load(open(fpath))
                if fj.get("discontinued"):
                    continue
                fname = fj.get("name") or fj.get("id")
                if sub and bkey(sub) not in bkey(fname):
                    fname = f"{sub} {fname}"
                rid, ln = self.line(brand, fname, material)
                rel = os.path.relpath(fdir, data)
                ln.add_source("ofd", rel, f"{SRC['ofd']['repo']}/tree/main/data/{rel}")
                if fj.get("data_sheet_url"):
                    ln.fields.setdefault("_datasheet", fj["data_sheet_url"])
                if fj.get("safety_sheet_url"):
                    ln.fields.setdefault("_safety", fj["safety_sheet_url"])
                if fj.get("shore_hardness_a"):
                    ln.add_traits([f"{fj['shore_hardness_a']}a"])
                elif fj.get("shore_hardness_d"):
                    ln.add_traits([f"{fj['shore_hardness_d']}d"])
                if fj.get("max_print_speed"):
                    ln.fields.setdefault("_max_speed", fj["max_print_speed"])
                lo, hi = fj.get("min_print_temperature"), fj.get("max_print_temperature")
                if lo and hi:
                    ln.fill("nozzle_temp", {"min": lo, "max": hi, "recommended": r5((lo + hi) / 2)})
                blo, bhi = fj.get("min_bed_temperature"), fj.get("max_bed_temperature")
                if blo is not None and bhi is not None:
                    ln.fill("bed_temp", {"default": r5((blo + bhi) / 2), "range": [blo, bhi]})
                ln.fill("density", fj.get("density"))
                ln.fill("max_volumetric_speed", fj.get("max_volumetric_speed"))
                if fj.get("min_fan_speed") is not None and fj.get("max_fan_speed") is not None:
                    ln.fill("fan", {"min": fj["min_fan_speed"], "max": fj["max_fan_speed"]})
                if fj.get("dry_temperature"):
                    d = {"temp": fj["dry_temperature"]}
                    if fj.get("dry_time"):
                        d["hours"] = fj["dry_time"]
                    ln.fill("drying", d)
                ch = fj.get("chamber_temperature") or fj.get("min_chamber_temperature")
                ln.fill("chamber_temp", ch)
                if fj.get("enclosure") in ("required", "recommended"):
                    ln.fill("needs_enclosure", True)
                ln.add_traits(name_traits(fj.get("name", "")))
                for vpath in sorted(glob.glob(f"{fdir}/*/variant.json")):
                    vj = json.load(open(vpath))
                    tr = [TRAIT_MAP[t] for t, on in (vj.get("traits") or {}).items() if on and t in TRAIT_MAP]
                    ch = vj.get("color_hex")
                    c = {"name": vj.get("name") or vj.get("id"), "hex": None if isinstance(ch, list) else hexnorm(ch), "hex_source": "community"}
                    # A list of colors is a multicolor filament.
                    on = {t for t, v in (vj.get("traits") or {}).items() if v}
                    pattern = next((PATTERN[t] for t in ("coextruded", "gradual_color_change") if t in on), None)
                    if isinstance(ch, list):
                        set_hexes(c, ch, pattern)
                    # Other codes the filament reports (e.g. over NFC), not extra colors.
                    if vj.get("hex_variants"):
                        al = [h for h in (hexnorm(x) for x in vj["hex_variants"]) if h and h != c.get("hex")]
                        if al:
                            c["hex_aliases"] = al
                    if vj.get("transmission_distance"):
                        c["td"] = vj["transmission_distance"]
                    if tr:
                        c["traits"] = sorted(set(tr) | set(c.get("traits") or []))
                    if pattern and "multicolor" in (c.get("traits") or []) and len(c.get("hexes") or []) < 2:
                        c["pattern"] = pattern
                    pk = []
                    spath = os.path.join(os.path.dirname(vpath), "sizes.json")
                    if os.path.exists(spath):
                        for sz in json.load(open(spath)):
                            if sz.get("discontinued"):
                                continue
                            g = sz.get("gtin") or sz.get("ean")
                            if not g and not sz.get("empty_spool_weight"):
                                continue
                            p = {"weight_g": sz.get("filament_weight"), "diameter": sz.get("diameter")}
                            if g:
                                p["gtin"] = str(g)
                            if sz.get("empty_spool_weight"):
                                p["spool_weight_g"] = sz["empty_spool_weight"]
                            if sz.get("spool_refill"):
                                p["refill"] = True
                            p["source"] = "ofd"
                            pk.append({k: v for k, v in p.items() if v is not None})
                    if pk:
                        c["packages"] = pk
                    c["catalog"] = {"ofd": os.path.relpath(os.path.dirname(vpath), data)}
                    if vj.get("discontinued"):
                        c["discontinued"] = True  # kept so older spools can still be found
                    ln.add_color({k: v for k, v in c.items() if v is not None})
                    n += 1
        return n

    # -------------------------------------------------- SpoolmanDB
    def spoolmandb(self, root):
        n = 0
        for f in sorted(glob.glob(f"{root}/filaments/*.json")):
            d = json.load(open(f))
            maker = d["manufacturer"]
            brand = self.brand_display(maker)
            for fl in d["filaments"]:
                tmpl = fl["name"]
                line_name = re.sub(r"\s+", " ", tmpl.replace("{color_name}", "")).strip(" -")
                material = fl["material"]
                disp = f"{line_name} {material}".strip() if line_name else material
                if line_name and set(tokens(material)) & set(tokens(line_name)):
                    disp = line_name
                rid, ln = self.line(brand, disp, material)
                fname = os.path.basename(f)
                ln.add_source("spoolmandb", f"{fname} · {tmpl}", f"{SRC['spoolmandb']['repo']}/blob/main/filaments/{fname}")
                ln.fill("density", fl.get("density"))
                rng = fl.get("extruder_temp_range")
                if rng:
                    ln.fill("nozzle_temp", {"min": rng[0], "max": rng[1], "recommended": fl.get("extruder_temp") or r5(sum(rng) / 2)})
                elif fl.get("extruder_temp"):
                    ln.fill("nozzle_temp", {"recommended": fl["extruder_temp"]})
                brng = fl.get("bed_temp_range")
                if brng:
                    ln.fill("bed_temp", {"default": fl.get("bed_temp") or r5(sum(brng) / 2), "range": brng})
                elif fl.get("bed_temp"):
                    ln.fill("bed_temp", {"default": fl["bed_temp"]})
                ln.add_traits(name_traits(disp))
                if fl.get("finish") == "matte":
                    ln.add_traits(["matte"])
                weights = fl.get("weights") or []
                diam = (fl.get("diameters") or [1.75])[0]
                for col in fl["colors"]:
                    c = {"name": col["name"], "hex": hexnorm(col.get("hex")), "hex_source": "community"}
                    if col.get("transmission_distance"):
                        c["td"] = col["transmission_distance"]
                    tr = []
                    if col.get("translucent", fl.get("translucent")):
                        tr.append("translucent")
                    if col.get("glow", fl.get("glow")):
                        tr.append("glow")
                    if (col.get("finish") or fl.get("finish")) == "matte":
                        tr.append("matte")
                    if col.get("hexes"):
                        tr.append("multicolor")
                    if tr:
                        c["traits"] = tr
                    pattern = PATTERN.get(col.get("multi_color_direction") or fl.get("multi_color_direction") or "")
                    if col.get("hexes"):
                        set_hexes(c, col["hexes"], pattern)
                    pk = []
                    for w in weights:
                        if w.get("spool_weight"):
                            p = {"weight_g": int(w["weight"]) if float(w["weight"]).is_integer() else w["weight"], "spool_weight_g": w["spool_weight"], "source": "spoolmandb"}
                            if w.get("spool_type"):
                                p["spool_type"] = w["spool_type"]
                            pk.append(p)
                    if pk:
                        c["packages"] = pk
                    full = tmpl.format(color_name=col["name"])
                    w0 = weights[0]["weight"] if weights else 1000
                    st = {"plastic": "p", "cardboard": "c", "metal": "m"}.get(weights[0].get("spool_type") if weights else None, "n")
                    sid = f"{maker.lower()}_{material.lower()}_{full.encode('ascii', 'ignore').decode().lower()}_{w0:.0f}_{f'{diam:.2f}'.replace('.', '')}_{st}".replace(" ", "")
                    c["catalog"] = {"spoolmandb": sid}
                    ln.add_color({k: v for k, v in c.items() if v is not None})
                    n += 1
        return n

    # -------------------------------------------------- OpenPrintTag
    def openprinttag(self, root):
        data = os.path.join(root, "data")
        brands = {}
        for f in sorted(glob.glob(f"{data}/brands/*.yaml")):
            b = yaml.safe_load(open(f))
            brands[b["slug"]] = b.get("name") or b["slug"]
        mats = {}
        for f in sorted(glob.glob(f"{data}/materials/*/*.yaml")):
            m = yaml.safe_load(open(f))
            if m.get("class", "FFF") != "FFF":
                continue
            m["_file"] = os.path.relpath(f, data)
            mats[m["slug"]] = m
        pkgs = {}
        for f in sorted(glob.glob(f"{data}/material-packages/*/*.yaml")):
            p = yaml.safe_load(open(f))
            ms = (p.get("material") or {}).get("slug")
            if ms:
                pkgs.setdefault(ms, []).append(p)
        # Split "PLA Silk Dual Color (Red Blue)" into a line and a color: the line is the
        # longest leading run of words that at least three materials of this brand and type share.
        groups = {}
        for m in mats.values():
            groups.setdefault((m["brand"]["slug"], m.get("type", "")), []).append(m)
        colorish = {"light", "dark", "deep", "sky", "pale", "bright", "neon", "pastel", "olive", "navy", "baby", "hot",
                    "black", "white", "red", "blue", "green", "yellow", "orange", "purple", "pink", "gray", "grey", "brown",
                    "gold", "silver", "beige", "transparent", "natural", "clear", "cyan", "magenta", "violet", "teal"}
        # A barcode the Open Filament Database already placed tells us the line and
        # color for sure, so use it before guessing from the name.
        by_gtin = {}
        for rid, ln in self.lines.items():
            for c in ln.colors.values():
                for p in c.get("packages", []):
                    if p.get("gtin"):
                        by_gtin.setdefault((bkey(ln.brand), p["gtin"].lstrip("0")), (rid, c["name"]))
        n = 0
        for (bslug, typ), ms in groups.items():
            names = [m["name"].split() for m in ms]
            brand = self.brand_display(brands.get(bslug, bslug))
            for m, words in zip(ms, names):
                if not typ:
                    continue
                hit = None
                for p in pkgs.get(m["slug"], []):
                    if p.get("gtin"):
                        hit = by_gtin.get((bkey(brand), str(p["gtin"]).lstrip("0")))
                        if hit:
                            break
                if hit:
                    rid, color = hit
                    ln = self.lines[rid]
                else:
                    known = self.known_split(brand, words, typ)
                    line_name, color = known or split_line(words, names, typ, colorish)
                    rid, ln = self.line(brand, line_name, typ)
                ln.add_source("openprinttag", m["_file"], f"{SRC['openprinttag']['repo']}/blob/main/data/{m['_file']}")
                pr = m.get("properties") or {}
                lo, hi = pr.get("min_print_temperature"), pr.get("max_print_temperature")
                if lo and hi:
                    ln.fill("nozzle_temp", {"min": lo, "max": hi, "recommended": r5((lo + hi) / 2)})
                blo, bhi = pr.get("min_bed_temperature"), pr.get("max_bed_temperature")
                if blo is not None and bhi is not None:
                    ln.fill("bed_temp", {"default": r5((blo + bhi) / 2), "range": [blo, bhi]})
                ln.fill("density", pr.get("density"))
                if pr.get("drying_temperature"):
                    d = {"temp": pr["drying_temperature"]}
                    if pr.get("drying_time"):
                        d["hours"] = round(pr["drying_time"] / 60, 1) if pr["drying_time"] > 48 else pr["drying_time"]
                    ln.fill("drying", d)
                ln.add_traits(name_traits(ln.name))
                tags = m.get("tags") or []
                tr = sorted({TRAIT_MAP[t] for t in tags if t in TRAIT_MAP})
                pc = (m.get("primary_color") or {}).get("color_rgba")
                c = {"name": color, "hex": hexnorm(pc), "hex_source": "community"}
                sec = [hexnorm(x.get("color_rgba")) for x in (m.get("secondary_colors") or [])]
                sec = [h for h in sec if h]
                if sec:
                    tr = sorted(set(tr) | {"multicolor"})
                pattern = next((PATTERN[t] for t in ("coextruded", "gradual_color_change") if t in tags), None)
                if tr:
                    c["traits"] = tr
                if sec:
                    set_hexes(c, ([c["hex"]] if c["hex"] else []) + sec, pattern)
                elif pattern and "multicolor" in tr:
                    c["pattern"] = pattern
                pk = []
                for p in pkgs.get(m["slug"], []):
                    if p.get("gtin"):
                        q = {"weight_g": p.get("nominal_netto_full_weight"), "diameter": p.get("filament_diameter"),
                             "gtin": str(p["gtin"]), "source": "openprinttag"}
                        pk.append({k: v for k, v in q.items() if v is not None})
                if pk:
                    c["packages"] = pk
                c["catalog"] = {"openprinttag": m["slug"]}
                ln.add_color({k: v for k, v in c.items() if v is not None})
                n += 1
        return n

    def known_split(self, brand, words, typ):
        """If the start or end of a name is a line we already know ("PolyLite PLA"),
        use it as the line and the rest as the color."""
        fam = family(typ)
        bk = bkey(brand)
        best = None
        for i in range(len(words) - 1, 0, -1):
            for part, rest in ((words[:i], words[i:]), (words[-i:], words[:-i])):
                disp = " ".join(part)
                if not has_material_word(disp):
                    disp = f"{typ} {disp}"
                if (bk, line_key(brand, disp, fam)) in self.by_key:
                    best = (" ".join(part), " ".join(rest).strip("() "))
                    break
            if best:
                return best
        return None

    # -------------------------------------------------- duplicates
    def dedupe(self):
        """Merges lines that are the same product listed under different names.

        Two lines of one brand and material merge when the words that differ are
        only noise ("RFID", "Upgrade", the brand's initials, a TPU hardness the
        brand only sells in one grade), or when they share barcodes and differ by
        at most two words. Lines SpoolBook already had keep their id."""
        noise = {"rfid", "upgrade", "upgraded", "line", "range", "basic"}
        groups = {}
        for rid, ln in self.lines.items():
            groups.setdefault((bkey(ln.brand), ln.family), []).append(rid)
        merged = []
        for (bk, fam), ids in groups.items():
            ids = sorted(ids, key=lambda i: (self.lines[i].existing is None, -len(self.lines[i].colors), i))
            brand = self.lines[ids[0]].brand
            initials = {"".join(w[0] for w in re.findall(r"[a-z0-9]+", brand.lower()))}
            # existing lines of this brand+family too, so new lines can fold into them
            keys = {i: set(line_key(self.lines[i].brand, self.lines[i].name, fam).split()) for i in ids}
            hard = {i: {t for t in keys[i] if re.fullmatch(r"\d\d[ad]", t)} for i in ids}
            grades = set().union(*hard.values()) if hard else set()
            gt = {i: {p["gtin"].lstrip("0") for c in self.lines[i].colors.values() for p in c.get("packages", []) if p.get("gtin")} for i in ids}
            gone = set()
            for a_i, a in enumerate(ids):
                if a in gone:
                    continue
                for b in ids[a_i + 1:]:
                    if b in gone:
                        continue
                    la, lb = self.lines[a], self.lines[b]
                    if la.existing is not None and lb.existing is not None:
                        continue  # both ship elsewhere; nothing to fold
                    diff = keys[a] ^ keys[b]
                    rest = diff - noise - initials
                    if rest and rest <= {t for t in rest if re.fullmatch(r"\d\d[ad]", t)} and len(grades) <= 1:
                        rest = set()  # only a hardness the brand sells in one grade
                    shared = len(gt[a] & gt[b])
                    if not rest or (shared >= 2 and len(diff) <= 2):
                        for c in lb.colors.values():
                            la.add_color(c)
                        for src in lb.sources:
                            if src not in la.sources:
                                la.sources.append(src)
                        la.add_traits(lb.traits)
                        for k, v in lb.fields.items():
                            if k.startswith("_"):
                                la.fields.setdefault(k, v)
                            else:
                                la.fill(k, v)
                        la.from_db |= lb.from_db
                        gone.add(b)
                        merged.append((b, a))
            for b in gone:
                del self.lines[b]
        return merged

    # -------------------------------------------------- output
    def write(self, out_dir, heads):
        if os.path.isdir(out_dir):
            shutil.rmtree(out_dir)
        made = {"new": 0, "enriched": 0, "colors": 0, "gtins": 0}
        for rid, ln in sorted(self.lines.items()):
            colors = list(ln.colors.values())
            rec = {"id": rid, "schema": 1, "brand": ln.brand, "name": ln.name, "family": ln.family}
            new = ln.existing is None
            if new:
                if ln.material:
                    rec["material"] = ln.material
                if ln.traits:
                    rec["traits"] = ln.traits
                rec["diameter"] = 1.75
                if ln.family in ("ABS", "ASA", "PC", "PA", "PPA", "PPS", "PEEK", "PEI"):
                    ln.fields.setdefault("needs_enclosure", True)
                if "cf" in ln.traits or "gf" in ln.traits:
                    ln.fields.setdefault("abrasive", True)
            for k, v in ln.fields.items():
                if not k.startswith("_"):
                    rec[k] = v
            if colors:
                rec["colors"] = colors
            if new and "nozzle_temp" not in rec:
                rec["notes"] = f"The open databases list this line but no print settings; uses {ln.family} family defaults until proved."
            srcs = list(ln.sources)
            if ln.fields.get("_datasheet"):
                srcs.append({"kind": "data_sheet", "name": f"{ln.brand} data sheet", "url": ln.fields["_datasheet"]})
            if ln.fields.get("_safety"):
                srcs.append({"kind": "safety_sheet", "name": f"{ln.brand} safety data sheet", "url": ln.fields["_safety"]})
            if ln.fields.get("_max_speed") and new:
                rec["notes"] = (rec.get("notes", "") + f" Maker lists up to {ln.fields['_max_speed']:g} mm/s.").strip()
            rec["sources"] = srcs
            if new:
                rec["confidence"] = {"level": "draft", "proved_by": 0, "printers_tested": []}
            if not new and len(rec) <= 6 and not colors:
                continue
            bdir = os.path.join(out_dir, "reagents", slug(ln.brand) or "unknown")
            os.makedirs(bdir, exist_ok=True)
            with open(os.path.join(bdir, f"{rid}.json"), "w") as f:
                f.write(dump(rec))
            made["new" if new else "enriched"] += 1
            made["colors"] += len(colors)
            made["gtins"] += sum(1 for c in colors for p in c.get("packages", []) if p.get("gtin"))
        with open(os.path.join(out_dir, "SOURCES.md"), "w") as f:
            f.write("# Catalog layer: imported from the open filament databases\n\n")
            f.write("Generated by `tools/catalog/import_catalogs.py`. Do not edit by hand: fix the data upstream "
                    "(that's where everyone benefits), then re-run the import.\n\n")
            f.write("| Database | By | License | Version used |\n|---|---|---|---|\n")
            for k, s in SRC.items():
                if k in heads:
                    h, d = heads[k]
                    f.write(f"| [{s['name']}]({s['repo']}) | {s['by']} | MIT | [`{h[:10]}`]({s['repo']}/tree/{h}) ({d}) |\n")
            f.write(f"\nImported: {made['new']} new filament lines, {made['enriched']} existing lines enriched, "
                    f"{made['colors']} colors, {made['gtins']} barcodes.\n\n")
            f.write("Each reagent's `sources` link to the entries it came from, and each color's `catalog` field "
                    "holds its id in each database, so corrections can be sent back upstream.\n\n"
                    "All three databases are MIT licensed. Their copyright notices:\n\n"
                    "- Open Filament Database: Copyright (c) 2025 OpenFilamentCollective\n"
                    "- OpenPrintTag database: Copyright 2025 Prusa Research a.s.\n"
                    "- SpoolmanDB: Copyright (c) 2024 Donkie\n\n"
                    "Permission is hereby granted, free of charge, to any person obtaining a copy of this software and "
                    "associated documentation files (the \"Software\"), to deal in the Software without restriction, "
                    "including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, "
                    "and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, "
                    "subject to the following conditions: The above copyright notice and this permission notice shall be "
                    "included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED \"AS IS\", "
                    "WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF "
                    "MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS "
                    "OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF "
                    "CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR "
                    "OTHER DEALINGS IN THE SOFTWARE.\n")
        return made


def split_line(words, names, typ, colorish):
    """Splits a per-color name into (line, color), using the words that at least
    three sibling names share: "PLA Silk Dual Color (Red Blue)" or "Black PLA+"."""
    glue = ("in", "the", "of", "and", "with", "&")
    low = lambda w: w.lower().strip("()")
    best_pre = 0
    for i in range(1, len(words)):
        if low(words[i - 1]) in colorish:
            break
        if low(words[i - 1]) in glue:
            continue
        if sum(1 for w in names if w[:i] == words[:i] and len(w) > i) >= 3:
            best_pre = i
    best_suf = 0
    for j in range(1, len(words)):
        suf = words[-j:]
        if low(suf[0]) in colorish or low(suf[0]) in glue or low(suf[-1]) in colorish:
            continue
        if sum(1 for w in names if w[-j:] == suf and len(w) > j) >= 3:
            best_suf = j
    if best_suf > best_pre:
        return " ".join(words[-best_suf:]), " ".join(words[:-best_suf]).strip("() ")
    if best_pre:
        return " ".join(words[:best_pre]), " ".join(words[best_pre:]).strip("() ")
    # Nothing shared: the type is the line, the rest is the color.
    rest = [w for w in words if w.upper().strip("+") != typ.upper()]
    return typ, (" ".join(rest).strip("() ") or " ".join(words))


def dump(rec):
    """Readable but compact: one field per line, one color or source per line."""
    one = lambda v: json.dumps(v, ensure_ascii=False, separators=(", ", ": "))
    lines = []
    for k, v in rec.items():
        if k in ("colors", "sources") and v:
            inner = ",\n".join(f"  {one(x)}" for x in v)
            lines.append(f' "{k}": [\n{inner}\n ]')
        else:
            lines.append(f' "{k}": {one(v)}')
    return "{\n" + ",\n".join(lines) + "\n}\n"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ofd")
    ap.add_argument("--openprinttag")
    ap.add_argument("--spoolmandb")
    ap.add_argument("--lore", default="lore")
    a = ap.parse_args()
    b = Builder(a.lore)
    heads = {}
    # Order matters only for ties: the first database to name a color sets its hex.
    for key, path in (("ofd", a.ofd), ("spoolmandb", a.spoolmandb), ("openprinttag", a.openprinttag)):
        if path:
            DB_DATE[key] = git_date(path)
    for key, path, fn in (("ofd", a.ofd, b.ofd), ("spoolmandb", a.spoolmandb, b.spoolmandb), ("openprinttag", a.openprinttag, b.openprinttag)):
        if path:
            n = fn(path)
            heads[key] = (git_head(path), git_date(path))
            print(f"{SRC[key]['name']}: {n} colors read", file=sys.stderr)
    merged = b.dedupe()
    print(f"merged {len(merged)} duplicate lines", file=sys.stderr)
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "last_merges.txt"), "w") as f:
        f.writelines(f"{x} -> {y}\n" for x, y in sorted(merged))
    made = b.write(os.path.join(a.lore, "catalog"), heads)
    print(json.dumps(made), file=sys.stderr)


if __name__ == "__main__":
    main()
