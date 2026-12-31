import { useEffect, useMemo, useRef, useState } from "react";
import { api, inHub } from "../api";
import type { Artifact, StoredRecord, VaultFile, VaultPart } from "../types";
import { isLinkablePartFileName, isTempOrClearedFolder, LINK_WARNING } from "../vaultDrop.pure";
import CloseX from "./CloseX";

/** Files the 3D viewer can read directly. */
export const viewable = (path: string) => /\.(stl|obj|3mf)$/i.test(path) && !/\.gcode\.3mf$/i.test(path);
/** STEP/STP CAD parts (converted to a cached STL for projects). */
export const isStep = (path: string) => /\.(step|stp)$/i.test(path);
/** Files that can go into a parts project. */
export const projectable = (path: string) => viewable(path) || isStep(path);

const STATUS: { value: string; label: string }[] = [
  { value: "", label: "Not set" },
  { value: "todo", label: "To print" },
  { value: "printed", label: "Printed" },
  { value: "failed", label: "Failed" },
  { value: "done", label: "Done" },
];
const statusLabel = (s?: string) => STATUS.find((x) => x.value === (s ?? ""))?.label ?? s ?? "";

function lsGet<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}
function lsSet(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* private window */
  }
}

/** A small drawn picture of a part, made when it scrolls into view. */
export function PartThumb(props: { id: string; path: string }) {
  const el = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = el.current;
    if (!node || seen) return;
    if (!("IntersectionObserver" in window)) {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver((es) => {
      if (es.some((e) => e.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    }, { rootMargin: "200px" });
    io.observe(node);
    return () => io.disconnect();
  }, [seen]);
  useEffect(() => {
    if (!seen || !viewable(props.path)) {
      if (seen) setSrc(null);
      return;
    }
    let gone = false;
    api.vaultPartThumb(props.id, props.path).then((s) => !gone && setSrc(s)).catch(() => !gone && setSrc(null));
    return () => {
      gone = true;
    };
  }, [seen, props.id, props.path]);
  return (
    <span ref={el} className="vault-part-thumb" aria-hidden="true">
      {src ? <img src={src} alt="" /> : <span className="vault-noimg">{src === null ? "▱" : ""}</span>}
    </span>
  );
}

/**
 * The parts of a kit: groups that fold, search, pictures or a list, and a
 * selection to edit together or make a project from.
 */
export function PartsBrowser(props: {
  a: Artifact;
  device?: string;
  canOpen: boolean;
  canEdit: boolean;
  canManageLinks?: boolean;
  projectDisabledReason?: string;
  onView: (p: VaultPart) => void;
  onEdit: (parts: VaultPart[]) => void;
  onProject: (parts: VaultPart[]) => void;
  onShow: (p: VaultPart) => void;
  onAdd?: () => void;
  onLocateFile?: (path: string) => void;
  onCopyInFile?: (path: string) => void;
  onRebuildStep?: (p: VaultPart) => void;
  rebuildingStep?: string | null;
}) {
  const a = props.a;
  const parts = a.parts ?? [];
  const fileByPath = useMemo(() => new Map<string, VaultFile>(a.files.map((f) => [f.path, f])), [a.files]);
  const linkedPathOf = (f?: VaultFile): string | undefined => {
    if (!f?.linked) return undefined;
    const entries = Object.values(f.linked);
    if (!entries.length) return undefined;
    return (props.device && f.linked[props.device]) || entries[0];
  };
  const foldKey = `spoolbook.vault.folds.${a.id}`;
  const viewKey = "spoolbook.vault.partsView";
  const [q, setQ] = useState("");
  const [view, setViewRaw] = useState<"grid" | "list">(() => lsGet(viewKey, "grid"));
  const setView = (v: "grid" | "list") => {
    setViewRaw(v);
    lsSet(viewKey, v);
  };
  const groups = useMemo(() => {
    const m = new Map<string, VaultPart[]>();
    for (const p of parts) m.set(p.group ?? "", [...(m.get(p.group ?? "") ?? []), p]);
    return [...m.entries()].sort(([x], [y]) => x.localeCompare(y));
  }, [parts]);
  // Folded groups. A big kit starts folded so the page stays short.
  const [folded, setFoldedRaw] = useState<string[]>(() => lsGet(foldKey, parts.length > 24 && groups.length > 1 ? groups.map(([g]) => g) : []));
  const setFolded = (f: string[]) => {
    setFoldedRaw(f);
    lsSet(foldKey, f);
  };
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [whole, setWhole] = useState(false);

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const match = (p: VaultPart) => {
    if (!words.length) return true;
    const hay = [p.name, p.path, p.group, p.notes, p.material, p.color, statusLabel(p.status)].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  const shownGroups = groups.map(([g, ps]) => [g, ps.filter(match)] as const).filter(([, ps]) => ps.length > 0);
  const total = parts.reduce((n, p) => n + p.qty, 0);
  const picked = parts.filter((p) => sel.has(p.path));
  const toggle = (path: string) => {
    const n = new Set(sel);
    if (n.has(path)) n.delete(path);
    else n.add(path);
    setSel(n);
  };
  const toggleGroup = (ps: readonly VaultPart[]) => {
    const all = ps.every((p) => sel.has(p.path));
    const n = new Set(sel);
    for (const p of ps) {
      if (all) n.delete(p.path);
      else n.add(p.path);
    }
    setSel(n);
  };
  const isOpen = (g: string) => words.length > 0 || !folded.includes(g);
  const printable = (picked.length ? picked : parts).filter((p) => projectable(p.path));

  return (
    <div className={`card vault-parts-card ${whole ? "whole" : ""}`}>
      <div className="vault-parts-head">
        <h3>Parts ({total})</h3>
        <input className="search" type="search" placeholder="Find a part" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a part" />
        <span className="seg" role="group" aria-label="Show parts as">
          <button className={view === "grid" ? "on" : ""} aria-pressed={view === "grid"} onClick={() => setView("grid")}>Pictures</button>
          <button className={view === "list" ? "on" : ""} aria-pressed={view === "list"} onClick={() => setView("list")}>List</button>
        </span>
        {groups.length > 1 && (
          <>
            <button className="linkish small" onClick={() => setFolded([])}>Expand all</button>
            <button className="linkish small" onClick={() => setFolded(groups.map(([g]) => g))}>Collapse all</button>
          </>
        )}
        <button className="linkish small" onClick={() => setWhole(!whole)}>{whole ? "Shorter" : "Taller"}</button>
      </div>
      <div className="vault-parts-bar small">
        {picked.length > 0 ? (
          <>
            <b>{picked.length} picked</b>
            <button className="linkish" onClick={() => setSel(new Set())}>Clear</button>
          </>
        ) : (
          <span className="muted">Tick parts to edit them together or make a project from them.</span>
        )}
        <span style={{ flex: 1 }} />
        {props.onAdd && <button className="btn small-btn" onClick={props.onAdd}>+ Add parts…</button>}
        {props.canEdit && <button className="btn small-btn" disabled={!picked.length} onClick={() => props.onEdit(picked)}>Edit {picked.length > 1 ? `${picked.length} parts` : "part"}…</button>}
        {props.canOpen && (
          <button className="btn small-btn primary" disabled={!printable.length || !!props.projectDisabledReason} onClick={() => props.onProject(printable)} title={props.projectDisabledReason ?? "Makes a .3mf with these parts arranged across as many plates as needed and fits it to a printer"}>
            New project for a printer{picked.length ? ` (${printable.length})` : ""}…
          </button>
        )}
      </div>
      <div className="vault-parts-scroll">
        {shownGroups.length === 0 && <div className="muted small">No part matches.</div>}
        {shownGroups.map(([g, ps]) => {
          const open = isOpen(g);
          const count = ps.reduce((n, p) => n + p.qty, 0);
          const all = ps.every((p) => sel.has(p.path));
          return (
            <div key={g} className="vault-group">
              <div className="vault-group-row">
                <button className="vault-fold" aria-expanded={open} onClick={() => setFolded(open ? [...folded, g] : folded.filter((x) => x !== g))}>
                  <span className="vault-caret" aria-hidden="true">{open ? "▾" : "▸"}</span>
                  <span className="vault-group-name">{g || "Loose parts"}</span>
                  <span className="muted small">{count}</span>
                </button>
                <label className="small muted vault-group-pick">
                  <input type="checkbox" checked={all} onChange={() => toggleGroup(ps)} /> all
                </label>
              </div>
              {open && view === "grid" && (
                <div className="vault-part-grid">
                  {ps.map((p) => {
                    const f = fileByPath.get(p.path);
                    const linkedPath = linkedPathOf(f);
                    return (
                      <div key={p.path} className={`vault-part-tile ${sel.has(p.path) ? "on" : ""}`}>
                        <button className="vault-part-look" onClick={() => (viewable(p.path) ? props.onView(p) : props.onShow(p))} title={viewable(p.path) ? `Look at ${p.name} in 3D` : p.path}>
                          <PartThumb id={a.id} path={p.path} />
                          <span className="vault-part-name">{p.name}{p.qty > 1 ? ` ×${p.qty}` : ""}</span>
                        </button>
                        <input className="vault-part-check" type="checkbox" checked={sel.has(p.path)} onChange={() => toggle(p.path)} aria-label={`Pick ${p.name}`} />
                        {p.status && <span className={`vault-status st-${p.status}`}>{statusLabel(p.status)}</span>}
                        {linkedPath && (
                          <div className="small" style={{ display: "flex", flexWrap: "wrap", gap: 4, alignItems: "center", padding: "0 6px 6px" }}>
                            <span className="tag" title={linkedPath}>Linked</span>
                            {f?.missing && <span className="tag vault-stale">Not found</span>}
                            {f?.missing && props.canManageLinks && props.onLocateFile && (
                              <button type="button" className="btn small-btn" onClick={() => props.onLocateFile!(p.path)}>Locate…</button>
                            )}
                            {!f?.missing && props.canManageLinks && props.onCopyInFile && (
                              <button type="button" className="btn small-btn" style={{ whiteSpace: "normal", height: "auto", textAlign: "left" }} onClick={() => props.onCopyInFile!(p.path)}>Copy into the store</button>
                            )}
                          </div>
                        )}
                        {props.onRebuildStep && isStep(p.path) && (
                          <button
                            type="button"
                            className="btn small-btn"
                            disabled={props.rebuildingStep === p.path}
                            onClick={() => props.onRebuildStep?.(p)}
                            title="Convert this STEP part to a fresh cached STL mesh"
                          >
                            {props.rebuildingStep === p.path ? "Rebuilding…" : "Rebuild mesh"}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {open && view === "list" && (
                <table className="vault-table vault-part-list">
                  <tbody>
                    {ps.map((p) => {
                      const f = fileByPath.get(p.path);
                      const linkedPath = linkedPathOf(f);
                      return (
                        <tr key={p.path} className={sel.has(p.path) ? "on" : ""}>
                          <td style={{ width: 24 }}><input type="checkbox" checked={sel.has(p.path)} onChange={() => toggle(p.path)} aria-label={`Pick ${p.name}`} /></td>
                          <td>
                            <button className="linkish" onClick={() => (viewable(p.path) ? props.onView(p) : props.onShow(p))}>{p.name}</button>
                            {p.qty > 1 && <span className="muted"> ×{p.qty}</span>}
                            {linkedPath && <> <span className="tag" title={linkedPath}>Linked</span></>}
                            {f?.missing && <> <span className="tag vault-stale">Not found</span></>}
                            {p.notes && <div className="muted small">{p.notes}</div>}
                          </td>
                          <td className="small">{[p.material, p.color, p.supports ? "supports" : ""].filter(Boolean).join(" · ")}</td>
                          <td className="small">
                            {p.status && <span className={`vault-status st-${p.status}`}>{statusLabel(p.status)}</span>}
                            {f?.missing && props.canManageLinks && props.onLocateFile && (
                              <button type="button" className="btn small-btn" style={{ marginLeft: p.status ? 6 : 0 }} onClick={() => props.onLocateFile!(p.path)}>Locate…</button>
                            )}
                            {linkedPath && !f?.missing && props.canManageLinks && props.onCopyInFile && (
                              <button type="button" className="btn small-btn" style={{ marginLeft: p.status ? 6 : 0 }} onClick={() => props.onCopyInFile!(p.path)}>Copy into the store</button>
                            )}
                            {props.onRebuildStep && isStep(p.path) && (
                              <button
                                type="button"
                                className="btn small-btn"
                                style={{ marginLeft: p.status || linkedPath ? 6 : 0 }}
                                disabled={props.rebuildingStep === p.path}
                                onClick={() => props.onRebuildStep?.(p)}
                                title="Convert this STEP part to a fresh cached STL mesh"
                              >
                                {props.rebuildingStep === p.path ? "Rebuilding…" : "Rebuild mesh"}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Edits one part, or the same details on many at once (blank = leave as is). */
export function EditParts(props: { a: Artifact; parts: VaultPart[]; onClose: () => void; onSaved: (r: StoredRecord<Artifact>) => void }) {
  const one = props.parts.length === 1 ? props.parts[0] : null;
  const same = <K extends keyof VaultPart>(k: K): string => {
    const vals = new Set(props.parts.map((p) => String(p[k] ?? "")));
    return vals.size === 1 ? [...vals][0] : "";
  };
  const [name, setName] = useState(one?.name ?? "");
  const [qty, setQty] = useState(one ? String(one.qty) : "");
  const [group, setGroup] = useState(same("group"));
  const [notes, setNotes] = useState(same("notes"));
  const [material, setMaterial] = useState(same("material"));
  const [color, setColor] = useState(same("color"));
  const [status, setStatus] = useState(one ? one.status ?? "" : "keep");
  const [supports, setSupports] = useState(one ? (one.supports ? "yes" : one.supports === false ? "no" : "") : "keep");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groups = [...new Set((props.a.parts ?? []).map((p) => p.group ?? "").filter(Boolean))].sort();

  const save = async () => {
    setBusy(true);
    setError(null);
    const pick = new Set(props.parts.map((p) => p.path));
    const next = (props.a.parts ?? []).map((p) => {
      if (!pick.has(p.path)) return p;
      const n: VaultPart = { ...p };
      if (one) {
        n.name = name.trim() || p.name;
        n.qty = Math.max(1, Math.min(999, parseInt(qty, 10) || 1));
        n.group = group.trim();
        n.notes = notes.trim();
        n.material = material.trim() || undefined;
        n.color = color.trim() || undefined;
      } else {
        if (group.trim()) n.group = group.trim();
        if (notes.trim()) n.notes = notes.trim();
        if (material.trim()) n.material = material.trim();
        if (color.trim()) n.color = color.trim();
        if (qty.trim()) n.qty = Math.max(1, Math.min(999, parseInt(qty, 10) || p.qty));
      }
      if (status !== "keep") n.status = status || undefined;
      if (supports !== "keep") n.supports = supports === "yes" ? true : supports === "no" ? false : undefined;
      return n;
    });
    try {
      props.onSaved(await api.vaultUpdate(props.a.id, { parts: next }));
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      setBusy(false);
    }
  };

  return (
    <div className="overlay center" onClick={busy ? undefined : props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>{one ? `Edit ${one.name}` : `Edit ${props.parts.length} parts`}</h2>
        {one ? <p className="muted small vault-path">{one.path}</p> : <p className="muted small">Fields you leave blank stay as they are on each part.</p>}
        {error && <div className="notice error">{error}</div>}
        <div className="form-grid">
          {one && <label className="field wide"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>}
          <label className="field">
            <span>How many to print</span>
            <input type="number" min={1} max={999} value={qty} placeholder={one ? "" : "Leave as is"} onChange={(e) => setQty(e.target.value)} />
          </label>
          <label className="field">
            <span>Group</span>
            <input list="vault-part-groups" value={group} placeholder={one ? "None" : "Leave as is"} onChange={(e) => setGroup(e.target.value)} />
            <datalist id="vault-part-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
          </label>
          <label className="field"><span>Material</span><input value={material} placeholder={one ? "PLA, resin…" : "Leave as is"} onChange={(e) => setMaterial(e.target.value)} /></label>
          <label className="field"><span>Color</span><input value={color} placeholder={one ? "Bone white" : "Leave as is"} onChange={(e) => setColor(e.target.value)} /></label>
          <label className="field">
            <span>Status</span>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              {!one && <option value="keep">Leave as is</option>}
              {STATUS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Supports</span>
            <select value={supports} onChange={(e) => setSupports(e.target.value)}>
              {!one && <option value="keep">Leave as is</option>}
              <option value="">Not set</option>
              <option value="yes">Needs supports</option>
              <option value="no">No supports</option>
            </select>
          </label>
          <label className="field wide"><span>Notes</span><textarea rows={3} value={notes} placeholder={one ? "Print on its back, 0.12 mm layers" : "Leave as is"} onChange={(e) => setNotes(e.target.value)} /></label>
        </div>
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || (!!one && !name.trim())} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}

/** Copies (or links loose parts) more files into a model: parts into a group, documents or pictures. */
export function AddFiles(props: { a: Artifact; kind: "part" | "doc" | "image"; joined?: boolean; onClose: () => void; onSaved: (r: StoredRecord<Artifact>) => void }) {
  const [paths, setPaths] = useState<string[]>([]);
  const [group, setGroup] = useState("");
  const canLinkParts = props.kind === "part" && !inHub && !props.joined;
  // Copying is the default, every time.
  const [link, setLink] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groups = [...new Set((props.a.parts ?? []).map((p) => p.group ?? "").filter(Boolean))].sort();
  const what = props.kind === "part" ? "parts" : props.kind === "doc" ? "documents" : "pictures";
  const hasLinkable = paths.some((p) => isLinkablePartFileName(p));
  const hasNonLinkable = paths.some((p) => !isLinkablePartFileName(p));
  const hasTempPath = paths.some((p) => isLinkablePartFileName(p) && isTempOrClearedFolder(p));
  const choose = async () => {
    const more = await api.pickFiles(props.kind);
    if (more.length) setPaths([...new Set([...paths, ...more])]);
  };
  useEffect(() => {
    choose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      props.onSaved(await api.vaultAddFiles(props.a.id, paths, props.kind, group, canLinkParts && link));
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      setBusy(false);
    }
  };
  return (
    <div className="overlay center" onClick={busy ? undefined : props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Add {what}</h2>
        <p className="muted small">
          {canLinkParts
            ? "Choose whether to copy loose parts into the model store or leave them where they are. .3mf files are always copied."
            : `They're copied into the model's ${props.kind === "part" ? "source" : props.kind === "doc" ? "guides" : "images"} folder. The files you pick stay where they are.`}
        </p>
        {error && <div className="notice error">{error}</div>}
        <div className="vault-pick">
          <button className="btn" onClick={choose}>Choose {what}…</button>
          <span className="small muted">{paths.length ? `${paths.length} chosen` : "None chosen"}</span>
        </div>
        {paths.length > 0 && (
          <ul className="vault-add-list small">
            {paths.map((p) => (
              <li key={p}>
                <span>{p.split(/[\\/]/).pop()}</span>
                <button className="linkish" onClick={() => setPaths(paths.filter((x) => x !== p))}>Remove</button>
              </li>
            ))}
          </ul>
        )}
        {canLinkParts && (!paths.length || hasLinkable) && (
          <div className="field" style={{ marginTop: 8 }}>
            <span>Keep the files</span>
            <div className="seg" role="group" aria-label="Keep the files">
              <button type="button" className={!link ? "on" : ""} aria-pressed={!link} onClick={() => setLink(false)}>Copy into the model store</button>
              <button type="button" className={link ? "on" : ""} aria-pressed={link} onClick={() => setLink(true)}>Leave them where they are</button>
            </div>
            {link && <div className="notice" style={{ marginTop: 6 }}>{LINK_WARNING}</div>}
            {link && hasTempPath && (
              <div className="notice" style={{ marginTop: 6 }}>Some of these files are in Downloads, Desktop, or a temporary folder. If you clear that folder later, SpoolBook won't be able to open them.</div>
            )}
            {link && hasNonLinkable && (
              <span className="from">.3mf projects are always copied into the model store.</span>
            )}
          </div>
        )}
        {props.kind === "part" && (
          <label className="field">
            <span>Group</span>
            <input list="vault-add-groups" value={group} placeholder="None (loose parts)" onChange={(e) => setGroup(e.target.value)} />
            <datalist id="vault-add-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
            <span className="from">An existing group, or a new name ("Left arm"). Use / for a group inside a group.</span>
          </label>
        )}
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !paths.length} onClick={save}>{busy ? "Adding…" : `Add ${paths.length || ""} ${what}`}</button>
        </div>
      </div>
    </div>
  );
}
