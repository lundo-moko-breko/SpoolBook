import { useEffect, useMemo, useState } from "react";
import { useWorkshop } from "../workshop";
import {
  castRecipes,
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
  type RecipeTarget,
} from "../recipes";
import type { Recipe, RecipePresetRow, RecipeSettings, SlicerInfo, StoredRecord } from "../types";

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
  const [settings, setSettings] = useState<StoredRecord<RecipeSettings> | undefined>();
  const [editing, setEditing] = useState<Recipe | null>(null);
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
  const everywhere = list.filter((x) => x.cast);
  const hidden = settings?.record.hidden?.length ?? 0;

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
      setStates(await recipeStates(list, t));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const castAll = async (which: Recipe[]) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const t = targets ?? (await findTargets());
      if (!t.length) throw new Error("None of your printers has a printer preset in a slicer with Cast turned on.");
      const done = await castRecipes(which, t);
      const bits = [`Cast ${done.cast} preset${done.cast === 1 ? "" : "s"} to ${new Set(t.map((x) => x.slicerName)).size} slicer${new Set(t.map((x) => x.slicerName)).size === 1 ? "" : "s"}${done.cast ? "" : " (all up to date)"}.`];
      if (done.running.length) bits.push(`Restart ${done.running.join(" and ")} to see them: slicers read presets when they start.`);
      if (done.skipped.length) bits.push(`Left alone: ${done.skipped.slice(0, 6).join(", ")}${done.skipped.length > 6 ? ` and ${done.skipped.length - 6} more` : ""}.`);
      if (done.failed.length) bits.push(`Couldn't cast: ${done.failed.join("; ")}.`);
      setNotice(bits.join(" "));
      setStates(await recipeStates(list, t));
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
          await act(() => removeRecipe(id));
          setEditing(null);
        }}
        onDuplicate={(rec) => setEditing({ ...rec, id: `my-${slug(rec.name)}-${Date.now().toString(36)}`, name: `${rec.name} (mine)`, group: "My recipes", mine: true, cast: false })}
      />
    );

  return (
    <div className="recipes">
      <div className="notice" style={{ marginTop: 0 }}>
        A recipe is a goal plus a few process settings. It builds on each printer's own default process, so one recipe fits every printer: a value like <code>*0.7</code> means 70% of that printer's own speed. Mark a recipe <b>In every slicer</b> and <b>Cast to all slicers</b> puts it in each slicer as "SB · <i>recipe</i> @<i>printer</i>". Or leave it in the library and send it with one project: a model's print setup can carry the recipes it needs.
      </div>
      {error && <div className="notice error">{error}</div>}
      {notice && <div className="notice">{notice}</div>}
      <div className="actions" style={{ marginBottom: 10, flexWrap: "wrap" }}>
        <button className="btn primary" onClick={() => setEditing({ id: `my-${Date.now().toString(36)}`, name: "", group: "My recipes", values: {}, mine: true })}>
          + New recipe
        </button>
        <button className="btn" disabled={busy || !props.slicers.length || !everywhere.length} title={!everywhere.length ? "Mark a recipe In every slicer first" : ""} onClick={() => castAll(everywhere)}>
          {busy ? "Working…" : `Cast to all slicers (${everywhere.length})`}
        </button>
        <button className="btn" disabled={busy || !props.slicers.length} onClick={check}>
          Check where they are
        </button>
        {hidden > 0 && (
          <button className="btn small" onClick={() => act(showStarters)}>
            Show {hidden} hidden starter{hidden === 1 ? "" : "s"}
          </button>
        )}
      </div>
      {!props.slicers.length && <div className="small muted" style={{ marginBottom: 10 }}>Turn on Cast to slicer for a slicer (Check slicers, Slicers and bring in) to cast recipes.</div>}
      {targets && (
        <div className="small muted" style={{ marginBottom: 10 }}>
          {targets.length ? `Casts to ${targets.map((t) => `${t.printer} in ${t.slicerName}`).join(", ")}.` : "None of your printers has a printer preset in a slicer with Cast turned on."}
          {missing.length > 0 && ` Skipped: ${missing.join("; ")}.`}
        </div>
      )}
      {RECIPE_GROUPS.map((g) => {
        const items = list.filter((x) => (x.group || "My recipes") === g);
        if (!items.length) return null;
        return (
          <section key={g} className="recipes-group">
            <h3>{g}</h3>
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
  settings?: StoredRecord<RecipeSettings>;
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
  const changed = changedStarter(recipe, props.settings);
  const saved = !!props.settings?.record.recipes?.some((x) => x.id === recipe.id) || starter;

  const build = (): Recipe => {
    const tuned = Object.fromEntries(Object.entries(rows).filter(([k]) => k).map(([k, v]) => [k, fromRows(v)]).filter(([, v]) => Object.keys(v).length));
    return { id: recipe.id, name: name.trim() || "Untitled recipe", group, about: about.trim() || undefined, values: own, ...(Object.keys(tuned).length ? { tuned } : {}), ...(recipe.mine ? { mine: true } : {}), ...(cast ? { cast: true } : {}) };
  };
  const companions = ws.companions;
  const original = starterOf(recipe.id);
  const placed = (props.targets ?? []).map((t) => ({ t, row: props.states?.get(targetKey(t))?.get(recipe.id) })).filter((x) => x.row);

  return (
    <div className="recipe-editor">
      <div className="actions" style={{ marginBottom: 10 }}>
        <button className="btn small" onClick={props.onClose}>
          ← Recipes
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
              <option key={g}>{g}</option>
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
          ? `Changes for ${companions.find((c) => c.record.id === layer)?.record.nickname ?? "this printer"} only, over the recipe's own settings.`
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
      <div className="small muted" style={{ marginBottom: 12 }}>Or leave it off and send it with a project when you need it: a model's print setup can carry this recipe.</div>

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
        {starter && changed && (
          <button className="btn" onClick={() => props.onReset(recipe.id)}>
            Reset to SpoolBook's version
          </button>
        )}
        {saved && (
          <button className="btn danger" onClick={() => props.onRemove(recipe.id)}>
            {starter ? "Hide" : "Delete"}
          </button>
        )}
      </div>
      <div className="small muted" style={{ marginTop: 8 }}>Presets already cast stay in the slicers until you remove them there.</div>
    </div>
  );
}
