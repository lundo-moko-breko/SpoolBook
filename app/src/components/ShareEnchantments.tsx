import { useState } from "react";
import { api } from "../api";
import { cantShare, sharePack, submitLink } from "../shareEnchantments.pure";
import type { Enchantment } from "../types";
import CloseX from "./CloseX";

/** Makes a file of your enchantments for others, or sends them in for everyone's list. */
export default function ShareEnchantments(props: { list: Enchantment[]; onClose: () => void }) {
  const [name, setName] = useState("");
  const [author, setAuthor] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [said, setSaid] = useState<string | null>(null);
  const list = props.list.filter((e) => picked.has(e.id));
  const ready = !!list.length && !!name.trim() && !!author.trim();
  const pack = ready ? sharePack({ name, author, list }) : null;
  const link = pack && submitLink(pack, name);
  const save = async () => {
    if (!pack) return;
    try {
      const { strToU8, zipSync } = await import("fflate");
      const bytes = zipSync(Object.fromEntries(Object.entries(pack.files).map(([k, v]) => [k, strToU8(v)])));
      const file = `${pack.id}-1.0.0.sbplugin`;
      if (await api.saveFile(file, bytes, { name: "SpoolBook plug-in", extensions: ["sbplugin"] })) setSaid(`Saved ${file}. Others add it on their Hub's computer, under Hub Settings › Plug-ins › Install from a file.`);
    } catch (e) {
      setSaid(String(e).replace(/^Error: /, ""));
    }
  };
  return (
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal share-ench" role="dialog" aria-label="Share enchantments" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Share enchantments</h2>
        <p className="small muted">{props.list.length ? "Pick the ones to share. Changes you made for your own printers aren't included." : "There's nothing to share yet. Make an enchantment, or change one of SpoolBook's, and it shows up here."}</p>
        {props.list.map((e) => {
          const no = cantShare(e);
          return (
            <label key={e.id} className="plugin-want">
              <input type="checkbox" disabled={no.length > 0 || !Object.keys(e.values).length} checked={picked.has(e.id)} onChange={(x) => { const next = new Set(picked); if (x.target.checked) next.add(e.id); else next.delete(e.id); setPicked(next); }} />
              <span>
                {e.name}
                <span className="small muted">{no.length ? `Can't be shared: it has ${no.join(", ")}` : e.about}</span>
              </span>
            </label>
          );
        })}
        <div className="form-grid">
          <label className="field">Name for the set<input value={name} maxLength={40} placeholder="Smooth minis" onChange={(e) => setName(e.target.value)} /></label>
          <label className="field">Your name or nickname<input value={author} maxLength={60} onChange={(e) => setAuthor(e.target.value)} /></label>
        </div>
        <p className="small muted">Everyone who gets it sees that name. Anyone may use and change what you share, without asking or naming you (CC0).</p>
        {said && <div className="notice">{said}</div>}
        {ready && !link && <div className="notice">This is too much to send in with the form. Save the file, and see "Submit it" in the guide to making plug-ins.</div>}
        <div className="modal-foot">
          <button className="btn" onClick={props.onClose}>Close</button>
          {link && <a className="btn" href={link} target="_blank" rel="noopener noreferrer">Submit for everyone…</a>}
          <button className="btn primary" disabled={!ready} onClick={save}>Save a file…</button>
        </div>
        {link && <p className="small muted">Submitting opens a public form on GitHub with this filled in. You need a GitHub account, and nothing is sent until you press the button there.</p>}
      </div>
    </div>
  );
}
