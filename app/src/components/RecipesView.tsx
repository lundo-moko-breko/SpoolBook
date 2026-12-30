import { useEffect, useMemo, useState } from "react";
import { useWorkshop } from "../workshop";
import EnchantLab from "./EnchantLab";
import ShareEnchantments from "./ShareEnchantments";
import {
  bothInputs,
  castRecipes,
  comboEnchantments,
  comboInputs,
  comboKey,
  comboList,
  enchantmentInputs,
  groupName,
  layerName,
  removeCombo,
  saveCombo,
  changedStarter,
  isStarter,
  labelOf,
  loadRecipeSettings,
  recipeList,
  recipeStates,
  recipeTargets,
  RECIPE_GROUPS,
  removeRecipe,
  resetRecipe,
  saveRecipe,
  SETTING_LABELS,
  showStarters,
  starterOf,
  targetKey,
  type LoadedRecipes,
  type RecipeTarget,
} from "../recipes";
import type { Recipe, RecipeCombo, RecipePresetRow, SlicerInfo } from "../types";

const SHORT: Record<RecipePresetRow["state"], string> = { new: "Not cast", current: "Up to date", outdated: "Needs update", edited: "Changed in slicer", foreign: "Name taken", none: "No base" };
const errText = (e: unknown) => String(e).replace(/^Error: /, "");
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Process recipes: a goal plus a few settings, in the library. Starters can be
 * changed (and reset), your own added, each tuned per printer, and the ones
 * marked "In every slicer" cast to all slicers as "SB ·" process presets.
 */
export default function RecipesView(props: { slicers: SlicerInfo[] }) {
  const ws = useWorkshop();
  const [settings, setSettings] = useState<LoadedRecipes | undefined>();
  const [editing, setEditing] = useState<Recipe | null>(null);
  const [lab, setLab] = useState<{ combo: RecipeCombo; isNew: boolean } | null>(null);
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [targets, setTargets] = useState<RecipeTarget[] | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [states, setStates] = useState<Map<string, Map<string, RecipePresetRow>> | null>(null);

  const reload = () => loadRecipeSettings().then(setSettings).catch((e) => setError(errText(e)));
  useEffect(() => {
    reload();
  }, []);
  const list = useMemo(() => recipeList(settings), [settings]);
  const combos = useMemo(() => comboList(settings), [settings]);
  const everywhere = list.filter((x) => x.cast);
  const combosEverywhere = combos.filter((x) => x.cast);
  const allInputs = bothInputs(comboInputs(combos, list), enchantmentInputs(list));
  const castCount = everywhere.length + combosEverywhere.length;
  const hidden = settings?.record?.hidden?.length ?? 0;

  const findTargets = async () => {
    const t = await recipeTargets(props.slicers, ws.companions);
    setTargets(t.targets);
    setMissing(t.missing);
    return t.targets;
  };
  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      const t = targets ?? (await findTargets());
      setStates(await recipeStates(allInputs, t));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const castAll = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const t = targets ?? (await findTargets());
      if (!t.length) throw new Error("None of your printers has a printer preset in a slicer with Cast turned on.");
      const done = await castRecipes(bothInputs(comboInputs(combosEverywhere, list), enchantmentInputs(everywhere)), t);
      const bits = [`Cast ${done.cast} preset${done.cast === 1 ? "" : "s"} to ${new Set(t.map((x) => x.slicerName)).size} slicer${new Set(t.map((x) => x.slicerName)).size === 1 ? "" : "s"}${done.cast ? "" : " (all up to date)"}.`];
      if (done.running.length) bits.push(`Restart ${done.running.join(" and ")} to see them: slicers read presets when they start.`);
      if (done.skipped.length) bits.push(`Left alone: ${done.skipped.slice(0, 6).join(", ")}${done.skipped.length > 6 ? ` and ${done.skipped.length - 6} more` : ""}.`);
      if (done.failed.length) bits.push(`Couldn't cast: ${done.failed.join("; ")}.`);
      setNotice(bits.join(" "));
      setStates(await recipeStates(allInputs, t));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const act = async (f: () => Promise<void>) => {
    setError(null);
    try {
      await f();
      await reload();
    } catch (e) {
      setError(errText(e));
    }
  };

  /** "Up to date on 3 of 4" for a recipe, once checked. */
  const summary = (id: string): string | null => {
    if (!states || !targets?.length) return null;
    const rows = targets.map((t) => states.get(targetKey(t))?.get(id)).filter((x): x is RecipePresetRow => !!x);
    const ok = rows.filter((x) => x.state === "current").length;
    if (!ok) return "Not in any slicer";
    return ok === targets.length ? "Up to date everywhere" : `Up to date on ${ok} of ${targets.length}`;
  };

  if (lab)
    return (
      <EnchantLab
        combo={lab.combo}
        isNew={lab.isNew}
        all={list}
        getTargets={async () => targets ?? (await findTargets())}
        onClose={() => setLab(null)}
        onSave={async (c) => {
          await saveCombo(c);
          await reload();
          setLab(null);
        }}
        onRemove={async (id) => {
          await act(() => removeCombo(id));
          setLab(null);
        }}
      />
    );

  if (editing)
    return (
      <RecipeEditor
        recipe={editing}
        settings={settings}
        targets={targets}
        states={states}
        onClose={() => setEditing(null)}
        onSave={async (rec) => {
          await act(() => saveRecipe(rec));
          setEditing(null);
        }}
        onReset={async (id) => {
          await act(() => resetRecipe(id));
          setEditing(null);
        }}
        onRemove={async (id) => {
          await act(() => removeRecipe(id, settings?.shared.some((x) => x.id === id)));
          setEditing(null);
        }}
        onDuplicate={(rec) => setEditing({ ...rec, from: undefined, id: `my-${slug(rec.name)}-${Date.now().toString(36)}`, name: `${rec.name} (mine)`, group: "My recipes", mine: true, cast: false })}
      />
    );

  return (
    <div className="recipes">
      {sharing && <ShareEnchantments list={list.filter((x) => x.mine || changedStarter(x, settings))} onClose={() => setSharing(false)} />}
      <div className="notice" style={{ marginTop: 0 }}>
        An <b>enchantment</b> is a goal plus a few process settings, like Good ironing or Easy support removal. A <b>recipe</b> is a base (a layer height) plus enchantments, named. Both build on each printer's own process, so one fits every printer: a value like <code>*0.7</code> means 70% of that printer's own speed. Mark one <b>In every slicer</b> and <b>Cast to all slicers</b> puts it in each slicer as "SB · <i>name</i> @<i>printer</i>". Or leave it in the library and pick it on the Print tab for one project.
      </div>
      {error && <div className="notice error">{error}</div>}
      {notice && <div className="notice">{notice}</div>}
      <div className="actions" style={{ marginBottom: 10, flexWrap: "wrap" }}>
        <button className="btn primary" onClick={() => setLab({ combo: { id: `r-${Date.now().toString(36)}`, name: "", layer: 0.2, enchantments: [] }, isNew: true })}>
          + New recipe
        </button>
        <button className="btn" onClick={() => setEditing({ id: `my-${Date.now().toString(36)}`, name: "", group: "My recipes", values: {}, mine: true })}>
          + New enchantment
        </button>
        <button className="btn" disabled={busy || !props.slicers.length || !castCount} title={!castCount ? "Mark a recipe or enchantment In every slicer first" : ""} onClick={castAll}>
          {busy ? "Working…" : `Cast to all slicers (${castCount})`}
        </button>
        <button className="btn" disabled={busy || !props.slicers.length} onClick={check}>
          Check where they are
        </button>
        <button className="btn" onClick={() => setSharing(true)}>Share…</button>
        {hidden > 0 && (
          <button className="btn small" onClick={() => act(showStarters)}>
            Show {hidden} hidden enchantment{hidden === 1 ? "" : "s"}
          </button>
        )}
      </div>
      {!props.slicers.length && <div className="small muted" style={{ marginBottom: 10 }}>Turn on Cast to slicer for a slicer (Device Settings › Slicers) to cast.</div>}
      {targets && (
        <div className="small muted" style={{ marginBottom: 10 }}>
          {targets.length ? `Casts to ${targets.map((t) => `${t.printer} in ${t.slicerName}`).join(", ")}.` : "None of your printers has a printer preset in a slicer with Cast turned on."}
          {missing.length > 0 && ` Skipped: ${missing.join("; ")}.`}
        </div>
      )}
      <section className="recipes-group">
        <h3>My recipes</h3>
        {!combos.length && <div className="small muted">None yet. <b>+ New recipe</b> opens the lab: a base layer height, then enchantments on top.</div>}
        <div className="recipe-cards">
          {combos.map((c) => {
            const where = summary(comboKey(c.id));
            const ench = comboEnchantments(c, list);
            return (
              <div key={c.id} className={`recipe-card combo ${c.cast ? "on" : ""}`}>
                <button className="recipe-open" onClick={() => setLab({ combo: c, isNew: false })}>
                  <b>{c.name}</b>
                  <span className="small muted">{layerName(c.layer)}{c.material ? ` · for ${c.material}` : ""}</span>
                  <span className="combo-chips">{ench.length ? ench.map((e) => <span key={e.id} className="tag">{e.name}</span>) : <span className="small muted">Base only</span>}</span>
                  {where && <span className={`small ${where.startsWith("Up to date everywhere") ? "good" : "muted"}`}>{where}</span>}
                </button>
                <label className="check small">
                  <input type="checkbox" checked={!!c.cast} onChange={(e) => act(() => saveCombo({ ...c, cast: e.target.checked }))} />
                  <span>In every slicer</span>
                </label>
              </div>
            );
          })}
        </div>
      </section>
      <h2 className="lab-section">Enchantments</h2>
      {RECIPE_GROUPS.map((g) => {
        const items = list.filter((x) => (x.group || "My recipes") === g);
        if (!items.length) return null;
        return (
          <section key={g} className="recipes-group">
            <h3>{groupName(g)}</h3>
            <div className="recipe-cards">
              {items.map((rec) => {
                const n = Object.keys(rec.values).length;
                const tunedFor = Object.keys(rec.tuned ?? {}).filter((k) => Object.keys(rec.tuned?.[k] ?? {}).length).length;
                const where = summary(rec.id);
                return (
                  <div key={rec.id} className={`recipe-card ${rec.cast ? "on" : ""}`}>
                    <button className="recipe-open" onClick={() => setEditing(rec)}>
                      <b>{rec.name || "Untitled"}</b>
                      <span className="small muted">{rec.about}</span>
                      <span className="small">
                        {n} setting{n === 1 ? "" : "s"}
                        {tunedFor > 0 && ` · tuned for ${tunedFor} printer${tunedFor === 1 ? "" : "s"}`}
                        {changedStarter(rec, settings) && " · changed"}
                        {rec.mine && " · yours"}
                        {rec.from && ` · from ${rec.from}`}
                      </span>
                      {where && <span className={`small ${where.startsWith("Up to date everywhere") ? "good" : "muted"}`}>{where}</span>}
                    </button>
                    <label className="check small">
                      <input type="checkbox" checked={!!rec.cast} onChange={(e) => act(() => saveRecipe({ ...rec, cast: e.target.checked }))} />
                      <span>In every slicer</span>
                    </label>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

type Row = { key: string; value: string };
const toRows = (v: Record<string, string> = {}): Row[] => Object.entries(v).map(([key, value]) => ({ key, value }));
const fromRows = (rows: Row[]): Record<string, string> => Object.fromEntries(rows.filter((r) => r.key.trim() && r.value.trim()).map((r) => [r.key.trim(), r.value.trim()]));

function RecipeEditor(props: {
  recipe: Recipe;
  settings?: LoadedRecipes;
  targets: RecipeTarget[] | null;
  states: Map<string, Map<string, RecipePresetRow>> | null;
  onClose: () => void;
  onSave: (r: Recipe) => Promise<void>;
  onReset: (id: string) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onDuplicate: (r: Recipe) => void;
}) {
  const ws = useWorkshop();
  const { recipe } = props;
  const [name, setName] = useState(recipe.name);
  const [group, setGroup] = useState(recipe.group || "My recipes");
  const [about, setAbout] = useState(recipe.about ?? "");
  const [cast, setCast] = useState(!!recipe.cast);
  /** "" is the recipe itself; otherwise a companion id. */
  const [layer, setLayer] = useState("");
  const [rows, setRows] = useState<Record<string, Row[]>>(() => ({ "": toRows(recipe.values), ...Object.fromEntries(Object.entries(recipe.tuned ?? {}).map(([k, v]) => [k, toRows(v)])) }));
  const cur = rows[layer] ?? [];
  const setCur = (next: Row[]) => setRows({ ...rows, [layer]: next });
  const own = fromRows(rows[""] ?? []);
  const starter = isStarter(recipe.id);
  const shared = !!props.settings?.shared.some((x) => x.id === recipe.id);
  const changed = changedStarter(recipe, props.settings) || (shared && !!props.settings?.record?.recipes?.some((x) => x.id === recipe.id));
  const saved = !!props.settings?.record?.recipes?.some((x) => x.id === recipe.id) || starter || shared;

  const build = (): Recipe => {
    const tuned = Object.fromEntries(Object.entries(rows).filter(([k]) => k).map(([k, v]) => [k, fromRows(v)]).filter(([, v]) => Object.keys(v).length));
    return { id: recipe.id, name: name.trim() || "Untitled enchantment", group, about: about.trim() || undefined, values: own, ...(recipe.materials ? { materials: recipe.materials } : {}), ...(recipe.slicers ? { slicers: recipe.slicers } : {}), ...(recipe.from ? { from: recipe.from } : {}), ...(Object.keys(tuned).length ? { tuned } : {}), ...(recipe.mine ? { mine: true } : {}), ...(cast ? { cast: true } : {}) };
  };
  const companions = ws.companions;
  const original = starterOf(recipe.id);
  const placed = (props.targets ?? []).map((t) => ({ t, row: props.states?.get(targetKey(t))?.get(recipe.id) })).filter((x) => x.row);

  return (
    <div className="recipe-editor">
      <div className="actions" style={{ marginBottom: 10 }}>
        <button className="btn small" onClick={props.onClose}>
          ← Enchantments
        </button>
      </div>
      <div className="recipe-head">
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Easy support removal" />
        </label>
        <label className="field">
          Group
          <select value={group} onChange={(e) => setGroup(e.target.value)}>
            {RECIPE_GROUPS.map((g) => (
              <option key={g} value={g}>{groupName(g)}</option>
            ))}
          </select>
        </label>
        <label className="field" style={{ gridColumn: "1 / -1" }}>
          What it's for
          <textarea rows={2} value={about} onChange={(e) => setAbout(e.target.value)} />
        </label>
      </div>

      <h3>Settings</h3>
      <div className="seg" role="tablist" style={{ marginBottom: 8, display: "flex", flexWrap: "wrap", width: "fit-content" }}>
        <button role="tab" aria-selected={layer === ""} className={layer === "" ? "on" : ""} onClick={() => setLayer("")}>
          Every printer
        </button>
        {companions.map((c) => {
          const n = fromRows(rows[c.record.id] ?? []);
          return (
            <button key={c.record.id} role="tab" aria-selected={layer === c.record.id} className={layer === c.record.id ? "on" : ""} onClick={() => setLayer(c.record.id)}>
              {c.record.nickname}
              {Object.keys(n).length > 0 && ` (${Object.keys(n).length})`}
            </button>
          );
        })}
      </div>
      <div className="small muted" style={{ marginBottom: 6 }}>
        {layer
          ? `Changes for ${companions.find((c) => c.record.id === layer)?.record.nickname ?? "this printer"} only, over the enchantment's own settings.`
          : <>Process settings by their slicer name. <code>*0.7</code> takes 70% of the printer's own value. Settings a slicer doesn't have are noted when you check.</>}
      </div>
      <datalist id="recipe-keys">
        {Object.keys(SETTING_LABELS).map((k) => (
          <option key={k} value={k}>
            {SETTING_LABELS[k]}
          </option>
        ))}
      </datalist>
      <table className="recipe-settings">
        <tbody>
          {layer &&
            Object.entries(own)
              .filter(([k]) => !cur.some((r) => r.key === k))
              .map(([k, v]) => (
                <tr key={`inh-${k}`} className="inherited">
                  <td>
                    {labelOf(k)} <span className="small muted mono">{k}</span>
                  </td>
                  <td className="mono">{v}</td>
                  <td>
                    <button className="btn small" onClick={() => setCur([...cur, { key: k, value: v }])}>
                      Change here
                    </button>
                  </td>
                </tr>
              ))}
          {cur.map((r, i) => (
            <tr key={i}>
              <td>
                <input list="recipe-keys" value={r.key} placeholder="setting, e.g. wall_loops" onChange={(e) => setCur(cur.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} />
                {r.key && SETTING_LABELS[r.key.trim()] && <span className="small muted"> {SETTING_LABELS[r.key.trim()]}</span>}
              </td>
              <td>
                <input className="mono" value={r.value} placeholder={layer ? own[r.key] ?? "" : "value"} onChange={(e) => setCur(cur.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
              </td>
              <td>
                <button className="btn small" aria-label="Remove" onClick={() => setCur(cur.filter((_, j) => j !== i))}>
                  ×
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="actions" style={{ margin: "6px 0 12px" }}>
        <button className="btn small" onClick={() => setCur([...cur, { key: "", value: "" }])}>
          + Add setting
        </button>
        {original && !layer && changed && <span className="small muted">SpoolBook's version: {Object.entries(original.values).map(([k, v]) => `${k} ${v}`).join(", ")}</span>}
      </div>

      <label className="check" style={{ display: "flex", marginBottom: 6 }}>
        <input type="checkbox" checked={cast} onChange={(e) => setCast(e.target.checked)} />
        <span>In every slicer: Cast to all slicers keeps it there for each of your printers</span>
      </label>
      <div className="small muted" style={{ marginBottom: 12 }}>Or leave it off and send it with a project when you need it: pick it on the Print tab for one project.</div>

      {placed.length > 0 && (
        <>
          <h3>In your slicers</h3>
          <table className="kv-table recipe-where">
            <tbody>
              {placed.map(({ t, row }) => (
                <tr key={targetKey(t)}>
                  <td>
                    {t.printer} <span className="small muted">in {t.slicerName}</span>
                  </td>
                  <td>
                    <b className={row!.state === "current" ? "good" : row!.state === "new" ? "" : "warn"}>{SHORT[row!.state]}</b>
                    {row!.base && <span className="small muted"> · on {row!.base}</span>}
                    {row!.unknown_keys.length > 0 && <div className="small muted">Not in this slicer's base (may not apply): {row!.unknown_keys.join(", ")}</div>}
                    {row!.left_out.length > 0 && <div className="small muted">Left out (no value to scale): {row!.left_out.join(", ")}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <div className="actions" style={{ marginTop: 12, flexWrap: "wrap" }}>
        <button className="btn primary" onClick={() => props.onSave(build())}>
          Save recipe
        </button>
        <button className="btn" onClick={props.onClose}>
          Cancel
        </button>
        {saved && (
          <button className="btn" onClick={() => props.onDuplicate(build())}>
            Duplicate
          </button>
        )}
        {(starter || shared) && changed && (
          <button className="btn" onClick={() => props.onReset(recipe.id)}>
            {shared ? "Undo my changes" : "Reset to SpoolBook's version"}
          </button>
        )}
        {saved && (
          <button className="btn danger" onClick={() => props.onRemove(recipe.id)}>
            {starter || shared ? "Hide" : "Delete"}
          </button>
        )}
      </div>
      <div className="small muted" style={{ marginTop: 8 }}>Presets already cast stay in the slicers until you remove them there.</div>
    </div>
  );
}
