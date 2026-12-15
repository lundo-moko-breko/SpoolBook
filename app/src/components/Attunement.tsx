import { useMemo, useState } from "react";
import { portal } from "./portal";
import FilamentPicker from "./FilamentPicker";
import Spool from "./Spool";
import { useWorkshop } from "../workshop";
import { hasCalibrationMenu, PresetPickFields, slicersFor, usePresetPick, useSlicers } from "./PrinterSlicers";
import { api, inHub } from "../api";
import { gearOf, installedNozzles, nozzleTypeLabel } from "../gear";
import type { SpoolRecord, StoredRecord } from "../types";
import { spoolColor } from "../spools";
import {
  FIELDS,
  TESTS,
  attuneId,
  fmtField,
  menuIn,
  nozzleLabel,
  recordAttunement,
  removeAttunement,
  undoLast,
  useAttunements,
  type AttuneField,
  type Attuned,
  type AttunementRecord,
  type TestId,
} from "../attune";
import CloseX from "./CloseX";

/** The calibrated values in a line: "245 °C · flow 0.965 · PA 0.042". */
function Values(props: { a: Attuned }) {
  const set = FIELDS.filter((f) => props.a[f.id] !== undefined);
  if (!set.length) return <span className="muted">Nothing calibrated yet</span>;
  return (
    <span className="attune-values">
      {set.map((f) => (
        <span key={f.id} className="attune-val" title={f.label}>
          <span className="muted">{f.label}</span> {fmtField(f.id, props.a[f.id])}
        </span>
      ))}
    </span>
  );
}

/**
 * Calibrations for a printer or a filament (Attunement), with history and
 * undo, and a Calibrate button.
 */
export default function AttunementCard(props: { companion?: string; reagent?: string }) {
  const ws = useWorkshop();
  const all = useAttunements();
  const list = all
    .filter((a) => (!props.companion || a.record.companion === props.companion) && (!props.reagent || a.record.reagent === props.reagent))
    .sort((a, b) => (b.record.history.at(-1)?.at ?? "").localeCompare(a.record.history.at(-1)?.at ?? ""));
  const [open, setOpen] = useState<string | null>(null);
  const [calibrate, setCalibrate] = useState<{ companion?: string; reagent?: string; nozzle?: number } | null>(null);
  const [error, setError] = useState("");
  const nameOf = (id: string) => {
    const r = ws.reagentById.get(id)?.reagent;
    return r ? `${r.brand} ${r.name}` : id;
  };
  const printerOf = (id: string) => ws.companions.find((c) => c.record.id === id)?.record.nickname ?? id;
  const noLibrary = !ws.status?.library;
  return (
    <div className="card">
      <div className="attune-head">
        <h3 style={{ margin: 0 }}>Attunements</h3>
        <span style={{ flex: 1 }} />
        <button className="btn" disabled={noLibrary || (!!props.companion && !ws.companions.length)} onClick={() => setCalibrate({ companion: props.companion, reagent: props.reagent })}>
          Attune…
        </button>
      </div>
      {error && <div className="notice">{error}</div>}
      {!list.length && (
        <div className="muted small">
          None yet. Attune walks you (it calibrates) through printing a test from your slicer and reading the print, and SpoolBook works out the value. Attuned
          values go into the presets SpoolBook casts for this {props.companion ? "printer" : "filament"}.
        </div>
      )}
      {list.map((a) => {
        const r = a.record;
        const isOpen = open === a.path;
        return (
          <div key={a.path} className="attune-row">
            <button className="attune-line" onClick={() => setOpen(isOpen ? null : a.path)} aria-expanded={isOpen}>
              <b>{props.companion ? nameOf(r.reagent) : printerOf(r.companion)}</b>
              <span className="muted small"> · {r.nozzle}</span>
              <div className="small"><Values a={r.current} /></div>
            </button>
            {isOpen && (
              <div className="attune-more">
                <div className="actions" style={{ margin: "4px 0 8px" }}>
                  <button className="btn" onClick={() => setCalibrate({ companion: r.companion, reagent: r.reagent, nozzle: r.nozzle_size })}>Attune again…</button>
                  <button
                    className="btn danger"
                    onClick={async () => {
                      setError("");
                      try { await removeAttunement(a); } catch (e) { setError(String(e)); }
                    }}
                  >
                    Remove
                  </button>
                </div>
                <History rec={a} onError={setError} />
              </div>
            )}
          </div>
        );
      })}
      {calibrate && <CalibrateDialog {...calibrate} onClose={() => setCalibrate(null)} />}
    </div>
  );
}

function History(props: { rec: StoredRecord<AttunementRecord>; onError: (e: string) => void }) {
  const h = [...(props.rec.record.history ?? [])].reverse();
  const slicers = useSlicers();
  const lastOf = new Map<AttuneField, number>();
  h.forEach((e, i) => { if (!lastOf.has(e.field)) lastOf.set(e.field, i); });
  return (
    <table className="printer-list attune-history">
      <thead>
        <tr><th>When</th><th>Setting</th><th>Value</th><th>Was</th><th>How</th><th /></tr>
      </thead>
      <tbody>
        {h.map((e, i) => (
          <tr key={i}>
            <td className="small">{new Date(e.at).toLocaleString()}</td>
            <td>{FIELDS.find((f) => f.id === e.field)?.label ?? e.field}</td>
            <td>{fmtField(e.field, e.value)}</td>
            <td className="muted">{fmtField(e.field, e.previous)}</td>
            <td className="small">{e.method}{e.read ? ` (${e.read})` : ""}{e.slicer ? ` · in ${slicers.find((x) => x.id === e.slicer)?.name ?? e.slicer}` : ""}{e.note ? ` · ${e.note}` : ""}</td>
            <td>
              {lastOf.get(e.field) === i && (
                <button className="linkish small" onClick={async () => { try { await undoLast(props.rec, e.field); } catch (x) { props.onError(String(x)); } }}>
                  Undo
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const STEPS = ["What to calibrate", "Which test, in which slicer", "Print the test", "Read the print"] as const;

/**
 * Guided calibration: pick printer, filament and nozzle; pick a test and the
 * slicer to print it from; print it there; then read the print here and save.
 */
export function CalibrateDialog(props: { companion?: string; reagent?: string; nozzle?: number; onClose: () => void }) {
  const ws = useWorkshop();
  const all = useAttunements();
  const slicerList = useSlicers();
  const [step, setStep] = useState(props.companion && props.reagent ? 1 : 0);
  const [companion, setCompanion] = useState(props.companion ?? ws.companions[0]?.record.id ?? "");
  const [reagent, setReagent] = useState(props.reagent ?? "");
  const [picking, setPicking] = useState(false);
  const c = ws.companions.find((x) => x.record.id === companion)?.record;
  const cat = c?.catalog_id ? ws.catalog?.printers.find((p) => p.id === c.catalog_id) : undefined;
  const nozzles = useMemo(() => (c ? gearOf(c, cat).filter((g) => g.kind === "nozzle" && g.size) : []), [c, cat]);
  const installed = c ? installedNozzles(c, gearOf(c, cat))[0] : null;
  const [nozzleId, setNozzleId] = useState<string>("");
  const nozzle = nozzles.find((n) => n.id === nozzleId) ?? nozzles.find((n) => props.nozzle !== undefined && n.size === props.nozzle) ?? nozzles.find((n) => n.id === installed) ?? nozzles[0];
  const [testId, setTestId] = useState<TestId>("temp");
  const test = TESTS.find((t) => t.id === testId)!;
  const slicers = slicersFor(c, slicerList);
  const [slicerId, setSlicerId] = useState("");
  const slicer = slicers.find((s) => s.id === slicerId) ?? slicers.find(hasCalibrationMenu) ?? slicers[0];
  const [bowden, setBowden] = useState(false);
  const [read, setRead] = useState("");
  const [params, setParams] = useState<Record<string, string>>({});
  const [override, setOverride] = useState("");
  const [note, setNote] = useState("");
  const [spool, setSpool] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<string[]>([]);
  const [made, setMade] = useState("");
  const [making, setMaking] = useState(false);
  const [route, setRoute] = useState<"made" | "own">("made");

  const r = reagent ? ws.reagentById.get(reagent)?.reagent : undefined;
  const nameOf = (id: string) => {
    const x = ws.reagentById.get(id)?.reagent;
    return x ? `${x.brand} ${x.name}` : id;
  };
  const size = nozzle?.size ?? 0.4;
  const id = c && reagent ? attuneId(c.id, reagent, size, nozzle?.type) : "";
  const existing = all.find((a) => a.record.id === id && a.record.companion === companion);
  const current: Attuned = {
    flow_ratio: r?.flow_ratio,
    max_volumetric_speed: r?.max_volumetric_speed,
    nozzle_temp: r?.nozzle_temp?.recommended,
    ...(existing?.record.current ?? {}),
  };
  const ctx = { reagent: r, current, bowden, nozzle: size };
  const setup = test.setup(ctx);
  const p: Record<string, number> = { ...(setup.params ?? {}) };
  for (const [k, v] of Object.entries(params)) if (v.trim() !== "" && Number.isFinite(Number(v))) p[k] = Number(v);
  const readNum = read.trim() === "" ? NaN : Number(read);
  const usesHeight = test.id === "pa" && (p.height ?? 0) > 0;
  const computed = Number.isFinite(readNum) || usesHeight ? test.result(Number.isFinite(readNum) ? readNum : 0, ctx, p) : NaN;
  const value = override.trim() !== "" ? Number(override) : computed;
  // Loaded on this printer now, by slot.
  const loaded = ws.spools
    .filter((s) => !s.record.emptied && s.record.location?.companion === companion)
    .sort((a, b) => (a.record.location?.slot ?? 99) - (b.record.location?.slot ?? 99));
  const owned = ws.stash.map((s) => s.record.reagent_id).filter((x, i, a) => a.indexOf(x) === i);
  const spools = ws.spools.filter((s) => s.record.reagent_id === reagent && !s.record.emptied);
  const switchTest = (t: TestId) => {
    setTestId(t);
    setMade("");
    setRead("");
    setParams({});
    setOverride("");
  };
  const pick = usePresetPick(c, slicer, size);
  const canMake = !inHub && (test.id === "flow1" || test.id === "flow2") && slicer?.family === "orca";
  const make = async () => {
    if (!slicer || !reagent) return;
    const input = pick.inputFor(reagent);
    if (!input) return;
    setMaking(true);
    setError("");
    try {
      const sp = spool ? ws.spools.find((x) => x.record.id === spool)?.record : undefined;
      const color = (sp ? spoolColor(ws.stash, sp).hex : undefined) ?? "#808080";
      const res = await api.calibrationProject(slicer.id, pick.account, pick.printer, pick.process, input, color, test.id);
      if (res.flow_ratio) setParams((x) => ({ ...x, base: String(res.flow_ratio) }));
      setMade(`Opened ${test.name.toLowerCase()} in ${slicer.name}${res.flow_ratio ? `, printing from flow ratio ${res.flow_ratio}` : ""}.`);
    } catch (e) {
      setError(String(e).replace(/^\w*Error: /, ""));
    } finally {
      setMaking(false);
    }
  };
  const ready = [!!c && !!reagent, !!c && !!reagent, true, Number.isFinite(value)];

  const save = async () => {
    if (!c || !reagent || !Number.isFinite(value)) return;
    setBusy(true);
    setError("");
    try {
      const readText = usesHeight ? `height ${p.height} mm` : read ? `${read}${test.input.unit ? ` ${test.input.unit}` : ""}` : undefined;
      await recordAttunement(
        existing,
        { id, companion: c.id, reagent, nozzle: nozzleLabel(size, nozzle?.type, nozzleTypeLabel), nozzle_size: size, nozzle_type: nozzle?.type },
        [{ field: test.field, value, method: `${test.name}${canMake && route === "made" && made ? " (made by SpoolBook)" : ""}${override.trim() ? " (adjusted)" : ""}`, read: readText, note: note.trim() || undefined, spool: spool || undefined, slicer: slicer?.id, test: test.id }],
      );
      setSaved([...saved, `${test.name}: ${fmtField(test.field, value)}`]);
      setNote("");
      // Flow pass 1 leads to pass 2; anything else back to picking a test.
      switchTest(test.id === "flow1" ? "flow2" : test.id);
      setStep(test.id === "flow1" ? 2 : 1);
    } catch (e) {
      setError(String(e).replace(/^\w*Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  const summary = [c?.nickname, r ? `${r.brand} ${r.name}` : null, nozzle ? nozzleLabel(size, nozzle.type, nozzleTypeLabel) : null].filter(Boolean).join(" · ");

  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal attune-modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Attune</h2>
        <div className="muted small" style={{ marginBottom: 8 }}>
          SpoolBook doesn't print the test itself. You print it from your slicer, look at the result, and come back here to say what you see. SpoolBook works
          out the new value, keeps it with its history, and puts it in the presets it casts for this printer and filament.
        </div>
        <ol className="attune-stepper">
          {STEPS.map((label, i) => (
            <li key={label} className={i === step ? "on" : i < step ? "done" : ""}>
              <button className="linkish" disabled={i > step && !ready.slice(0, i).every(Boolean)} onClick={() => setStep(i)}>
                <span className="attune-num">{i + 1}</span> {label}
              </button>
            </li>
          ))}
        </ol>
        {step > 0 && summary && <div className="small" style={{ margin: "4px 0 8px" }}><b>{summary}</b>{existing && <> · calibrated so far: <Values a={existing.record.current} /></>}</div>}

        {step === 0 && (
          <div className="attune-steps">
            <div className="form-grid">
              <label className="field">
                Printer
                <select value={companion} onChange={(e) => { setCompanion(e.target.value); setNozzleId(""); setSlicerId(""); }}>
                  {ws.companions.map((x) => <option key={x.record.id} value={x.record.id}>{x.record.nickname}</option>)}
                </select>
              </label>
              <label className="field">
                Nozzle
                <select value={nozzle?.id ?? ""} onChange={(e) => setNozzleId(e.target.value)}>
                  {!nozzles.length && <option value="">0.4 mm (add your nozzles on the printer page)</option>}
                  {nozzles.map((n) => <option key={n.id} value={n.id}>{nozzleLabel(n.size!, n.type, nozzleTypeLabel)}{n.id === installed ? " (on it now)" : ""}</option>)}
                </select>
              </label>
            </div>
            {loaded.length > 0 && (
              <>
                <div className="small" style={{ margin: "8px 0 4px" }}>Loaded on {c?.nickname} now:</div>
                <div className="attune-loaded">
                  {loaded.map((s) => (
                    <button
                      key={s.record.id}
                      className={`attune-spool ${spool === s.record.id ? "on" : ""}`}
                      onClick={() => { setReagent(s.record.reagent_id); setSpool(s.record.id); }}
                    >
                      <ColorSwatch ws={ws} spool={s.record} />
                      <span>
                        {s.record.location?.slot ? <span className="muted small">Slot {s.record.location.slot} · </span> : null}
                        <b>{nameOf(s.record.reagent_id)}</b> {s.record.color}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
            <div className="form-grid" style={{ marginTop: 8 }}>
              <label className="field">
                {loaded.length ? "Or another filament" : "Filament"}
                <select value={reagent} onChange={(e) => { if (e.target.value === "__other") setPicking(true); else { setReagent(e.target.value); setSpool(""); } }}>
                  <option value="">Pick one…</option>
                  {reagent && !owned.includes(reagent) && <option value={reagent}>{nameOf(reagent)}</option>}
                  {owned.map((x) => <option key={x} value={x}>{nameOf(x)}</option>)}
                  <option value="__other">Another filament…</option>
                </select>
              </label>
              {spools.length > 0 && (
                <label className="field">
                  Spool (optional)
                  <select value={spool} onChange={(e) => setSpool(e.target.value)}>
                    <option value="">Not noted</option>
                    {spools.map((s) => <option key={s.record.id} value={s.record.id}>{s.record.color}{s.record.lot ? ` · lot ${s.record.lot}` : ""}{s.record.location?.companion === companion ? " (loaded)" : ""}</option>)}
                  </select>
                </label>
              )}
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="attune-steps">
            <div className="small" style={{ marginBottom: 4 }}>Test</div>
            <div className="seg attune-tests" role="tablist">
              {TESTS.map((t) => (
                <button key={t.id} role="tab" aria-selected={t.id === testId} className={t.id === testId ? "on" : ""} onClick={() => switchTest(t.id)}>{t.name}</button>
              ))}
            </div>
            <div className="muted small" style={{ margin: "4px 0 10px" }}>{TEST_WHY[test.id]}</div>
            <label className="field">
              Print it from
              <select value={slicer?.id ?? ""} onChange={(e) => setSlicerId(e.target.value)}>
                {!slicers.length && <option value="">No slicer found for this printer</option>}
                {slicers.map((s, i) => (
                  <option key={s.id} value={s.id}>
                    {s.name}{i === 0 && c?.slicers?.preferred === s.id ? " (preferred)" : ""}{hasCalibrationMenu(s) ? "" : " (no calibration tests)"}
                  </option>
                ))}
              </select>
            </label>
            <div className="muted small">Set the preferred slicer, and which ones can print to this printer, on the printer's page.</div>
          </div>
        )}

        {step === 2 && (
          <div className="attune-steps">
            {slicer && !hasCalibrationMenu(slicer) ? (
              <div className="notice small">
                {slicer.name} has no calibration tests SpoolBook can use yet, and the test projects SpoolBook makes open in OrcaSlicer, Bambu Studio and
                their family. Go back a step and pick one of those.
              </div>
            ) : (
              <>
              {canMake && (
                <div className="seg" role="tablist" style={{ marginBottom: 10 }}>
                  <button role="tab" aria-selected={route === "made"} className={route === "made" ? "on" : ""} onClick={() => setRoute("made")}>SpoolBook makes the test</button>
                  <button role="tab" aria-selected={route === "own"} className={route === "own" ? "on" : ""} onClick={() => setRoute("own")}>I'll use {slicer?.name}'s own test</button>
                </div>
              )}
              {canMake && route === "made" && (
                <div className="attune-make">
                  <div className="small" style={{ marginBottom: 6 }}>
                    SpoolBook builds the test plate with this printer, quality and the filament's tuned preset, and opens it in {slicer?.name}. Slice it there,
                    print it, then come back and press <b>I printed it</b>.
                  </div>
                  <div className="form-grid">
                    <PresetPickFields pick={pick} />
                  </div>
                  <div className="actions" style={{ justifyContent: "flex-start", marginTop: 6 }}>
                    <button className="btn" disabled={making || !pick.printer || !pick.process} onClick={make}>{making ? "Making it…" : `Make it and open in ${slicer?.name}`}</button>
                    {made && <span className="small">{made}</span>}
                  </div>
                  {pick.error && <div className="notice small">{pick.error}</div>}
                </div>
              )}
              {(!canMake || route === "own") && (
              <ol>
                <li>
                  Open <b>{slicer?.name ?? "your slicer"}</b> and choose the <b>{c?.nickname ?? "printer"}</b> printer preset, the <b>{size} mm</b> nozzle and the
                  preset for <b>{r ? `${r.brand} ${r.name}` : "the filament"}</b>.
                </li>
                <li>
                  Open <b>{menuIn(test, slicer)}</b> and set:
                  <table className="kv-table">
                    <tbody>
                      {setup.settings.map(([k, v]) => <tr key={k}><td className="muted">{k}</td><td><b>{v}</b></td></tr>)}
                    </tbody>
                  </table>
                  {test.id === "pa" && (
                    <label className="check small"><input type="checkbox" checked={bowden} onChange={(e) => setBowden(e.target.checked)} /> This printer has a Bowden (long tube) extruder</label>
                  )}
                </li>
                <li>The slicer makes the test plate. Slice it and print it as usual, then come back here.</li>
              </ol>
              )}
              </>
            )}
          </div>
        )}

        {step === 3 && (
          <div className="attune-steps">
            <div className="small" style={{ marginBottom: 6 }}>{setup.look}</div>
            <div className="attune-inputs">
              <label className="field">
                {test.input.label}
                <input type="number" step={test.input.step} value={read} placeholder={test.input.placeholder} onChange={(e) => setRead(e.target.value)} autoFocus />
              </label>
              {test.params?.map((x) => (
                <label key={x.id} className="field small-field">
                  {x.label}
                  <input type="number" step={x.step} value={params[x.id] ?? String(setup.params?.[x.id] ?? "")} onChange={(e) => setParams({ ...params, [x.id]: e.target.value })} />
                </label>
              ))}
            </div>
            <div className="attune-result">
              <span className="muted">New {FIELDS.find((f) => f.id === test.field)?.label.toLowerCase()}</span>{" "}
              <b>{Number.isFinite(computed) ? fmtField(test.field, computed) : "–"}</b>
              {test.field === "flow_ratio" && <span className="muted small"> (from {p.base ?? 0.98})</span>}
              <label className="field small-field" style={{ marginLeft: 12 }}>
                Use instead
                <input type="number" step={test.input.step} value={override} placeholder="optional" onChange={(e) => setOverride(e.target.value)} />
              </label>
              <label className="field" style={{ flex: 1 }}>
                Note
                <input value={note} placeholder="e.g. new spool, dried 6 h" onChange={(e) => setNote(e.target.value)} />
              </label>
            </div>
            <div className="muted small">Saved with the slicer ({slicer?.name ?? "not noted"}), the test, what you read and your note.</div>
          </div>
        )}

        {saved.length > 0 && <div className="notice small">Saved: {saved.join(" · ")}. They go into the presets SpoolBook casts for this printer and filament.</div>}
        {error && <div className="notice">{error}</div>}
        <div className="actions">
          <span className="muted small" style={{ flex: 1 }}>Tests from OrcaSlicer's Calibration menu (credited in CREDITS.md).</span>
          <button className="btn" onClick={props.onClose}>{saved.length ? "Done" : "Cancel"}</button>
          {step > 0 && <button className="btn" onClick={() => setStep(step - 1)}>Back</button>}
          {step < 3 && <button className="btn primary" disabled={!ready[step]} onClick={() => setStep(step + 1)}>{step === 2 ? "I printed it" : "Next"}</button>}
          {step === 3 && <button className="btn primary" disabled={busy || !c || !reagent || !Number.isFinite(value)} onClick={save}>Save {test.name.toLowerCase()}</button>}
        </div>
        {picking && (
          <FilamentPicker title="Calibrate which filament?" onClose={() => setPicking(false)} onPick={(x) => { setReagent(x.id); setSpool(""); setPicking(false); }} />
        )}
      </div>
    </div>,
  );
}

const TEST_WHY: Record<TestId, string> = {
  temp: "Start here with a new filament: finds the nozzle temperature it prints best at.",
  flow1: "How much plastic comes out. Pass 1 gets close, pass 2 fine-tunes it.",
  flow2: "Fine-tunes the flow ratio after pass 1.",
  pa: "Sharp corners and even lines at speed changes.",
  mvs: "The fastest the hot end can melt this filament, so fast prints don't under-extrude.",
  retraction: "Less stringing between parts.",
};

/** A loaded spool's picture, in its colour. */
function ColorSwatch(props: { ws: ReturnType<typeof useWorkshop>; spool: SpoolRecord }) {
  return <Spool color={spoolColor(props.ws.stash, props.spool)} size={28} traits={props.ws.reagentById.get(props.spool.reagent_id)?.reagent.traits} />;
}
