import { createContext, useContext, useState, type ReactNode } from "react";
import { api } from "../api";
import { addJournal } from "../ledger";
import type { SpoolRec } from "../spools";
import type { JournalEntry, SpoolRecord } from "../types";
import type { Workshop } from "../workshop";

/**
 * The trail: what you did since you started scanning, one line per step,
 * each its own Journal entry with an Undo (spec §6e, "Scan, thing first").
 */
export interface TrailStep {
  text: string;
  /** Puts things back and takes the Journal entry out. Missing: this step can't be undone here. */
  undo?: (ws: Workshop) => Promise<void>;
}

interface Shown extends TrailStep {
  key: number;
  undone?: boolean;
}

/** A spool the short way: "PETG Basic Black #12". */
export function spoolShort(ws: Workshop, s: SpoolRec | SpoolRecord): string {
  const r: SpoolRecord = "path" in s ? (s as SpoolRec).record : (s as SpoolRecord);
  const f = ws.reagentById.get(r.reagent_id)?.reagent;
  const no = r.id.match(/-(\d+)$/)?.[1];
  return `${f ? f.name : r.reagent_id} ${r.color}${no ? ` #${no}` : ""}`.replace(/\s+/g, " ").trim();
}

/** Copies of spools as they are now, to put back on Undo. */
export const snap = (list: SpoolRec[]): SpoolRecord[] => list.map((s) => JSON.parse(JSON.stringify(s.record)) as SpoolRecord);

/** Puts spools back exactly as they were in `before`. */
export async function restoreSpools(ws: Workshop, before: SpoolRecord[]): Promise<void> {
  for (const b of before) {
    const now = ws.spools.find((x) => x.record.id === b.id);
    if (now) await api.saveRecord("spool", b, now.path, now.version);
  }
}

/**
 * Writes the Journal entries for a step (one per spool) and returns the step
 * with an Undo that runs `back` and takes the entries out again. A Journal
 * that can't be written never stops the step itself.
 */
export async function journalStep(text: string, entries: { text: string; links: JournalEntry["links"] }[], back?: (ws: Workshop) => Promise<void>): Promise<TrailStep> {
  const saved: { path: string; version: string }[] = [];
  for (const e of entries) {
    try {
      saved.push(await addJournal(e));
    } catch {
      /* the step happened; only its Journal line is missing */
    }
  }
  return {
    text,
    undo: back
      ? async (ws) => {
          await back(ws);
          for (const j of saved) await api.deleteRecord(j.path, j.version).catch(() => {});
        }
      : undefined,
  };
}

/** The Journal links for a spool. */
export const spoolLinks = (s: SpoolRecord): JournalEntry["links"] => ({ spool: s.id, reagent: s.reagent_id, color: s.color, companion: s.location?.companion, feed: s.location?.feed });

/** What the guided screens show at the top while a trail is going. */
export const TrailSlot = createContext<ReactNode>(null);
export const useTrailSlot = () => useContext(TrailSlot);

/** The trail's steps and the list that shows them. */
export function useTrail(getWs: () => Workshop) {
  const [steps, setSteps] = useState<Shown[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const add = (s: TrailStep) => setSteps((x) => [...x, { ...s, key: Date.now() + Math.random() }]);
  const undo = async (key: number) => {
    const s = steps.find((x) => x.key === key);
    if (!s?.undo || s.undone) return;
    setBusy(key);
    setError(null);
    try {
      await s.undo(getWs());
      await getWs().reload();
      setSteps((x) => x.map((y) => (y.key === key ? { ...y, undone: true } : y)));
    } catch (e) {
      setError(`Couldn't undo that: ${String(e).replace(/^Error: /, "")}`);
    } finally {
      setBusy(null);
    }
  };
  const view = steps.length ? (
    <div className="trail" aria-label="What you did">
      {steps.map((s) => (
        <div key={s.key} className={`trail-step ${s.undone ? "undone" : ""}`}>
          <span className="trail-mark">{s.undone ? "↶" : "✓"}</span>
          <span className="trail-text">{s.text}</span>
          {s.undo && !s.undone && (
            <button className="linkish small" disabled={busy !== null} onClick={() => undo(s.key)}>
              {busy === s.key ? "Undoing…" : "Undo"}
            </button>
          )}
          {s.undone && <span className="small muted">undone</span>}
        </div>
      ))}
      {error && <div className="small trail-error">{error}</div>}
    </div>
  ) : null;
  return { add, view, count: steps.length };
}
