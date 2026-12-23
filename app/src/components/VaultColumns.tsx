import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import CloseX from "./CloseX";
import {
  VAULT_COLUMN_MAP,
  applyLayout,
  defaultVaultColumnPrefs,
  reorderColumns,
  toggleColumnVisible,
  type VaultColumnKey,
  type VaultColumnLayout,
  type VaultColumnPrefs,
} from "../vaultColumns.pure";

export interface VaultColumnsControlProps {
  prefs: VaultColumnPrefs;
  layouts: readonly VaultColumnLayout[];
  canSaveLayouts: boolean;
  isPhone: boolean;
  layoutBusy?: boolean;
  layoutError?: string | null;
  onChangePrefs: (next: VaultColumnPrefs) => void;
  onSaveLayout: (name: string) => Promise<boolean>;
  onRenameLayout: (id: string, name: string) => Promise<void> | void;
  onDeleteLayout: (id: string) => Promise<void> | void;
  onClearLayoutError?: () => void;
}

/** Split button rendered in the sticky right column of the Vault list header. */
export function VaultColumnsControl(props: VaultColumnsControlProps) {
  const [quickOpen, setQuickOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);

  const openEditor = () => {
    setQuickOpen(false);
    props.onClearLayoutError?.();
    setEditorOpen(true);
  };

  return (
    <div ref={anchorRef} className="vault-cols-split" role="group" aria-label="Columns">
      {props.isPhone ? (
        <button
          type="button"
          className="vault-cols-btn vault-cols-phone-btn"
          aria-expanded={quickOpen}
          aria-haspopup="menu"
          aria-label="Columns"
          title="Choose columns"
          onClick={(e) => {
            e.stopPropagation();
            setQuickOpen((v) => !v);
          }}
        >
          <span className="vault-cols-icon" aria-hidden="true">☰</span>
          <span className="vault-cols-caret" aria-hidden="true">▾</span>
        </button>
      ) : (
        <>
          <button
            type="button"
            className="vault-cols-btn vault-cols-main"
            title="Edit columns and saved layouts"
            aria-label="Edit columns"
            onClick={(e) => {
              e.stopPropagation();
              openEditor();
            }}
          >
            Columns
          </button>
          <button
            type="button"
            className="vault-cols-btn vault-cols-arrow"
            aria-expanded={quickOpen}
            aria-haspopup="menu"
            aria-label="Quick pick columns"
            title="Quick pick columns"
            onClick={(e) => {
              e.stopPropagation();
              setQuickOpen((v) => !v);
            }}
          >
            ▾
          </button>
        </>
      )}
      {quickOpen && (
        <VaultColumnsQuickPick
          anchorRef={anchorRef}
          prefs={props.prefs}
          layouts={props.layouts}
          isPhone={props.isPhone}
          onChangePrefs={props.onChangePrefs}
          onOpenEditor={openEditor}
          onClose={() => setQuickOpen(false)}
        />
      )}
      {editorOpen && !props.isPhone && (
        <VaultColumnsEditor
          prefs={props.prefs}
          layouts={props.layouts}
          canSaveLayouts={props.canSaveLayouts}
          busy={props.layoutBusy}
          error={props.layoutError}
          onChangePrefs={props.onChangePrefs}
          onSaveLayout={props.onSaveLayout}
          onRenameLayout={props.onRenameLayout}
          onDeleteLayout={props.onDeleteLayout}
          onClose={() => setEditorOpen(false)}
        />
      )}
    </div>
  );
}

interface QuickPickProps {
  anchorRef: React.RefObject<HTMLElement | null>;
  prefs: VaultColumnPrefs;
  layouts: readonly VaultColumnLayout[];
  isPhone: boolean;
  onChangePrefs: (next: VaultColumnPrefs) => void;
  onOpenEditor: () => void;
  onClose: () => void;
}

function VaultColumnsQuickPick({
  anchorRef,
  prefs,
  layouts,
  isPhone,
  onChangePrefs,
  onOpenEditor,
  onClose,
}: QuickPickProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number }>({
    top: 80,
    left: 12,
    maxHeight: 420,
  });

  useLayoutEffect(() => {
    const update = () => {
      const anchor = anchorRef.current?.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(248, vw - 16);
      const top = anchor ? Math.min(anchor.bottom + 6, vh - 120) : 80;
      const left = anchor
        ? Math.max(8, Math.min(anchor.right - width, vw - width - 8))
        : Math.max(8, vw - width - 8);
      setPos({ top, left, maxHeight: Math.max(180, vh - top - 16) });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchorRef]);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (menuRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchorRef, onClose]);

  const visibleSet = new Set(prefs.visible);

  return createPortal(
    <div
      ref={menuRef}
      className="vault-cols-menu"
      role="menu"
      aria-label="Quick pick columns"
      style={{ top: pos.top, left: pos.left, maxHeight: pos.maxHeight }}
    >
      {layouts.length > 0 && (
        <div className="vault-cols-menu-section">
          <div className="vault-cols-menu-heading">Saved layouts</div>
          {layouts.map((l) => {
            const active = prefs.activeLayoutId === l.id;
            return (
              <button
                key={l.id}
                type="button"
                role="menuitem"
                className={`vault-cols-menu-layout${active ? " active" : ""}`}
                onClick={() => {
                  onChangePrefs(applyLayout(l));
                  onClose();
                }}
              >
                <span className="vault-cols-menu-layout-name">{l.name}</span>
                {active && <span className="vault-cols-check" aria-hidden="true">✓</span>}
              </button>
            );
          })}
        </div>
      )}
      <div className="vault-cols-menu-section">
        <div className="vault-cols-menu-heading">Columns</div>
        {prefs.order.map((key) => {
          const def = VAULT_COLUMN_MAP.get(key);
          if (!def) return null;
          const checked = def.required || visibleSet.has(key);
          return (
            <label key={key} className={`vault-cols-menu-item${def.required ? " locked" : ""}`}>
              <input
                type="checkbox"
                checked={checked}
                disabled={Boolean(def.required)}
                onChange={() => onChangePrefs(toggleColumnVisible(prefs, key))}
              />
              <span>{def.label}</span>
              {def.required && <span className="muted small">Always</span>}
            </label>
          );
        })}
      </div>
      {!isPhone && (
        <div className="vault-cols-menu-foot">
          <button
            type="button"
            className="linkish vault-cols-menu-edit"
            onClick={onOpenEditor}
          >
            Edit order &amp; layouts…
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
}

interface EditorProps {
  prefs: VaultColumnPrefs;
  layouts: readonly VaultColumnLayout[];
  canSaveLayouts: boolean;
  busy?: boolean;
  error?: string | null;
  onChangePrefs: (next: VaultColumnPrefs) => void;
  onSaveLayout: (name: string) => Promise<boolean>;
  onRenameLayout: (id: string, name: string) => Promise<void> | void;
  onDeleteLayout: (id: string) => Promise<void> | void;
  onClose: () => void;
}

function VaultColumnsEditor({
  prefs,
  layouts,
  canSaveLayouts,
  busy,
  error,
  onChangePrefs,
  onSaveLayout,
  onRenameLayout,
  onDeleteLayout,
  onClose,
}: EditorProps) {
  const [newName, setNewName] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [dragKey, setDragKey] = useState<VaultColumnKey | null>(null);
  const [dropKey, setDropKey] = useState<VaultColumnKey | null>(null);
  const visibleSet = new Set(prefs.visible);

  const move = (from: VaultColumnKey, to: VaultColumnKey) =>
    onChangePrefs({ ...prefs, order: reorderColumns(prefs.order, from, to), activeLayoutId: null });

  // Pointer events, not HTML drag and drop: the desktop app's window takes those
  // drops for itself, and touch screens don't send them.
  const startReorder = (e: React.PointerEvent<HTMLElement>, from: VaultColumnKey) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.focus();
    setDragKey(from);
    const over = (ev: PointerEvent) =>
      (document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>("[data-col-row]")?.dataset.colRow ?? null) as VaultColumnKey | null;
    const onMove = (ev: PointerEvent) => setDropKey(over(ev));
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", stop);
      setDragKey(null);
      setDropKey(null);
    };
    const onUp = (ev: PointerEvent) => {
      const to = over(ev);
      stop();
      if (to && to !== from) move(from, to);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", stop);
  };
  const reorderKey = (e: React.KeyboardEvent, key: VaultColumnKey) => {
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
    e.preventDefault();
    const to = prefs.order[prefs.order.indexOf(key) + (e.key === "ArrowUp" ? -1 : 1)];
    if (to) move(key, to);
  };

  const handleSave = async () => {
    const clean = newName.trim();
    if (!clean) return;
    if (await onSaveLayout(clean)) setNewName("");
  };

  const commitRename = async (id: string) => {
    const clean = renameText.trim();
    if (!clean) {
      setRenamingId(null);
      return;
    }
    await onRenameLayout(id, clean);
    setRenamingId(null);
    setRenameText("");
  };

  return createPortal(
    <div
      className="overlay center"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal vault-cols-modal" role="dialog" aria-modal="true" aria-labelledby="vault-cols-title">
        <CloseX />
        <div className="vault-cols-modal-head">
          <h2 id="vault-cols-title">Vault list columns</h2>
          <p className="muted small">Check fields to show or hide. Drag the dots to change the order, or focus them and press the arrow keys.</p>
        </div>
        {error && <div className="notice error">{error}</div>}
        <div className="vault-cols-editor-body">
          <div className="vault-cols-list-pane">
            <div className="vault-cols-pane-head">
              <span className="vault-cols-pane-title">Fields</span>
              <button
                type="button"
                className="btn small-btn"
                onClick={() => onChangePrefs(defaultVaultColumnPrefs())}
              >
                Reset to default
              </button>
            </div>
            <ul className="vault-cols-drag-list" role="list">
              {prefs.order.map((key) => {
                const def = VAULT_COLUMN_MAP.get(key);
                if (!def) return null;
                const checked = def.required || visibleSet.has(key);
                const isDragging = dragKey === key;
                const isDropTarget = dropKey === key && dragKey !== key;
                return (
                  <li
                    key={key}
                    className={`vault-cols-drag-row${isDragging ? " dragging" : ""}${isDropTarget ? " drop-target" : ""}`}
                    data-col-row={key}
                  >
                    <button
                      type="button"
                      className="vault-cols-grip"
                      aria-label={`Move ${def.label}`}
                      title="Drag to reorder"
                      onPointerDown={(e) => startReorder(e, key)}
                      onKeyDown={(e) => reorderKey(e, key)}
                    >
                      ⋮⋮
                    </button>
                    <label className="vault-cols-row-label">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={Boolean(def.required)}
                        onChange={() => onChangePrefs(toggleColumnVisible(prefs, key))}
                      />
                      <span>{def.label}</span>
                    </label>
                    {def.required && <span className="muted small">Always on</span>}
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="vault-cols-layouts-pane">
            <div className="vault-cols-pane-head">
              <span className="vault-cols-pane-title">Saved layouts</span>
            </div>
            {layouts.length === 0 ? (
              <p className="muted small">No saved layouts yet. Save the current columns to reuse them on other computers.</p>
            ) : (
              <ul className="vault-cols-layouts-list" role="list">
                {layouts.map((l) => {
                  const active = prefs.activeLayoutId === l.id;
                  const editing = renamingId === l.id;
                  return (
                    <li key={l.id} className={`vault-cols-layout-row${active ? " active" : ""}`}>
                      {editing ? (
                        <form
                          className="vault-cols-rename-form"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void commitRename(l.id);
                          }}
                        >
                          <input
                            type="text"
                            value={renameText}
                            onChange={(e) => setRenameText(e.target.value)}
                            aria-label="Layout name"
                            autoFocus
                          />
                          <button type="submit" className="btn small-btn primary" disabled={busy || !renameText.trim()}>
                            Save
                          </button>
                          <button type="button" className="btn small-btn" onClick={() => setRenamingId(null)}>
                            Cancel
                          </button>
                        </form>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="vault-cols-layout-apply"
                            onClick={() => onChangePrefs(applyLayout(l))}
                            title={`Apply ${l.name}`}
                          >
                            <span>{l.name}</span>
                            {active && <span className="vault-cols-active-tag">Active</span>}
                          </button>
                          {canSaveLayouts && (
                            <div className="vault-cols-layout-actions">
                              <button
                                type="button"
                                className="btn small-btn"
                                disabled={busy}
                                onClick={() => {
                                  setRenamingId(l.id);
                                  setRenameText(l.name);
                                }}
                              >
                                Rename
                              </button>
                              <button
                                type="button"
                                className="btn small-btn"
                                disabled={busy}
                                onClick={() => void onDeleteLayout(l.id)}
                              >
                                Delete
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {canSaveLayouts ? (
              <form
                className="vault-cols-save-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSave();
                }}
              >
                <input
                  type="text"
                  placeholder="Layout name…"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  aria-label="New layout name"
                />
                <button type="submit" className="btn primary small-btn" disabled={busy || !newName.trim()}>
                  Save current
                </button>
              </form>
            ) : (
              <p className="muted small">Saved layouts can only be edited when connected to a writable library.</p>
            )}
          </div>
        </div>
        <div className="vault-cols-modal-foot">
          <button type="button" className="btn primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
