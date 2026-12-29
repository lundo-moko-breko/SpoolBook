import PageHelpLink from "../components/PageHelpLink";
import { useEffect, useMemo, useState } from "react";
import { attunedFor, useAttunements, type Attuned } from "../attune";
import { api, inHub } from "../api";
import { useWorkshop } from "../workshop";
import type { FilamentFacts, FilamentIn, FilamentPresetDetail, FilamentPresetRow, PresetSettings, ResolvedReagent, SpoolRecord, StashFilament, CastPlan, FoundPreset, PresetChange, SlicerChange, PresetKind, PresetPairs, PresetSpec, SlicerAccount, SlicerInfo, SlicerPresets, SlicerStandards, StoredRecord } from "../types";
import { showWhen } from "../time";
import { guessPrinter } from "../printerPreset";
import RecipesView from "../components/RecipesView";
import SlicerAdded from "../components/SlicerAdded";
import AttuneView, { attuneStatus } from "../components/AttuneView";
import HelpPanel from "../components/HelpPanel";
import { PRESETS_HELP } from "../help";
import PrintLauncher from "../components/PrintLauncher";

const KIND_LABEL: Record<PresetKind, string> = { filament: "Filament", process: "Process", machine: "Printer" };
const KINDS: (PresetKind | "all")[] = ["all", "filament", "process", "machine"];

/** An Orca value as people read it: ["245"] -> 245, ["a","b"] -> a, b. */
function show(v: unknown): string {
  if (v === undefined || v === null) return "(not set)";
  if (Array.isArray(v)) return v.map((x) => String(x)).join(", ");
  return String(v);
}

function accountLabel(a: { folder: string; signed_in: boolean } | undefined, folder: string): string {
  if (!a || !a.signed_in || folder === "default") return "Signed out";
  return `Account …${folder.slice(-4)}`;
}

function Changes(props: { changes: PresetChange[] }) {
  if (!props.changes.length) return null;
  return (
    <details className="preset-changes">
      <summary className="small">{props.changes.length === 1 ? "1 setting changed" : `${props.changes.length} settings changed`}</summary>
      <table className="small">
        <tbody>
          {props.changes.map((c) => (
            <tr key={c.key}>
              <td><code>{c.key}</code></td>
              <td className="muted">{show(c.before)}</td>
              <td>→ {show(c.after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

const STATUS: Record<FoundPreset["status"], { label: string; cls: string }> = {
  new: { label: "Not in the library", cls: "" },
  imported: { label: "In the library", cls: "here" },
  changed: { label: "Changed since you pulled it", cls: "warn" },
  ours: { label: "Cast by SpoolBook", cls: "here" },
  edited: { label: "Changed in the slicer since the cast", cls: "warn" },
};

type View = "print" | "overview" | "recipes" | "check" | "tune" | "cast" | "bench" | "attune";
const MAIN: View[] = ["print", "overview", "recipes", "check"];
type CheckView = "added" | "mine" | "slicers" | "standards";
const CHECK_KEY = "spoolbook.presetsCheck";
const VIEW_KEY = "spoolbook.presetsView";

/** What the workbench is open on: one filament on one printer. */
interface BenchTarget { reagentId: string; printer: string; variant: string; style?: string; from: View }

/**
 * Presets (spec §6, "Presets rebuild"): four tabs and nothing else that
 * looks like navigation. Print (default) opens a ready project; Filaments
 * holds your filament presets (Make a preset, Cast what needs it and the
 * workbench open inside it); Enchantments; Slicers (compare, bring in,
 * standards).
 */
export default function PresetsPage(props: { focus?: string }) {
  const [slicers, setSlicers] = useState<SlicerInfo[]>([]);
  const [scan, setScan] = useState<SlicerPresets[] | null>(null);
  const [specs, setSpecs] = useState<StoredRecord<PresetSpec>[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setViewRaw] = useState<View>(() => (props.focus?.startsWith("fit:") ? "print" : MAIN.includes(lsGet(VIEW_KEY) as View) ? (lsGet(VIEW_KEY) as View) : "print"));
  const [check, setCheckRaw] = useState<CheckView>(() => (["added", "mine", "slicers", "standards"].includes(lsGet(CHECK_KEY)) ? (lsGet(CHECK_KEY) as CheckView) : "added"));
  const setCheck = (c: CheckView) => { setCheckRaw(c); lsSet(CHECK_KEY, c); };
  const [bench, setBench] = useState<BenchTarget | null>(null);
  const [attuneFor, setAttuneFor] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const setView = (v: View) => {
    setViewRaw(v);
    setNotice(null);
    if (MAIN.includes(v)) lsSet(VIEW_KEY, v);
  };

  const load = async () => {
    setError(null);
    try {
      const [sl, sc, sp] = await Promise.all([api.slicerList(), api.presetsScan(), api.listRecords<PresetSpec>("preset")]);
      setSlicers(sl);
      setScan(sc);
      setSpecs(sp.records.filter((r) => !r.record.reagent_id).sort((a, b) => a.record.name.localeCompare(b.record.name)));
    } catch (e) {
      setError(errText(e));
    }
  };
  useEffect(() => {
    if (!inHub) load();
  }, []);

  const run = async (f: () => Promise<string | void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const n = await f();
      if (n) setNotice(n);
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const orca = slicers.filter((s) => s.family === "orca" && s.presets);
  const castable = slicers.filter((s) => s.cast);
  const pick = useSlicerPick(castable);
  const fil = useFilaments();
  const openBench = (t: Omit<BenchTarget, "from">, slicer?: string) => {
    if (slicer && slicer !== pick.slicer) pick.setSlicer(slicer);
    setBench({ ...t, from: view === "bench" ? bench?.from ?? "overview" : view });
    setViewRaw("bench");
  };
  // Opened from elsewhere (a filament's presets table): "bench:{json}".
  useEffect(() => {
    if (!props.focus?.startsWith("bench:")) return;
    try {
      const t = JSON.parse(props.focus.slice(6)) as { reagentId: string; slicer: string; printer: string; variant?: string };
      pick.setSlicer(t.slicer);
      setBench({ reagentId: t.reagentId, printer: t.printer, variant: t.variant ?? "", from: "overview" });
      setViewRaw("bench");
    } catch { /* not ours */ }
  }, []);

  if (inHub)
    return (
      <>
        <div className="page-head"><h1>Print setup</h1></div>
        <div className="muted">Presets are pulled and cast on the computer with your slicers.</div>
      </>
    );

  const tabs: [View, string][] = [["print", "Print"], ["overview", "Filaments"], ["recipes", "Enchantments"], ["check", "Slicers"]];
  /** The tab a view sits under: Make a preset, Cast what needs it and the workbench open inside Filaments (or Slicers). */
  const tabOf = (v: View): View => (v === "tune" || v === "cast" || v === "attune" ? "overview" : v === "bench" ? (bench?.from === "check" ? "check" : "overview") : v);
  const searchable = view === "overview" || (view === "check" && check !== "standards" && check !== "added") || view === "cast";
  const chips = [...new Set([
    ...STYLES.filter((s) => s.id !== "balanced").map((s) => s.label),
    "not cast", "needs update", "default",
    ...fil.owned.map((o) => o.r.reagent.material).filter((m): m is string => !!m),
  ])].slice(0, 14);
  const needsCast = view === "cast";

  return (
    <>
      <div className="page-head">
        <h1>Print setup</h1>
        <PageHelpLink slug="presets" />
        <span className="muted small">{fil.tuned.length} tuned · {specs.length} pulled</span>
      </div>
      <div className="lib-page">
        <div className="settings-tabs presets-tabs" role="tablist" style={{ marginBottom: 10 }}>
          {tabs.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tabOf(view) === id} className={tabOf(view) === id ? "on" : ""} onClick={() => setView(id)}>{label}</button>
          ))}
        </div>
        <div className="with-help">
        <HelpPanel help={PRESETS_HELP[view === "tune" || view === "attune" ? view : tabOf(view)]} />
        <div className="with-help-main">
        {(view === "tune" || view === "cast" || view === "attune") && (
          <div className="actions" style={{ marginBottom: 10 }}>
            <button className="btn small" onClick={() => setView("overview")}>← Filaments</button>
            <b>{view === "tune" ? "Make a filament preset" : view === "attune" ? `Attune ${attuneFor ? fil.nameOf(attuneFor) : ""}` : "Cast what needs it"}</b>
          </div>
        )}
        {view === "check" && (
          <div className="seg" role="tablist" style={{ marginBottom: 10, display: "flex", width: "fit-content" }}>
            {([["added", "Added by SpoolBook"], ["mine", "Compare"], ["slicers", "Slicers and bring in"], ["standards", "Standards"]] as const).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={check === id} className={check === id ? "on" : ""} onClick={() => setCheck(id)}>{label}</button>
            ))}
          </div>
        )}
        {searchable && (
          <div className="preset-search">
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search: a filament, brand, material, printer, style or state…" />
            <div className="chips">
              {chips.map((c) => {
                const term = c.includes(" ") ? `"${c}"` : c;
                const on = terms(search).includes(c.toLowerCase());
                return <button key={c} className={`chip ${on ? "on" : ""}`} onClick={() => setSearch(on ? search.replace(term, "").replace(/\s+/g, " ").trim() : `${search} ${term}`.trim())}>{c}</button>;
              })}
            </div>
          </div>
        )}
        {error && <div className="notice error">{error}</div>}
        {notice && <div className="notice">{notice}</div>}
        {!castable.length && needsCast && (
          <div className="notice">
            Turn on <b>Cast to slicer</b> for a slicer to make presets for your filaments.
            <div style={{ marginTop: 8 }}><button className="btn primary" onClick={() => { setCheck("slicers"); setView("check"); }}>Go to Slicers</button></div>
          </div>
        )}
        {view === "overview" && (
          <>
            <FilamentsList fil={fil} slicers={orca} search={search} onOpen={openBench} onMake={() => setView("tune")} onCast={() => setView("cast")} onAttune={(id) => { setAttuneFor(id); setView("attune"); }} />
          </>
        )}
        {view === "print" && <PrintLauncher initialSource={props.focus?.startsWith("fit:") ? props.focus.slice(4) : undefined} />}
        {view === "attune" && attuneFor && <AttuneView reagent={attuneFor} />}
        {view === "recipes" && <RecipesView slicers={castable} />}
        {view === "check" && check === "added" && <SlicerAdded />}
        {view === "check" && check === "mine" && <MineView fil={fil} specs={specs} slicers={slicers} castable={castable} search={search} busy={busy} run={run} onOpen={openBench} />}
        {view === "check" && check === "slicers" && <SlicersView slicers={slicers} scan={scan} search={search} busy={busy} run={run} onSwitched={setSlicers} />}
        {view === "check" && check === "standards" && <StandardsTab slicers={orca} />}
        {view === "tune" && <MakePreset fil={fil} slicers={orca} onOpen={openBench} />}
        {view === "cast" && castable.length > 0 && <CastView pick={pick} fil={fil} slicers={castable} search={search} onOpen={openBench} />}
        {view === "bench" && bench && <Workbench key={`${bench.reagentId}|${bench.printer}|${pick.slicer}`} target={bench} pick={pick} fil={fil} slicers={castable} onBack={() => setView(bench.from)} />}
        </div>
        </div>
      </div>
    </>
  );
}

/** Search terms: words, or "quoted phrases". All must match. */
function terms(q: string): string[] {
  return [...q.toLowerCase().matchAll(/"([^"]+)"|(\S+)/g)].map((m) => (m[1] ?? m[2]).trim()).filter(Boolean);
}
const matchesAll = (q: string, ...fields: (string | undefined | null)[]) => {
  const hay = fields.filter(Boolean).join(" ").toLowerCase();
  return terms(q).every((t) => hay.includes(t));
};

/** Standards, with its own kind switch. */
function StandardsTab(props: { slicers: SlicerInfo[] }) {
  const [kind, setKind] = useState<PresetKind>("process");
  return (
    <>
      <div className="seg" style={{ marginBottom: 12 }}>
        {KINDS.filter((k): k is PresetKind => k !== "all").map((k) => <button key={k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>{KIND_LABEL[k]}</button>)}
      </div>
      <StandardsView slicers={props.slicers} kind={kind} />
    </>
  );
}

/** Each slicer: its switches, and the presets of yours in it to pull into the library. */
function SlicersView(props: { slicers: SlicerInfo[]; scan: SlicerPresets[] | null; search: string; busy: boolean; run: (f: () => Promise<string | void>) => Promise<void>; onSwitched: (s: SlicerInfo[]) => void }) {
  const [kind, setKind] = useState<PresetKind | "all">("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const orca = props.slicers.filter((s) => s.family === "orca" && s.presets && !s.missing);
  const flip = async (s: SlicerInfo, watch: boolean, cast: boolean) => props.onSwitched(await api.slicerSetSwitches(s.id, watch, cast));
  return (
    <>
      <div className="small muted" style={{ marginBottom: 10 }}>
        Each slicer on this computer. <b>Watch presets</b> lets SpoolBook read the presets you made there so you can <b>pull</b> them into the library, with their history. <b>Cast to slicer</b> lets it write its own presets in. Both are off until you turn them on. SpoolBook only opens preset files, never a slicer's login or account files.
      </div>
      <div className="seg" style={{ marginBottom: 12 }}>
        {KINDS.map((k) => <button key={k} className={kind === k ? "on" : ""} onClick={() => setKind(k)}>{k === "all" ? "All" : KIND_LABEL[k]}</button>)}
      </div>
      {!orca.length && <div className="small muted">No Orca-family slicer found on this computer. Point to one in Device Settings › Slicers.</div>}
      {orca.map((sl) => {
        const s = props.scan?.find((x) => x.slicer === sl.id);
        const rows = (s?.found ?? []).filter((f) => (kind === "all" || f.kind === kind) && matchesAll(props.search, f.name, f.inherits, KIND_LABEL[f.kind], STATUS[f.status].label));
        const count = (st: FoundPreset["status"]) => s?.found.filter((f) => f.status === st).length ?? 0;
        const pending = (s?.found ?? []).filter((f) => f.status !== "imported" && f.status !== "ours").length;
        const many = (s?.accounts ?? []).filter((a) => a.presets > 0).length > 1;
        const expanded = openId === sl.id || (!!props.search && rows.length > 0);
        return (
          <div key={sl.id} className="slicer-card">
            <div className="slicer-card-head">
              <div>
                <b>{sl.name}</b>
                {s?.running && <span className="tag" style={{ marginLeft: 8 }}>Open now</span>}
                <div className="small muted">
                  {s ? <>{s.found.length} of yours · {count("imported")} in the library · {count("ours")} cast by SpoolBook{count("new") ? <> · <b>{count("new")} not pulled</b></> : null}{count("changed") + count("edited") ? <> · <b>{count("changed") + count("edited")} changed</b></> : null}</> : sl.watch ? "Looking…" : "Not watched"}
                </div>
              </div>
              <div className="slicer-switches">
                <label className="check small"><input type="checkbox" checked={!!sl.watch} onChange={(e) => flip(sl, e.target.checked, !!sl.cast)} /> Watch presets</label>
                <label className="check small"><input type="checkbox" checked={!!sl.cast} onChange={(e) => flip(sl, !!sl.watch, e.target.checked)} /> Cast to slicer</label>
                {s && s.found.length > 0 && <button className="btn" onClick={() => setOpenId(openId === sl.id ? null : sl.id)}>{expanded ? "Hide" : pending ? `Review ${pending}` : "Show"}</button>}
              </div>
            </div>
            {s?.error && <div className="notice error">{s.error}</div>}
            {expanded && rows.map((f) => (
              <div key={`${f.account}/${f.kind}/${f.file}`} className="preset-row">
                <div className="flow-card-text">
                  <b>{f.name}</b>
                  <span className="small muted">
                    {KIND_LABEL[f.kind]}
                    {f.inherits ? ` · built on ${f.inherits}` : ""}
                    {many ? ` · ${accountLabel(s?.accounts.find((a) => a.folder === f.account), f.account)}` : ""}
                    {f.updated ? ` · saved ${showWhen(new Date(f.updated * 1000).toISOString())}` : ""}
                  </span>
                  <Changes changes={f.changes} />
                </div>
                <div className="actions">
                  <span className={`tag ${STATUS[f.status].cls}`}>{STATUS[f.status].label}</span>
                  {f.status === "new" && (
                    <button className="btn primary" disabled={props.busy} onClick={() => props.run(async () => { await api.presetPull(sl.id, f.account, f.kind, f.file); return `Pulled ${f.name} into the library.`; })}>Pull</button>
                  )}
                  {(f.status === "changed" || f.status === "edited") && (
                    <button className="btn primary" disabled={props.busy} onClick={() => props.run(async () => { await api.presetPull(sl.id, f.account, f.kind, f.file, f.spec_path); return `Brought the changes to ${f.name} back into the library.`; })}>Bring changes back</button>
                  )}
                </div>
              </div>
            ))}
            {expanded && !rows.length && <div className="small muted">Nothing here{kind === "all" ? "" : " of this kind"}{props.search ? " matching the search" : ""}.</div>}
            {expanded && s && s.skipped > 0 && <div className="small muted">{s.skipped} {s.skipped === 1 ? "file was" : "files were"} skipped: not a preset SpoolBook can read, or a name that looks like a login file.</div>}
          </div>
        );
      })}
      <button className="btn" disabled={props.busy} onClick={() => props.run(async () => {})} style={{ marginTop: 4 }}>Look again</button>
    </>
  );
}

function SpecDetails(props: { spec: PresetSpec; slicerName: (id?: string) => string }) {
  const r = props.spec;
  return (
    <div className="preset-details small">
      <table>
        <tbody>
          {Object.entries(r.values ?? {}).map(([k, v]) => (
            <tr key={k}>
              <td><code>{k}</code></td>
              <td>{show(v)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!!r.history?.length && (
        <>
          <div className="muted" style={{ marginTop: 8 }}>History</div>
          <ul>
            {[...r.history].reverse().map((h, i) => (
              <li key={i}>
                {showWhen(h.at)}: {h.note}
                {h.changes?.length ? ` (${h.changes.map((c) => c.key).join(", ")})` : ""}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Cast one spec into a slicer: pick the slicer, account, name and base, see what will happen, then write. */
function CastPanel(props: { spec: StoredRecord<PresetSpec>; slicers: SlicerInfo[]; busy: boolean; onClose: () => void; run: (f: () => Promise<string | void>) => Promise<void> }) {
  const spec = props.spec.record;
  const [slicer, setSlicer] = useState(() => props.slicers.find((s) => s.id === spec.source?.slicer)?.id ?? props.slicers[0]?.id ?? "");
  const [accounts, setAccounts] = useState<SlicerAccount[]>([]);
  const [account, setAccount] = useState("");
  const [name, setName] = useState(spec.name);
  const [base, setBase] = useState("");
  const [bases, setBases] = useState<{ name: string; concrete: boolean }[]>([]);
  const [plan, setPlan] = useState<CastPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);

  useEffect(() => {
    if (!slicer) return;
    setAccounts([]);
    setAccount("");
    setBase("");
    api.slicerAccounts(slicer).then((a) => {
      setAccounts(a);
      setAccount(a[0]?.folder ?? "");
    }).catch((e) => setPlanError(String(e).replace(/^Error: /, "")));
  }, [slicer]);
  useEffect(() => {
    if (!slicer || !account) return;
    api.slicerBases(slicer, spec.kind, account).then(setBases).catch(() => setBases([]));
  }, [slicer, account]);
  useEffect(() => {
    if (!slicer || !account || !name.trim()) return;
    const t = setTimeout(() => {
      api.presetCastPlan(props.spec.path, slicer, account, name, base || null)
        .then((p) => {
          setPlan(p);
          setPlanError(null);
        })
        .catch((e) => {
          setPlan(null);
          setPlanError(String(e).replace(/^Error: /, ""));
        });
    }, 250);
    return () => clearTimeout(t);
  }, [slicer, account, name, base]);
  const concrete = useMemo(() => bases.filter((b) => b.concrete), [bases]);

  return (
    <div className="cast-panel">
      <h2 style={{ marginTop: 0 }}>Cast {spec.name}</h2>
      <div className="cast-grid">
        <label>
          Into
          <select value={slicer} onChange={(e) => setSlicer(e.target.value)}>
            {props.slicers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        {accounts.length > 1 && (
          <label>
            Preset folder
            <select value={account} onChange={(e) => setAccount(e.target.value)}>
              {accounts.map((a) => (
                <option key={a.folder} value={a.folder}>{accountLabel(a, a.folder)} ({a.presets} {a.presets === 1 ? "preset" : "presets"})</option>
              ))}
            </select>
          </label>
        )}
        <label>
          Name in the slicer
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Built on
          <input list="cast-bases" value={base} placeholder={plan?.suggested_base ?? "Choose a preset this slicer has"} onChange={(e) => setBase(e.target.value)} />
          <datalist id="cast-bases">
            {concrete.map((b) => <option key={b.name} value={b.name} />)}
          </datalist>
        </label>
      </div>
      {planError && <div className="notice error">{planError}</div>}
      {plan && (
        <div className="small" style={{ margin: "10px 0" }}>
          <div>
            Writes <code>{plan.file}</code> into {plan.slicer_name}
            {plan.base ? <>, built on <b>{plan.base}</b></> : <>, on its own (not built on another preset)</>}.
            {" "}A backup of that preset folder is kept on this computer first.
          </div>
          {plan.base && !plan.base_found && <div className="notice error" style={{ marginTop: 6 }}>{plan.slicer_name} doesn't have a preset called {plan.base}. Pick one it has, or the preset may not load.</div>}
          {!plan.base && spec.base && <div className="notice" style={{ marginTop: 6 }}>{plan.slicer_name} has nothing close to {spec.base}. Pick a preset to build on, so the settings this one doesn't change come from it.</div>}
          {plan.unknown_keys.length > 0 && (
            <div className="notice" style={{ marginTop: 6 }}>
              Not carried over: {plan.slicer_name} may ignore {plan.unknown_keys.length === 1 ? "this setting" : "these settings"}: {plan.unknown_keys.map((k) => <code key={k} style={{ marginRight: 6 }}>{k}</code>)}
            </div>
          )}
          {plan.unknown_printers.length > 0 && <div className="notice" style={{ marginTop: 6 }}>{plan.slicer_name} doesn't know these printers, so the preset may not show for them: {plan.unknown_printers.join(", ")}.</div>}
          {plan.exists && !plan.foreign && <div className="muted" style={{ marginTop: 6 }}>Replaces the copy SpoolBook cast before.</div>}
          {plan.foreign && (
            <label className="check" style={{ marginTop: 6 }}>
              <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
              <span>{plan.slicer_name} already has a preset called {plan.name} that SpoolBook didn't make. Replace it (it's in the backup).</span>
            </label>
          )}
          {plan.running && <div className="muted" style={{ marginTop: 6 }}>{plan.slicer_name} is open. It reads presets when it starts, so the preset appears after you restart it.</div>}
        </div>
      )}
      <div className="actions">
        <button
          className="btn primary"
          disabled={props.busy || !plan || (plan.foreign && !replace) || (!!spec.base && (!plan.base || !plan.base_found))}
          onClick={() =>
            props.run(async () => {
              const r = await api.presetCast(props.spec.path, slicer, account, name, base || plan?.base || null, replace);
              props.onClose();
              return `Cast ${name} into ${plan?.slicer_name}.${r.running ? ` Restart ${plan?.slicer_name} to see it.` : ""}`;
            })
          }
        >
          Cast
        </button>
        <button className="btn" onClick={props.onClose}>Cancel</button>
      </div>
    </div>
  );
}


/**
 * A slicer's built-in presets ("standards"), read where the slicer keeps
 * them, and how each one matches up on another printer.
 */
function StandardsView(props: { slicers: SlicerInfo[]; kind: PresetKind }) {
  const [slicer, setSlicer] = useState(props.slicers[0]?.id ?? "");
  const [data, setData] = useState<SlicerStandards | null>(null);
  const [printer, setPrinter] = useState("");
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [matching, setMatching] = useState<string | null>(null);
  const [pairs, setPairs] = useState<StoredRecord<PresetPairs> | null>(null);
  useEffect(() => {
    api.listRecords<PresetPairs>("setting").then((r) => setPairs(r.records.find((x) => x.record.id === "preset-pairs") ?? null)).catch(() => {});
  }, []);
  useEffect(() => {
    if (!slicer) return;
    setData(null);
    setError(null);
    api.slicerStandards(slicer, props.kind).then(setData).catch((e) => setError(String(e).replace(/^Error: /, "")));
  }, [slicer, props.kind]);
  if (!props.slicers.length) return <div className="small muted">No Orca-family slicer found on this computer.</div>;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = (data?.presets ?? []).filter((p) => (!printer || !p.printers.length || p.printers.includes(printer)) && words.every((w) => p.name.toLowerCase().includes(w)));
  const savePair = async (pair: PresetPairs["pairs"][number]) => {
    const old = pairs?.record.pairs ?? [];
    const next = [...old.filter((p) => !(p.kind === pair.kind && p.from.slicer === pair.from.slicer && p.from.name === pair.from.name && p.to.slicer === pair.to.slicer && p.to.printer === pair.to.printer)), pair];
    const rec: PresetPairs = { id: "preset-pairs", pairs: next };
    const r = await api.saveRecord("setting", rec, pairs?.path ?? undefined, pairs?.version);
    setPairs({ path: r.path, version: r.version, record: rec });
  };
  return (
    <>
      <div className="small muted" style={{ marginBottom: 8 }}>
        Each slicer's own built-in presets, read where the slicer keeps them. Nothing is copied into your library, so they stay current when the slicer updates. Use <b>Match on another printer</b> to see the preset that does the same job there; converting a project between printers will use these matches.
      </div>
      <div className="cast-grid" style={{ marginBottom: 10 }}>
        <label>
          Slicer
          <select value={slicer} onChange={(e) => { setSlicer(e.target.value); setPrinter(""); }}>
            {props.slicers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        {props.kind !== "machine" && (
          <label>
            Printer
            <select value={printer} onChange={(e) => setPrinter(e.target.value)}>
              <option value="">All printers</option>
              {(data?.printers ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
        )}
        <label>
          Search
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="0.20mm, PETG, A1…" />
        </label>
      </div>
      {error && <div className="notice error">{error}</div>}
      {!data && !error && <div className="small muted">Reading {props.slicers.find((s) => s.id === slicer)?.name}'s presets…</div>}
      {data && <div className="small muted" style={{ marginBottom: 4 }}>{rows.length === data.presets.length ? `${rows.length} presets` : `${rows.length} of ${data.presets.length} presets`}</div>}
      {rows.slice(0, 150).map((p) => (
        <div key={p.name} className="preset-row">
          <div className="flow-card-text">
            <b>{p.name}</b>
            <span className="small muted">
              {[p.vendor, p.layer_height ? `${p.layer_height} mm layers` : null, p.quality, p.filament_vendor, p.filament_type, p.nozzle ? `${p.nozzle} mm nozzle` : null].filter(Boolean).join(" · ")}
            </span>
            {matching === p.name && <MatchOn from={{ slicer, kind: props.kind, name: p.name }} slicers={props.slicers} pairs={pairs?.record.pairs ?? []} onSave={savePair} />}
          </div>
          {props.kind !== "machine" && (
            <div className="actions">
              <button className="btn" onClick={() => setMatching(matching === p.name ? null : p.name)}>{matching === p.name ? "Close" : "Match on another printer"}</button>
            </div>
          )}
        </div>
      ))}
      {rows.length > 150 && <div className="small muted" style={{ marginTop: 6 }}>Showing the first 150. Pick a printer or search to narrow it down.</div>}
    </>
  );
}

function MatchOn(props: { from: { slicer: string; kind: PresetKind; name: string }; slicers: SlicerInfo[]; pairs: PresetPairs["pairs"]; onSave: (p: PresetPairs["pairs"][number]) => Promise<void> }) {
  const [to, setTo] = useState(props.slicers.find((s) => s.id !== props.from.slicer)?.id ?? props.from.slicer);
  const [target, setTarget] = useState<SlicerStandards | null>(null);
  const [printer, setPrinter] = useState("");
  const [auto, setAuto] = useState<string | null | undefined>(undefined);
  const [pick, setPick] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    setTarget(null);
    setPrinter("");
    api.slicerStandards(to, props.from.kind).then((t) => {
      setTarget(t);
      setPrinter(t.printers[0] ?? "");
    }).catch(() => setTarget({ slicer: to, name: to, printers: [], presets: [] }));
  }, [to]);
  const mine = props.pairs.find((p) => p.kind === props.from.kind && p.from.slicer === props.from.slicer && p.from.name === props.from.name && p.to.slicer === to && p.to.printer === printer);
  useEffect(() => {
    setAuto(undefined);
    setSaved(false);
    if (!printer) return;
    api.standardPair(props.from.slicer, props.from.kind, props.from.name, to, printer).then(setAuto).catch(() => setAuto(null));
  }, [to, printer]);
  useEffect(() => setPick(mine?.to.name ?? ""), [mine?.to.name]);
  const options = (target?.presets ?? []).filter((p) => !p.printers.length || p.printers.includes(printer));
  const current = mine?.to.name ?? auto;
  return (
    <div className="match-on">
      <div className="cast-grid">
        <label>
          In
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            {props.slicers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label>
          For
          <select value={printer} onChange={(e) => setPrinter(e.target.value)}>
            {(target?.printers ?? []).map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
      </div>
      <div className="small" style={{ marginTop: 6 }}>
        {auto === undefined && printer ? <span className="muted">Matching…</span> : current ? <>Matches <b>{current}</b>{mine ? <span className="tag here" style={{ marginLeft: 6 }}>Your pick</span> : <span className="tag" style={{ marginLeft: 6 }}>Found by SpoolBook</span>}</> : printer ? <span className="muted">No close match. Pick one below.</span> : null}
      </div>
      {printer && (
        <div className="actions" style={{ marginTop: 6 }}>
          <input list={`pair-${props.from.name}`} value={pick} placeholder="Pick a different one…" onChange={(e) => setPick(e.target.value)} style={{ minWidth: 260 }} />
          <datalist id={`pair-${props.from.name}`}>
            {options.map((o) => <option key={o.name} value={o.name} />)}
          </datalist>
          <button
            className="btn"
            disabled={!pick || !options.some((o) => o.name === pick) || pick === mine?.to.name}
            onClick={async () => {
              await props.onSave({ kind: props.from.kind, from: { slicer: props.from.slicer, name: props.from.name }, to: { slicer: to, printer, name: pick } });
              setSaved(true);
            }}
          >
            Use this match
          </button>
          {saved && <span className="small muted">Saved in the library.</span>}
        </div>
      )}
    </div>
  );
}

/** What SpoolBook knows about a filament, in the shape a slicer preset needs. */
export function factsFor(r: ResolvedReagent, stash: StashFilament | undefined, spools: SpoolRecord[]): FilamentFacts {
  const g = r.reagent;
  const withHex = spools.find((s) => !s.emptied && s.hex) ?? spools.find((s) => s.hex);
  const ownHex = stash?.colors.find((c) => c.hex)?.hex;
  const priced = spools.find((s) => s.price && s.weight_g);
  const costPerKg = priced ? (priced.price! / priced.weight_g!) * 1000 : stash?.price ?? null;
  const b = g.bed_temp;
  return {
    brand: g.brand,
    name: g.name,
    material: g.material ?? g.family,
    diameter: g.diameter,
    density: g.density,
    nozzle: g.nozzle_temp?.recommended ?? (g.nozzle_temp?.min && g.nozzle_temp?.max ? Math.round((g.nozzle_temp.min + g.nozzle_temp.max) / 2) : null),
    nozzle_first_layer: g.nozzle_temp?.first_layer,
    nozzle_min: g.nozzle_temp?.min,
    nozzle_max: g.nozzle_temp?.max,
    bed_textured: b?.textured_pei,
    bed_smooth: b?.smooth_pei,
    bed_cool: b?.cool_plate,
    bed_engineering: b?.engineering,
    bed_supertack: b?.supertack,
    bed: b?.default ?? (b?.range ? Math.round((b.range[0] + b.range[1]) / 2) : null),
    max_volumetric_speed: g.max_volumetric_speed,
    flow_ratio: g.flow_ratio,
    fan_min: g.fan?.min,
    fan_max: g.fan?.max,
    cost_per_kg: costPerKg,
    color: withHex?.hex ?? ownHex ?? null,
    from_slicer: PRINT_FIELDS.some((k) => g[k] != null) && PRINT_FIELDS.every((k) => g[k] == null || r.field_layers[k] === "core"),
  };
}
const PRINT_FIELDS = ["nozzle_temp", "bed_temp", "max_volumetric_speed", "flow_ratio", "fan"] as const;

const HOW: Record<FilamentPresetRow["how"], string> = { brand: "Brand's own preset", generic: "Generic for its type", type: "Same type", related: "A close material, adjusted", material: "Built from the material's typical settings", picked: "Your pick", none: "Nothing to build on" };
const STATE: Record<FilamentPresetRow["state"], { label: string; cls: string }> = {
  new: { label: "Not cast yet", cls: "" },
  current: { label: "Up to date", cls: "here" },
  outdated: { label: "SpoolBook knows more now", cls: "warn" },
  edited: { label: "Changed in the slicer", cls: "warn" },
  foreign: { label: "A preset with this name is already there", cls: "warn" },
  none: { label: "Pick a preset to build on", cls: "warn" },
};
const PRINTER_KEY = "spoolbook.castPrinter";
const SLICER_KEY = "spoolbook.castSlicer";

const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const errText = (e: unknown) => String(e).replace(/^Error: /, "");
function lsGet(k: string): string { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } }
function lsSet(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

/** Short state names for the overview's cells. */
const SHORT: Record<FilamentPresetRow["state"], string> = { new: "Not cast", current: "Up to date", outdated: "Needs update", edited: "Changed in slicer", foreign: "Name taken", none: "No base" };

type Tuned = StoredRecord<PresetSpec>;
type FilamentInput = FilamentIn & { saved?: Tuned };
const COLOR_KEY = "spoolbook.cast.keepColor";
/** Whether casts carry the filament's color (this computer's choice; off by default). */
export function castKeepsColor(): boolean {
  try {
    return localStorage.getItem(COLOR_KEY) === "1";
  } catch {
    return false;
  }
}
function setCastKeepsColor(on: boolean) {
  try {
    if (on) localStorage.setItem(COLOR_KEY, "1");
    else localStorage.removeItem(COLOR_KEY);
  } catch {
    /* not remembered */
  }
}
const strip = ({ saved: _s, ...f }: FilamentInput): FilamentIn => ({ ...f, ...(castKeepsColor() ? { keep_color: true } : {}) });

/**
 * Every preset for a filament on one printer, from its saved records: the
 * main one, then each variant. A variant builds on the main one's changes
 * and base (so editing Main flows through) unless it stands alone.
 */
export function buildInputs(id: string, facts: FilamentFacts, saved: Tuned[], attuned?: Attuned): FilamentInput[] {
  if (!saved.length) return [{ reagent_id: id, facts, variant: "", attuned }];
  const mainRec = saved.find((t) => !t.record.variant)?.record;
  const main: FilamentInput[] = mainRec ? [] : [{ reagent_id: id, facts, variant: "", attuned }];
  return [
    ...main,
    ...saved.map((t) => {
      const own = t.record;
      const follows = !!own.variant && !own.detached && !!mainRec;
      return {
        reagent_id: id,
        facts,
        variant: own.variant ?? "",
        style: own.style ?? "",
        base: own.base ?? (follows ? mainRec?.base ?? null : null),
        overrides: own.values,
        inherited: follows ? mainRec?.values : undefined,
        attuned,
        saved: t,
      };
    }),
  ];
}

/** The slicer, preset folder and printer the filament views work in, shared between them. */
function useSlicerPick(slicers: SlicerInfo[]) {
  const ws = useWorkshop();
  const [slicer, setSlicerRaw] = useState("");
  const [accounts, setAccounts] = useState<SlicerAccount[]>([]);
  const [account, setAccount] = useState("");
  const [printers, setPrinters] = useState<string[]>([]);
  const [printer, setPrinterRaw] = useState("");
  const [bases, setBases] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const ids = slicers.map((s) => s.id).join(",");
  useEffect(() => {
    if (!slicers.length) return;
    if (!slicers.some((s) => s.id === slicer)) setSlicerRaw(slicers.find((s) => s.id === lsGet(SLICER_KEY))?.id ?? slicers[0].id);
  }, [ids]);
  /** The printer preset in this slicer for one of your printers: the first naming its model, 0.4 nozzle first. */
  const guess = (c: { brand: string; model: string }, names = printers) => guessPrinter(names, c);
  useEffect(() => {
    if (!slicer) return;
    setError(null);
    setAccounts([]);
    setAccount("");
    setPrinters([]);
    setPrinterRaw("");
    api.slicerAccounts(slicer).then((a) => { setAccounts(a); setAccount(a[0]?.folder ?? ""); }).catch((e) => setError(errText(e)));
    api.slicerStandards(slicer, "machine").then((st) => {
      const names = st.presets.map((p) => p.name);
      setPrinters(names);
      const saved = lsGet(`${PRINTER_KEY}.${slicer}`);
      setPrinterRaw(names.find((n) => n === saved) ?? ws.companions.map((c) => guess(c.record, names)).find(Boolean) ?? names[0] ?? "");
    }).catch((e) => setError(errText(e)));
  }, [slicer]);
  useEffect(() => {
    if (slicer && account) api.slicerBases(slicer, "filament", account).then((b) => setBases(b.filter((x) => x.concrete).map((x) => x.name))).catch(() => setBases([]));
  }, [slicer, account]);
  const setSlicer = (id: string) => { setSlicerRaw(id); lsSet(SLICER_KEY, id); };
  const setPrinter = (p: string) => { setPrinterRaw(p); lsSet(`${PRINTER_KEY}.${slicer}`, p); };
  /** Printer presets for the printers you have, one each. */
  const yours = [...new Set(ws.companions.map((c) => guess(c.record)).filter(Boolean))];
  return { slicer, setSlicer, accounts, account, setAccount, printers, printer, setPrinter, bases, guess, yours, error };
}
type Pick = ReturnType<typeof useSlicerPick>;

/** Your filaments, and the tuned presets saved for them in the library. */
function useFilaments() {
  const ws = useWorkshop();
  const attunements = useAttunements();
  const catalogById = useMemo(() => new Map((ws.catalog?.printers ?? []).map((p) => [p.id, p])), [ws.catalog]);
  const [prefs, setPrefs] = useState<StoredRecord<PresetSettings> | null>(null);
  const [tuned, setTuned] = useState<Tuned[]>([]);
  const loadTuned = () => api.listRecords<PresetSpec>("preset").then((r) => setTuned(r.records.filter((x) => !!x.record.reagent_id))).catch(() => {});
  useEffect(() => {
    api.listRecords<PresetSettings>("setting").then((r) => setPrefs(r.records.find((x) => x.record.id === "presets") ?? null)).catch(() => {});
    loadTuned();
  }, []);
  const scope = prefs?.record.cast_scope ?? "in_stock";
  const picked = new Set(prefs?.record.picked ?? []);
  const owned = ws.stash.map((s) => ({ stash: s.record, r: ws.reagentById.get(s.record.reagent_id) })).filter((x): x is { stash: StashFilament; r: ResolvedReagent } => !!x.r);
  const spoolsOf = (id: string) => ws.spools.map((s) => s.record).filter((s) => s.reagent_id === id);
  const included = owned.filter(({ stash, r }) => {
    const sp = spoolsOf(r.id);
    if (scope === "loaded") return sp.some((s) => !s.emptied && s.location?.companion);
    if (scope === "picked") return picked.has(r.id);
    return ws.colorsOnly ? stash.colors.length > 0 : sp.some((s) => !s.emptied) || stash.colors.some((c) => (c.spools ?? 0) > 0);
  });
  // Filaments you don't own but made a preset for (from the catalog) show too.
  const ownedIds = new Set(owned.map((o) => o.r.id));
  for (const id of new Set(tuned.map((t) => t.record.reagent_id).filter((x): x is string => !!x && !ownedIds.has(x)))) {
    const r = ws.reagentById.get(id);
    if (r) included.push({ stash: { reagent_id: id, colors: [] } as unknown as StashFilament, r });
  }
  const nameOf = (id: string) => { const g = ws.reagentById.get(id)?.reagent; return g ? (g.name.toLowerCase().startsWith(g.brand.toLowerCase()) ? g.name : `${g.brand} ${g.name}`) : id; };
  const materialOf = (id: string) => ws.reagentById.get(id)?.reagent.material ?? "";
  /** Saved presets for a filament on a printer: the main one first. */
  const savedFor = (id: string, slicer: string, printer: string) => tuned.filter((t) => t.record.reagent_id === id && t.record.slicer === slicer && t.record.printer === printer).sort((a, b) => (a.record.variant ?? "").localeCompare(b.record.variant ?? ""));
  const factsOf = (id: string) => {
    const o = owned.find((x) => x.r.id === id);
    const r = o?.r ?? ws.reagentById.get(id);
    return r ? factsFor(r, o?.stash, spoolsOf(id)) : null;
  };
  /** Every preset for a filament on a printer: the main one, or each saved variant. */
  const inputsFor = (id: string, slicer: string, printer: string): FilamentInput[] => {
    const facts = factsOf(id);
    return facts ? buildInputs(id, facts, savedFor(id, slicer, printer), attunedFor(attunements, id, printer, ws.companions.map((c) => c.record), catalogById)) : [];
  };
  /** The one used when a project is converted: the starred one, else the main one. */
  const defaultInput = (id: string, slicer: string, printer: string) => {
    const all = inputsFor(id, slicer, printer);
    return all.find((i) => i.saved?.record.default) ?? all.find((i) => !i.variant) ?? all[0];
  };
  const savePrefs = async (patch: Partial<PresetSettings>) => {
    const rec: PresetSettings = { id: "presets", ...(prefs?.record ?? {}), ...patch };
    const r = await api.saveRecord("setting", rec, prefs?.path, prefs?.version);
    setPrefs({ path: r.path, version: r.version, record: rec });
  };
  /** Saves your choices for a filament on a printer (creating the record the first time). */
  const saveTuned = async (reagentId: string, slicer: string, printer: string, variant: string, patch: Partial<PresetSpec>, existing?: Tuned) => {
    const others = savedFor(reagentId, slicer, printer);
    const base: PresetSpec = existing?.record ?? {
      id: slug(`${reagentId} ${slicer} ${printer} ${variant}`).slice(0, 120).replace(/-+$/, ""),
      kind: "filament",
      name: `${nameOf(reagentId)}${variant ? ` · ${variant}` : ""} @${printer}`,
      reagent_id: reagentId,
      slicer,
      printer,
      variant,
      default: !others.some((o) => o.record.default),
      base: null,
      values: {},
      history: [],
    };
    const note = patch.values ? "Settings changed" : patch.base !== undefined ? "Base changed" : patch.default ? "Made the default" : "Saved";
    const rec: PresetSpec = { ...base, ...patch, history: [...(base.history ?? []), { at: new Date().toISOString(), note }] };
    await api.saveRecord("preset", rec, existing?.path, existing?.version);
    await loadTuned();
  };
  const makeDefault = async (reagentId: string, slicer: string, printer: string, variant: string) => {
    const saved = savedFor(reagentId, slicer, printer);
    for (const t of saved) {
      const want = (t.record.variant ?? "") === variant;
      if (!!t.record.default !== want) await api.saveRecord("preset", { ...t.record, default: want } as PresetSpec, t.path, t.version);
    }
    if (!saved.some((t) => (t.record.variant ?? "") === variant)) await saveTuned(reagentId, slicer, printer, variant, { default: true });
    await loadTuned();
  };
  return { tuned, loadTuned, scope, picked, owned, included, nameOf, materialOf, savedFor, inputsFor, defaultInput, savePrefs, saveTuned, makeDefault };
}
type Fil = ReturnType<typeof useFilaments>;

/** Slicer (and preset folder) pickers. */
function SlicerPicker(props: { pick: Pick; slicers: SlicerInfo[]; printer?: boolean }) {
  const { pick } = props;
  return (
    <div className="cast-grid" style={{ marginBottom: 10 }}>
      <label>
        Slicer
        <select value={pick.slicer} onChange={(e) => pick.setSlicer(e.target.value)}>
          {props.slicers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
      {props.printer && (
        <label>
          Printer
          <select value={pick.printer} onChange={(e) => pick.setPrinter(e.target.value)}>
            {pick.yours.length > 0 && <optgroup label="Your printers">{pick.yours.map((p) => <option key={p} value={p}>{p}</option>)}</optgroup>}
            <optgroup label="All printers in this slicer">{pick.printers.map((p) => <option key={p} value={p}>{p}</option>)}</optgroup>
          </select>
        </label>
      )}
      {pick.accounts.length > 1 && (
        <label>
          Preset folder
          <select value={pick.account} onChange={(e) => pick.setAccount(e.target.value)}>
            {pick.accounts.map((a) => <option key={a.folder} value={a.folder}>{accountLabel(a, a.folder)}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}

/** Which filaments get presets: in stock, loaded, or picked. */
function ScopeSwitch(props: { fil: Fil }) {
  const { fil } = props;
  return (
    <>
      <div className="seg" style={{ marginBottom: 6, display: "flex", width: "fit-content" }}>
        {([["in_stock", "Filaments in stock"], ["loaded", "Only what's loaded"], ["picked", "Ones I pick"]] as const).map(([id, label]) => (
          <button key={id} className={fil.scope === id ? "on" : ""} onClick={() => fil.savePrefs({ cast_scope: id })}>{label}</button>
        ))}
      </div>
      {fil.scope === "picked" && (
        <details style={{ marginBottom: 10 }}>
          <summary className="small">Choose filaments ({fil.picked.size} picked)</summary>
          <div className="pick-list">
            {fil.owned.map(({ r }) => (
              <label key={r.id} className="check small">
                <input type="checkbox" checked={fil.picked.has(r.id)} onChange={(e) => { const next = new Set(fil.picked); if (e.target.checked) next.add(r.id); else next.delete(r.id); fil.savePrefs({ picked: [...next] }); }} />
                <span>{fil.nameOf(r.id)}</span>
              </label>
            ))}
          </div>
        </details>
      )}
    </>
  );
}



/** Cast to a slicer: every filament's presets for one printer, and one button to cast what's new or out of date. */
function CastView(props: { pick: Pick; fil: Fil; slicers: SlicerInfo[]; search: string; onOpen: (t: Omit<BenchTarget, "from">) => void }) {
  const { pick, fil } = props;
  const [rows, setRows] = useState<FilamentPresetRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const input = fil.included.flatMap(({ r }) => fil.inputsFor(r.id, pick.slicer, pick.printer));
  const send = input.map(strip);
  const inputKey = JSON.stringify(send);
  const refresh = () => {
    if (!pick.slicer || !pick.account || !pick.printer) return;
    api.filamentPresets(pick.slicer, pick.account, pick.printer, send).then(setRows).catch((e) => setError(errText(e)));
  };
  useEffect(() => {
    setRows(null);
    refresh();
  }, [pick.slicer, pick.account, pick.printer, inputKey]);
  const key = (r: { reagent_id: string; variant?: string }) => `${r.reagent_id}|${r.variant ?? ""}`;
  const shown = rows?.filter((r) => matchesAll(props.search, fil.nameOf(r.reagent_id), fil.materialOf(r.reagent_id), r.variant, styleLabel(r.style || "balanced"), SHORT[r.state], STATE[r.state].label, r.base)) ?? null;
  const todo = rows?.filter((r) => r.state === "new" || r.state === "outdated").length ?? 0;
  const edited = rows?.filter((r) => r.state === "edited").length ?? 0;
  return (
    <>
      <div className="small muted" style={{ marginBottom: 8 }}>
        Puts a preset for each of your filaments into the slicer, named <b>SB · …</b> so they're easy to spot. Presets changed in the slicer, and ones SpoolBook didn't make, are left alone. A backup of the slicer's filament presets is kept first.
      </div>
      <SlicerPicker pick={pick} slicers={props.slicers} printer />
      <ScopeSwitch fil={fil} />
      {(error || pick.error) && <div className="notice error">{error ?? pick.error}</div>}
      {notice && <div className="notice">{notice}</div>}
      {rows === null && pick.printer && <div className="small muted">Matching your filaments…</div>}
      {shown && !shown.length && <div className="small muted">{rows?.length ? "Nothing matches the search." : "No filaments to make presets for yet."}</div>}
      {shown?.map((r) => {
        const saved = input.find((i) => key(i) === key(r))?.saved;
        const isDefault = saved ? !!saved.record.default : !fil.savedFor(r.reagent_id, pick.slicer, pick.printer).some((v) => v.record.default);
        return (
          <div key={key(r)} className="preset-row">
            <div className="flow-card-text">
              <b>
                {fil.nameOf(r.reagent_id)}
                {r.variant && <span className="muted"> · {r.variant}</span>}
                {isDefault && <span className="tag here" style={{ marginLeft: 6 }}>★ Default</span>}
              </b>
              <span className="small muted"><code>{r.name}</code></span>
              <LayerLine row={r} />
            </div>
            <div className="actions">
              <span className={`tag ${STATE[r.state].cls}`}>{STATE[r.state].label}</span>
              <button className="btn" onClick={() => props.onOpen({ reagentId: r.reagent_id, printer: pick.printer, variant: r.variant })}>Open</button>
            </div>
          </div>
        );
      })}
      {rows && rows.length > 0 && (
        <div className="actions" style={{ marginTop: 12 }}>
          <button
            className="btn primary"
            disabled={busy || !todo}
            onClick={async () => {
              setBusy(true);
              setError(null);
              setNotice(null);
              try {
                const r = await api.filamentPresetsCast(pick.slicer, pick.account, pick.printer, send);
                const sl = props.slicers.find((s) => s.id === pick.slicer)?.name;
                setNotice(`Cast ${r.cast} ${r.cast === 1 ? "preset" : "presets"} into ${sl}.${r.skipped.length ? ` Left alone: ${r.skipped.length}.` : ""}${r.running ? ` Restart ${sl} to see them.` : ""}`);
                refresh();
              } catch (e) {
                setError(errText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {todo ? `Cast ${todo} ${todo === 1 ? "preset" : "presets"}` : "All up to date"}
          </button>
          {edited > 0 && (
            <button
              className="btn"
              disabled={busy}
              title="Their current files are backed up first"
              onClick={async () => {
                setBusy(true);
                setError(null);
                setNotice(null);
                try {
                  const r = await api.filamentPresetsCast(pick.slicer, pick.account, pick.printer, send, true);
                  const sl = props.slicers.find((s) => s.id === pick.slicer)?.name;
                  setNotice(`Cast ${r.cast} ${r.cast === 1 ? "preset" : "presets"} into ${sl}, replacing ${edited} changed there (backed up first).${r.running ? ` Restart ${sl} to see them.` : ""}`);
                  refresh();
                } catch (e) {
                  setError(errText(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Also replace {edited} changed in the slicer
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** A preset changed in the slicer since SpoolBook cast it: what differs, and which side to keep. */
function SlicerConflict(props: { slicerName: string; changes: SlicerChange[]; busy: boolean; onOverwrite: () => void; onTakeTheirs: () => void }) {
  const show = (v: unknown) => (v === undefined || v === null ? "—" : Array.isArray(v) ? v.map(String).join(", ") : String(v));
  const theirs = props.changes.some((c) => c.before !== undefined && c.before !== null);
  return (
    <div className="notice" style={{ marginBottom: 8 }}>
      <div className="small">This preset was changed in {props.slicerName} after SpoolBook put it there.</div>
      {props.changes.length > 0 && (
        <table className="small" style={{ margin: "6px 0", width: "100%" }}>
          <thead><tr><th style={{ textAlign: "left" }}>Setting</th><th style={{ textAlign: "left" }}>{props.slicerName}</th><th style={{ textAlign: "left" }}>SpoolBook</th></tr></thead>
          <tbody>
            {props.changes.slice(0, 12).map((c) => (
              <tr key={c.key}><td><code>{c.key}</code></td><td>{show(c.before)}</td><td>{show(c.after)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {props.changes.length > 12 && <div className="small muted">…and {props.changes.length - 12} more.</div>}
      <div className="actions" style={{ marginTop: 6, flexWrap: "wrap" }}>
        <button className="btn primary" disabled={props.busy} onClick={props.onOverwrite} title={`${props.slicerName}'s copy is backed up first`}>Use SpoolBook's</button>
        {theirs && <button className="btn" disabled={props.busy} onClick={props.onTakeTheirs}>Keep {props.slicerName}'s</button>}
      </div>
    </div>
  );
}

/** "Built on X (how) + brand preset + library data + style + your changes", in one line. */
function LayerLine(props: { row: FilamentPresetRow }) {
  const r = props.row;
  const mine = Object.values(r.sources).filter((s) => s === "yours").length;
  return (
    <span className="small">
      {r.base ? <>Built on {r.base} <span className={`tag ${r.how === "brand" || r.how === "picked" ? "here" : ""}`}>{HOW[r.how]}</span></> : <span className="muted">{HOW.none}</span>}
      {r.donor && <> + <span className="tag here">Brand preset from {r.donor.slicer_name}</span></>}
      {" "}+ library data
      {r.style && r.style !== "balanced" ? <> + <span className="tag">{styleLabel(r.style)} style</span></> : null}
      {mine ? <> + <b>{mine} of your changes</b></> : null}
    </span>
  );
}

/**
 * The workbench: one filament on one printer. Its variants on the left with
 * the layers it's built from, the editor in the middle, and the default,
 * cast and history on the right.
 */
function Workbench(props: { target: BenchTarget; pick: Pick; fil: Fil; slicers: SlicerInfo[]; onBack: () => void }) {
  const { pick, fil, target } = props;
  const { reagentId, printer } = target;
  const [variant, setVariant] = useState(target.variant);
  const [dupName, setDupName] = useState("");
  const [dupFollow, setDupFollow] = useState(true);
  const [row, setRow] = useState<FilamentPresetRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const inputs = fil.inputsFor(reagentId, pick.slicer, printer);
  const inp = inputs.find((i) => (i.variant ?? "") === variant) ?? inputs[0];
  const saved = inp?.saved;
  const variants = fil.savedFor(reagentId, pick.slicer, printer);
  const isDefault = saved ? !!saved.record.default : !variants.some((v) => v.record.default);
  const mainSaved = variants.find((v) => !v.record.variant);
  const mainVals = mainSaved?.record.values ?? {};
  const mainBase = mainSaved?.record.base ?? null;
  const inputKey = inp ? JSON.stringify(strip(inp)) : "";
  const act = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await f(); } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  };
  /** Copies this preset under a new name: following Main, or standing alone with everything it has now. */
  const duplicate = () => act(async () => {
    if (!inp) return;
    const name = dupName.trim();
    const own = inp.overrides ?? {};
    const follow = dupFollow && !!mainSaved;
    await fil.saveTuned(reagentId, pick.slicer, printer, name, {
      values: follow ? (variant ? own : {}) : { ...(inp.inherited ?? {}), ...own },
      base: follow ? (variant ? saved?.record.base ?? null : null) : inp.base ?? null,
      style: inp.style ?? "",
      detached: !follow,
      default: false,
    });
    setDupName("");
    setVariant(name);
  });
  /** Turns following Main on or off for this variant, keeping what it has now. */
  const setFollow = (follow: boolean) => act(async () => {
    if (!saved || !inp) return;
    const patch: Partial<PresetSpec> = follow ? { detached: false } : { detached: true, values: { ...(inp.inherited ?? {}), ...(inp.overrides ?? {}) }, base: inp.base ?? null };
    await fil.saveTuned(reagentId, pick.slicer, printer, variant, patch, saved);
  });
  const refresh = () => {
    if (!inp || !pick.account) return;
    api.filamentPresets(pick.slicer, pick.account, printer, [strip(inp)]).then((r) => setRow(r[0] ?? null)).catch((e) => setError(errText(e)));
  };
  useEffect(refresh, [pick.account, inputKey]);
  if (!inp) return <div className="small muted">This filament isn't in your library any more.</div>;
  const count = (src: string) => (row ? Object.values(row.sources).filter((s) => s === src).length : 0);
  const sl = props.slicers.find((s) => s.id === pick.slicer)?.name ?? pick.slicer;
  const layers: { label: string; detail: string; n?: number; on: boolean }[] = row ? [
    { label: "Slicer base", detail: row.base ? `${row.base} (${HOW[row.how].toLowerCase()})` : HOW.none, on: !!row.base },
    { label: "Brand preset", detail: row.donor ? `${row.donor.preset}, from ${row.donor.slicer_name}` : row.how === "brand" ? "The base is the brand's own" : "None found", n: count("brand"), on: !!row.donor || row.how === "brand" },
    { label: "Library data", detail: "Temperatures, max flow, density, price, color", n: count("library"), on: count("library") > 0 },
    { label: "Style", detail: styleLabel(row.style || "balanced"), n: count("style"), on: count("style") > 0 },
    { label: "Calibration", detail: count("attuned") ? "Measured with Attune" : "None yet. Attune this filament to add it", n: count("attuned"), on: count("attuned") > 0 },
    ...(inp.inherited ? [{ label: "Main's changes", detail: "This variant builds on Main", n: count("main"), on: count("main") > 0 }] : []),
    { label: "Your changes", detail: count("yours") ? "Set by you" : "None yet", n: count("yours"), on: count("yours") > 0 },
  ] : [];
  return (
    <div className="bench">
      <div className="bench-head">
        <button className="btn" onClick={props.onBack}>← Back</button>
        <div>
          <h2 style={{ margin: 0 }}>{fil.nameOf(reagentId)}{variant && <span className="muted"> · {variant}</span>}</h2>
          <div className="small muted">on {printer} in {sl}{row && <> · <code>{row.name}</code></>}</div>
        </div>
      </div>
      {error && <div className="notice error">{error}</div>}
      {notice && <div className="notice">{notice}</div>}
      <div className="bench-grid">
        <aside>
          <h3>Presets for this printer</h3>
          <div className="bench-variants">
            {inputs.map((i) => {
              const def = i.saved ? !!i.saved.record.default : !variants.some((v) => v.record.default);
              return (
                <button key={i.variant ?? ""} className={(i.variant ?? "") === variant ? "on" : ""} onClick={() => setVariant(i.variant ?? "")}>
                  {def && "★ "}{i.variant || "Main"}
                  {i.variant && i.saved && <span className="small muted"> {i.inherited ? "· follows Main" : "· stands alone"}</span>}
                  {i.style && i.style !== "balanced" && i.variant !== styleLabel(i.style) && <span className="small muted"> {styleLabel(i.style)}</span>}
                </button>
              );
            })}
          </div>
          <details className="bench-layers">
            <summary><b>How this was built</b></summary>
            <ol className="layer-stack">
              {layers.map((l) => (
                <li key={l.label} className={l.on ? "on" : ""}>
                  <b>{l.label}</b>{l.n ? <span className="tag">{l.n}</span> : null}
                  <div className="small muted">{l.detail}</div>
                </li>
              ))}
            </ol>
            <div className="small muted">Later layers win. Each setting in the editor shows which layer it came from.</div>
          </details>
        </aside>
        <main>
          <PresetEditor
            key={variant}
            slicer={pick.slicer}
            account={pick.account}
            printer={printer}
            filament={inp}
            bases={pick.bases}
            variants={variants.map((v) => v.record.variant ?? "")}
            initialStyle={!saved && !variant ? target.style : undefined}
            onClose={props.onBack}
            onSave={async (patch, asVariant) => {
              if (asVariant !== undefined) {
                // A new variant builds on Main: keep only what differs from it.
                const vals = patch.values ?? {};
                const own = variant ? vals : Object.fromEntries(Object.entries(vals).filter(([k, v]) => JSON.stringify(mainVals[k]) !== JSON.stringify(v)));
                const detached = !!variant && !!saved?.record.detached;
                await fil.saveTuned(reagentId, pick.slicer, printer, asVariant, { ...patch, values: own, base: !detached && patch.base === mainBase ? null : patch.base, detached, default: false });
                setVariant(asVariant);
              } else {
                // Unchanged base on a variant that follows Main: keep following Main's.
                const base = inp.inherited && patch.base === mainBase ? saved?.record.base ?? null : patch.base;
                await fil.saveTuned(reagentId, pick.slicer, printer, variant, { ...patch, base }, saved);
              }
              setNotice("Saved in the library. Cast it to update the slicer.");
            }}
            onDelete={saved && variant ? async () => { await api.deleteRecord(saved.path, saved.version); setVariant(""); await fil.loadTuned(); } : undefined}
          />
        </main>
        <aside>
          <h3>This preset</h3>
          <div style={{ marginBottom: 8 }}>
            {isDefault ? <span className="tag here">★ Default for this printer</span> : <button className="btn" disabled={busy} onClick={async () => { setBusy(true); try { await fil.makeDefault(reagentId, pick.slicer, printer, variant); } catch (e) { setError(errText(e)); } finally { setBusy(false); } }}>Make default</button>}
            <div className="small muted" style={{ marginTop: 4 }}>The default is what a project uses for this filament on this printer.</div>
          </div>
          {row && <div style={{ marginBottom: 8 }}><span className={`tag ${STATE[row.state].cls}`}>{STATE[row.state].label}</span></div>}
          {row?.state === "edited" && (
            <SlicerConflict
              slicerName={sl}
              changes={row.slicer_changes ?? []}
              busy={busy}
              onOverwrite={() => act(async () => {
                const r = await api.filamentPresetsCast(pick.slicer, pick.account, printer, [strip(inp)], true);
                setNotice(r.cast ? `Replaced ${sl}'s copy with SpoolBook's. The old one is in the backup${r.backup ? ` (${r.backup})` : ""}.${r.running ? ` Restart ${sl} to see it.` : ""}` : "Nothing to cast.");
                refresh();
              })}
              onTakeTheirs={() => act(async () => {
                const theirs = Object.fromEntries((row.slicer_changes ?? []).filter((c) => c.before !== undefined && c.before !== null).map((c) => [c.key, c.before]));
                await fil.saveTuned(reagentId, pick.slicer, printer, variant, { values: { ...(inp.overrides ?? {}), ...theirs } }, saved);
                // Cast it back so SpoolBook and the slicer agree again (same values, now SpoolBook's).
                await api.filamentPresetsCast(pick.slicer, pick.account, printer, [strip({ ...inp, overrides: { ...(inp.overrides ?? {}), ...theirs } })], true);
                setNotice(`Kept ${sl}'s values and saved them in SpoolBook.`);
                refresh();
              })}
            />
          )}
          <button
            className="btn primary"
            disabled={busy || !row || !(row.state === "new" || row.state === "outdated")}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const r = await api.filamentPresetsCast(pick.slicer, pick.account, printer, [strip(inp)]);
                setNotice(r.cast ? `Cast into ${sl}.${r.running ? ` Restart ${sl} to see it.` : ""}` : "Nothing to cast.");
                refresh();
              } catch (e) {
                setError(errText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Cast to {sl}
          </button>
          <IncludeColor onChange={refresh} />
          {variant && saved && mainSaved && (
            <label className="check small" style={{ marginTop: 10, display: "flex" }} title="When on, this variant is Main plus its own changes, so edits to Main flow through.">
              <input type="checkbox" checked={!saved.record.detached} disabled={busy} onChange={(e) => setFollow(e.target.checked)} />
              <span>Build on Main's changes</span>
            </label>
          )}
          <h3 style={{ marginTop: 14 }}>Duplicate</h3>
          <input value={dupName} onChange={(e) => setDupName(e.target.value)} placeholder="New name, e.g. Ironing" style={{ width: "100%", marginBottom: 4 }} />
          {mainSaved && (
            <label className="check small">
              <input type="checkbox" checked={dupFollow} onChange={(e) => setDupFollow(e.target.checked)} />
              <span>Keep building on Main</span>
            </label>
          )}
          <button className="btn" style={{ marginTop: 4 }} disabled={busy || !dupName.trim() || inputs.some((i) => (i.variant ?? "") === dupName.trim())} onClick={duplicate}>Duplicate</button>
          <div className="small muted" style={{ marginTop: 4 }}>Then pick a different base or style for the copy.</div>
          {!!saved?.record.history?.length && (
            <>
              <h3>History</h3>
              <ul className="small bench-history">
                {[...saved.record.history].reverse().slice(0, 8).map((h, i) => <li key={i}>{showWhen(h.at)}: {h.note}</li>)}
              </ul>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

/** My presets: everything saved in the library, searchable, grouped by filament or printer. */
function MineView(props: { fil: Fil; specs: StoredRecord<PresetSpec>[]; slicers: SlicerInfo[]; castable: SlicerInfo[]; search: string; busy: boolean; run: (f: () => Promise<string | void>) => Promise<void>; onOpen: (t: Omit<BenchTarget, "from">, slicer?: string) => void }) {
  const { fil } = props;
  const [group, setGroup] = useState<"filament" | "printer">("filament");
  const [open, setOpen] = useState<string | null>(null);
  const [casting, setCasting] = useState<StoredRecord<PresetSpec> | null>(null);
  const slicerName = (id?: string) => props.slicers.find((s) => s.id === id)?.name ?? id ?? "";
  const tuned = fil.tuned.filter((t) => {
    const r = t.record;
    return matchesAll(props.search, fil.nameOf(r.reagent_id ?? ""), fil.materialOf(r.reagent_id ?? ""), r.variant || "main", styleLabel(r.style || "balanced"), r.printer, slicerName(r.slicer), r.default ? "default" : "");
  });
  const groups = new Map<string, Tuned[]>();
  for (const t of tuned) {
    const k = group === "filament" ? fil.nameOf(t.record.reagent_id ?? "") : `${t.record.printer} · ${slicerName(t.record.slicer)}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const pulled = props.specs.filter((s) => matchesAll(props.search, s.record.name, KIND_LABEL[s.record.kind], s.record.base, slicerName(s.record.source?.slicer)));
  return (
    <>
      <div className="small muted" style={{ marginBottom: 10 }}>Everything SpoolBook keeps in the library: your tuned filament presets, and presets pulled from your slicers.</div>
      <h2 style={{ display: "flex", alignItems: "center", gap: 10 }}>
        Tuned for your filaments
        <span className="seg" style={{ fontWeight: 400 }}>
          <button className={group === "filament" ? "on" : ""} onClick={() => setGroup("filament")}>By filament</button>
          <button className={group === "printer" ? "on" : ""} onClick={() => setGroup("printer")}>By printer</button>
        </span>
      </h2>
      {!tuned.length && <div className="small muted">{fil.tuned.length ? "Nothing matches the search." : "None yet. Use Tune a filament to make one."}</div>}
      {[...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([g, list]) => (
        <div key={g} className="preset-group">
          <h3>{g}</h3>
          {list.map((t) => {
            const r = t.record;
            const n = Object.keys(r.values ?? {}).length;
            return (
              <div key={t.path} className="preset-row">
                <div className="flow-card-text">
                  <b>
                    {group === "filament" ? r.printer : fil.nameOf(r.reagent_id ?? "")}
                    <span className="muted"> · {r.variant || "Main"}</span>
                    {r.default && <span className="tag here" style={{ marginLeft: 6 }}>★ Default</span>}
                  </b>
                  <span className="small muted">
                    {group === "filament" ? slicerName(r.slicer) : ""}
                    {r.style && r.style !== "balanced" ? ` · ${styleLabel(r.style)} style` : ""}
                    {n ? ` · ${n} of your ${n === 1 ? "change" : "changes"}` : ""}
                    {r.history?.length ? ` · changed ${showWhen(r.history[r.history.length - 1].at)}` : ""}
                  </span>
                </div>
                <div className="actions">
                  <button className="btn" disabled={!props.castable.some((s) => s.id === r.slicer)} title={props.castable.some((s) => s.id === r.slicer) ? "" : "Turn on Cast to slicer for this slicer first"} onClick={() => props.onOpen({ reagentId: r.reagent_id ?? "", printer: r.printer ?? "", variant: r.variant ?? "" }, r.slicer)}>Open</button>
                </div>
              </div>
            );
          })}
        </div>
      ))}

      <h2>Pulled from your slicers</h2>
      {casting && <CastPanel spec={casting} slicers={props.castable} busy={props.busy} onClose={() => setCasting(null)} run={props.run} />}
      {!pulled.length && <div className="small muted">{props.specs.length ? "Nothing matches the search." : "None yet. Pull one from the Slicers tab."}</div>}
      {pulled.map((s) => {
        const r = s.record;
        const n = Object.keys(r.values ?? {}).length;
        return (
          <div key={s.path} className="preset-row">
            <div className="flow-card-text">
              <b>{r.name}</b>
              <span className="small muted">
                {KIND_LABEL[r.kind]}
                {r.base ? ` · built on ${r.base}` : ""}
                {r.source ? ` · from ${slicerName(r.source.slicer)}` : ""}
                {` · ${n} ${n === 1 ? "setting" : "settings"}`}
              </span>
              {open === s.path && <SpecDetails spec={r} slicerName={slicerName} />}
            </div>
            <div className="actions">
              <button className="btn" onClick={() => setOpen(open === s.path ? null : s.path)}>{open === s.path ? "Hide" : "Details"}</button>
              <button className="btn primary" disabled={props.busy || !props.castable.length} title={props.castable.length ? "" : "Turn on Cast to slicer in the Slicers tab"} onClick={() => setCasting(s)}>Cast…</button>
            </div>
          </div>
        );
      })}
    </>
  );
}

/** Settings grouped the way slicers show them. Anything else is under All settings. */
const TABS: { id: string; label: string; keys: [string, string][] }[] = [
  {
    id: "temps",
    label: "Temperatures",
    keys: [
      ["nozzle_temperature", "Nozzle"],
      ["nozzle_temperature_initial_layer", "Nozzle, first layer"],
      ["nozzle_temperature_range_low", "Nozzle range, low"],
      ["nozzle_temperature_range_high", "Nozzle range, high"],
      ["textured_plate_temp", "Textured PEI plate"],
      ["textured_plate_temp_initial_layer", "Textured PEI, first layer"],
      ["hot_plate_temp", "Smooth PEI / high temp plate"],
      ["hot_plate_temp_initial_layer", "Smooth PEI, first layer"],
      ["cool_plate_temp", "Cool plate"],
      ["eng_plate_temp", "Engineering plate"],
      ["supertack_plate_temp", "SuperTack plate"],
      ["chamber_temperature", "Chamber"],
      ["temperature_vitrification", "Softening temperature"],
    ],
  },
  {
    id: "flow",
    label: "Flow",
    keys: [
      ["filament_flow_ratio", "Flow ratio"],
      ["filament_max_volumetric_speed", "Max volumetric speed (mm³/s)"],
      ["pressure_advance", "Pressure advance"],
      ["enable_pressure_advance", "Use pressure advance"],
      ["filament_retraction_length", "Retraction length (nil = printer's)"],
      ["filament_retraction_speed", "Retraction speed (nil = printer's)"],
      ["filament_z_hop", "Z hop (nil = printer's)"],
    ],
  },
  {
    id: "cooling",
    label: "Cooling",
    keys: [
      ["fan_min_speed", "Fan, min %"],
      ["fan_max_speed", "Fan, max %"],
      ["fan_cooling_layer_time", "Full fan below layer time (s)"],
      ["slow_down_layer_time", "Slow down below layer time (s)"],
      ["slow_down_min_speed", "Slowest speed (mm/s)"],
      ["overhang_fan_speed", "Overhang fan %"],
      ["close_fan_the_first_x_layers", "No fan for the first layers"],
      ["additional_cooling_fan_speed", "Aux fan %"],
      ["during_print_exhaust_fan_speed", "Exhaust fan %"],
    ],
  },
  {
    id: "physical",
    label: "Filament",
    keys: [
      ["filament_type", "Type"],
      ["filament_vendor", "Brand"],
      ["filament_diameter", "Diameter (mm)"],
      ["filament_density", "Density (g/cm³)"],
      ["filament_cost", "Cost per kg"],
      ["default_filament_colour", "Color"],
      ["filament_shrink", "Shrinkage (XY %)"],
      ["filament_soluble", "Soluble"],
      ["filament_is_support", "Support material"],
    ],
  },
  {
    id: "gcode",
    label: "G-code",
    keys: [
      ["filament_start_gcode", "Start G-code"],
      ["filament_end_gcode", "End G-code"],
    ],
  },
];

const SOURCE_LABEL: Record<string, string> = { slicer: "Slicer", material: "Material", brand: "Brand preset", library: "Library", style: "Style", attuned: "Calibrated", main: "Main", yours: "Yours" };

/** Tuning styles: starting points for a variant (the same list as the slicers crate's STYLES). */
const STYLES: { id: string; label: string; about: string }[] = [
  { id: "balanced", label: "Balanced", about: "The filament's own settings, unchanged." },
  { id: "quality", label: "High quality", about: "A little cooler and slower to flow, with more time to cool each layer, for cleaner surfaces and overhangs." },
  { id: "fast", label: "Fast", about: "Hotter so it can melt faster, a higher flow limit, and full cooling where the material takes it." },
  { id: "large", label: "Large prints", about: "Shrinkage compensation, less cooling, a warmer bed and a warm chamber for materials that warp, so big parts stay flat and true to size." },
  { id: "strong", label: "Strong", about: "Hotter with less cooling and a gentler flow limit, so layers bond better for functional parts." },
  { id: "draft", label: "Draft", about: "As fast as the filament will reasonably go, for test fits and rough parts." },
];
export const styleLabel = (id: string) => STYLES.find((s) => s.id === id)?.label ?? id;

/** Shows an Orca value as one line: ["245"] -> 245. */
const one = (v: unknown) => (Array.isArray(v) ? v.map(String).join(", ") : v === undefined || v === null ? "" : String(v));

/**
 * The detailed editor for one filament on one printer: tabs like a slicer's,
 * each setting with its value and where it came from. Changing one saves it
 * as yours; Reset goes back to the layer below.
 */
function PresetEditor(props: {
  slicer: string;
  account: string;
  printer: string;
  filament: FilamentIn;
  bases: string[];
  variants: string[];
  /** A tuning style to start from (Tune a filament), before anything is saved. */
  initialStyle?: string;
  onClose: () => void;
  onSave: (patch: Partial<PresetSpec>, asVariant?: string) => Promise<void>;
  onDelete?: () => Promise<void>;
}) {
  const [detail, setDetail] = useState<FilamentPresetDetail | null>(null);
  const [tab, setTab] = useState("temps");
  const [draft, setDraft] = useState<Record<string, unknown>>(() => ({ ...(props.filament.overrides ?? {}) }));
  const [base, setBase] = useState(props.filament.base ?? "");
  const [style, setStyle] = useState(props.initialStyle || props.filament.style || "balanced");
  const [q, setQ] = useState("");
  const [variant, setVariant] = useState(props.initialStyle && props.initialStyle !== "balanced" ? styleLabel(props.initialStyle) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.filamentPresetDetail(props.slicer, props.account, props.printer, { ...props.filament, overrides: {}, base: base || null, style: style === "balanced" ? "" : style })
      .then(setDetail)
      .catch((e) => setError(String(e).replace(/^Error: /, "")));
  }, [base, style]);
  if (!detail) return <div className="preset-editor small muted">{error ?? "Loading the preset…"}</div>;
  const lower = (k: string): { v: unknown; src: string } => {
    if (k in detail.row.values && detail.row.sources[k] !== "yours") return { v: detail.row.values[k], src: detail.row.sources[k] ?? "library" };
    return { v: detail.base_values[k], src: "slicer" };
  };
  const shown = (k: string) => (k in draft ? { v: draft[k], src: "yours" } : lower(k));
  const set = (k: string, text: string) => {
    const below = lower(k).v;
    const val = Array.isArray(below) || below === undefined ? [text] : text;
    setDraft({ ...draft, [k]: val });
  };
  const reset = (k: string) => { const d = { ...draft }; delete d[k]; setDraft(d); };
  const allKeys = [...new Set([...Object.keys(detail.base_values), ...Object.keys(detail.row.values), ...Object.keys(draft)])].filter((k) => !["name", "inherits", "from", "version", "setting_id", "filament_settings_id", "instantiation", "compatible_printers", "filament_id"].includes(k)).sort();
  const tabKeys: [string, string][] = tab === "all" ? allKeys.filter((k) => !q || k.includes(q.toLowerCase())).map((k) => [k, k]) : TABS.find((t) => t.id === tab)!.keys.filter(([k]) => k in detail.base_values || k in detail.row.values || k in draft);
  const changed = JSON.stringify(draft) !== JSON.stringify(props.filament.overrides ?? {}) || base !== (props.filament.base ?? "") || style !== (props.filament.style || "balanced");
  const save = async (asVariant?: string) => {
    setBusy(true);
    setError(null);
    try {
      await props.onSave({ values: draft, base: base || null, style: style === "balanced" ? "" : style }, asVariant);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="preset-editor">
      <div className="cast-grid" style={{ marginBottom: 8 }}>
        <label>
          Built on
          <input list="editor-bases" value={base} placeholder={detail.row.base ? `${detail.row.base} (found by SpoolBook)` : "Choose a preset this slicer has"} onChange={(e) => setBase(e.target.value)} />
          <datalist id="editor-bases">{props.bases.map((b) => <option key={b} value={b} />)}</datalist>
        </label>
        <label>
          Tuning style
          <select value={style} onChange={(e) => { const next = e.target.value; if (!variant.trim() || STYLES.some((s) => s.label === variant.trim())) setVariant(next === "balanced" ? "" : styleLabel(next)); setStyle(next); }}>
            {STYLES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </label>
      </div>
      <div className="small muted" style={{ marginBottom: 8 }}>
        {STYLES.find((s) => s.id === style)?.about} A starting point: change anything below, then calibrate it for this printer.
      </div>
      <div className="settings-tabs" role="tablist" style={{ marginBottom: 6 }}>
        {[...TABS.map((t) => [t.id, t.label]), ["all", "All settings"]].map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>
      {tab === "all" && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search settings…" style={{ marginBottom: 6, width: "100%" }} />}
      <table className="editor-table">
        <tbody>
          {tabKeys.map(([k, label]) => {
            const s = shown(k);
            const long = k.endsWith("gcode");
            return (
              <tr key={k}>
                <td title={k}>{label}</td>
                <td>
                  {long ? (
                    <textarea rows={3} value={one(s.v)} onChange={(e) => set(k, e.target.value)} />
                  ) : (
                    <input value={one(s.v)} onChange={(e) => set(k, e.target.value)} />
                  )}
                </td>
                <td><span className={`tag ${s.src === "yours" ? "here" : ""}`}>{SOURCE_LABEL[s.src] ?? s.src}</span></td>
                <td>{k in draft && <button className="linkish small" onClick={() => reset(k)}>Reset</button>}</td>
              </tr>
            );
          })}
          {!tabKeys.length && <tr><td className="muted small">This slicer's preset has none of these.</td></tr>}
        </tbody>
      </table>
      {error && <div className="notice error">{error}</div>}
      <div className="actions" style={{ marginTop: 8, flexWrap: "wrap" }}>
        <button className="btn primary" disabled={busy || !changed} onClick={() => save()}>Save</button>
        <input value={variant} onChange={(e) => setVariant(e.target.value)} placeholder="Variant name, e.g. Fast" style={{ width: 180 }} />
        <button className="btn" disabled={busy || !variant.trim() || props.variants.includes(variant.trim())} onClick={() => save(variant.trim())}>Save as a variant</button>
        {props.onDelete && <button className="btn" disabled={busy} onClick={props.onDelete}>Delete this variant</button>}
        <button className="btn" onClick={props.onClose}>Close</button>
        <span className="small muted">Saved in the library. Cast again to update the slicer.</span>
      </div>
    </div>
  );
}

/** "Include color" for casts: off by default, so one preset serves every color of a filament line. */
function IncludeColor(props: { onChange?: () => void }) {
  const [on, setOn] = useState(castKeepsColor());
  return (
    <label className="check small" style={{ marginTop: 6, display: "flex" }} title="Projects SpoolBook makes always carry each spool's own color">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => {
          setCastKeepsColor(e.target.checked);
          setOn(e.target.checked);
          props.onChange?.();
        }}
      />
      <span>Include color when casting (for one preset per color)</span>
    </label>
  );
}

// ---- Filaments tab (Presets rebuild, stage 2) ----------------------------------

/** A slicer printer preset for one of your printers, in one slicer. */
interface Target { cid: string; nickname: string; slicer: string; slicerName: string; account: string; printer: string }

const SLICER_SHORT: Record<string, string> = { "bambu-studio": "Bambu", orcaslicer: "Orca", "orca-slicer": "Orca", "anycubic-slicer-next": "ACS", "creality-print": "Creality", "elegoo-slicer": "Elegoo", "snapmaker-orca": "Snapmaker", "qidi-studio": "Qidi", "flashforge-orca": "Flashforge" };
const slicerShort = (s: { id: string; name: string }) => SLICER_SHORT[s.id] ?? s.name.split(/\s+/)[0];

/** For each of your printers, the slicers it uses (preferred first) and that slicer's printer preset for it. */
function useTargets(slicers: SlicerInfo[]): { targets: Target[]; loading: boolean } {
  const ws = useWorkshop();
  const [per, setPer] = useState<Record<string, { account: string; machines: string[] }>>({});
  const [loading, setLoading] = useState(false);
  const ids = slicers.map((s) => s.id).join(",");
  useEffect(() => {
    let live = true;
    setLoading(true);
    Promise.all(slicers.map((s) => Promise.all([api.slicerAccounts(s.id), api.slicerStandards(s.id, "machine")]).then(([a, m]) => [s.id, { account: a[0]?.folder ?? "", machines: m.presets.map((p) => p.name) }] as const).catch(() => null)))
      .then((all) => { if (live) setPer(Object.fromEntries(all.filter((x): x is NonNullable<typeof x> => !!x))); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [ids]);
  const targets: Target[] = [];
  for (const c of ws.companions) {
    for (const s of slicersForPrinter(c.record, slicers)) {
      const d = per[s.id];
      if (!d?.account) continue;
      const printer = guessPrinter(d.machines, c.record);
      if (printer) targets.push({ cid: c.record.id, nickname: c.record.nickname, slicer: s.id, slicerName: s.name, account: d.account, printer });
    }
  }
  return { targets, loading };
}

/** The slicers a printer uses: its preferred one first, none it's marked as unable to print to. */
function slicersForPrinter(c: { slicers?: { preferred?: string; off?: string[] } }, list: SlicerInfo[]): SlicerInfo[] {
  const off = new Set(c.slicers?.off ?? []);
  const ok = list.filter((s) => !off.has(s.id));
  return [...ok.filter((s) => s.id === c.slicers?.preferred), ...ok.filter((s) => s.id !== c.slicers?.preferred)];
}

const HOW_SHORT: Record<FilamentPresetRow["how"], string> = { brand: "slicer's own", generic: "from generic", type: "from generic", related: "from a close material", material: "from typical settings", picked: "your base", none: "no base" };
const MARK: Record<FilamentPresetRow["state"], string> = { current: "✓", new: "○", outdated: "↻", edited: "✎", foreign: "!", none: "–" };

type FilView = "all" | "untuned" | "loaded";
const FILVIEW_KEY = "spoolbook.presets.filView";

/**
 * Your filament presets by line: each line (Anycubic PETG) with its presets
 * underneath (Balanced, then your variants), and for each of your printers
 * the slicers it uses, marked made / in the slicer / needs update.
 * Balanced always exists: the slicer's own brand preset, or one built from a
 * generic with your library's data.
 */
function FilamentsList(props: { fil: Fil; slicers: SlicerInfo[]; search: string; onOpen: (t: Omit<BenchTarget, "from">, slicer?: string) => void; onMake: () => void; onCast: () => void; onAttune: (reagent: string) => void }) {
  const { fil } = props;
  const ws = useWorkshop();
  const attunements = useAttunements();
  const { targets, loading } = useTargets(props.slicers);
  const [view, setViewRaw] = useState<FilView>(() => (["all", "untuned", "loaded"].includes(lsGet(FILVIEW_KEY)) ? (lsGet(FILVIEW_KEY) as FilView) : "all"));
  const setView = (v: FilView) => { setViewRaw(v); lsSet(FILVIEW_KEY, v); };
  const [cells, setCells] = useState<Record<string, FilamentPresetRow>>({});
  const [busy, setBusy] = useState(false);
  const key = (t: Target, reagent: string, variant: string) => `${t.slicer}|${t.printer}|${reagent}|${variant}`;
  const inputsKey = JSON.stringify(targets.map((t) => [t.slicer, t.printer, fil.included.flatMap(({ r }) => fil.inputsFor(r.id, t.slicer, t.printer).map(strip))]));
  useEffect(() => {
    if (!targets.length) return;
    let live = true;
    setBusy(true);
    Promise.all(targets.map((t) => api.filamentPresets(t.slicer, t.account, t.printer, fil.included.flatMap(({ r }) => fil.inputsFor(r.id, t.slicer, t.printer).map(strip))).then((rows) => rows.map((row) => [key(t, row.reagent_id, row.variant), row] as const)).catch(() => [])))
      .then((all) => { if (live) setCells(Object.fromEntries(all.flat())); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [inputsKey]);

  const loadedIds = new Set(ws.spools.map((s) => s.record).filter((s) => !s.emptied && s.location?.companion).map((s) => s.reagent_id));
  const tunedIds = new Set(fil.tuned.map((t) => t.record.reagent_id));
  const lines = fil.included
    .filter(({ r }) => view === "all" || (view === "untuned" ? !tunedIds.has(r.id) : loadedIds.has(r.id)))
    .filter(({ r }) => matchesAll(props.search, fil.nameOf(r.id), fil.materialOf(r.id), ...fil.tuned.filter((t) => t.record.reagent_id === r.id).map((t) => t.record.variant ?? "")))
    .sort((a, b) => fil.nameOf(a.r.id).localeCompare(fil.nameOf(b.r.id)));
  const printers = [...new Map(targets.map((t) => [t.cid, t.nickname])).entries()];
  const counts = { all: fil.included.length, untuned: fil.included.filter(({ r }) => !tunedIds.has(r.id)).length, loaded: fil.included.filter(({ r }) => loadedIds.has(r.id)).length };

  return (
    <>
      <div className="actions" style={{ marginBottom: 10, flexWrap: "wrap" }}>
        <button className="btn primary" onClick={props.onMake}>+ Make a preset</button>
        <button className="btn" onClick={props.onCast}>Cast what needs it…</button>
        <div className="seg" role="tablist" style={{ marginLeft: "auto" }}>
          {([["all", "All"], ["untuned", "Not tuned yet"], ["loaded", "Loaded now"]] as const).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={view === id} className={view === id ? "on" : ""} onClick={() => setView(id)}>{label} ({counts[id]})</button>
          ))}
        </div>
      </div>
      <div className="small muted" style={{ margin: "6px 0 10px" }}>
        Every filament you own has a Balanced preset: the slicer's own when it has one, else one built from a generic with your data. ✓ in the slicer · ○ made, not cast · ↻ needs update · ✎ changed in the slicer · – nothing to build on. Click one to tune it.
      </div>
      {!targets.length && !loading && <div className="notice small">None of your printers has a printer preset in a slicer SpoolBook can read. Check each printer's Slicers card.</div>}
      <div className="fil-lines">
        {lines.map(({ r }) => {
          const variants = ["", ...new Set(fil.tuned.filter((t) => t.record.reagent_id === r.id && t.record.variant).map((t) => t.record.variant!))];
          const color = fil.inputsFor(r.id, targets[0]?.slicer ?? "", targets[0]?.printer ?? "")[0]?.facts.color;
          return (
            <section key={r.id} className="fil-line">
              <div className="fil-line-head">
                <span className="swatch-dot" style={{ background: color ?? "transparent" }} />
                <b>{fil.nameOf(r.id)}</b>
                <span className="small muted">{fil.materialOf(r.id)}</span>
                {loadedIds.has(r.id) && <span className="tag here">loaded</span>}
                <span className="fil-attune">
                  {(() => {
                    const sts = printers.map(([cid, nick]) => ({ nick, st: attuneStatus(attunements, r.id, cid) })).filter((x) => x.st.state !== "none");
                    if (!sts.length) return <button className="fil-attune-chip at-none" title="Not attuned on any printer yet. Click to attune per printer and nozzle." onClick={() => props.onAttune(r.id)}>◎ Attune</button>;
                    return sts.map(({ nick, st }) => (
                      <button key={nick} className={`fil-attune-chip at-${st.state}`} title={`${nick}: ${st.label}. Click to attune per nozzle.`} onClick={() => props.onAttune(r.id)}>
                        ◎ {nick}: {st.label}
                      </button>
                    ));
                  })()}
                </span>
              </div>
              <div className="fil-presets">
                {variants.map((v) => (
                  <div key={v || "main"} className="fil-preset">
                    <span className="fil-preset-name">
                      {v || "Balanced"}
                      {!v && (() => {
                        const how = targets.map((t) => cells[key(t, r.id, "")]?.how).find(Boolean);
                        return how ? <span className="small muted"> · {HOW_SHORT[how]}</span> : null;
                      })()}
                    </span>
                    <span className="fil-preset-printers">
                      {printers.map(([cid, nick]) => (
                        <span key={cid} className="fil-printer">
                          <span className="small muted">{nick}</span>
                          {targets.filter((t) => t.cid === cid).map((t) => {
                            const cell = cells[key(t, r.id, v)];
                            const has = !v || fil.savedFor(r.id, t.slicer, t.printer).some((x) => (x.record.variant ?? "") === v);
                            return (
                              <button
                                key={t.slicer}
                                className={`fil-chip ${cell ? `st-${cell.state}` : has ? "" : "missing"}`}
                                title={`${t.slicerName}, ${t.printer}${cell ? `\n${cell.name}\n${STATE[cell.state].label}` : has ? "" : "\nNot made for this slicer"}`}
                                onClick={() => props.onOpen({ reagentId: r.id, printer: t.printer, variant: v }, t.slicer)}
                              >
                                {slicerShort({ id: t.slicer, name: t.slicerName })} {cell && has ? MARK[cell.state] : has ? (busy ? "…" : "?") : "+"}
                              </button>
                            );
                          })}
                        </span>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
      {!lines.length && <div className="small muted" style={{ marginTop: 8 }}>{fil.included.length ? "Nothing in this view." : "No filaments yet: add some spools, or make a preset for one from the catalog."}</div>}
    </>
  );
}

/**
 * Make a preset, printer first: pick one of your printers, a filament (yours
 * or any in the catalog) and a style, and SpoolBook makes it for every slicer
 * that printer uses (saved in the library, not cast). Then it opens in the
 * workbench in the printer's preferred slicer.
 */
function MakePreset(props: { fil: Fil; slicers: SlicerInfo[]; onOpen: (t: Omit<BenchTarget, "from">, slicer?: string) => void }) {
  const { fil } = props;
  const ws = useWorkshop();
  const { targets } = useTargets(props.slicers);
  const [cid, setCid] = useState(ws.companions[0]?.record.id ?? "");
  const [reagent, setReagent] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [style, setStyle] = useState("balanced");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mine = targets.filter((t) => t.cid === cid);
  const list = fil.owned.filter(({ r }) => matchesAll(q, fil.nameOf(r.id), r.reagent.material, r.reagent.brand));
  const ownedIds = new Set(fil.owned.map((o) => o.r.id));
  const catalog = q.trim().length >= 2 ? [...ws.reagentById.values()].filter((r) => !ownedIds.has(r.id) && matchesAll(q, r.reagent.brand, r.reagent.name, r.reagent.material)).slice(0, 40) : [];
  const variant = style === "balanced" ? "" : styleLabel(style);
  const make = async () => {
    if (!reagent || !mine.length) return;
    setBusy(true);
    setError("");
    try {
      for (const t of mine) {
        const have = fil.savedFor(reagent, t.slicer, t.printer).some((x) => (x.record.variant ?? "") === variant);
        if (!have) await fil.saveTuned(reagent, t.slicer, t.printer, variant, { style });
      }
      props.onOpen({ reagentId: reagent, printer: mine[0].printer, variant }, mine[0].slicer);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="wizard">
      <section>
        <h3><span className="step-no">1</span> Printer</h3>
        <div className="chips">
          {ws.companions.map((c) => <button key={c.record.id} className={`chip ${cid === c.record.id ? "on" : ""}`} onClick={() => setCid(c.record.id)}>{c.record.nickname}</button>)}
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          {mine.length ? `Made for ${mine.map((t) => `${t.slicerName} (${t.printer})`).join(", ")}.` : "No slicer with a printer preset for this printer was found."}
        </div>
      </section>
      <section>
        <h3><span className="step-no">2</span> Filament</h3>
        {reagent ? (
          <div className="small"><b>{fil.nameOf(reagent)}</b> <button className="linkish small" onClick={() => setReagent(null)}>Change</button></div>
        ) : (
          <>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a filament: yours, or any in the catalog…" style={{ width: "100%", marginBottom: 6 }} />
            <div className="pick-list">
              {list.slice(0, 60).map(({ r }) => <button key={r.id} className="pick-item" onClick={() => setReagent(r.id)}>{fil.nameOf(r.id)} <span className="muted small">{r.reagent.material}</span></button>)}
              {catalog.length > 0 && <div className="small muted" style={{ marginTop: 6 }}>From the catalog (not in My filaments)</div>}
              {catalog.map((r) => <button key={r.id} className="pick-item" onClick={() => setReagent(r.id)}>{fil.nameOf(r.id)} <span className="muted small">{r.reagent.material}</span></button>)}
              {!list.length && !catalog.length && <div className="small muted">{q.trim().length < 2 ? "No filaments of yours match. Type two letters or more to search the catalog too." : "Nothing matches, in yours or the catalog."}</div>}
            </div>
          </>
        )}
      </section>
      <section className={reagent ? "" : "dim"}>
        <h3><span className="step-no">3</span> Style</h3>
        <div className="style-cards">
          {STYLES.map((s) => (
            <button key={s.id} className={`style-card ${style === s.id ? "on" : ""}`} onClick={() => setStyle(s.id)}>
              <b>{s.label}</b>
              <span className="small muted">{s.about}</span>
            </button>
          ))}
        </div>
      </section>
      {error && <div className="notice error">{error}</div>}
      <div className="actions" style={{ marginTop: 12 }}>
        <button className="btn primary" disabled={busy || !reagent || !mine.length} onClick={make}>
          {busy ? "Making…" : `Make ${variant || "Balanced"} for ${mine.length} slicer${mine.length === 1 ? "" : "s"}`}
        </button>
        <span className="small muted">Saved in the library, not cast. It opens in the workbench to adjust, then Attune and Cast.</span>
      </div>
    </div>
  );
}
