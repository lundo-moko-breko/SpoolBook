import { useState } from "react";
import { api } from "../api";
import { settingText } from "../settingText.pure";
import { baseMaterial } from "../supports";
import { labelOf } from "../recipes";
import { mergedWords, mixAt, shareWords, usedWithMixes, type PlacedMix, type PlacedMixes } from "../mixing/mix";
import type { FileSetting, ProjectInfo, StandardPreset } from "../types";

/** A slot of the new printer that an old filament can go to. */
export type NewSlot = { key: string; label: string; name: string; material: string; hex?: string; bed?: [number, number] };

/** Typical bed temperatures by material, when a filament has none of its own. */
const BED: Record<string, [number, number]> = { PLA: [45, 65], PETG: [65, 85], PET: [65, 85], ABS: [90, 110], ASA: [90, 110], TPU: [30, 60], PA: [80, 110], PC: [100, 120], HIPS: [90, 110], PVA: [45, 65], BVOH: [45, 65] };
export const bedOf = (material: string, own?: [number, number]): [number, number] | undefined => own ?? BED[baseMaterial(material)];

/** Which of the project's filament slots something uses (all, for an older reader). */
export const usedOf = (info: ProjectInfo) => info.filaments.map((_, i) => info.used?.[i] ?? true);

export type Source = { path: string; info: ProjectInfo };

export const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

function rgb(hex?: string): [number, number, number] | null {
  const h = (hex ?? "").replace("#", "");
  if (!/^[0-9a-f]{6}/i.test(h)) return null;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
const distance = (a?: string, b?: string) => {
  const x = rgb(a);
  const y = rgb(b);
  return x && y ? Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) : 999;
};

/** A process's name without its printer or SpoolBook's mark: "0.20mm Standard". */
export const processName = (name: string) => name.replace(/^SB · /, "").replace(/\s*@.*$/, "").trim();

/** The printer's process closest to the file's: the same one, else its layer height, plain "standard" first. */
export function nearestProcess(list: StandardPreset[], info: ProjectInfo): StandardPreset | undefined {
  const same = list.find((p) => p.name === info.process);
  if (same || !info.layer_height) return same;
  const away = (p: StandardPreset) => Math.abs((p.layer_height ?? (Number.parseFloat(p.name) || 99)) - info.layer_height!);
  const rank = (p: StandardPreset) => (["standard", "optimal", "balanced"].includes(p.quality ?? "") ? 0 : 1);
  return [...list].sort((a, b) => away(a) - away(b) || rank(a) - rank(b))[0];
}

const settingLine = (s: FileSetting) => `${labelOf(s.key)}: ${settingText(s.key, s.value)}`;

/** What of the file's own print settings comes along, and what stays behind. */
export function FileSettings(props: { info: ProjectInfo; keepsFile: boolean; carry: boolean; onCarry: (v: boolean) => void; printer: string }) {
  const { info } = props;
  const changes = info.process_changes ?? null;
  const n = changes?.length ?? 0;
  const count = `${n} setting${n === 1 ? "" : "s"} changed for this model`;
  const used = usedOf(info);
  const behind = (info.filament_changes ?? []).map((list, i) => ({ list, i })).filter(({ list, i }) => list.length && used[i]);
  const printer = info.printer_changes ?? [];
  return (
    <div className="small file-settings">
      {props.keepsFile ? (
        <div className="muted">Layers, walls, infill, speeds and supports stay as the file has them. Enchantments you add go on top, and speeds stay inside what {props.printer} allows.</div>
      ) : n > 0 ? (
        <label className="check">
          <input type="checkbox" checked={props.carry} onChange={(e) => props.onCarry(e.target.checked)} />
          <span>Bring the {count}</span>
        </label>
      ) : changes ? (
        <div className="muted">Nothing was changed for this model, so only the file's process is replaced.</div>
      ) : (
        <div className="warn-text">⚠ This file doesn't say which settings were changed for the model, so none come along. Start with the file's own settings to keep them.</div>
      )}
      {n > 0 && (
        <details>
          <summary>{props.keepsFile || props.carry ? `See the ${count}` : `See the ${count} (left out)`}</summary>
          <ul>
            {changes!.map((s) => (
              <li key={s.key}>{settingLine(s)}</li>
            ))}
          </ul>
        </details>
      )}
      {behind.map(({ list, i }) => (
        <div key={i} className="warn-text">
          ⚠ Filament {i + 1} ({info.filaments[i] || info.types[i]}) had its own {list.slice(0, 6).map(settingLine).join(", ")}{list.length > 6 ? ` and ${list.length - 6} more` : ""}. Your slot's preset is used instead.
        </div>
      ))}
      {printer.length > 0 && <div className="warn-text">⚠ Printer settings changed in the file stay behind: {printer.slice(0, 6).map(labelOf).join(", ")}{printer.length > 6 ? "…" : ""}.</div>}
    </div>
  );
}

/** Old slot to new: same material first, then the nearest color. */
export function defaultMap(info: ProjectInfo, slots: NewSlot[]): string[] {
  const used = usedWithMixes(info);
  const picks = info.filaments.map((_, i) => {
    if (!used[i]) return "";
    const mat = baseMaterial(info.types[i] ?? "");
    const same = slots.filter((s) => mat && baseMaterial(s.material) === mat);
    const pool = same.length ? same : slots;
    // Same color twice: the slot with the same number wins (project filament N = slot N).
    const sameNo = (x: NewSlot) => (slots.indexOf(x) === i ? 0 : 1);
    return [...pool].sort((a, b) => distance(info.colors[i], a.hex) - distance(info.colors[i], b.hex) || sameNo(a) - sameNo(b))[0]?.key ?? "";
  });
  // Unused slots ride along with a filament already in the project, so they add nothing.
  const filler = picks.find(Boolean) ?? slots[0]?.key ?? "";
  return picks.map((k) => k || filler);
}

/**
 * Start from: a new empty project, or an existing .3mf to transmogrify for
 * this printer (spec §6, "Transmogrify from the Print tab").
 */
export function StartFrom(props: { source: Source | null; onSource: (s: Source | null) => void; slots: NewSlot[]; onMap: (m: string[]) => void; hub: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pick = async () => {
    setError("");
    const path = await api.pick3mf();
    if (!path) return;
    setBusy(true);
    try {
      const info = await api.projectRead(path);
      props.onSource({ path, info });
      props.onMap(defaultMap(info, props.slots));
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="print-start" aria-label="Start from">
      <span className="small muted">Start from</span>
      <div className="seg" role="group">
        <button className={!props.source ? "on" : ""} aria-pressed={!props.source} onClick={() => props.onSource(null)}>
          New project
        </button>
        <button className={props.source ? "on" : ""} aria-pressed={!!props.source} disabled={busy || props.hub} title={props.hub ? "Transmogrify works on the computer, where your project files are." : undefined} onClick={pick}>
          {busy ? "Reading…" : props.source ? `✦ ${fileName(props.source.path)}` : "Existing project (.3mf)…"}
        </button>
        {props.source && (
          <button onClick={pick} disabled={busy}>
            Another…
          </button>
        )}
      </div>
      {error && <div className="small notice error">{error}</div>}
    </section>
  );
}

/** The project's filaments mapped to this printer's slots, and what won't carry over. */
export function TransmogrifyMap(props: { source: Source; map: string[]; onMap: (m: string[]) => void; slots: NewSlot[]; printer: string; nozzle?: number; oneTemp?: boolean; mixes: PlacedMixes; mixSlicer: string; mixUnknown?: boolean; slotOf: (n: number) => NewSlot | undefined }) {
  const { info } = props.source;
  const [showUnused, setShowUnused] = useState(false);
  const bySlot = new Map(props.slots.map((s) => [s.key, s]));
  const { placed, merged, same, single, left } = props.mixes;
  // Mixes that stay mixes have no slot of their own: the filaments in them do.
  const kept = [...placed.map((p) => p.from), ...merged.map((m) => m.from), ...same.map((s) => s.from), ...single];
  const used = kept.length ? usedWithMixes(info) : usedOf(info);
  const usedIdx = info.filaments.map((_, i) => i).filter((i) => used[i] && !kept.includes(i + 1));
  const unusedIdx = info.filaments.map((_, i) => i).filter((i) => !used[i]);
  const usedTargets = [...new Set(usedIdx.map((i) => props.map[i]).filter(Boolean))].map((k) => bySlot.get(k)).filter((s): s is NewSlot => !!s);
  const warns: string[] = [];
  if (info.nozzle && props.nozzle && Math.abs(info.nozzle - props.nozzle) > 0.001)
    warns.push(`The project was set up for a ${info.nozzle} mm nozzle; ${props.printer} has ${props.nozzle} mm. Its line widths and layers were made for that nozzle: one of ${props.printer}'s own processes under 2. Process may fit better.`);
  if (usedIdx.length > props.slots.length)
    warns.push(`The project uses ${usedIdx.length} filaments and ${props.printer} has ${props.slots.length} in this plan, so some share a slot (and a color).`);
  // Materials that want different beds on one plate.
  const mats = [...new Map(usedTargets.map((s) => [baseMaterial(s.material), s])).values()].filter((s) => baseMaterial(s.material));
  if (mats.length > 1) {
    const beds = mats.map((s) => ({ s, bed: bedOf(s.material, s.bed) })).filter((x): x is { s: NewSlot; bed: [number, number] } => !!x.bed);
    const lo = Math.max(...beds.map((x) => x.bed[0]));
    const hi = Math.min(...beds.map((x) => x.bed[1]));
    const list = beds.map((x) => `${baseMaterial(x.s.material)} ${x.bed[0]}–${x.bed[1]} °C`).join(", ");
    if (beds.length > 1 && lo > hi)
      warns.push(`These materials want different bed temperatures (${list}) and the slicer heats the bed for the first one. Put them on separate plates, or map them to filaments that share a bed temperature.`);
    else if (beds.length > 1)
      warns.push(`Mixed materials (${list}): they share a bed at ${lo}–${hi} °C, so set the plate's bed to about ${Math.round((lo + hi) / 2)} °C. They also bond poorly to each other inside one part.`);
  }
  for (const p of placed) {
    const kinds = [...new Set(p.components.map((n) => baseMaterial(props.slotOf(n)?.material ?? "")).filter(Boolean))];
    if (kinds.length > 1) warns.push(`Mixed filament ${p.from} would mix ${kinds.join(" and ")}, and the slicer only mixes filaments of one material. Pick slots with the same material for the filaments in it.`);
  }
  if (left.length)
    warns.push(`${left.length === 1 ? `Filament ${left[0]} is a mix` : `Filaments ${left.join(", ")} are mixes`} that can't be kept for ${props.mixSlicer}, so ${left.length === 1 ? "it prints" : "each prints"} in the one filament you pick here. Mixes carry over to OrcaSlicer 2.5.0 and newer and Bambu Studio 2.5.3 and newer.`);
  if (merged.length) warns.push(mergedWords(merged, placed, props.mixSlicer));
  if (placed.length && props.mixUnknown) warns.push(`This project has mixed filaments, and SpoolBook can't tell which version of ${props.mixSlicer} you have. OrcaSlicer needs 2.5.0 or newer for them, and Bambu Studio 2.5.3.`);
  const tempKeys = info.object_settings.filter((k) => /temperature|fan|cooling|bed/i.test(k));
  const swaps = usedIdx
    .map((i) => ({ i, to: bySlot.get(props.map[i]) }))
    .filter(({ i, to }) => to && baseMaterial(info.types[i] ?? "") && baseMaterial(to.material) && baseMaterial(info.types[i]) !== baseMaterial(to.material));
  if (swaps.length && tempKeys.length) warns.push(`Some objects set their own ${tempKeys.join(", ")}, made for the old material. Check them on those objects in the slicer.`);
  const others = info.object_settings.filter((k) => !tempKeys.includes(k));
  if (others.length) warns.push(`Settings changed on single objects are kept as they are: ${others.slice(0, 6).join(", ")}${others.length > 6 ? "…" : ""}.`);
  const row = (i: number) => (
    <tr key={i} className={used[i] ? "" : "unused"}>
      <td>
        <span className="swatch-dot" style={{ background: info.colors[i] ?? "#808080" }} /> <b>{i + 1}</b> {info.filaments[i] || info.types[i] || "Filament"}
      </td>
      <td className="muted">→</td>
      <td>
        <span className="swatch-dot" style={{ background: bySlot.get(props.map[i])?.hex ?? "transparent" }} />{" "}
        <select value={props.map[i] ?? ""} onChange={(e) => props.onMap(props.map.map((x, j) => (j === i ? e.target.value : x)))}>
          {props.slots.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}: {s.name}
            </option>
          ))}
        </select>
      </td>
    </tr>
  );
  const mixWords = (p: PlacedMix) => `${p.components.map((c) => props.slotOf(c)?.label ?? c).join(" + ")} (${p.gradient ? "fades with height" : shareWords(p.shares)})`;
  const mixRow = (n: number) => {
    const old = mixAt(info, n - 1)!;
    const as = same.find((s) => s.from === n)?.into ?? n;
    const now = placed.find((p) => p.from === as);
    const near = merged.find((m) => m.from === as);
    const nearMix = near && placed.find((p) => p.number === near.number);
    const one = now || near ? undefined : bySlot.get(props.map[old.components[0] - 1]);
    return (
      <tr key={n}>
        <td>
          <span className="swatch-dot" style={{ background: info.colors[n - 1] ?? "#808080" }} /> <b>{n}</b> Mix of {old.components.join(" + ")} ({old.gradient ? "fades with height" : shareWords(old.shares)})
        </td>
        <td className="muted">→</td>
        <td>
          <span className="swatch-dot" style={{ background: now?.color ?? near?.color ?? one?.hex ?? "transparent" }} />{" "}
          {now ? mixWords(now) : near ? `${nearMix ? mixWords(nearMix) : `${props.slotOf(near.number)?.label ?? near.number}`}, the closest color that fits` : `${one?.label}: ${one?.name}, because every filament in the mix goes there`}
        </td>
      </tr>
    );
  };
  return (
    <section className="print-step print-transmog">
      <h3>Transmogrify {fileName(props.source.path)}</h3>
      <div className="small muted">
        Made for {info.printer || "an unknown printer"}
        {info.process ? ` with ${info.process}` : ""} · {info.objects.length} object{info.objects.length === 1 ? "" : "s"} on {info.plates} plate{info.plates === 1 ? "" : "s"}
        {info.painted ? " · painted colors" : ""}. Models, plates and modifiers stay as they are. Each part and painted face moves to the slot you pick, and the project's filaments become what's in your slots, in the printer's order. SpoolBook writes a new file next to the original and never changes the original.
      </div>
      {!props.slots.length && <div className="small notice">Load or plan at least one filament in step 3 to map the project's filaments to.</div>}
      {props.slots.length > 0 && (
        <table className="transmog-map">
          <thead>
            <tr>
              <th>Used in the project</th>
              <th aria-label="becomes" />
              <th>On {props.printer}</th>
            </tr>
          </thead>
          <tbody>
            {usedIdx.map(row)}
            {[...kept].sort((a, b) => a - b).map(mixRow)}
            {showUnused && unusedIdx.map(row)}
          </tbody>
        </table>
      )}
      {unusedIdx.length > 0 && (
        <button className="linkish small" onClick={() => setShowUnused(!showUnused)}>
          {showUnused ? "Hide" : "Show"} {unusedIdx.length} more in the project, not used by any object
        </button>
      )}
      {swaps.map(({ i, to }) => (
        <div key={i} className="small warn-text">
          ⚠ Filament {i + 1} was {info.types[i]} and becomes {baseMaterial(to!.material)}: its nozzle and bed temperatures, cooling and flow now come from the {to!.name} preset. Check supports and anything tuned for {info.types[i]}.
        </div>
      ))}
      {warns.map((w) => (
        <div key={w} className="small warn-text">
          ⚠ {w}
        </div>
      ))}
      {props.oneTemp && <div className="small muted">{props.printer} prints every filament at one nozzle temperature: see One nozzle temperature under 3. Filaments, which now checks only the filaments this project uses.</div>}
    </section>
  );
}
