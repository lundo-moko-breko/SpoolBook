import { useMemo, useState } from "react";
import { api } from "../api";
import {
  applyLevelToStash,
  DEFAULT_GUIDE_ANSWERS,
  detectCurrentLevel,
  getLevel,
  GUIDE_QUESTIONS,
  isMoistureSensitiveFamily,
  LEVELS,
  moveUpSuggestion,
  planLevelMove,
  suggestLevel,
  type GuideAnswers,
  type LevelId,
  type WeighAnswer,
} from "../level.pure";
import type { StashSettings } from "../types";
import { useWorkshop } from "../workshop";

/**
 * Guided 4-question chooser or side-by-side 4-option picker.
 * Shared between SetupWizard step 3 and Hub Settings › Library and What to track.
 */
export function LevelGuidePanel(props: {
  mode: "guided" | "manual";
  onModeChange: (mode: "guided" | "manual") => void;
  answers: GuideAnswers;
  onAnswersChange: (patch: Partial<GuideAnswers>) => void;
  selectedLevel: LevelId;
  onSelectLevel: (id: LevelId) => void;
  namePrefix?: string;
}) {
  const prefix = props.namePrefix ?? "level-guide";
  const suggestion = useMemo(() => suggestLevel(props.answers), [props.answers]);
  const suggestedDef = getLevel(suggestion.level);

  return (
    <div className="level-chooser">
      <div className="level-mode-bar">
        <div className="seg" role="tablist" aria-label="Choose how to pick a tracking option">
          <button
            type="button"
            role="tab"
            aria-selected={props.mode === "guided"}
            className={props.mode === "guided" ? "on" : ""}
            onClick={() => props.onModeChange("guided")}
          >
            Help me choose
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={props.mode === "manual"}
            className={props.mode === "manual" ? "on" : ""}
            onClick={() => props.onModeChange("manual")}
          >
            I'll choose myself
          </button>
        </div>
      </div>

      {props.mode === "guided" ? (
        <div className="level-questions">
          {GUIDE_QUESTIONS.map((q) => {
            // If they don't count individual spools, questions 2–4 don't change the suggestion.
            const disabled = q.id !== "countSpools" && !props.answers.countSpools;
            const currentVal =
              q.id === "weighSpools"
                ? props.answers.weighSpools
                : props.answers[q.id]
                  ? "yes"
                  : "no";
            return (
              <fieldset key={q.id} className={`level-q ${disabled ? "is-dim" : ""}`} disabled={disabled}>
                <legend>{q.prompt}</legend>
                <div className="level-q-opts">
                  {q.options.map((opt) => (
                    <label
                      key={opt.value}
                      className={`level-q-opt ${currentVal === opt.value ? "on" : ""}`}
                    >
                      <input
                        type="radio"
                        name={`${prefix}-${q.id}`}
                        value={opt.value}
                        checked={currentVal === opt.value}
                        disabled={disabled}
                        onChange={() => {
                          if (q.id === "weighSpools") {
                            props.onAnswersChange({ weighSpools: opt.value as WeighAnswer });
                          } else {
                            props.onAnswersChange({ [q.id]: opt.value === "yes" });
                          }
                        }}
                      />
                      <span>
                        <strong>{opt.label}</strong>
                        {opt.hint && <span className="small muted">{opt.hint}</span>}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}

          <div className="level-suggestion" role="status" aria-live="polite">
            <div className="level-suggestion-head">
              <span className="scope-badge library">Suggested for you</span>
              <strong>{suggestedDef.label}</strong>
            </div>
            <p className="small" style={{ margin: "4px 0 0" }}>{suggestion.reason}</p>
          </div>
        </div>
      ) : (
        <div className="level-cards" role="radiogroup" aria-label="Library tracking options">
          {LEVELS.map((lvl) => {
            const selected = props.selectedLevel === lvl.id;
            return (
              <label key={lvl.id} className={`level-card ${selected ? "on" : ""}`}>
                <div className="level-card-head">
                  <input
                    type="radio"
                    name={`${prefix}-manual`}
                    checked={selected}
                    onChange={() => props.onSelectLevel(lvl.id)}
                  />
                  <div>
                    <strong>{lvl.label}</strong>
                    <div className="small muted">{lvl.tagline}</div>
                  </div>
                </div>
                <ul className="level-tracks small">
                  {lvl.tracks.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Hub Settings › Library › How you keep track and Hub Settings › What to track › Start from:
 * - Shows which option this library is currently on (or "Your own mix" with nearest + diffs)
 * - Optional one-line gentle move-up nudge (Hub Settings › Library only, never a pop-up)
 * - Lets the user explore options (guided or side by side), previews what turns on,
 *   what turns off, that nothing is deleted, and clickable first steps to do,
 *   then applies it all with one button.
 */
export function LevelMoverSection(props: {
  /** Only true on Hub Settings › Library › How you keep track. */
  showNudge?: boolean;
  /** Compact heading when embedded inside Hub Settings › What to track. */
  compact?: boolean;
}) {
  const ws = useWorkshop();
  const stashRecord = ws.stashSettings?.record;
  const detected = useMemo(() => detectCurrentLevel(stashRecord), [stashRecord]);

  const [mode, setMode] = useState<"guided" | "manual">("manual");
  const [showGuide, setShowGuide] = useState(false);
  const [answers, setAnswers] = useState<GuideAnswers>(() => ({ ...DEFAULT_GUIDE_ANSWERS }));
  const [target, setTarget] = useState<LevelId | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appliedLabel, setAppliedLabel] = useState<string | null>(null);

  const stats = useMemo(() => {
    let colorCount = 0;
    let moistureSensitiveCount = 0;
    for (const s of ws.stash) {
      const resolved = ws.reagentById.get(s.record.reagent_id);
      const colors = s.record.colors?.length ? s.record.colors.length : 1;
      colorCount += colors;
      if (isMoistureSensitiveFamily(resolved?.reagent.family)) {
        moistureSensitiveCount += 1;
      }
    }
    return {
      colorCount,
      spoolCount: ws.spools.length,
      printerCount: ws.companions.length,
      moistureSensitiveCount,
    };
  }, [ws.stash, ws.spools, ws.companions, ws.reagentById]);

  const nudge = useMemo(
    () => (props.showNudge ? moveUpSuggestion(stashRecord, stats) : null),
    [props.showNudge, stashRecord, stats],
  );

  const plan = useMemo(
    () => (target ? planLevelMove(stashRecord, target) : null),
    [stashRecord, target],
  );

  const saveRecord = async (record: StashSettings) => {
    setBusy(true);
    setError(null);
    try {
      const s = ws.stashSettings;
      const saved = await api.saveRecord("setting", record, s?.path, s?.version);
      ws.patchRecord("setting", saved);
      return true;
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const applyTarget = async () => {
    if (!target || !plan || plan.isNoop) return;
    const next = applyLevelToStash(stashRecord, target);
    const ok = await saveRecord(next);
    if (ok) {
      setAppliedLabel(plan.to.label);
      setTarget(null);
      setShowGuide(false);
    }
  };

  const dismissNudge = async () => {
    const next: StashSettings = {
      ...(stashRecord ?? {}),
      id: "stash",
      level_nudge_dismissed: true,
    };
    await saveRecord(next);
  };

  return (
    <div className="level-mover">
      <div className="level-current-bar">
        <div className="level-current-main">
          <span className="small muted">Current option:</span>{" "}
          <strong>{detected.label}</strong>
          {detected.isCustom && (
            <span className="small muted"> (closest to {getLevel(detected.nearest).label})</span>
          )}
        </div>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            setShowGuide((v) => {
              const next = !v;
              if (next) {
                setMode("guided");
                setTarget(suggestLevel(answers).level);
              }
              return next;
            });
          }}
        >
          {showGuide ? "Hide chooser" : "Help me choose"}
        </button>
      </div>

      {detected.isCustom && detected.diffs.length > 0 && (
        <ul className="level-diffs small muted">
          {detected.diffs.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}

      {nudge && (
        <div className="level-nudge small" role="note">
          <span>{nudge.text}</span>
          <span className="level-nudge-actions">
            <button
              type="button"
              className="linkish"
              disabled={busy}
              onClick={() => {
                setTarget(nudge.target);
                setAppliedLabel(null);
              }}
            >
              {nudge.actionLabel}
            </button>
            <button
              type="button"
              className="linkish muted"
              disabled={busy}
              onClick={dismissNudge}
            >
              {nudge.dismissLabel}
            </button>
          </span>
        </div>
      )}

      {showGuide ? (
        <LevelGuidePanel
          mode={mode}
          onModeChange={(m) => {
            setMode(m);
            if (m === "guided") {
              setTarget(suggestLevel(answers).level);
            }
          }}
          answers={answers}
          onAnswersChange={(patch) => {
            const next = { ...answers, ...patch };
            setAnswers(next);
            setTarget(suggestLevel(next).level);
            setAppliedLabel(null);
          }}
          selectedLevel={target ?? detected.nearest}
          onSelectLevel={(id) => {
            setTarget(id);
            setAppliedLabel(null);
          }}
          namePrefix={props.compact ? "wf-level" : "lib-level"}
        />
      ) : (
        <div className="level-grid" role="group" aria-label="Library tracking options">
          {LEVELS.map((lvl) => {
            const isCurrent = detected.id === lvl.id;
            const isPicked = target === lvl.id;
            return (
              <button
                key={lvl.id}
                type="button"
                className={`level-option-btn ${isCurrent ? "is-current" : ""} ${isPicked ? "is-picked" : ""}`}
                disabled={busy}
                aria-pressed={isPicked || isCurrent}
                onClick={() => {
                  setAppliedLabel(null);
                  setTarget(isCurrent ? null : lvl.id);
                }}
              >
                <div className="level-option-top">
                  <strong>{lvl.label}</strong>
                  {isCurrent && <span className="scope-badge library">Active</span>}
                </div>
                <span className="small muted">{lvl.tagline}</span>
              </button>
            );
          })}
        </div>
      )}

      {plan && !plan.isNoop && (
        <div className="level-plan" role="region" aria-label={`Preview moving to ${plan.to.label}`}>
          <div className="level-plan-head">
            <strong>Move to {plan.to.label}</strong>
            <span className="small muted">{plan.to.description}</span>
          </div>

          <div className="level-plan-cols">
            {plan.turnsOn.length > 0 && (
              <div>
                <div className="small level-plan-label">Turns on</div>
                <ul className="small level-plan-list">
                  {plan.turnsOn.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
            {plan.turnsOff.length > 0 && (
              <div>
                <div className="small level-plan-label">Turns off</div>
                <ul className="small level-plan-list">
                  {plan.turnsOff.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <p className="small muted" style={{ margin: "8px 0 0" }}>
            {plan.nothingDeleted}
          </p>

          {plan.nextSteps.length > 0 && (
            <div className="level-next-steps">
              <div className="small level-plan-label">First things to do after switching</div>
              <ul className="small level-plan-list">
                {plan.nextSteps.map((step) => (
                  <li key={step.label}>
                    <button
                      type="button"
                      className="linkish"
                      onClick={() => ws.go(step.page, step.focus)}
                    >
                      {step.label}
                    </button>{" "}
                    <span className="muted">: {step.detail}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="actions" style={{ marginTop: 12, marginBottom: 0 }}>
            <button type="button" className="btn primary" disabled={busy} onClick={applyTarget}>
              {busy ? "Applying…" : `Apply ${plan.to.label}`}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => setTarget(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {appliedLabel && (
        <div className="notice" role="status" style={{ marginTop: 10, marginBottom: 0 }}>
          Switched to <strong>{appliedLabel}</strong>. Saved in your library for every computer and phone.
        </div>
      )}
      {error && (
        <div className="notice error" role="alert" style={{ marginTop: 10, marginBottom: 0 }}>
          {error}
        </div>
      )}
    </div>
  );
}
