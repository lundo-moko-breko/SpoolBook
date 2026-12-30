// Process recipes (Presets redesign, step 2): a goal plus a few process
// settings, kept in the library (settings/recipes.json) and cast to every
// slicer as "SB · <recipe> @<printer>", built on that printer's own default
// process. Settings use Orca-family process keys; "*0.7" scales the
// printer's own value, so one recipe fits fast and slow printers alike.
import { api } from "./api";
import { guessPrinter } from "./printerPreset";
import { enchantValues, groupName, labelOf, LAYERS, MATERIALS, RECIPE_GROUPS, recipeListOf, SETTING_LABELS, STARTER_RECIPES } from "./recipes.pure";
import { feedSlots } from "./spools";
import type { Companion, Enchantment, Recipe, RecipeCombo, RecipeIn, RecipePresetRow, RecipeSettings, SlicerInfo, StoredRecord } from "./types";

export { enchantValues, groupName, labelOf, LAYERS, MATERIALS, RECIPE_GROUPS, SETTING_LABELS, STARTER_RECIPES };

/** Your recipe settings, and what plug-ins share. */
export type LoadedRecipes = Partial<StoredRecord<RecipeSettings>> & { shared: Recipe[] };

export async function loadRecipeSettings(): Promise<LoadedRecipes> {
  const { records } = await api.listRecords<RecipeSettings>("setting").catch(() => ({ records: [] as StoredRecord<RecipeSettings>[] }));
  // One record for each computer that runs plug-ins (app/src-tauri/src/plugins.rs).
  const shared = new Map(records.filter((x) => String(x.record.id).startsWith("shared-enchantments-")).flatMap((x) => x.record.recipes ?? []).map((x) => [x.id, x]));
  return { ...records.find((x) => x.record.id === "recipes"), shared: [...shared.values()] };
}

export const recipeList = (s?: LoadedRecipes): Recipe[] => recipeListOf(s?.record, s?.shared ?? []);

export const isStarter = (id: string) => STARTER_RECIPES.some((x) => x.id === id);
const shape = (x: Recipe) => JSON.stringify([x.name, x.group, x.about ?? "", Object.entries(x.values).sort(), Object.entries(x.tuned ?? {}).filter(([, v]) => Object.keys(v).length).sort()]);
/** A starter you changed (marking it In every slicer alone doesn't count). */
export const changedStarter = (rec: Recipe, s?: LoadedRecipes) => {
  const own = s?.record?.recipes?.find((o) => o.id === rec.id);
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
/** Deletes your recipe, or hides a starter or shared one. */
export const removeRecipe = (id: string, shared = false) => store((s) => ({ ...s, recipes: (s.recipes ?? []).filter((o) => o.id !== id), hidden: shared || isStarter(id) ? [...new Set([...(s.hidden ?? []), id])] : s.hidden }));
export const showStarters = () => store((s) => ({ ...s, hidden: [] }));

/** The recipe as it goes to one of your printers: its settings, slicer override, then that printer's tuning. */
export const recipeFor = (rec: Recipe, companion?: string, slicer?: string): RecipeIn => ({ id: rec.id, name: rec.name, values: enchantValues(rec, undefined, companion, slicer) });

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

/** What goes to one of your printers (by companion id and slicer id): enchantments and recipes as presets. */
export type MakeInputs = (companion: string, slicer?: string) => RecipeIn[];
/** Enchantments on their own, as presets. */
export const enchantmentInputs = (list: Enchantment[]): MakeInputs => (cid, slicer) => list.map((x) => recipeFor(x, cid, slicer));

/** Where each preset stands on each target, by target key then id. */
export async function recipeStates(make: MakeInputs, targets: RecipeTarget[]): Promise<Map<string, Map<string, RecipePresetRow>>> {
  const out = new Map<string, Map<string, RecipePresetRow>>();
  for (const t of targets) {
    const rows = await api.recipePresets(t.slicer, t.account, t.printer, make(t.companion.record.id, t.slicer)).catch(() => [] as RecipePresetRow[]);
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
      const ins = make(t.companion.record.id, t.slicer);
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

export const comboList = (s?: LoadedRecipes): RecipeCombo[] => s?.record?.combos ?? [];
export const saveCombo = (c: RecipeCombo) => store((s) => ({ ...s, combos: [...(s.combos ?? []).filter((o) => o.id !== c.id), c] }));
export const removeCombo = (id: string) => store((s) => ({ ...s, combos: (s.combos ?? []).filter((o) => o.id !== id) }));
export const comboKey = (id: string) => `combo:${id}`;
export const layerName = (l?: number) => (l ? `${l.toFixed(2)} mm` : "Each printer's default");

/** The enchantments of a recipe, in order (ones since deleted are skipped). */
export const comboEnchantments = (c: RecipeCombo, all: Enchantment[]) => c.enchantments.map((id) => all.find((x) => x.id === id)).filter((x): x is Enchantment => !!x);

/** A recipe as it goes to one of your printers: the enchantments merged in order, a later one winning. */
export function comboFor(c: RecipeCombo, all: Enchantment[], companion?: string, slicer?: string): RecipeIn {
  const values: Record<string, string> = {};
  for (const e of comboEnchantments(c, all)) Object.assign(values, enchantValues(e, c.material, companion, slicer));
  return { id: comboKey(c.id), name: c.name, values, ...(c.layer ? { layer: c.layer } : {}) };
}

export const comboInputs = (combos: RecipeCombo[], all: Enchantment[]): MakeInputs => (cid, slicer) => combos.map((c) => comboFor(c, all, cid, slicer));
export const bothInputs = (a: MakeInputs, b: MakeInputs): MakeInputs => (cid, slicer) => [...a(cid, slicer), ...b(cid, slicer)];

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
