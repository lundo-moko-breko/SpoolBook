import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { printerCode } from "../printerCode";
import type { Artifact, LiveEntry, QueuedJob, SlicedFile, SlicerInfo, StoredRecord, VaultWork } from "../types";
import { inHub } from "../api";
import { duration } from "../pages/Monitor";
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
  onPrint: (path: string, work: boolean) => void;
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
                  {w.kind === "sliced" && <button className="btn small-btn primary" onClick={() => props.onPrint(w.file, true)}>Print…</button>}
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

/**
 * Opens Start print for a sliced file kept with a model, on a printer SpoolBook
 * can print to. On a phone the file goes into that printer's queue on the
 * computer that holds the model store, and the card starts it from there.
 */
export function PrintSliced(props: { artifact: string; path: string; work?: boolean; onClose: () => void; onStarted: (msg: string) => void }) {
  const ws = useWorkshop();
  const [list, setList] = useState<LiveEntry[] | null>(null);
  const [pick, setPick] = useState("");
  const [go, setGo] = useState<{ entry: LiveEntry; file?: string; pending?: QueuedJob } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const name = props.path.split(/[\\/]/).pop() ?? "";
    Promise.all([api.printersLive(), api.vaultSlicedInfo(props.artifact, props.path, props.work).catch(() => null)])
      .then(([all, info]) => {
        const ok = all.filter((e) => e.live.control === "anycubic" || e.live.control === "bambu");
        const rec = (e: LiveEntry) => ws.companions.find((x) => x.record.id === e.id)?.record;
        // The printer the file was sliced for: its model code in the name, or its model in the file.
        const named =
          ok.find((e) => {
            const c = rec(e);
            return c && name.includes(`_${printerCode(c.brand, c.model)}`);
          }) ??
          ok.find((e) => {
            const c = rec(e);
            return c && info?.printer && info.printer.toLowerCase().includes(c.model.toLowerCase());
          });
        setList(ok);
        setPick((named ?? ok[0])?.id ?? "");
      })
      .catch(() => setList([]));
  }, [props.artifact, props.path]);

  const open = async () => {
    const entry = list?.find((e) => e.id === pick);
    if (!entry) return;
    setBusy(true);
    setError(null);
    try {
      if (!inHub) {
        setGo({ entry, file: await api.vaultPath(props.artifact, props.path, props.work) });
      } else {
        const job = await api.vaultSlicedQueue(entry.id, props.artifact, props.path, props.work);
        const q = await api.printerQueue(entry.id);
        const pending = q.find((j) => j.job === job);
        if (!pending) throw new Error("The file didn't reach the queue.");
        setGo({ entry, pending });
      }
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  // On the computer, skip the picker when there's only one printer.
  useEffect(() => {
    if (!inHub && list?.length === 1 && pick && !go) open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, pick]);

  if (go) {
    const printer = ws.companions.find((c) => c.record.id === go.entry.id)?.record;
    if (printer) return <StartPrint entry={go.entry} printer={printer} file={go.file} pending={go.pending} onClose={props.onClose} onStarted={props.onStarted} />;
  }
  if (list === null) return null;
  return (
    <div className="overlay center" onClick={busy ? undefined : props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Print {props.path.split("/").pop()}</h2>
        {error && <div className="notice error">{error}</div>}
        {list.length === 0 ? (
          <p>None of your printers can take a print from SpoolBook yet. Connect one under My printers (Anycubic LAN Mode, or Bambu LAN Only with Developer Mode).</p>
        ) : (
          <label className="field">
            <span>Printer</span>
            <select value={pick} onChange={(e) => setPick(e.target.value)}>
              {list.map((e) => (
                <option key={e.id} value={e.id}>{e.nickname}{e.live.online ? (e.live.state === "printing" || e.live.state === "paused" ? " (busy)" : "") : " (offline)"}</option>
              ))}
            </select>
            {inHub && <span className="from">It goes into this printer's queue, and you choose slots and options next.</span>}
          </label>
        )}
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={props.onClose}>Cancel</button>
          {list.length > 0 && <button className="btn primary" disabled={busy || !pick} onClick={open}>{busy ? "Opening…" : "Next"}</button>}
        </div>
      </div>
    </div>
  );
}

/** Time, grams and a picture of each sliced file, with a big Print button. */
export function ReadyToPrint(props: { a: Artifact; canPrint: boolean; stamp: number; onPrint: (path: string, work: boolean) => void }) {
  const [work, setWork] = useState<VaultWork[]>([]);
  useEffect(() => {
    let gone = false;
    const load = () => api.vaultWork(props.a.id).then((w) => !gone && setWork(w)).catch(() => {});
    load();
    const t = window.setInterval(() => document.visibilityState === "visible" && load(), 8000);
    return () => {
      gone = true;
      window.clearInterval(t);
    };
  }, [props.a.id, props.stamp]);
  const kept = props.a.files.filter((f) => f.role === "sliced").map((f) => ({ path: f.path, work: false }));
  const fresh = work.filter((w) => w.kind === "sliced").map((w) => ({ path: w.file, work: true }));
  const all = [...fresh, ...kept];
  if (!all.length) return null;
  return (
    <div className="card vault-ready">
      <h3>Ready to print</h3>
      <div className="vault-ready-list">
        {all.map((f) => (
          <SlicedRow key={`${f.work}:${f.path}`} id={props.a.id} path={f.path} work={f.work} canPrint={props.canPrint} onPrint={() => props.onPrint(f.path, f.work)} />
        ))}
      </div>
    </div>
  );
}

function SlicedRow(props: { id: string; path: string; work: boolean; canPrint: boolean; onPrint: () => void }) {
  const [info, setInfo] = useState<SlicedFile | null | undefined>(undefined);
  useEffect(() => {
    let gone = false;
    api.vaultSlicedInfo(props.id, props.path, props.work).then((i) => !gone && setInfo(i)).catch(() => !gone && setInfo(null));
    return () => {
      gone = true;
    };
  }, [props.id, props.path, props.work]);
  const name = props.path.split("/").pop() ?? props.path;
  const facts = info
    ? [info.printer ?? "", info.plate ? `plate ${info.plate}` : "", info.time_s ? duration(info.time_s) : "", info.total_g ? `${info.total_g.toFixed(1)} g` : ""].filter(Boolean).join(" · ")
    : "";
  return (
    <div className="vault-ready-row">
      {info?.thumbnail ? <img src={info.thumbnail} alt="" /> : <span className="vault-noimg">▱</span>}
      <div className="vault-ready-text">
        <b>{name}</b>
        {props.work && <span className="tag">Working copy</span>}
        <div className="muted small">{info === undefined ? "Reading…" : info === null ? "Couldn't read the file's details." : facts}</div>
        {info && info.filaments.length > 0 && (
          <div className="vault-ready-fils">
            {info.filaments.map((f) => (
              <span key={f.index} className="small" title={`Filament ${f.index + 1}`}>
                <span className="live-swatch" style={{ background: f.color || "var(--line)" }} /> {f.material ?? ""}{f.grams ? ` ${f.grams.toFixed(1)} g` : ""}
              </span>
            ))}
          </div>
        )}
      </div>
      {props.canPrint && <button className="btn primary" onClick={props.onPrint}>Print…</button>}
    </div>
  );
}
