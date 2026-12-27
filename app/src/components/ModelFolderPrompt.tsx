import { useCallback, useEffect, useState } from "react";
import { api, bridgePrinter, inDemo, inHub, onComputer, wallLink } from "../api";
import { DOCK_QUERY } from "../dock";
import {
  canPromptModelFolder,
  clearModelFolderReminderDismissed,
  dismissModelFolderReminder,
  formatModelFolderMismatch,
  needsFolderMismatchWarning,
  shouldShowModelFolderHomeLine,
  type ModelFolderEnv,
} from "../modelFolderReminder.pure";
import type { VaultStore } from "../types";
import { useWorkshop } from "../workshop";
import CloseX from "./CloseX";
import { portal } from "./portal";

export const VAULT_STORE_CHANGED_EVENT = "spoolbook-vault-store-changed";

export function notifyVaultStoreChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(VAULT_STORE_CHANGED_EVENT));
  }
}

export function currentModelFolderEnv(): ModelFolderEnv {
  const isPhone = typeof matchMedia !== "undefined" && matchMedia(DOCK_QUERY).matches;
  return {
    onComputer,
    inHub,
    inDemo,
    wallLink,
    bridgePrinter,
    isPhone,
  };
}

function errText(e: unknown): string {
  return String(e).replace(/^\w*Error: /, "");
}

export function ModelFolderMismatchModal(props: {
  path: string;
  total: number;
  busy: boolean;
  error: string | null;
  onChooseAgain: () => void;
  onUseAnyway: () => void;
  onCancel: () => void;
}) {
  return portal(
    <div className="overlay center" onClick={props.busy ? undefined : props.onCancel}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="model-folder-mismatch-title"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: 460 }}
      >
        <CloseX />
        <h2 id="model-folder-mismatch-title">{formatModelFolderMismatch(props.total)}</h2>
        <p className="muted" style={{ marginTop: 6 }}>
          Checked <span className="path">{props.path}</span> for this library's model folders and didn't find any of them there.
        </p>
        {props.error && <div className="notice error">{props.error}</div>}
        <div className="modal-foot" style={{ flexWrap: "wrap", gap: 8 }}>
          <button type="button" className="btn" disabled={props.busy} onClick={props.onCancel}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={props.busy} onClick={props.onUseAnyway}>
            {props.busy ? "Saving…" : "Use it anyway"}
          </button>
          <button type="button" className="btn primary" disabled={props.busy} onClick={props.onChooseAgain}>
            Choose another folder…
          </button>
        </div>
      </div>
    </div>,
  );
}

export function useModelFolderPicker(opts?: {
  libraryId?: string | null;
  title?: string;
  saveFn?: (path: string) => Promise<VaultStore>;
  onSaved?: (store: VaultStore) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mismatch, setMismatch] = useState<{ path: string; total: number } | null>(null);

  const save = useCallback(
    async (path: string) => {
      setBusy(true);
      setError(null);
      try {
        const saved = await (opts?.saveFn ? opts.saveFn(path) : api.vaultStoreSetPath(path));
        const storage = typeof localStorage !== "undefined" ? localStorage : null;
        clearModelFolderReminderDismissed(storage, opts?.libraryId);
        setMismatch(null);
        notifyVaultStoreChanged();
        opts?.onSaved?.(saved);
      } catch (e) {
        setError(errText(e));
      } finally {
        setBusy(false);
      }
    },
    [opts],
  );

  const pick = useCallback(async () => {
    setError(null);
    let picked: string | null = null;
    try {
      picked = await api.pickAnyFolder(opts?.title ?? "Where is the model folder on this computer?");
    } catch (e) {
      setError(errText(e));
      return;
    }
    if (!picked) return;
    setBusy(true);
    try {
      const check = await api.vaultStoreCheck(picked);
      if (needsFolderMismatchWarning(check)) {
        setMismatch({ path: picked, total: check.total });
        setBusy(false);
        return;
      }
    } catch (e) {
      setError(errText(e));
      setBusy(false);
      return;
    }
    await save(picked);
  }, [opts?.title, save]);

  const mismatchModal = mismatch ? (
    <ModelFolderMismatchModal
      path={mismatch.path}
      total={mismatch.total}
      busy={busy}
      error={error}
      onChooseAgain={() => {
        setMismatch(null);
        void pick();
      }}
      onUseAnyway={() => {
        void save(mismatch.path);
      }}
      onCancel={() => {
        setMismatch(null);
        setError(null);
      }}
    />
  ) : null;

  return {
    pick,
    busy,
    error,
    setError,
    hasMismatch: mismatch !== null,
    mismatchModal,
  };
}

/**
 * Shown right after opening an existing library whose models live in a separate
 * folder that hasn't been set on this computer yet (`reason === "not_set_here"`).
 */
export function ModelFolderPromptModal(props: {
  open: boolean;
  libraryId?: string | null;
  onDone: () => void;
}) {
  const picker = useModelFolderPicker({
    libraryId: props.libraryId,
    onSaved: () => props.onDone(),
  });

  if (!props.open) return null;
  if (picker.hasMismatch) return picker.mismatchModal;

  return portal(
    <div className="overlay center" onClick={picker.busy ? undefined : props.onDone}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="model-folder-prompt-title"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: 460 }}
      >
        <CloseX />
        <h2 id="model-folder-prompt-title">Where are this library's models?</h2>
        <p className="muted" style={{ marginTop: 6 }}>
          This library keeps its models in a separate folder. Where is it on this computer?
        </p>
        {picker.error && <div className="notice error">{picker.error}</div>}
        <div className="modal-foot" style={{ gap: 8 }}>
          <button type="button" className="btn" disabled={picker.busy} onClick={props.onDone}>
            Later
          </button>
          <button type="button" className="btn primary" disabled={picker.busy} onClick={() => void picker.pick()}>
            {picker.busy ? "Checking…" : "Choose folder…"}
          </button>
        </div>
      </div>
    </div>,
  );
}

/**
 * One quiet line on Home when this computer hasn't chosen the library's
 * separate model folder yet, with "Choose folder…" and "Don't remind me on this computer".
 */
export function ModelFolderHomeLine() {
  const ws = useWorkshop();
  const libraryId = ws.status?.library?.id ?? null;
  const env = currentModelFolderEnv();
  const canShow = canPromptModelFolder(env);
  const [store, setStore] = useState<VaultStore | null>(null);
  const [dismissed, setDismissed] = useState(false);

  const loadStore = useCallback(() => {
    if (!canShow || !libraryId) {
      setStore(null);
      return;
    }
    api.vaultStore().then(setStore).catch(() => setStore(null));
  }, [canShow, libraryId]);

  useEffect(() => {
    setDismissed(false);
    loadStore();
  }, [loadStore]);

  useEffect(() => {
    if (!canShow) return;
    const onChanged = () => loadStore();
    window.addEventListener(VAULT_STORE_CHANGED_EVENT, onChanged);
    window.addEventListener("focus", onChanged);
    return () => {
      window.removeEventListener(VAULT_STORE_CHANGED_EVENT, onChanged);
      window.removeEventListener("focus", onChanged);
    };
  }, [canShow, loadStore]);

  const picker = useModelFolderPicker({
    libraryId,
    onSaved: (saved) => setStore(saved),
  });

  const storage = typeof localStorage !== "undefined" ? localStorage : null;
  const visible = !dismissed && shouldShowModelFolderHomeLine(env, store, libraryId, storage);

  if (!visible && !picker.hasMismatch) return null;

  return (
    <>
      {visible && (
        <div className="model-folder-line" role="status">
          <span className="model-folder-line-text">
            This library keeps its models in a separate folder.
          </span>
          <span className="model-folder-line-actions">
            <button type="button" className="btn small-btn" disabled={picker.busy} onClick={() => void picker.pick()}>
              {picker.busy ? "Checking…" : "Choose folder…"}
            </button>
            <button
              type="button"
              className="linkish small muted"
              disabled={picker.busy}
              onClick={() => {
                dismissModelFolderReminder(storage, libraryId);
                setDismissed(true);
              }}
            >
              Don't remind me on this computer
            </button>
          </span>
        </div>
      )}
      {picker.error && !picker.hasMismatch && <div className="notice error">{picker.error}</div>}
      {picker.mismatchModal}
    </>
  );
}
