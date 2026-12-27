import { useState } from "react";
import { api, inDemo, isPreview, type ReconcileStats } from "../api";
import type { Inventory, StashSettings, Status } from "../types";
import { LAYER_LABEL, OPEN_DATA } from "../util";
import { useWorkshop } from "../workshop";
import { labelAddress, saveLabelSettings } from "../labels";
import { CURRENCIES } from "../ledger";
import { formatLibraryFolderError } from "../homeMonitor.pure";

/** Settings, Library: the library's name and folder, how you keep track, and where its data comes from. */
export default function LibraryTab(props: { onChanged: (s: Status, opts?: { openedExisting?: boolean }) => Promise<void> }) {
  const { onChanged } = props;
  const ws = useWorkshop();
  const { status, loaded } = ws;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [rescanStats, setRescanStats] = useState<ReconcileStats | null>(null);

  const rescan = async () => {
    setError(null);
    setRescanning(true);
    try {
      const stats = await api.rescanLibrary();
      setRescanStats(stats);
      await ws.reload();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setRescanning(false);
    }
  };

  const [joined, setJoined] = useState<string | null>(null);

  const choose = async (mode: "existing" | "new" = "existing") => {
    setError(null);
    setJoined(null);
    const path = await api.pickFolder();
    if (!path) return;
    setBusy(true);
    try {
      const next = await api.setLibrary(path);
      await onChanged(next, { openedExisting: mode === "existing" });
      if (mode === "existing" && next.library) {
        const [printers, stash] = await Promise.all([
          api.listRecords("companion").then((r) => r.records.length).catch(() => 0),
          api.listRecords("stash_filament").then((r) => r.records.length).catch(() => 0),
        ]);
        setJoined(`Joined ${next.library.name} (${printers} printer${printers === 1 ? "" : "s"}, ${stash} filament${stash === 1 ? "" : "s"}).`);
      }
    } catch (e) {
      setError(formatLibraryFolderError(String(e), path));
    } finally {
      setBusy(false);
    }
  };

  const counts = { core: 0, catalog: 0, community: 0, guild: 0, personal: 0 };
  for (const r of loaded?.reagents ?? []) for (const l of new Set(r.hits.map((h) => h.layer))) counts[l]++;

  return (
    <>
      <div>
        {joined && <div className="notice">{joined}</div>}
        {status?.library_error && <div className="notice error">{status.library_error}</div>}
        {status?.library ? (
          <>
            <LibraryName onChanged={onChanged} />
            <div className="field" style={{ marginTop: 12 }}>
              Folder
              <span className="path">{status.library.path}</span>
              <span className="from">Where the files live. Every computer that points here shares this library.</span>
            </div>
            {inDemo ? (
              <p className="muted small" style={{ marginTop: 12 }}>Switching folders and rescanning are not in the demo.</p>
            ) : (
              <div className="actions" style={{ marginTop: 12 }}>
                <button className="btn" disabled={busy} onClick={() => choose("existing")}>Switch folder…</button>
                <button className="btn" disabled={busy || rescanning || isPreview} onClick={rescan}>
                  {rescanning ? "Rescanning…" : "Rescan library"}
                </button>
              </div>
            )}
            {rescanStats && (
              <div className="small muted" style={{ marginTop: 8 }}>
                Scanned {rescanStats.listed.toLocaleString()} {rescanStats.listed === 1 ? "file" : "files"} · {rescanStats.reread.toLocaleString()} updated · {rescanStats.removed.toLocaleString()} removed · {rescanStats.problems.toLocaleString()} {rescanStats.problems === 1 ? "problem" : "problems"} · {rescanStats.ms} ms
              </div>
            )}
          </>
        ) : (
          <>
            <p>
              SpoolBook keeps <strong>your</strong> reagents, printers and calibration in a folder you choose. Put it
              inside iCloud Drive, OneDrive or Google Drive and it syncs between your computers for free. Each record is
              its own small file, so sync conflicts stay small and readable.
            </p>
            <div className="actions" style={{ flexDirection: "column", alignItems: "flex-start", gap: 10 }}>
              <div>
                <button className="btn primary" disabled={busy || isPreview} onClick={() => choose("existing")}>Use my existing library…</button>
                <div className="small muted" style={{ marginTop: 4 }}>The SpoolBook_Library folder on your NAS or cloud drive, the same one your other computers use.</div>
              </div>
              <div>
                <button className="btn" disabled={busy || isPreview} onClick={() => choose("new")}>Start a new library…</button>
                <div className="small muted" style={{ marginTop: 4 }}>An empty folder.</div>
              </div>
            </div>
            {isPreview && <div className="notice">Folder picking works in the desktop app (npm run tauri dev).</div>}
          </>
        )}
        {error && <div className="notice error">{error}</div>}

        {status?.library && <InventoryChoice />}

        <h2>Lore layers</h2>
        <p className="muted small">Later layers win, field by field. Every value shows where it came from.</p>
        <div className="layers-diagram">
          <div style={{ borderColor: "var(--core)" }}>
            <strong>{LAYER_LABEL.core}</strong> · {counts.core.toLocaleString()} filaments · OrcaSlicer's bundled profiles, shipped with SpoolBook
          </div>
          <div style={{ borderColor: "var(--catalog)" }}>
            <strong>{LAYER_LABEL.catalog}</strong> · {counts.catalog.toLocaleString()} filaments · Colors, barcodes and lines from the open filament databases below
          </div>
          <div style={{ borderColor: "var(--community)" }}>
            <strong>{LAYER_LABEL.community}</strong> · {counts.community.toLocaleString()} filaments · Shared starting points, like the Inland set, to be proved over time
          </div>
          <div style={{ borderColor: "var(--personal)" }}>
            <strong>{LAYER_LABEL.personal}</strong> · {counts.personal.toLocaleString()} filaments · Ones you created and your variants, in your library folder
          </div>
        </div>

        {loaded && loaded.issues.length > 0 && (
          <>
            <h2>Needs attention</h2>
            {loaded.issues.map((i) => (
              <div key={i.layer + i.path} className="notice">
                <span className={`layer ${i.layer}`}>{LAYER_LABEL[i.layer]}</span> <span className="path">{i.path}</span>
                <div className="small" style={{ marginTop: 4 }}>{i.message}</div>
              </div>
            ))}
          </>
        )}
        <h2>Open filament data</h2>
        <p className="muted small">
          SpoolBook's colors, barcodes and many filament lines come from these community projects, all MIT licensed. When something
          is missing or wrong, fixing it there helps everyone who uses them.
        </p>
        <div className="credit-list">
          {OPEN_DATA.map((d) => (
            <div key={d.key}>
              <strong>
                {inDemo ? d.name : <a href={d.url} target="_blank" rel="noreferrer">{d.name}</a>}
              </strong>{" "}
              <span className="muted small">· {d.by}</span>
              <div className="small">{d.gives}</div>
              {!inDemo && (
                <div className="small">
                  <a href={d.contribute} target="_blank" rel="noreferrer">How to contribute</a> ·{" "}
                  <a href={d.repo} target="_blank" rel="noreferrer">Source</a>
                </div>
              )}
            </div>
          ))}
        </div>

        <h2>This computer</h2>
        <div className="small muted">
          Device id <span className="path">{status?.device_id}</span> · Bundled Lore <span className="path">{status?.lore_dir}</span>
        </div>
      </div>
    </>
  );
}

/** Every spool, or just which brands and colors you have. Saved in the library so every computer agrees. */
/** The library's own name, kept in its library.json, so it's the same on every computer. */
function LibraryName(props: { onChanged: (s: Status) => Promise<void> }) {
  const ws = useWorkshop();
  const { status } = ws;
  const current = status?.library?.name ?? "";
  const [name, setName] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = name.trim() !== current && name.trim() !== "";
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      // Printed labels link to an address made from the old name: keep it.
      if (ws.labels.some((l) => l.record.printed?.length) && !ws.labelSettings?.record.address) {
        await saveLabelSettings(ws, { address: labelAddress(ws) });
      }
      await props.onChanged(await api.renameLibrary(name.trim()));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <label className="field">
      Library name
      <span style={{ display: "flex", gap: 8 }}>
        <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && changed && save()} style={{ flex: 1 }} />
        <button className="btn" disabled={!changed || busy} onClick={save}>Rename</button>
      </span>
      <span className="from">
        Shown in the sidebar and on every computer that uses this library. It started as the folder's name; renaming it doesn't move or rename the folder.
      </span>
      {error && <div className="notice error">{error}</div>}
    </label>
  );
}

function InventoryChoice() {
  const ws = useWorkshop();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current: Inventory = ws.colorsOnly ? "colors" : "spools";
  const choose = (inventory: Inventory) => inventory !== current && saveStash({ inventory });
  const saveStash = async (patch: Partial<StashSettings>) => {
    setBusy(true);
    setError(null);
    try {
      const s = ws.stashSettings;
      const record: StashSettings = { ...(s?.record ?? {}), id: "stash", ...patch };
      const saved = await api.saveRecord("setting", record, s?.path, s?.version);
      ws.patchRecord("setting", saved);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const opts: { id: Inventory; title: string; text: string }[] = [
    { id: "spools", title: "Every spool", text: "Count your spools, weigh them, and keep track of where each one is: on a shelf, in a dry box or loaded in a printer. Open-air notes tell you when one has been out too long." },
    { id: "colors", title: "Just brands and colors", text: "A list of the filaments and colors you have, with no counting. Each color is simply something you have. Switching back later keeps any spools you already tracked." },
  ];
  return (
    <>
      <h2>How you keep track</h2>
      <div className="inventory-choice">
        {opts.map((o) => (
          <label key={o.id} className={`choice ${current === o.id ? "on" : ""}`}>
            <input type="radio" name="inventory" checked={current === o.id} disabled={busy} onChange={() => choose(o.id)} />
            <span>
              <strong>{o.title}</strong>
              <span className="small muted" style={{ display: "block" }}>{o.text}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="small muted">Saved in your library, so it's the same on every computer that uses it.</div>
      <div className="track-opts">
        <label className="field" style={{ margin: 0 }}>
          Currency for prices
          <select value={ws.currency} disabled={busy} onChange={(e) => saveStash({ currency: e.target.value })} style={{ maxWidth: 120 }}>
            {[...new Set([ws.currency, ...CURRENCIES])].map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>
        {!ws.colorsOnly && <span className="small muted">Weighing, labels, drying and the rest: Settings › Workflow.</span>}
      </div>
      {error && <div className="notice error">{error}</div>}
    </>
  );
}
