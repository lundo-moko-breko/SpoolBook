/**
 * Short printer-model codes for file names and tiles (spec §6f): a brand code
 * plus a compact model name, e.g. BL-A1, AC-KobraS1M. Named for the model, not
 * your nickname, so ten A1s share one code.
 */
const BRANDS: Record<string, string> = {
  "bambu lab": "BL", bambulab: "BL", bbl: "BL", anycubic: "AC", creality: "CR", prusa: "PR", "prusa research": "PR",
  elegoo: "EL", qidi: "QD", "qidi tech": "QD", snapmaker: "SM", flashforge: "FF", infimech: "IM", voron: "VR", sovol: "SV",
};

/** Seeded codes where the made-up one would be clumsy. */
const KNOWN: Record<string, string> = {
  "anycubic kobra s1 max": "AC-KobraS1M",
  "bambu lab a1 mini": "BL-A1Mini",
  "bambu lab x1 carbon": "BL-X1C",
  "creality sparkx i8": "CR-SparkXi8",
  "creality k2 plus": "CR-K2Plus",
  "prusa core one": "PR-Core1",
};

const SHORT: Record<string, string> = { max: "M", plus: "Plus", mini: "Mini", pro: "Pro", ultra: "Ultra" };

export function printerCode(brand: string, model: string): string {
  const b = brand.trim();
  const m = model.trim().replace(new RegExp(`^${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+`, "i"), "");
  const known = KNOWN[`${b} ${m}`.toLowerCase()];
  if (known) return known;
  const prefix = BRANDS[b.toLowerCase()] ?? b.replace(/[^A-Za-z]/g, "").slice(0, 2).toUpperCase();
  const words = m.split(/[\s_/]+/).filter(Boolean);
  // "Kobra S1 Max" → KobraS1M; keep a trailing size word short only after a model number.
  const body = words
    .map((w, i) => (i > 0 && SHORT[w.toLowerCase()] ? (w.toLowerCase() === "max" ? "M" : SHORT[w.toLowerCase()]) : w.replace(/[^A-Za-z0-9.]/g, "")))
    .join("");
  return `${prefix}-${body}`;
}
