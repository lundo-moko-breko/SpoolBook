import { portal } from "./portal";
import { useState } from "react";
import { api } from "../api";
import type { ColorPattern, OwnedColor, ResolvedReagent, SpoolRecord, StashFilament, StoredRecord } from "../types";
import { guessHex, patternOf } from "../colors";
import Spool from "./Spool";
import { COMMON_COLORS, useWorkshop } from "../workshop";
import { colorCount, isActive, renameColor, setColorCount } from "../spools";
import CloseX from "./CloseX";

/** A color row while editing: `orig` is its saved name, to follow renames. */
type Row = OwnedColor & { orig?: string };

/** "I own this": pick the colors you have of a filament and how many spools. */
export default function OwnColors(props: {
  reagent: ResolvedReagent;
  existing?: StoredRecord<StashFilament>;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { reagent, existing, onClose, onSaved } = props;
  const ws = useWorkshop();
  const r = reagent.reagent;
  // `spools` here is the total you want: individual spools plus older counted ones.
  const [colors, setColors] = useState<Row[]>(
    existing?.record.colors.map((c) => ({ ...c, orig: c.name, spools: colorCount(ws.spools, reagent.id, c) })) ?? [],
  );
  const [customName, setCustomName] = useState("");
  const [custom, setCustom] = useState<{ hex?: string; hexes?: string[]; pattern?: ColorPattern }>({ hex: "#888888" });
  const addCustom = () => {
    add(customName, custom.hex, custom.hexes ? { hexes: custom.hexes, pattern: custom.pattern } : {});
    setCustomName("");
    setCustom({ hex: "#888888" });
  };
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Fewer spools than now: added by mistake, or finished? Asked, never guessed.
  const [fewer, setFewer] = useState<"delete" | "used">("delete");
  const before = (name: string) => colorCount(ws.spools, reagent.id, existing?.record.colors.find((o) => o.name === name) ?? { name, spools: 0 });
  const lowering = !ws.colorsOnly && (
    colors.some((c) => c.spools < before(c.orig ?? c.name)) ||
    (existing?.record.colors ?? []).some((o) => !colors.some((c) => c.orig === o.name) && before(o.name) > 0)
  );

  const has = (name: string) => colors.some((c) => c.name.toLowerCase() === name.toLowerCase());
  const add = (name: string, hex?: string, more: Partial<OwnedColor> = {}) => {
    if (!name.trim() || has(name)) return;
    setColors((cs) => [...cs, { name: name.trim(), hex, spools: 1, ...more }]);
  };
  const update = (i: number, patch: Partial<Row>) =>
    setColors((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const remove = (i: number) => setColors((cs) => cs.filter((_, j) => j !== i));

  // Colors the maker lists for this filament, if any.
  const listed = (r.colors ?? []).filter((c) => c.name && !c.discontinued);

  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      // Every spool becomes its own record; the stash file just lists the colors.
      // Read the spools fresh: this window's copy can miss ones added on the phone.
      let spools = (await api.listRecords<SpoolRecord>("spool")).records;
      for (const c of colors) {
        if (c.orig && c.orig.toLowerCase() !== c.name.trim().toLowerCase()) {
          await renameColor(spools, reagent.id, c.orig, c.name.trim());
          spools = (await api.listRecords<SpoolRecord>("spool")).records;
        }
      }
      const gone = (existing?.record.colors ?? []).filter((o) => !colors.some((c) => c.orig === o.name));
      // "Just brands and colors" leaves spool records alone, so switching back loses nothing.
      if (!ws.colorsOnly) for (const c of [...colors.map((c) => ({ name: c.name.trim(), n: c.spools })), ...gone.map((g) => ({ name: g.name, n: 0 }))]) {
        await setColorCount(spools, reagent, reagent.id, c.name, c.n, fewer);
      }
      const keep: OwnedColor[] = colors
        .filter((c) => ws.colorsOnly || c.spools > 0)
        .map(({ orig: _orig, ...c }) => ({ ...c, name: c.name.trim(), spools: 0 }));
      // Never drop the filament while spools of it remain, or they'd vanish from My Filaments.
      const left = (await api.listRecords<SpoolRecord>("spool")).records.some((x) => x.record.reagent_id === reagent.id && isActive(x.record));
      if (keep.length === 0 && existing && !left) {
        await api.deleteRecord(existing.path, existing.version);
      } else if (keep.length) {
        const record: StashFilament = { ...(existing?.record ?? {}), id: reagent.id, reagent_id: reagent.id, colors: keep };
        await api.saveRecord("stash_filament", record, existing?.path, existing?.version);
      }
      await ws.reload();
      onSaved?.();
      onClose();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return portal(
    <div className="overlay center" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <div className="muted">{r.brand}</div>
        <h2>{r.name}</h2>
        <div className="muted small">{ws.colorsOnly ? "Which colors do you have?" : "Which colors do you have, and how many spools of each?"}</div>

        {listed.length > 0 && (
          <>
            <div className="section-title">{r.brand} {r.name} comes in</div>
            <div className="chips">
              {listed.map((c) => (
                <button key={"l" + c.name} className={`chip color-chip ${has(c.name) ? "on" : ""}`} onClick={() => add(c.name, c.hex ?? c.hexes?.[0] ?? guessHex(c.name), c.hexes && c.hexes.length > 1 ? { hexes: c.hexes, ...(c.pattern ? { pattern: c.pattern } : {}) } : {})} disabled={has(c.name)}>
                  <Spool color={c} size={18} traits={r.traits} />
                  {c.name}
                </button>
              ))}
            </div>
          </>
        )}
        <div className="section-title">{listed.length > 0 ? "Other colors" : "Quick add"}</div>
        <div className="chips">
          {COMMON_COLORS.filter((c) => !listed.some((l) => l.name.toLowerCase() === c.name.toLowerCase())).map((c) => (
            <button key={c.name} className={`chip color-chip ${has(c.name) ? "on" : ""}`} onClick={() => add(c.name, c.hex)} disabled={has(c.name)}>
              <span className="cdot" style={{ background: c.hex }} />
              {c.name}
            </button>
          ))}
        </div>
        <div className="custom-color">
          <ColorInputs c={{ name: customName, ...custom }} onChange={(p) => setCustom({ ...custom, ...p })} />
          <input
            className="search"
            placeholder="Another color, e.g. Dual Yellow-Red"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") addCustom();
            }}
          />
          <button
            className="btn"
            onClick={addCustom}
          >
            Add
          </button>
        </div>

        <div className="section-title">You own</div>
        {colors.length === 0 && <div className="muted small">Nothing yet. Tap a color above.</div>}
        {colors.map((c, i) => (
          <div key={c.name} className="owned-row">
            <Spool color={c} size={34} traits={r.traits} />
            <ColorInputs c={c} onChange={(patch) => update(i, patch)} />
            <input className="owned-name" value={c.name} onChange={(e) => update(i, { name: e.target.value })} />
            {ws.colorsOnly ? <span /> : <div className="stepper">
              <button className="btn" onClick={() => update(i, { spools: Math.max(0, c.spools - 1) })} aria-label="One less">−</button>
              <span>{c.spools} {c.spools === 1 ? "spool" : "spools"}</span>
              <button className="btn" onClick={() => update(i, { spools: c.spools + 1 })} aria-label="One more">+</button>
            </div>}
            <button className="btn danger" onClick={() => remove(i)} aria-label={`Remove ${c.name}`}>✕</button>
          </div>
        ))}

        {lowering && (
          <div className="notice small" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <b>Fewer spools than before. Were the extra ones…</b>
            <label className="check"><input type="radio" checked={fewer === "delete"} onChange={() => setFewer("delete")} /> Added by mistake: delete them, as if never added</label>
            <label className="check"><input type="radio" checked={fewer === "used"} onChange={() => setFewer("used")} /> Finished: mark them used up and keep their history</label>
          </div>
        )}
        {error && <div className="notice error">{error}</div>}
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}

/**
 * One color, or several for a multicolor filament: + adds another color, and
 * "Split" or "Gradient" says how they sit in the strand.
 */
export function ColorInputs(props: { c: { name: string; hex?: string; hexes?: string[]; pattern?: ColorPattern }; onChange: (patch: { hex?: string; hexes?: string[]; pattern?: ColorPattern }) => void }) {
  const { c } = props;
  const list = c.hexes && c.hexes.length > 1 ? c.hexes : [c.hex ?? "#888888"];
  const set = (hs: string[], pattern = c.pattern) =>
    props.onChange(hs.length > 1 ? { hex: hs[0], hexes: hs, pattern: pattern ?? patternOf({ name: c.name }) } : { hex: hs[0], hexes: undefined, pattern: undefined });
  return (
    <span className="color-inputs">
      {list.map((h, j) => (
        <span key={j} className="color-input">
          <input type="color" value={h} onChange={(e) => set(list.map((x, k) => (k === j ? e.target.value : x)))} aria-label={`${c.name} color${list.length > 1 ? ` ${j + 1}` : ""}`} />
          {list.length > 1 && <button className="linkish small" onClick={() => set(list.filter((_, k) => k !== j))} aria-label={`Remove color ${j + 1}`}>✕</button>}
        </span>
      ))}
      {list.length < 6 && (
        <button className="btn small" onClick={() => set([...list, list.at(-1) ?? "#888888"])} title="Several colors in one strand (dual, tri, rainbow)">+ color</button>
      )}
      {list.length > 1 && (
        <select value={c.pattern ?? patternOf({ name: c.name })} onChange={(e) => set(list, e.target.value as ColorPattern)} aria-label="Multicolor type">
          <option value="split">Split strand (dual, tri)</option>
          <option value="gradient">Gradient (changes along the length)</option>
        </select>
      )}
    </span>
  );
}
