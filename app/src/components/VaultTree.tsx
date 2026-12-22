import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TreeNode, VaultTreeShortcut } from "../vaultTree.pure";
import CloseX from "./CloseX";

export const VAULT_MODEL_DRAG_MIME = "application/x-spoolbook-vault-model";
const AUTO_EXPAND_DELAY_MS = 700;

export interface VaultTreeProps {
  nodes: TreeNode[];
  totalCount: number;
  reviewCount: number;
  recentCount: number;
  expanded: Set<string>;
  selected: string | null;
  shortcut: VaultTreeShortcut;
  desktopOpen: boolean;
  mobileOpen: boolean;
  canMove?: boolean;
  canDrag?: boolean;
  onToggleExpand: (key: string) => void;
  onExpandBranch?: (key: string) => void;
  onSelectBranch: (key: string) => void;
  onSelectShortcut: (shortcut: VaultTreeShortcut) => void;
  onOpenModel: (modelId: string) => void;
  onDropModelOnBranch?: (modelId: string, branchKey: string) => void;
  onMoveModel?: (modelId: string) => void;
  onCloseMobile: () => void;
}

interface FlatItem {
  node: TreeNode;
  parentKey: string | null;
}

function flattenVisible(nodes: TreeNode[], expanded: Set<string>, parentKey: string | null = null): FlatItem[] {
  const out: FlatItem[] = [];
  for (const n of nodes) {
    out.push({ node: n, parentKey });
    if (!n.modelId && expanded.has(n.key) && n.children.length > 0) {
      out.push(...flattenVisible(n.children, expanded, n.key));
    }
  }
  return out;
}

function isModelDrag(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types ?? []);
  return types.includes(VAULT_MODEL_DRAG_MIME) || types.includes("text/plain");
}

/** Folder tree sidebar (and mobile slide-out drawer) for the Vault list view. */
export default function VaultTree(props: VaultTreeProps) {
  const {
    nodes,
    totalCount,
    reviewCount,
    recentCount,
    expanded,
    selected,
    shortcut,
    desktopOpen,
    mobileOpen,
    canMove = false,
    canDrag = false,
    onToggleExpand,
    onExpandBranch,
    onSelectBranch,
    onSelectShortcut,
    onOpenModel,
    onDropModelOnBranch,
    onMoveModel,
    onCloseMobile,
  } = props;

  const flat = useMemo(() => flattenVisible(nodes, expanded), [nodes, expanded]);
  const [focusedKey, setFocusedKey] = useState<string | null>(selected ?? flat[0]?.node.key ?? null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());
  const hoverTimerRef = useRef<{ key: string; id: number } | null>(null);

  const clearHoverExpand = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current.id);
      hoverTimerRef.current = null;
    }
  }, []);

  const clearDragState = useCallback(() => {
    clearHoverExpand();
    setDropTargetKey(null);
  }, [clearHoverExpand]);

  useEffect(() => {
    return () => clearHoverExpand();
  }, [clearHoverExpand]);

  useEffect(() => {
    if (!canDrag) clearDragState();
  }, [canDrag, clearDragState]);

  const activeFocusKey = useMemo(() => {
    if (focusedKey && flat.some((f) => f.node.key === focusedKey)) return focusedKey;
    if (selected && flat.some((f) => f.node.key === selected)) return selected;
    return flat[0]?.node.key ?? null;
  }, [flat, focusedKey, selected]);

  const focusNode = useCallback((key: string) => {
    setFocusedKey(key);
    itemRefs.current.get(key)?.focus();
  }, []);

  // Close mobile drawer on Escape.
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseMobile();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileOpen, onCloseMobile]);

  const pickShortcut = (s: VaultTreeShortcut) => {
    onSelectShortcut(s);
    if (mobileOpen) onCloseMobile();
  };

  const pickBranch = (key: string) => {
    setFocusedKey(key);
    onSelectBranch(key);
    if (mobileOpen) onCloseMobile();
  };

  const pickModel = (modelId: string, key: string) => {
    setFocusedKey(key);
    onOpenModel(modelId);
    if (mobileOpen) onCloseMobile();
  };

  const onTreeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, item: FlatItem) => {
    const idx = flat.findIndex((f) => f.node.key === item.node.key);
    if (idx < 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = flat[idx + 1];
      if (next) focusNode(next.node.key);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = flat[idx - 1];
      if (prev) focusNode(prev.node.key);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (!item.node.modelId) {
        if (!expanded.has(item.node.key)) {
          onToggleExpand(item.node.key);
        } else if (item.node.children.length > 0) {
          focusNode(item.node.children[0].key);
        }
      }
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (!item.node.modelId && expanded.has(item.node.key)) {
        onToggleExpand(item.node.key);
      } else if (item.parentKey) {
        focusNode(item.parentKey);
      }
    } else if (e.key === "Home") {
      e.preventDefault();
      if (flat[0]) focusNode(flat[0].node.key);
    } else if (e.key === "End") {
      e.preventDefault();
      const last = flat[flat.length - 1];
      if (last) focusNode(last.node.key);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (item.node.modelId) {
        pickModel(item.node.modelId, item.node.key);
      } else {
        pickBranch(item.node.key);
      }
    }
  };

  const onBranchDragOver = (e: React.DragEvent<HTMLDivElement>, node: TreeNode, isExpanded: boolean) => {
    if (!canDrag || node.modelId || !onDropModelOnBranch) return;
    if (!isModelDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dropTargetKey !== node.key) {
      setDropTargetKey(node.key);
    }
    if (!isExpanded && node.children.length > 0 && onExpandBranch) {
      if (hoverTimerRef.current?.key !== node.key) {
        clearHoverExpand();
        hoverTimerRef.current = {
          key: node.key,
          id: window.setTimeout(() => {
            hoverTimerRef.current = null;
            onExpandBranch(node.key);
          }, AUTO_EXPAND_DELAY_MS),
        };
      }
    } else if (hoverTimerRef.current?.key !== node.key) {
      clearHoverExpand();
    }
  };

  const onBranchDragLeave = (e: React.DragEvent<HTMLDivElement>, node: TreeNode) => {
    if (!canDrag || node.modelId) return;
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    if (hoverTimerRef.current?.key === node.key) clearHoverExpand();
    setDropTargetKey((prev) => (prev === node.key ? null : prev));
  };

  const onBranchDrop = (e: React.DragEvent<HTMLDivElement>, node: TreeNode) => {
    if (!canDrag || node.modelId || !onDropModelOnBranch) return;
    const modelId =
      e.dataTransfer.getData(VAULT_MODEL_DRAG_MIME) || e.dataTransfer.getData("text/plain");
    clearDragState();
    if (!modelId) return;
    e.preventDefault();
    onDropModelOnBranch(modelId, node.key);
  };

  const renderNodes = (list: TreeNode[], depth: number, parentKey: string | null) =>
    list.map((node) => {
      const isLeaf = Boolean(node.modelId);
      const isExpanded = !isLeaf && expanded.has(node.key);
      const isSelected = !isLeaf && selected === node.key;
      const isDropTarget = !isLeaf && dropTargetKey === node.key;
      const isFocusable = activeFocusKey === node.key;
      const flatItem: FlatItem = { node, parentKey };

      return (
        <div key={node.key} className="vault-tree-branch">
          <div
            ref={(el) => {
              if (el) itemRefs.current.set(node.key, el);
              else itemRefs.current.delete(node.key);
            }}
            role="treeitem"
            aria-expanded={isLeaf ? undefined : isExpanded}
            aria-selected={isSelected}
            tabIndex={isFocusable ? 0 : -1}
            draggable={isLeaf && canDrag}
            className={`vault-tree-row${isSelected ? " active" : ""}${isLeaf ? " leaf" : ""}${isDropTarget ? " drop-target" : ""}`}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() => (node.modelId ? pickModel(node.modelId, node.key) : pickBranch(node.key))}
            onFocus={() => setFocusedKey(node.key)}
            onKeyDown={(e) => onTreeKeyDown(e, flatItem)}
            onDragStart={
              isLeaf && canDrag && node.modelId
                ? (e) => {
                    e.dataTransfer.setData(VAULT_MODEL_DRAG_MIME, node.modelId!);
                    e.dataTransfer.setData("text/plain", node.modelId!);
                    e.dataTransfer.effectAllowed = "move";
                  }
                : undefined
            }
            onDragEnd={isLeaf && canDrag ? clearDragState : undefined}
            onDragOver={!isLeaf && canDrag ? (e) => onBranchDragOver(e, node, isExpanded) : undefined}
            onDragLeave={!isLeaf && canDrag ? (e) => onBranchDragLeave(e, node) : undefined}
            onDrop={!isLeaf && canDrag ? (e) => onBranchDrop(e, node) : undefined}
          >
            {isLeaf ? (
              <span className="vault-tree-leaf-dot" aria-hidden="true" />
            ) : (
              <button
                type="button"
                className={`vault-tree-chev${isExpanded ? " open" : ""}`}
                aria-expanded={isExpanded}
                aria-label={`${isExpanded ? "Collapse" : "Expand"} ${node.label}`}
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleExpand(node.key);
                }}
              >
                <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                  <path d="M4 2.5 L8 6 L4 9.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
            <span className="vault-tree-label" title={node.label}>
              {node.label}
            </span>
            {isLeaf && canMove && onMoveModel && (
              <button
                type="button"
                className="vault-tree-move-btn"
                tabIndex={-1}
                aria-label={`Move ${node.label} to…`}
                title="Move to…"
                onClick={(e) => {
                  e.stopPropagation();
                  if (mobileOpen) onCloseMobile();
                  onMoveModel(node.modelId!);
                }}
              >
                Move to…
              </button>
            )}
            {!isLeaf && <span className="vault-tree-count">{node.count}</span>}
          </div>
          {!isLeaf && isExpanded && node.children.length > 0 && (
            <div role="group" className="vault-tree-group">
              {renderNodes(node.children, depth + 1, node.key)}
            </div>
          )}
        </div>
      );
    });

  if (!desktopOpen && !mobileOpen) return null;

  return (
    <>
      {mobileOpen && (
        <div className="vault-tree-backdrop" aria-hidden="true" onClick={onCloseMobile} />
      )}
      <aside
        className={`vault-tree-panel${desktopOpen ? " desk-open" : ""}${mobileOpen ? " mobile-open" : ""}`}
        aria-label="Vault folders"
      >
        <div className="vault-tree-head">
          <span className="vault-tree-title">Folders</span>
          {mobileOpen && (
            <button type="button" className="modal-x vault-tree-close" onClick={onCloseMobile} aria-label="Close folders">
              <CloseX />
            </button>
          )}
        </div>

        <div className="vault-tree-shortcuts" role="group" aria-label="Vault shortcuts">
          <button
            type="button"
            className={`vault-tree-shortcut${!selected && shortcut === "all" ? " active" : ""}`}
            onClick={() => pickShortcut("all")}
          >
            <span className="vault-tree-label">All models</span>
            <span className="vault-tree-count">{totalCount}</span>
          </button>
          {reviewCount > 0 && (
            <button
              type="button"
              className={`vault-tree-shortcut review${!selected && shortcut === "review" ? " active" : ""}`}
              onClick={() => pickShortcut("review")}
            >
              <span className="vault-tree-label">Incoming review</span>
              <span className="vault-tree-count">{reviewCount}</span>
            </button>
          )}
          <button
            type="button"
            className={`vault-tree-shortcut${!selected && shortcut === "recent" ? " active" : ""}`}
            onClick={() => pickShortcut("recent")}
          >
            <span className="vault-tree-label">Recently added</span>
            <span className="vault-tree-count">{recentCount}</span>
          </button>
        </div>

        {nodes.length > 0 ? (
          <div className="vault-tree" role="tree" aria-label="Folder hierarchy">
            {renderNodes(nodes, 0, null)}
          </div>
        ) : (
          <div className="vault-tree-empty muted small">No folders yet.</div>
        )}
      </aside>
    </>
  );
}
