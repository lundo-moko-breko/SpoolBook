import { RECENT_ADDED_CHOICES, RECENT_EDITED_CHOICES, type VaultViewPrefs } from "../vaultViewPrefs.pure";

/** The Tools tab of the Vault's side panel: things to do with files, and how this device shows the Vault. */
export default function VaultTools(props: {
  prefs: VaultViewPrefs;
  onPrefs: (p: VaultViewPrefs) => void;
  /** A sliced file picked on this device. */
  onPreview: (f: File) => void;
  /** On a computer: Transmogrify a .3mf from a folder. */
  onFitFile?: () => void;
  /** The open model, when it has something to fit. */
  fitModel?: { title: string; go: () => void; disabled?: string };
  /** On a computer: the folders that bring models in. */
  onWatchers?: () => void;
  watchersOff?: boolean;
}) {
  const { prefs } = props;
  return (
    <div className="vault-tools">
      <section>
        <h3>Files</h3>
        {props.fitModel && (
          <button type="button" className="vault-tool" disabled={!!props.fitModel.disabled} title={props.fitModel.disabled} onClick={props.fitModel.go}>
            <b>Fit this model to a printer…</b>
            <span>{props.fitModel.disabled ?? `Sets up ${props.fitModel.title} for one of your printers and its filaments.`}</span>
          </button>
        )}
        {props.onFitFile && (
          <button type="button" className="vault-tool" onClick={props.onFitFile}>
            <b>Transmogrify a file…</b>
            <span>Fits any .3mf on this computer to one of your printers. For a model in the Vault, open it first.</span>
          </button>
        )}
        <label className="vault-tool">
          <b>Preview G-code…</b>
          <span>Shows a sliced file (.gcode.3mf or .gcode) layer by layer, from this device.</span>
          <input
            type="file"
            accept=".gcode,.gco,.3mf,.gcode.3mf"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) props.onPreview(f);
            }}
          />
        </label>
      </section>
      {props.onWatchers && (
        <section>
          <h3>New models</h3>
          <button type="button" className="vault-tool" disabled={props.watchersOff} onClick={props.onWatchers}>
            <b>Watchers…</b>
            <span>Folders that bring new models in on their own.</span>
          </button>
        </section>
      )}
      <section>
        <h3>Vault view</h3>
        <label className="field">
          Recently added shows
          <select value={prefs.added} onChange={(e) => props.onPrefs({ ...prefs, added: e.target.value as VaultViewPrefs["added"] })}>
            {RECENT_ADDED_CHOICES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        <label className="field">
          Recently edited shows
          <select value={prefs.edited} onChange={(e) => props.onPrefs({ ...prefs, edited: Number(e.target.value) })}>
            {RECENT_EDITED_CHOICES.map((n) => <option key={n} value={n}>The last {n} changed</option>)}
          </select>
        </label>
        <p className="muted small">Only for this device.</p>
      </section>
    </div>
  );
}
