import { spoolMayWarp, typicalDrying } from "../drying";
import { useState, type ReactNode } from "react";
import { api, inDemo } from "../api";
import type { CatalogColor, Layer, ResolvedReagent } from "../types";
import { familyColor, fmt, LAYER_LABEL, OPEN_DATA, tempsText } from "../util";
import { useWorkshop } from "../workshop";
import OwnColors from "./OwnColors";
import Spool from "./Spool";
import SpoolList from "./SpoolList";
import FilamentLedger from "./FilamentLedger";
import FilamentPresets from "./FilamentPresets";
import AttunementCard from "./Attunement";
import { colorCount } from "../spools";
import ReagentEditor, { type EditorMode } from "./ReagentEditor";
import { RecordNotesSection } from "./lore/Notes";
import { TRAIT_HELP, TRAIT_LABEL } from "../productPage";
import { useLoreContext } from "../loreContext";

const CONFIDENCE_HELP: Record<string, string> = {
  draft: "Collected from a community profile or summary, not yet checked on real prints.",
  tested: "At least one person printed with it and confirmed it works.",
  proven: "Confirmed by several people on several printer models.",
  verified: "Checked against the spool label or data sheet by a Loremaster.",
};

export default function ReagentDetail(props: { item: ResolvedReagent; focusSpool?: string }) {
  const { item } = props;
  const ws = useWorkshop();
  const r = item.reagent;
  const mine = item.hits.find((h) => h.layer === "personal");
  const onlyMine = item.hits.every((h) => h.layer === "personal");
  const owned = ws.stashById.get(item.id);
  useLoreContext(
    owned
      ? { kind: "stash_filament", id: owned.record.id, reagentId: item.id, label: `${r.brand} ${r.name}` }
      : { kind: "reagent", id: item.id, label: `${r.brand} ${r.name}` },
  );
  const base = r.variant_of ? ws.reagentById.get(r.variant_of) : undefined;
  const allVariants = (ws.loaded?.reagents ?? []).filter((x) => x.reagent.variant_of === item.id);
  const isPersonal = (x: ResolvedReagent) => x.hits.some((h) => h.layer === "personal");
  const variants = allVariants.filter(isPersonal);
  const related = allVariants.filter((x) => !isPersonal(x));
  const noLibrary = !ws.status?.library;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [owning, setOwning] = useState(false);
  const [editor, setEditor] = useState<EditorMode | null>(null);
  const layers = [...new Set(item.hits.map((h) => h.layer))];

  // Small "from" marker when a value overrides the bottom layer, or when a
  // variant changes it from the original.
  const from = (field: string): ReactNode => {
    if (base) {
      return item.inherited?.includes(field) ? null : <span className="layer personal" title="Changed in your variant">yours</span>;
    }
    const l: Layer | undefined = item.field_layers[field];
    if (!l || layers.length < 2 || l === layers[0]) return null;
    return <span className={`layer ${l}`} title={`From ${LAYER_LABEL[l]}`}>{LAYER_LABEL[l]}</span>;
  };

  const removeMine = async () => {
    if (!mine) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteRecord(mine.path, mine.version);
      if (owned && onlyMine) await api.deleteRecord(owned.path, owned.version);
      await ws.reload();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const bed = r.bed_temp ?? {};
  const plates: [string, number | undefined][] = [
    ["Textured PEI", bed.textured_pei],
    ["Smooth PEI", bed.smooth_pei],
    ["Cool plate", bed.cool_plate],
    ["Engineering", bed.engineering],
    ["SuperTack", bed.supertack],
  ];
  const flags = [
    r.needs_enclosure && "Needs enclosure",
    r.abrasive && "Abrasive: hardened nozzle",
    r.soluble && "Soluble",
    r.support_role ? "Support material" : null,
  ].filter(Boolean) as string[];

  return (
    <div>
      <div className="brandline">{r.brand}</div>
      <h2>{r.name}</h2>
      <div className="tags">
        <span className="tag" style={{ background: familyColor(r.family), color: "#fff" }}>{r.family}</span>
        {r.material && r.material !== r.family && <span className="tag">{r.material}</span>}
        {(r.traits ?? []).map((t) => (
          <span key={t} className="tag" title={TRAIT_HELP[t]}>{TRAIT_LABEL[t] ?? t.replace(/_/g, " ")}</span>
        ))}
        {flags.map((f) => (
          <span key={f} className="tag warn">{f}</span>
        ))}
        {layers.map((l) => (
          <span key={l} className={`layer ${l}`}>{LAYER_LABEL[l]}</span>
        ))}
        {r.confidence && (
          <span className="tag" title={CONFIDENCE_HELP[r.confidence.level]}>
            Confidence: {r.confidence.level}
            {r.confidence.proved_by > 0 ? ` · ${r.confidence.proved_by} proofs` : ""}
          </span>
        )}
      </div>

      {base && (
        <div className="notice small">
          Your variant of{" "}
          <button className="linkish" onClick={() => ws.go("filaments", base.id)}>
            {base.reagent.brand} {base.reagent.name}
          </button>
          . Values marked <span className="layer personal">yours</span> are changed; the rest follow the original.
        </div>
      )}

      {owned && (
        <div className="owned-strip">
          {owned.record.colors.map((c) => (
            <span key={c.name} className="owned-pill">
              <Spool color={c} size={22} traits={r.traits} />
              {c.name}
              {!ws.colorsOnly && colorCount(ws.spools, item.id, c) > 1 && <span className="muted"> ×{colorCount(ws.spools, item.id, c)}</span>}
            </span>
          ))}
        </div>
      )}

      <div className="actions">
        <button className="btn primary" disabled={noLibrary} onClick={() => setOwning(true)} title={noLibrary ? "Choose a library folder first" : ""}>
          {owned ? (ws.colorsOnly ? "Edit colors" : "Edit colors and counts") : "I own this"}
        </button>
        {!base && (
          <button className="btn" disabled={noLibrary} onClick={() => setEditor({ mode: "variant", base: item })}>
            Make a variant
          </button>
        )}
        {onlyMine && (
          <button className="btn" disabled={busy} onClick={() => setEditor({ mode: "edit", item })}>
            Edit
          </button>
        )}
        {mine && (
          <button className="btn danger" disabled={busy} onClick={removeMine}>
            {onlyMine ? "Delete" : "Remove my changes"}
          </button>
        )}
      </div>
      {owned && !ws.colorsOnly && <SpoolList stash={owned} reagent={item} focusSpool={props.focusSpool} />}
      {owned && <FilamentLedger stash={owned} reagent={item} />}
      {owned && <FilamentPresets item={item} stash={owned.record} />}
      {!noLibrary && ws.companions.length > 0 && <AttunementCard reagent={item.id} />}
      {variants.length > 0 && (
        <div className="small" style={{ marginBottom: 14 }}>
          <span className="muted">Your variants: </span>
          {variants.map((v, i) => (
            <span key={v.id}>
              {i > 0 && ", "}
              <button className="linkish" onClick={() => ws.go("filaments", v.id)}>{v.reagent.name}</button>
            </span>
          ))}
        </div>
      )}
      {related.length > 0 && (
        <div className="small" style={{ marginBottom: 14 }}>
          <span className="muted">Based on this filament: </span>
          {related.map((v, i) => (
            <span key={v.id}>
              {i > 0 && ", "}
              <button className="linkish" onClick={() => ws.go("filaments", v.id)}>{v.reagent.name}</button>
            </span>
          ))}
        </div>
      )}
      {error && <div className="notice error">{error}</div>}

      <div className="cards">
        <div className="card">
          <h3>Nozzle</h3>
          <div className="big">{tempsText(r.nozzle_temp?.recommended, r.nozzle_temp?.min, r.nozzle_temp?.max) || "–"}</div>
          <div className="kv"><span className="k">Range</span><span className="v">{r.nozzle_temp?.min != null ? `${fmt(r.nozzle_temp.min)}–${fmt(r.nozzle_temp.max)} °C` : "–"} {from("nozzle_temp")}</span></div>
          <div className="kv"><span className="k">First layer</span><span className="v">{fmt(r.nozzle_temp?.first_layer, "°C")}</span></div>
          {(r.speed_temps ?? []).map((t) => (
            <div key={t.speed.join("-")} className="kv">
              <span className="k">At {t.speed[0]}–{t.speed[1]} mm/s</span>
              <span className="v">{t.nozzle[0]}–{t.nozzle[1]} °C</span>
            </div>
          ))}
        </div>
        <div className="card">
          <h3>Bed</h3>
          {plates.some(([, v]) => v != null) ? (
            plates.filter(([, v]) => v != null).map(([k, v]) => (
              <div key={k} className="kv"><span className="k">{k}</span><span className="v">{fmt(v, "°C")}</span></div>
            ))
          ) : (
            <>
              <div className="big">{tempsText(bed.default, bed.range?.[0], bed.range?.[1]) || "–"}</div>
              {bed.range && <div className="kv"><span className="k">Range</span><span className="v">{bed.range[0]}–{bed.range[1]} °C</span></div>}
            </>
          )}
          <div className="kv"><span className="k" /><span className="v">{from("bed_temp")}</span></div>
        </div>
        <div className="card">
          <h3>Flow</h3>
          <div className="kv"><span className="k">Max volumetric speed</span><span className="v">{fmt(r.max_volumetric_speed, "mm³/s")} {from("max_volumetric_speed")}</span></div>
          <div className="kv"><span className="k">Flow ratio</span><span className="v">{fmt(r.flow_ratio)} {from("flow_ratio")}</span></div>
          <div className="kv"><span className="k">Density</span><span className="v">{fmt(r.density, "g/cm³")} {from("density")}</span></div>
          <div className="kv"><span className="k">Diameter</span><span className="v">{fmt(r.diameter, "mm")}</span></div>
        </div>
        {(r.hardness || r.print_speed || r.tensile_mpa || r.elongation_pct || r.diameter_tolerance || r.fiber_pct) && (
          <div className="card">
            <h3>Specs</h3>
            {r.hardness && <div className="kv"><span className="k">Hardness</span><span className="v">{r.hardness} {from("hardness")}</span></div>}
            {r.print_speed && (
              <div className="kv">
                <span className="k">Print speed</span>
                <span className="v">{r.print_speed.min != null ? `${r.print_speed.min}–${r.print_speed.max} mm/s` : `up to ${r.print_speed.max} mm/s`} {from("print_speed")}</span>
              </div>
            )}
            {r.fiber_pct != null && <div className="kv"><span className="k">Fiber</span><span className="v">{r.fiber_pct}%</span></div>}
            {r.tensile_mpa != null && <div className="kv"><span className="k">Tensile strength</span><span className="v">{r.tensile_mpa} MPa</span></div>}
            {r.elongation_pct != null && <div className="kv"><span className="k">Elongation at break</span><span className="v">{r.elongation_pct}%</span></div>}
            {r.diameter_tolerance != null && <div className="kv"><span className="k">Diameter tolerance</span><span className="v">±{r.diameter_tolerance} mm</span></div>}
          </div>
        )}
        <div className="card">
          <h3>Cooling and care</h3>
          <div className="kv"><span className="k">Part fan</span><span className="v">{r.fan?.min != null ? `${fmt(r.fan.min)}–${fmt(r.fan.max)} %` : "–"} {from("fan")}</span></div>
          <div className="kv"><span className="k">Overhang fan</span><span className="v">{fmt(r.fan?.overhang, "%")}</span></div>
          <div className="kv"><span className="k">Chamber</span><span className="v">{fmt(r.chamber_temp, "°C")}</span></div>
          <div className="kv"><span className="k">Drying</span><span className="v">{r.drying?.temp != null ? `${tempsText(r.drying.range ? undefined : r.drying.temp, r.drying.range?.[0], r.drying.range?.[1])}${r.drying.hours_range ? `, ${r.drying.hours_range.join("–")} h` : r.drying.hours ? `, ${fmt(r.drying.hours)} h` : ""}` : typicalDrying(r) ?? "–"}</span></div>
          {spoolMayWarp(r) && <div className="small muted">Plastic spools can warp above 70 °C. Dry it on a cardboard or heat-resistant spool.</div>}
        </div>
      </div>

      {(r.colors?.length ?? 0) > 0 && <CatalogColors colors={r.colors!} traits={r.traits} />}

      {r.notes && (
        <>
          <div className="section-title">Notes {from("notes")}</div>
          <div className="notice">{r.notes}</div>
        </>
      )}

      <RecordNotesSection kind="reagent" id={item.id} label={`${r.brand} ${r.name}`} heading="Private notes" />

      <div className="section-title">Where these values come from</div>
      <div className="card">
        {(r.sources ?? []).map((s, i) => (
          <div key={i} className="source">
            <div>
              <strong>{s.name ?? s.kind}</strong>
              {s.ref && <span className="muted"> · {s.ref}</span>}
              {s.date && <span className="muted"> · {s.date}</span>}
              {typeof s.license === "string" && <span className="muted"> · {s.license}</span>}
            </div>
            {s.preset && <div className="small muted">Preset: {s.preset}{s.variants && s.variants > 1 ? ` (+${s.variants - 1} printer-specific versions)` : ""}</div>}
            {s.file && <div className="small muted">File: {s.file}</div>}
            {s.note && <div className="small muted">{s.note}</div>}
            {s.tuned_for && s.tuned_for.length > 0 && (
              <div className="small" style={{ marginTop: 4 }}>
                <span className="muted">Tuned versions for: </span>
                {s.tuned_for.join(", ")}
              </div>
            )}
            {s.url && <div className="small">{inDemo ? <span className="muted">{s.url}</span> : <a href={s.url} target="_blank" rel="noreferrer">{s.url}</a>}</div>}
          </div>
        ))}
        {item.hits.map((h) => (
          <div key={h.path + h.layer} className="small muted">
            <span className={`layer ${h.layer}`}>{LAYER_LABEL[h.layer]}</span> <span className="path">{h.path}</span>
          </div>
        ))}
      </div>
      {owning && <OwnColors reagent={item} existing={owned} onClose={() => setOwning(false)} />}
      {editor && (
        <ReagentEditor
          editor={editor}
          existingIds={new Set(ws.reagentById.keys())}
          onClose={() => setEditor(null)}
          onSaved={async (id) => {
            setEditor(null);
            await ws.reload();
            ws.go("filaments", id);
          }}
        />
      )}
    </div>
  );
}

const STORE_NAME: Record<string, string> = { microcenter: "Micro Center" };

/** "$17.99 (on sale, usually $24.99), seen 2026-12-05" */
function priceText(p: { now: number; regular?: number; currency: string; seen: string }): string {
  const m = (n: number) => (p.currency === "USD" ? `$${n.toFixed(2)}` : `${n.toFixed(2)} ${p.currency}`);
  return `${m(p.now)}${p.regular != null ? ` (on sale, usually ${m(p.regular)})` : ""}, seen ${p.seen}`;
}
const DB_NAME: Record<string, string> = Object.fromEntries(OPEN_DATA.map((d) => [d.key, d.name]));

/** The colors a line comes in, with barcode and database markers. */
function CatalogColors(props: { colors: CatalogColor[]; traits?: string[] }) {
  const [all, setAll] = useState(false);
  const list = props.colors.filter((c) => !c.discontinued);
  const shown = all ? list : list.slice(0, 24);
  const codes = list.reduce((n, c) => n + (c.packages ?? []).filter((p) => p.gtin).length, 0);
  const dbs = [...new Set(list.flatMap((c) => Object.keys(c.catalog ?? {})))].map((k) => DB_NAME[k] ?? k);
  return (
    <>
      <div className="section-title">
        Colors <span className="muted">· {list.length}{codes ? ` · ${codes} barcodes` : ""}</span>
      </div>
      <div className="color-grid">
        {shown.map((c) => {
          const gtins = (c.packages ?? []).filter((p) => p.gtin);
          const tip = [
            c.hex,
            c.hex_source && `hex from ${c.hex_source === "community" ? "the open databases" : c.hex_source}`,
            gtins.length > 0 && `barcodes: ${gtins.map((p) => `${p.gtin}${p.weight_g ? ` (${p.weight_g} g)` : ""}`).join(", ")}`,
            c.td != null && `TD ${c.td}`,
            c.retail?.length &&
              c.retail.map((x) => `${STORE_NAME[x.store] ?? x.store} SKU ${x.sku}${x.price ? `, ${priceText(x.price)}` : ""}`).join(", "),
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <div key={c.name} className="color-cell" title={tip}>
              <Spool color={c} size={22} traits={[...(props.traits ?? []), ...(c.traits ?? [])]} />
              <span className="nm">{c.name}</span>
              {gtins.length > 0 && <span className="bc" aria-label="Has a barcode">▮▯▮</span>}
            </div>
          );
        })}
      </div>
      {list.length > shown.length && (
        <button className="linkish small" style={{ marginTop: 6 }} onClick={() => setAll(true)}>
          Show all {list.length} colors
        </button>
      )}
      {dbs.length > 0 && <div className="small muted" style={{ marginTop: 6 }}>Colors from {dbs.join(", ")}.</div>}
    </>
  );
}
