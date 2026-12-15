import { useEffect, useState } from "react";
import { api } from "../api";
import type { VaultCategory, VaultStore } from "../types";

const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\+/g, " plus ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

/** Settings › Models: where the model store is, and the categories its folders follow. */
export default function VaultSettings() {
  const [store, setStore] = useState<VaultStore | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [newCat, setNewCat] = useState("");
  const [newSub, setNewSub] = useState<Record<string, string>>({});

  useEffect(() => {
    api.vaultStore().then(setStore).catch((e) => setError(String(e).replace(/^Error: /, "")));
  }, []);
  if (error && !store) return <div className="notice error">{error}</div>;
  if (!store) return <div className="muted">Loading…</div>;

  const set = async (location: "library" | "elsewhere", path?: string | null, categories?: VaultCategory[]) => {
    setError(null);
    setNote(null);
    try {
      setStore(await api.vaultStoreSet(location, path, categories));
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

  return (
    <div className="vault-settings">
      {error && <div className="notice error">{error}</div>}
      {note && <div className="notice">{note}</div>}
      <div className="card">
        <h3>Where models are kept</h3>
        <p className="muted small">
          Each model gets its own folder, with readable names, so you can browse the store in Finder or Explorer without SpoolBook. Models are big, so the store can live on its own drive or share, apart from the library.
        </p>
        <div className="seg">
          <button className={store.location === "library" ? "on" : ""} onClick={() => set("library")}>In the library</button>
          <button className={store.location === "elsewhere" ? "on" : ""} onClick={async () => { const p = await api.pickAnyFolder("Choose the model store's folder"); if (p) set("elsewhere", p); }}>Somewhere else…</button>
        </div>
        <p className="small">
          {store.location === "library" ? <>A <b>models</b> folder in the library: {store.default_path}</> : store.path ? <>On this computer: <b>{store.path}</b></> : "Not set on this computer yet."}
        </p>
        {store.location === "elsewhere" && (
          <>
            <button className="btn small-btn" onClick={async () => { const p = await api.pickAnyFolder("Where is the model store on this computer?"); if (p) set("elsewhere", p); }}>Change where it is on this computer…</button>
            <p className="muted small">Each computer says where the store is on it (a drive letter on Windows, /Volumes/… on a Mac), so the same models open everywhere. Choosing another folder doesn't move any files.</p>
          </>
        )}
        {store.problem && <div className="notice">{store.problem}</div>}
      </div>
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
