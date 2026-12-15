import { AUTO_TEMPLATE, templateFor, templateForKind, templatePicker, type LabelTemplate } from "../labelTemplates";
import { TemplatePreview, TemplateSelect } from "./TemplatePreview";
import { portal } from "./portal";
import PaperPrinterPicker from "./PaperPrinterPicker";
import { today } from "../spools";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { LabelRecord, LabelTarget } from "../types";
import { useWorkshop } from "../workshop";
import { feedSlots } from "../spools";
import {
  layoutGroups,
  layoutMatches,
  kindOf,
  faceText,
  type LabelKind,
  allLayouts,
  describeTarget,
  labelAddress,
  labelOf,
  NO_NUDGE,
  labelShape,
  ringWords,
  roundShape,
  labelsPdf,
  labelUrl,
  layoutById,
  markPrinted,
  newLabels,
  nudged,
  testPagePdf,
  qrSvgPath,
  saveLabelSettings,
  showCode,
  saveSheet,
  newId,
  type LabelFace,
  type LayoutNudge,
  corrected,
  lastPaperPrinter,
  paperPrinters,
} from "../labels";
import CloseX from "./CloseX";

export type LabelJob =
  | { kind: "blank" }
  | { kind: "spools"; ids?: string[] }
  | { kind: "printer"; companion?: string }
  | { kind: "places" }
  | { kind: "codes"; codes: string[]; variantOf?: string; layout?: string }
  | { kind: "sheets" };

const JOBS: { id: LabelJob["kind"]; label: string }[] = [
  { id: "blank", label: "Blank labels" },
  { id: "spools", label: "Spools" },
  { id: "printer", label: "Printer slots" },
  { id: "places", label: "Locations" },
];

/** Print QR labels: blank ones to link later, or ones for your spools, printer slots and places. */
export default function LabelPrinter(props: { job?: LabelJob; onClose: () => void }) {
  const ws = useWorkshop();
  const [job, setJob] = useState<LabelJob>(props.job ?? { kind: "blank" });
  const [layoutId, setLayoutId] = useState(ws.labelSettings?.record.layout ?? "avery-5167");
  const layout = layoutById(layoutId);
  const [templateId, setTemplateId] = useState<string | undefined>(undefined);
  const [stockFind, setStockFind] = useState("");
  const [sampleKind, setSampleKind] = useState<LabelKind>("blank");
  const template = templateId ? templateFor(ws, layout, templateId) : templateForKind(ws, layout, sampleKind);
  const perSheet = layout.cols * layout.rows;
  const [count, setCount] = useState(perSheet > 1 ? perSheet : 10);
  const [skip, setSkip] = useState(0);
  const [twins, setTwins] = useState(false);
  const [onlyNew, setOnlyNew] = useState(true);
  const [address, setAddress] = useState(labelAddress(ws));
  const [nudges, setNudges] = useState<Record<string, LayoutNudge>>(ws.labelSettings?.record.nudge ?? {});
  const nudge = nudges[layoutId] ?? NO_NUDGE;
  const setNudge = (k: keyof LayoutNudge, v: number) => setNudges({ ...nudges, [layoutId]: { ...nudge, [k]: Math.round(v * 10) / 10 } });
  const [tuning, setTuning] = useState(false);
  const [profileId, setProfileId] = useState(() => lastPaperPrinter(ws));
  const profile = paperPrinters(ws).find((p) => p.id === profileId) ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const companion = job.kind === "printer" ? (job.companion ?? ws.companions[0]?.record.id) : undefined;

  // What gets a label for this job.
  const targets: LabelTarget[] = useMemo(() => {
    if (job.kind === "spools")
      return ws.spools
        .filter((s) => !s.record.emptied && (!job.ids || job.ids.includes(s.record.id)))
        .map((s) => ({ kind: "spool" as const, id: s.record.id }));
    if (job.kind === "places") return ws.places.map((p) => ({ kind: "place" as const, id: p.record.id }));
    if (job.kind === "printer") {
      const c = ws.companions.find((x) => x.record.id === companion)?.record;
      if (!c) return [];
      return feedSlots(c).map(({ feed, slot }) => ({ kind: "slot" as const, id: c.id, feed: feed.id, slot }));
    }
    return [];
  }, [job, companion, ws.spools, ws.places, ws.companions]);
  const shown = onlyNew && job.kind !== "blank" && job.kind !== "codes" && job.kind !== "sheets" ? targets.filter((t) => !labelOf(ws.labels, t)) : targets;
  const howMany = job.kind === "blank" ? count : job.kind === "codes" ? job.codes.length : shown.length;
  const copies = job.kind === "spools" && twins ? 2 : 1;
  const sample: LabelFace =
    job.kind === "blank" || job.kind === "codes" || !shown[0]
      ? { code: "K7Q2MX", title: job.kind === "codes" ? "" : "SpoolBook", sub: "Scan to link" }
      : { code: showCode(labelOf(ws.labels, shown[0])?.record.id ?? "k7q2mx"), ...describeTarget(ws, shown[0]) };
  const kindNow: LabelKind = job.kind === "blank" || job.kind === "codes" || !shown[0] ? "blank" : shown[0].kind;
  useEffect(() => setSampleKind(kindNow), [kindNow]);

  const saveSettings = async () => {
    const r = ws.labelSettings?.record;
    const addr = address.trim() || undefined;
    if (addr !== r?.address || layoutId !== r?.layout || JSON.stringify(nudges) !== JSON.stringify(r?.nudge ?? {})) {
      await saveLabelSettings(ws, { address: addr, layout: layoutId, nudge: nudges });
      await ws.reload();
    }
  };

  const testPage = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await saveSettings();
      const pdf = await testPagePdf(corrected(nudged(layout, nudge), profile), profile);
      const saved = await api.saveFile(`SpoolBook test page ${layout.id}.pdf`, pdf, { name: "PDF", extensions: ["pdf"] });
      if (saved) setDone("Test page saved. Print it at 100% on plain paper and hold it against a label sheet up to the light. If the boxes sit off the labels, adjust below and try again.");
      setTuning(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const make = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const addr = address.trim() || labelAddress({ labelSettings: undefined, status: ws.status });
      await saveSettings();
      let records: LabelRecord[];
      if (job.kind === "blank") records = await newLabels(Array.from({ length: count }, () => undefined));
      else if (job.kind === "codes") records = ws.labels.filter((l) => job.codes.includes(l.record.id)).map((l) => l.record);
      else {
        const have = shown.map((t) => labelOf(ws.labels, t)?.record);
        const made = await newLabels(shown.filter((_, i) => !have[i]));
        let k = 0;
        records = have.map((h) => h ?? made[k++]);
      }
      const faces = records.flatMap((r) => {
        const f: LabelFace = { code: showCode(r.id), kind: kindOf(r.target), ...describeTarget(ws, r.target) };
        if (!r.target) Object.assign(f, { title: "SpoolBook", sub: "Scan to link" });
        return Array.from({ length: copies }, () => f);
      });
      if (!faces.length) {
        setError("Nothing to print: everything here already has a label. Untick \"Only things without a label\" to reprint.");
        return;
      }
      const pdf = await labelsPdf(faces, corrected(nudged(layout, nudge), profile), addr, skip, templatePicker(ws, layout, templateId), ws.status?.library?.name);
      const saved = await api.saveFile(`SpoolBook labels ${today()}.pdf`, pdf, { name: "PDF", extensions: ["pdf"] });
      if (!saved) return;
      await ws.reload();
      const fresh = (await api.listRecords<LabelRecord>("label")).records;
      // Each new printing becomes a sheet on the Labels page, to reprint or print on other stock later.
      const sheet = job.kind === "codes" ? undefined : await saveSheet(ws, { id: newId("s"), created: new Date().toISOString(), codes: records.map((r) => r.id), variants: [{ id: newId("v"), layout: layoutId, skip, ...(templateId ? { template: templateId } : {}), printed: [new Date().toISOString()] }] });
      const texts = Object.fromEntries(records.map((r) => {
        const f: LabelFace = { code: showCode(r.id), ...describeTarget(ws, r.target) };
        if (!r.target) Object.assign(f, { title: "SpoolBook", sub: "Scan to link" });
        return [r.id, faceText(f)];
      }));
      await markPrinted(fresh, records.map((r) => r.id), addr, layoutId, job.kind === "codes" ? job.variantOf : undefined, sheet, texts, profile?.id);
      await ws.reload();
      setDone(`${faces.length === 1 ? "1 label" : `${faces.length} labels`} saved as a PDF${saved.includes("/") || saved.includes("\\") ? ` to ${saved}` : ""}. Print it at 100% (actual size)${profile?.queue ? ` on ${profile.queue}` : ""}.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal label-modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Print labels</h2>
        <div className="muted small">
          A QR code plus a short code you can type. Your phone's camera opens the link; SpoolBook's scanner reads the code. Labels are optional.
        </div>
        <div className="seg" role="tablist" style={{ margin: "12px 0" }}>
          {JOBS.map((j) => (
            <button key={j.id} className={job.kind === j.id ? "on" : ""} onClick={() => { setDone(null); setError(null); setJob({ kind: j.id } as LabelJob); }}>
              {j.label}
            </button>
          ))}
        </div>
        {job.kind !== "sheets" && <div className="label-grid">
          <div className="label-opts">
            {job.kind === "codes" && (
              <div className="notice" style={{ marginTop: 0 }}>
                {job.variantOf
                  ? `A variant: the same ${job.codes.length} codes on the stock you pick below. Either sticker scans to the same thing.`
                  : `Reprinting ${job.codes.length === 1 ? "1 label" : `${job.codes.length} labels`} with their same codes, so nothing needs linking again. Stick each one over the old one. Change the address below to redo the links.`}
              </div>
            )}
            {job.kind === "blank" && (
              <label className="field">
                How many
                <input type="number" min={1} max={500} value={count} onChange={(e) => setCount(Math.max(1, Math.min(500, Number(e.target.value) || 1)))} />
                <span className="from">Stick them on as you go and link each one the first time you scan it.</span>
              </label>
            )}
            {job.kind === "printer" && (
              <label className="field">
                Printer
                <select value={companion} onChange={(e) => setJob({ kind: "printer", companion: e.target.value })}>
                  {ws.companions.map((c) => (
                    <option key={c.record.id} value={c.record.id}>{c.record.nickname}</option>
                  ))}
                </select>
              </label>
            )}
            {(job.kind === "spools" || job.kind === "printer" || job.kind === "places") && (
              <label className="check">
                <input type="checkbox" checked={onlyNew} onChange={(e) => setOnlyNew(e.target.checked)} /> Only things without a label
              </label>
            )}
            {job.kind === "spools" && (
              <label className="check" title="One for the sealed box, one kept with it for the spool when you open it">
                <input type="checkbox" checked={twins} onChange={(e) => setTwins(e.target.checked)} /> Box and spool: two of each
              </label>
            )}
            <label className="field">
              Label stock
              <input type="search" className="stock-find" placeholder="Find by number on the box (5160, 94500…)" value={stockFind} onChange={(e) => {
                const q = e.target.value;
                setStockFind(q);
                const hit = allLayouts().filter((l) => layoutMatches(l, q));
                if (q.trim() && hit.length && !hit.some((l) => l.id === layoutId)) setLayoutId(hit[0].id);
              }} />
              <select value={layoutId} onChange={(e) => setLayoutId(e.target.value)}>
                {layoutGroups().map(([g, list]): [string, typeof list] => [g, list.filter((l) => l.id === layoutId || layoutMatches(l, stockFind))]).filter(([, list]) => list.length).map(([g, list]) => (
                  <optgroup key={g} label={g}>
                    {list.map((l) => (
                      <option key={l.id} value={l.id}>{l.name}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {layout.aliases?.length ? <span className="from">Also sold as: {layout.aliases.join(", ")}</span> : null}
              {stockFind.trim() && !allLayouts().some((l) => layoutMatches(l, stockFind)) && <span className="from warn-text">No sheet with that number yet. Make your own in Page layouts, or tell us its number.</span>}
              <span className="from">
                {layout.estimated
                  ? "Avery doesn't publish this sheet's exact spacing, so this is our best guess. Print a test page first and adjust if needed."
                  : perSheet > 1
                    ? "Print a test page on plain paper first and hold it up to a sheet."
                    : "One label per page, at the tape's size. Pick that size in the printer's dialog."}
              </span>
            </label>
            <PaperPrinterPicker value={profile?.id ?? ""} onChange={setProfileId} layout={layout} />
            <label className="field">
              Template
              <TemplateSelect layout={layout} value={templateId} onChange={setTemplateId} />
            </label>
            {perSheet > 1 && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                <button className="btn" disabled={busy || !ws.status?.library} onClick={testPage}>Test page…</button>
                <button className="btn" onClick={() => setTuning(!tuning)}>{tuning ? "Hide adjustments" : "Adjust position…"}</button>
              </div>
            )}
            {perSheet > 1 && tuning && (
              <div className="nudge-grid">
                {(
                  [
                    ["dx", "Move right"],
                    ["dy", "Move down"],
                    ["dpx", "Wider apart"],
                    ["dpy", "Taller apart"],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className="field">
                    {label} (mm)
                    <input type="number" step={0.1} min={-10} max={10} value={nudge[k]} onChange={(e) => setNudge(k, Math.max(-10, Math.min(10, Number(e.target.value) || 0)))} />
                  </label>
                ))}
                <span className="muted small" style={{ gridColumn: "1 / -1", marginBottom: 4 }}>
                  Just for this label stock, on top of the paper printer's own correction. Negative numbers move left or up. If labels drift more the further they are on every kind of sheet, fix it once in the paper printer's profile instead.
                </span>
              </div>
            )}
            {perSheet > 1 && (
              <label className="field">
                Start at label
                <input type="number" min={1} max={perSheet} value={skip + 1} onChange={(e) => setSkip(Math.max(0, Math.min(perSheet - 1, (Number(e.target.value) || 1) - 1)))} />
                <span className="from">For a part-used sheet: count across, then down.</span>
              </label>
            )}
            <label className="field">
              Address in the link
              <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="spoolbook.local" />
              <span className="from">Your SpoolBook Hub's name on your network, e.g. one you set on your router. The code works in SpoolBook either way.</span>
            </label>
          </div>
          <div>
            <div className="small muted">Looks like</div>
            <LabelPreview face={sample} address={address || "spoolbook.local"} w={layout.label.w} h={layout.label.h} round={layout.round} template={template} library={ws.status?.library?.name} />
            <div className="small" style={{ marginTop: 8 }}>
              {howMany * copies === 0
                ? "Nothing to print."
                : `${howMany * copies} label${howMany * copies === 1 ? "" : "s"}${perSheet > 1 ? `, ${Math.ceil((howMany * copies + skip) / perSheet)} sheet${Math.ceil((howMany * copies + skip) / perSheet) === 1 ? "" : "s"}` : ""}`}
            </div>
          </div>
        </div>}
        {error && <div className="notice error">{error}</div>}
        {done && <div className="notice">{done}</div>}
        <div className="modal-foot">
          <button className="btn" onClick={props.onClose}>{done || job.kind === "sheets" ? "Done" : "Cancel"}</button>
          {job.kind !== "sheets" && (
            <button className="btn primary" disabled={busy || howMany === 0 || !ws.status?.library} onClick={make}>
              {busy ? "Making PDF…" : "Make PDF"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/** A label drawn on screen at its real proportions. */
export function LabelPreview(props: { face: LabelFace; address: string; w: number; h: number; round?: boolean; template?: LabelTemplate; library?: string }) {
  const { face, w, h } = props;
  if (props.template && props.template.id !== AUTO_TEMPLATE) return <TemplatePreview face={face} address={props.address} w={w} h={h} template={props.template} library={props.library} />;
  if (props.round) return <RoundPreview face={face} address={props.address} d={Math.min(w, h)} />;
  const scale = Math.min(260 / w, 140 / h, 6);
  const { d, n } = qrSvgPath(labelUrl(props.address, face.code));
  const { pad, q, qx, besides: room, under } = labelShape(w, h);
  return (
    <div className="label-preview" style={{ width: w * scale, height: h * scale, position: "relative" }}>
      <svg viewBox={`0 0 ${n} ${n}`} style={{ width: q * scale, height: q * scale, margin: `${pad * scale}px 0 0 ${qx * scale}px` }} shapeRendering="crispEdges">
        <path d={d} fill="#000" />
      </svg>
      {!room && under > 0 && (
        <code className="label-under" style={{ top: (pad + q) * scale, height: under * scale, fontSize: under * scale * 0.85 }}>{face.code}</code>
      )}
      {room && (
        <div className="label-text" style={{ fontSize: Math.max(8, Math.min(13, h * scale * 0.16)) }}>
          {h >= 16 && <b>{face.title}</b>}
          {h >= 16 && face.sub && (
            <span>
              {face.hex && <i className="label-swatch" style={{ background: face.hex }} />}
              {face.sub}
            </span>
          )}
          {h >= 24 && face.details && <span className="small">{face.details}</span>}
          <code>{face.code}</code>
        </div>
      )}
    </div>
  );
}


/** A round label on screen: QR and code in the middle, words around the edge (same sizes as the PDF). */
function RoundPreview(props: { face: LabelFace; address: string; d: number }) {
  const { face, d } = props;
  const g = roundShape(d);
  const { d: path, n } = qrSvgPath(labelUrl(props.address, face.code));
  const words = ringWords(face, props.address);
  const rTop = g.R - g.ring + 0.45;
  const rBot = g.R - 0.95;
  const fs = Math.min(7, (g.ring * 0.62) / 0.3528 / 0.72) * 0.3528;
  const px = Math.min(180 / d, 8);
  return (
    <svg className="label-preview round" width={d * px} height={d * px} viewBox={`0 0 ${d} ${d}`}>
      <circle cx={g.R} cy={g.R} r={g.R - 0.1} fill="#fff" stroke="#999" strokeWidth={0.2} strokeDasharray="0.6 0.6" />
      <svg x={g.qx} y={g.qTop} width={g.q} height={g.q} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges">
        <path d={path} fill="#000" />
      </svg>
      <text x={g.R} y={g.codeTop + g.codeH * 0.8} textAnchor="middle" fontFamily="Courier New, monospace" fontWeight="bold" fontSize={g.codeH} textLength={Math.min(g.q * 1.05, face.code.length * g.codeH * 0.62)} fill="#000">
        {face.code}
      </text>
      {g.ring > 0 && (
        <>
          <defs>
            <path id={`rt-${face.code}`} d={`M ${g.R - rTop * Math.cos(Math.PI / 18)} ${g.R + rTop * Math.sin(Math.PI / 18)} A ${rTop} ${rTop} 0 1 1 ${g.R + rTop * Math.cos(Math.PI / 18)} ${g.R + rTop * Math.sin(Math.PI / 18)}`} />
            <path id={`rb-${face.code}`} d={`M ${g.R - rBot} ${g.R} A ${rBot} ${rBot} 0 0 0 ${g.R + rBot} ${g.R}`} />
          </defs>
          <text fontFamily="Helvetica, Arial, sans-serif" fontWeight="bold" fontSize={fs} fill="#000">
            <textPath href={`#rt-${face.code}`} startOffset="50%" textAnchor="middle" textLength={Math.min(words.top.length * fs * 0.55, rTop * Math.PI * (200 / 180) * 0.97)} lengthAdjust="spacingAndGlyphs">{words.top}</textPath>
          </text>
          <text fontFamily="Helvetica, Arial, sans-serif" fontSize={fs * 0.85} fill="#000">
            <textPath href={`#rb-${face.code}`} startOffset="50%" textAnchor="middle" textLength={Math.min(words.bottom.length * fs * 0.85 * 0.5, rBot * Math.PI * 0.7)} lengthAdjust="spacingAndGlyphs">{words.bottom}</textPath>
          </text>
        </>
      )}
    </svg>
  );
}
