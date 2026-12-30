/** Packs your enchantments as a plug-in without code, to hand to others (docs/PLUGINS.md). */
import { SETTING_LABELS } from "./recipes.pure.ts";
import type { Enchantment } from "./types.ts";

export const slugOf = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** The same limits as `value` in crates/spoolbook-plugins/src/enchantment.rs. */
function valueFits(v: string): boolean {
  const [, scale, n, percent] = /^(\*?)(\d+\.?\d*|\.\d+)(%?)$/.exec(v) ?? [];
  if (n === undefined) return /^[a-z][a-z0-9 /()_-]{0,39}$/.test(v);
  if (scale) return !percent && +n >= 0.05 && +n <= 3;
  return +n <= (percent ? 300 : 1000);
}

/** Settings that can't be shared, such as ones that hold G-code. */
export function cantShare(e: Enchantment): string[] {
  const all = [e.values, ...Object.values(e.materials ?? {}), ...Object.values(e.slicers ?? {})].flatMap((v) => Object.entries(v));
  return [...new Set(all.filter(([k, v]) => !Object.hasOwn(SETTING_LABELS, k) || (v !== null && !valueFits(v))).map(([k, v]) => (Object.hasOwn(SETTING_LABELS, k) ? `${k} ${v}` : k)))];
}

export interface SharePack {
  id: string;
  /** By path, as in the plug-in. */
  files: Record<string, string>;
}

/** Your tuning for your own printers stays home: it wouldn't fit anyone else's. */
export function sharePack(a: { name: string; author: string; list: Enchantment[] }): SharePack {
  const name = a.name.trim();
  const author = a.author.trim();
  let id = slugOf(name).slice(0, 40).replace(/-$/, "");
  if (id.length < 3 || id.startsWith("spoolbook")) id = `pack-${id}`.slice(0, 40).replace(/-$/, "");
  const files: Record<string, string> = {};
  const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
  const n = a.list.length;
  files["plugin.json"] = json({ api: 1, id, name, version: "1.0.0", summary: `${n} ${n === 1 ? "Enchantment" : "Enchantments"} for Print setup.`, author: { name: author }, license: "CC0-1.0" });
  for (const e of a.list) {
    const base = `${id}-${slugOf(e.name).slice(0, 60).replace(/-$/, "") || "enchantment"}`;
    let eid = base;
    for (let i = 2; files[`enchantments/${eid}.json`]; i++) eid = `${base}-${i}`;
    const full = <T,>(o?: Record<string, Record<string, T>>) => {
      const left = Object.entries(o ?? {}).filter(([, v]) => Object.keys(v).length);
      return left.length ? Object.fromEntries(left) : undefined;
    };
    files[`enchantments/${eid}.json`] = json({ id: eid, name: e.name.trim().slice(0, 60).trim(), about: (e.about || e.name).replace(/\s+/g, " ").trim().slice(0, 300).trim(), values: e.values, materials: full(e.materials), slicers: full(e.slicers) });
  }
  files["README.md"] = `# ${name}\n\nBy ${author}. Find these on the Enchantments tab of Print setup.\n\n${a.list.map((e) => `- **${e.name}**${e.about ? `: ${e.about.replace(/\s+/g, " ").trim()}` : ""}`).join("\n")}\n`;
  files.LICENSE = "CC0 1.0 Universal\n\nTo the extent possible under law, the author has waived all copyright and related rights to this work.\nhttps://creativecommons.org/publicdomain/zero/1.0/\n";
  return { id, files };
}

/** The form on GitHub, filled in. Null when it's too much for a link. */
export function submitLink(p: SharePack, name: string): string | null {
  const files = Object.entries(p.files).filter(([k]) => k.endsWith(".json")).map(([k, v]) => `${k}\n\`\`\`json\n${v}\`\`\``).join("\n\n");
  const q = new URLSearchParams({ template: "plug-in.yml", title: `Plug-in: ${name.trim()}`, what: p.files["README.md"], files });
  const link = `https://github.com/lundo-moko-breko/SpoolBook/issues/new?${q}`;
  return link.length > 7500 ? null : link;
}
