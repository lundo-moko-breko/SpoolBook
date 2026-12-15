import { portal } from "./portal";
import { useMemo, useState } from "react";
import { api } from "../api";
import type { Reagent, ResolvedReagent } from "../types";
import { slugify } from "../util";
import CloseX from "./CloseX";

// Each form field maps to a top-level record field, optionally inside an object.
type FieldDef = { key: string; label: string; group?: string; kind?: "text" | "number" | "bool" | "area" };

const FIELDS: FieldDef[] = [
  { key: "brand", label: "Brand" },
  { key: "name", label: "Name" },
  { key: "family", label: "Family (PLA, PETG...)" },
  { key: "material", label: "Slicer type (e.g. PLA-CF)" },
  { key: "traits", label: "Traits (comma separated)" },
  { key: "recommended", label: "Nozzle °C", group: "nozzle_temp", kind: "number" },
  { key: "min", label: "Nozzle min °C", group: "nozzle_temp", kind: "number" },
  { key: "max", label: "Nozzle max °C", group: "nozzle_temp", kind: "number" },
  { key: "first_layer", label: "First layer °C", group: "nozzle_temp", kind: "number" },
  { key: "textured_pei", label: "Bed: textured PEI °C", group: "bed_temp", kind: "number" },
  { key: "smooth_pei", label: "Bed: smooth PEI °C", group: "bed_temp", kind: "number" },
  { key: "cool_plate", label: "Bed: cool plate °C", group: "bed_temp", kind: "number" },
  { key: "engineering", label: "Bed: engineering °C", group: "bed_temp", kind: "number" },
  { key: "default", label: "Bed: any plate °C", group: "bed_temp", kind: "number" },
  { key: "max_volumetric_speed", label: "Max flow mm³/s", kind: "number" },
  { key: "flow_ratio", label: "Flow ratio", kind: "number" },
  { key: "density", label: "Density g/cm³", kind: "number" },
  { key: "diameter", label: "Diameter mm", kind: "number" },
  { key: "min", label: "Fan min %", group: "fan", kind: "number" },
  { key: "max", label: "Fan max %", group: "fan", kind: "number" },
  { key: "overhang", label: "Overhang fan %", group: "fan", kind: "number" },
  { key: "chamber_temp", label: "Chamber °C", kind: "number" },
  { key: "temp", label: "Drying °C", group: "drying", kind: "number" },
  { key: "hours", label: "Drying hours", group: "drying", kind: "number" },
  { key: "open_air_days", label: "Fine in open air (days)", kind: "number" },
  { key: "needs_enclosure", label: "Needs enclosure", kind: "bool" },
  { key: "abrasive", label: "Abrasive (hardened nozzle)", kind: "bool" },
  { key: "notes", label: "Notes", kind: "area" },
];

const fid = (f: FieldDef) => (f.group ? `${f.group}.${f.key}` : f.key);

function readField(r: Partial<Reagent>, f: FieldDef): string {
  const holder = (f.group ? (r[f.group] as Record<string, unknown> | undefined) : r) ?? {};
  const v = holder[f.key];
  if (f.key === "traits" && Array.isArray(v)) return v.join(", ");
  if (v === undefined || v === null) return "";
  return String(v);
}

export type EditorMode =
  | { mode: "new" }
  | { mode: "variant"; base: ResolvedReagent }
  | { mode: "edit"; item: ResolvedReagent };

export default function ReagentEditor(props: {
  editor: EditorMode;
  existingIds: Set<string>;
  onClose: () => void;
  onSaved: (id: string) => Promise<void>;
}) {
  const { editor, existingIds, onClose, onSaved } = props;
  // `base` is what the form starts from and what "changed" is measured against.
  const base: ResolvedReagent | null = editor.mode === "new" ? null : editor.mode === "variant" ? editor.base : editor.item;
  const variantOf = editor.mode === "variant" ? editor.base.id : (base?.reagent.variant_of as string | undefined);
  const original: Partial<Reagent> = useMemo(() => {
    const o: Partial<Reagent> = base ? { ...base.reagent } : { diameter: 1.75 };
    if (editor.mode === "variant") o.name = `${o.name} (my tune)`;
    return o;
  }, [base, editor.mode]);
  const mine = editor.mode === "edit" ? editor.item.hits.find((h) => h.layer === "personal") : undefined;
  const initial = useMemo(() => Object.fromEntries(FIELDS.map((f) => [fid(f), readField(original, f)])), [original]);
  const [form, setForm] = useState<Record<string, string>>(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = (k: string, v: string) => setForm((s) => ({ ...s, [k]: v }));

  const build = (): Reagent => {
    const out: Record<string, unknown> = {};
    // Start each object from the current values so keys this form doesn't
    // show (like a bed temperature range) are kept.
    const groups: Record<string, Record<string, unknown>> = {};
    for (const f of FIELDS) {
      if (f.group && !groups[f.group]) {
        groups[f.group] = { ...((original as Record<string, unknown>)[f.group] as object | undefined) };
      }
    }
    for (const f of FIELDS) {
      const raw = form[fid(f)].trim();
      if (f.group && raw === "") delete groups[f.group][f.key];
      let v: unknown;
      if (f.kind === "number") {
        if (raw === "") continue;
        const n = Number(raw);
        if (!Number.isFinite(n)) throw new Error(`${f.label}: "${raw}" is not a number`);
        v = n;
      } else if (f.kind === "bool") {
        if (raw === "") continue;
        v = raw === "true";
      } else if (f.key === "traits") {
        v = raw.split(",").map((t) => slugify(t).replace(/-/g, "_")).filter(Boolean);
      } else {
        if (raw === "") continue;
        v = raw;
      }
      if (f.group) groups[f.group][f.key] = v;
      else out[f.key] = v;
    }
    for (const [g, obj] of Object.entries(groups)) if (Object.keys(obj).length) out[g] = obj;
    for (const req of ["brand", "name", "family"]) {
      if (!out[req]) throw new Error(`${req[0].toUpperCase()}${req.slice(1)} is required.`);
    }

    // Only what differs is stored: a variant takes everything else from its
    // base, so updates to the base still reach it.
    const id = editor.mode === "edit" ? editor.item.id : slugify(`${out.brand} ${out.name}`);
    const record: Record<string, unknown> = { id, brand: out.brand, name: out.name, family: out.family };
    if (variantOf) record.variant_of = variantOf;
    const inherited = new Set(base?.inherited ?? []);
    for (const [k, v] of Object.entries(out)) {
      const ownedHere = editor.mode === "edit" && base?.field_layers[k] === "personal" && !inherited.has(k);
      const changed = JSON.stringify(v) !== JSON.stringify((base?.reagent as Record<string, unknown> | undefined)?.[k]);
      if (editor.mode === "new" || (!variantOf && editor.mode === "edit") || ownedHere || changed) record[k] = v;
    }
    return record as Reagent;
  };

  const save = async () => {
    setError(null);
    let record: Reagent;
    try {
      record = build();
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    if (editor.mode !== "edit" && existingIds.has(record.id)) {
      setError(`"${record.brand} ${record.name}" already exists. Give it a different name.`);
      return;
    }
    setBusy(true);
    try {
      await api.saveRecord("reagent", record, mine?.path, mine?.version);
      await onSaved(record.id);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return portal(
    <div className="overlay center" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>{editor.mode === "new" ? "New filament" : editor.mode === "variant" ? "Make a variant" : `Edit ${base?.reagent.name}`}</h2>
        <div className="muted small">
          {variantOf
            ? `A variant is your own tuned copy of ${editor.mode === "variant" ? `${editor.base.reagent.brand} ${editor.base.reagent.name}` : "its base filament"}. Change only what's different; everything else follows the original.`
            : "A filament that isn't in the catalog. Saved to your library folder."}
        </div>
        <div className="form-grid">
          {FIELDS.map((f) => {
            const k = fid(f);
            if (f.kind === "bool") {
              return (
                <label key={k} className="field">
                  {f.label}
                  <select value={form[k]} onChange={(e) => set(k, e.target.value)}>
                    <option value="">Not set</option>
                    <option value="true">Yes</option>
                    <option value="false">No</option>
                  </select>
                </label>
              );
            }
            if (f.kind === "area") {
              return (
                <label key={k} className="field wide">
                  {f.label}
                  <textarea rows={3} value={form[k]} onChange={(e) => set(k, e.target.value)} />
                </label>
              );
            }
            return (
              <label key={k} className={`field ${f.key === "traits" ? "wide" : ""}`}>
                {f.label}
                <input
                  value={form[k]}
                  inputMode={f.kind === "number" ? "decimal" : undefined}
                  disabled={!!variantOf && f.key === "brand"}
                  onChange={(e) => set(k, e.target.value)}
                />
                {variantOf && base?.inherited?.includes(f.group ?? f.key) && <span className="from">from the original</span>}
              </label>
            );
          })}
        </div>
        {error && <div className="notice error">{error}</div>}
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}
