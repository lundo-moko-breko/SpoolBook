import { useMemo, useState } from "react";
import { api } from "../api";
import { guessFilament, parseProductPage, type ProductFacts } from "../productPage";
import { addFromBarcode } from "../pages/Scan";
import { sameColor } from "../spools";
import type { CatalogColor, Reagent, ResolvedReagent } from "../types";
import { useWorkshop } from "../workshop";
import FilamentPicker from "./FilamentPicker";
import { portal } from "./portal";
import Spool from "./Spool";
import CloseX from "./CloseX";

const STORE_NAME: Record<string, string> = { microcenter: "Micro Center", amazon: "Amazon" };

/**
 * Add a filament from a store's product page: open the page in your browser,
 * copy it (Select All, Copy) and paste it here. SpoolBook picks out the facts
 * (codes, temperatures, spool size), you check them, and they go into your
 * own library. Nothing is fetched: the page is only what you paste.
 */
export default function ProductPageDialog(props: { onClose: () => void; onDone?: (reagentId: string) => void }) {
  const ws = useWorkshop();
  const [link, setLink] = useState("");
  const [text, setText] = useState("");
  const facts = useMemo<ProductFacts | null>(() => (text.trim().length > 40 ? parseProductPage(text, link.trim() || undefined) : null), [text, link]);
  const guess = useMemo(() => (facts ? guessFilament(ws.loaded?.reagents ?? [], facts) : null), [facts, ws.loaded]);
  const [picked, setPicked] = useState<ResolvedReagent | null>(null);
  const [picking, setPicking] = useState(false);
  const r = picked ?? guess?.r ?? null;
  const [colorEdit, setColorEdit] = useState<string | null>(null);
  const color = colorEdit ?? guess?.color ?? facts?.color ?? "";
  const known: CatalogColor | undefined = r?.reagent.colors?.find((c) => sameColor(c.name, color));
  const hasTemps = !!r?.reagent.nozzle_temp?.min;
  const [useTemps, setUseTemps] = useState<boolean | null>(null);
  const saveTemps = useTemps ?? !hasTemps;
  const [spools, setSpools] = useState(ws.colorsOnly ? 0 : 1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const save = async () => {
    if (!r || !facts || !color.trim()) return;
    setErr("");
    setBusy(true);
    try {
      const reagent = r.reagent;
      // Your own copy of this filament's facts, laid over the catalog's (only what the page adds).
      const mine = r.hits.find((h) => h.layer === "personal");
      const have = mine ? ((await api.listRecords<Reagent>("reagent")).records.find((x) => x.path === mine.path)?.record as Reagent | undefined) : undefined;
      const rec: Reagent = have ? { ...have } : ({ id: r.id, brand: reagent.brand, name: reagent.name, family: reagent.family } as Reagent);
      if (saveTemps && facts.nozzle) rec.nozzle_temp = { ...(rec.nozzle_temp ?? {}), min: facts.nozzle[0], max: facts.nozzle[1] };
      if (saveTemps && facts.bed) rec.bed_temp = facts.bed[0] < facts.bed[1] ? { ...(rec.bed_temp ?? {}), range: facts.bed } : { ...(rec.bed_temp ?? {}), default: facts.bed[0] };
      // Specs and tags the page states, only where the filament has none yet.
      if (facts.density && reagent.density == null) rec.density = facts.density;
      if (facts.hardness && !reagent.hardness) rec.hardness = facts.hardness;
      if (facts.speed && !reagent.print_speed) rec.print_speed = facts.speed[0] === facts.speed[1] ? { max: facts.speed[1] } : { min: facts.speed[0], max: facts.speed[1] };
      if (facts.tensile_mpa && reagent.tensile_mpa == null) rec.tensile_mpa = facts.tensile_mpa;
      if (facts.elongation_pct && reagent.elongation_pct == null) rec.elongation_pct = facts.elongation_pct;
      if (facts.tolerance && reagent.diameter_tolerance == null) rec.diameter_tolerance = facts.tolerance;
      if (facts.fiber_pct && reagent.fiber_pct == null) rec.fiber_pct = facts.fiber_pct;
      if (facts.abrasive && !reagent.abrasive) rec.abrasive = true;
      const newTraits = facts.traits.filter((t) => !(reagent.traits ?? []).includes(t));
      // Traits replace the catalog's when laid over, so keep those too.
      if (newTraits.length) rec.traits = [...new Set([...(rec.traits ?? reagent.traits ?? []), ...newTraits])];
      const pkg = {
        ...(facts.weight_g ? { weight_g: facts.weight_g } : {}),
        ...(facts.diameter ? { diameter: facts.diameter } : {}),
        ...(facts.upc ? { gtin: facts.upc } : {}),
        ...(facts.cardboard ? { spool_type: "cardboard" } : {}),
        ...(facts.refill ? { refill: true } : {}),
        ...(facts.spool?.diameter ? { spool_diameter_mm: facts.spool.diameter } : {}),
        ...(facts.spool?.width ? { spool_width_mm: facts.spool.width } : {}),
        ...(facts.spool?.hub ? { spool_hub_mm: facts.spool.hub } : {}),
        source: facts.store ?? "product page",
      };
      const colors = [...((rec.colors as CatalogColor[] | undefined) ?? [])];
      const i = colors.findIndex((c) => sameColor(c.name, color));
      const base: CatalogColor = i >= 0 ? colors[i] : { name: known?.name ?? color.trim(), ...(known?.hex ? { hex: known.hex } : {}) };
      // A color's packages replace the catalog's when laid over, so keep those too.
      const pkgs = [...(base.packages ?? known?.packages ?? [])];
      if (!pkgs.some((p) => (facts.upc && p.gtin === facts.upc) || JSON.stringify(p) === JSON.stringify(pkg))) pkgs.push(pkg);
      const retail = [...(base.retail ?? known?.retail ?? [])];
      if (facts.sku && facts.store) {
        const price = facts.price
          ? {
              now: facts.price.sale ?? facts.price.list,
              ...(facts.price.sale != null ? { regular: facts.price.list } : {}),
              currency: facts.price.currency,
              seen: new Date().toISOString().slice(0, 10),
            }
          : undefined;
        const at = retail.findIndex((x) => x.sku === facts.sku);
        const entry = { ...(at >= 0 ? retail[at] : { store: facts.store, sku: facts.sku }), ...(facts.mfr_part ? { part: facts.mfr_part } : {}), ...(price ? { price } : {}) };
        if (at >= 0) retail[at] = entry;
        else retail.push(entry);
      }
      const next: CatalogColor = { ...base, packages: pkgs, ...(retail.length ? { retail } : {}) };
      if (i >= 0) colors[i] = next;
      else colors.push(next);
      rec.colors = colors as Reagent["colors"];
      const src = { kind: "vendor_page", name: `${facts.store ? STORE_NAME[facts.store] ?? facts.store : "Store"} product page (pasted by you)`, ...(link.trim() ? { url: link.trim() } : {}), retrieved: new Date().toISOString().slice(0, 10) };
      const sources = [...((rec.sources as unknown[] | undefined) ?? [])];
      if (!sources.some((s) => JSON.stringify(s) === JSON.stringify(src))) sources.push(src);
      rec.sources = sources as Reagent["sources"];
      await api.saveRecord("reagent", rec, mine?.path, mine?.version);
      await ws.reload();
      const codes = [facts.upc, facts.sku].filter(Boolean) as string[];
      await addFromBarcode(ws, r, next.name, next.hex, spools, codes);
      await ws.reload();
      props.onDone?.(r.id);
      props.onClose();
    } catch (e) {
      setErr(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal product-page" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Add from a product page</h2>
        <div className="muted small">
          Open the product page in your browser, select all (⌘A or Ctrl+A), copy, and paste it below. SpoolBook keeps the facts (codes,
          temperatures, spool size) in your library. The page's text and photos aren't kept.
        </div>
        <label>
          Link <span className="muted small">(optional, kept as the source)</span>
          <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://www.microcenter.com/product/…" />
        </label>
        <label>
          The page
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} placeholder="Paste the whole page, or just its title and specs" />
        </label>
        {facts && (
          <div className="pp-found">
            {facts.title && <div><b>{facts.title}</b></div>}
            <div className="small">{facts.found.length ? `Found: ${facts.found.join(" · ")}` : "Nothing recognised yet. Make sure the specs are in what you pasted."}</div>
            <div className="pp-pick">
              {r ? <Spool color={known ?? { name: color, hex: undefined }} size={30} traits={r.reagent.traits} /> : null}
              <button className="btn" onClick={() => setPicking(true)}>{r ? `${r.reagent.brand} ${r.reagent.name}` : "Pick the filament…"}</button>
              <input value={color} onChange={(e) => setColorEdit(e.target.value)} placeholder="Color" aria-label="Color" list="pp-colors" />
              <datalist id="pp-colors">
                {(r?.reagent.colors ?? []).map((c) => <option key={c.name} value={c.name} />)}
              </datalist>
              {r && color && <span className="small muted">{known ? "a color it has" : "a new color for it"}</span>}
            </div>
            {r && (facts.nozzle || facts.bed) && (
              <label className="check small">
                <input type="checkbox" checked={saveTemps} onChange={(e) => setUseTemps(e.target.checked)} />
                Use these temperatures for {r.reagent.name}
                {hasTemps ? ` (now ${r.reagent.nozzle_temp?.min}–${r.reagent.nozzle_temp?.max} °C)` : " (it has none yet)"}
              </label>
            )}
            {!ws.colorsOnly && (
              <label className="check small">
                Add spools
                <input type="number" min={0} max={20} value={spools} onChange={(e) => setSpools(Math.max(0, Math.min(20, Number(e.target.value) || 0)))} style={{ width: 56 }} />
                <span className="muted">(0 just remembers it)</span>
              </label>
            )}
          </div>
        )}
        {err && <div className="notice error small">{err}</div>}
        <div className="modal-foot">
          <button className="btn" onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !r || !color.trim()} onClick={save}>Save</button>
        </div>
        {picking && (
          <FilamentPicker
            title="Which filament is on this page?"
            onClose={() => setPicking(false)}
            onPick={(x) => {
              setPicked(x);
              setPicking(false);
            }}
          />
        )}
      </div>
    </div>,
  );
}
