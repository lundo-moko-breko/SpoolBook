import { useState } from "react";
import { attuneId, FIELDS, fmtField, useAttunements, type AttuneField, type AttunementRecord } from "../attune";
import { gearOf, installedNozzles, nozzleTypeLabel } from "../gear";
import type { Companion, StoredRecord } from "../types";
import { useWorkshop, type Workshop } from "../workshop";
import AttunementCard, { CalibrateDialog } from "./Attunement";

/** Where a value lives (spec §6, "Where settings live"): temperature holds for any nozzle on the printer, the rest per nozzle. */
export const PRINTER_LEVEL: AttuneField[] = ["nozzle_temp"];
export const levelOf = (f: AttuneField) => (PRINTER_LEVEL.includes(f) ? "printer, any nozzle" : "this nozzle");

const lastAt = (r: AttunementRecord) => r.history?.[r.history.length - 1]?.at ?? "";
const ago = (iso: string) => {
  if (!iso) return "";
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  return d <= 0 ? "today" : d === 1 ? "yesterday" : d < 60 ? `${d} days ago` : new Date(iso).toLocaleDateString();
};

/** The nozzles a printer has (sizes and types), the installed one first. */
function nozzlesOf(ws: Workshop, c: Companion) {
  const cat = c.catalog_id ? ws.catalog?.printers.find((p) => p.id === c.catalog_id) : undefined;
  const gear = gearOf(c, cat).filter((g) => g.kind === "nozzle" && g.size);
  const inst = installedNozzles(c, gearOf(c, cat))[0];
  const list = [...gear].sort((a, b) => Number(b.id === inst) - Number(a.id === inst));
  return list.length ? list.map((g) => ({ size: g.size!, type: g.type, installed: g.id === inst })) : [{ size: 0.4, type: undefined as string | undefined, installed: true }];
}

/** How far one filament is attuned on one printer: "Attuned 3 days ago", "Partly attuned", or nothing yet. */
export function attuneStatus(all: StoredRecord<AttunementRecord>[], reagent: string, companion: string): { label: string; state: "done" | "part" | "none"; at?: string } {
  const recs = all.filter((a) => a.record.reagent === reagent && a.record.companion === companion);
  const fields = new Set(recs.flatMap((a) => Object.keys(a.record.current ?? {})));
  if (!fields.size) return { label: "Attune", state: "none" };
  const at = recs.map((a) => lastAt(a.record)).sort().at(-1) ?? "";
  const core = ["flow_ratio", "pressure_advance"].every((f) => fields.has(f));
  return { label: core ? `Attuned ${ago(at)}` : "Partly attuned", state: core ? "done" : "part", at };
}

/**
 * Attune (Presets stage 4): one filament, per printer and nozzle. Each value
 * shows when it was set and at which level; Attune runs SpoolBook's test or
 * walks you through the slicer's own tool. The attuned values are what Cast
 * and Print use by default.
 */
export default function AttuneView(props: { reagent: string }) {
  const ws = useWorkshop();
  const all = useAttunements();
  const [calibrate, setCalibrate] = useState<{ companion: string; nozzle: number } | null>(null);
  const r = ws.reagentById.get(props.reagent)?.reagent;
  const recFor = (cid: string, size: number, type?: string) => all.find((a) => a.record.id === attuneId(cid, props.reagent, size, type) && a.record.companion === cid) ?? all.find((a) => a.record.companion === cid && a.record.reagent === props.reagent && a.record.nozzle_size === size);
  /** A printer-level value from any nozzle's record, the latest. */
  const printerValue = (cid: string, f: AttuneField) => {
    const recs = all.filter((a) => a.record.companion === cid && a.record.reagent === props.reagent && a.record.current?.[f] !== undefined).sort((a, b) => lastAt(b.record).localeCompare(lastAt(a.record)));
    return recs[0];
  };
  const when = (rec: StoredRecord<AttunementRecord> | undefined, f: AttuneField) => [...(rec?.record.history ?? [])].reverse().find((h) => h.field === f)?.at ?? "";

  return (
    <div className="attune-view">
      <p className="small muted" style={{ marginTop: 0 }}>
        Attune {r ? `${r.brand} ${r.name}` : "this filament"} for each printer and nozzle. Flow ratio, pressure advance, max flow and retraction belong to the nozzle; temperature holds for any nozzle on that printer. Attuned values go into this filament's presets by default when you Cast or Print, and variants (Fast, High quality…) build on them.
      </p>
      {!ws.companions.length && <div className="notice">Add a printer first (My printers).</div>}
      {ws.companions.map(({ record: c }) => (
        <section key={c.id} className="card attune-printer">
          <h3 style={{ margin: "0 0 6px" }}>{c.nickname}</h3>
          {nozzlesOf(ws, c).map((n) => {
            const rec = recFor(c.id, n.size, n.type);
            const label = `${n.size} mm${n.type ? ` ${nozzleTypeLabel(n.type)}` : ""}${n.installed ? " · installed" : ""}`;
            return (
              <div key={`${n.size}-${n.type ?? ""}`} className="attune-nozzle">
                <div className="attune-nozzle-head">
                  <b>{label}</b>
                  <span style={{ flex: 1 }} />
                  <button className="btn small primary" disabled={!ws.status?.library} onClick={() => setCalibrate({ companion: c.id, nozzle: n.size })}>
                    {rec ? "Attune again…" : "Attune…"}
                  </button>
                </div>
                <table className="attune-table">
                  <tbody>
                    {FIELDS.map((f) => {
                      const own = rec?.record.current?.[f.id];
                      const shared = own === undefined && PRINTER_LEVEL.includes(f.id) ? printerValue(c.id, f.id) : undefined;
                      const v = own ?? shared?.record.current?.[f.id];
                      const at = when(own !== undefined ? rec : shared, f.id);
                      return (
                        <tr key={f.id} className={v === undefined ? "unset" : ""}>
                          <td>{f.label}</td>
                          <td className="mono">{v === undefined ? "—" : fmtField(f.id, v)}</td>
                          <td className="small muted">{v === undefined ? "not attuned" : `${ago(at)}${shared ? `, from the ${shared.record.nozzle_size} mm nozzle` : ""}`}</td>
                          <td className="small muted">{levelOf(f.id)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
          })}
        </section>
      ))}
      <AttunementCard reagent={props.reagent} />
      {calibrate && <CalibrateDialog companion={calibrate.companion} reagent={props.reagent} nozzle={calibrate.nozzle} onClose={() => setCalibrate(null)} />}
    </div>
  );
}
