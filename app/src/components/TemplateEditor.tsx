import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { corrected, describeTarget, labelAddress, labelsPdf, lastPaperPrinter, NO_NUDGE, nudged, paperPrinters, saveLabelSettings, showCode, type LabelFace, type LabelKind } from "../labels";
import {
  AUTO_TEMPLATE,
  FIELD_NAME,
  PT,
  SAMPLE_VALUES,
  allTemplates,
  autoFields,
  newFieldId,
  shapeOf,
  stocksFor,
  type FieldKind,
  type LabelTemplate,
  type TemplateField,
  LABEL_KINDS,
} from "../labelTemplates";
import { useWorkshop } from "../workshop";
import { LabelPreview } from "./LabelPrinter";
import { TemplatePreview } from "./TemplatePreview";

const mm = (v: number) => Math.round(v * 10) / 10;
const plain = ({ builtin: _b, changed: _c, ...t }: LabelTemplate): LabelTemplate => t;

/**
 * The label template editor: every template (built-in ones too: your
 * changes are kept in the library, with Reset), which one new sheets use,
 * and a visual editor with a live preview at real proportions and a test print.
 */
export default function TemplateEditor(props: { onClose: () => void; onStocks: () => void }) {
  const ws = useWorkshop();
  const all = allTemplates(ws);
  const def = (ws.labelSettings?.record.default_template as string | undefined) ?? AUTO_TEMPLATE;
  const [currentId, setCurrentId] = useState(def);
  const [draft, setDraft] = useState<LabelTemplate | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [stockId, setStockId] = useState(ws.labelSettings?.record.layout ?? "avery-94102");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const current = draft ?? all.find((t) => t.id === currentId) ?? all[0];
  const stocks = stocksFor(current);
  const stock = stocks.find((l) => l.id === stockId) ?? stocks[0];
  const field = current.fields.find((f) => f.id === picked) ?? null;
  const editable = current.id !== AUTO_TEMPLATE;
  const address = labelAddress(ws);
  const library = ws.status?.library?.name;
  const round = current.shape === "round";

  // A real label to show (a spool's if there is one), with example values for anything it lacks.
  // Labels go on spools, locations and printers: preview any of them.
  const [sampleOn, setSampleOn] = useState<"spool" | "place" | "printer">("spool");
  const sample: LabelFace = useMemo(() => {
    if (sampleOn === "place") {
      const p = ws.places.find((x) => x.record.kind === "dryer" || x.record.kind === "dry_box") ?? ws.places.find((x) => x.record.kind !== "site" && x.record.kind !== "room") ?? ws.places[0];
      const base: LabelFace = p ? { code: "K7Q2MX", ...describeTarget(ws, { kind: "place", id: p.record.id }) } : { code: "K7Q2MX", title: "Dry box 1", sub: "Dry box", location: "Garage", values: { name: "Dry box 1", kind: "Dry box" } };
      return base;
    }
    if (sampleOn === "printer") {
      const c = ws.companions[0];
      return c ? { code: "K7Q2MX", ...describeTarget(ws, { kind: "companion", id: c.record.id }) } : { code: "K7Q2MX", title: "A1 Combo", sub: "Bambu Lab A1", values: { name: "A1 Combo", kind: "Bambu Lab A1" } };
    }
    const l = ws.labels.find((x) => x.record.target?.kind === "spool" && !x.record.aliases?.length) ?? ws.labels.find((x) => !x.record.aliases?.length);
    const base: LabelFace = l ? { code: showCode(l.record.id), ...describeTarget(ws, l.record.target) } : { code: "K7Q2MX", title: "SUNLU PETG", sub: "Black #2", details: "245 °C · bed 70 °C", location: "Dry box 1" };
    return { ...base, values: { ...SAMPLE_VALUES, ...(base.values ?? {}) } };
  }, [ws, sampleOn]);

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await f();
      await ws.reload();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  // What's saved: your own templates and your versions of built-in ones.
  const savedList = () => ((ws.labelSettings?.record.templates as LabelTemplate[] | undefined) ?? []).map(plain);
  const store = (list: LabelTemplate[], patch: Record<string, unknown> = {}) => saveLabelSettings(ws, { templates: list.map(plain), ...patch });

  const open = (id: string) => {
    setDraft(null);
    setPicked(null);
    setCurrentId(id);
  };
  const duplicate = () =>
    run(async () => {
      const auto = current.id === AUTO_TEMPLATE;
      const t: LabelTemplate = {
        id: `t-${newFieldId()}`,
        name: `${auto ? `Automatic on ${stock.name.split(" · ")[0]}` : current.name} (copy)`,
        shape: auto ? shapeOf(stock) : current.shape,
        fields: (auto ? autoFields(stock) : current.fields).map((f) => ({ ...f, id: newFieldId() })),
      };
      await store([...savedList(), t]);
      setDraft(null);
      setCurrentId(t.id);
    });
  const save = () =>
    run(async () => {
      if (!draft) return;
      const list = savedList();
      await store(list.some((t) => t.id === draft.id) ? list.map((t) => (t.id === draft.id ? plain(draft) : t)) : [...list, plain(draft)]);
      setDraft(null);
      setNote(current.builtin ? "Saved your version of this built-in template. Reset brings the original back." : `Saved "${current.name}". Every computer using this library prints with it.`);
    });
  const remove = () =>
    run(async () => {
      await store(
        savedList().filter((t) => t.id !== current.id),
        def === current.id && !current.builtin ? { default_template: undefined } : {},
      );
      setDraft(null);
      setPicked(null);
      if (!current.builtin) setCurrentId(AUTO_TEMPLATE);
    });
  const makeDefault = () => run(() => saveLabelSettings(ws, { default_template: current.id }));
  const kindDefaults = ws.labelSettings?.record.kind_defaults ?? {};
  const shape = current.shape;
  const toggleKind = (kind: LabelKind) =>
    run(() => {
      const now = { ...kindDefaults };
      const mine = now[kind]?.[shape] === current.id;
      now[kind] = { ...(now[kind] ?? {}), [shape]: mine ? undefined : current.id };
      return saveLabelSettings(ws, { kind_defaults: now });
    });
  const copyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(plain(current), null, 2));
      setNote("Copied the template as JSON. Paste it in the project thread to make it the shipped version.");
    } catch {
      setError("Couldn't copy here.");
    }
  };

  const edit = (f: TemplateField) => setDraft({ ...current, fields: current.fields.map((x) => (x.id === f.id ? f : x)) });
  const addField = (kind: FieldKind) => {
    const f: TemplateField = { id: newFieldId(), kind, x: 0.1, y: 0.4, w: 0.8, h: kind === "qr" ? 0.4 : 0.12, ...(kind === "text" ? { text: "Your text" } : {}) };
    setDraft({ ...current, fields: [...current.fields, f] });
    setPicked(f.id);
  };

  // Arrow keys nudge the picked field: 0.5 mm, or 0.1 mm with Shift.
  useEffect(() => {
    if (!field || !editable) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, select, textarea")) return;
      const step = e.shiftKey ? 0.1 : 0.5;
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!d) return;
      e.preventDefault();
      if (field.arc) edit({ ...field, y: Math.max(0, field.y + (field.arc === "top" ? d[1] : -d[1]) / Math.min(W, H)) });
      else edit({ ...field, x: Math.max(0, field.x + d[0] / W), y: Math.max(0, field.y + d[1] / H) });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const testPrint = () =>
    run(async () => {
      const per = stock.cols * stock.rows;
      const faces = Array.from({ length: Math.min(per, 200) }, () => sample);
      const pdf = await labelsPdf(faces, corrected(nudged(stock, ws.labelSettings?.record.nudge?.[stock.id] ?? NO_NUDGE), paperPrinters(ws).find((p) => p.id === lastPaperPrinter(ws))), address, 0, current, library);
      const ok = await api.saveFile(`SpoolBook template test ${current.name.replace(/[/\\:]/g, "-")}.pdf`, pdf, { name: "PDF", extensions: ["pdf"] });
      if (ok) setNote("Test sheet saved as a PDF. Print it at 100% (actual size) on plain paper.");
    });

  const W = stock.label.w;
  const H = stock.label.h;
  const D = Math.min(W, H);
  const set = (patch: Partial<TemplateField>) => field && edit({ ...field, ...patch });
  const pos = (k: "x" | "y" | "w" | "h", v: string) => set({ [k]: Math.max(0, Number(v) || 0) / (k === "x" || k === "w" ? W : H) });
  // The size a "fit" field comes out at, as a starting point when you turn Fit off.
  const fitSize = (f: TemplateField) => Math.max(3, Math.round(((f.arc ? f.h * D : (f.h * H) / 1.05) / PT) * 2) / 2);

  return (
    <div className="tpl-editor">
      <div className="tpl-head">
        <button className="linkish small" onClick={props.onClose}>‹ Labels</button>
        <h2>Label templates</h2>
        <button className="btn" onClick={props.onStocks} title="Page size, how many across and down, margins and spacing">Page layouts…</button>
      </div>
      <div className="tpl-body">
        <div className="tpl-list">
          {(["Built in", "Yours"] as const).map((g) => {
            const list = all.filter((t) => (g === "Built in" ? t.builtin : !t.builtin));
            return (
              <div key={g}>
                <div className="small muted tpl-group">{g}</div>
                {list.map((t) => (
                  <button key={t.id} className={`labels-sheet ${current.id === t.id ? "on" : ""}`} onClick={() => open(t.id)}>
                    <b>{t.name}</b>
                    <span className="small muted">
                      {t.id === AUTO_TEMPLATE ? "Any stock" : t.shape === "round" ? "Round stock" : "Square and rectangle stock"}
                      {t.changed ? " · changed" : ""}
                      {def === t.id ? " · default" : ""}
                    </span>
                  </button>
                ))}
                {g === "Yours" && !list.length && <div className="small muted">None yet. Pick one and Duplicate it.</div>}
              </div>
            );
          })}
        </div>

        <div className="tpl-main">
          <div className="tpl-title">
            {editable ? <input className="labels-name" value={current.name} onChange={(e) => setDraft({ ...current, name: e.target.value })} aria-label="Template name" /> : <b>{current.name}</b>}
          </div>
          {current.id !== AUTO_TEMPLATE && (
            <div className="tpl-kinds">
              <span className="small muted">Use for {shape === "round" ? "round" : "square and rectangle"} labels on:</span>
              {LABEL_KINDS.map((k) => {
                const on = kindDefaults[k.id]?.[shape] === current.id;
                return (
                  <button key={k.id} className={`chip ${on ? "on" : ""}`} aria-pressed={on} disabled={busy || !!draft} onClick={() => toggleKind(k.id)} title={on ? "Tap to stop using it for these" : `Print ${k.name.toLowerCase()} with this template`}>
                    {on ? "✓ " : ""}{k.name}
                  </button>
                );
              })}
            </div>
          )}
          <div className="tpl-actions">
            {def === current.id ? <span className="badge">Default for new sheets</span> : <button className="btn" disabled={busy || !!draft} onClick={makeDefault}>Use for new sheets</button>}
            <button className="btn" disabled={busy || !!draft} onClick={duplicate}>Duplicate</button>
            {editable && <button className="btn" onClick={copyJson} title="The template as JSON, to send in so it ships as a built-in">Copy as JSON</button>}
            {!current.builtin && <button className="btn danger" disabled={busy} onClick={remove}>Delete</button>}
            {current.builtin && current.changed && !draft && <button className="btn" disabled={busy} onClick={remove}>Reset to original</button>}
            {draft && <button className="btn primary" disabled={busy || !draft.name.trim()} onClick={save}>Save changes</button>}
            {draft && <button className="btn" disabled={busy} onClick={() => { setDraft(null); setPicked(null); }}>Undo changes</button>}
          </div>
          {!editable && <div className="small muted">SpoolBook lays out each stock its own way. Duplicate it to place things yourself.</div>}
          {editable && current.builtin && !current.changed && !draft && <div className="small muted">A built-in template. Your changes are kept in this library, and Reset to original brings it back.</div>}

          <div className="tpl-xywh">
            <label className="field tpl-stock">
              Preview on
              <select value={stock.id} onChange={(e) => setStockId(e.target.value)}>
                {stocks.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </label>
            <label className="field">
              As a label for
              <select value={sampleOn} onChange={(e) => setSampleOn(e.target.value as typeof sampleOn)}>
                <option value="spool">A spool</option>
                <option value="place">A location (dryer, shelf, box)</option>
                <option value="printer">A printer</option>
              </select>
            </label>
          </div>

          <div className="tpl-canvas">
            {current.id === AUTO_TEMPLATE ? (
              <LabelPreview face={sample} address={address} w={W} h={H} round={stock.round} />
            ) : (
              <TemplatePreview face={sample} address={address} library={library} w={W} h={H} template={current} px={Math.min(520 / W, 360 / H, 14)} picked={picked ?? undefined} onPick={setPicked} onMove={edit} />
            )}
            <span className="small muted">
              {mm(W)} × {mm(H)} mm{editable ? " · click a field to change it, drag to move, drag its corner to size; arrow keys nudge (Shift for finer)" : ""}
            </span>
          </div>

          {editable && (
            <div className="tpl-fields">
              <div className="tpl-fieldlist">
                {current.fields.map((f) => (
                  <div key={f.id} className={`check ${picked === f.id ? "on" : ""}`}>
                    <input type="checkbox" checked={!f.off} onChange={(e) => edit({ ...f, off: !e.target.checked || undefined })} aria-label={`Show ${FIELD_NAME[f.kind]}`} title="Show or hide this field" />
                    <button className="linkish tpl-fieldname" onClick={() => setPicked(f.id)}>
                      {FIELD_NAME[f.kind]}
                      {f.kind === "text" && f.text ? `: ${f.text}` : ""}
                      {f.arc ? ` (along the ${f.arc})` : ""}
                    </button>
                  </div>
                ))}
                <select value="" onChange={(e) => e.target.value && addField(e.target.value as FieldKind)}>
                  <option value="">+ Add a field…</option>
                  {(Object.keys(FIELD_NAME) as FieldKind[]).map((k) => (
                    <option key={k} value={k}>{FIELD_NAME[k]}</option>
                  ))}
                </select>
              </div>
              {field && (
                <div className="tpl-props">
                  <label className="field">
                    Shows
                    <select value={field.kind} onChange={(e) => set({ kind: e.target.value as FieldKind, ...(e.target.value === "qr" ? { arc: undefined } : {}) })}>
                      {(Object.keys(FIELD_NAME) as FieldKind[]).map((k) => (
                        <option key={k} value={k}>{FIELD_NAME[k]}</option>
                      ))}
                    </select>
                  </label>
                  {field.kind !== "qr" && (
                    <label className="field">
                      {field.kind === "text" ? "Text" : "Words before it (optional)"}
                      <input value={field.text ?? ""} placeholder={field.kind === "text" ? "" : 'e.g. "Opened "'} onChange={(e) => set({ text: e.target.value || undefined })} />
                    </label>
                  )}
                  {round && field.kind !== "qr" && (
                    <label className="field">
                      Placed
                      <select
                        value={field.arc ?? "box"}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v === "box") set({ arc: undefined, x: 0.15, y: 0.4, w: 0.7, h: 0.1 });
                          else set({ arc: v as "top" | "bottom", x: 0, w: 1, y: 0.03, h: 0.09 });
                        }}
                      >
                        <option value="box">In a box</option>
                        <option value="top">Along the top edge</option>
                        <option value="bottom">Along the bottom edge</option>
                      </select>
                    </label>
                  )}
                  {field.arc ? (
                    <div className="tpl-xywh">
                      <label className="field">
                        Gap from the edge, mm
                        <input type="number" step={0.1} min={0} value={mm(field.y * D)} onChange={(e) => set({ y: Math.max(0, Number(e.target.value) || 0) / D })} />
                      </label>
                      <label className="field">
                        Letter height, mm
                        <input type="number" step={0.1} min={0.5} value={mm(field.h * D)} onChange={(e) => set({ h: Math.max(0.5, Number(e.target.value) || 0.5) / D })} />
                      </label>
                    </div>
                  ) : (
                    <div className="tpl-xywh">
                      {(["x", "y", "w", "h"] as const).map((k) => (
                        <label key={k} className="field">
                          {k === "x" ? "Left" : k === "y" ? "Top" : k === "w" ? "Width" : "Height"}, mm
                          <input type="number" step={0.1} min={0} value={mm(field[k] * (k === "x" || k === "w" ? W : H))} onChange={(e) => pos(k, e.target.value)} />
                        </label>
                      ))}
                    </div>
                  )}
                  {field.kind !== "qr" && (
                    <div className="tpl-xywh">
                      <label className="check" title="As big as fits its box (or the edge), and smaller for long words">
                        <input type="checkbox" checked={field.size === undefined} onChange={(e) => set({ size: e.target.checked ? undefined : fitSize(field) })} /> Fit
                      </label>
                      <label className="field">
                        Font size, pt
                        <input type="number" step={0.5} min={3} max={40} disabled={field.size === undefined} value={field.size ?? fitSize(field)} onChange={(e) => set({ size: Math.max(3, Number(e.target.value) || 3) })} />
                      </label>
                      {!field.arc && (
                        <label className="field">
                          Align
                          <select value={field.align ?? "left"} onChange={(e) => set({ align: e.target.value === "left" ? undefined : (e.target.value as "center" | "right") })}>
                            <option value="left">Left</option>
                            <option value="center">Center</option>
                            <option value="right">Right</option>
                          </select>
                        </label>
                      )}
                      {field.kind !== "code" && (
                        <label className="check">
                          <input type="checkbox" checked={!!field.bold} onChange={(e) => set({ bold: e.target.checked || undefined })} /> Bold
                        </label>
                      )}
                    </div>
                  )}
                  <button className="btn danger" onClick={() => { setDraft({ ...current, fields: current.fields.filter((x) => x.id !== field.id) }); setPicked(null); }}>Remove field</button>
                </div>
              )}
            </div>
          )}

          <div className="actions" style={{ marginTop: 10 }}>
            <button className="btn" disabled={busy} onClick={testPrint} title="A whole sheet of the sample label, to print on plain paper and check">Test print…</button>
          </div>
          {note && <div className="notice">{note}</div>}
          {error && <div className="notice error">{error}</div>}
        </div>
      </div>
    </div>
  );
}
