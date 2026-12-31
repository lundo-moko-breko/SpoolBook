import { useEffect, useRef, useState } from "react";
import { api, inHub } from "../api";
import { WATCHERS_HUB_ONLY_NOTE } from "../hubRoutes.pure";
import type { VaultCategory, VaultWatcher, VaultWatchers, WatcherPreviewRow } from "../types";
import { showWhen } from "../time";
import CloseX from "./CloseX";
import { CategoryPick, size } from "../pages/Vault";

const errText = (e: unknown) => String(e).replace(/^Error: /, "");

const TOKEN_HELP: Record<string, string> = {
  FilenameNoExt: "File name",
  FilenameWithExt: "File name with extension",
  Ext: "Extension",
  Folder: "Subfolder it was in",
  Category: "Category",
  Subcategory: "Subcategory",
  Ownership: "Ownership",
  WatcherName: "Watcher's name",
  IngestDate: "Date (2026-12-16)",
  IngestDateTime: "Date and time",
  IngestTime: "Time (0715)",
  Counter: "Counter (001)",
};

const TYPE_LABEL: Record<string, string> = { "3mf": ".3mf", stl: ".stl", obj: ".obj", step: ".step", stp: ".stp", zip: ".zip" };

/** Watchers (spec §6f): folders that bring new model files into the Vault on their own. */
export default function WatchersSheet(props: { cats: VaultCategory[]; readOnly?: boolean; onClose: () => void; onTook: () => void }) {
  const [data, setData] = useState<VaultWatchers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<VaultWatcher | "new" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const readOnly = props.readOnly ?? inHub;
  const canEdit = !inHub && !readOnly;

  const load = async () => {
    try {
      setData(await api.vaultWatchers());
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  };
  useEffect(() => {
    load();
    const t = window.setInterval(load, 10000);
    return () => window.clearInterval(t);
  }, []);

  const act = async (id: string, f: () => Promise<unknown>, done?: string) => {
    setBusy(id);
    setError(null);
    setNote(null);
    try {
      await f();
      if (done) setNote(done);
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const whereRuns = (w: VaultWatcher) => {
    if (!data) return "";
    if (w.runs_on === data.device) return "this computer";
    if (data.hub && w.runs_on === data.hub.device) return `${data.hub.name} (the Hub)`;
    return "another computer";
  };

  if (editing && data && canEdit) {
    return (
      <WatcherEditor
        data={data}
        cats={props.cats}
        start={editing === "new" ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={(w, isNew) => {
          setEditing(null);
          setNote(isNew ? `${w.name} is watching ${w.folder_here ?? Object.values(w.folders)[0] ?? "its folder"}.` : `${w.name} saved.`);
          load();
        }}
      />
    );
  }

  return (
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal watchers" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Watchers</h2>
        <p className="muted">A watcher looks in a folder and brings new model files into the Vault on its own: your Downloads, a share someone drops files into, a slicer's export folder. Each one names, sorts and tags what it finds, and can mark it Incoming review so you can check it later.</p>
        {error && <div className="notice error">{error}</div>}
        {note && <div className="notice">{note}</div>}
        {!data && !error && <div className="muted">Loading…</div>}
        {data && data.watchers.length === 0 && <div className="hero watchers-empty"><div className="muted">No watchers yet.</div></div>}
        {data?.watchers.map((w) => {
          const folder = w.folder_here ?? w.folders[w.runs_on] ?? Object.values(w.folders)[0] ?? "";
          const probs = w.problems ?? [];
          return (
            <div key={w.id} className={`card watcher-row st-${w.state}`}>
              <div className="watcher-head">
                <div className="watcher-title">
                  <b>{w.name}</b> <span className={`tag watcher-state`}>{stateLabel(w)}</span>
                  <div className="muted small watcher-path" title={folder}>{folder || "No folder set"}</div>
                  <div className="muted small">
                    Runs on {whereRuns(w)} · {w.mode === "move" ? "moves files in" : "copies files in"}
                    {w.taken ? ` · took ${w.taken}` : ""}
                    {w.last_taken_at ? `, last ${showWhen(w.last_taken_at)}` : ""}
                    {w.status?.waiting ? ` · ${w.status.waiting} waiting to finish copying` : ""}
                  </div>
                  {w.status?.message && <div className="small error-text">{w.status.message}</div>}
                </div>
                {canEdit && (
                  <div className="watcher-actions">
                    {w.runs_here && !w.paused && <button className="btn small-btn" disabled={!!busy} onClick={() => act(w.id, async () => { const r = await api.vaultWatcherRun(w.id); setNote(runNote(w.name, r)); if (r.taken) props.onTook(); })}>{busy === w.id ? "Looking…" : "Run now"}</button>}
                    <button className="btn small-btn" disabled={!!busy} onClick={() => act(w.id, () => api.vaultWatcherPause(w.id, !w.paused))}>{w.paused ? "Resume" : "Pause"}</button>
                    <button className="btn small-btn" disabled={!!busy} onClick={() => setEditing(w)}>Edit</button>
                    {!w.runs_here && (
                      <button className="btn small-btn" disabled={!!busy} title="Run this watcher on this computer instead" onClick={async () => { const p = await api.pickAnyFolder(`Where is ${w.name}'s folder on this computer?`); if (p) act(w.id, () => api.vaultWatcherTakeover(w.id, p), `${w.name} runs on this computer now.`); }}>Take over</button>
                    )}
                    {asking === w.id ? (
                      <span className="watcher-ask small">Delete it? <button className="btn small-btn danger" onClick={() => { setAsking(null); act(w.id, () => api.vaultWatcherDelete(w.id), `${w.name} deleted. Models it brought in stay in the Vault.`); }}>Delete</button> <button className="btn small-btn" onClick={() => setAsking(null)}>Keep</button></span>
                    ) : (
                      <button className="btn small-btn" disabled={!!busy} onClick={() => setAsking(w.id)}>Delete</button>
                    )}
                  </div>
                )}
              </div>
              {(probs.length > 0 || (w.recent?.length ?? 0) > 0) && (
                <button className="linkish small" onClick={() => setOpen(open === w.id ? null : w.id)}>
                  {open === w.id ? "Hide" : "Show"} {probs.length ? `${probs.length} problem${probs.length === 1 ? "" : "s"}` : "recent files"}
                </button>
              )}
              {open === w.id && (
                <div className="watcher-more">
                  {probs.map((p) => (
                    <div key={p.path} className="watcher-problem small">
                      <b>{p.path}</b> <span className="muted">{showWhen(p.at)}</span>
                      <div>{p.message}</div>
                      {p.moved_to && <div className="muted">Moved to {p.moved_to} in the watched folder.</div>}
                      {canEdit && w.runs_here && <button className="btn small-btn" disabled={!!busy} onClick={() => act(w.id, () => api.vaultWatcherRetry(w.id, p.moved_to ?? p.path), p.moved_to ? "Put back to try again." : "Cleared.")}>{p.moved_to ? "Retry" : "Clear"}</button>}
                    </div>
                  ))}
                  {(w.recent ?? []).length > 0 && (
                    <table className="watcher-recent small">
                      <tbody>
                        {(w.recent ?? []).map((s) => (
                          <tr key={s.path + s.at}>
                            <td>{s.path}</td>
                            <td>{{ taken: "Brought in", duplicate: "Already in the Vault", failed: "Couldn't take it" }[s.outcome] ?? s.outcome}</td>
                            <td className="muted">{showWhen(s.at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>
          );
        })}
        <div className="modal-foot">
          {canEdit && data && <button className="btn primary" onClick={() => setEditing("new")}>+ Add watcher</button>}
          {!canEdit && <span className="muted small">{WATCHERS_HUB_ONLY_NOTE}</span>}
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={props.onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

function stateLabel(w: VaultWatcher) {
  switch (w.state) {
    case "paused":
      return "Paused";
    case "elsewhere":
      return "Runs elsewhere";
    case "no-folder":
      return "Can't reach its folder";
    case "error":
      return "Problem";
    default:
      return "Watching";
  }
}

function runNote(name: string, r: { taken: number; duplicates: number; failed: number; waiting: number }) {
  const parts = [
    r.taken ? `brought in ${r.taken}` : "",
    r.duplicates ? `skipped ${r.duplicates} already in the Vault` : "",
    r.failed ? `couldn't take ${r.failed}` : "",
    r.waiting ? `${r.waiting} still copying` : "",
  ].filter(Boolean);
  return parts.length ? `${name}: ${parts.join(", ")}.` : `${name}: nothing new.`;
}

// ---- adding and editing ------------------------------------------------------------

function WatcherEditor(props: { data: VaultWatchers; cats: VaultCategory[]; start: VaultWatcher | null; onClose: () => void; onSaved: (w: VaultWatcher, isNew: boolean) => void }) {
  const { data } = props;
  const s = props.start;
  const hubElsewhere = data.hub && data.hub.device !== data.device ? data.hub : null;
  const [name, setName] = useState(s?.name ?? "");
  const [runsOn, setRunsOn] = useState(s?.runs_on ?? data.hub?.device ?? data.device);
  const [folder, setFolder] = useState(s ? s.folders[s.runs_on] ?? "" : "");
  const [subfolders, setSubfolders] = useState(s?.subfolders ?? false);
  const [types, setTypes] = useState<string[]>(s?.types ?? ["3mf", "stl", "obj", "step", "stp"]);
  const [group, setGroup] = useState<"file" | "folder">(s?.group ?? "file");
  const [mode, setMode] = useState<"move" | "copy">(s?.mode ?? "move");
  const [settle, setSettle] = useState(s?.settle_secs ?? 10);
  const [poll, setPoll] = useState(s?.poll_secs ?? 30);
  const [dups, setDups] = useState<"skip" | "add">(s?.duplicates ?? "skip");
  const [ownership, setOwnership] = useState(s?.ownership ?? "personal");
  const [owner, setOwner] = useState(s?.owner ?? "");
  const [category, setCategory] = useState(s?.category || "other");
  const [sub, setSub] = useState(s?.subcategory ?? "");
  const [tags, setTags] = useState((s?.tags ?? []).join(", "));
  const [review, setReview] = useState(s?.review ?? true);
  const [project, setProject] = useState<"none" | "plate" | "orient">(s?.project ?? "none");
  const [pattern, setPattern] = useState(s?.pattern ?? data.default_pattern);
  const [sample, setSample] = useState("Cable Clip.stl");
  const [preview, setPreview] = useState<{ title: string; folder: string } | null>(null);
  const [takeExisting, setTakeExisting] = useState(false);
  const [dry, setDry] = useState<WatcherPreviewRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const patternRef = useRef<HTMLInputElement>(null);
  const here = runsOn === data.device;

  useEffect(() => {
    const t = window.setTimeout(() => {
      api.vaultWatcherName(pattern, sample, name, category === "other" ? "" : category, sub, ownership).then(setPreview).catch(() => setPreview(null));
    }, 250);
    return () => window.clearTimeout(t);
  }, [pattern, sample, name, category, sub, ownership]);

  const watcher = (): Partial<VaultWatcher> => ({
    id: s?.id ?? "",
    name: name.trim(),
    runs_on: runsOn,
    paused: s?.paused ?? false,
    subfolders,
    types,
    group,
    mode,
    settle_secs: Number(settle) || 10,
    poll_secs: Number(poll) || 30,
    duplicates: dups,
    ownership,
    owner: ownership === "personal" ? null : owner.trim() || null,
    category: category === "other" ? "" : category,
    subcategory: sub || null,
    tags: tags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean),
    review,
    project,
    pattern: pattern.trim() || data.default_pattern,
  });

  const insert = (token: string) => {
    const el = patternRef.current;
    const a = el?.selectionStart ?? pattern.length;
    const b = el?.selectionEnd ?? pattern.length;
    // Two parts side by side get a dash between them.
    const t = `${pattern.slice(0, a).endsWith("]") ? "-" : ""}[${token}]`;
    if (!el) return setPattern((p) => p + t);
    const next = pattern.slice(0, a) + t + pattern.slice(b);
    setPattern(next);
    window.requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(a + t.length, a + t.length);
    });
  };

  const pickFolder = async () => {
    const p = await api.pickAnyFolder("Pick the folder to watch");
    if (p) setFolder(p);
  };

  const runDry = async () => {
    setBusy("Looking in the folder…");
    setError(null);
    try {
      setDry(await api.vaultWatcherDry(watcher(), folder));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    setBusy("Saving…");
    setError(null);
    try {
      const w = await api.vaultWatcherSave(watcher(), folder, takeExisting);
      props.onSaved(w, !s);
    } catch (e) {
      setError(errText(e));
      setBusy(null);
    }
  };

  const toggleType = (t: string) => setTypes((l) => (l.includes(t) ? l.filter((x) => x !== t) : [...l, t]));
  const cats = props.cats.length ? props.cats : [{ name: "Other", folder: "other", subs: [] }];

  return (
    <div className="overlay center" onClick={busy ? undefined : props.onClose}>
      <div className="modal watchers watcher-edit" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>{s ? `Edit ${s.name}` : "Add a watcher"}</h2>

        <h3 className="watcher-step">1. Folder</h3>
        <div className="form-grid">
          <label className="field wide">
            <span>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Downloads" autoFocus={!s} />
          </label>
          {hubElsewhere && (
            <label className="field wide">
              <span>Runs on</span>
              <select value={runsOn} onChange={(e) => setRunsOn(e.target.value)}>
                <option value={hubElsewhere.device}>{hubElsewhere.name} (the Hub, always on)</option>
                <option value={data.device}>This computer ({data.device_name})</option>
              </select>
              <span className="from">One computer runs each watcher, so two never take the same file.</span>
            </label>
          )}
          <label className="field wide">
            <span>Folder to watch{here ? "" : ` (its path on ${hubElsewhere?.name ?? "that computer"})`}</span>
            <span className="watcher-folder">
              <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder={here ? "Choose a folder" : "/Users/you/Downloads"} />
              {here && <button className="btn" type="button" onClick={pickFolder}>Choose…</button>}
            </span>
          </label>
        </div>
        <div className="watcher-opts">
          <span className="small">Take these files:</span>
          {data.types.map((t) => (
            <label key={t} className="check small"><input type="checkbox" checked={types.includes(t)} onChange={() => toggleType(t)} /> {TYPE_LABEL[t] ?? t}</label>
          ))}
        </div>
        <div className="watcher-opts">
          <label className="check small"><input type="radio" checked={group === "file"} onChange={() => setGroup("file")} /> Each file is a model</label>
          <label className="check small"><input type="radio" checked={group === "folder"} onChange={() => setGroup("folder")} /> Each subfolder is a model (kits)</label>
          {group === "file" && <label className="check small"><input type="checkbox" checked={subfolders} onChange={(e) => setSubfolders(e.target.checked)} /> Look in subfolders too</label>}
        </div>

        <h3 className="watcher-step">2. What to do with them</h3>
        <div className="watcher-opts">
          <label className="check small"><input type="radio" checked={mode === "move"} onChange={() => setMode("move")} /> Move into the Vault</label>
          <label className="check small"><input type="radio" checked={mode === "copy"} onChange={() => setMode("copy")} /> Copy (leave the original)</label>
        </div>
        <p className="muted small">{mode === "move" ? "The original is removed only after the copy in the model store is checked. Files it can't take go to a _spoolbook-failed folder with a note saying why." : "The original stays. The watcher remembers what it took, so nothing comes in twice."}</p>
        <div className="form-grid">
          <label className="field">
            <span>Wait until unchanged for (seconds)</span>
            <input type="number" min={2} max={3600} value={settle} onChange={(e) => setSettle(Number(e.target.value))} />
          </label>
          <label className="field">
            <span>Look every (seconds)</span>
            <input type="number" min={5} max={3600} value={poll} onChange={(e) => setPoll(Number(e.target.value))} />
          </label>
          <label className="field">
            <span>Already in the Vault</span>
            <select value={dups} onChange={(e) => setDups(e.target.value as "skip" | "add")}>
              <option value="skip">Skip it</option>
              <option value="add">Add it anyway</option>
            </select>
          </label>
        </div>
        <p className="muted small">Half-downloaded files (.part, .crdownload…) are always left alone. A file is taken once two looks in a row see the same size.</p>

        <h3 className="watcher-step">3. Details</h3>
        <div className="form-grid">
          <label className="field">
            <span>Ownership</span>
            <select value={ownership} onChange={(e) => setOwnership(e.target.value)}>
              <option value="personal">Personal</option>
              <option value="for-sale">For sale</option>
              <option value="client-owned">Client owned</option>
            </select>
          </label>
          {ownership !== "personal" && (
            <label className="field">
              <span>{ownership === "for-sale" ? "Shop" : "Client"}</span>
              <input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder={ownership === "for-sale" ? "Default store" : "Client's name"} />
            </label>
          )}
          <CategoryPick cats={cats} category={category} sub={sub} onChange={(c, x) => { setCategory(c); setSub(x); }} />
          <label className="field wide">
            <span>Tags (commas between)</span>
            <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="downloads, to-print" />
          </label>
        </div>
        <label className="check"><input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} /> Mark what comes in as <b>Incoming review</b>, so I can check names and details later</label>

        <h3 className="watcher-step">4. Name</h3>
        <label className="field wide">
          <span>Name pattern</span>
          <input ref={patternRef} value={pattern} onChange={(e) => setPattern(e.target.value)} spellCheck={false} />
        </label>
        <div className="chips watcher-tokens" role="group" aria-label="Add to the pattern">
          {data.tokens.map((t) => (
            <button key={t} type="button" className="chip" title={TOKEN_HELP[t]} onClick={() => insert(t)}>{TOKEN_HELP[t] ?? t}</button>
          ))}
        </div>
        <p className="muted small">Click to add a part. Text between parts is kept as it is. <code>[A|B]</code> uses B when A is empty, and an empty part drops the dash or underscore next to it. Sidecar fields come in the next update.</p>
        <div className="form-grid">
          <label className="field">
            <span>Try it with a file named</span>
            <input value={sample} onChange={(e) => setSample(e.target.value)} />
          </label>
          <div className="field wide watcher-preview">
            <span>Becomes</span>
            <b>{preview?.title ?? "…"}</b>
            <span className="from">{preview ? `${preview.folder}/` : ""}</span>
          </div>
        </div>

        <h3 className="watcher-step">5. Make a .3mf project</h3>
        <p className="muted small">For STL, OBJ and STEP files. The files themselves stay in the model's source folder.</p>
        <div className="watcher-opts">
          <label className="check small"><input type="radio" checked={project === "none"} onChange={() => setProject("none")} /> No, keep the files only</label>
          <label className="check small"><input type="radio" checked={project === "plate"} onChange={() => setProject("plate")} /> Put them on a plate as they are</label>
          <label className="check small"><input type="radio" checked={project === "orient"} onChange={() => setProject("orient")} /> Auto-orient with OrcaSlicer</label>
        </div>
        {project === "orient" && <p className="muted small">OrcaSlicer turns each part to the side that needs the least support. That isn't always right for figures or text, so models it touched say so in Incoming review.</p>}

        {!s && (
          <>
            <h3 className="watcher-step">6. Files already in the folder</h3>
            <div className="watcher-opts">
              <label className="check small"><input type="radio" checked={!takeExisting} onChange={() => setTakeExisting(false)} /> Only new files from now on</label>
              <label className="check small"><input type="radio" checked={takeExisting} onChange={() => setTakeExisting(true)} /> Take the ones already there too</label>
            </div>
            {!here && !takeExisting && <p className="muted small">When {hubElsewhere?.name ?? "that computer"} first looks, it leaves what's there and takes only what arrives after.</p>}
          </>
        )}

        {dry && (
          <div className="watcher-dry">
            <h3>Dry run: what it would do now</h3>
            {dry.length === 0 ? (
              <p className="muted small">Nothing it would take is in the folder now.</p>
            ) : (
              <table className="small">
                <thead><tr><th>Found</th><th>Would</th><th>Name in the Vault</th></tr></thead>
                <tbody>
                  {dry.map((r) => (
                    <tr key={r.path}>
                      <td>{r.is_dir ? "📁 " : ""}{r.path} <span className="muted">{size(r.size)}</span></td>
                      <td>{{ take: s || takeExisting ? "Bring it in" : "Leave it (was there first)", wait: "Wait: still changing", seen: "Skip: dealt with" }[r.action]}</td>
                      <td>{r.title ? <><b>{r.title}</b><div className="muted">{r.folder}/</div></> : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {error && <div className="notice error">{error}</div>}
        {busy && <div className="muted">{busy}</div>}
        <div className="modal-foot">
          {here && <button className="btn" disabled={!!busy || !folder.trim()} onClick={runDry}>Dry run</button>}
          <span style={{ flex: 1 }} />
          <button className="btn" disabled={!!busy} onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={!!busy || !name.trim() || !folder.trim() || types.length === 0} onClick={save}>{s ? "Save" : "Start watching"}</button>
        </div>
      </div>
    </div>
  );
}
