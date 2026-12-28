import PageHelpLink from "../components/PageHelpLink";
import { useMemo, useState } from "react";
import { api } from "../api";
import { LabelPreview } from "../components/LabelPrinter";
import {
  allSheets,
  assignLabel,
  describeTarget,
  isChipLabel,
  layoutGroups,
  labelAddress,
  labelsPdf,
  layoutById,
  markPrinted,
  newId,
  newLabels,
  NO_NUDGE,
  nudged,
  corrected,
  lastPaperPrinter,
  paperPrinters,
  testPagePdf,
  removeSheet,
  sameTarget,
  saveSheet,
  showCode,
  unlabeled,
  type LabelFace,
  type LabelRec,
  type Sheet,
  kindOf,
  faceText,
  printedText,
} from "../labels";
import { templateFor, templateForKind, templatePicker } from "../labelTemplates";
import { TemplateSelect } from "../components/TemplatePreview";
import TemplateEditor from "../components/TemplateEditor";
import StockEditor from "../components/StockEditor";
import PaperPrinterPicker from "../components/PaperPrinterPicker";
import { today } from "../spools";
import { showWhen } from "../time";
import type { LabelTarget, LabelVariant } from "../types";
import { useWorkshop, type Workshop } from "../workshop";

const targetKey = (t?: LabelTarget) => (t ? `${t.kind}|${t.id}|${t.feed ?? ""}|${t.slot ?? ""}` : "");
const sheetName = (s: Sheet) => s.name || `Sheet of ${showWhen(s.created)}`;
const stockName = (id: string) => layoutById(id).name.split(" · ")[0];

/** A label's face: what it's on now, or "Scan to link" while blank. */
function faceFor(ws: Workshop, l: LabelRec): LabelFace {
  const f: LabelFace = { code: showCode(l.record.id), kind: kindOf(l.record.target), ...describeTarget(ws, l.record.target) };
  if (!l.record.target) Object.assign(f, { title: "SpoolBook", sub: "Scan to link" });
  return f;
}

/** Everything a label could go on, grouped, for the pickers. */
function useTargets(ws: Workshop) {
  return useMemo(() => {
    const groups: { label: string; items: { t: LabelTarget; name: string }[] }[] = [];
    const u = (t: LabelTarget) => describeTarget(ws, t);
    groups.push({ label: "Printers", items: ws.companions.map((c) => ({ t: { kind: "companion" as const, id: c.record.id }, name: c.record.nickname })) });
    const slots = unlabeled(ws).slots.concat(ws.labels.map((l) => l.record.target).filter((t): t is LabelTarget => t?.kind === "slot"));
    groups.push({ label: "Printer slots", items: [...new Map(slots.map((t) => [targetKey(t), t])).values()].map((t) => ({ t, name: `${u(t).title}, ${u(t).sub}` })) });
    groups.push({ label: "Locations", items: ws.places.map((p) => ({ t: { kind: "place" as const, id: p.record.id }, name: p.record.name })) });
    groups.push({ label: "Spools", items: ws.spools.filter((s) => !s.record.emptied).map((s) => ({ t: { kind: "spool" as const, id: s.record.id }, name: `${u({ kind: "spool", id: s.record.id }).title} ${u({ kind: "spool", id: s.record.id }).sub}` })) });
    return groups;
  }, [ws]);
}

/**
 * Labels: your stickers as an inventory. Each sheet is a set of codes made
 * together; print it on any stock (a variant), each with its own start
 * position. Codes can be linked ahead of time, relinked, or deleted.
 */
export default function LabelsPage() {
  const ws = useWorkshop();
  const sheets = allSheets(ws);
  const [selected, setSelected] = useState<string | "new" | "all" | null>(null);
  const [tool, setTool] = useState<"templates" | "stocks" | null>(null);
  const [printers, setPrinters] = useState(false);
  const [pickMode, setPickMode] = useState(false);
  const sheet = sheets.find((s) => s.id === selected);
  // QR stickers and NFC chips are kept apart: a chip is a tag, not a printed code.
  const stickers = ws.labels.filter((l) => !isChipLabel(l));
  const chips = ws.labels.length - stickers.length;
  const codes = new Set(stickers.map((l) => l.record.id));
  const inUse = stickers.filter((l) => l.record.target).length;
  const notOnSheet = stickers.filter((l) => !l.record.aliases?.length && !sheets.some((s) => s.codes.includes(l.record.id))).length;
  if (tool === "templates") return <TemplateEditor onClose={() => setTool(null)} onStocks={() => setTool("stocks")} />;
  if (tool === "stocks") return <StockEditor onClose={() => setTool("templates")} />;
  return (
    <>
      <div className="page-head">
        <h1>Labels</h1>
        <PageHelpLink slug="labels-and-nfc" />
        <button className="btn" onClick={() => setTool("templates")} title="Choose what goes where on a label, and the template new sheets use">Templates…</button>
        <button className="btn" onClick={() => setTool("stocks")} title="Page size, labels across and down, margins and spacing">Page layouts…</button>
        <button className={`btn ${printers ? "on" : ""}`} onClick={() => setPrinters(!printers)} title="Your paper printers' own corrections, and a test page to check them">Printers…</button>
        <span className="muted small">
          {codes.size} QR codes · {inUse} in use · {codes.size - inUse} blank{notOnSheet ? ` · ${notOnSheet} not on a sheet` : ""}{chips ? ` · ${chips} NFC chip${chips === 1 ? "" : "s"}` : ""}
        </span>
      </div>
      {printers && <PrinterProfiles onClose={() => setPrinters(false)} />}
      <div className={`labels-page ${selected ? "has-detail" : ""}`}>
        <div className="labels-list">
          <button className="btn primary big wide" onClick={() => setSelected("new")}>+ Add more labels</button>
          <button className="btn wide" onClick={() => { setPickMode(true); setSelected("all"); }} title="Pick codes you already have and print them again, on any stock">
            Sheet from existing labels
          </button>
          <button className={`labels-sheet ${selected === "all" && !pickMode ? "on" : ""}`} onClick={() => { setPickMode(false); setSelected("all"); }}>
            <b>All labels</b>
            <span className="small muted">{codes.size} QR codes{chips ? ` and ${chips} NFC chip${chips === 1 ? "" : "s"}` : ""}: find any one, see what it's on, relink or delete it</span>
          </button>
          {!sheets.length && <div className="muted small">No sheets yet. Each set of labels you make shows up here, to print, print again on other stock, or relink.</div>}
          {sheets.map((s) => {
            const ls = ws.labels.filter((l) => s.codes.includes(l.record.id));
            const used = ls.filter((l) => l.record.target).length;
            return (
              <button key={s.id} className={`labels-sheet ${selected === s.id ? "on" : ""}`} onClick={() => setSelected(s.id)}>
                <b>{sheetName(s)}</b>
                <span className="small muted">
                  {ls.length} label{ls.length === 1 ? "" : "s"} · {used} in use · {s.variants.map((v) => stockName(v.layout)).join(", ")}
                </span>
                {!s.variants.some((v) => v.printed?.length) && <span className="small warn-text">Not printed yet</span>}
              </button>
            );
          })}
        </div>
        <div className="labels-detail">
          {selected && <button className="linkish small labels-back" onClick={() => setSelected(null)}>‹ All sheets</button>}
          {selected === "new" && <NewSheet onMade={setSelected} />}
          {selected === "all" && <AllLabels key={pickMode ? "pick" : "all"} sheets={sheets} onMade={(id) => { setPickMode(false); setSelected(id); }} picking={pickMode} />}
          {sheet && <SheetDetail key={sheet.id} sheet={sheet} onMoved={setSelected} />}
          {!selected && <div className="muted labels-empty">Pick a sheet, or add more labels.</div>}
        </div>
      </div>
    </>
  );
}

/** Paper printer profiles on their own: make, edit and check them with a test page, outside any print job. */
function PrinterProfiles(props: { onClose: () => void }) {
  const ws = useWorkshop();
  const [profileId, setProfileId] = useState(() => lastPaperPrinter(ws));
  const [layoutId, setLayoutId] = useState(ws.labelSettings?.record.layout ?? "avery-5224");
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const layout = layoutById(layoutId);
  const test = async () => {
    setError(null);
    setNote(null);
    try {
      const profile = paperPrinters(ws).find((p) => p.id === profileId) ?? null;
      const pdf = await testPagePdf(corrected(nudged(layout, ws.labelSettings?.record.nudge?.[layout.id] ?? NO_NUDGE), profile), profile);
      if (await api.saveFile(`SpoolBook test page ${layout.id}.pdf`, pdf, { name: "PDF", extensions: ["pdf"] }))
        setNote("Test page saved. Print it at 100% on plain paper. The ruler should be 100 mm; then hold it against a sheet up to the light, and if the last column or bottom row is off, Edit the profile and use Work out %.");
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <div className="labels-printers">
      <div className="labels-profile">
        <PaperPrinterPicker value={profileId} onChange={setProfileId} layout={layout} />
        <label className="field">
          Test on
          <StockSelect value={layoutId} onChange={setLayoutId} />
        </label>
        <button className="btn" disabled={!ws.status?.library || layout.cols * layout.rows <= 1} onClick={test}>Test page</button>
        <button className="btn" onClick={props.onClose}>Done</button>
      </div>
      {error && <div className="notice error">{error}</div>}
      {note && <div className="muted small">{note}</div>}
    </div>
  );
}

/** Make a new set of labels: blank by default, and optionally some for things that have none yet. */
function NewSheet(props: { onMade: (id: string) => void }) {
  const ws = useWorkshop();
  const u = unlabeled(ws);
  const [layoutId, setLayoutId] = useState(ws.labelSettings?.record.layout ?? "avery-94102");
  const layout = layoutById(layoutId);
  const per = layout.cols * layout.rows;
  const [blank, setBlank] = useState(per > 1 ? per : 10);
  const [skip, setSkip] = useState(0);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<LabelTarget[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const groups: { key: keyof typeof u; label: string }[] = [
    { key: "printers", label: "Printers" },
    { key: "slots", label: "Printer slots" },
    { key: "places", label: "Locations" },
    { key: "spools", label: "Spools" },
  ];
  const has = (t: LabelTarget) => picked.some((x) => sameTarget(x, t));
  const toggleGroup = (k: keyof typeof u, on: boolean) =>
    setPicked((p) => (on ? [...p, ...u[k].filter((t) => !p.some((x) => sameTarget(x, t)))] : p.filter((x) => !u[k].some((t) => sameTarget(t, x)))));
  const total = picked.length + blank;

  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      const made = [...(await newLabels(picked)), ...(await newLabels(Array.from({ length: blank }, () => undefined)))];
      const id = await saveSheet(ws, {
        id: newId("s"),
        name: name.trim() || undefined,
        created: new Date().toISOString(),
        codes: made.map((l) => l.id),
        variants: [{ id: newId("v"), layout: layoutId, skip }],
      });
      await ws.reload();
      props.onMade(id);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <div className="labels-new">
      <h2>Add more labels</h2>
      <div className="form-grid">
        <label className="field">
          Blank labels
          <input type="number" min={0} max={500} value={blank} onChange={(e) => setBlank(Math.max(0, Math.min(500, Number(e.target.value) || 0)))} />
          <span className="from">Stick them on as you go; the first scan links each one.</span>
        </label>
        <label className="field">
          Label stock
          <StockSelect value={layoutId} onChange={setLayoutId} />
        </label>
        {per > 1 && (
          <label className="field">
            Start at label
            <input type="number" min={1} max={per} value={skip + 1} onChange={(e) => setSkip(Math.max(0, Math.min(per - 1, (Number(e.target.value) || 1) - 1)))} />
            <span className="from">For a part-used sheet: count across, then down.</span>
          </label>
        )}
        <label className="field">
          Name (optional)
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={`Sheet of ${today()}`} />
        </label>
      </div>
      <h3>Also make labels for (optional)</h3>
      <div className="small muted" style={{ marginBottom: 6 }}>These come linked already, with the thing's name on bigger stock. Remove any you don't want below.</div>
      <div className="labels-groups">
        {groups.map((g) => (
          <label key={g.key} className="check">
            <input type="checkbox" disabled={!u[g.key].length} checked={u[g.key].length > 0 && u[g.key].every(has)} onChange={(e) => toggleGroup(g.key, e.target.checked)} />
            {g.label} without a label ({u[g.key].length})
          </label>
        ))}
      </div>
      {picked.length > 0 && (
        <div className="labels-table">
          {picked.map((t) => {
            const d = describeTarget(ws, t);
            return (
              <div key={targetKey(t)} className="labels-row">
                <span className="labels-code muted">new</span>
                <span className="labels-what">{d.title}{d.sub ? `, ${d.sub}` : ""}</span>
                <button className="btn small-btn" onClick={() => setPicked((p) => p.filter((x) => !sameTarget(x, t)))} aria-label="Remove">✕</button>
              </div>
            );
          })}
        </div>
      )}
      {error && <div className="notice error">{error}</div>}
      <div className="actions">
        <button className="btn primary" disabled={busy || !total || !ws.status?.library} onClick={make}>
          {busy ? "Making…" : `Make ${total} label${total === 1 ? "" : "s"}`}
        </button>
        <span className="small muted">Nothing prints yet: you'll check the list and print next.</span>
      </div>
    </div>
  );
}

function StockSelect(props: { value: string; onChange: (id: string) => void; except?: string }) {
  return (
    <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
      {layoutGroups(props.except).map(([g, list]) => (
        <optgroup key={g} label={g}>
          {list.map((l) => (
            <option key={l.id} value={l.id}>{l.name}</option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/** One sheet: its ways to print, and every code on it with what it's linked to. */
function SheetDetail(props: { sheet: Sheet; onMoved: (id: string | null) => void }) {
  const ws = useWorkshop();
  const { sheet } = props;
  const groups = useTargets(ws);
  const labels = sheet.codes.map((c) => ws.labels.find((l) => l.record.id === c)).filter((l): l is LabelRec => !!l);
  const [name, setName] = useState(sheet.name ?? "");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [preview, setPreview] = useState(sheet.variants[sheet.variants.length - 1]?.id);
  // Which paper printer this computer prints to; starts on the one this sheet last printed with.
  const [profileId, setProfileId] = useState(() => {
    const last = [...sheet.variants].reverse().find((v) => v.profile)?.profile;
    return paperPrinters(ws).some((p) => p.id === last) ? last! : lastPaperPrinter(ws);
  });
  const address = labelAddress(ws);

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
  const save = async (patch: Partial<Sheet>) => {
    const id = await saveSheet(ws, { ...sheet, ...patch });
    if (id !== sheet.id) props.onMoved(id);
  };
  const setVariant = (v: LabelVariant) => run(() => save({ variants: sheet.variants.map((x) => (x.id === v.id ? v : x)) }));

  const print = (v: LabelVariant, only?: Set<string>) =>
    run(async () => {
      const layout = layoutById(v.layout);
      const picked = only ? labels.filter((l) => only.has(l.record.id)) : labels;
      // Reprinting some: the others' places stay empty, so each new sticker lands on its old spot.
      const faces: (LabelFace | null)[] = labels.map((l) => (!only || only.has(l.record.id) ? faceFor(ws, l) : null));
      while (faces.length && faces[faces.length - 1] === null) faces.pop();
      if (!picked.length) throw new Error("No labels left on this sheet.");
      const nudge = ws.labelSettings?.record.nudge?.[v.layout] ?? NO_NUDGE;
      const profile = paperPrinters(ws).find((p) => p.id === profileId) ?? null;
      const pdf = await labelsPdf(faces, corrected(nudged(layout, nudge), profile), address, v.skip, templatePicker(ws, layout, v.template), ws.status?.library?.name);
      const saved = await api.saveFile(`SpoolBook ${sheetName(sheet).replace(/[/\\:]/g, "-")} ${stockName(v.layout)}${only ? " (changed)" : ""}.pdf`, pdf, { name: "PDF", extensions: ["pdf"] });
      if (!saved) return;
      const at = new Date().toISOString();
      const id = await saveSheet(ws, { ...sheet, variants: sheet.variants.map((x) => (x.id === v.id ? { ...x, printed: [...(x.printed ?? []), at], profile: profile?.id } : x)) });
      const texts = Object.fromEntries(picked.map((l) => [l.record.id, faceText(faceFor(ws, l))]));
      await markPrinted((await api.listRecords<LabelRec["record"]>("label")).records, picked.map((l) => l.record.id), address, v.layout, undefined, id, texts, profile?.id);
      if (id !== sheet.id) props.onMoved(id);
      setNote(`${picked.length} label${picked.length === 1 ? "" : "s"} saved as a PDF${only ? ", each in its old place on the sheet" : ""}${profile ? `, corrected for ${profile.name}` : ""}. Print it at 100% (actual size).`);
    });

  /** Labels whose words changed since they were printed (a printer or spool renamed). */
  const changed = labels.filter((l) => {
    const was = printedText(l.record);
    return was !== undefined && was !== faceText(faceFor(ws, l));
  });

  const relink = (l: LabelRec, key: string) =>
    run(async () => {
      const t = key ? groups.flatMap((g) => g.items).find((x) => targetKey(x.t) === key)?.t : undefined;
      await assignLabel(l, t);
    });

  const removeLabel = (l: LabelRec) =>
    run(async () => {
      await api.deleteRecord(l.path, l.version);
      await save({ codes: sheet.codes.filter((c) => c !== l.record.id) });
    });

  const shown = sheet.variants.find((v) => v.id === preview) ?? sheet.variants[0];
  const sample = labels.find((l) => l.record.target) ?? labels[0];
  const [peek, setPeek] = useState<string | null>(null);
  const previewOf = (l: LabelRec) => {
    if (!shown) return null;
    const layout = layoutById(shown.layout);
    return (
      <div className="labels-peek">
        <LabelPreview face={faceFor(ws, l)} address={address} w={layout.label.w} h={layout.label.h} round={layout.round} template={shown.template ? templateFor(ws, layout, shown.template) : templateForKind(ws, layout, kindOf(l.record.target))} library={ws.status?.library?.name} />
        <span className="small muted">On {stockName(shown.layout)}, with today's names. Printing again uses them too; the code stays the same.</span>
      </div>
    );
  };

  return (
    <div className="labels-sheet-detail">
      <div className="labels-title">
        <input className="labels-name" value={name} placeholder={sheetName(sheet)} onChange={(e) => setName(e.target.value)} onBlur={() => name !== (sheet.name ?? "") && run(() => save({ name: name.trim() || undefined }))} aria-label="Sheet name" />
        <span className="small muted">Made {showWhen(sheet.created)} · {labels.length} label{labels.length === 1 ? "" : "s"}</span>
      </div>

      <h3>Print</h3>
      <div className="small muted" style={{ marginBottom: 6 }}>
        The same codes on any stock: each way keeps its own start position. Links point to <b>{address}</b>
        {sheet.address && sheet.address !== address ? ` (last printed with ${sheet.address}: print again to update)` : ""}.
      </div>
      {shown && (
        <div className="labels-profile">
          <PaperPrinterPicker value={profileId} onChange={setProfileId} layout={layoutById(shown.layout)} />
          {layoutById(shown.layout).cols * layoutById(shown.layout).rows > 1 && (
            <button
              className="btn"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const layout = layoutById(shown.layout);
                  const profile = paperPrinters(ws).find((p) => p.id === profileId) ?? null;
                  const pdf = await testPagePdf(corrected(nudged(layout, ws.labelSettings?.record.nudge?.[layout.id] ?? NO_NUDGE), profile), profile);
                  const saved = await api.saveFile(`SpoolBook test page ${layout.id}.pdf`, pdf, { name: "PDF", extensions: ["pdf"] });
                  if (saved) setNote("Test page saved. Print it at 100% on plain paper, check the ruler is 100 mm, and hold it against a sheet up to the light.");
                })
              }
            >
              Test page on {stockName(shown.layout)}
            </button>
          )}
        </div>
      )}
      <div className="labels-variants">
        {sheet.variants.map((v) => {
          const per = layoutById(v.layout).cols * layoutById(v.layout).rows;
          const pages = per > 1 ? Math.ceil((labels.length + v.skip) / per) : labels.length;
          return (
            <div key={v.id} className={`labels-variant ${shown?.id === v.id ? "on" : ""}`} onClick={() => setPreview(v.id)}>
              <StockSelect value={v.layout} onChange={(layout) => setVariant({ ...v, layout })} />
              <TemplateSelect layout={layoutById(v.layout)} value={v.template} onChange={(template) => setVariant({ ...v, template })} />
              {per > 1 && (
                <label className="small">
                  Start at <input type="number" min={1} max={per} value={v.skip + 1} onChange={(e) => setVariant({ ...v, skip: Math.max(0, Math.min(per - 1, (Number(e.target.value) || 1) - 1)) })} />
                </label>
              )}
              <span className="small muted">{pages} {per > 1 ? `sheet${pages === 1 ? "" : "s"}` : `label${pages === 1 ? "" : "s"}`}{v.printed?.length ? ` · printed ${showWhen(v.printed[v.printed.length - 1])}` : " · not printed yet"}</span>
              <button className="btn primary" disabled={busy || !labels.length} onClick={() => print(v)}>Print PDF</button>
              {sheet.variants.length > 1 && <button className="btn small-btn" disabled={busy} onClick={() => run(() => save({ variants: sheet.variants.filter((x) => x.id !== v.id) }))} aria-label="Remove this way of printing">✕</button>}
            </div>
          );
        })}
      </div>
      <button className="btn" disabled={busy} onClick={() => run(() => save({ variants: [...sheet.variants, { id: newId("v"), layout: sheet.variants.some((v) => v.layout === "avery-5163") ? "avery-5160" : "avery-5163", skip: 0 }] }))}>
        + Print on other stock too
      </button>
      {shown && sample && (
        <div className="labels-preview">
          <span className="small muted">Looks like, on {stockName(shown.layout)}</span>
          <LabelPreview face={faceFor(ws, sample)} address={address} w={layoutById(shown.layout).label.w} h={layoutById(shown.layout).label.h} round={layoutById(shown.layout).round} template={shown.template ? templateFor(ws, layoutById(shown.layout), shown.template) : templateForKind(ws, layoutById(shown.layout), kindOf(sample.record.target))} library={ws.status?.library?.name} />
        </div>
      )}
      {note && <div className="notice">{note}</div>}
      {error && <div className="notice error">{error}</div>}

      <h3>Labels on it</h3>
      {changed.length > 0 && shown && (
        <div className="notice">
          {changed.length} label{changed.length === 1 ? "" : "s"} changed since printed (something was renamed or relinked). The codes stay the same, so stickers already on things keep working.
          <div className="actions" style={{ marginTop: 6 }}>
            <button className="btn" disabled={busy} onClick={() => print(shown, new Set(changed.map((l) => l.record.id)))}>Reprint changed on {stockName(shown.layout)}</button>
          </div>
        </div>
      )}
      <div className="small muted" style={{ marginBottom: 6 }}>Link a code to something now, or leave it blank and link it the first time you scan it. Bigger stock prints the name.</div>
      <div className="labels-table">
        {labels.map((l) => (
          <LabelRow key={l.record.id} l={l} groups={groups} busy={busy} onRelink={relink} onDelete={removeLabel} note={changed.includes(l) ? `Printed as "${printedText(l.record)}"` : undefined} peeked={peek === l.record.id} onPeek={() => setPeek(peek === l.record.id ? null : l.record.id)} preview={peek === l.record.id ? previewOf(l) : undefined} />
        ))}
        {!labels.length && <div className="muted small">Every code on this sheet was deleted.</div>}
      </div>

      <div className="labels-danger">
        {!deleting ? (
          <button className="btn danger" onClick={() => setDeleting(true)}>Delete sheet…</button>
        ) : (
          <div className="notice">
            <div>{sheet.reprint ? "Delete this sheet? It was made from codes you already had, so every code stays." : "Delete this sheet? Its blank codes are deleted too (throw those stickers away). Codes already on things keep working."}</div>
            <div className="actions" style={{ marginTop: 8 }}>
              <button className="btn" onClick={() => setDeleting(false)}>Keep</button>
              <button
                className="btn danger"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    if (!sheet.reprint) for (const l of labels) if (!l.record.target) await api.deleteRecord(l.path, l.version);
                    if (sheet.legacy) await saveSheet(ws, { ...sheet, hidden: true });
                    else await removeSheet(ws, sheet.id);
                    props.onMoved(null);
                  })
                }
              >
                Delete sheet
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

type Groups = ReturnType<typeof useTargets>;

/** One code: what it's linked to (change it here), and delete. */
function LabelRow(props: { l: LabelRec; groups: Groups; busy: boolean; onRelink: (l: LabelRec, key: string) => void; onDelete: (l: LabelRec) => void; note?: string; checked?: boolean; onCheck?: (on: boolean) => void; peeked?: boolean; onPeek?: () => void; preview?: React.ReactNode }) {
  const ws = useWorkshop();
  const { l, groups } = props;
  const [asking, setAsking] = useState(false);
  const chip = isChipLabel(l);
  const chipUid = l.record.aliases?.find((a) => /^nfc:/i.test(a))?.slice(4).toUpperCase() ?? "";
  const others = (l.record.aliases ?? []).filter((a) => !(chip && /^nfc:/i.test(a)));
  return (
    <div className={`labels-row ${props.onCheck ? "checkable" : ""}`}>
      {props.onCheck && <input type="checkbox" checked={!!props.checked} onChange={(e) => props.onCheck!(e.target.checked)} aria-label={`Pick ${showCode(l.record.id)}`} />}
      {chip ? (
        <span className="labels-code labels-chip" title="An NFC chip: the maker's or one you wrote. It isn't printed, so it never goes on a sheet.">
          <span className="badge">NFC</span>
          <code>{chipUid}</code>
        </span>
      ) : (
        <code className="labels-code"><span className="badge qr">QR</span> {showCode(l.record.id)}</code>
      )}
      <span className="labels-mid">
        <select className="labels-what" value={targetKey(l.record.target)} disabled={props.busy} onChange={(e) => props.onRelink(l, e.target.value)}>
          <option value="">Blank: links on first scan</option>
          {l.record.target && !groups.some((g) => g.items.some((x) => targetKey(x.t) === targetKey(l.record.target))) && (
            <option value={targetKey(l.record.target)}>{describeTarget(ws, l.record.target).title}</option>
          )}
          {groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.items.map((x) => (
                <option key={targetKey(x.t)} value={targetKey(x.t)}>{x.name}</option>
              ))}
            </optgroup>
          ))}
        </select>
        {(props.note || others.length > 0) && <span className="small muted">{[props.note, others.length ? `also: ${others.join(", ")}` : ""].filter(Boolean).join(" · ")}</span>}
      </span>
      {props.onPeek && !chip && (
        <button className={`btn small-btn ${props.peeked ? "on" : ""}`} onClick={props.onPeek} aria-pressed={!!props.peeked} title="See this sticker" aria-label={`See ${showCode(l.record.id)}`}>👁</button>
      )}
      {asking ? (
        <span className="labels-ask">
          <button className="btn small-btn danger" disabled={props.busy} onClick={() => props.onDelete(l)}>Delete</button>
          <button className="btn small-btn" onClick={() => setAsking(false)}>Keep</button>
        </span>
      ) : (
        <button className="btn small-btn" disabled={props.busy} onClick={() => (l.record.target ? setAsking(true) : props.onDelete(l))} title="Delete this code: scanning it then finds nothing" aria-label={`Delete ${showCode(l.record.id)}`}>✕</button>
      )}
      {props.preview}
    </div>
  );
}

/** Every code you have: search by code or by what it's on, filter in use or blank, relink or delete. */
function AllLabels(props: { sheets: Sheet[]; onMade: (id: string) => void; picking?: boolean }) {
  const ws = useWorkshop();
  const groups = useTargets(ws);
  const [show, setShow] = useState<"used" | "blank" | "all">(props.picking ? "all" : "used");
  const [type, setType] = useState<"qr" | "nfc" | "">(props.picking ? "qr" : "");
  const [kind, setKind] = useState<"" | "spool" | "place" | "printer">("");
  const [sheetId, setSheetId] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sheetOf = (code: string) => props.sheets.find((s) => s.codes.includes(code));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const text = (l: LabelRec) => {
    const d = l.record.target ? describeTarget(ws, l.record.target) : { title: "blank" };
    return `${l.record.id} ${d.title} ${"sub" in d ? d.sub ?? "" : ""} ${(l.record.aliases ?? []).join(" ")}`.toLowerCase();
  };
  const list = ws.labels
    .filter((l) => !type || (type === "nfc") === isChipLabel(l))
    .filter((l) => (show === "used" ? !!l.record.target : show === "blank" ? !l.record.target : true))
    .filter((l) => words.every((w) => text(l).includes(w)))
    .filter((l) => !kind || (kind === "printer" ? l.record.target?.kind === "companion" || l.record.target?.kind === "slot" : l.record.target?.kind === kind))
    .filter((l) => !sheetId || (sheetId === "none" ? !sheetOf(l.record.id) : props.sheets.find((s) => s.id === sheetId)?.codes.includes(l.record.id)))
    .sort((a, b) => Number(!!b.record.target) - Number(!!a.record.target) || a.record.id.localeCompare(b.record.id));
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      await ws.reload();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  const relink = (l: LabelRec, key: string) =>
    run(async () => {
      const t = key ? groups.flatMap((g) => g.items).find((x) => targetKey(x.t) === key)?.t : undefined;
      await assignLabel(l, t);
    });
  // Chips can't be printed: only stickers can go on a sheet.
  const printable = list.filter((l) => !isChipLabel(l));
  const makeSheet = () =>
    run(async () => {
      const codes = ws.labels.map((l) => l.record.id).filter((c) => picked.has(c));
      const id = await saveSheet(ws, {
        id: newId("s"),
        name: `Reprint of ${codes.length} code${codes.length === 1 ? "" : "s"}, ${today()}`,
        created: new Date().toISOString(),
        codes,
        reprint: true,
        variants: [{ id: newId("v"), layout: ws.labelSettings?.record.layout ?? "avery-94102", skip: 0 }],
      });
      setPicked(new Set());
      props.onMade(id);
    });
  const remove = (l: LabelRec) =>
    run(async () => {
      await api.deleteRecord(l.path, l.version);
      const s = sheetOf(l.record.id);
      if (s && !s.legacy) await saveSheet(ws, { ...s, codes: s.codes.filter((c) => c !== l.record.id) });
    });
  return (
    <div>
      <h2>{props.picking ? "Sheet from existing labels" : "All labels"}</h2>
      {props.picking && (
        <div className="notice small">
          Tick the codes to print again, filter or search to narrow the list, then press Make a sheet from these. The new sheet prints the same codes on any stock and template.
        </div>
      )}
      <div className="labels-filter">
        <div className="seg">
          {([["", "QR and NFC"], ["qr", "QR stickers"], ["nfc", "NFC chips"]] as const).map(([k, name]) => (
            <button key={k} className={type === k ? "on" : ""} onClick={() => setType(k)}>{name}</button>
          ))}
        </div>
        <div className="seg">
          {(["used", "blank", "all"] as const).map((k) => (
            <button key={k} className={show === k ? "on" : ""} onClick={() => setShow(k)}>{k === "used" ? "In use" : k === "blank" ? "Blank" : "All"}</button>
          ))}
        </div>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a code or what it's on" />
        <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="What they're on">
          <option value="">On anything</option>
          <option value="spool">On spools</option>
          <option value="place">On locations</option>
          <option value="printer">On printers and slots</option>
        </select>
        <select value={sheetId} onChange={(e) => setSheetId(e.target.value)} aria-label="Sheet">
          <option value="">Any sheet</option>
          <option value="none">Not on a sheet</option>
          {props.sheets.map((s) => (
            <option key={s.id} value={s.id}>{sheetName(s)}</option>
          ))}
        </select>
      </div>
      <div className="labels-pickbar">
        <label className="check small">
          <input type="checkbox" checked={printable.length > 0 && printable.every((l) => picked.has(l.record.id))} disabled={!printable.length} onChange={(e) => setPicked(e.target.checked ? new Set([...picked, ...printable.map((l) => l.record.id)]) : new Set([...picked].filter((c) => !printable.some((l) => l.record.id === c))))} />
          Pick all shown ({printable.length})
        </label>
        {picked.size > 0 && (
          <>
            <span className="small">{picked.size} picked</span>
            <button className="btn primary" disabled={busy} onClick={makeSheet} title="A new sheet with these same codes, to print on any stock and template. No new codes are made.">
              Make a sheet from these
            </button>
            <button className="linkish small" onClick={() => setPicked(new Set())}>Clear</button>
          </>
        )}
      </div>
      {error && <div className="notice error">{error}</div>}
      <div className="labels-table">
        {list.map((l) => {
          const s = sheetOf(l.record.id);
          const chip = isChipLabel(l);
          return (
            <LabelRow
              key={l.record.id}
              l={l}
              groups={groups}
              busy={busy}
              onRelink={relink}
              onDelete={remove}
              note={s ? sheetName(s) : chip ? undefined : "Not on a sheet"}
              checked={picked.has(l.record.id)}
              onCheck={chip ? undefined : (on) => setPicked((p) => { const n = new Set(p); if (on) n.add(l.record.id); else n.delete(l.record.id); return n; })}
            />
          );
        })}
        {!list.length && <div className="muted small" style={{ padding: 10 }}>Nothing matches.</div>}
      </div>
    </div>
  );
}

