import type { CatalogPrinter, Companion, MaintenanceEvery } from "./types";

export const TEMPLATES_DISCLAIMER = "Suggested starting points — adjust intervals to taste.";

export interface MaintenanceTemplate {
  id: string;
  task: string;
  every: MaintenanceEvery;
  notes: string;
  /** Which printer traits make this task relevant by default. */
  when?: "all" | "enclosed" | "purge";
}

/**
 * Generic FDM maintenance starting points. Never presented as manufacturer specs:
 * intervals are conservative, practical baselines you can adjust per printer.
 */
export const MAINTENANCE_TEMPLATES: MaintenanceTemplate[] = [
  {
    id: "clean-build-plate",
    task: "Clean build plate",
    every: { prints: 15, days: 14 },
    notes: "Wash with warm water and plain dish soap (or wipe with IPA between washes) to keep first-layer adhesion consistent.",
    when: "all",
  },
  {
    id: "clean-nozzle",
    task: "Check and clean nozzle",
    every: { hours: 50, days: 30 },
    notes: "Inspect the tip for buildup or wear, check the silicone sock, and wipe off any burnt filament.",
    when: "all",
  },
  {
    id: "lubricate-z-rails",
    task: "Lubricate Z lead screws and rails",
    every: { hours: 200, days: 90 },
    notes: "Wipe old grease and dust off lead screws and linear rods/rails, then apply a light coat of machine grease or oil.",
    when: "all",
  },
  {
    id: "check-belt-tension",
    task: "Check belt tension and pulleys",
    every: { hours: 300, days: 120 },
    notes: "Check X/Y belts for slack, fraying, or debris on pulleys and idlers.",
    when: "all",
  },
  {
    id: "clean-extruder-gears",
    task: "Clean extruder gears",
    every: { hours: 250, days: 120 },
    notes: "Brush filament dust out of the drive gears and check tension arm movement.",
    when: "all",
  },
  {
    id: "check-ptfe-hotend",
    task: "Inspect PTFE tube and hotend",
    every: { hours: 300, days: 180 },
    notes: "Look for worn, kinked, or heat-darkened PTFE tubing and loose Bowden couplers.",
    when: "all",
  },
  {
    id: "empty-purge-waste",
    task: "Empty and clean purge area",
    every: { prints: 25, days: 30 },
    notes: "Empty the purge bin/chute and inspect the nozzle wiper pad for wear.",
    when: "purge",
  },
  {
    id: "clean-chamber-filter",
    task: "Clean or replace chamber filter",
    every: { hours: 200, days: 90 },
    notes: "Check HEPA / activated carbon chamber filter media and replace if saturated.",
    when: "enclosed",
  },
];

/** Whether a printer is enclosed or has chamber air filtration. */
export function isEnclosedPrinter(companion: Companion, catalog?: CatalogPrinter): boolean {
  if (companion.enclosure === "enclosed" || companion.enclosure === "heated") return true;
  if (catalog?.chamber_control || catalog?.air_filtration) return true;
  const model = `${companion.brand} ${companion.model} ${catalog?.family ?? ""}`.toLowerCase();
  return /\b(x1|p1s|p2s|h2d|k1|k2|kobra s1|core one|voron|q1|plus4|x-max|x-plus|centauri carbon)\b/.test(model);
}

/** Whether a printer typically has a filament cutter / purge chute / wiper area. */
export function hasPurgeArea(companion: Companion, catalog?: CatalogPrinter): boolean {
  if (companion.unit || (companion.slots ?? 1) > 1 || (companion.feeds?.some((f) => f.kind === "unit" && f.slots > 1))) {
    return true;
  }
  const model = `${companion.brand} ${companion.model} ${catalog?.family ?? ""}`.toLowerCase();
  return /\b(bambu|a1|p1|x1|h2d|kobra 3|kobra s1|creality hi|k2|ad5x)\b/.test(model);
}

/** Splits templates into ones that fit this printer by default and optional extras. */
export function templatesForPrinter(
  companion: Companion,
  catalog?: CatalogPrinter,
): { suggested: MaintenanceTemplate[]; optional: MaintenanceTemplate[] } {
  const enclosed = isEnclosedPrinter(companion, catalog);
  const purge = hasPurgeArea(companion, catalog);
  const suggested: MaintenanceTemplate[] = [];
  const optional: MaintenanceTemplate[] = [];
  for (const t of MAINTENANCE_TEMPLATES) {
    if (t.when === "enclosed" && !enclosed) optional.push(t);
    else if (t.when === "purge" && !purge) optional.push(t);
    else suggested.push(t);
  }
  return { suggested, optional };
}
