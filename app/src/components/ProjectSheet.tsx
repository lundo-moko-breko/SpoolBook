import { useEffect, useState } from "react";
import { api } from "../api";
import type { Artifact, ProjectSheet as Sheet } from "../types";
import { duration } from "../pages/Monitor";
import { printerName } from "../printFit";
import { showWhen } from "../time";
import CloseX, { overlayClass } from "./CloseX";

const errText = (e: unknown) => String(e).replace(/^\w*Error: /, "");
const mb = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
/** "OrcaSlicer-2.5.4" → "OrcaSlicer 2.5.4" */
const appName = (s: string) => s.replace(/-(\d)/, " $1");

/** What the sheet can do; each is left out where it can't be done here. */
export interface SheetTools {
  openIn?: { name: string; go: () => void };
  slice?: () => void;
  fit?: () => void;
  view?: () => void;
  show?: () => void;
  edit?: () => void;
  printSliced?: (path: string) => void;
  previewSliced?: (path: string) => void;
}

/**
 * A project (.3mf) in detail: who it's set up for, its filaments, its plates
 * with their objects and pictures, the sliced files made from it, and every
 * tool for it in one place. A big panel on a computer, the whole screen on a
 * phone.
 */
export default function ProjectSheet(props: { a: Artifact; path: string; work?: boolean; tools: SheetTools; onClose: () => void }) {
  const { a, path } = props;
  const [full, setFull] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setSheet(null);
    api.vaultProjectSheet(a.id, path, !!props.work).then(setSheet).catch((e) => setError(errText(e)));
  }, [a.id, path, props.work]);
  const file = props.work ? undefined : a.files.find((f) => f.path === path);
  const rev = a.revisions?.find((r) => r.file === path);
  const name = path.split("/").pop() ?? path;
  const stem = name.replace(/\.3mf$/i, "").toLowerCase();
  // Sliced files made from this project: by revision, else by name.
  const builds = a.files.filter((f) => f.role === "sliced" && ((rev && f.sliced?.from_rev === rev.id) || (f.path.split("/").pop() ?? "").toLowerCase().startsWith(stem)));
  const info = sheet?.info;
  const t = props.tools;
  return (
    <div className={overlayClass(full)} onClick={props.onClose}>
      <div className="modal project-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={`Project ${name}`}>
        <CloseX full={full} onFull={setFull} />
        <h2>{file?.label || name}</h2>
        <div className="muted small">
          {[file?.label ? name : "", rev ? `${rev.id} on ${rev.branch}` : props.work ? "Working copy" : "", rev ? showWhen(rev.created_at) : "", file ? mb(file.size) : ""].filter(Boolean).join(" · ")}
        </div>
        {(file?.notes || rev?.notes) && <p className="small">{file?.notes || rev?.notes}</p>}

        <div className="sheet-tools">
          {t.openIn && <button className="btn primary" onClick={t.openIn.go}>Open in {t.openIn.name}</button>}
          {t.slice && <button className="btn" onClick={t.slice}>Slice…</button>}
          {t.fit && <button className="btn" onClick={t.fit}>Fit to a printer…</button>}
          {t.view && <button className="btn" onClick={t.view}>3D view</button>}
          {t.show && <button className="btn" onClick={t.show}>Show in folder</button>}
          {t.edit && <button className="btn" onClick={t.edit}>Edit…</button>}
        </div>

        {error && <div className="notice error">{error}</div>}
        {!sheet && !error && <p className="muted">Reading the project…</p>}
        {sheet && (
          <>
            {sheet.problem && <div className="notice">{sheet.problem}</div>}
            {info && (
              <section className="sheet-sec">
                <h3>Set up for</h3>
                <dl className="sheet-facts">
                  <dt>Printer</dt>
                  <dd>{sheet.printer_model ? printerName(sheet.printer_model) : printerName(info.printer) || "Not said"}{sheet.printer_model && info.printer && info.printer !== sheet.printer_model && <span className="muted small"> · preset “{info.printer}”</span>}</dd>
                  {info.nozzle ? <><dt>Nozzle</dt><dd>{info.nozzle} mm</dd></> : null}
                  <dt>Process</dt>
                  <dd>{info.process || "Not said"}</dd>
                  {info.app && <><dt>Saved by</dt><dd>{appName(info.app)}</dd></>}
                  {info.object_settings.length > 0 && <><dt>Own settings</dt><dd className="small">{info.object_settings.slice(0, 6).join(", ")}{info.object_settings.length > 6 ? "…" : ""}</dd></>}
                </dl>
              </section>
            )}
            {info && info.filaments.length > 0 && (
              <section className="sheet-sec">
                <h3>Filaments</h3>
                <ul className="sheet-fils">
                  {info.filaments.map((f, i) => (
                    <li key={i} className={info.used && !info.used[i] ? "muted" : ""}>
                      <span className="sheet-no">{i + 1}</span>
                      <span className="swatch" style={{ background: info.colors[i] || "transparent" }} />
                      <span>{f || info.types[i] || "Filament"}</span>
                      {info.types[i] && <span className="tag">{info.types[i]}</span>}
                      {info.used && !info.used[i] && <span className="small">not used</span>}
                    </li>
                  ))}
                </ul>
                {info.painted && <p className="muted small">Some faces are painted with colors.</p>}
              </section>
            )}
            <section className="sheet-sec">
              <h3>{sheet.plates.length === 1 ? "1 plate" : `${sheet.plates.length} plates`}</h3>
              <div className="sheet-plates">
                {sheet.plates.map((p) => (
                  <div key={p.index} className="sheet-plate">
                    {p.picture ? <img src={p.picture} alt={`Plate ${p.index}`} /> : <div className="sheet-plate-none muted small">No picture</div>}
                    <div className="sheet-plate-text">
                      <b>Plate {p.index}</b>{p.name && <span className="muted"> · {p.name}</span>}
                      <ul className="small">
                        {p.objects.map((o) => (
                          <li key={`${o.name}${o.filament}`}>
                            {o.filament && info?.colors[o.filament - 1] && <span className="swatch small" style={{ background: info.colors[o.filament - 1] }} />}
                            {o.name}{o.count > 1 ? ` ×${o.count}` : ""}
                          </li>
                        ))}
                        {p.objects.length === 0 && <li className="muted">Empty</li>}
                      </ul>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
        <section className="sheet-sec">
          <h3>Sliced from this project</h3>
          {builds.length === 0 && <p className="muted small">None yet.{t.slice ? " Slice it here, or slice it in the slicer and send it to SpoolBook." : ""}</p>}
          {builds.map((f) => (
            <div key={f.path} className="sheet-build">
              <div>
                <b>{f.label || f.path.split("/").pop()}</b>
                <div className="muted small">
                  {[f.sliced?.printer ? printerName(f.sliced.printer) : "", f.sliced?.time_s ? duration(f.sliced.time_s) : "", f.sliced?.total_g ? `${f.sliced.total_g.toFixed(1)} g` : "", rev && f.sliced?.from_rev && f.sliced.from_rev !== rev.id ? `from ${f.sliced.from_rev}` : ""].filter(Boolean).join(" · ")}
                </div>
              </div>
              {t.previewSliced && <button className="btn small-btn" onClick={() => t.previewSliced!(f.path)}>Preview</button>}
              {t.printSliced && f.status !== "failed" && f.status !== "archived" && <button className="btn small-btn primary" onClick={() => t.printSliced!(f.path)}>Print…</button>}
            </div>
          ))}
        </section>
        <div className="modal-foot">
          <button className="btn" onClick={props.onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
