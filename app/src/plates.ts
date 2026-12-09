import { baseMaterial } from "./supports";
import type { BedTemp } from "./types";

/** SpoolBook's plate types as Orca-family slicers name them (`curr_bed_type`). */
const ORCA: Record<string, string> = {
  "Textured PEI": "Textured PEI Plate",
  "Smooth PEI": "High Temp Plate",
  "Cool plate": "Cool Plate",
  "Engineering plate": "Engineering Plate",
  SuperTack: "Supertack Plate",
};
export const PLATE_CHOICES = Object.keys(ORCA);
export const orcaBed = (type?: string) => (type ? ORCA[type] : undefined);

/** A filament's own bed temperature for this plate, when its data has one. */
export function bedOnPlate(b: BedTemp | undefined, type?: string): number | undefined {
  if (!b) return undefined;
  const v = type === "Textured PEI" ? b.textured_pei : type === "Smooth PEI" ? b.smooth_pei : type === "Cool plate" || type === "SuperTack" ? b.cool_plate : type === "Engineering plate" ? b.engineering : undefined;
  return v ?? b.default;
}

/**
 * Plate advice by material, from the plate makers' guides (Bambu's plate
 * guide and data sheets): when a material needs glue on a plate, or the plate
 * isn't made for it.
 */
export function plateAdvice(material: string, type?: string): string | null {
  const m = baseMaterial(material);
  if (!type || !m) return null;
  if (type === "Smooth PEI" && (m === "PETG" || m === "PET")) return "PETG can bond too well to smooth PEI: use glue stick as a release layer.";
  if (type === "Smooth PEI" && m === "TPU") return "TPU can bond too well to smooth PEI: use glue stick as a release layer.";
  if (type === "Engineering plate" && m === "PLA") return "PLA needs glue stick on the engineering plate.";
  if ((type === "Cool plate" || type === "SuperTack") && ["ABS", "ASA", "PC", "PA"].includes(m)) return `${m} needs a hot bed (around 90–110 °C), more than a cool plate is made for. Use textured PEI or the engineering plate.`;
  if (type === "Cool plate" && (m === "PETG" || m === "PET")) return "PETG on a cool plate: use glue stick, or it may stick too well or warp.";
  return null;
}
