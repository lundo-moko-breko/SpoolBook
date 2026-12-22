// Common licences for Vault models, with a plain note for each. The stored
// value stays a short code (as model sites give it); anything else is kept
// as typed and shown under "Other".

export interface License {
  /** What's stored on the model. */
  code: string;
  label: string;
  /** What it means for prints, in a few words. */
  note: string;
}

export const LICENSES: License[] = [
  { code: "CC-BY-4.0", label: "CC BY (Attribution)", note: "Share and sell prints; credit the designer." },
  { code: "CC-BY-SA-4.0", label: "CC BY-SA (Attribution, ShareAlike)", note: "Share and sell prints; credit the designer; remixes use the same licence." },
  { code: "CC-BY-ND-4.0", label: "CC BY-ND (Attribution, NoDerivatives)", note: "Share and sell prints; credit the designer; don't share remixes." },
  { code: "CC-BY-NC-4.0", label: "CC BY-NC (Attribution, NonCommercial)", note: "Credit the designer. You can't sell prints of this." },
  { code: "CC-BY-NC-SA-4.0", label: "CC BY-NC-SA (NonCommercial, ShareAlike)", note: "Credit the designer; remixes use the same licence. You can't sell prints of this." },
  { code: "CC-BY-NC-ND-4.0", label: "CC BY-NC-ND (NonCommercial, NoDerivatives)", note: "Credit the designer; no remixes. You can't sell prints of this." },
  { code: "CC0-1.0", label: "CC0 / public domain", note: "No conditions." },
  { code: "MIT", label: "MIT", note: "Anything, keeping the licence notice." },
  { code: "GPL-3.0", label: "GPL", note: "Share remixes under the GPL, with their source." },
  { code: "Personal use", label: "Personal use only", note: "For your own use. You can't sell or share it." },
  { code: "All rights reserved", label: "All rights reserved", note: "Ask the designer before sharing or selling." },
];

const squash = (s: string) => s.toLowerCase().replace(/creative commons|licen[cs]e|international|[^a-z0-9]+/g, "");

/** The list entry a stored or site-given value clearly means, or null (kept as Other). */
export function matchLicense(value: string | null | undefined): License | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  const exact = LICENSES.find((l) => l.code.toLowerCase() === v.toLowerCase() || l.label.toLowerCase() === v.toLowerCase());
  if (exact) return exact;
  const s = squash(v);
  // Creative Commons in any spelling: "CC BY-NC-SA 4.0", "cc-by-nc", "Attribution-NonCommercial 4.0".
  const w = v.toLowerCase().replace(/non[-\s]?commercial/g, " nc ").replace(/share[-\s]?alike/g, " sa ").replace(/no[-\s]?deriv\w*/g, " nd ").replace(/attribution/g, " by ");
  const t = new Set(w.split(/[^a-z0-9]+/).filter(Boolean));
  if ((t.has("cc") || v.toLowerCase().includes("creative commons") || t.has("by")) && t.has("by")) {
    const code = ["CC-BY", t.has("nc") && "NC", t.has("sa") && "SA", !t.has("sa") && t.has("nd") && "ND"].filter(Boolean).join("-") + "-4.0";
    const hit = LICENSES.find((l) => l.code === code);
    if (hit) return hit;
  }
  if (/^(cc0|publicdomain|cczero)/.test(s)) return LICENSES.find((l) => l.code === "CC0-1.0")!;
  if (/^gpl|^gnugeneralpublic/.test(s)) return LICENSES.find((l) => l.code === "GPL-3.0")!;
  if (/^standarddigitalfile|^personaluse|^noncommercialpersonal/.test(s) || s === "personal") return LICENSES.find((l) => l.code === "Personal use")!;
  if (s === "allrightsreserved" || s === "copyright") return LICENSES.find((l) => l.code === "All rights reserved")!;
  return null;
}
