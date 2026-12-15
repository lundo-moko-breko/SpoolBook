import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { printerCode } from "../printerCode";
import type { Artifact, LiveEntry, SlicerInfo, StoredRecord, VaultWork } from "../types";
import { useWorkshop } from "../workshop";
import PrintLauncher from "./PrintLauncher";
import StartPrint from "./StartPrint";

const errText = (e: unknown) => String(e).replace(/^\w*Error: /, "");
function size(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${n} B`;
}

/** The branch a working copy most likely belongs on. */
function branchFor(a: Artifact, w: VaultWork): string {
  const slug = a.folder.split("/").pop() ?? a.id;
  const stem = w.file.replace(/\.3mf$/i, "");
  const from = a.revisions?.find((r) => r.file === w.from);
  if (from) return from.branch;
  if (stem.startsWith(`${slug}_`)) return stem.slice(slug.length + 1).replace(/_r\d+$/, "") || "main";
  return "main";
}

/**
 * Working copies: what you opened in a slicer (the kept files never change)
 * and projects made for a printer. Changed ones can be kept as a revision.
 */
export function WorkCopies(props: {
  a: Artifact;
  slicer?: SlicerInfo;
  stamp: number;
  onSaved: (r: StoredRecord<Artifact>, note: string) => void;
  onPrint: (path: string) => void;
  onView: (file: string) => void;
  onError: (e: string) => void;
}) {
  const a = props.a;
  const [work, setWork] = useState<VaultWork[]>([]);
  const [acting, setActing] = useState<{ w: VaultWork; mode: Mode } | null>(null);
  const [choice, setChoice] = useState<Record<string, Mode>>({});
  const load = useCallback(() => {
    api.vaultWork(a.id).then(setWork).catch(() => {});
  }, [a.id]);
  useEffect(() => {
    load();
    // Saving in the slicer changes the copy: look again now and then, and on coming back.
    const t = window.setInterval(() => document.visibilityState === "visible" && load(), 5000);
    window.addEventListener("focus", load);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("focus", load);
    };
  }, [load, props.stamp]);

  if (!work.length) return null;
  const run = async (f: () => Promise<unknown>) => {
    try {
      await f();
      load();
    } catch (e) {
      props.onError(errText(e));
    }
  };
  /** What can be done with a copy, the likely one first. */
  const modes = (w: VaultWork): Mode[] => {
    const fromRev = !a.link && !!w.from && !!a.revisions?.some((r) => r.file === w.from);
    if (w.kind !== "project" || a.link) return ["discard"];
    if (!w.changed) return fromRev ? ["discard"] : ["keep", "discard"];
    return fromRev ? ["keep", "overwrite", "discard"] : ["keep", "discard"];
  };
  const modeLabel = (m: Mode, w: VaultWork) => (m === "keep" ? "Keep as new revision" : m === "overwrite" ? `Overwrite ${w.from}` : "Throw away");
  return (
    <div className="card vault-work">
      <h3>Working copies</h3>
      <p className="muted small">The Vault opens a copy, so the kept files never change on their own. When you like a copy, keep it as a new revision or overwrite the one it came from.</p>
      <table className="vault-table">
        <tbody>
          {work.map((w) => {
            const ms = modes(w);
            const m = ms.includes(choice[w.file]) ? choice[w.file] : ms[0];
            return (
              <tr key={w.file}>
                <td>
                  <b>{w.file}</b>{" "}
                  {w.kind === "sliced" ? <span className="tag">Sliced</span> : w.changed ? <span className="tag vault-changed">Changed</span> : <span className="tag">Not saved yet</span>}
                  <div className="muted small">{w.note || (w.from ? `From ${w.from}${w.rev ? ` (${w.rev})` : ""}` : "")}</div>
                </td>
                <td className="muted small vault-meta">{size(w.size)}</td>
                <td className="vault-actions">
                  {w.kind === "sliced" && <button className="btn small-btn primary" onClick={() => run(async () => props.onPrint(await api.vaultPath(a.id, w.file, true)))}>Print…</button>}
                  {w.kind !== "sliced" && <button className="btn small-btn" onClick={() => props.onView(w.file)}>3D</button>}
                  {w.kind === "project" && props.slicer && <button className="btn small-btn" onClick={() => run(() => api.vaultWorkOpen(a.id, w.file, props.slicer!.id))}>Open again</button>}
                  <button className="btn small-btn" onClick={() => run(() => api.vaultWorkOpen(a.id, w.file))}>Show</button>
                  <span className="vault-do">
                    {ms.length > 1 ? (
                      <select className="area-filter" aria-label={`What to do with ${w.file}`} value={m} onChange={(e) => setChoice({ ...choice, [w.file]: e.target.value as Mode })}>
                        {ms.map((x) => <option key={x} value={x}>{modeLabel(x, w)}</option>)}
                      </select>
                    ) : null}
                    <button className={`btn small-btn ${m === "discard" ? "" : "primary"}`} onClick={() => setActing({ w, mode: m })}>
                      {ms.length > 1 ? "Go…" : `${modeLabel(m, w)}…`}
                    </button>
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {acting && (
        <WorkAction
          a={a}
          w={acting.w}
          mode={acting.mode}
          onClose={() => setActing(null)}
          onDone={(r, msg) => {
            setActing(null);
            load();
            if (r) props.onSaved(r, msg);
          }}
        />
      )}
    </div>
  );
}

type Mode = "keep" | "overwrite" | "discard";

function WorkAction(props: { a: Artifact; w: VaultWork; mode: Mode; onClose: () => void; onDone: (r: StoredRecord<Artifact> | null, msg: string) => void }) {
  const { a, w, mode } = props;
  const branches = [...new Set(["main", ...Object.keys(a.branches ?? {})])];
  const [branch, setBranch] = useState(() => branchFor(a, w));
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rev = a.revisions?.find((r) => r.file === w.from);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      if (mode === "keep") props.onDone(await api.vaultWorkKeep(a.id, w.file, branch.trim(), notes.trim()), "Kept as the newest revision. The one before it stays, and the working copy is gone.");
      else if (mode === "overwrite") props.onDone(await api.vaultWorkOverwrite(a.id, w.file, notes.trim()), `${w.from} now holds your changes. The file it replaced is in the model's .spoolbook/trash folder for 30 days.`);
      else {
        await api.vaultWorkDiscard(a.id, w.file);
        props.onDone(null, "");
      }
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  const title = mode === "keep" ? `Keep ${w.file}` : mode === "overwrite" ? `Overwrite ${w.from}` : `Throw away ${w.file}`;
  return (
    <div className="overlay center" onClick={busy ? undefined : props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        {mode === "keep" && <p className="muted">It becomes the newest on its branch. The one before stays, renamed with its revision number.</p>}
        {mode === "overwrite" && (
          <div className="notice">
            Your changes replace {w.from}{rev ? ` (revision ${rev.id})` : ""} in place, for every computer that uses this model store. No new revision is made; the revision notes that it was changed. The old file goes to the model's .spoolbook/trash folder and stays there for 30 days.
          </div>
        )}
        {mode === "discard" && <p>The working copy is deleted{w.changed && w.kind === "project" ? ", with the changes you saved in it" : ""}. Kept files aren't touched.</p>}
        {error && <div className="notice error">{error}</div>}
        {mode !== "discard" && (
          <div className="form-grid">
            {mode === "keep" && (
              <label className="field">
                <span>Branch</span>
                <input list="vault-keep-branches" value={branch} onChange={(e) => setBranch(e.target.value)} />
                <datalist id="vault-keep-branches">{branches.map((b) => <option key={b} value={b} />)}</datalist>
                <span className="from">main, a printer code, or a name for a variant</span>
              </label>
            )}
            <label className="field"><span>What changed</span><input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Rotated for fewer supports" /></label>
          </div>
        )}
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={props.onClose}>Cancel</button>
          <button className={`btn ${mode === "keep" ? "primary" : "danger"}`} disabled={busy || (mode === "keep" && !branch.trim())} onClick={go}>
            {busy ? "Working…" : mode === "keep" ? "Keep as revision" : mode === "overwrite" ? "Overwrite" : "Throw away"}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Fits parts (or a kept project) to one of your printers: the Vault makes the
 * project, then the Print setup picks process and filaments and writes the
 * fitted copy into the work folder.
 */
export function FitToPrinter(props: { a: Artifact; parts?: string[]; from?: string; onClose: () => void; onOpened: () => void }) {
  const ws = useWorkshop();
  const printers = ws.companions.map((c) => c.record);
  const [pid, setPid] = useState(printers[0]?.id ?? "");
  const [made, setMade] = useState<{ source: string; output: string; printer: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const p = printers.find((x) => x.id === pid);
  const make = async () => {
    if (!p) return;
    setBusy(true);
    setError(null);
    try {
      const cat = ws.catalog?.printers.find((x) => x.id === p.catalog_id);
      const bv = cat?.build_volume;
      const center: [number, number] = bv ? [bv.x / 2, bv.y / 2] : [128, 128];
      const r = await api.vaultPartsProject(props.a.id, props.parts ?? [], center, printerCode(p.brand, p.model), p.nickname, props.from);
      setMade({ ...r, printer: p.id });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const what = props.from ? props.from.split("/").pop() : `${props.parts?.length ?? 0} part${props.parts?.length === 1 ? "" : "s"}`;
  return (
    <div className="overlay center" onClick={busy ? undefined : props.onClose}>
      <div className={`modal ${made ? "vault-fit-wide" : ""}`} onClick={(e) => e.stopPropagation()}>
        <h2>{props.from ? "Fit to a printer" : "New project for a printer"}</h2>
        {error && <div className="notice error">{error}</div>}
        {!made ? (
          <>
            <p className="muted">
              {props.from
                ? `SpoolBook rewrites a copy of ${what} for the printer you pick, with its process and your filaments. The kept file stays as it is.`
                : `SpoolBook puts ${what} on one plate in a new .3mf, then sets it up for the printer you pick, with its process and your filaments.`}{" "}
              The result goes in the model's working copies, named for the printer model.
            </p>
            {printers.length === 0 ? (
              <div className="notice">Add a printer under My printers first.</div>
            ) : (
              <label className="field">
                <span>Printer</span>
                <select value={pid} onChange={(e) => setPid(e.target.value)}>
                  {printers.map((x) => (
                    <option key={x.id} value={x.id}>{x.nickname} ({printerCode(x.brand, x.model)})</option>
                  ))}
                </select>
              </label>
            )}
            {props.parts && props.parts.length > 1 && <p className="muted small">Each part is placed once per its "how many to print", in rows on the plate. Arrange them in the slicer if they don't fit.</p>}
            <div className="modal-foot">
              <button className="btn" disabled={busy} onClick={props.onClose}>Cancel</button>
              <button className="btn primary" disabled={busy || !p} onClick={make}>{busy ? "Making it…" : "Next: process and filaments"}</button>
            </div>
          </>
        ) : (
          <>
            <PrintLauncher initialSource={made.source} printerId={made.printer} output={made.output} onOpened={props.onOpened} />
            <div className="modal-foot">
              <button className="btn" onClick={props.onClose}>Close</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** Opens Start print for a sliced file, on a printer SpoolBook can print to. */
export function PrintSliced(props: { path: string; onClose: () => void; onStarted: (msg: string) => void }) {
  const ws = useWorkshop();
  const [entry, setEntry] = useState<LiveEntry | null | undefined>(undefined);
  useEffect(() => {
    const name = props.path.split(/[\\/]/).pop() ?? "";
    api
      .printersLive()
      .then((all) => {
        const ok = all.filter((e) => e.live.control === "anycubic" || e.live.control === "bambu");
        // The printer whose model code is in the file name, else the first one.
        const named = ok.find((e) => {
          const c = ws.companions.find((x) => x.record.id === e.id)?.record;
          return c && name.includes(`_${printerCode(c.brand, c.model)}`);
        });
        setEntry(named ?? ok[0] ?? null);
      })
      .catch(() => setEntry(null));
  }, [props.path]);
  const printer = entry ? ws.companions.find((c) => c.record.id === entry.id)?.record : undefined;
  if (entry === undefined) return null;
  if (!entry || !printer) {
    return (
      <div className="overlay center" onClick={props.onClose}>
        <div className="modal" onClick={(e) => e.stopPropagation()}>
          <h2>Print</h2>
          <p>None of your printers can take a print from SpoolBook yet. Connect one under My printers (Anycubic LAN Mode, or Bambu LAN Only with Developer Mode).</p>
          <div className="modal-foot"><button className="btn" onClick={props.onClose}>Close</button></div>
        </div>
      </div>
    );
  }
  return <StartPrint entry={entry} printer={printer} file={props.path} onClose={props.onClose} onStarted={props.onStarted} />;
}
