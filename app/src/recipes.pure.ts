import type { Enchantment, Recipe, RecipeSettings } from "./types.ts";

export const RECIPE_GROUPS = ["Surfaces and accuracy", "Supports", "Bed adhesion", "Strength and speed", "Multicolor purge", "Common troubles", "Shared by others", "My recipes"];
/** A group's heading: your own enchantments were once called "My recipes". */
export const groupName = (g: string) => (g === "My recipes" ? "My enchantments" : g);

/** The base layer heights the lab offers (mm). */
export const LAYERS = [0.08, 0.12, 0.16, 0.2, 0.24, 0.28];
export const MATERIALS = ["PLA", "PETG", "ABS", "ASA", "TPU", "PA", "PC"];

const r = (
  id: string,
  group: string,
  name: string,
  about: string,
  values: Record<string, string>,
  materials?: Record<string, Record<string, string>>,
  slicers?: Record<string, Record<string, string | null>>,
): Recipe => ({ id, group, name, about, values, ...(materials ? { materials } : {}), ...(slicers ? { slicers } : {}) });

/** SpoolBook's starter recipes: common asks and common troubles. Starting points, meant to be tuned. */
export const STARTER_RECIPES: Recipe[] = [
  r("ironing", "Surfaces and accuracy", "Good ironing", "Irons the top surfaces: a little flow, close passes, slower.", { ironing_type: "top", ironing_flow: "12%", ironing_spacing: "0.1", ironing_speed: "*0.7" }, { PETG: { ironing_flow: "10%", ironing_speed: "*0.5" } }),
  r("top-surface", "Surfaces and accuracy", "High-quality top surface", "More top layers, printed slower, monotonic. Pair with Good ironing for a glassy finish.", { top_shell_layers: "5", top_surface_pattern: "monotonicline", top_surface_speed: "*0.6" }),
  r("accurate-walls", "Surfaces and accuracy", "Accurate walls", "Arachne walls, a precise outer wall (inner walls print first, which precise walls need) and a slower outer wall, for parts that need to fit.", { wall_generator: "arachne", wall_sequence: "inner wall/outer wall", precise_outer_wall: "1", outer_wall_speed: "*0.7" }),
  r("fine-detail", "Surfaces and accuracy", "Fine detail", "Thin layers and a slow outer wall for minis and small text.", { layer_height: "0.12", wall_generator: "arachne", outer_wall_speed: "*0.6" }),
  r("fuzzy-skin", "Surfaces and accuracy", "Fuzzy skin", "Adds a subtle matte texture to outside walls only, helping hide layer lines and seams.", { fuzzy_skin: "external", fuzzy_skin_thickness: "0.2", fuzzy_skin_point_distance: "0.6" }),
  r("easy-supports", "Supports", "Easy support removal", "Tree supports with a bigger gap and looser interface, so they snap off.", { enable_support: "1", support_type: "tree(auto)", support_top_z_distance: "0.25", support_interface_top_layers: "2", support_interface_spacing: "0.8", support_object_xy_distance: "0.5" }, { PETG: { support_top_z_distance: "0.3", support_object_xy_distance: "0.6" } }),
  r("support-surface", "Supports", "High-quality support surface", "A dense interface close to the part, for clean undersides. Harder to remove.", { enable_support: "1", support_top_z_distance: "0.16", support_interface_top_layers: "3", support_interface_spacing: "0.2", support_interface_pattern: "rectilinear" }, { PETG: { support_top_z_distance: "0.2" } }),
  r("support-material", "Supports", "Support material", "No gap, for a soluble or breakaway interface filament. Pick that filament for the interface in the project.", { enable_support: "1", support_top_z_distance: "0", support_bottom_z_distance: "0", support_interface_top_layers: "3", support_interface_spacing: "0", enable_prime_tower: "1" }),
  r("brim", "Bed adhesion", "Brim", "A 5 mm outer brim to hold parts down on the plate.", { brim_type: "outer_only", brim_width: "5" }),
  r(
    "mouse-ears",
    "Bed adhesion",
    "Mouse ears",
    "Small brim tabs at sharp corners to fight warping with less cleanup. In Bambu Studio, add or adjust the ears with its Brim Ears tool.",
    { brim_type: "brim_ears", brim_width: "5", brim_ears_max_angle: "125", brim_ears_detection_length: "1" },
    undefined,
    { "bambu-studio": { brim_ears_max_angle: null, brim_ears_detection_length: null } },
  ),
  r("wide-brim", "Bed adhesion", "Wide brim", "An 8 mm outer brim (10 mm for ABS and ASA) for tall, narrow, or warp-prone parts.", { brim_type: "outer_only", brim_width: "8" }, { ABS: { brim_width: "10" }, ASA: { brim_width: "10" } }),
  r("skirt-only", "Bed adhesion", "Skirt only", "No brim, with a 2-loop skirt to prime the nozzle before the first layer.", { brim_type: "no_brim", skirt_loops: "2" }),
  r("raft", "Bed adhesion", "Raft", "Builds a 2-layer raft under the part with a 0.15 mm contact gap, for uneven beds or tiny footprints.", { raft_layers: "2", raft_contact_distance: "0.15" }),
  r("strong", "Strength and speed", "Strong parts", "More walls, thicker top and bottom, gyroid infill at 40%.", { wall_loops: "4", top_shell_layers: "5", bottom_shell_layers: "4", sparse_infill_density: "40%", sparse_infill_pattern: "gyroid" }),
  r("lightweight-infill", "Strength and speed", "Lightweight infill", "8% gyroid infill with two walls to save filament and weight on large decorative prints.", { sparse_infill_density: "8%", sparse_infill_pattern: "gyroid", wall_loops: "2" }),
  r("draft", "Strength and speed", "Fast draft", "Thick layers, two walls, light infill, for test fits.", { layer_height: "0.28", wall_loops: "2", top_shell_layers: "3", sparse_infill_density: "10%" }),
  r("vase", "Strength and speed", "Vase", "Spiral mode: one wall, no top, no infill.", { spiral_mode: "1", wall_loops: "1", top_shell_layers: "0", bottom_shell_layers: "3", sparse_infill_density: "0%" }),
  r("by-object", "Strength and speed", "One object at a time", "Prints each object completely before starting the next. Check gantry and extruder clearance—the slicer may refuse tall or closely spaced objects.", { print_sequence: "by object" }),
  r("purge-low", "Multicolor purge", "Purge: low waste", "Flushes into infill and supports, so less goes to waste (some color bleeds inside). Lower the flush multiplier in the project for even less.", { flush_into_infill: "1", flush_into_support: "1", flush_into_objects: "0" }),
  r("purge-default", "Multicolor purge", "Purge: default", "Flushes into supports only, like the slicers do out of the box.", { flush_into_infill: "0", flush_into_support: "1", flush_into_objects: "0" }),
  r("purge-clean", "Multicolor purge", "Purge: clean colors", "Every flush goes to the prime tower, for the sharpest colors (more waste). Raise the flush multiplier in the project for light colors after dark.", { flush_into_infill: "0", flush_into_support: "0", flush_into_objects: "0", enable_prime_tower: "1" }),
  r("stringing", "Common troubles", "Stringing", "Travel that avoids crossing walls and skips retracting over infill. Retraction itself lives in the filament preset.", { reduce_crossing_wall: "1", reduce_infill_retraction: "1" }),
  r("elephant-foot", "Common troubles", "Elephant's foot", "Pulls in the first layer so the bottom edge doesn't bulge.", { elefant_foot_compensation: "0.15" }),
  r("adhesion", "Common troubles", "First-layer adhesion", "Slows down the first layer so it sticks better. For a brim, mouse ears, or raft, stack one from Bed adhesion.", { initial_layer_speed: "*0.7" }),
  r("draft-shield", "Common troubles", "Draft shield", "Prints a full-height windbreak wall around the part to block drafts. Mainly for ABS and ASA in open-frame printers.", { draft_shield: "enabled" }),
  r("seams", "Common troubles", "Seam hiding", "Seam at the back, scarf seams where the slicer has them.", { seam_position: "back", seam_slope_type: "external" }),
  r("overhangs", "Common troubles", "Overhangs", "Slows down on steep overhangs.", { enable_overhang_speed: "1", overhang_3_4_speed: "15", overhang_4_4_speed: "10" }),
  r("bridging", "Common troubles", "Bridging", "Less flow and a slower bridge, thin bridges.", { bridge_flow: "0.85", bridge_speed: "*0.8", thick_bridges: "0" }),
];

/** The starters and shared ones (with your changes) and your own, minus hidden ones. */
export function recipeListOf(s: RecipeSettings | undefined, shared: Recipe[]): Recipe[] {
  const own = s?.recipes ?? [];
  const hidden = new Set(s?.hidden ?? []);
  const given = [...STARTER_RECIPES, ...shared];
  return [...given.filter((x) => !hidden.has(x.id)).map((x) => own.find((o) => o.id === x.id) ?? x), ...own.filter((o) => !given.some((x) => x.id === o.id))];
}

/** Plain words for the settings recipes use most (the key shows too). */
export const SETTING_LABELS: Record<string, string> = {
  layer_height: "Layer height (mm)",
  wall_loops: "Walls",
  top_shell_layers: "Top layers",
  bottom_shell_layers: "Bottom layers",
  sparse_infill_density: "Infill density",
  sparse_infill_pattern: "Infill pattern",
  top_surface_pattern: "Top surface pattern",
  top_surface_speed: "Top surface speed",
  outer_wall_speed: "Outer wall speed",
  inner_wall_speed: "Inner wall speed",
  initial_layer_speed: "First layer speed",
  wall_generator: "Wall generator (classic or arachne)",
  wall_sequence: "Wall order",
  precise_outer_wall: "Precise outer wall",
  ironing_type: "Ironing (no ironing, top, topmost, solid)",
  ironing_flow: "Ironing flow",
  ironing_spacing: "Ironing spacing (mm)",
  ironing_speed: "Ironing speed",
  fuzzy_skin: "Fuzzy skin",
  fuzzy_skin_thickness: "Fuzzy skin thickness (mm)",
  fuzzy_skin_point_distance: "Fuzzy skin point distance (mm)",
  enable_support: "Supports on",
  support_type: "Support type",
  support_top_z_distance: "Support top gap (mm)",
  support_bottom_z_distance: "Support bottom gap (mm)",
  support_interface_top_layers: "Interface top layers",
  support_interface_spacing: "Interface spacing (mm)",
  support_interface_pattern: "Interface pattern",
  support_object_xy_distance: "Support side gap (mm)",
  spiral_mode: "Spiral vase",
  print_sequence: "Print sequence",
  enable_prime_tower: "Prime tower",
  flush_into_infill: "Flush into infill",
  flush_into_support: "Flush into supports",
  flush_into_objects: "Flush into objects",
  reduce_crossing_wall: "Avoid crossing walls",
  reduce_infill_retraction: "No retraction over infill",
  elefant_foot_compensation: "Elephant's foot compensation (mm)",
  brim_type: "Brim",
  brim_width: "Brim width (mm)",
  brim_ears_max_angle: "Mouse-ear max angle (°)",
  brim_ears_detection_length: "Mouse-ear detection length (mm)",
  skirt_loops: "Skirt loops",
  raft_layers: "Raft layers",
  raft_contact_distance: "Raft contact gap (mm)",
  draft_shield: "Draft shield",
  seam_position: "Seam position",
  seam_slope_type: "Scarf seam",
  enable_overhang_speed: "Slow down on overhangs",
  overhang_3_4_speed: "Overhang speed, 50–75%",
  overhang_4_4_speed: "Overhang speed, 75–100%",
  bridge_flow: "Bridge flow",
  bridge_speed: "Bridge speed",
  thick_bridges: "Thick bridges",
};

export const labelOf = (key: string) => SETTING_LABELS[key] ?? key.replace(/_/g, " ");

/** One enchantment's settings for a material, slicer, and printer: its own, then the material's adjustment, then the slicer's override (`null` drops a key), then the printer's tuning. */
export const enchantValues = (e: Enchantment, material?: string, companion?: string, slicer?: string): Record<string, string> => {
  const out: Record<string, string> = {
    ...e.values,
    ...(material ? e.materials?.[material] ?? {} : {}),
  };
  if (slicer && e.slicers?.[slicer]) {
    for (const [k, v] of Object.entries(e.slicers[slicer])) {
      if (v === null) delete out[k];
      else out[k] = v;
    }
  }
  if (companion && e.tuned?.[companion]) {
    Object.assign(out, e.tuned[companion]);
  }
  return out;
};
