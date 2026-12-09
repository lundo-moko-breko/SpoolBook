import { useState } from "react";
import type { PanelHelp } from "../help";

const KEY = "spoolbook.help.open";
function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

/**
 * A panel's help: a column on the side on wide screens (folds to a "?"
 * button), and a one-line "About this tab" that opens in place on phones.
 * Open or folded is remembered on this device.
 */
export default function HelpPanel({ help }: { help?: PanelHelp }) {
  const [open, setOpenRaw] = useState(read);
  const setOpen = (v: boolean) => {
    setOpenRaw(v);
    try {
      localStorage.setItem(KEY, v ? "1" : "0");
    } catch {
      /* not remembered */
    }
  };
  if (!help) return null;
  const body = (
    <>
      <p>{help.about}</p>
      <ol>
        {help.steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
    </>
  );
  return (
    <>
      <aside className={`help-side ${open ? "" : "folded"}`} aria-label={`About ${help.title}`}>
        {open ? (
          <>
            <div className="help-side-head">
              <b>About {help.title}</b>
              <button className="btn small ghost" aria-label="Hide help" title="Hide help" onClick={() => setOpen(false)}>
                ×
              </button>
            </div>
            {body}
          </>
        ) : (
          <button className="help-fab" aria-label={`About ${help.title}`} title={`About ${help.title}`} onClick={() => setOpen(true)}>
            ?
          </button>
        )}
      </aside>
      <details className="help-line">
        <summary>ⓘ About {help.title}</summary>
        {body}
      </details>
    </>
  );
}
