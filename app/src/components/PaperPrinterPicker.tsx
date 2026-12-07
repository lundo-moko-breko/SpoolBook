import { useState } from "react";
import { useWorkshop } from "../workshop";
import { AS_DESIGNED, correctionFor, newId, paperPrinters, rememberPaperPrinter, savePaperPrinters, type Layout, type PaperPrinter } from "../labels";

const blank = (name: string): PaperPrinter => ({ id: newId("pp"), name, across: 100, down: 100, dx: 0, dy: 0 });

/**
 * Which paper printer a sheet goes to, and that printer's own correction.
 * Corrections live with the printer, never with the label stock, so the
 * Avery layouts stay as designed and each printer (or person) keeps its own.
 */
export default function PaperPrinterPicker(props: { value: string; onChange: (id: string) => void; layout: Layout }) {
  const ws = useWorkshop();
  const list = paperPrinters(ws);
  const cur = list.find((p) => p.id === props.value) ?? null;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<PaperPrinter | null>(null);
  const [drift, setDrift] = useState({ x: "", y: "" });
  const [error, setError] = useState<string | null>(null);
  const { layout } = props;

  const pick = (id: string) => {
    rememberPaperPrinter(id);
    props.onChange(id);
  };
  const store = async (fn: (l: PaperPrinter[]) => PaperPrinter[]) => {
    setError(null);
    try {
      await savePaperPrinters(ws, fn);
      await ws.reload();
    } catch (e) {
      setError(String(e));
    }
  };
  const save = async (p: PaperPrinter) => {
    const clean: PaperPrinter = { ...p, name: p.name.trim() || "Printer", queue: p.queue?.trim() || undefined };
    await store((l) => (l.some((x) => x.id === p.id) ? l.map((x) => (x.id === p.id ? clean : x)) : [...l, clean]));
    pick(clean.id);
    setDraft(null);
    setEditing(false);
  };
  const startNew = (from?: PaperPrinter) => {
    setDraft(from ? { ...from, id: newId("pp"), name: `${from.name} copy` } : blank(list.length ? `Printer ${list.length + 1}` : "Office printer"));
    setEditing(true);
  };
  const remove = async (p: PaperPrinter) => {
    await store((l) => l.filter((x) => x.id !== p.id));
    pick(AS_DESIGNED);
    setDraft(null);
  };

  const shown = draft ?? cur;
  const num = (v: string, d: number) => (v.trim() === "" || Number.isNaN(Number(v)) ? d : Number(v));
  const set = (k: keyof PaperPrinter, v: string | number) => shown && setDraft({ ...shown, [k]: v });
  const spanX = (layout.cols - 1) * layout.pitchX;
  const spanY = (layout.rows - 1) * layout.pitchY;

  return (
    <div className="field paper-printer">
      <span>Paper printer</span>
      <span className="paper-printer-row">
        <select
          value={cur?.id ?? AS_DESIGNED}
          onChange={(e) => {
            if (e.target.value === "__new") return startNew();
            setDraft(null);
            pick(e.target.value);
          }}
        >
          <option value={AS_DESIGNED}>As designed (no correction)</option>
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value="__new">New printer profile…</option>
        </select>
        {cur && !editing && (
          <button className="btn small" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
        {!editing && (
          <button className="btn small" onClick={() => startNew()}>
            + New profile
          </button>
        )}
      </span>
      <span className="from">
        {cur
          ? `${cur.across}% across, ${cur.down}% down${cur.dx || cur.dy ? `, moved ${cur.dx} mm right and ${cur.dy} mm down` : ""}. Applied when the PDF is made; the sheet itself is never changed.${cur.queue ? ` Pick "${cur.queue}" in the print dialog.` : ""}`
          : "Most printers stretch or shrink the page a little. A printer profile fixes that for every sheet, and every computer using this library shares it."}
      </span>
      {editing && shown && (
        <div className="paper-printer-edit">
          <label className="field">
            Name
            <input value={shown.name} onChange={(e) => set("name", e.target.value)} placeholder="Office Brother laser" />
          </label>
          <label className="field">
            Printer in the print dialog (optional)
            <input value={shown.queue ?? ""} onChange={(e) => set("queue", e.target.value)} placeholder="Brother HL-L3290CDW" />
          </label>
          <span className="paper-printer-nums">
            <label className="field">
              Across %
              <input type="number" step={0.05} min={90} max={110} value={shown.across} onChange={(e) => set("across", num(e.target.value, 100))} />
            </label>
            <label className="field">
              Down %
              <input type="number" step={0.05} min={90} max={110} value={shown.down} onChange={(e) => set("down", num(e.target.value, 100))} />
            </label>
            <label className="field">
              Move right (mm)
              <input type="number" step={0.1} min={-10} max={10} value={shown.dx} onChange={(e) => set("dx", num(e.target.value, 0))} />
            </label>
            <label className="field">
              Move down (mm)
              <input type="number" step={0.1} min={-10} max={10} value={shown.dy} onChange={(e) => set("dy", num(e.target.value, 0))} />
            </label>
          </span>
          {layout.cols * layout.rows > 1 && (
            <div className="nudge-drift">
              <b className="small">Work it out from a printed sheet</b>
              <span className="small muted">
                Print a test page with this profile, then measure the crosses. How far is the last column from where it belongs (mm, + = too far right)? And the bottom row (+ = too low)? The first column and row should already be close; if not, use Move.
              </span>
              <span className="nudge-drift-row">
                {layout.cols > 1 && (
                  <label className="field">
                    Last column off by
                    <input type="number" step={0.1} placeholder="e.g. -2" value={drift.x} onChange={(e) => setDrift({ ...drift, x: e.target.value })} />
                  </label>
                )}
                {layout.rows > 1 && (
                  <label className="field">
                    Bottom row off by
                    <input type="number" step={0.1} placeholder="e.g. 0" value={drift.y} onChange={(e) => setDrift({ ...drift, y: e.target.value })} />
                  </label>
                )}
                <button
                  className="btn"
                  disabled={!drift.x && !drift.y}
                  onClick={() => {
                    setDraft({
                      ...shown,
                      across: drift.x ? correctionFor(shown.across, Number(drift.x), spanX) : shown.across,
                      down: drift.y ? correctionFor(shown.down, Number(drift.y), spanY) : shown.down,
                    });
                    setDrift({ x: "", y: "" });
                  }}
                >
                  Work out %
                </button>
              </span>
            </div>
          )}
          {error && <div className="notice error">{error}</div>}
          <span className="paper-printer-row">
            <button className="btn primary small" onClick={() => save(shown)}>
              Save profile
            </button>
            <button
              className="btn small"
              onClick={() => {
                setDraft(null);
                setEditing(false);
              }}
            >
              {draft ? "Cancel" : "Close"}
            </button>
            {list.some((p) => p.id === shown.id) && (
              <>
                <button className="btn small" onClick={() => startNew(shown)}>
                  Duplicate
                </button>
                <button className="btn small danger" onClick={() => remove(shown)}>
                  Delete
                </button>
              </>
            )}
          </span>
        </div>
      )}
    </div>
  );
}
