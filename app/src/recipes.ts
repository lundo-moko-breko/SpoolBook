// Process recipes (Presets redesign, step 2): a goal plus a few process
// settings, kept in the library (settings/recipes.json) and cast to every
// slicer as "SB · <recipe> @<printer>", built on that printer's own default
// process. Settings use Orca-family process keys; "*0.7" scales the
// printer's own value, so one recipe fits fast and slow printers alike.
import { api } from "./api";
import { guessPrinter } from "./printerPreset";
import { feedSlots } from "./spools";
import type { Companion, Enchantment, Recipe, RecipeCombo, RecipeIn, RecipePresetRow, RecipeSettings, SlicerInfo, StoredRecord } from "./types";

export const RECIPE_GROUPS = ["Surfaces and accuracy", "Supports", "Strength and speed", "Multicolor purge", "Common troubles", "My recipes"];
/** A group's heading: your own enchantments were once called "My recipes". */
export const groupName = (g: string) => (g === "My recipes" ? "My enchantments" : g);

/** The base layer heights the lab offers (mm). */
export const LAYERS = [0.08, 0.12, 0.16, 0.2, 0.24, 0.28];
export const MATERIALS = ["PLA", "PETG", "ABS", "ASA", "TPU", "PA", "PC"];

const r = (id: string, group: string, name: string, about: string, values: Record<string, string>, materials?: Record<string, Record<string, string>>): Recipe => ({ id, group, name, about, values, ...(materials ? { materials } : {}) });

/** SpoolBook's starter recipes: common asks and common troubles. Starting points, meant to be tuned. */
export const STARTER_RECIPES: Recipe[] = [
  r("ironing", "Surfaces and accuracy", "Good ironing", "Irons the top surfaces: a little flow, close passes, slower.", { ironing_type: "top", ironing_flow: "12%", ironing_spacing: "0.1", ironing_speed: "*0.7" }, { PETG: { ironing_flow: "10%", ironing_speed: "*0.5" } }),
  r("top-surface", "Surfaces and accuracy", "High-quality top surface", "More top layers, printed slower, monotonic. Pair with Good ironing for a glassy finish.", { top_shell_layers: "5", top_surface_pattern: "monotonicline", top_surface_speed: "*0.6" }),
  r("accurate-walls", "Surfaces and accuracy", "Accurate walls", "Arachne walls, a precise outer wall (inner walls print first, which precise walls need) and a slower outer wall, for parts that need to fit.", { wall_generator: "arachne", wall_sequence: "inner wall/outer wall", precise_outer_wall: "1", outer_wall_speed: "*0.7" }),
  r("fine-detail", "Surfaces and accuracy", "Fine detail", "Thin layers and a slow outer wall for minis and small text.", { layer_height: "0.12", wall_generator: "arachne", outer_wall_speed: "*0.6" }),
  r("easy-supports", "Supports", "Easy support removal", "Tree supports with a bigger gap and looser interface, so they snap off.", { enable_support: "1", support_type: "tree(auto)", support_top_z_distance: "0.25", support_interface_top_layers: "2", support_interface_spacing: "0.8", support_object_xy_distance: "0.5" }, { PETG: { support_top_z_distance: "0.3", support_object_xy_distance: "0.6" } }),
  r("support-surface", "Supports", "High-quality support surface", "A dense interface close to the part, for clean undersides. Harder to remove.", { enable_support: "1", support_top_z_distance: "0.16", support_interface_top_layers: "3", support_interface_spacing: "0.2", support_interface_pattern: "rectilinear" }, { PETG: { support_top_z_distance: "0.2" } }),
  r("support-material", "Supports", "Support material", "No gap, for a soluble or breakaway interface filament. Pick that filament for the interface in the project.", { enable_support: "1", support_top_z_distance: "0", support_bottom_z_distance: "0", support_interface_top_layers: "3", support_interface_spacing: "0", enable_prime_tower: "1" }),
  r("strong", "Strength and speed", "Strong parts", "More walls, thicker top and bottom, gyroid infill at 40%.", { wall_loops: "4", top_shell_layers: "5", bottom_shell_layers: "4", sparse_infill_density: "40%", sparse_infill_pattern: "gyroid" }),
  r("draft", "Strength and speed", "Fast draft", "Thick layers, two walls, light infill, for test fits.", { layer_height: "0.28", wall_loops: "2", top_shell_layers: "3", sparse_infill_density: "10%" }),
  r("vase", "Strength and speed", "Vase", "Spiral mode: one wall, no top, no infill.", { spiral_mode: "1", wall_loops: "1", top_shell_layers: "0", bottom_shell_layers: "3", sparse_infill_density: "0%" }),
  r("purge-low", "Multicolor purge", "Purge: low waste", "Flushes into infill and supports, so less goes to waste (some color bleeds inside). Lower the flush multiplier in the project for even less.", { flush_into_infill: "1", flush_into_support: "1", flush_into_objects: "0" }),
  r("purge-default", "Multicolor purge", "Purge: default", "Flushes into supports only, like the slicers do out of the box.", { flush_into_infill: "0", flush_into_support: "1", flush_into_objects: "0" }),
  r("purge-clean", "Multicolor purge", "Purge: clean colors", "Every flush goes to the prime tower, for the sharpest colors (more waste). Raise the flush multiplier in the project for light colors after dark.", { flush_into_infill: "0", flush_into_support: "0", flush_into_objects: "0", enable_prime_tower: "1" }),
  r("stringing", "Common troubles", "Stringing", "Travel that avoids crossing walls and skips retracting over infill. Retraction itself lives in the filament preset.", { reduce_crossing_wall: "1", reduce_infill_retraction: "1" }),
  r("elephant-foot", "Common troubles", "Elephant's foot", "Pulls in the first layer so the bottom edge doesn't bulge.", { elefant_foot_compensation: "0.15" }),
  r("adhesion", "Common troubles", "First-layer adhesion", "An outer brim and a slower first layer.", { brim_type: "outer_only", brim_width: "5", initial_layer_speed: "*0.7" }),
  r("seams", "Common troubles", "Seam hiding", "Seam at the back, scarf seams where the slicer has them.", { seam_position: "back", seam_slope_type: "external" }),
  r("overhangs", "Common troubles", "Overhangs", "Slows down on steep overhangs.", { enable_overhang_speed: "1", overhang_3_4_speed: "15", overhang_4_4_speed: "10" }),
  r("bridging", "Common troubles", "Bridging", "Less flow and a slower bridge, thin bridges.", { bridge_flow: "0.85", bridge_speed: "*0.8", thick_bridges: "0" }),
];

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
  enable_support: "Supports on",
  support_type: "Support type",
  support_top_z_distance: "Support top gap (mm)",
  support_bottom_z_distance: "Support bottom gap (mm)",
  support_interface_top_layers: "Interface top layers",
  support_interface_spacing: "Interface spacing (mm)",
  support_interface_pattern: "Interface pattern",
  support_object_xy_distance: "Support side gap (mm)",
  spiral_mode: "Spiral vase",
  enable_prime_tower: "Prime tower",
  flush_into_infill: "Flush into infill",
  flush_into_support: "Flush into supports",
  flush_into_objects: "Flush into objects",
  reduce_crossing_wall: "Avoid crossing walls",
  reduce_infill_retraction: "No retraction over infill",
  elefant_foot_compensation: "Elephant's foot compensation (mm)",
  brim_type: "Brim",
  brim_width: "Brim width (mm)",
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

export async function loadRecipeSettings(): Promise<StoredRecord<RecipeSettings> | undefined> {
  const { records } = await api.listRecords<RecipeSettings>("setting").catch(() => ({ records: [] as StoredRecord<RecipeSettings>[] }));
  return records.find((x) => x.record.id === "recipes");
}

/** The starters (with your changes) and your own recipes, minus hidden ones. */
export function recipeList(s?: StoredRecord<RecipeSettings>): Recipe[] {
  const own = s?.record.recipes ?? [];
  const hidden = new Set(s?.record.hidden ?? []);
  const starters = STARTER_RECIPES.filter((x) => !hidden.has(x.id)).map((x) => own.find((o) => o.id === x.id) ?? x);
  return [...starters, ...own.filter((o) => !STARTER_RECIPES.some((x) => x.id === o.id))];
}

export const isStarter = (id: string) => STARTER_RECIPES.some((x) => x.id === id);
const shape = (x: Recipe) => JSON.stringify([x.name, x.group, x.about ?? "", Object.entries(x.values).sort(), Object.entries(x.tuned ?? {}).filter(([, v]) => Object.keys(v).length).sort()]);
/** A starter you changed (marking it In every slicer alone doesn't count). */
export const changedStarter = (rec: Recipe, s?: StoredRecord<RecipeSettings>) => {
  const own = s?.record.recipes?.find((o) => o.id === rec.id);
  const orig = STARTER_RECIPES.find((x) => x.id === rec.id);
  return !!own && !!orig && shape(own) !== shape(orig);
};
export const starterOf = (id: string) => STARTER_RECIPES.find((x) => x.id === id);

async function store(fn: (rec: RecipeSettings) => RecipeSettings): Promise<void> {
  const s = await loadRecipeSettings();
  const next = fn({ ...(s?.record ?? {}), id: "recipes" });
  await api.saveRecord("setting", next, s?.path, s?.version);
}

export const saveRecipe = (rec: Recipe) => store((s) => ({ ...s, recipes: [...(s.recipes ?? []).filter((o) => o.id !== rec.id), rec], hidden: (s.hidden ?? []).filter((h) => h !== rec.id) }));
/** Back to SpoolBook's own version of a starter (your per-printer tuning goes too). */
export const resetRecipe = (id: string) => store((s) => ({ ...s, recipes: (s.recipes ?? []).filter((o) => o.id !== id) }));
/** Deletes your recipe, or hides a starter. */
export const removeRecipe = (id: string) => store((s) => ({ ...s, recipes: (s.recipes ?? []).filter((o) => o.id !== id), hidden: isStarter(id) ? [...new Set([...(s.hidden ?? []), id])] : s.hidden }));
export const showStarters = () => store((s) => ({ ...s, hidden: [] }));

/** The recipe as it goes to one of your printers: its settings, then that printer's tuning. */
export const recipeFor = (rec: Recipe, companion?: string): RecipeIn => ({ id: rec.id, name: rec.name, values: { ...rec.values, ...(companion ? rec.tuned?.[companion] ?? {} : {}) } });

/** One slicer printer preset for one of your printers. */
export interface RecipeTarget {
  slicer: string;
  slicerName: string;
  account: string;
  printer: string;
  companion: StoredRecord<Companion>;
}

/** Every castable slicer × each of your printers it has a printer preset for. */
export async function recipeTargets(slicers: SlicerInfo[], companions: StoredRecord<Companion>[]): Promise<{ targets: RecipeTarget[]; missing: string[] }> {
  const targets: RecipeTarget[] = [];
  const missing: string[] = [];
  for (const s of slicers) {
    try {
      const [accounts, machines] = await Promise.all([api.slicerAccounts(s.id), api.slicerStandards(s.id, "machine")]);
      const account = accounts[0]?.folder;
      if (!account) {
        missing.push(`${s.name}: open it once so it makes its presets folder`);
        continue;
      }
      const names = machines.presets.map((p) => p.name);
      for (const c of companions) {
        const printer = guessPrinter(names, c.record);
        if (printer) targets.push({ slicer: s.id, slicerName: s.name, account, printer, companion: c });
      }
    } catch (e) {
      missing.push(`${s.name}: ${String(e).replace(/^Error: /, "")}`);
    }
  }
  return { targets, missing };
}

export const targetKey = (t: RecipeTarget) => `${t.slicer}|${t.printer}`;

/** What goes to one of your printers (by companion id): enchantments and recipes as presets. */
export type MakeInputs = (companion: string) => RecipeIn[];
/** Enchantments on their own, as presets. */
export const enchantmentInputs = (list: Enchantment[]): MakeInputs => (cid) => list.map((x) => recipeFor(x, cid));

/** Where each preset stands on each target, by target key then id. */
export async function recipeStates(make: MakeInputs, targets: RecipeTarget[]): Promise<Map<string, Map<string, RecipePresetRow>>> {
  const out = new Map<string, Map<string, RecipePresetRow>>();
  for (const t of targets) {
    const rows = await api.recipePresets(t.slicer, t.account, t.printer, make(t.companion.record.id)).catch(() => [] as RecipePresetRow[]);
    out.set(targetKey(t), new Map(rows.map((row) => [row.id, row])));
  }
  return out;
}

/** Casts the recipes to every target. Presets changed in a slicer are left alone. */
export async function castRecipes(make: MakeInputs, targets: RecipeTarget[]): Promise<{ cast: number; skipped: string[]; running: string[]; failed: string[] }> {
  let cast = 0;
  const skipped: string[] = [];
  const running = new Set<string>();
  const failed: string[] = [];
  for (const t of targets) {
    try {
      const ins = make(t.companion.record.id);
      if (!ins.length) continue;
      const done = await api.recipePresetsCast(t.slicer, t.account, t.printer, ins);
      cast += done.cast;
      skipped.push(...done.skipped.map((n) => `${n} (${t.slicerName})`));
      if (done.cast && done.running) running.add(t.slicerName);
    } catch (e) {
      failed.push(`${t.slicerName}, ${t.printer}: ${String(e).replace(/^Error: /, "")}`);
    }
  }
  return { cast, skipped, running: [...running], failed };
}

// ---- the Enchantments lab: recipes = a base plus enchantments -------------

export const comboList = (s?: StoredRecord<RecipeSettings>): RecipeCombo[] => s?.record.combos ?? [];
export const saveCombo = (c: RecipeCombo) => store((s) => ({ ...s, combos: [...(s.combos ?? []).filter((o) => o.id !== c.id), c] }));
export const removeCombo = (id: string) => store((s) => ({ ...s, combos: (s.combos ?? []).filter((o) => o.id !== id) }));
export const comboKey = (id: string) => `combo:${id}`;
export const layerName = (l?: number) => (l ? `${l.toFixed(2)} mm` : "Each printer's default");

/** The enchantments of a recipe, in order (ones since deleted are skipped). */
export const comboEnchantments = (c: RecipeCombo, all: Enchantment[]) => c.enchantments.map((id) => all.find((x) => x.id === id)).filter((x): x is Enchantment => !!x);

/** One enchantment's settings for a material and a printer: its own, then the material's adjustment, then the printer's tuning. */
export const enchantValues = (e: Enchantment, material?: string, companion?: string): Record<string, string> => ({
  ...e.values,
  ...(material ? e.materials?.[material] ?? {} : {}),
  ...(companion ? e.tuned?.[companion] ?? {} : {}),
});

/** A recipe as it goes to one of your printers: the enchantments merged in order, a later one winning. */
export function comboFor(c: RecipeCombo, all: Enchantment[], companion?: string): RecipeIn {
  const values: Record<string, string> = {};
  for (const e of comboEnchantments(c, all)) Object.assign(values, enchantValues(e, c.material, companion));
  return { id: comboKey(c.id), name: c.name, values, ...(c.layer ? { layer: c.layer } : {}) };
}

export const comboInputs = (combos: RecipeCombo[], all: Enchantment[]): MakeInputs => (cid) => combos.map((c) => comboFor(c, all, cid));
export const bothInputs = (a: MakeInputs, b: MakeInputs): MakeInputs => (cid) => [...a(cid), ...b(cid)];

export interface Clash {
  /** warn: it works, know this; block: it can't be built. */
  level: "warn" | "block";
  text: string;
}

const on = (v?: string) => v !== undefined && v !== "0" && v !== "" && v.toLowerCase() !== "false";

/**
 * What to know before building a recipe: two enchantments setting the same
 * thing (the later one wins), ones that cancel out (blocked), a layer height
 * over the base, and hardware an enchantment needs.
 */
/**
 * Settings that only work together. Checked over the enchantments you pick
 * (here and in the Enchantments lab); when SpoolBook opens a project it also
 * checks the base process and sets the partner setting, saying so.
 */
export const RULES: { id: string; check: (v: Record<string, string>) => string | null }[] = [
  {
    id: "precise-wall-order",
    check: (v) =>
      on(v.precise_outer_wall) && v.wall_sequence && v.wall_sequence !== "inner wall/outer wall"
        ? `Precise outer wall only works when inner walls print first, and wall order is set to ${v.wall_sequence}. SpoolBook sets inner/outer when it opens the project; change one of them to choose otherwise.`
        : null,
  },
  {
    id: "arachne-only",
    check: (v) => {
      const keys = ["min_bead_width", "min_feature_size", "wall_transition_angle", "wall_transition_filter_deviation", "wall_transition_length", "wall_distribution_count", "initial_layer_min_bead_width"].filter((k) => v[k] !== undefined);
      return v.wall_generator === "classic" && keys.length ? `${keys.map((k) => labelOf(k).toLowerCase()).join(", ")} only change Arachne walls, and the wall generator is set to classic, so they do nothing.` : null;
    },
  },
  {
    id: "ironing-top-layers",
    check: (v) => (v.ironing_type && v.ironing_type !== "no ironing" && v.top_shell_layers !== undefined && Number(v.top_shell_layers) === 0 ? "Ironing smooths top surfaces, but top layers are set to 0, so there's nothing to iron." : null),
  },
];

export function clashes(list: Enchantment[], opts: { layer?: number; material?: string; companions?: StoredRecord<Companion>[] } = {}): Clash[] {
  const out: Clash[] = [];
  const vals = list.map((e) => enchantValues(e, opts.material));
  // The same setting from two enchantments: one line per group of enchantments, naming the settings.
  const keys = new Set(vals.flatMap((v) => Object.keys(v)));
  const overlap = new Map<string, { names: string[]; winner: string; settings: string[] }>();
  for (const k of keys) {
    const who = list.map((e, i) => ({ e, v: vals[i][k] })).filter((x) => x.v !== undefined);
    if (who.length < 2 || new Set(who.map((x) => x.v)).size < 2) continue;
    const names = who.map((x) => x.e.name);
    const id = names.join("|");
    const o = overlap.get(id) ?? { names, winner: names[names.length - 1], settings: [] };
    o.settings.push(labelOf(k).replace(/ \(.*\)$/, "").toLowerCase());
    overlap.set(id, o);
  }
  const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
  for (const o of overlap.values()) {
    out.push({ level: "warn", text: `${and(o.names)} both set ${and(o.settings)}. ${o.winner} wins, because it comes later. Move it up or down to change that.` });
  }
  // Ones that cancel out.
  const vase = list.find((_, i) => on(vals[i].spiral_mode));
  if (vase) {
    list.forEach((e, i) => {
      if (e === vase) return;
      const v = vals[i];
      const why = on(v.enable_support) ? "supports" : v.ironing_type && v.ironing_type !== "no ironing" ? "ironing" : Number(v.wall_loops) > 1 ? "more than one wall" : Number(v.top_shell_layers) > 0 ? "top layers" : Number.parseFloat(v.sparse_infill_density ?? "0") > 0 ? "infill" : "";
      if (why) out.push({ level: "block", text: `${vase.name} prints one spiral wall, so it can't go with ${e.name} (${why}).` });
    });
  }
  // Settings that need each other (the slicer quietly ignores one otherwise).
  const all = Object.assign({}, ...vals) as Record<string, string>;
  for (const rule of RULES) {
    const t = rule.check(all);
    if (t) out.push({ level: "warn", text: t });
  }
  const purges = list.filter((e) => e.group === "Multicolor purge");
  if (purges.length > 1) out.push({ level: "block", text: `Pick one purge level: ${purges.map((e) => e.name).join(" and ")} cancel each other out.` });
  // A layer height over the base.
  list.forEach((e, i) => {
    const l = Number(vals[i].layer_height);
    if (opts.layer && l && Math.abs(l - opts.layer) > 0.001) out.push({ level: "warn", text: `${e.name} sets the layer height to ${l} mm, over the ${opts.layer} mm base.` });
  });
  // Hardware: an interface in another filament needs a second slot or head.
  const second = list.find((_, i) => vals[i].support_top_z_distance === "0" && on(vals[i].enable_support));
  if (second && opts.companions?.length) {
    const one = opts.companions.filter((c) => feedSlots(c.record).length < 2).map((c) => c.record.nickname);
    if (one.length) out.push({ level: "warn", text: `${second.name} prints the support interface in a second filament. ${one.join(", ")} ${one.length === 1 ? "has" : "have"} one slot, so there it prints with the main filament.` });
  }
  return out;
}
