import { useEffect, useMemo, useRef, useState } from "react";
import { api, isPreview } from "../api";
import type { HubLink } from "../hubLink.pure";
import {
  activeWizardSteps,
  applyLibraryLook,
  applyWizardLevelSelection,
  buildJoinSummary,
  buildNewSystemSummary,
  createInitialWizardState,
  invalidateJoinCompletedFrom,
  invalidateNewCompletedFrom,
  JOIN_STEP_LABELS,
  libraryLookError,
  NEW_SYSTEM_STEP_LABELS,
  nextWizardStep,
  plannedNewSystemWriteSteps,
  prevWizardStep,
  runJoinSystemSetup,
  runNewSystemSetup,
  updateWizardGuideAnswers,
  validateWizardStep,
  wizardCopy,
  wizardStepProgress,
  type JoinWriteStep,
  type NewSystemWriteStep,
  type SetupWizardState,
  type WizardStepId,
} from "../setupWizard.pure";
import { cloudChoiceCopy, normalizeCloudName } from "../libraryPlace.pure";
import type { Status } from "../types";
import type { LibraryWorkflow, WeighMode } from "../workflow";
import { HubConnectPanel } from "./HubConnect";
import { LevelGuidePanel } from "./LevelChooser";

const WEIGH_OPTIONS: { id: WeighMode; label: string; text: string }[] = [
  { id: "off", label: "Off", text: "No weighing prompts or weigh buttons." },
  { id: "manual", label: "When I want", text: "A Weigh button on each spool; never asked." },
  { id: "ends", label: "Start and end", text: "Asked when a spool is opened and when it's used up." },
  { id: "every", label: "Every change", text: "Also asked when a spool comes out of a printer or is put away." },
];

/** Optional preview query helper (`?preview_wizard=<step>`) for visual inspection and screenshots. */
function previewInitialState(computerNameHint?: string | null): SetupWizardState {
  const base = createInitialWizardState(computerNameHint);
  if (!isPreview || typeof location === "undefined") return base;
  const want = new URLSearchParams(location.search).get("preview_wizard") as WizardStepId | null;
  if (!want || want === "choose") return base;

  if (want.startsWith("new-")) {
    const previewCloud = new URLSearchParams(location.search).get("preview_cloud") || undefined;
    return {
      ...base,
      path: "new",
      step: want,
      libraryFolder: previewCloud ? `~/${previewCloud}/SpoolBook` : "~/SpoolBook_Library",
      libraryLook: { readable: true, empty: true, library: null, ...(previewCloud ? { cloud: previewCloud } : {}) },
      vaultLocation: "library",
      vaultFolder: "",
      selectedLevel: "farm",
      inventory: "spools",
      enableHub: true,
    };
  }
  if (want.startsWith("join-")) {
    return {
      ...base,
      path: "join",
      step: want,
      pairingLink: "https://workshop.local:7130/pair#DEMO1234",
      pairingPreview: {
        library_name: "Workshop Library",
        address: "https://workshop.local:7130",
        already_connected: false,
      },
      computerName: "Studio Desk",
      joinLibraryDirect: false,
      joinVaultDirect: false,
      joinCacheMode: "default",
    };
  }
  return base;
}

/**
 * Full-window Setup Wizard (desktop computers only).
 *
 * One question per step, Back always works (except back to pairing once
 * connected to a Hub), nothing is written before the final step. Can be left
 * ("I'll do this later") and opened again from Hub Settings › Library.
 */
export default function SetupWizard(props: {
  computerNameHint?: string | null;
  onLater: () => void;
  onNewSystemDone: (status?: Status) => Promise<void>;
  onJoinDone: (link: HubLink) => Promise<void>;
}) {
  const copy = useMemo(() => wizardCopy(), []);
  const [state, setState] = useState<SetupWizardState>(() => previewInitialState(props.computerNameHint));
  const [stepError, setStepError] = useState<string | null>(null);
  const [lookingFolder, setLookingFolder] = useState(false);
  const folderLookReqRef = useRef(0);

  // New-system write progress & partial-failure retry state
  const [newWriting, setNewWriting] = useState(false);
  const [newCompleted, setNewCompleted] = useState<NewSystemWriteStep[]>([]);
  const [newFailed, setNewFailed] = useState<{ step: NewSystemWriteStep; label: string; error: string } | null>(null);
  const [newBgWarning, setNewBgWarning] = useState<string | null>(null);
  const [newDoneStatus, setNewDoneStatus] = useState<Status | undefined>(undefined);
  const [bgHubSupported, setBgHubSupported] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .backgroundHubStatus()
      .then((res) => {
        if (alive) setBgHubSupported(Boolean(res.supported));
      })
      .catch(() => {
        if (alive) setBgHubSupported(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Join write progress & partial-failure retry state
  const [joinWriting, setJoinWriting] = useState(false);
  const [joinCompleted, setJoinCompleted] = useState<JoinWriteStep[]>([]);
  const [joinFailed, setJoinFailed] = useState<{
    step: JoinWriteStep;
    label: string;
    error: string;
    canRetry: boolean;
    isDifferentLibrary?: boolean;
  } | null>(null);
  const [joinedLink, setJoinedLink] = useState<HubLink | null>(null);

  const headingRef = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, [state.step]);

  const joinConnected = joinCompleted.includes("connect");
  const progress = wizardStepProgress(state);
  const canGoBack =
    prevWizardStep(state, { joinConnected }) !== null && !newWriting && !joinWriting && !joinedLink;

  const invalidateNewFrom = (step: NewSystemWriteStep) => {
    setNewCompleted((prev) => invalidateNewCompletedFrom(prev, step));
    setNewFailed(null);
  };

  const invalidateJoinFrom = (step: JoinWriteStep) => {
    setJoinCompleted((prev) => invalidateJoinCompletedFrom(prev, step));
    setJoinFailed(null);
  };

  const goBack = () => {
    const prev = prevWizardStep(state, { joinConnected });
    if (!prev) return;
    setStepError(null);
    setNewFailed(null);
    setJoinFailed(null);
    setState((s) => ({ ...s, path: prev.path, step: prev.step }));
  };

  const goNext = () => {
    const err = validateWizardStep(state);
    if (err) {
      setStepError(err);
      return;
    }
    const next = nextWizardStep(state);
    if (!next) return;
    setStepError(null);
    setState((s) => ({ ...s, step: next }));
  };

  const choosePath = (path: "new" | "join") => {
    setStepError(null);
    setNewCompleted([]);
    setNewFailed(null);
    setJoinCompleted([]);
    setJoinFailed(null);
    setJoinedLink(null);
    setState((s) => ({
      ...s,
      path,
      step: path === "new" ? "new-folder" : "join-connect",
    }));
  };

  const inspectLibraryFolder = async (path: string) => {
    const reqId = ++folderLookReqRef.current;
    setStepError(null);
    invalidateNewFrom("library");

    const trimmed = path.trim();
    if (!trimmed) {
      setLookingFolder(false);
      setState((s) => ({
        ...s,
        libraryFolder: path,
        libraryLook: null,
        existingLibraryName: null,
      }));
      return;
    }

    setLookingFolder(true);
    setState((s) => ({
      ...s,
      libraryFolder: path,
      libraryLook: null,
      existingLibraryName: null,
    }));

    try {
      const look = await api.libraryLook(trimmed);
      if (reqId !== folderLookReqRef.current) return;
      setState((s) => applyLibraryLook(s, path, look));
    } catch {
      if (reqId !== folderLookReqRef.current) return;
      setState((s) => applyLibraryLook(s, path, { readable: false, empty: false, library: null }));
    } finally {
      if (reqId === folderLookReqRef.current) {
        setLookingFolder(false);
      }
    }
  };

  const pickLibraryFolder = async () => {
    setStepError(null);
    const picked = await api.pickFolder();
    if (!picked) return;
    await inspectLibraryFolder(picked);
  };

  const pickVaultFolder = async () => {
    setStepError(null);
    const picked = await api.pickAnyFolder("Choose a folder for your 3D models");
    if (!picked) return;
    invalidateNewFrom("vault");
    setState((s) => ({ ...s, vaultLocation: "elsewhere", vaultFolder: picked }));
  };

  const pickJoinFolder = async (target: "library" | "vault" | "cache") => {
    setStepError(null);
    const title =
      target === "library"
        ? "Choose your Library folder"
        : target === "vault"
          ? "Choose your Vault folder"
          : "Choose a local working-copies folder";
    const picked = await api.pickAnyFolder(title);
    if (!picked) return;
    invalidateJoinFrom("folders");
    setState((s) => {
      if (target === "library") return { ...s, joinLibraryDirect: true, joinLibraryFolder: picked };
      if (target === "vault") return { ...s, joinVaultDirect: true, joinVaultFolder: picked };
      return { ...s, joinCacheMode: "custom", joinCacheFolder: picked };
    });
  };

  const finishNewSystem = async () => {
    setNewWriting(true);
    setNewFailed(null);
    setNewBgWarning(null);
    const result = await runNewSystemSetup(
      state,
      {
        libraryLook: (p) => api.libraryLook(p),
        setLibrary: (p) => api.setLibrary(p),
        vaultStoreSet: (loc, p) => api.vaultStoreSet(loc, p),
        saveStashSettings: (rec) => api.saveRecord("setting", rec),
        hubSetEnabled: (en) => api.hubSetEnabled(en),
        backgroundHubInstall: () => api.backgroundHubInstall(),
      },
      newCompleted,
    );
    setNewCompleted(result.completedSteps);
    setNewWriting(false);
    if (!result.ok) {
      setNewFailed({
        step: result.failedStep!,
        label: result.failedStepLabel ?? "Setup step",
        error: result.error ?? "Something went wrong.",
      });
      return;
    }
    if (result.backgroundHubWarning) {
      setNewDoneStatus(result.status);
      setNewBgWarning(result.backgroundHubWarning);
      return;
    }
    await props.onNewSystemDone(result.status);
  };

  const finishJoinSystem = async (overrideState?: SetupWizardState) => {
    const active = overrideState ?? state;
    setJoinWriting(true);
    setJoinFailed(null);
    const result = await runJoinSystemSetup(
      active,
      {
        hubLinkConnect: (l, n) => api.hubLinkConnect(l, n),
        hubLinkFolders: (f) => api.hubLinkFolders(f),
      },
      joinCompleted,
    );
    setJoinCompleted(result.completedSteps);
    setJoinWriting(false);
    if (!result.ok) {
      setJoinFailed({
        step: result.failedStep!,
        label: result.failedStepLabel ?? "Connect step",
        error: result.error ?? "Couldn't finish connecting.",
        canRetry: result.canRetry,
        isDifferentLibrary: result.isDifferentLibrary,
      });
      return;
    }
    setJoinedLink(
      result.link ?? {
        mode: "hub",
        library_name: active.pairingPreview?.library_name,
        address: active.pairingPreview?.address,
        state: "online",
      },
    );
  };

  const updateWorkflow = (patch: Partial<LibraryWorkflow>) => {
    invalidateNewFrom("workflow");
    setState((s) => ({ ...s, workflow: { ...s.workflow, ...patch } }));
  };

  const folderError = state.step === "new-folder" ? libraryLookError(state.libraryLook) : null;
  const nextBlockedOnFolder =
    state.step === "new-folder" && (lookingFolder || Boolean(folderError));
  const plannedNewSteps = useMemo(() => plannedNewSystemWriteSteps(state), [state]);
  const newSummary = useMemo(() => buildNewSystemSummary(state), [state]);
  const joinSummary = useMemo(() => buildJoinSummary(state), [state]);
  const allSteps = activeWizardSteps(state);

  return (
    <div className="setup-wizard" role="main" aria-label={copy.title}>
      <div className="setup-wizard-shell">
        <header className="setup-wizard-head">
          <div className="setup-wizard-brand">
            <span className="brand-name">SpoolBook</span>
            {progress && (
              <span className="setup-wizard-progress small muted" aria-live="polite">
                Step {progress.index} of {progress.total}
              </span>
            )}
          </div>
          {!joinedLink && (
            <button
              type="button"
              className="btn"
              disabled={newWriting || joinWriting}
              onClick={props.onLater}
            >
              {copy.laterBtn}
            </button>
          )}
        </header>

        {progress && (
          <div className="setup-wizard-dots" aria-hidden="true">
            {allSteps.map((sId, idx) => (
              <span
                key={sId}
                className={`setup-wizard-dot ${idx + 1 < progress.index ? "done" : idx + 1 === progress.index ? "on" : ""}`}
              />
            ))}
          </div>
        )}

        <div className="setup-wizard-card">
          {/* ---- Entry: New system or Join an existing system ---- */}
          {state.step === "choose" && (
            <div className="setup-wizard-step">
              <h1 ref={headingRef} tabIndex={-1}>{copy.choose.heading}</h1>
              <p className="muted">{copy.choose.subtitle}</p>
              <div className="setup-wizard-paths">
                <section className="setup-wizard-path-card">
                  <h2>{copy.choose.newTitle}</h2>
                  <p className="small muted">{copy.choose.newText}</p>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => choosePath("new")}
                  >
                    {copy.choose.newBtn}
                  </button>
                </section>
                <section className="setup-wizard-path-card">
                  <h2>{copy.choose.joinTitle}</h2>
                  <p className="small muted">{copy.choose.joinText}</p>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => choosePath("join")}
                  >
                    {copy.choose.joinBtn}
                  </button>
                </section>
              </div>
            </div>
          )}

          {/* ---- New system step 1: Library folder ---- */}
          {state.step === "new-folder" && (
            <div className="setup-wizard-step">
              <h1 ref={headingRef} tabIndex={-1}>{copy.newFolder.heading}</h1>
              <p className="muted">{copy.newFolder.subtitle}</p>

              <div className="setup-wizard-folder-pick">
                <button
                  type="button"
                  className="btn primary"
                  disabled={isPreview || lookingFolder}
                  onClick={pickLibraryFolder}
                >
                  {state.libraryFolder ? copy.newFolder.changeBtn : copy.newFolder.pickBtn}
                </button>
                {state.libraryFolder && <span className="path">{state.libraryFolder}</span>}
              </div>

              {isPreview && (
                <label className="field" style={{ marginTop: 10 }}>
                  Folder path (browser preview)
                  <input
                    type="text"
                    value={state.libraryFolder}
                    placeholder="~/SpoolBook_Library"
                    onChange={(e) => {
                      void inspectLibraryFolder(e.target.value);
                    }}
                  />
                </label>
              )}

              {lookingFolder && (
                <p className="small muted" role="status" aria-live="polite" style={{ marginTop: 12, marginBottom: 0 }}>
                  {copy.newFolder.checkingText}
                </p>
              )}

              {!lookingFolder && folderError && (
                <div className="notice error" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>
                  {folderError}
                </div>
              )}

              {!lookingFolder && state.existingLibraryName && (
                <div className="notice" role="status" style={{ marginTop: 12, marginBottom: 0 }}>
                  {copy.newFolder.existingFound(state.existingLibraryName)}
                </div>
              )}

              {!lookingFolder && state.libraryLook?.readable && state.libraryLook.empty && !state.existingLibraryName && (
                <p className="small muted" role="status" style={{ marginTop: 12, marginBottom: 0 }}>
                  {copy.newFolder.emptyFound}
                </p>
              )}

              <p className="small muted" style={{ marginTop: 12, marginBottom: 0 }}>
                {copy.newFolder.nothingWrittenNote}
              </p>
            </div>
          )}

          {/* ---- New system step 2: Vault ---- */}
          {state.step === "new-vault" && (
            <div className="setup-wizard-step">
              <h1 ref={headingRef} tabIndex={-1}>{copy.newVault.heading}</h1>
              <p className="muted">{copy.newVault.subtitle}</p>

              <div className="setup-wizard-choices" role="radiogroup" aria-label={copy.newVault.heading}>
                <label className={`setup-wizard-radio ${state.vaultLocation === "library" ? "on" : ""}`}>
                  <input
                    type="radio"
                    name="wizard-vault-loc"
                    checked={state.vaultLocation === "library"}
                    onChange={() => {
                      setStepError(null);
                      invalidateNewFrom("vault");
                      setState((s) => ({ ...s, vaultLocation: "library" }));
                    }}
                  />
                  <span>
                    <strong>{copy.newVault.libraryLabel}</strong>
                    <span className="small muted">{copy.newVault.libraryHint}</span>
                  </span>
                </label>

                <label className={`setup-wizard-radio ${state.vaultLocation === "elsewhere" ? "on" : ""}`}>
                  <input
                    type="radio"
                    name="wizard-vault-loc"
                    checked={state.vaultLocation === "elsewhere"}
                    onChange={() => {
                      setStepError(null);
                      invalidateNewFrom("vault");
                      setState((s) => ({ ...s, vaultLocation: "elsewhere" }));
                    }}
                  />
                  <span>
                    <strong>{copy.newVault.elsewhereLabel}</strong>
                    <span className="small muted">{copy.newVault.elsewhereHint}</span>
                  </span>
                </label>
              </div>

              {state.vaultLocation === "elsewhere" && (
                <>
                  <div className="setup-wizard-folder-pick">
                    <button type="button" className="btn" disabled={isPreview} onClick={pickVaultFolder}>
                      {state.vaultFolder ? copy.newVault.changeBtn : copy.newVault.pickBtn}
                    </button>
                    {state.vaultFolder && <span className="path">{state.vaultFolder}</span>}
                  </div>
                  {isPreview && (
                    <label className="field" style={{ marginTop: 10 }}>
                      Vault folder path (browser preview)
                      <input
                        type="text"
                        value={state.vaultFolder}
                        placeholder="~/Shared/Models"
                        onChange={(e) => {
                          setStepError(null);
                          invalidateNewFrom("vault");
                          setState((s) => ({ ...s, vaultFolder: e.target.value }));
                        }}
                      />
                    </label>
                  )}
                </>
              )}
            </div>
          )}

          {/* ---- New system step 3: How you keep track (Level) ---- */}
          {state.step === "new-level" && (
            <div className="setup-wizard-step">
              <h1 ref={headingRef} tabIndex={-1}>{copy.newLevel.heading}</h1>
              <p className="muted">{copy.newLevel.subtitle}</p>
              <LevelGuidePanel
                mode={state.levelPickMode}
                onModeChange={(m) => setState((s) => ({ ...s, levelPickMode: m }))}
                answers={state.guideAnswers}
                onAnswersChange={(patch) => {
                  invalidateNewFrom("workflow");
                  setState((s) => updateWizardGuideAnswers(s, patch));
                }}
                selectedLevel={state.selectedLevel}
                onSelectLevel={(id) => {
                  invalidateNewFrom("workflow");
                  setState((s) => applyWizardLevelSelection(s, id));
                }}
                namePrefix="wizard-level"
              />
            </div>
          )}

          {/* ---- New system step 4: Features ---- */}
          {state.step === "new-features" && (
            <div className="setup-wizard-step">
              <h1 ref={headingRef} tabIndex={-1}>{copy.newFeatures.heading}</h1>
              <p className="muted">{copy.newFeatures.subtitle}</p>

              {state.inventory === "colors" ? (
                <div className="setup-wizard-box">
                  <p className="small" style={{ margin: "0 0 10px" }}>{copy.newFeatures.colorsOnlyNote}</p>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      invalidateNewFrom("workflow");
                      setState((s) => applyWizardLevelSelection(s, "simple"));
                    }}
                  >
                    {copy.newFeatures.switchToSpoolsBtn}
                  </button>
                </div>
              ) : (
                <div className="setup-wizard-features">
                  <div className="wf-group">
                    <b>Weighing</b>
                    <div className="wf-radios">
                      {WEIGH_OPTIONS.map((x) => (
                        <label key={x.id} className="check wf-check">
                          <input
                            type="radio"
                            name="wizard-weigh"
                            checked={state.workflow.weigh === x.id}
                            onChange={() => updateWorkflow({ weigh: x.id })}
                          />
                          <span>
                            <b>{x.label}</b>
                            <span className="small muted">{x.text}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                    {state.workflow.weigh !== "off" && (
                      <label className="check wf-check">
                        <input
                          type="checkbox"
                          checked={state.workflow.weigh_empty}
                          onChange={(e) => updateWorkflow({ weigh_empty: e.target.checked })}
                        />
                        <span>
                          <b>Weigh the empty spool when one is used up</b>
                          <span className="small muted">Improves grams-left accuracy for future spools.</span>
                        </span>
                      </label>
                    )}
                    <label className="field wf-num">
                      Running low at (% of a full spool)
                      <input
                        type="number"
                        min={1}
                        max={90}
                        inputMode="numeric"
                        value={state.workflow.low_pct}
                        onChange={(e) => {
                          const v = Math.round(Number(e.target.value));
                          if (v >= 1 && v <= 90) updateWorkflow({ low_pct: v });
                        }}
                      />
                    </label>
                  </div>

                  <div className="wf-group">
                    <b>Labels and tags</b>
                    <label className="check wf-check">
                      <input
                        type="checkbox"
                        checked={state.workflow.qr}
                        onChange={(e) => updateWorkflow({ qr: e.target.checked })}
                      />
                      <span>
                        <b>QR labels</b>
                        <span className="small muted">Print and scan SpoolBook QR stickers.</span>
                      </span>
                    </label>
                    <label className="check wf-check">
                      <input
                        type="checkbox"
                        checked={state.workflow.nfc}
                        onChange={(e) => updateWorkflow({ nfc: e.target.checked })}
                      />
                      <span>
                        <b>NFC chips</b>
                        <span className="small muted">Link and write spool NFC tags.</span>
                      </span>
                    </label>
                  </div>

                  <div className="wf-group">
                    <b>Spool care</b>
                    <label className="check wf-check">
                      <input
                        type="checkbox"
                        checked={state.workflow.opened}
                        onChange={(e) => updateWorkflow({ opened: e.target.checked })}
                      />
                      <span>
                        <b>Sealed and opened</b>
                        <span className="small muted">Track when each spool was opened.</span>
                      </span>
                    </label>
                    <label className="check wf-check">
                      <input
                        type="checkbox"
                        checked={state.workflow.drying}
                        onChange={(e) => updateWorkflow({ drying: e.target.checked })}
                      />
                      <span>
                        <b>Drying</b>
                        <span className="small muted">Mark spools dried and nudge when out too long.</span>
                      </span>
                    </label>
                    <label className="check wf-check">
                      <input
                        type="checkbox"
                        checked={state.workflow.desiccant}
                        onChange={(e) => updateWorkflow({ desiccant: e.target.checked })}
                      />
                      <span>
                        <b>Desiccant</b>
                        <span className="small muted">Reminders to refresh desiccant in dry boxes.</span>
                      </span>
                    </label>
                  </div>

                  <div>
                    <button
                      type="button"
                      className="linkish small"
                      onClick={() => {
                        invalidateNewFrom("workflow");
                        setState((s) => applyWizardLevelSelection(s, "colors"));
                      }}
                    >
                      {copy.newFeatures.switchToColorsBtn}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ---- New system step 5: Share it? ---- */}
          {state.step === "new-share" && (() => {
            const cloudName = normalizeCloudName(state.libraryLook?.cloud);
            const cloudCopy = cloudName ? cloudChoiceCopy(cloudName) : null;
            return (
              <div className="setup-wizard-step">
                <h1 ref={headingRef} tabIndex={-1}>{copy.newShare.heading}</h1>
                {cloudCopy ? (
                  <>
                    <p className="muted">{cloudCopy.intro}</p>
                    <div className="cloud-choice-grid" role="radiogroup" aria-label={copy.newShare.heading}>
                      <label className={`setup-wizard-radio cloud-choice-card ${!state.enableHub ? "on" : ""}`}>
                        <input
                          type="radio"
                          name="wizard-cloud-share"
                          checked={!state.enableHub}
                          onChange={() => {
                            setStepError(null);
                            invalidateNewFrom("hub");
                            setState((s) => ({ ...s, enableHub: false, keepHubRunning: false }));
                          }}
                        />
                        <span>
                          <strong>{cloudCopy.sharedTitle}</strong>
                          <span className="small muted">{cloudCopy.sharedBody}</span>
                        </span>
                      </label>
                      <label className={`setup-wizard-radio cloud-choice-card ${state.enableHub ? "on" : ""}`}>
                        <input
                          type="radio"
                          name="wizard-cloud-share"
                          checked={state.enableHub}
                          onChange={() => {
                            setStepError(null);
                            invalidateNewFrom("hub");
                            setState((s) => ({ ...s, enableHub: true }));
                          }}
                        />
                        <span>
                          <strong>{cloudCopy.hubTitle}</strong>
                          <span className="small muted">{cloudCopy.hubBody}</span>
                        </span>
                      </label>
                    </div>
                    {state.enableHub && (
                      <div className="cloud-hub-callout" role="note">
                        <p className="small">{cloudCopy.hubInCloudNote}</p>
                        <div className="actions">
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              setStepError(null);
                              setState((s) => ({ ...s, step: "new-folder" }));
                            }}
                          >
                            {cloudCopy.pickAnotherBtn}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={goNext}
                          >
                            {cloudCopy.keepInCloudBtn}
                          </button>
                        </div>
                      </div>
                    )}
                    {state.enableHub && bgHubSupported && (
                      <label className="check" style={{ marginTop: 12 }}>
                        <input
                          type="checkbox"
                          checked={state.keepHubRunning}
                          onChange={(e) => {
                            invalidateNewFrom("background_hub");
                            setState((s) => ({ ...s, keepHubRunning: e.target.checked }));
                          }}
                        />
                        <span>{copy.newShare.keepHubRunningLabel}</span>
                      </label>
                    )}
                    {state.existingLibraryName && !state.enableHub && (
                      <p className="small muted" style={{ marginTop: 12, marginBottom: 0 }}>
                        {copy.newShare.existingOffHint}
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    <label className={`setup-wizard-radio ${state.enableHub ? "on" : ""}`} style={{ marginTop: 12 }}>
                      <input
                        type="checkbox"
                        checked={state.enableHub}
                        onChange={(e) => {
                          invalidateNewFrom("hub");
                          setState((s) => ({ ...s, enableHub: e.target.checked, keepHubRunning: e.target.checked ? s.keepHubRunning : false }));
                        }}
                      />
                      <span>
                        <strong>{copy.newShare.toggleLabel}</strong>
                        <span className="small muted">{copy.newShare.toggleLine}</span>
                      </span>
                    </label>
                    {state.enableHub && bgHubSupported && (
                      <label className="check" style={{ marginTop: 12 }}>
                        <input
                          type="checkbox"
                          checked={state.keepHubRunning}
                          onChange={(e) => {
                            invalidateNewFrom("background_hub");
                            setState((s) => ({ ...s, keepHubRunning: e.target.checked }));
                          }}
                        />
                        <span>{copy.newShare.keepHubRunningLabel}</span>
                      </label>
                    )}
                    {state.existingLibraryName && !state.enableHub && (
                      <p className="small muted" style={{ marginTop: 12, marginBottom: 0 }}>
                        {copy.newShare.existingOffHint}
                      </p>
                    )}
                    <p className="small muted" style={{ marginTop: 12, marginBottom: 0 }}>
                      {copy.newShare.offNote}
                    </p>
                  </>
                )}
              </div>
            );
          })()}

          {/* Reserved future slot: "new-familiar" (hosting a Familiar) — intentionally empty. */}

          {/* ---- New system step 6: Check and finish ---- */}
          {state.step === "new-finish" && (
            <div className="setup-wizard-step">
              <h1 ref={headingRef} tabIndex={-1}>{copy.newFinish.heading}</h1>
              <p className="muted">{copy.newFinish.subtitle}</p>

              <dl className="setup-wizard-summary">
                {newSummary.map((row) => (
                  <div key={row.label} className="setup-wizard-summary-row">
                    <dt className="small muted">{row.label}</dt>
                    <dd>{row.value}</dd>
                  </div>
                ))}
              </dl>

              {(newWriting || newCompleted.length > 0 || newFailed) && (
                <ul className="setup-wizard-steps-status small" aria-live="polite">
                  {plannedNewSteps.map((s) => {
                    const isDone = newCompleted.includes(s);
                    const isFail = newFailed?.step === s;
                    return (
                      <li key={s} className={isDone ? "is-done" : isFail ? "is-fail" : ""}>
                        <span>{NEW_SYSTEM_STEP_LABELS[s]}</span>
                        <span className="muted">
                          {isDone ? copy.newFinish.stepDone : isFail ? copy.newFinish.stepFailed : copy.newFinish.stepPending}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}

              {newFailed && (
                <div className="notice error" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>
                  <strong>{newFailed.label} failed:</strong> {newFailed.error}
                </div>
              )}
              {newBgWarning && (
                <div className="notice" role="status" style={{ marginTop: 12, marginBottom: 0 }}>
                  {newBgWarning}
                </div>
              )}
            </div>
          )}

          {/* ---- Join step 1: Pairing link, check, computer name ---- */}
          {state.step === "join-connect" && (
            <div className="setup-wizard-step">
              <h1 ref={headingRef} tabIndex={-1}>{copy.joinConnect.heading}</h1>
              <p className="muted">{copy.joinConnect.subtitle}</p>
              <HubConnectPanel
                hideHeading
                defaultNameHint={props.computerNameHint}
                initialLink={state.pairingLink}
                initialPreview={state.pairingPreview}
                initialComputerName={state.computerName}
                submitLabel={copy.joinConnect.nextBtn}
                onVerified={({ link, preview, computerName }) => {
                  setStepError(null);
                  setState((s) => ({
                    ...s,
                    pairingLink: link,
                    pairingPreview: preview,
                    computerName,
                    step: "join-library",
                  }));
                }}
              />
            </div>
          )}

          {/* ---- Join step 2: Direct Library folder? ---- */}
          {state.step === "join-library" && (
            <div className="setup-wizard-step">
              <h1 ref={headingRef} tabIndex={-1}>{copy.joinLibrary.heading}</h1>
              <p className="muted">{copy.joinLibrary.subtitle}</p>

              <div className="setup-wizard-choices" role="radiogroup" aria-label={copy.joinLibrary.heading}>
                <label className={`setup-wizard-radio ${!state.joinLibraryDirect ? "on" : ""}`}>
                  <input
                    type="radio"
                    name="wizard-join-library"
                    checked={!state.joinLibraryDirect}
                    onChange={() => {
                      setStepError(null);
                      invalidateJoinFrom("folders");
                      setState((s) => ({ ...s, joinLibraryDirect: false }));
                    }}
                  />
                  <span>
                    <strong>{copy.joinLibrary.noLabel}</strong>
                    <span className="small muted">{copy.joinLibrary.noHint}</span>
                  </span>
                </label>

                <label className={`setup-wizard-radio ${state.joinLibraryDirect ? "on" : ""}`}>
                  <input
                    type="radio"
                    name="wizard-join-library"
                    checked={state.joinLibraryDirect}
                    onChange={() => {
                      setStepError(null);
                      invalidateJoinFrom("folders");
                      setState((s) => ({ ...s, joinLibraryDirect: true }));
                    }}
                  />
                  <span>
                    <strong>{copy.joinLibrary.yesLabel}</strong>
                    <span className="small muted">{copy.joinLibrary.yesHint}</span>
                  </span>
                </label>
              </div>

              {state.joinLibraryDirect && (
                <>
                  <div className="setup-wizard-folder-pick">
                    <button type="button" className="btn" disabled={isPreview} onClick={() => pickJoinFolder("library")}>
                      {state.joinLibraryFolder ? copy.joinLibrary.changeBtn : copy.joinLibrary.pickBtn}
                    </button>
                    {state.joinLibraryFolder && <span className="path">{state.joinLibraryFolder}</span>}
                  </div>
                  {isPreview && (
                    <label className="field" style={{ marginTop: 10 }}>
                      Library folder path (browser preview)
                      <input
                        type="text"
                        value={state.joinLibraryFolder}
                        placeholder="~/Shared/SpoolBook_Library"
                        onChange={(e) => {
                          setStepError(null);
                          invalidateJoinFrom("folders");
                          setState((s) => ({ ...s, joinLibraryFolder: e.target.value }));
                        }}
                      />
                    </label>
                  )}
                </>
              )}
            </div>
          )}

          {/* ---- Join step 3: Direct Vault folder? ---- */}
          {state.step === "join-vault" && (
            <div className="setup-wizard-step">
              <h1 ref={headingRef} tabIndex={-1}>{copy.joinVault.heading}</h1>
              <p className="muted">{copy.joinVault.subtitle}</p>

              <div className="setup-wizard-choices" role="radiogroup" aria-label={copy.joinVault.heading}>
                <label className={`setup-wizard-radio ${!state.joinVaultDirect ? "on" : ""}`}>
                  <input
                    type="radio"
                    name="wizard-join-vault"
                    checked={!state.joinVaultDirect}
                    onChange={() => {
                      setStepError(null);
                      invalidateJoinFrom("folders");
                      setState((s) => ({ ...s, joinVaultDirect: false }));
                    }}
                  />
                  <span>
                    <strong>{copy.joinVault.noLabel}</strong>
                    <span className="small muted">{copy.joinVault.noHint}</span>
                  </span>
                </label>

                <label className={`setup-wizard-radio ${state.joinVaultDirect ? "on" : ""}`}>
                  <input
                    type="radio"
                    name="wizard-join-vault"
                    checked={state.joinVaultDirect}
                    onChange={() => {
                      setStepError(null);
                      invalidateJoinFrom("folders");
                      setState((s) => ({ ...s, joinVaultDirect: true }));
                    }}
                  />
                  <span>
                    <strong>{copy.joinVault.yesLabel}</strong>
                    <span className="small muted">{copy.joinVault.yesHint}</span>
                  </span>
                </label>
              </div>

              {state.joinVaultDirect && (
                <>
                  <div className="setup-wizard-folder-pick">
                    <button type="button" className="btn" disabled={isPreview} onClick={() => pickJoinFolder("vault")}>
                      {state.joinVaultFolder ? copy.joinVault.changeBtn : copy.joinVault.pickBtn}
                    </button>
                    {state.joinVaultFolder && <span className="path">{state.joinVaultFolder}</span>}
                  </div>
                  {isPreview && (
                    <label className="field" style={{ marginTop: 10 }}>
                      Vault folder path (browser preview)
                      <input
                        type="text"
                        value={state.joinVaultFolder}
                        placeholder="~/Shared/Models"
                        onChange={(e) => {
                          setStepError(null);
                          invalidateJoinFrom("folders");
                          setState((s) => ({ ...s, joinVaultFolder: e.target.value }));
                        }}
                      />
                    </label>
                  )}
                </>
              )}
            </div>
          )}

          {/* ---- Join step 4: Local working-copies cache folder ---- */}
          {state.step === "join-cache" && (
            <div className="setup-wizard-step">
              <h1 ref={headingRef} tabIndex={-1}>{copy.joinCache.heading}</h1>
              <p className="muted">{copy.joinCache.subtitle}</p>

              <div className="setup-wizard-choices" role="radiogroup" aria-label={copy.joinCache.heading}>
                <label className={`setup-wizard-radio ${state.joinCacheMode === "default" ? "on" : ""}`}>
                  <input
                    type="radio"
                    name="wizard-join-cache"
                    checked={state.joinCacheMode === "default"}
                    onChange={() => {
                      setStepError(null);
                      invalidateJoinFrom("folders");
                      setState((s) => ({ ...s, joinCacheMode: "default" }));
                    }}
                  />
                  <span>
                    <strong>{copy.joinCache.defaultLabel}</strong>
                    <span className="small muted">{copy.joinCache.defaultHint}</span>
                  </span>
                </label>

                <label className={`setup-wizard-radio ${state.joinCacheMode === "custom" ? "on" : ""}`}>
                  <input
                    type="radio"
                    name="wizard-join-cache"
                    checked={state.joinCacheMode === "custom"}
                    onChange={() => {
                      setStepError(null);
                      invalidateJoinFrom("folders");
                      setState((s) => ({ ...s, joinCacheMode: "custom" }));
                    }}
                  />
                  <span>
                    <strong>{copy.joinCache.customLabel}</strong>
                    <span className="small muted">{copy.joinCache.customHint}</span>
                  </span>
                </label>
              </div>

              {state.joinCacheMode === "custom" && (
                <>
                  <div className="setup-wizard-folder-pick">
                    <button type="button" className="btn" disabled={isPreview} onClick={() => pickJoinFolder("cache")}>
                      {state.joinCacheFolder ? copy.joinCache.changeBtn : copy.joinCache.pickBtn}
                    </button>
                    {state.joinCacheFolder && <span className="path">{state.joinCacheFolder}</span>}
                  </div>
                  {isPreview && (
                    <label className="field" style={{ marginTop: 10 }}>
                      Working-copies folder path (browser preview)
                      <input
                        type="text"
                        value={state.joinCacheFolder}
                        placeholder="~/SpoolBook_Cache"
                        onChange={(e) => {
                          setStepError(null);
                          invalidateJoinFrom("folders");
                          setState((s) => ({ ...s, joinCacheFolder: e.target.value }));
                        }}
                      />
                    </label>
                  )}
                </>
              )}
            </div>
          )}

          {/* Reserved future slot: "join-familiar" (hosting a Familiar) — intentionally empty. */}

          {/* ---- Join step 5: Done / Connect ---- */}
          {state.step === "join-done" && (
            <div className="setup-wizard-step">
              {joinedLink ? (
                <>
                  <h1 ref={headingRef} tabIndex={-1}>{copy.joinDone.doneHeading}</h1>
                  <p className="muted">
                    Connected to <strong>{joinedLink.library_name || state.pairingPreview?.library_name || "your Hub"}</strong>.
                  </p>
                  <dl className="setup-wizard-summary">
                    {joinSummary.map((row) => (
                      <div key={row.label} className="setup-wizard-summary-row">
                        <dt className="small muted">{row.label}</dt>
                        <dd>{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                </>
              ) : (
                <>
                  <h1 ref={headingRef} tabIndex={-1}>{copy.joinDone.heading}</h1>
                  <p className="muted">{copy.joinDone.subtitle}</p>
                  <dl className="setup-wizard-summary">
                    {joinSummary.map((row) => (
                      <div key={row.label} className="setup-wizard-summary-row">
                        <dt className="small muted">{row.label}</dt>
                        <dd>{row.value}</dd>
                      </div>
                    ))}
                  </dl>

                  {(joinWriting || joinCompleted.length > 0 || joinFailed) && (
                    <ul className="setup-wizard-steps-status small" aria-live="polite">
                      {(["connect", ...(state.joinLibraryDirect || state.joinVaultDirect || state.joinCacheMode === "custom" ? ["folders"] : [])] as JoinWriteStep[]).map((s) => {
                        const isDone = joinCompleted.includes(s);
                        const isFail = joinFailed?.step === s;
                        return (
                          <li key={s} className={isDone ? "is-done" : isFail ? "is-fail" : ""}>
                            <span>{JOIN_STEP_LABELS[s]}</span>
                            <span className="muted">
                              {isDone ? copy.newFinish.stepDone : isFail ? copy.newFinish.stepFailed : copy.newFinish.stepPending}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  )}

                  {joinFailed && (
                    <div className="notice error" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>
                      <strong>{joinFailed.label} failed:</strong> {joinFailed.error}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {stepError && (
            <div className="notice error" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>
              {stepError}
            </div>
          )}

          {/* ---- Footer navigation ---- */}
          {state.step !== "choose" && (
            <footer className="setup-wizard-foot">
              <div>
                {canGoBack && (
                  <button type="button" className="btn" onClick={goBack}>
                    {copy.backBtn}
                  </button>
                )}
              </div>

              <div className="setup-wizard-foot-right">
                {state.step === "new-finish" && (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={newWriting}
                    onClick={() => {
                      if (newBgWarning) {
                        void props.onNewSystemDone(newDoneStatus);
                      } else {
                        void finishNewSystem();
                      }
                    }}
                  >
                    {newBgWarning
                      ? copy.joinDone.finishBtn
                      : newWriting
                        ? copy.newFinish.creatingBtn
                        : newFailed
                          ? copy.newFinish.retryBtn
                          : state.existingLibraryName
                            ? copy.newFinish.openExistingBtn
                            : copy.newFinish.createBtn}
                  </button>
                )}

                {state.step === "join-done" && joinedLink && (
                  <button
                    type="button"
                    className="btn primary"
                    onClick={() => props.onJoinDone(joinedLink)}
                  >
                    {copy.joinDone.finishBtn}
                  </button>
                )}

                {state.step === "join-done" && !joinedLink && (
                  <>
                    {joinFailed?.isDifferentLibrary && (
                      <button
                        type="button"
                        className="btn"
                        disabled={joinWriting}
                        onClick={() => {
                          invalidateJoinFrom("folders");
                          const updated: SetupWizardState = {
                            ...state,
                            joinLibraryDirect: false,
                            joinLibraryFolder: "",
                          };
                          setState(updated);
                          finishJoinSystem(updated);
                        }}
                      >
                        {copy.joinDone.skipDirectLibraryBtn}
                      </button>
                    )}
                    {(!joinFailed || joinFailed.canRetry) && (
                      <button
                        type="button"
                        className="btn primary"
                        disabled={joinWriting}
                        onClick={() => finishJoinSystem()}
                      >
                        {joinWriting
                          ? copy.joinDone.connectingBtn
                          : joinFailed
                            ? copy.joinDone.retryBtn
                            : copy.joinDone.connectBtn}
                      </button>
                    )}
                  </>
                )}

                {state.step !== "new-finish" &&
                  state.step !== "join-connect" &&
                  state.step !== "join-done" && (
                    <button
                      type="button"
                      className="btn primary"
                      disabled={nextBlockedOnFolder}
                      onClick={goNext}
                    >
                      {copy.nextBtn}
                    </button>
                  )}
              </div>
            </footer>
          )}
        </div>
      </div>
    </div>
  );
}
