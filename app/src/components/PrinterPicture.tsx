import { useState } from "react";
import { api } from "../api";
import type { Companion, StoredRecord } from "../types";
import Icon from "./Icon";

/**
 * A printer's picture: your own if you added one, else the catalog model's
 * picture from OrcaSlicer's profiles, else a plain printer icon.
 */
export default function PrinterPicture(props: { c: Companion; size?: number; className?: string }) {
  const { c } = props;
  const size = props.size ?? 96;
  // Catalog ids are the model name as a slug, so older printers without one still find theirs.
  const id = c.catalog_id || c.model.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const src = typeof c.picture === "string" && c.picture.startsWith("data:image/") ? c.picture : id ? `/printers/${id}.webp` : null;
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <span className={`printer-pic ${props.className ?? ""}`} style={{ width: size, height: size }}>
      {src && broken !== src ? (
        <img src={src} alt="" loading="lazy" onError={() => setBroken(src)} />
      ) : (
        <span className="printer-pic-none"><Icon name="anvil" size={Math.round(size * 0.45)} /></span>
      )}
    </span>
  );
}

/** Shrinks an image file to fit `max` pixels and returns it as a data URL (WebP, or PNG where WebP isn't supported). */
async function shrink(file: File, max = 320): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => fail(new Error("That file isn't a picture SpoolBook can read."));
      i.src = url;
    });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k));
    const h = Math.max(1, Math.round(img.naturalHeight * k));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d")?.drawImage(img, 0, 0, w, h);
    const webp = canvas.toDataURL("image/webp", 0.82);
    return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Change or reset a printer's picture. Your picture is saved, shrunk, in the printer's record so it syncs. */
export function PictureControls(props: { rec: StoredRecord<Companion>; onSaved: () => Promise<void> | void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const own = typeof props.rec.record.picture === "string";
  const save = async (picture: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const rec: Companion = { ...props.rec.record };
      if (picture) rec.picture = picture;
      else delete rec.picture;
      await api.saveRecord("companion", rec, props.rec.path, props.rec.version);
      await props.onSaved();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="picture-controls">
      <label className={`btn ${busy ? "disabled" : ""}`}>
        {own ? "Change picture…" : "Use my own picture…"}
        <input type="file" accept="image/*" hidden disabled={busy} onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) { try { await save(await shrink(f)); } catch (x) { setError(String(x).replace(/^Error: /, "")); } } }} />
      </label>
      {own && <button className="btn" disabled={busy} onClick={() => save(null)}>Use the default</button>}
      {error && <div className="notice error small">{error}</div>}
    </div>
  );
}
