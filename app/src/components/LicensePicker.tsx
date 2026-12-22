import { useEffect, useState } from "react";
import { LICENSES, matchLicense } from "../licenses.pure";

/** A licence pulldown with a plain note; "Other" keeps any text as typed. */
export default function LicensePicker(props: { value: string; onChange: (v: string) => void; wide?: boolean }) {
  const hit = matchLicense(props.value);
  // Other: a value that isn't on the list, or Other just picked with nothing typed yet.
  const [typing, setTyping] = useState(!!props.value.trim() && !hit);
  // A value filled in later (from a model site, say) that isn't on the list opens Other.
  useEffect(() => {
    if (props.value.trim() && !hit) setTyping(true);
  }, [props.value, hit]);
  const pick = typing ? "__other" : hit?.code ?? "";
  return (
    <label className={`field${props.wide ? " wide" : ""}`}>
      <span>License</span>
      <select
        value={pick}
        onChange={(e) => {
          const v = e.target.value;
          setTyping(v === "__other");
          props.onChange(v === "__other" ? (hit ? "" : props.value) : v);
        }}
      >
        <option value="">Not set</option>
        {LICENSES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
        <option value="__other">Other…</option>
      </select>
      {typing && <input value={props.value} placeholder="The licence, as the designer gives it" onChange={(e) => props.onChange(e.target.value)} />}
      {!typing && hit && <span className="muted small">{hit.note}</span>}
    </label>
  );
}
