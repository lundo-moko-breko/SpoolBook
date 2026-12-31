import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { printerCode } from "../printerCode";
import type { Artifact, LiveEntry, QueuedJob, SlicedFile, SlicePlateStats, SliceStatus, SlicerInfo, StoredRecord, VaultDraft, VaultWork } from "../types";
import { inHub, onJoinedComputer } from "../api";
import { duration } from "../pages/Monitor";
import { fitsPrinter, printerName } from "../printFit";
import { useWorkshop } from "../workshop";
import { underMaintenance } from "../tickets";
import { feedsOf, isAt, slotActive, slotLabel, spoolColor } from "../spools";
import { materialOf } from "../supports";
import PrintLauncher from "./PrintLauncher";
import StartPrint from "./StartPrint";
import CloseX from "./CloseX";
import { slicerOpenedToast } from "../homeMonitor.pure";
import { readBoolPref, visibleReadyToPrint, writeBoolPref } from "../partB.pure";
import { fitProjectRoute } from "../hubRoutes.pure";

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
  /** This computer gets its library from a Hub. */
  joined?: boolean;
  stamp: number;
  onSaved: (r: StoredRecord<Artifact>, note: string) => void;
  onPrint: (path: string, work: boolean) => void;
  onSlice?: (file: string) => void;
  onView: (file: string) => void;
  onError: (e: string) => void;
}) {
  const a = props.a;
  const [work, setWork] = useState<VaultWork[]>([]);
  const [drafts, setDrafts] = useState<VaultDraft[] | null>(null);
  const [acting, setActing] = useState<{ w: VaultWork; mode: Mode; draft?: VaultDraft } | null>(null);
  const [choice, setChoice] = useState<Record<string, Mode>>({});
  const load = useCallback(() => {
    api.vaultWork(a.id).then(setWork).catch(() => {});
    // Not known while the Hub is away.
    api.vaultDrafts(a.id).then(setDrafts).catch(() => setDrafts(null));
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

  const others = (drafts ?? []).filter((d) => !d.mine);
  const mine = work.filter((w) => w.here && w.changed && w.kind === "project");
  /** The Hub has this copy's changes. A backup that was used or thrown away elsewhere is gone there. */
  const safe = (w: VaultWork) => !!w.backed_up && (!drafts || drafts.some((d) => d.mine && d.file === w.file));
  if (!work.length && !others.length) return null;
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
    // The Hub's own copies are looked after there; this computer can only keep one.
    if (props.joined && !w.here) return w.kind === "project" && !a.link && w.changed ? ["keep"] : [];
    const fromRev = !a.link && !!w.from && !!a.revisions?.some((r) => r.file === w.from);
    if (w.kind !== "project" || a.link) return ["discard"];
    if (!w.changed) return fromRev ? ["discard"] : ["keep", "discard"];
    return fromRev && !w.here ? ["keep", "overwrite", "discard"] : ["keep", "discard"];
  };
  const modeLabel = (m: Mode, w: VaultWork) => (m === "keep" ? "Keep as new revision" : m === "overwrite" ? `Overwrite ${w.from}` : "Throw away");
  return (
    <div className="card vault-work">
      <h3>Working copies</h3>
      <p className="muted small">The Vault opens a copy, so the kept files never change on their own. When you like a copy, keep it as a new revision{props.joined ? ": SpoolBook sends it to the Hub" : " or overwrite the one it came from"}.</p>
      {mine.length > 0 && (
        <div className="notice" role="note">
          <b>Your changes aren't a revision yet.</b>{" "}
          {mine.every(safe)
            ? "The Hub has a backup of them, in case something happens to this computer."
            : mine.some((w) => w.backed_up && !safe(w))
              ? "The Hub's backup was kept as a revision or thrown away on another computer. SpoolBook makes a new one when you save again."
              : "The Hub gets a backup soon after you save."}{" "}
          When you're done, choose <b>Keep as new revision</b>.
        </div>
      )}
      {work.length > 0 && <table className="vault-table">
        <tbody>
          {work.map((w) => {
            const ms = modes(w);
            const m = ms.includes(choice[w.file]) ? choice[w.file] : ms[0];
            return (
              <tr key={`${w.here ? "here" : ""}/${w.file}`}>
                <td>
                  <b>{w.file}</b>{" "}
                  {props.joined && <><span className="tag">{w.here ? "On this computer" : "On the Hub"}</span>{" "}</>}
                  {w.kind === "sliced" ? <span className="tag">Sliced</span> : w.changed ? <span className="tag vault-changed">Changed</span> : <span className="tag">Not saved yet</span>}
                  {mine.includes(w) && <>{" "}<span className="tag">{safe(w) ? "Backed up" : "Not backed up"}</span></>}
                  <div className="muted small">{w.note || (w.from ? `From ${w.from}${w.rev ? ` (${w.rev})` : ""}` : "")}</div>
                </td>
                <td className="muted small vault-meta">{size(w.size)}</td>
                <td className="vault-actions">
                  {w.kind === "sliced" && !w.here && <button className="btn small-btn primary" onClick={() => props.onPrint(w.file, true)}>Print…</button>}
                  {w.kind !== "sliced" && !w.here && <button className="btn small-btn" onClick={() => props.onView(w.file)}>3D</button>}
                  {w.kind === "project" && props.slicer && <button className="btn small-btn" onClick={() => run(() => api.vaultWorkOpen(a.id, w.file, props.slicer!.id, w.here))}>{props.joined && !w.here ? `Open in ${props.slicer.name}` : "Open again"}</button>}
                  {w.kind === "project" && !w.here && props.onSlice && <button className="btn small-btn" onClick={() => props.onSlice!(w.file)}>Slice…</button>}
                  {(!props.joined || w.here) && <button className="btn small-btn" onClick={() => run(() => api.vaultWorkOpen(a.id, w.file, undefined, w.here))}>Show</button>}
                  {ms.length > 0 && <span className="vault-do">
                    {ms.length > 1 ? (
                      <select className="area-filter" aria-label={`What to do with ${w.file}`} value={m} onChange={(e) => setChoice({ ...choice, [w.file]: e.target.value as Mode })}>
                        {ms.map((x) => <option key={x} value={x}>{modeLabel(x, w)}</option>)}
                      </select>
                    ) : null}
                    <button className={`btn small-btn ${m === "discard" ? "" : "primary"}`} onClick={() => setActing({ w, mode: m })}>
                      {ms.length > 1 ? "Go…" : `${modeLabel(m, w)}…`}
                    </button>
                  </span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>}
      {others.length > 0 && (
        <>
          <h4>Open on other computers</h4>
          <p className="muted small">These are backups of copies someone is still working on. Keep one as a new revision if its computer has a problem or isn't at hand.</p>
          <table className="vault-table">
            <tbody>
              {others.map((d) => {
                const w: VaultWork = { file: d.file, from: d.from, rev: null, changed: true, size: d.size, note: "", kind: "project" };
                return (
                  <tr key={`${d.device}/${d.file}`}>
                    <td>
                      <b>{d.file}</b> <span className="tag">Open on {d.computer || "another computer"}</span>
                      <div className="muted small">Backed up {new Date(d.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}{d.from ? ` · From ${d.from}` : ""}</div>
                    </td>
                    <td className="muted small vault-meta">{size(d.size)}</td>
                    <td className="vault-actions">
                      {!props.joined && <button className="btn small-btn" onClick={() => setActing({ w, mode: "discard", draft: d })}>Throw away…</button>}
                      {!a.link && <button className="btn small-btn" onClick={() => setActing({ w, mode: "keep", draft: d })}>Keep as new revision…</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
      {acting && (
        <WorkAction
          a={a}
          w={acting.w}
          draft={acting.draft}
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

/** On a computer connected to a Hub: which models have changes here that aren't a revision yet. */
export function UnsentCopies(props: { titleOf: (id: string) => string | undefined; onOpen: (id: string) => void }) {
  const [list, setList] = useState<{ id: string; file: string; backed_up: boolean }[]>([]);
  useEffect(() => {
    const load = () => api.vaultUnsent().then(setList).catch(() => {});
    load();
    const t = window.setInterval(() => document.visibilityState === "visible" && load(), 15000);
    window.addEventListener("focus", load);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("focus", load);
    };
  }, []);
  if (!list.length) return null;
  const ids = [...new Set(list.map((w) => w.id))];
  return (
    <div className="notice" role="note">
      <b>{list.length === 1 ? "A changed working copy on this computer isn't a revision yet." : `${list.length} changed working copies on this computer aren't revisions yet.`}</b>{" "}
      {list.every((w) => w.backed_up) ? "The Hub has a backup." : "Not everything is backed up to the Hub yet."}{" "}
      When you're done, open the model and keep {list.length === 1 ? "it" : "them"} as a new revision:{" "}
      {ids.map((id, i) => {
        const title = props.titleOf(id);
        return <span key={id}>{i > 0 && ", "}{title ? <button type="button" className="linkish" onClick={() => props.onOpen(id)}>{title}</button> : `${id} (no longer in the Vault)`}</span>;
      })}
    </div>
  );
}

type Mode = "keep" | "overwrite" | "discard";

function WorkAction(props: { a: Artifact; w: VaultWork; mode: Mode; draft?: VaultDraft; onClose: () => void; onDone: (r: StoredRecord<Artifact> | null, msg: string) => void }) {
  const { a, w, mode, draft } = props;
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
      if (draft && mode === "keep") props.onDone(await api.vaultDraftKeep(a.id, draft.device, w.file, branch.trim(), notes.trim()), `Kept the backup from ${draft.computer} as the newest revision. The copy on that computer stays as it is.`);
      else if (draft) {
        await api.vaultDraftDiscard(a.id, draft.device, w.file);
        props.onDone(null, "");
      } else if (mode === "keep") props.onDone(await api.vaultWorkKeep(a.id, w.file, branch.trim(), notes.trim(), w.here), "Kept as the newest revision. The one before it stays, and the working copy is gone.");
      else if (mode === "overwrite") props.onDone(await api.vaultWorkOverwrite(a.id, w.file, notes.trim()), `${w.from} now holds your changes. The file it replaced is in the model's .spoolbook/trash folder for 30 days.`);
      else {
        await api.vaultWorkDiscard(a.id, w.file, w.here);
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
        <CloseX />
        <h2>{title}</h2>
        {mode === "keep" && <p className="muted">It becomes the newest on its branch. The one before stays, renamed with its revision number.</p>}
        {mode === "overwrite" && (
          <div className="notice">
            Your changes replace {w.from}{rev ? ` (revision ${rev.id})` : ""} in place, for every computer that uses this model store. No new revision is made; the revision notes that it was changed. The old file goes to the model's .spoolbook/trash folder and stays there for 30 days.
          </div>
        )}
        {draft && mode === "keep" && <p className="muted">This is the last backup from {draft.computer}, from {new Date(draft.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}. Anything saved there after that isn't in it. The copy on {draft.computer} stays as it is.</p>}
        {draft && mode === "discard" && <p>The backup on the Hub is deleted. The copy on {draft.computer} isn't touched, and it's backed up again the next time it's saved there.</p>}
        {!draft && mode === "discard" && <p>The working copy is deleted{w.changed && w.kind === "project" ? ", with the changes you saved in it" : ""}. Kept files aren't touched.</p>}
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
export function FitToPrinter(props: { a: Artifact; parts?: string[]; from?: string; printerId?: string; joined?: boolean; onClose: () => void; onOpened: (note?: string) => void; onKept?: (r: StoredRecord<Artifact>) => void; onSlice?: (file: string) => void }) {
  const ws = useWorkshop();
  const printers = ws.companions.map((c) => c.record);
  const [pid, setPid] = useState(props.printerId ?? printers[0]?.id ?? "");
  const [made, setMade] = useState<{ source: string; output: string; printer: string; rebuilt?: string[]; plates?: number; notes?: string[]; here?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const p = printers.find((x) => x.id === pid);
  // The printer's feeding slots with a spool in them, in its order: project filament N is slot N.
  const loaded = p
    ? feedsOf(p).flatMap((f) =>
        Array.from({ length: f.slots }, (_, i) => i + 1)
          .filter((slot) => slotActive(p, f, slot))
          .flatMap((slot) => {
            const sp = ws.spools.map((x) => x.record).find((x) => !x.emptied && isAt(x, p, f.id, slot));
            if (!sp) return [];
            const r = ws.reagentById.get(sp.reagent_id)?.reagent;
            const name = `${r ? `${r.brand} ${r.name}` : sp.reagent_id} ${sp.color ?? ""}`.trim();
            return [{ label: slotLabel(p, f.id, slot) || `${f.name} ${slot}`, name, color: spoolColor(ws.stash, sp).hex || "#FFFFFF", material: materialOf(r) || "PLA" }];
          }),
      )
    : [];
  // Which slot prints each part (1-based); a part not picked prints with slot 1.
  const [picks, setPicks] = useState<Record<string, number>>({});
  const partList = (props.parts ?? []).map((path) => ({ path, name: props.a.parts?.find((x) => x.path === path)?.name ?? path.split("/").pop() ?? path }));
  const totalParts = (props.parts ?? []).reduce((n, path) => n + (props.a.parts?.find((x) => x.path === path)?.qty ?? 1), 0);
  const pickFor = (path: string) => Math.min(picks[path] ?? 1, Math.max(1, loaded.length));
  const make = async () => {
    if (!p) return;
    const isJoined = props.joined ?? (await onJoinedComputer());
    const route = fitProjectRoute(isJoined, Boolean(props.from));
    setBusy(true);
    setError(null);
    try {
      if (route === "hub_copy_fit") {
        const r = await api.hubCopyFit(props.a.id, props.from!, printerCode(p.brand, p.model), p.nickname, p.id);
        setMade({ ...r, printer: p.id, here: true });
      } else {
        const cat = ws.catalog?.printers.find((x) => x.id === p.catalog_id);
        const bv = cat?.build_volume;
        const center: [number, number] = bv ? [bv.x / 2, bv.y / 2] : [128, 128];
        const bed = bv ? { x: bv.x, y: bv.y, z: bv.z } : undefined;
        const round = cat?.structure === "delta";
        const slots = props.from ? [] : loaded.map((x) => ({ color: x.color, material: x.material, name: x.name }));
        const extruders = slots.length ? Object.fromEntries(partList.map((x) => [x.path, pickFor(x.path)])) : {};
        if (route === "hub_parts_fit") {
          const r = await api.hubPartsFit(props.a.id, props.parts ?? [], center, printerCode(p.brand, p.model), p.nickname, p.id, slots, extruders, bed, round);
          setMade({ ...r, printer: p.id, here: true });
        } else {
          const r = await api.vaultPartsProject(props.a.id, props.parts ?? [], center, printerCode(p.brand, p.model), p.nickname, props.from, p.id, slots, extruders, bed, round);
          setMade({ ...r, printer: p.id, here: false });
        }
      }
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
        <CloseX />
        <h2>{props.from ? "Fit to a printer" : "New project for a printer"}</h2>
        {error && <div className="notice error">{error}</div>}
        {!made ? (
          <>
            <p className="muted">
              {props.from
                ? `SpoolBook rewrites a copy of ${what} for the printer you pick, with your filaments. The file's own print settings stay unless you choose others. The kept file stays as it is.`
                : `SpoolBook arranges ${what} onto as many plates as needed in a new .3mf, then sets it up for the printer you pick, with its process and your filaments.`}{" "}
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
            {!props.from && partList.length > 0 && loaded.length > 1 && (
              <div className="vault-fit-slots">
                <h3>Filament for each part</h3>
                <p className="muted small">What's loaded in {p?.nickname} now. Change it in the next step if you load something else.</p>
                {partList.map((x) => {
                  const k = pickFor(x.path);
                  return (
                    <label key={x.path} className="field vault-fit-slot">
                      <span><span className="vault-fit-dot" style={{ background: loaded[k - 1]?.color }} /> {x.name}</span>
                      <select value={k} onChange={(e) => setPicks({ ...picks, [x.path]: Number(e.target.value) })}>
                        {loaded.map((l, i) => (
                          <option key={i} value={i + 1}>{l.label}: {l.name}</option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              </div>
            )}
            {!props.from && partList.length > 0 && loaded.length === 1 && <p className="muted small">Everything prints with {loaded[0].name} ({loaded[0].label}).</p>}
            {props.parts && (props.parts.length > 1 || totalParts > 1) && <p className="muted small">Each part is placed once per its "how many to print", spread across as many plates as needed for this printer's bed.</p>}
            <div className="modal-foot">
              <button className="btn" disabled={busy} onClick={props.onClose}>Cancel</button>
              <button className="btn primary" disabled={busy || !p} onClick={make}>{busy ? "Making it…" : "Next: process and filaments"}</button>
            </div>
          </>
        ) : (
          <>
            {(made.rebuilt?.length ?? 0) > 0 && (
              <div className="notice">Mesh rebuilt from the updated STEP ({made.rebuilt!.join(", ")}).</div>
            )}
            {!props.from && made.plates != null && (
              <div className="notice">
                {totalParts} {totalParts === 1 ? "part" : "parts"} on {made.plates} {made.plates === 1 ? "plate" : "plates"}.
              </div>
            )}
            {(made.notes ?? []).map((n) => (
              <div key={n} className="notice">{n}</div>
            ))}
            <PrintLauncher
              initialSource={made.source}
              printerId={made.printer}
              output={made.output}
              onOpened={async (file, attention, slicer, opened) => {
                const fileName = file.split(/[\\/]/).pop() ?? file;
                if (!opened && p) {
                  // Saved to the Vault only: keep it as that printer's project (its own branch).
                  const branch = printerCode(p.brand, p.model).toLowerCase();
                  try {
                    const r = await api.vaultWorkKeep(props.a.id, fileName, branch, `Set up for ${p.nickname}`, !!made.here);
                    props.onKept?.(r);
                    const kept = r.record.revisions?.filter((x) => x.branch === branch).slice(-1)[0]?.file ?? r.record.revisions?.slice(-1)[0]?.file;
                    props.onOpened(`Saved the project for ${p.nickname} to Projects and revisions (branch ${branch}). ${props.onSlice && kept ? "Slicing it next." : "Use Slice… or Open in the slicer from there."}${attention.length ? ` Check: ${attention.join(" ")}` : ""}`);
                    props.onClose();
                    if (props.onSlice && kept) props.onSlice(kept);
                  } catch (e) {
                    setError(`It was written, but not kept in Projects and revisions: ${errText(e)}. It's under Working copies.`);
                    props.onOpened();
                  }
                  return;
                }
                // Handed off to the slicer: close the print-setup sheet and show a toast.
                props.onOpened(slicerOpenedToast(slicer, attention));
                props.onClose();
              }}
            />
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
  const isMaint = (id: string) => underMaintenance(id, ws.tickets);
  useEffect(() => {
    const name = props.path.split(/[\\/]/).pop() ?? "";
    Promise.all([api.printersLive(), api.vaultSlicedInfo(props.artifact, props.path, props.work).catch(() => null)])
      .then(([all, info]) => {
        const ok = all.filter((e) => e.live.control === "anycubic" || e.live.control === "bambu");
        const healthy = ok.filter((e) => !underMaintenance(e.id, ws.tickets));
        const rec = (e: LiveEntry) => ws.companions.find((x) => x.record.id === e.id)?.record;
        // The printer the file was sliced for: its model code in the name, or its model in the file.
        const named =
          healthy.find((e) => {
            const c = rec(e);
            return c && name.includes(`_${printerCode(c.brand, c.model)}`);
          }) ??
          healthy.find((e) => {
            const c = rec(e);
            return c && info?.printer && fitsPrinter(info.printer, c.brand, c.model);
          });
        setList(ok);
        setPick((named ?? healthy[0])?.id ?? "");
      })
      .catch(() => setList([]));
  }, [props.artifact, props.path]);

  const open = async () => {
    const entry = list?.find((e) => e.id === pick);
    if (!entry) return;
    setBusy(true);
    setError(null);
    try {
      // The file is on the Hub when this is a phone, or a computer connected to it.
      if (!inHub && !(await onJoinedComputer())) {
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
  // On the computer, skip the picker when there's only one healthy printer.
  useEffect(() => {
    if (!inHub && list?.length === 1 && pick && !isMaint(pick) && !go) open();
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
        <CloseX />
        <h2>Print {props.path.split("/").pop()}</h2>
        {error && <div className="notice error">{error}</div>}
        {list.length === 0 ? (
          <p>None of your printers can take a print from SpoolBook yet. Connect one under My printers (Anycubic LAN Mode, or Bambu LAN Only with Developer Mode).</p>
        ) : (
          <label className="field">
            <span>Printer</span>
            <select value={pick} onChange={(e) => setPick(e.target.value)}>
              {!pick && <option value="" disabled>No available printer</option>}
              {list.map((e) => {
                const maint = isMaint(e.id);
                const status = maint
                  ? " (Under Maintenance)"
                  : e.live.online
                    ? e.live.state === "printing" || e.live.state === "paused"
                      ? " (busy)"
                      : ""
                    : " (offline)";
                return (
                  <option key={e.id} value={e.id} disabled={maint}>
                    {e.nickname}{status}
                  </option>
                );
              })}
            </select>
            {!pick && <span className="from">All compatible printers are under maintenance.</span>}
            {pick && inHub && <span className="from">It goes into this printer's queue, and you choose slots and options next.</span>}
          </label>
        )}
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={props.onClose}>Cancel</button>
          {list.length > 0 && <button className="btn primary" disabled={busy || !pick || isMaint(pick)} onClick={open}>{busy ? "Opening…" : "Next"}</button>}
        </div>
      </div>
    </div>
  );
}

/** One sliced file and what it was sliced for. */
type Ready = { path: string; work: boolean; info: SlicedFile | null | undefined; stale: string };

/**
 * Sliced files grouped by the printer they were made for, with a big Print
 * button, and the printers nothing has been sliced for yet.
 */
const READY_EXPANDED_KEY = "spoolbook.vault.readyExpanded";

export function ReadyToPrint(props: { a: Artifact; canPrint: boolean; stamp: number; justSliced?: string | null; fitDisabledReason?: string; onPrint: (path: string, work: boolean) => void; onPreview?: (path: string, work: boolean) => void; onFit?: (printer: string) => void; onEdit?: (path: string) => void }) {
  const ws = useWorkshop();
  const a = props.a;
  const [work, setWork] = useState<VaultWork[]>([]);
  const [infos, setInfos] = useState<Record<string, SlicedFile | null>>({});
  const [expanded, setExpanded] = useState<boolean>(() => readBoolPref(READY_EXPANDED_KEY, false));
  const toggleExpanded = () => {
    setExpanded((prev) => {
      const next = !prev;
      writeBoolPref(READY_EXPANDED_KEY, next);
      return next;
    });
  };
  useEffect(() => {
    let gone = false;
    const load = () => api.vaultWork(a.id).then((w) => !gone && setWork(w)).catch(() => {});
    load();
    const t = window.setInterval(() => document.visibilityState === "visible" && load(), 8000);
    return () => {
      gone = true;
      window.clearInterval(t);
    };
  }, [a.id, props.stamp]);
  const files: { path: string; work: boolean; modified: number }[] = [
    ...work.filter((w) => w.kind === "sliced").map((w, i) => ({ path: w.file, work: true, modified: Date.now() - i })),
    ...a.files.filter((f) => f.role === "sliced").map((f, i) => ({
      path: f.path,
      work: false,
      modified: f.sliced?.kept_at ? Date.parse(f.sliced.kept_at) || i : i,
    })),
  ];
  const keyOf = (f: { path: string; work: boolean }) => `${f.work ? "w" : "k"}:${f.path}`;
  const want = files.map(keyOf).join("|");
  useEffect(() => {
    let gone = false;
    for (const f of files) {
      const k = keyOf(f);
      if (k in infos) continue;
      api.vaultSlicedInfo(a.id, f.path, f.work).then((i) => !gone && setInfos((m) => ({ ...m, [k]: i }))).catch(() => !gone && setInfos((m) => ({ ...m, [k]: null })));
    }
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.id, want]);
  if (!files.length) return null;

  /** An older revision than the newest on its branch, or changed since. */
  const staleOf = (path: string): string => {
    const s = a.files.find((f) => f.path === path)?.sliced;
    const r = s?.from_rev ? a.revisions?.find((x) => x.id === s.from_rev) : undefined;
    if (!r) return "";
    const head = a.branches?.[r.branch];
    if (head && head !== r.id) return `Sliced from ${r.id}; ${head} is newer`;
    if (s?.kept_at && r.amended?.some((m) => m.at > s.kept_at!)) return `${r.id} was changed after this was sliced`;
    return "";
  };
  const justName = props.justSliced ? props.justSliced.split(/[\\/]/).pop() : null;
  const rows: (Ready & { modified: number; justSliced: boolean })[] = files.map((f) => ({
    ...f,
    info: infos[keyOf(f)],
    stale: f.work ? "" : staleOf(f.path),
    justSliced: !!justName && (f.path === props.justSliced || f.path.endsWith(`/${justName}`) || f.path === justName),
  }));
  const printers = ws.companions.map((c) => c.record);
  const groupOf = (r: Ready): string => {
    const raw = r.info?.printer ?? a.files.find((f) => f.path === r.path)?.sliced?.printer;
    const p = raw ? printerName(raw) : raw;
    if (!p) return r.info === undefined ? "…" : "Printer unknown";
    const mine = printers.filter((c) => fitsPrinter(p, c.brand, c.model)).map((c) => c.nickname);
    return mine.length ? `${mine.join(", ")} (${p.replace(/\s+\d+(\.\d+)?\s*mm?\s*nozzle$/i, "")})` : `${p} (none of your printers)`;
  };
  const groups = new Map<string, (Ready & { modified: number; justSliced: boolean })[]>();
  for (const r of rows) groups.set(groupOf(r), [...(groups.get(groupOf(r)) ?? []), r]);
  const missing = printers.filter((c) => !rows.some((r) => r.info?.printer && fitsPrinter(r.info.printer, c.brand, c.model)));
  return (
    <div className="card vault-ready">
      <h3>Ready to print</h3>
      {[...groups.entries()].map(([g, rs]) => {
        const sortable = rs.map((r) => ({
          item: r,
          path: r.path,
          stale: Boolean(r.stale),
          working: r.work,
          modified: r.modified,
          justSliced: r.justSliced,
        }));
        const { visible, hidden } = visibleReadyToPrint(sortable, false, 3);
        const renderRow = (r: Ready) => (
          <SlicedRow key={keyOf(r)} r={r} file={r.work ? undefined : a.files.find((f) => f.path === r.path)} canPrint={props.canPrint} onPrint={() => props.onPrint(r.path, r.work)} onPreview={props.onPreview ? () => props.onPreview!(r.path, r.work) : undefined} onEdit={!r.work && props.onEdit ? () => props.onEdit!(r.path) : undefined} />
        );
        return (
          <div key={g} className="vault-ready-group">
            <div className="vault-group-name">For {g}</div>
            <div className="vault-ready-list">
              {visible.map((x) => renderRow(x.item))}
            </div>
            {hidden.length > 0 && (
              <>
                <div className={`slide-collapse${expanded ? " open" : ""}`} aria-hidden={!expanded}>
                  <div className="slide-collapse-inner">
                    <div className="vault-ready-list vault-ready-list-extra">
                      {hidden.map((x) => renderRow(x.item))}
                    </div>
                  </div>
                </div>
                <button type="button" className="btn ghost small vault-show-more" onClick={toggleExpanded}>
                  {expanded ? "Show less" : `Show more (${hidden.length})`}
                </button>
              </>
            )}
          </div>
        );
      })}
      {missing.length > 0 && rows.every((r) => r.info !== undefined) && (
        <div className="vault-ready-missing small">
          {missing.map((c) => (
            <span key={c.id}>
              Not sliced for {c.nickname} yet.
              {props.onFit && <button className="linkish" disabled={!!props.fitDisabledReason} title={props.fitDisabledReason} onClick={() => props.onFit!(c.id)}>Set it up for {c.nickname}…</button>}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function SlicedRow(props: { r: Ready; file?: Artifact["files"][number]; canPrint: boolean; onPrint: () => void; onPreview?: () => void; onEdit?: () => void }) {
  const { r } = props;
  const info = r.info;
  const name = r.path.split("/").pop() ?? r.path;
  const facts = info ? [info.nozzle ? `${info.nozzle} mm nozzle` : "", info.plate ? `plate ${info.plate}` : "", info.time_s ? duration(info.time_s) : "", info.total_g ? `${info.total_g.toFixed(1)} g` : ""].filter(Boolean).join(" · ") : "";
  return (
    <div className="vault-ready-row">
      {info?.thumbnail ? <img src={info.thumbnail} alt="" /> : <span className="vault-noimg">▱</span>}
      <div className="vault-ready-text">
        <b>{props.file?.favorite ? "★ " : ""}{props.file?.label || name}</b>
        {props.file?.label && <span className="muted small"> {name}</span>}
        {r.work && <span className="tag">Working copy</span>}
        {props.file?.status && <span className={`tag vault-fstatus fs-${props.file.status}`}>{fileStatusLabel(props.file.status)}</span>}
        {r.stale && <span className="tag vault-stale" title={r.stale}>Older revision</span>}
        <div className="muted small">{info === undefined ? "Reading…" : info === null ? "Couldn't read the file's details." : facts}</div>
        {r.stale && <div className="small vault-stale-text">{r.stale}.</div>}
        {props.file?.notes && <div className="small vault-desc">{props.file.notes}</div>}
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
      <div className="vault-ready-btns">
        {props.canPrint && <button className="btn primary" disabled={props.file?.status === "archived" || props.file?.status === "failed"} title={props.file?.status === "failed" ? "Marked failed: edit it to print it anyway" : props.file?.status === "archived" ? "Archived: edit it to print it again" : undefined} onClick={props.onPrint}>Print…</button>}
        {props.onPreview && <button className="btn small-btn" onClick={props.onPreview} title="See it layer by layer">Preview</button>}
        {props.onEdit && <button className="btn small-btn" onClick={props.onEdit}>Edit…</button>}
      </div>
    </div>
  );
}

const FILE_STATUS = [
  { value: "", label: "Not set" },
  { value: "tested", label: "Tested" },
  { value: "good", label: "Good" },
  { value: "failed", label: "Failed" },
  { value: "archived", label: "Archived" },
];
export const fileStatusLabel = (s?: string) => FILE_STATUS.find((x) => x.value === (s ?? ""))?.label ?? s ?? "";

/** Label, notes, status and favorite on one of a model's files; rename or delete it. */
export function EditFile(props: { a: Artifact; path: string; onClose: () => void; onSaved: (r: StoredRecord<Artifact>, note: string) => void }) {
  const a = props.a;
  const f = a.files.find((x) => x.path === props.path);
  const name = props.path.split("/").pop() ?? props.path;
  const isRevision = !!f && ["base", "variant", "revision"].includes(f.role);
  const [label, setLabel] = useState(f?.label ?? "");
  const [notes, setNotes] = useState(f?.notes ?? "");
  const [status, setStatus] = useState(f?.status ?? "");
  const [favorite, setFavorite] = useState(!!f?.favorite);
  const [rename, setRename] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  if (!f) return null;
  const rev = isRevision ? a.revisions?.find((r) => r.file === f.path) : undefined;
  const newestOnMain = !!rev && rev.branch === "main" && a.branches?.main === rev.id;
  const isFileLinked = Boolean(f.linked && Object.keys(f.linked).length > 0);
  const canRename = !inHub && !a.link && !isFileLinked;
  const printer = f.sliced?.printer;
  const onlyBuild = f.role === "sliced" && !!printer && a.files.filter((x) => x.role === "sliced" && x.sliced?.printer === printer).length === 1;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.vaultFileEdit(a.id, f.path, { label, notes, status, favorite, ...(canRename && rename.trim() && rename.trim() !== name ? { rename: rename.trim() } : {}) });
      props.onSaved(r, "Saved.");
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      props.onSaved(
        await api.vaultFileDelete(a.id, f.path),
        isFileLinked
          ? `Removed ${name} from this model. Your own file stays where it is.`
          : `${name} is in the model's trash for 30 days. Restore it from All files › Recently deleted.`,
      );
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <div className="overlay center" onClick={busy ? undefined : props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Edit {f.label || name}</h2>
        <p className="muted small vault-path">{f.path}{rev ? ` · revision ${rev.id} on ${rev.branch}` : ""}</p>
        {error && <div className="notice error">{error}</div>}
        {f.sliced && (
          <p className="small muted">
            Sliced for {f.sliced.printer ? printerName(f.sliced.printer) : "an unknown printer"}
            {f.sliced.nozzle ? `, ${f.sliced.nozzle} mm nozzle` : ""}
            {f.sliced.time_s ? `, ${duration(f.sliced.time_s)}` : ""}
            {f.sliced.total_g ? `, ${f.sliced.total_g.toFixed(1)} g` : ""}
            {f.sliced.from_rev ? `, from ${f.sliced.from_rev}` : ""}. These come from the file and can't be changed here.
          </p>
        )}
        <div className="form-grid">
          <label className="field wide">
            <span>File name</span>
            <input value={rename} onChange={(e) => setRename(e.target.value)} disabled={!canRename} />
            {!canRename && (
              <span className="from">
                {inHub
                  ? "Rename files from the computer that keeps the library."
                  : isFileLinked
                    ? "Linked file: your own file stays as it is in your folder."
                    : "Linked model: the file stays as it is in your folder."}
              </span>
            )}
          </label>
          <label className="field wide"><span>Label</span><input value={label} placeholder="Tall version, 0.12 mm detail…" onChange={(e) => setLabel(e.target.value)} /></label>
          <label className="field">
            <span>Status</span>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              {FILE_STATUS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
          <label className="field check-field">
            <span>&nbsp;</span>
            <label className="check"><input type="checkbox" checked={favorite} onChange={(e) => setFavorite(e.target.checked)} /> ★ Use this one first{f.role === "sliced" && printer ? ` for ${printer.replace(/\s+\d+(\.\d+)?\s*mm?\s*nozzle$/i, "")}` : ""}</label>
          </label>
          <label className="field wide"><span>Notes</span><textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Printed great with Inland PLA+, brim needed…" /></label>
        </div>
        {!a.link && !newestOnMain && (
          <div className="vault-danger">
            {!confirmDelete ? (
              <button className="btn danger small-btn" disabled={busy} onClick={() => setConfirmDelete(true)}>{isFileLinked ? "Remove from model…" : "Delete…"}</button>
            ) : (
              <div className="notice">
                {isFileLinked ? (
                  <>Removes only the entry from this model. Your own file stays where it is.{" "}</>
                ) : (
                  <>
                    {rev ? `Revision ${rev.id}'s file goes to the model's trash; the revision stays in the history, marked deleted. ` : `${name} goes to the model's trash. `}
                    {onlyBuild ? `It's the only file sliced for ${printer}. ` : ""}
                    You can restore it for 30 days.{" "}
                  </>
                )}
                <button className="btn danger small-btn" disabled={busy} onClick={remove}>{isFileLinked ? "Remove" : "Delete"}</button>{" "}
                <button className="btn small-btn" disabled={busy} onClick={() => setConfirmDelete(false)}>Keep it</button>
              </div>
            )}
          </div>
        )}
        {newestOnMain && <p className="muted small">This is the newest revision on main, so it can't be deleted.</p>}
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}

/** The model's trash, with a way back. */
export function RecentlyDeleted(props: { a: Artifact; stamp: string; onRestored: (r: StoredRecord<Artifact>) => void; onError: (e: string) => void }) {
  const [list, setList] = useState<{ file: string; from: string; at: string; size: number }[]>([]);
  useEffect(() => {
    api.vaultTrash(props.a.id).then(setList).catch(() => setList([]));
  }, [props.a.id, props.stamp]);
  if (!list.length) return null;
  return (
    <div className="vault-trash">
      <h4>Recently deleted ({list.length})</h4>
      <p className="muted small">Kept for 30 days in the model's .spoolbook/trash folder.</p>
      <table className="vault-table">
        <tbody>
          {list.map((t) => (
            <tr key={t.file}>
              <td className="vault-path">{t.from}</td>
              <td className="muted small vault-meta">{size(t.size)}</td>
              <td className="vault-actions">
                <button className="btn small-btn" onClick={async () => { try { props.onRestored(await api.vaultTrashRestore(props.a.id, t.file)); } catch (e) { props.onError(errText(e)); } }}>Restore</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** "1 h 5 min", "12 min", for a print's time. */
const printTime = (sec: number) => {
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.max(1, m)} min`;
};
const grams = (g: number) => `${g >= 100 ? Math.round(g) : g.toFixed(1)} g`;

/** What each sliced plate takes: time, filament per project filament, and the grams that aren't the model. */
function SlicedPlates(props: { plates: SlicePlateStats[] }) {
  return (
    <table className="vault-slice-plates-table">
      <thead>
        <tr>
          <th>Plate</th>
          <th>Time</th>
          <th>Filament</th>
          <th>Not the model</th>
        </tr>
      </thead>
      <tbody>
        {props.plates.map((p) => {
          const extra = [p.support_g > 0.05 && `supports ${grams(p.support_g)}`, p.tower_g > 0.05 && `prime tower ${grams(p.tower_g)}`, p.flush_g > 0.05 && `flushing ${grams(p.flush_g)}`].filter(Boolean).join(", ");
          return (
            <tr key={p.plate}>
              <td>{p.plate}</td>
              <td>{printTime(p.time_s)}</td>
              <td>
                {grams(p.grams)}
                {p.filaments.length > 1 && <span className="muted small"> ({p.filaments.map((f) => `#${f.id} ${grams(f.grams)}`).join(", ")})</span>}
                {p.cost > 0 && <span className="muted small"> · cost {p.cost.toFixed(2)}</span>}
              </td>
              <td className="muted">{extra || "none"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * Slice a project right here: the slicer's command line slices a copy with
 * the settings the project holds (no presets are changed), and the result is
 * kept in the model's sliced files, ready to print. The page follows the
 * slice (`status`), so this can close while it runs.
 */
export function SliceDialog(props: { a: Artifact; path: string; work: boolean; status: SliceStatus | null; onStarted: (job: string, slicer: string) => void; onCancel: () => void; onClose: () => void; onFilaments?: () => void }) {
  const [slicers, setSlicers] = useState<{ id: string; name: string }[] | null>(null);
  const [slicer, setSlicer] = useState("");
  const [plateMode, setPlateMode] = useState<"all" | "one">("all");
  const [plate, setPlate] = useState(1);
  const [strict, setStrict] = useState(false);
  const [mixTemp, setMixTemp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.vaultSliceSlicers().then((l) => { setSlicers(l); setSlicer(l[0]?.id ?? ""); }).catch((e) => setError(errText(e)));
  }, []);
  const name = props.path.split("/").pop() ?? props.path;
  const s = props.status;
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      props.onStarted(await api.vaultSliceStart(props.a.id, props.path, { work: props.work, plate: plateMode === "one" ? plate : 0, strict, mixTemp, slicer: slicer || undefined }), slicers?.find((x) => x.id === slicer)?.name ?? "the slicer");
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Slice {name}</h2>
        {error && <div className="notice error">{error}</div>}
        {!s ? (
          <>
            <p className="muted">
              The slicer slices a copy with the settings already in this project: its printer, process and filaments. Nothing in your slicer changes, and the project stays as it is. The sliced file goes in this model's sliced files, under Ready to print.
            </p>
            {slicers && slicers.length === 0 && <div className="notice">No slicer here can slice on its own. Install OrcaSlicer, or set where it is in Device Settings › Slicers.</div>}
            {slicers && slicers.length > 1 && (
              <label className="field">
                <span>Slice with</span>
                <select value={slicer} onChange={(e) => setSlicer(e.target.value)}>
                  {slicers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
            )}
            <label className="field">
              <span>Plates</span>
              <span className="vault-slice-plates">
                <select value={plateMode} onChange={(e) => setPlateMode(e.target.value as "all" | "one")}>
                  <option value="all">Every plate</option>
                  <option value="one">One plate</option>
                </select>
                {plateMode === "one" && <input type="number" min={1} max={99} value={plate} onChange={(e) => setPlate(Math.max(1, Math.min(99, Number(e.target.value) || 1)))} aria-label="Plate number" />}
              </span>
            </label>
            <div>
              <label className="check">
                <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} /> Stop if the slicer warns about anything (like a part that needs supports)
              </label>
            </div>
            <div>
              <label className="check">
                <input type="checkbox" checked={mixTemp} onChange={(e) => setMixTemp(e.target.checked)} /> Let filaments with different temperatures print together (one material, like two PETGs, always may)
              </label>
            </div>
            {props.onFilaments && (
              <p className="muted small">
                Loaded something else?{" "}
                <button className="btn small-btn" onClick={props.onFilaments}>Change filaments first…</button>{" "}
                Pick the filament for each slot, save it as a new revision, and it slices that.
              </p>
            )}
            <div className="modal-foot">
              <button className="btn" onClick={props.onClose}>Cancel</button>
              <button className="btn primary" disabled={busy || !slicers?.length} onClick={start}>{busy ? "Starting…" : "Slice"}</button>
            </div>
          </>
        ) : s.state === "running" ? (
          <>
            <p>
              {s.stage || "Slicing"} with {s.slicer || "the slicer"}…{" "}
              <span className="muted">
                {(s.plate_count ?? 0) > 1 && (s.plate ?? 0) > 0 ? `Plate ${s.plate} of ${s.plate_count} · ` : ""}
                {s.percent != null ? `${Math.round(s.percent)}% · ` : ""}
                {clock(s.seconds)}
              </span>
            </p>
            {s.percent != null ? (
              <div className="vault-slice-bar known" role="progressbar" aria-label="Slicing" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(s.percent)}><span style={{ width: `${Math.max(2, s.percent)}%` }} /></div>
            ) : (
              <div className="vault-slice-bar" role="progressbar" aria-label="Slicing"><span /></div>
            )}
            <p className="muted small">You can close this: it keeps slicing, and the sliced file shows under Ready to print when it's done.</p>
            <div className="modal-foot">
              <button className="btn" onClick={props.onCancel}>Stop slicing</button>
              <button className="btn primary" onClick={props.onClose}>Close</button>
            </div>
          </>
        ) : (
          <>
            {s.state === "done" && <div className="notice">Sliced in {clock(s.seconds)}. It's kept as {s.file.split("/").pop()}, under Ready to print.</div>}
            {s.state === "done" && (s.plates?.length ?? 0) > 0 && <SlicedPlates plates={s.plates!} />}
            {s.state === "failed" && <div className="notice error">{s.error}</div>}
            {s.state === "cancelled" && <div className="notice">Stopped. Nothing was kept.</div>}
            {s.warnings.length > 0 && (
              <>
                <p><b>{s.slicer} warned:</b></p>
                <ul className="vault-slice-warn">{s.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
                {s.state === "done" && <p className="muted small">Check these before printing; open the project in the slicer to see where.</p>}
              </>
            )}
            <div className="modal-foot">
              <button className="btn primary" onClick={props.onClose}>Close</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
