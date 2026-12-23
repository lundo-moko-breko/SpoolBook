import { portal } from "./portal";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { SpoolRecord } from "../types";
import { useWorkshop } from "../workshop";
import Spool from "./Spool";
import LabelChip from "./LinkLabel";
import { assignLabel, formerLabels, labelOf, showCode } from "../labels";
import { deleteSpool, feedOf, spoolColor, spoolNo, spoolState, updateSpool, useUpSpool, type SpoolRec } from "../spools";
import type { JournalIssue } from "../types";
import { addJournal, addWeighing, ISSUES, looksLikeKg, parseGrams, money, perKg, priceCheck, SEVERITY, spoolPrice } from "../ledger";
import JournalPanel from "./Journal";
import WeighDialog, { WeighHistory } from "./Weigh";
import FilamentPicker from "./FilamentPicker";
import { addFromBarcode } from "../pages/Scan";
import type { ResolvedReagent } from "../types";
import RuneDialog from "./RuneDialog";
import { FORMAT_LABEL, type RuneFormat } from "../runes";
import { linkChip, retireRune } from "../runeSpool";
import { native } from "../native";
import CloseX from "./CloseX";
import { useLoreContext } from "../loreContext";
import { useLatestSensors } from "./Sensors";
import { capabilities, conditionsFor, formatConditionsLine, placeCapabilities, spoolFeedWarnings } from "../places.pure";

type Draft = Record<string, string>;
const NUMS = ["weight_g", "spool_weight_g", "remaining_g", "price"] as const;
const TEXTS = ["color", "spool_kind", "gtin", "lot", "store", "notes"] as const;
const DATES = ["added", "purchased", "opened", "dried", "emptied"] as const;

const draftOf = (r: SpoolRecord): Draft =>
  Object.fromEntries([...NUMS, ...TEXTS, ...DATES].map((k) => [k, r[k] === undefined || r[k] === null ? "" : String(r[k])]));

/** Everything about one spool, editable. */
export default function SpoolDetail(props: { id: string; onClose: () => void }) {
  const ws = useWorkshop();
  const s = ws.spools.find((x) => x.record.id === props.id);
  const [draft, setDraft] = useState<Draft>(() => (s ? draftOf(s.record) : {}));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [usingUp, setUsingUp] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [weighing, setWeighing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [moveTo, setMoveTo] = useState<{ r: ResolvedReagent; color: string } | null>(null);
  const [writingRune, setWritingRune] = useState(false);
  // A weighing saved from here changes the record: show its new values.
  useEffect(() => {
    if (s) setDraft(draftOf(s.record));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.version]);
  const spoolReagent = s ? ws.reagentById.get(s.record.reagent_id)?.reagent : undefined;
  useLoreContext(
    s
      ? {
          kind: "spool",
          id: s.record.id,
          label: `${spoolReagent ? `${spoolReagent.brand} ${spoolReagent.name}` : s.record.reagent_id} · ${s.record.color}`,
        }
      : null,
  );
  const latestSensors = useLatestSensors();
  if (!s) return null;
  const r = s.record;
  const reagent = ws.reagentById.get(r.reagent_id)?.reagent;
  const target = { kind: "spool" as const, id: r.id };
  const tickets = ws.tickets.map((t) => t.record);
  const storageUnits = ws.catalog?.storage_units;
  const cond = conditionsFor(r, {
    places: ws.places.map((p) => p.record),
    companions: ws.companions.map((c) => c.record),
    sensors: latestSensors,
    tickets,
    storageUnits,
    reagent,
  });
  const loadedComp = r.location?.companion ? ws.companions.find((c) => c.record.id === r.location!.companion)?.record : undefined;
  const loadedFeed = loadedComp ? feedOf(loadedComp, r.location?.feed) : undefined;
  const feedWarnings = loadedFeed ? spoolFeedWarnings({ spool_kind: (draft.spool_kind || r.spool_kind) as SpoolRecord["spool_kind"], weight_g: Number(draft.weight_g) || r.weight_g, spool_dia_mm: r.spool_dia_mm, spool_width_mm: r.spool_width_mm }, loadedFeed, storageUnits) : [];
  const dryCheck = (() => {
    if (loadedComp && loadedFeed) {
      const res = capabilities(loadedComp, loadedFeed, { tickets, storageUnits }).can_dry_for(reagent, r.location?.slot);
      return res.status === "disabled" || res.status === "too_cool" || res.status === "cannot_dry" ? res.reason : null;
    }
    if (r.location?.place) {
      const pl = ws.places.find((p) => p.record.id === r.location!.place)?.record;
      if (pl && (pl.kind === "dryer" || pl.can_dry)) {
        const res = placeCapabilities(pl, { tickets, storageUnits }).can_dry_for(reagent);
        return res.status === "disabled" || res.status === "too_cool" ? res.reason : null;
      }
    }
    return null;
  })();
  const former = formerLabels(ws.labels, target);
  const changed = JSON.stringify(draft) !== JSON.stringify(draftOf(r));
  const set = (k: string, v: string) => setDraft({ ...draft, [k]: v });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const patch: Partial<SpoolRecord> = {};
      const drop: (keyof SpoolRecord)[] = [];
      for (const k of [...NUMS, ...TEXTS, ...DATES]) {
        const v = draft[k].trim();
        if (!v) {
          if (k !== "color") drop.push(k);
          continue;
        }
        if ((NUMS as readonly string[]).includes(k)) {
          const n = k === "price" ? Number(v) : parseGrams(v);
          if (!Number.isFinite(n) || n < 0) throw new Error(k === "price" ? "The price needs to be a number, 0 or more" : `${k.replace(/_g$/, "").replace("_", " ")} needs to be grams, 0 or more`);
          (patch as Record<string, unknown>)[k] = n;
        } else (patch as Record<string, unknown>)[k] = v;
      }
      await updateSpool(s, patch, drop);
      await ws.reload();
      props.onClose();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  /** Added by mistake: removes the spool completely (Used up is for one that's finished). */
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await deleteSpool(s);
      await ws.reload();
      props.onClose();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      setBusy(false);
    }
  };

  /** Points this spool at another filament, keeping its slot, weight, labels and history. */
  const changeFilament = async () => {
    if (!moveTo) return;
    setBusy(true);
    setError(null);
    try {
      const c = moveTo.r.reagent.colors?.find((x) => x.name === moveTo.color);
      await addFromBarcode(ws, moveTo.r, moveTo.color, c?.hex ?? c?.hexes?.[0], 0, undefined, {}, c?.hexes ? { hexes: c.hexes, pattern: c.pattern } : undefined);
      await updateSpool(s, { reagent_id: moveTo.r.id, color: moveTo.color }, ["hex"]);
      await ws.reload();
      setMoveTo(null);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  function priceHint() {
    const sp = spoolPrice(ws, r);
    const kg = perKg(sp.price, r.weight_g ?? 1000);
    if (sp.price === undefined) return "Blank uses the filament's usual price, if you set one";
    if (sp.seen) return `Blank uses the ${sp.seen}: ${money(sp.price, ws.currency)}, ${money(kg, ws.currency)} per kg`;
    return `${sp.usual ? `Usual price ${money(sp.price, ws.currency)}. ` : ""}${money(kg, ws.currency)} per kg`;
  }

  const field = (k: string, label: string, type = "text", hint?: string) => (
    <label className="field">
      {label}
      <input type={type === "number" && k.endsWith("_g") ? "text" : type} inputMode={type === "number" ? "decimal" : undefined} value={draft[k]} onChange={(e) => set(k, e.target.value)} />
      {hint && <span className="from">{hint}</span>}
    </label>
  );

  return portal(
    <div className="overlay center" onClick={props.onClose}>
      <div className="modal spool-detail" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <div className="spool-detail-head">
          <Spool color={spoolColor(ws.stash, r)} size={64} traits={reagent?.traits} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 style={{ margin: 0 }}>
              {r.color} <span className="muted">#{spoolNo(r)}</span>
            </h2>
            <div className="muted">
              {reagent ? `${reagent.brand} ${reagent.name}` : r.reagent_id}{" "}
              <button className="linkish small" onClick={() => setPicking(true)}>Change filament…</button>
            </div>
            {moveTo && (
              <div className="notice small" style={{ marginTop: 6 }}>
                Change to <b>{moveTo.r.reagent.brand} {moveTo.r.reagent.name}</b>, color{" "}
                <select value={moveTo.color} onChange={(e) => setMoveTo({ ...moveTo, color: e.target.value })}>
                  {!moveTo.r.reagent.colors?.some((c) => c.name === moveTo.color) && <option value={moveTo.color}>{moveTo.color}</option>}
                  {(moveTo.r.reagent.colors ?? []).filter((c) => !c.discontinued).map((c) => <option key={c.name}>{c.name}</option>)}
                </select>
                . The slot, weight, labels and history stay with the spool.{" "}
                <button className="btn small-btn" disabled={busy} onClick={changeFilament}>Change it</button>{" "}
                <button className="linkish small" onClick={() => setMoveTo(null)}>Cancel</button>
              </div>
            )}
            <div className="small">{spoolState(r, ws.companions, ws.places)}</div>
            {!r.emptied && <div className="small conditions-line">{formatConditionsLine(cond)}</div>}
            {!r.emptied && cond.rh_warning && <div className="small warn-text">⚠ {cond.rh_warning}</div>}
            {feedWarnings.map((w) => <div key={w} className="small warn-text">⚠ {w}</div>)}
            {dryCheck && <div className="small warn-text">⚠ {dryCheck}</div>}
            <div className="small" style={{ marginTop: 4 }}>
              Label: <LabelChip target={target} />
              {former.length > 0 && <span className="muted"> · before: {former.map((l) => showCode(l.record.id)).join(", ")}</span>}
            </div>
            <div className="small" style={{ marginTop: 4 }}>
              NFC tag:{" "}
              {(() => {
                const cur = (r.runes ?? []).find((x) => !x.removed);
                // Chips linked to this spool that SpoolBook didn't write: a maker's own tag (Anycubic, Bambu...) or one linked by hand.
                const linked = ws.labels
                  .filter((l) => l.record.target?.kind === "spool" && l.record.target.id === r.id)
                  .flatMap((l) => (l.record.aliases ?? []).filter((a) => /^nfc:/i.test(a)).map((a) => ({ l, uid: a.slice(4).toUpperCase() })))
                  .filter((x) => x.uid !== cur?.uid.toUpperCase());
                const unlink = (x: (typeof linked)[number]) => (
                  <button
                    className="linkish small"
                    disabled={busy}
                    title="This chip stops opening this spool. Nothing on the chip changes."
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await assignLabel(x.l, undefined);
                        await ws.reload();
                      } catch (e) {
                        setError(String(e).replace(/^Error: /, ""));
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Unlink
                  </button>
                );
                const linkedLine = linked.map((x) => (
                  <span key={x.uid}>
                    {" · "}also chip {x.uid} {unlink(x)}
                  </span>
                ));
                if (!cur && linked.length)
                  return (
                    <>
                      chip {linked[0].uid} linked (its own tag): tapping it opens this spool {unlink(linked[0])}
                      {linkedLine.slice(1)}
                    </>
                  );
                return cur ? (
                  <>
                    {FORMAT_LABEL[cur.format as RuneFormat] ?? cur.format} on {cur.chip ?? "a chip"}, written {cur.written.slice(0, 10)}{" "}
                    <button className="linkish small" onClick={() => setWritingRune(true)}>Rewrite…</button>{" "}
                    <button
                      className="linkish small"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await retireRune(ws, s);
                          await ws.reload();
                        } catch (e) {
                          setError(String(e).replace(/^Error: /, ""));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Lost or removed
                    </button>
                    {linkedLine}
                  </>
                ) : (
                  <>
                    <span className="muted">none</span> {ws.workflow.nfc && <button className="linkish small" onClick={() => setWritingRune(true)}>Write a tag…</button>}
                    {native() && (
                      <>
                        {" "}
                        <button
                          className="linkish small"
                          disabled={busy}
                          title="Tap the spool's own chip (an Anycubic tag, or any NFC sticker) so tapping it opens this spool. Nothing on the chip changes."
                          onClick={async () => {
                            setBusy(true);
                            try {
                              const t = await native()!.readTag();
                              if (!t.cancelled && t.uid) {
                                await linkChip(ws, r, t.uid);
                                await ws.reload();
                              }
                            } catch (e) {
                              setError(String(e).replace(/^Error: /, ""));
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          Link its chip
                        </button>
                      </>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
        </div>

        <div className="spool-detail-grid">
          {field("color", "Color")}
          <label className="field">
            Spool body
            <select value={draft.spool_kind} onChange={(e) => set("spool_kind", e.target.value)}>
              <option value="">Not set</option>
              <option value="plastic">Plastic</option>
              <option value="cardboard">Cardboard</option>
              <option value="metal">Metal</option>
              <option value="other">Other</option>
            </select>
            <span className="from">Some feed units (like QIDI Box) refuse cardboard spools.</span>
          </label>
          {field("lot", "Lot or batch", "text", "Printed on the box or spool, if any")}
          {field("price", `Price paid (${ws.currency})`, "number", priceHint())}
          {(() => {
            const w = draft.price ? priceCheck(ws, Number(draft.price), Number(draft.weight_g) || r.weight_g, r.reagent_id, r.id) : undefined;
            return w ? <div className="small warn-text">{w}</div> : null;
          })()}
          {field("store", "Bought from")}
          {field("purchased", "Bought on", "date")}
          {field("weight_g", "Filament on a full spool (g)", "number")}
          {field("spool_weight_g", "Empty spool (g)", "number", (() => {
            const fix = looksLikeKg(parseGrams(draft.spool_weight_g), "tare");
            return fix !== undefined ? `Very light for a spool. Did you mean ${fix} g?` : undefined;
          })())}
          {field("remaining_g", "Filament left (g)", "number", "Blank = not weighed yet")}
          {field("gtin", "Barcode", "text")}
          {field("added", "Added", "date")}
          {field("opened", "Opened", "date")}
          {field("dried", "Last dried", "date")}
          {field("emptied", "Used up", "date", r.emptied ? "Clear it to put the spool back" : undefined)}
        </div>
        <label className="field">
          Notes
          <textarea rows={4} value={draft.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Anything about this spool: tangles, brittle ends, how it printed…" />
          <span className="from">Kept with this spool. For problems you want to compare across filaments and printers, add a Journal entry below.</span>
        </label>
        <div className="spool-detail-section">
          <div className="journal-head">
            <h3 style={{ margin: 0 }}>Weighings</h3>
            {!r.emptied && ws.workflow.weigh !== "off" && <button className="btn small-btn" disabled={changed} onClick={() => setWeighing(true)} title={changed ? "Save or undo your changes first" : undefined}>Weigh…</button>}
          </div>
          <WeighHistory spool={s} />
        </div>
        <div className="spool-detail-section">
          <JournalPanel
            filter={{ spool: r.id }}
            links={{ reagent: r.reagent_id, color: r.color, spool: r.id, companion: r.location?.companion, feed: r.location?.companion ? feedOf(ws.companions.find((c) => c.record.id === r.location?.companion)?.record, r.location?.feed).id : undefined }}
          />
        </div>
        {error && <div className="notice error">{error}</div>}
        <div className="modal-foot">
          {!r.emptied && (
            <button className="btn" disabled={busy || changed} onClick={() => setUsingUp(true)} title={changed ? "Save or undo your changes first" : undefined}>
              Used up…
            </button>
          )}
          {deleting ? (
            <span className="labels-ask">
              <span className="small">Delete it as if it was never added? (Finished with it? Use Used up instead.)</span>
              <button className="btn danger" disabled={busy} onClick={remove}>Delete</button>
              <button className="btn" onClick={() => setDeleting(false)}>Keep</button>
            </span>
          ) : (
            <button className="btn" disabled={busy || changed} onClick={() => setDeleting(true)} title="Added by mistake: remove it completely. Its label goes back to blank.">Delete…</button>
          )}
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={props.onClose}>{changed ? "Cancel" : "Close"}</button>
          <button className="btn primary" disabled={busy || !changed} onClick={save}>Save</button>
        </div>
      </div>
      {picking && (
        <FilamentPicker
          title="Which filament is this spool?"
          onClose={() => setPicking(false)}
          onPick={(x) => { setPicking(false); setMoveTo({ r: x, color: x.reagent.colors?.length === 1 ? x.reagent.colors[0].name : r.color }); }}
        />
      )}
      {writingRune && <RuneDialog spool={s} onClose={() => setWritingRune(false)} />}
      {weighing && <WeighDialog spool={s} step={r.opened ? "check" : "opened"} onClose={() => setWeighing(false)} />}
      {usingUp && <UsedUpDialog spool={s} onClose={(done) => { setUsingUp(false); if (done) props.onClose(); }} />}
    </div>
  );
}

/** Closes out a spool: an optional note, and what happens to its label. */
export function UsedUpDialog(props: { spool: SpoolRec; onClose: (done: boolean) => void }) {
  const ws = useWorkshop();
  const s = props.spool;
  const label = labelOf(ws.labels, { kind: "spool", id: s.record.id });
  const [note, setNote] = useState("");
  const [freeLabel, setFreeLabel] = useState(false);
  const [issue, setIssue] = useState<JournalIssue | "">("");
  const [severity, setSeverity] = useState(1);
  const [empty, setEmpty] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reagent = ws.reagentById.get(s.record.reagent_id)?.reagent;

  const done = async () => {
    setBusy(true);
    setError(null);
    try {
      // Where it was, for spotting printer and feed patterns in the Journal.
      const loc = s.record.location;
      const c = loc?.companion ? ws.companions.find((x) => x.record.id === loc.companion)?.record : undefined;
      await useUpSpool(s, note);
      if (empty.trim() && Number(empty) >= 0) {
        const fresh = (await api.listRecords<SpoolRecord>("spool")).records.find((x) => x.record.id === s.record.id);
        if (fresh) await addWeighing(fresh, "used_up", Number(empty));
      }
      if (issue) {
        await addJournal({
          text: note,
          issue,
          severity: severity as 1 | 2 | 3,
          links: { reagent: s.record.reagent_id, color: s.record.color, spool: s.record.id, companion: c?.id, feed: c ? feedOf(c, loc?.feed).id : undefined },
        });
      }
      if (label && freeLabel) await assignLabel(label, undefined);
      await ws.reload();
      props.onClose(true);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      setBusy(false);
    }
  };

  return portal(
    <div className="overlay center" onClick={(e) => { e.stopPropagation(); props.onClose(false); }}>
      <div className="modal used-up" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Used up</h2>
        <div>
          {reagent ? `${reagent.brand} ${reagent.name}` : s.record.reagent_id} {s.record.color} <span className="muted">#{spoolNo(s.record)}</span>
        </div>
        <label className="field" style={{ marginTop: 12 }}>
          A closing note (optional)
          <textarea rows={3} autoFocus value={note} onChange={(e) => setNote(e.target.value)} placeholder="Tangled near the end, went brittle, printed great…" />
          <span className="from">Added to the spool's notes with today's date.</span>
        </label>
        <div className="journal-form-row">
          <select value={issue} onChange={(e) => setIssue(e.target.value as JournalIssue | "")} aria-label="Any trouble">
            <option value="">No trouble</option>
            <optgroup label="It had an issue">
              {ISSUES.map((i) => (
                <option key={i.id} value={i.id}>{i.label}</option>
              ))}
            </optgroup>
          </select>
          {issue && (
            <select value={severity} onChange={(e) => setSeverity(Number(e.target.value))} aria-label="How bad">
              {[1, 2, 3].map((n) => (
                <option key={n} value={n}>{SEVERITY[n]}</option>
              ))}
            </select>
          )}
        </div>
        {issue && <div className="from small muted">Saved in the Journal with this filament{s.record.location?.companion ? " and the printer it was in" : ""}.</div>}
        {ws.workflow.weigh !== "off" && ws.workflow.weigh_empty && <label className="field" style={{ marginTop: 8 }}>
          Empty spool weight (g, optional)
          <input type="number" min={0} step="any" inputMode="decimal" value={empty} onChange={(e) => setEmpty(e.target.value)} placeholder={s.record.spool_weight_g !== undefined ? `last known ${s.record.spool_weight_g}` : "put it on a scale"} style={{ maxWidth: 200 }} />
          <span className="from">Makes "grams left" accurate for the next spools of this kind.</span>
        </label>}
        {label && (
          <div className="field">
            Its label {showCode(label.record.id)}
            <label className="check">
              <input type="radio" checked={!freeLabel} onChange={() => setFreeLabel(false)} /> Throwing the spool away: retire the label with it
            </label>
            <label className="check">
              <input type="radio" checked={freeLabel} onChange={() => setFreeLabel(true)} /> Keeping the spool for a refill: free the label to reuse
            </label>
            <span className="from">Either way a retired label can still be linked to something new later; the spool's history keeps its code.</span>
          </div>
        )}
        {error && <div className="notice error">{error}</div>}
        <div className="modal-foot">
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={() => props.onClose(false)}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={done}>Mark used up</button>
        </div>
      </div>
    </div>
  );
}
