import { useState } from "react";
import { api } from "../api";
import { baseMaterial } from "../supports";
import type { ProjectInfo } from "../types";

/** A slot of the new printer that an old filament can go to. */
export type NewSlot = { key: string; label: string; name: string; material: string; hex?: string };

export type Source = { path: string; info: ProjectInfo };

const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p;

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

/** Old slot to new: same material first, then the nearest color. */
export function defaultMap(info: ProjectInfo, slots: NewSlot[]): string[] {
  return info.filaments.map((_, i) => {
    const mat = baseMaterial(info.types[i] ?? "");
    const same = slots.filter((s) => mat && baseMaterial(s.material) === mat);
    const pool = same.length ? same : slots;
    return [...pool].sort((a, b) => distance(info.colors[i], a.hex) - distance(info.colors[i], b.hex))[0]?.key ?? "";
  });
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
export function TransmogrifyMap(props: { source: Source; map: string[]; onMap: (m: string[]) => void; slots: NewSlot[]; printer: string; nozzle?: number }) {
  const { info } = props.source;
  const bySlot = new Map(props.slots.map((s) => [s.key, s]));
  const warns: string[] = [];
  if (info.nozzle && props.nozzle && Math.abs(info.nozzle - props.nozzle) > 0.001)
    warns.push(`The project was set up for a ${info.nozzle} mm nozzle; ${props.printer} has ${props.nozzle} mm. Check fine details and line widths.`);
  const used = new Set(props.map.filter(Boolean));
  if (info.filaments.length > props.slots.length)
    warns.push(`The project uses ${info.filaments.length} filaments and ${props.printer} has ${props.slots.length} in this plan, so some share a slot (and a color).`);
  if (info.object_settings.length) warns.push(`Settings changed on single objects are kept as they are: ${info.object_settings.slice(0, 6).join(", ")}${info.object_settings.length > 6 ? "…" : ""}.`);
  const swaps = props.map.map((k, i) => ({ i, to: bySlot.get(k) })).filter(({ i, to }) => to && baseMaterial(info.types[i] ?? "") && baseMaterial(to.material) && baseMaterial(info.types[i]) !== baseMaterial(to.material));
  return (
    <section className="print-step print-transmog">
      <h3>Transmogrify {fileName(props.source.path)}</h3>
      <div className="small muted">
        Made for {info.printer || "an unknown printer"}
        {info.process ? ` with ${info.process}` : ""} · {info.objects.length} object{info.objects.length === 1 ? "" : "s"} on {info.plates} plate{info.plates === 1 ? "" : "s"}
        {info.painted ? " · painted colors" : ""}. Models, plates, paint and modifiers stay as they are; the printer, process and filaments below replace the old ones. SpoolBook writes a new file next to the original and never changes the original.
      </div>
      {!props.slots.length && <div className="small notice">Load or plan at least one filament in step 3 to map the project's filaments to.</div>}
      {props.slots.length > 0 && (
        <table className="transmog-map">
          <thead>
            <tr>
              <th>In the project</th>
              <th aria-label="becomes" />
              <th>On {props.printer}</th>
            </tr>
          </thead>
          <tbody>
            {info.filaments.map((f, i) => (
              <tr key={i}>
                <td>
                  <span className="swatch-dot" style={{ background: info.colors[i] ?? "#808080" }} /> <b>{i + 1}</b> {f || info.types[i] || "Filament"}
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
            ))}
          </tbody>
        </table>
      )}
      {swaps.map(({ i, to }) => (
        <div key={i} className="small warn-text">
          ⚠ Filament {i + 1} was {info.types[i]} and becomes {to!.material}: check temperatures and supports.
        </div>
      ))}
      {warns.map((w) => (
        <div key={w} className="small warn-text">
          ⚠ {w}
        </div>
      ))}
      {used.size < props.slots.length && props.slots.length > 0 && <div className="small muted">Slots the project doesn't use stay out of it (except a support material you picked).</div>}
    </section>
  );
}
