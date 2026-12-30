import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import MarkdownView from "../markdown";
import { pluginsApi as api } from "../plugins.api";
import {
  changedValues,
  draftOf,
  addsWords,
  missingSettings,
  needsAsking,
  searchOffers,
  settingGroups,
  settingTabs,
  startAllowed,
  stateWords,
  WANT_GROUPS,
  type Draft,
  type PluginOffer,
  type PluginSetting,
  type PluginView,
  type PluginWant,
} from "../plugins.pure";
import { showWhen } from "../time";
import { useWorkshop } from "../workshop";
import CloseX from "./CloseX";
import LogForwardingSettings from "./LogForwardingSettings";
import { HomebridgeSettings } from "./Sensors";

const words = (e: unknown) => String(e).replace(/^Error: /, "");

/** Hub Settings › Plug-ins: what's installed, each in a box that opens. */
export default function PlugIns(props: { onSensors: () => void }) {
  const [list, setList] = useState<PluginView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState<{ offer: PluginOffer; path?: string } | null>(null);
  const load = useCallback(() => api.list().then(setList, (e) => setError(words(e))), []);

  useEffect(() => {
    load();
    // For what they did lately; a change of state comes by itself.
    const t = setInterval(load, 10_000);
    const off = api.onChange(load);
    return () => {
      clearInterval(t);
      off.then((f) => f());
    };
  }, [load]);

  const fromFile = useCallback(async (pick: () => Promise<string | null>) => {
    try {
      const path = await pick();
      if (!path) return;
      setError(null);
      setAsking({ offer: await api.inspect(path), path });
    } catch (e) {
      setAdding(false);
      setError(words(e));
    }
  }, []);
  // One that was opened in Finder or Explorer.
  useEffect(() => {
    const look = () => fromFile(() => api.opened(true));
    const off = api.onOpened(look);
    off.then(look);
    return () => {
      off.then((f) => f());
    };
  }, [fromFile]);

  return (
    <div className="plugins">
      <p className="small muted">
        Plug-ins add things to SpoolBook. They run on this computer, apart from SpoolBook itself, and can only do what you allow here.
      </p>
      <div className="actions">
        <button className="btn primary" onClick={() => setAdding(true)}>Add plug-ins…</button>
        <button className="btn" onClick={() => fromFile(api.pickFile)}>Install from a file…</button>
      </div>
      {error && <div className="notice error">{error}</div>}

      {list.map((p) => (
        <PluginBox key={p.manifest.id} p={p} onList={setList} onUpdate={(offer) => setAsking({ offer })} />
      ))}

      <h2>Built in</h2>
      <p className="small muted">These come with SpoolBook, so they can't be removed.</p>
      <Box name="Homebridge" summary="Reads temperature and humidity from Homebridge.">
        <HomebridgeSettings onSensors={props.onSensors} />
      </Box>
      <Box name="Log forwarding" summary="Sends events to a log server (syslog or SIEM).">
        <LogForwardingSettings />
      </Box>

      {adding && !asking && <AddPlugins onClose={() => setAdding(false)} onPick={(offer) => setAsking({ offer })} onFile={() => fromFile(api.pickFile)} />}
      {asking && (
        <Consent
          key={asking.offer.sha256}
          offer={asking.offer}
          have={list.find((p) => p.manifest.id === asking.offer.manifest.id)}
          onClose={() => setAsking(null)}
          onInstall={async (allow) => {
            const { manifest, sha256 } = asking.offer;
            setList(await api.install({ id: manifest.id, sha256, allow, path: asking.path }));
            setAsking(null);
            setAdding(false);
            setError(null);
          }}
        />
      )}
    </div>
  );
}

/** A box that opens. What's inside is only there while it's open. */
function Box(props: { name: string; summary: string; icon?: string | null; tags?: ReactNode; end?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`card plugin-box ${open ? "open" : ""}`}>
      <div className="plugin-head">
        <button type="button" className="plugin-open" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="plugin-arrow" aria-hidden>›</span>
          <Icon src={props.icon} name={props.name} />
          <span className="plugin-title">
            <span><b>{props.name}</b> {props.tags}</span>
            <span className="small muted">{props.summary}</span>
          </span>
        </button>
        {props.end}
      </div>
      {open && <div className="plugin-body">{props.children}</div>}
    </div>
  );
}

function Icon(props: { src?: string | null; name: string }) {
  if (props.src) return <img className="plugin-icon" src={props.src} alt="" />;
  return <span className="plugin-icon" aria-hidden>{props.name.slice(0, 1).toUpperCase()}</span>;
}

function PluginBox(props: { p: PluginView; onList: (l: PluginView[]) => void; onUpdate: (o: PluginOffer) => void }) {
  const { p } = props;
  const { manifest: m } = p;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const run = async (f: () => Promise<PluginView[] | string>) => {
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      const got = await f();
      if (typeof got === "string") setSaid(got);
      else props.onList(got);
      return true;
    } catch (e) {
      setError(words(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const update = (o: PluginOffer) => {
    if (needsAsking(o)) return props.onUpdate(o);
    run(() => api.install({ id: m.id, sha256: o.sha256, allow: p.wants.filter((w) => w.allowed).map((w) => w.key) }));
  };

  return (
    <Box
      name={m.name}
      icon={p.icon}
      summary={m.summary}
      tags={
        <>
          <span className={`plugin-state ${p.withdrawn ? "problem" : p.state}`}>{stateWords(p)}</span>
          {p.source === "file" && <span className="plugin-state unchecked">Not checked</span>}
          {p.update && <span className="plugin-state update">Update</span>}
        </>
      }
      end={
        <label className="plugin-switch small">
          <input type="checkbox" checked={p.on} disabled={busy} aria-label={`${m.name} on`} onChange={(e) => { const on = e.target.checked; run(() => api.turn(m.id, on)); }} /> On
        </label>
      }
    >
      {p.withdrawn ? (
        <div className="notice error">This plug-in was withdrawn, so it doesn't run any more: {p.withdrawn}</div>
      ) : (
        p.on && p.problem && <div className={`notice ${p.state === "problem" ? "error" : ""}`}>{p.problem}</div>
      )}
      {error && <div className="notice error">{error}</div>}
      {said && <div className="notice">{said}</div>}
      <div className="small muted">
        Version {m.version} by <Link to={m.author.url}>{m.author.name}</Link> · {m.license}
        {m.homepage && <> · <Link to={m.homepage}>Website</Link></>}
        {addsWords(p) && <> · {addsWords(p)}</>}
      </div>
      {p.source === "file" && <div className="small muted">Installed from a file. Nobody from SpoolBook has checked it, and it doesn't update by itself.</div>}

      {!!m.settings?.length && <SettingsForm p={p} busy={busy} onSave={(values) => run(() => api.set(m.id, values))} />}
      {!!m.actions?.length && (
        <div className="actions">
          {m.actions.map((a) => (
            <button key={a.id} className="btn" disabled={busy || !p.on} onClick={() => run(() => api.act(m.id, a.id))}>{a.label}</button>
          ))}
        </div>
      )}

      {p.wants.length > 0 && (
        <>
          <h3>What it may do</h3>
          <Wants wants={p.wants} busy={busy} allowed={(w) => w.allowed} onAllow={(w, on) => run(() => api.allow(m.id, w.key, on))} used />
        </>
      )}

      {p.log.length > 0 && (
        <>
          <h3>Lately</h3>
          <ul className="plugin-log small">
            {p.log.slice(0, 30).map((l, i) => (
              <li key={i} className={l.problem ? "bad" : ""}><span className="muted">{showWhen(l.at)}</span> {l.text}</li>
            ))}
          </ul>
        </>
      )}

      <div className="actions plugin-foot">
        {p.update && <button className="btn primary" disabled={busy} onClick={() => update(p.update!)}>Update to {p.update.manifest.version}</button>}
        {!removing && <button className="btn danger" disabled={busy} onClick={() => setRemoving(true)}>Remove…</button>}
      </div>
      {removing && (
        <div className="notice">
          Remove {m.name}? {!!m.settings?.length && "You can keep its settings for when you install it again."}
          <div className="actions plugin-foot">
            <button className="btn" disabled={busy} onClick={() => setRemoving(false)}>Cancel</button>
            {!!m.settings?.length && <button className="btn" disabled={busy} onClick={() => run(() => api.remove(m.id, true))}>Remove, keep settings</button>}
            <button className="btn danger" disabled={busy} onClick={() => run(() => api.remove(m.id, false))}>{m.settings?.length ? "Remove everything" : "Remove"}</button>
          </div>
        </div>
      )}
    </Box>
  );
}

function Link(props: { to?: string; children: ReactNode }) {
  if (!props.to?.startsWith("https://")) return <>{props.children}</>;
  return <a href={props.to} target="_blank" rel="noopener noreferrer">{props.children}</a>;
}

/** What it wants, in three groups, each with a tick. */
function Wants(props: { wants: PluginWant[]; allowed: (w: PluginWant) => boolean; onAllow: (w: PluginWant, on: boolean) => void; busy?: boolean; fresh?: string[]; used?: boolean }) {
  return (
    <div className="plugin-wants">
      {WANT_GROUPS.map((g) => ({ ...g, wants: props.wants.filter((w) => w.kind === g.kind) })).filter((g) => g.wants.length).map((g) => (
        <div key={g.kind} role="group" aria-label={g.label}>
          {g.wants.map((w) => (
            <label key={w.key} className="plugin-want">
              <input type="checkbox" disabled={props.busy} checked={props.allowed(w)} onChange={(e) => props.onAllow(w, e.target.checked)} />
              <span>
                {w.words} {props.fresh?.includes(w.key) && <span className="plugin-state update">New</span>}
                <span className="small muted">The maker says: “{w.why}”{props.used && (w.last ? ` · Last used ${showWhen(w.last)}` : " · Not used since SpoolBook started")}</span>
              </span>
            </label>
          ))}
        </div>
      ))}
    </div>
  );
}

function SettingsForm(props: { p: PluginView; busy: boolean; onSave: (v: Record<string, unknown>) => Promise<boolean> }) {
  const { p } = props;
  const [draft, setDraft] = useState<Draft>(() => draftOf(p));
  // Saved values come back in their tidied form, unless something was typed since.
  const saved = JSON.stringify(p.values);
  const before = useRef(saved);
  useEffect(() => {
    if (before.current !== saved) {
      before.current = saved;
      setDraft(draftOf(p));
    }
  }, [saved, p]);
  const changed = changedValues(p, draft);
  const tabs = settingTabs(p.manifest.settings ?? []);
  const missing = new Set(missingSettings(p).map((s) => s.key));
  // Starts where something still has to be filled in.
  const [picked, setPicked] = useState(() => tabs.find((t) => t.settings.some((s) => missing.has(s.key)))?.name);
  const tab = tabs.find((t) => t.name === picked) ?? tabs[0];
  const dirty = Object.keys(changed).length > 0;
  const save = async (v: Record<string, unknown>) => {
    // A new password over an old one looks the same from here.
    if (await props.onSave(v)) setDraft((d) => ({ ...d, ...Object.fromEntries((p.manifest.settings ?? []).filter((s) => s.type === "password").map((s) => [s.key, ""])) }));
  };
  return (
    <form className="plugin-form" onSubmit={(e) => { e.preventDefault(); save(changed); }}>
      <h3>Settings</h3>
      {tabs.length > 1 && (
        <div className="lore-tabs plugin-tabs" role="tablist" aria-label="Settings">
          {tabs.map((t) => (
            <button key={t.name} type="button" role="tab" aria-selected={t === tab} className={t === tab ? "on" : ""} onClick={() => setPicked(t.name)}>
              {t.name}
              {t.settings.some((s) => missing.has(s.key) && !(s.key in changed)) ? (
                <span className="plugin-state needs_setup">Needed</span>
              ) : (
                t.settings.some((s) => s.key in changed) && <span className="plugin-state update">Not saved</span>
              )}
            </button>
          ))}
        </div>
      )}
      {settingGroups(tab.settings).map((g) => {
        const fields = g.settings.map((s) => (
          <Setting key={s.key} s={s} value={draft[s.key]} saved={p.values[s.key] === true} onChange={(v) => setDraft({ ...draft, [s.key]: v })} onClear={() => save({ [s.key]: "" })} />
        ));
        if (!g.name) return fields;
        return (
          <fieldset key={`group ${g.name}`} className="plugin-group">
            <legend>{g.name}</legend>
            {fields}
          </fieldset>
        );
      })}
      <div className="actions">
        <button className="btn primary" disabled={props.busy || !dirty}>Save</button>
      </div>
    </form>
  );
}

function Setting(props: { s: PluginSetting; value: string | boolean; saved: boolean; onChange: (v: string | boolean) => void; onClear: () => void }) {
  const { s } = props;
  const help = s.help && <span className="from">{s.help}</span>;
  if (s.type === "switch") {
    return (
      <label className="plugin-want">
        <input type="checkbox" checked={props.value === true} onChange={(e) => props.onChange(e.target.checked)} />
        <span>{s.label}{s.help && <span className="small muted">{s.help}</span>}</span>
      </label>
    );
  }
  const common = { value: String(props.value ?? ""), onChange: (e: { target: { value: string } }) => props.onChange(e.target.value) };
  return (
    <label className="field">
      <span>{s.label}{s.required && " (needed)"}</span>
      {s.type === "choice" ? (
        <select {...common}>
          {!s.default && <option value="">Choose…</option>}
          {s.choices?.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
      ) : (
        <input
          {...common}
          type={s.type === "password" ? "password" : s.type === "number" ? "number" : "text"}
          step="any"
          min={s.min}
          max={s.max}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={s.type === "password" && props.saved ? "Saved. Type to replace it" : s.placeholder}
        />
      )}
      {help}
      {s.type === "password" && props.saved && <button type="button" className="linkish small plugin-clear" onClick={props.onClear}>Forget the saved one</button>}
    </label>
  );
}

/** The list of checked plug-ins. */
function AddPlugins(props: { onClose: () => void; onPick: (o: PluginOffer) => void; onFile: () => void }) {
  const [got, setGot] = useState<{ offers: PluginOffer[]; problem: string | null } | null>(null);
  const [query, setQuery] = useState("");
  useEffect(() => {
    api.browse().then(setGot, (e) => setGot({ offers: [], problem: words(e) }));
  }, []);
  const found = searchOffers((got?.offers ?? []).filter((o) => !o.withdrawn), query);
  return (
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal" role="dialog" aria-label="Add plug-ins" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Add plug-ins</h2>
        <p className="small muted">Every plug-in here was looked over before it was added to SpoolBook's list. The list comes from GitHub.</p>
        <input type="search" className="search plugin-search" placeholder="Search plug-ins…" aria-label="Search plug-ins" value={query} onChange={(e) => setQuery(e.target.value)} />
        {!got && <p className="muted">Getting the list…</p>}
        {got?.problem && <div className="notice">{got.problem}</div>}
        {got && !got.problem && !found.length && <p className="muted">{query ? "No plug-in matches that." : "There are no plug-ins in the list yet."}</p>}
        {found.map((o) => (
          <div key={o.manifest.id} className="plugin-offer">
            <Icon src={o.icon} name={o.manifest.name} />
            <span className="plugin-title">
              <b>{o.manifest.name}</b>
              <span className="small">{o.manifest.summary}</span>
              <span className="small muted">By {o.manifest.author.name}{addsWords(o) && ` · ${addsWords(o)}`}</span>
            </span>
            {o.installed ? <span className="small muted">Installed</span> : <button className="btn" onClick={() => props.onPick(o)}>Look…</button>}
          </div>
        ))}
        <div className="modal-foot">
          <button className="btn" onClick={props.onFile}>Install from a file…</button>
          <button className="btn" onClick={props.onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

/** What it is and what it wants, before anything is installed. */
function Consent(props: { offer: PluginOffer; have?: PluginView; onClose: () => void; onInstall: (allow: string[]) => Promise<void> }) {
  const { offer: o, have } = props;
  const ws = useWorkshop();
  const [allowed, setAllowed] = useState(() => startAllowed(o, have));
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const file = o.source === "file";
  const install = async () => {
    setBusy(true);
    setError(null);
    try {
      await props.onInstall(o.wants.filter((w) => allowed[w.key]).map((w) => w.key));
    } catch (e) {
      setError(words(e));
      setBusy(false);
    }
  };
  return (
    <div className="overlay center" onClick={() => !busy && props.onClose()}>
      <div className="modal plugin-consent" role="dialog" aria-label={`Install ${o.manifest.name}`} onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>{have ? `Update ${o.manifest.name}` : `Install ${o.manifest.name}?`}</h2>
        <p className="small muted">Version {o.manifest.version} by {o.manifest.author.name}{have && ` · You have ${have.manifest.version}`}</p>
        <p>{o.manifest.summary}</p>
        {o.withdrawn && <div className="notice error">This plug-in was withdrawn: {o.withdrawn}</div>}
        {file && (
          <div className="notice error">
            Nobody from SpoolBook has checked this file. Only install it if you know and trust who made it.
            <label className="plugin-want"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> <span>I trust who made this</span></label>
          </div>
        )}
        {file && have?.manifest.settings?.some((s) => s.type === "password" && have.values[s.key]) && <p>You'll have to type its passwords again, in case this file comes from someone else.</p>}
        {addsWords(o) && <p>{addsWords(o)}. {o.filaments > 0 && "Your own filaments don't change. "}{o.enchantments > 0 && "Find them on the Enchantments tab of Print setup."}</p>}
        {o.wants.length > 0 ? (
          <>
            <h3>It asks to</h3>
            <Wants wants={o.wants} fresh={have ? o.new_wants : undefined} allowed={(w) => allowed[w.key]} onAllow={(w, on) => setAllowed({ ...allowed, [w.key]: on })} />
            <p className="small muted">Untick what you don't want; the plug-in may then do less. You can change this later. It can't reach anything that isn't listed.</p>
          </>
        ) : (
          <p className="small muted">It doesn't ask for any of your data and doesn't connect to anything.</p>
        )}
        {o.readme && (
          <details className="plugin-readme">
            <summary>Read more</summary>
            <MarkdownView source={o.readme} ws={ws} artifacts={[]} noLinks />
          </details>
        )}
        {error && <div className="notice error">{error}</div>}
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !!o.withdrawn || (file && !sure)} onClick={install}>{busy ? "Installing…" : have ? "Update" : "Install"}</button>
        </div>
      </div>
    </div>
  );
}
