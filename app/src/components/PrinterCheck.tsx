import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { HELP_LINK_TARGETS } from "../guides";
import { fullName, readings, reportToSend, STATUS_WORDS, verdict, type CheckReport, type Mark, type SentReport } from "../tester.pure";
import { showWhen } from "../time";
import CloseX from "./CloseX";
import HelpSheet from "./HelpSheet";
import { portal } from "./portal";

/**
 * Printer check: asks a printer what it can say, shows the whole report, and
 * sends it to SpoolBook's private inbox only when the person presses Send.
 */
export default function PrinterCheck(props: {
  id?: string;
  maker: string;
  model: string;
  nickname?: string;
  kind: string;
  host: string;
  serial?: string;
  code?: string;
  onClose: () => void;
}) {
  const [host, setHost] = useState(props.host);
  const [busy, setBusy] = useState<"" | "check" | "send">("");
  const [error, setError] = useState("");
  const [report, setReport] = useState<CheckReport | null>(null);
  const [leftOut, setLeftOut] = useState<Set<string>>(new Set());
  const [marks, setMarks] = useState<Record<string, Mark>>({});
  const [note, setNote] = useState("");
  const [sent, setSent] = useState<SentReport | null>(null);
  const [mine, setMine] = useState<SentReport[]>([]);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    api.testerReports(true).then(setMine).catch(() => {});
  }, []);

  const out = useMemo(() => (report ? reportToSend(report, leftOut, marks, note) : null), [report, leftOut, marks, note]);
  const text = useMemo(() => (out ? JSON.stringify(out, null, 2) : ""), [out]);
  const say = (e: unknown) => setError(String(e).replace(/^Error: /, ""));

  const check = async () => {
    setBusy("check");
    setError("");
    try {
      setReport(await api.testerCheck({ id: props.id, host: host.trim(), maker: props.maker, model: props.model, kind: props.kind, serial: props.serial, code: props.code, hide: [props.nickname ?? "", props.serial ?? ""] }));
      setLeftOut(new Set());
      setMarks({});
    } catch (e) {
      say(e);
    }
    setBusy("");
  };
  const send = async () => {
    if (!out) return;
    setBusy("send");
    setError("");
    try {
      const s = await api.testerSend(out);
      setSent(s);
      setMine((m) => [s, ...m]);
    } catch (e) {
      say(e);
    }
    setBusy("");
  };
  const saveFile = () => api.saveFile(`SpoolBook report ${fullName(props.maker, props.model)}.json`.replace(/[/\\:]/g, "-"), new TextEncoder().encode(text), { name: "Report", extensions: ["json"] }).catch(say);
  const remove = async (id: string) => {
    setError("");
    try {
      await api.testerRemove(id);
      setMine((m) => m.filter((s) => s.id !== id));
      setSent((s) => (s?.id === id ? null : s));
    } catch (e) {
      say(e);
    }
  };
  const toggle = (id: string) => setLeftOut((s) => {
    const n = new Set(s);
    if (!n.delete(id)) n.add(id);
    return n;
  });
  const close = () => busy || props.onClose();
  const read = readings(report?.live);

  return portal(
    <div className="overlay center" onClick={(e) => { e.stopPropagation(); close(); }}>
      <div className="modal printer-check" role="dialog" aria-modal="true" aria-label="Printer check" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Printer check</h2>
        {!report && (
          <>
            <p>
              See how far SpoolBook gets with your {fullName(props.maker, props.model)}. It only asks the printer questions: nothing moves, heats or changes, and nothing is sent to anyone.{" "}
              <button type="button" className="linkish" onClick={() => setHelp(true)}>How it works</button>
            </p>
            <label className="field">
              Printer's address
              <input value={host} onChange={(e) => setHost(e.target.value)} placeholder="192.168.1.50 or printer.local" autoCapitalize="off" autoCorrect="off" spellCheck={false} disabled={!!busy} />
            </label>
            {props.kind === "bambu" && <p className="small muted">For a Bambu Lab printer, fill in its serial number and access code first. Both stay out of the report.</p>}
            <button className="btn primary" disabled={!!busy || !host.trim()} onClick={check}>{busy ? "Asking the printer… (up to 30 seconds)" : "Check the printer"}</button>
          </>
        )}
        {report && !sent && (
          <>
            <p><b>{verdict(report)}</b></p>
            {read.length > 0 && (
              <div className="check-readings">
                {read.map((r) => (
                  <div key={r.id} className="check-reading">
                    <span><span className="muted small">{r.label}</span><br />{r.value}</span>
                    <span className="check-marks" role="group" aria-label={r.label}>
                      {(["right", "wrong"] as const).map((m) => (
                        <button key={m} type="button" className={`btn${marks[r.id] === m ? " primary" : ""}`} aria-pressed={marks[r.id] === m} onClick={() => setMarks(({ [r.id]: was, ...rest }) => (was === m ? rest : { ...rest, [r.id]: m }))}>{m === "right" ? "Right" : "Wrong"}</button>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <label className="field wide">
              Anything to add?
              <textarea rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: the bed shows 0°, but the printer says 60°" />
              <span className="from">Sent as you type it, so leave out names and addresses.</span>
            </label>
            <h3>What's in the report</h3>
            <p className="small muted">Addresses, serial numbers, codes, Wi-Fi and file names are already hidden. Look it over, and turn off anything you'd rather not share.</p>
            <div className="check-parts">
              {report.live && <Part title="What SpoolBook understood" on={!leftOut.has("live")} data={report.live} onToggle={() => toggle("live")} />}
              {report.sections.map((s) => <Part key={s.id} title={s.title} failed={!s.ok} on={!leftOut.has(s.id)} data={s.data} onToggle={() => toggle(s.id)} />)}
            </div>
            <details className="chip-dump small">
              <summary>Show exactly what will be sent</summary>
              <pre>{text}</pre>
            </details>
            <p className="small muted">Send puts it in a private inbox on spoolbook.net. Only SpoolBook's maintainer and the AI tools used to fix connections read it. It's deleted 180 days after the last news, or whenever you say so here.</p>
          </>
        )}
        {sent && <div className="notice" role="status">Sent, thank you! When there's a fix to try or a question, it shows up in your notifications here.</div>}
        {error && <div className="notice error">{error}</div>}
        {mine.length > 0 && (
          <>
            <h3>Reports you've sent</h3>
            <ul className="check-sent">
              {mine.map((s) => (
                <li key={s.id}>
                  <div>
                    <b>{s.printer}</b> <span className="muted small">{showWhen(s.at)}</span>
                    <div className="small">{STATUS_WORDS[s.status] ?? s.status}{s.version ? ` in SpoolBook ${s.version}` : ""}{s.message ? `: ${s.message}` : ""}</div>
                  </div>
                  <button type="button" className="btn" onClick={() => remove(s.id)}>{s.status === "gone" ? "Remove" : "Delete it"}</button>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="modal-foot">
          <button className="btn" disabled={!!busy} onClick={props.onClose}>{sent ? "Done" : "Cancel"}</button>
          {report && !sent && (
            <>
              <button className="btn" onClick={saveFile}>Save as a file</button>
              <button className="btn primary" disabled={!!busy} onClick={send}>{busy === "send" ? "Sending…" : "Send"}</button>
            </>
          )}
        </div>
        {help && <HelpSheet slug={HELP_LINK_TARGETS.tryPrinter.slug} onClose={() => setHelp(false)} />}
      </div>
    </div>,
  );
}

function Part(props: { title: string; on: boolean; failed?: boolean; data: unknown; onToggle: () => void }) {
  return (
    <div className={`check-part${props.on ? "" : " off"}`}>
      <input type="checkbox" checked={props.on} onChange={props.onToggle} aria-label={`Include: ${props.title}`} />
      <details>
        <summary>{props.title}{props.failed && <span className="muted"> (no answer)</span>}</summary>
        <pre>{typeof props.data === "string" ? props.data : JSON.stringify(props.data, null, 2)}</pre>
      </details>
    </div>
  );
}

