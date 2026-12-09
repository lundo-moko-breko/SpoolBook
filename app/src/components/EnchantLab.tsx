import { useMemo, useState } from "react";
import { useWorkshop } from "../workshop";
import {
  clashes,
  comboInputs,
  comboKey,
  enchantValues,
  groupName,
  labelOf,
  LAYERS,
  layerName,
  MATERIALS,
  RECIPE_GROUPS,
  recipeStates,
  targetKey,
  type RecipeTarget,
} from "../recipes";
import type { Enchantment, RecipeCombo, RecipePresetRow } from "../types";

const errText = (e: unknown) => String(e).replace(/^Error: /, "");
const SHORT: Record<RecipePresetRow["state"], string> = { new: "Not cast", current: "Up to date", outdated: "Needs update", edited: "Changed in slicer", foreign: "Name taken", none: "No base" };

/**
 * The Enchantments lab (Presets stage 3): pick a base by layer height, add
 * enchantments in order, see what clashes, name it. The result is a recipe;
 * Cast builds "SB · <recipe> @<printer>" in every slicer for each printer,
 * on that printer's own process at the base layer height.
 */
export default function EnchantLab(props: {
  combo: RecipeCombo;
  all: Enchantment[];
  isNew: boolean;
  getTargets: () => Promise<RecipeTarget[]>;
  onSave: (c: RecipeCombo) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
  onClose: () => void;
}) {
  const ws = useWorkshop();
  const [c, setC] = useState<RecipeCombo>(props.combo);
  const [named, setNamed] = useState(!props.isNew);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(props.isNew || !props.combo.enchantments.length);
  const [rows, setRows] = useState<{ t: RecipeTarget; row?: RecipePresetRow }[] | null>(null);

  const picked = c.enchantments.map((id) => props.all.find((x) => x.id === id)).filter((x): x is Enchantment => !!x);
  const issues = useMemo(() => clashes(picked, { layer: c.layer, material: c.material, companions: ws.companions }), [picked, c.layer, c.material, ws.companions]);
  const blocked = issues.some((x) => x.level === "block");
  const auto = `${c.layer ? `${c.layer.toFixed(2)} ` : ""}${picked.map((e) => e.name).join(" + ") || "Base"}`;
  const name = named ? c.name : auto;

  /** What the recipe sets, merged in order, with where each value came from. */
  const merged = useMemo(() => {
    const m = new Map<string, { v: string; from: string; adjusted: boolean }>();
    for (const e of picked) {
      const own = enchantValues(e);
      for (const [k, v] of Object.entries(enchantValues(e, c.material))) m.set(k, { v, from: e.name, adjusted: own[k] !== v });
    }
    return [...m.entries()];
  }, [picked, c.material]);

  const set = (patch: Partial<RecipeCombo>) => {
    setC((x) => ({ ...x, ...patch }));
    setRows(null);
  };
  const move = (i: number, d: -1 | 1) => {
    const e = [...c.enchantments];
    const j = i + d;
    if (j < 0 || j >= e.length) return;
    [e[i], e[j]] = [e[j], e[i]];
    set({ enchantments: e });
  };

  const perPrinter = async () => {
    setBusy(true);
    setError(null);
    try {
      const t = await props.getTargets();
      if (!t.length) throw new Error("None of your printers has a printer preset in a slicer with Cast turned on.");
      const st = await recipeStates(comboInputs([{ ...c, name }], props.all), t);
      setRows(t.map((x) => ({ t: x, row: st.get(targetKey(x))?.get(comboKey(c.id)) })));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await props.onSave({ ...c, name: name.trim() });
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  return (
    <div className="lab">
      <div className="actions" style={{ marginBottom: 10 }}>
        <button className="btn small" onClick={props.onClose}>← Enchantments</button>
      </div>
      <h2 className="lab-title">{props.isNew ? "New recipe" : name}</h2>
      <p className="small muted" style={{ marginTop: 0 }}>A recipe is a base plus enchantments. SpoolBook builds a version for each of your printers in every slicer when you cast it, on that printer's own process.</p>
      {error && <div className="notice error">{error}</div>}

      <section className="lab-step">
        <h3>1. Base</h3>
        <div className="small muted">The slicers' own process at this layer height, matched to each printer's built-in one.</div>
        <div className="chips">
          {LAYERS.map((l) => (
            <button key={l} className={`chip ${c.layer === l ? "on" : ""}`} onClick={() => set({ layer: l })}>{l.toFixed(2)} mm</button>
          ))}
          <button className={`chip ${!c.layer ? "on" : ""}`} onClick={() => set({ layer: undefined })}>Each printer's default</button>
        </div>
      </section>

      <section className="lab-step">
        <h3>2. Main filament</h3>
        <div className="small muted">Some enchantments adjust for a material, like a wider support gap for PETG.</div>
        <select value={c.material ?? ""} onChange={(e) => set({ material: e.target.value || undefined })}>
          <option value="">Any filament</option>
          {MATERIALS.map((m) => <option key={m}>{m}</option>)}
        </select>
      </section>

      <section className="lab-step">
        <h3>3. Enchantments</h3>
        {picked.length ? (
          <ol className="lab-picked">
            {picked.map((e, i) => (
              <li key={e.id}>
                <span className="lab-picked-name">
                  <b>{e.name}</b>
                  {c.material && e.materials?.[c.material] && <span className="tag">adjusted for {c.material}</span>}
                </span>
                <button className="btn small" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${e.name} up`}>↑</button>
                <button className="btn small" disabled={i === picked.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${e.name} down`}>↓</button>
                <button className="btn small" onClick={() => set({ enchantments: c.enchantments.filter((x) => x !== e.id) })} aria-label={`Take out ${e.name}`}>✕</button>
              </li>
            ))}
          </ol>
        ) : (
          <div className="small muted">None yet: the base alone. Add some below.</div>
        )}
        {issues.map((x, i) => (
          <div key={i} className={`notice ${x.level === "block" ? "error" : ""}`}>{x.level === "block" ? "Can't build: " : "⚠ "}{x.text}</div>
        ))}
        <details className="lab-add" open={adding} onToggle={(e) => setAdding((e.target as HTMLDetailsElement).open)}>
          <summary>Add enchantments</summary>
          {RECIPE_GROUPS.map((g) => {
            const items = props.all.filter((e) => (e.group || "My recipes") === g);
            if (!items.length) return null;
            return (
              <div key={g} className="lab-group">
                <div className="small muted">{groupName(g)}</div>
                <div className="chips">
                  {items.map((e) => (
                    <button key={e.id} className="chip" disabled={c.enchantments.includes(e.id)} title={e.about} onClick={() => set({ enchantments: [...c.enchantments, e.id] })}>
                      + {e.name}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </details>
        {merged.length > 0 && (
          <details className="lab-sets">
            <summary>What it sets ({merged.length})</summary>
            <table className="recipe-settings">
              <tbody>
                {merged.map(([k, x]) => (
                  <tr key={k}>
                    <td>{labelOf(k)}</td>
                    <td className="mono">{x.v}</td>
                    <td className="small muted">{x.from}{x.adjusted ? `, for ${c.material}` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </section>

      <section className="lab-step">
        <h3>4. Name it</h3>
        <input className="lab-name" value={name} onChange={(e) => { setNamed(true); set({ name: e.target.value }); }} placeholder={auto} />
        <label className="check" style={{ marginTop: 8 }}>
          <input type="checkbox" checked={!!c.cast} onChange={(e) => set({ cast: e.target.checked })} />
          <span>In every slicer (Cast to all slicers includes it)</span>
        </label>
        <div className="small muted">Or leave it in the library and pick it on the Print tab: it goes into that one project only.</div>
      </section>

      <div className="actions lab-actions">
        <button className="btn primary" disabled={busy || blocked || !name.trim()} onClick={save}>{busy ? "Working…" : props.isNew ? "Save recipe" : "Save"}</button>
        <button className="btn" disabled={busy || blocked} onClick={perPrinter}>See it per printer</button>
        {!props.isNew && <button className="btn danger" disabled={busy} onClick={() => props.onRemove(c.id)}>Delete</button>}
      </div>
      {rows && (
        <div className="lab-where">
          {rows.map(({ t, row }) => (
            <div key={targetKey(t)} className="small">
              <b>{t.companion.record.nickname}</b> in {t.slicerName}: {row?.base ? <>on <span className="mono">{row.base}</span></> : "no base found"} · {row ? SHORT[row.state] : "not checked"}
              {row && row.left_out.length > 0 && <span className="muted"> · left out: {row.left_out.map(labelOf).join(", ")}</span>}
            </div>
          ))}
          <div className="small muted">{layerName(c.layer) === "Each printer's default" ? "Each printer's default process is the base." : `Where a printer has no ${c.layer?.toFixed(2)} mm process, its default is used with the layer height set to ${c.layer?.toFixed(2)} mm.`}</div>
        </div>
      )}
    </div>
  );
}
