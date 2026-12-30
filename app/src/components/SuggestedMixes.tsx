import { useMemo, useState } from "react";
import type { Companion } from "../types";
import { useWorkshop } from "../workshop";
import { feedsOf, isAt, slotLabel, spoolColor } from "../spools";
import { colorHex, isMulticolor, multiHexes } from "../colors";
import { mixSupport, shareWords } from "../mixing/mix";
import {
  closestMix,
  hasMixableSlots,
  suggestMixes,
  type LoadedSlot,
  type SuggestedMix,
} from "../mixing/suggest";
import { slicersFor, useSlicers } from "./PrinterSlicers";

const OTHER_MIX_RE = /snapmaker|creality|prusa/i;
const isOtherMixSlicer = (s: { id: string; name: string }) =>
  OTHER_MIX_RE.test(s.id) || OTHER_MIX_RE.test(s.name);
const isCoreMixSlicer = (s: { id: string }) =>
  s.id === "orcaslicer" || s.id === "bambu-studio";
const slicerLabel = (s: { name: string; version: string | null }) =>
  `${s.name}${s.version ? ` ${s.version}` : ""}`;

function MixCard(props: { mix: SuggestedMix; showMaterial: boolean }) {
  const { mix, showMaterial } = props;
  return (
    <div className="mix-item">
      <span
        className="mix-swatch"
        style={{ backgroundColor: mix.color }}
        aria-hidden="true"
      />
      <div className="mix-body">
        <div className="mix-head">
          <strong className="mix-shares">{shareWords(mix.shares)}</strong>
          {showMaterial && <span className="tag">{mix.material}</span>}
          <span className="muted small mono">{mix.color}</span>
        </div>
        <div className="mix-slots small">
          {mix.slots.map((s, i) => (
            <span key={s.slot} className="mix-slot-entry">
              <span
                className="swatch-dot mix-slot-dot"
                style={{ backgroundColor: s.hex }}
                aria-hidden="true"
              />
              <span>
                {s.slotLabel ?? `Slot ${s.slot}`}: {s.name}
              </span>
              {i < mix.slots.length - 1 ? <span className="muted"> + </span> : null}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Suggested 2- and 3-filament color mixes from what is currently loaded on a printer. */
export default function SuggestedMixes(props: { companion: Companion }) {
  const c = props.companion;
  const ws = useWorkshop();
  const allSlicers = useSlicers();
  const [targetHex, setTargetHex] = useState("#5B8E7D");
  const [hasPicked, setHasPicked] = useState(false);

  // Extract loaded slots in deterministic feed/slot order using existing page data only.
  const { slots, slotKey } = useMemo(() => {
    const feeds = feedsOf(c);
    const out: LoadedSlot[] = [];
    const parts: string[] = [];
    let globalSlot = 0;

    for (const f of feeds) {
      for (let i = 1; i <= f.slots; i++) {
        globalSlot++;
        const s = ws.spools.find((x) => !x.record.emptied && isAt(x.record, c, f.id, i));
        if (!s) continue;
        const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
        const col = spoolColor(ws.stash, s.record);
        const hex = colorHex(col) ?? "";
        const hexes = multiHexes(col) ?? undefined;
        const multicolor = Boolean(hexes || isMulticolor(col.name));
        const mat = r?.material || r?.family || "";
        const support = Boolean(r?.support_role || r?.soluble);
        const traits = r?.traits;
        const filamentName = r?.name;
        const label = slotLabel(c, f.id, i) || (f.slots > 1 ? `Slot ${i}` : f.name);
        const name = s.record.color || col.name;

        out.push({
          slot: globalSlot,
          name,
          material: mat,
          hex,
          colorName: col.name,
          hexes,
          multicolor,
          support,
          traits,
          filamentName,
          slotLabel: label,
        });
        parts.push(
          `${globalSlot}|${name}|${mat}|${hex}|${multicolor ? 1 : 0}|${support ? 1 : 0}|${(traits ?? []).join(",")}|${filamentName ?? ""}|${label}`,
        );
      }
    }
    return { slots: out, slotKey: parts.join(";") };
  }, [c, ws.spools, ws.reagentById, ws.stash]);

  // Recompute suggestions only when the loaded slots actually change.
  const { mixable, mixes, multiMaterial } = useMemo(() => {
    const ok = hasMixableSlots(slots);
    if (!ok) return { mixable: false, mixes: [] as SuggestedMix[], multiMaterial: false };
    const list = suggestMixes(slots, 8);
    const mats = new Set(list.map((m) => m.material));
    return { mixable: true, mixes: list, multiMaterial: mats.size > 1 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slotKey]);

  const closest = useMemo(() => {
    if (!mixable || !hasPicked) return null;
    return closestMix(slots, targetHex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slotKey, mixable, hasPicked, targetHex]);

  // Check whether this printer's slicer supports mixed filaments.
  const slicerNote = useMemo(() => {
    const list = slicersFor(c, allSlicers);
    if (list.length === 0) {
      return "Printing mixed filaments requires OrcaSlicer 2.5+ or Bambu Studio 2.5.3+ (slicer version not known here).";
    }
    const results = list.map((s) => ({ s, sup: mixSupport(s) }));
    const supported = results.filter((r) => r.sup === "yes");
    if (supported.length > 0) {
      if (supported.length === results.length) return null;
      return `Use ${slicerLabel(supported[0].s)} for mixed filaments.`;
    }
    if (results.some((r) => isOtherMixSlicer(r.s))) {
      return "SpoolBook's mixes are for OrcaSlicer 2.5+ or Bambu Studio 2.5.3+.";
    }
    const oldCore = results.find((r) => r.sup === "no" && isCoreMixSlicer(r.s));
    if (oldCore) {
      return `${slicerLabel(oldCore.s)} can't print mixed filaments: requires OrcaSlicer 2.5+ or Bambu Studio 2.5.3+.`;
    }
    if (results.some((r) => r.sup === "no")) {
      return "SpoolBook's mixes are for OrcaSlicer 2.5+ or Bambu Studio 2.5.3+.";
    }
    return "Printing mixed filaments requires OrcaSlicer 2.5+ or Bambu Studio 2.5.3+ (installed slicer version not known).";
  }, [c, allSlicers]);

  if (!mixable) {
    return (
      <p className="muted small suggested-mixes-none">
        Load at least two solid-color spools of the same material to see suggested color mixes.
      </p>
    );
  }

  return (
    <details className="card suggested-mixes">
      <summary className="suggested-mixes-summary">
        <span className="suggested-mixes-title">Suggested color mixes</span>
        <span className="muted small">
          {mixes.length > 0
            ? `${mixes.length} mix${mixes.length === 1 ? "" : "es"} from loaded spools`
            : "Match a target color"}
        </span>
      </summary>

      <div className="suggested-mixes-body">
        <p className="muted small suggested-mixes-note">
          These colors are estimates: real filament pigments, layer height, and lighting will change the printed result.
        </p>
        {slicerNote && <p className="small warn-text suggested-mixes-note">{slicerNote}</p>}

        {mixes.length > 0 ? (
          <div className="mix-grid">
            {mixes.map((m) => (
              <MixCard
                key={`${m.material}:${m.slots.map((s) => s.slot).join("-")}:${m.shares.join("-")}`}
                mix={m}
                showMaterial={multiMaterial}
              />
            ))}
          </div>
        ) : (
          <p className="muted small suggested-mixes-note">
            Loaded spools are already close in color, so no extra distinct mixes were suggested. You can still match a target color below.
          </p>
        )}

        <div className="mix-closest">
          <div className="mix-closest-bar">
            <label className="mix-picker-label">
              <span className="small">Closest mix to a color:</span>
              <input
                type="color"
                value={targetHex}
                aria-label="Target color for closest mix"
                onChange={(e) => {
                  setTargetHex(e.target.value.toUpperCase());
                  setHasPicked(true);
                }}
              />
              <span className="small mono">{targetHex}</span>
            </label>
            {!hasPicked ? (
              <button
                type="button"
                className="btn small-btn"
                onClick={() => setHasPicked(true)}
              >
                Find closest
              </button>
            ) : (
              <button
                type="button"
                className="btn small-btn"
                onClick={() => setHasPicked(false)}
              >
                Clear
              </button>
            )}
          </div>

          {closest && (
            <div className="mix-closest-result">
              {closest.loadedCloser && (
                <p className="small suggested-mixes-note">
                  <span
                    className="swatch-dot mix-slot-dot"
                    style={{ backgroundColor: closest.loadedCloser.slot.hex }}
                    aria-hidden="true"
                  />{" "}
                  <strong>Already loaded:</strong>{" "}
                  {closest.loadedCloser.slot.slotLabel ?? `Slot ${closest.loadedCloser.slot.slot}`}:{" "}
                  {closest.loadedCloser.slot.name} ({closest.loadedCloser.slot.hex}) is at least as close as any mix.
                </p>
              )}
              {closest.farOff && (
                <p className="small warn-text suggested-mixes-note">
                  Even the closest match is far from {targetHex} with the filaments currently loaded.
                </p>
              )}
              {closest.mix && <MixCard mix={closest.mix} showMaterial={multiMaterial} />}
            </div>
          )}
        </div>
      </div>
    </details>
  );
}
