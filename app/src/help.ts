/**
 * Short help for each panel: what it's for and how to use it. Kept here, as
 * data, so the same text can feed a Help page later.
 */
export interface PanelHelp {
  title: string;
  about: string;
  steps: string[];
}

export const PRESETS_HELP: Record<string, PanelHelp> = {
  print: {
    title: "Print",
    about: "Opens your slicer with a new, empty project: your printer, process and filaments already set up. Nothing is saved into the slicer unless you tick the box.",
    steps: [
      "Pick the printer, then a process (or one of your recipes) and any enchantments.",
      "Check each slot: it starts from what's loaded. Change a slot to what you plan to load, and pick its preset.",
      "Open in your slicer, then add your models.",
      "Have a project made for another printer? Start from › Existing project (.3mf): match its filaments to your slots (the model's parts and paint move to the slot you pick; each slot keeps its own filament), and SpoolBook writes a transmogrified copy next to it (the original stays as it was).",
      "Bambu-family slicers show a one-time “Customized Preset” notice for filaments the project carries that the slicer doesn't have yet. It's a safety check, not a problem: tick “Also add these presets” to avoid it, or “Don't show again” in the slicer.",
    ],
  },
  overview: {
    title: "Filaments",
    about: "Your filament presets, by filament line: which printers and slicers have one, and which filaments you own still need one.",
    steps: [
      "Use the views to find filaments with presets, ones in stock without, or what's loaded now.",
      "Make a preset for a printer: SpoolBook makes a version for each slicer you use with it.",
      "Attune a preset to calibrate it for your printer and nozzle.",
    ],
  },
  attune: {
    title: "Attune",
    about: "Calibrates a filament on one printer. Values that depend on the nozzle (flow, pressure advance) are kept per nozzle; the rest apply to the whole printer.",
    steps: ["Run a test print, or follow your slicer's own calibration.", "Enter what you measured.", "Presets and projects use it from then on."],
  },
  tune: {
    title: "Make a filament preset",
    about: "Builds a preset for a filament on a printer, from the slicer's own or from a generic one, then makes it for each slicer you use with that printer.",
    steps: ["Pick the printer first, then the filament.", "Pick a style (Balanced, Fast, Slow high quality…).", "Save; change any value later on its workbench."],
  },
  recipes: {
    title: "Enchantments",
    about: "Process add-ons you can stack on any process: ironing, easier supports, cleaner colors and more. Name a process plus enchantments to keep it as a recipe.",
    steps: [
      "Open an enchantment to see and change its settings, or tune it per printer.",
      "In the lab, pick a base process and enchantments; SpoolBook warns when they clash.",
      "Use a recipe from the Print tab, or cast it to all your slicers.",
    ],
  },
  check: {
    title: "Slicers",
    about: "What SpoolBook put into your slicers, and how your library compares with them.",
    steps: [
      "Added by SpoolBook: take presets out to keep the slicer's lists short, or put them back.",
      "Compare: see what differs between the library and each slicer.",
      "Slicers and bring in: pull presets from a slicer into the library.",
    ],
  },
};
