import { useEffect, useState } from "react";
import { api } from "../api";
import { needsInLibraryConfirm } from "../modelFolderReminder.pure";
import type { VaultCategory, VaultStore } from "../types";
import { useWorkshop } from "../workshop";
import { notifyVaultStoreChanged, useModelFolderPicker, VAULT_STORE_CHANGED_EVENT } from "./ModelFolderPrompt";

const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\+/g, " plus ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

/** Vault store settings: `hub` for shared location & categories, `local` for this computer's folder path, `all` for both. */
export default function VaultSettings(props: { mode?: "all" | "hub" | "local" } = {}) {
  const mode = props.mode ?? "all";
  const ws = useWorkshop();
  const [store, setStore] = useState<VaultStore | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmInLibrary, setConfirmInLibrary] = useState(false);
  const [newCat, setNewCat] = useState("");
  const [newSub, setNewSub] = useState<Record<string, string>>({});

  useEffect(() => {
    const load = () => {
      api.vaultStore().then(setStore).catch((e) => setError(String(e).replace(/^Error: /, "")));
    };
    load();
    window.addEventListener(VAULT_STORE_CHANGED_EVENT, load);
    return () => window.removeEventListener(VAULT_STORE_CHANGED_EVENT, load);
  }, []);

  const pathPicker = useModelFolderPicker({
    libraryId: ws.status?.library?.id,
    title: "Where is the model store on this computer?",
    onSaved: (saved) => {
      setStore(saved);
      setConfirmInLibrary(false);
      setError(null);
      setNote("Saved.");
    },
  });

  if (error && !store) return <div className="notice error">{error}</div>;
  if (!store) return <div className="muted">Loading…</div>;

  const set = async (location: "library" | "elsewhere", path?: string | null, categories?: VaultCategory[]) => {
    setError(null);
    setNote(null);
    setConfirmInLibrary(false);
    try {
      setStore(await api.vaultStoreSet(location, path, categories));
      notifyVaultStoreChanged();
      setNote("Saved.");
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };
  const cats = store.categories;
  const saveCats = (c: VaultCategory[]) => set(store.location, store.location === "elsewhere" ? store.path : null, c);
  const addCat = () => {
    const name = newCat.trim();
    const folder = slug(name);
    if (!folder || cats.some((c) => c.folder === folder)) return;
    // New categories go above Other, which stays last.
    const other = cats.filter((c) => c.folder === "other");
    saveCats([...cats.filter((c) => c.folder !== "other"), { name, folder, subs: [] }, ...other]);
    setNewCat("");
  };
  const addSub = (c: VaultCategory) => {
    const name = (newSub[c.folder] ?? "").trim();
    const folder = slug(name);
    if (!folder || c.subs.some((s) => s.folder === folder)) return;
    saveCats(cats.map((x) => (x.folder === c.folder ? { ...x, subs: [...x.subs, { name, folder }] } : x)));
    setNewSub({ ...newSub, [c.folder]: "" });
  };

  const onChooseInLibrary = () => {
    if (needsInLibraryConfirm(store)) {
      setConfirmInLibrary(true);
      return;
    }
    void set("library");
  };

  const onChooseElsewhere = async () => {
    if (store.location === "elsewhere") {
      await pathPicker.pick();
      return;
    }
    const p = await api.pickAnyFolder("Choose the model store's folder");
    if (p) await set("elsewhere", p);
  };

  if (mode === "local") {
    return (
      <div className="vault-settings">
        {error && <div className="notice error">{error}</div>}
        {pathPicker.error && !pathPicker.hasMismatch && <div className="notice error">{pathPicker.error}</div>}
        {note && <div className="notice">{note}</div>}
        <div className="card">
          <h3>Model folder on this computer</h3>
          {store.location === "library" ? (
            <p className="small muted">
              This library keeps its models inside the library folder (<code>{store.default_path}</code>). Nothing extra is needed on this computer.
            </p>
          ) : (
            <>
              <p className="small">
                {store.path ? <>On this computer: <b>{store.path}</b></> : "Not set on this computer yet."}
              </p>
              <button className="btn small-btn" disabled={pathPicker.busy} onClick={() => void pathPicker.pick()}>
                {pathPicker.busy ? "Checking…" : "Change where it is on this computer…"}
              </button>
              <p className="muted small" style={{ marginTop: 8 }}>
                Each computer says where the store is on it (a drive letter on Windows, /Volumes/… on a Mac), so the same models open everywhere. Choosing another folder doesn't move any files.
              </p>
            </>
          )}
          {store.problem && <div className="notice">{store.problem}</div>}
        </div>
        {pathPicker.mismatchModal}
      </div>
    );
  }

  return (
    <div className="vault-settings">
      {error && <div className="notice error">{error}</div>}
      {pathPicker.error && !pathPicker.hasMismatch && <div className="notice error">{pathPicker.error}</div>}
      {note && <div className="notice">{note}</div>}
      <div className="card">
        <h3>Where models are kept</h3>
        <p className="muted small">
          Each model gets its own folder, with readable names, so you can browse the store in Finder or Explorer without SpoolBook. Models are big, so the store can live on its own drive or share, apart from the library.
        </p>
        <div className="seg">
          <button className={store.location === "library" ? "on" : ""} onClick={onChooseInLibrary}>In the library</button>
          <button className={store.location === "elsewhere" ? "on" : ""} disabled={pathPicker.busy} onClick={() => void onChooseElsewhere()}>Somewhere else…</button>
        </div>
        {confirmInLibrary && (
          <div className="notice" role="alert" style={{ marginTop: 10 }}>
            <div style={{ marginBottom: 8 }}>
              This library currently keeps its models in a separate folder on your other computers. Switching to <b>In the library</b> changes it for <b>every</b> computer sharing this library.
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn small-btn primary" onClick={() => void set("library")}>
                Switch for every computer
              </button>
              <button type="button" className="btn small-btn" onClick={() => setConfirmInLibrary(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        <p className="small">
          {store.location === "library" ? <>A <b>models</b> folder in the library: {store.default_path}</> : store.path ? <>On this computer: <b>{store.path}</b></> : "Not set on this computer yet."}
        </p>
        {mode === "all" && store.location === "elsewhere" && (
          <>
            <button className="btn small-btn" disabled={pathPicker.busy} onClick={() => void pathPicker.pick()}>
              {pathPicker.busy ? "Checking…" : "Change where it is on this computer…"}
            </button>
            <p className="muted small">Each computer says where the store is on it (a drive letter on Windows, /Volumes/… on a Mac), so the same models open everywhere. Choosing another folder doesn't move any files.</p>
          </>
        )}
        {mode === "hub" && store.location === "elsewhere" && (
          <p className="muted small">Change where this folder lives on each computer in Device Settings › Hub connection.</p>
        )}
        {store.problem && <div className="notice">{store.problem}</div>}
      </div>
      {pathPicker.mismatchModal}
      <div className="card">
        <h3>Categories</h3>
        <p className="muted small">Model folders follow these: personal/&lt;category&gt;/&lt;subcategory&gt;/&lt;model&gt;. Tags don't make folders, so use them freely.</p>
        <div className="vault-cats">
          {cats.map((c) => (
            <div key={c.folder} className="vault-cat">
              <div>
                <b>{c.name}</b> <span className="muted small">{c.folder}/</span>
                {c.folder !== "other" && (
                  <button className="linkish small" onClick={() => saveCats(cats.filter((x) => x.folder !== c.folder))} title="Models already in it keep their folder">Remove</button>
                )}
              </div>
              <div className="chips">
                {c.subs.map((s) => (
                  <span key={s.folder} className="tag">
                    {s.name}{" "}
                    <button className="linkish" aria-label={`Remove ${s.name}`} onClick={() => saveCats(cats.map((x) => (x.folder === c.folder ? { ...x, subs: x.subs.filter((y) => y.folder !== s.folder) } : x)))}>×</button>
                  </span>
                ))}
                <input className="vault-sub-input" placeholder="+ Subcategory" value={newSub[c.folder] ?? ""} onChange={(e) => setNewSub({ ...newSub, [c.folder]: e.target.value })} onKeyDown={(e) => e.key === "Enter" && addSub(c)} />
              </div>
            </div>
          ))}
        </div>
        <div className="vault-pick">
          <input className="search" placeholder="New category" value={newCat} onChange={(e) => setNewCat(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addCat()} />
          <button className="btn small-btn" disabled={!slug(newCat)} onClick={addCat}>Add category</button>
        </div>
        <p className="muted small">Removing one doesn't move models already in it. Pick a new category for them in Edit details.</p>
      </div>
    </div>
  );
}
