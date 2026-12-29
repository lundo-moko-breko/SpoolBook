import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { VaultSideTab } from "../vaultViewPrefs.pure";
import type { TreeNode, VaultTreeShortcut } from "../vaultTree.pure";
import { BRANCH_EXPANDABLE_ATTR, BRANCH_KEY_ATTR } from "../vaultDrag.pure";
import type { DragStartProps } from "../useModelDrag";

export interface VaultTreeProps {
  nodes: TreeNode[];
  totalCount: number;
  reviewCount: number;
  recentCount: number;
  editedCount: number;
  expanded: Set<string>;
  selected: string | null;
  activeModelId?: string | null;
  shortcut: VaultTreeShortcut;
  /** The tab in front, and what the Tools tab holds. */
  tab: VaultSideTab;
  tools: ReactNode;
  /** Brings a tab to the front, and opens the panel if it's put away. */
  onTab: (tab: VaultSideTab) => void;
  /** Puts the panel away (its tabs stay at the edge). */
  onHide: () => void;
  desktopOpen: boolean;
  mobileOpen: boolean;
  canMove?: boolean;
  dropTargetKey?: string | null;
  dragProps?: (modelId: string, label: string) => DragStartProps;
  onToggleExpand: (key: string) => void;
  onSelectBranch: (key: string) => void;
  onSelectShortcut: (shortcut: VaultTreeShortcut) => void;
  onOpenModel: (modelId: string) => void;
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

const SIDE_TABS: { id: VaultSideTab; label: string }[] = [
  { id: "folders", label: "Folders" },
  { id: "tools", label: "Tools" },
];

/** The Vault's side panel (a slide-out drawer on phones), with file folder tabs: the folder tree, and tools. */
export default function VaultTree(props: VaultTreeProps) {
  const {
    nodes,
    totalCount,
    reviewCount,
    recentCount,
    editedCount,
    expanded,
    selected,
    activeModelId = null,
    shortcut,
    tab,
    tools,
    onTab,
    onHide,
    desktopOpen,
    mobileOpen,
    canMove = false,
    dropTargetKey = null,
    dragProps,
    onToggleExpand,
    onSelectBranch,
    onSelectShortcut,
    onOpenModel,
    onMoveModel,
    onCloseMobile,
  } = props;

  const flat = useMemo(() => flattenVisible(nodes, expanded), [nodes, expanded]);
  const [focusedKey, setFocusedKey] = useState<string | null>(selected ?? flat[0]?.node.key ?? null);
  const itemRefs = useRef(new Map<string, HTMLDivElement>());

  const activeFocusKey = useMemo(() => {
    if (focusedKey && flat.some((f) => f.node.key === focusedKey)) return focusedKey;
    if (activeModelId) {
      const leaf = flat.find((f) => f.node.modelId === activeModelId);
      if (leaf) return leaf.node.key;
    }
    if (selected && flat.some((f) => f.node.key === selected)) return selected;
    return flat[0]?.node.key ?? null;
  }, [activeModelId, flat, focusedKey, selected]);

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

  const renderNodes = (list: TreeNode[], depth: number, parentKey: string | null) =>
    list.map((node) => {
      const isLeaf = Boolean(node.modelId);
      const isExpanded = !isLeaf && expanded.has(node.key);
      const isSelected = !isLeaf && selected === node.key;
      const isActiveModel = isLeaf && Boolean(activeModelId && node.modelId === activeModelId);
      const isDropTarget = !isLeaf && dropTargetKey === node.key;
      const isFocusable = activeFocusKey === node.key;
      const flatItem: FlatItem = { node, parentKey };
      const leafDrag = isLeaf && node.modelId && dragProps ? dragProps(node.modelId, node.label) : undefined;
      const branchAttrs = !isLeaf
        ? {
            [BRANCH_KEY_ATTR]: node.key,
            [BRANCH_EXPANDABLE_ATTR]: !isExpanded && node.children.length > 0 ? "true" : undefined,
          }
        : undefined;

      return (
        <div key={node.key} className="vault-tree-branch">
          <div
            ref={(el) => {
              if (el) itemRefs.current.set(node.key, el);
              else itemRefs.current.delete(node.key);
            }}
            role="treeitem"
            aria-expanded={isLeaf ? undefined : isExpanded}
            aria-selected={isSelected || isActiveModel}
            aria-current={isActiveModel ? "page" : undefined}
            tabIndex={isFocusable ? 0 : -1}
            className={`vault-tree-row${isSelected || isActiveModel ? " active" : ""}${isLeaf ? " leaf" : ""}${isDropTarget ? " drop-target" : ""}`}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() => (node.modelId ? pickModel(node.modelId, node.key) : pickBranch(node.key))}
            onFocus={() => setFocusedKey(node.key)}
            onKeyDown={(e) => onTreeKeyDown(e, flatItem)}
            {...branchAttrs}
            {...leafDrag}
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

  const tabRefs = useRef(new Map<VaultSideTab, HTMLButtonElement>());
  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = tab === "folders" ? "tools" : "folders";
    onTab(next);
    tabRefs.current.get(next)?.focus();
  };

  // Put away: the tabs stay at the edge, standing up. Phones have a button for the drawer instead.
  if (!desktopOpen && !mobileOpen)
    return (
      <div className="vault-rail" role="group" aria-label="Vault side panel">
        {SIDE_TABS.map((t) => (
          <button key={t.id} type="button" className="vault-rail-tab" aria-expanded={false} title={`Show ${t.label.toLowerCase()}`} onClick={() => onTab(t.id)}>
            <span>{t.label}</span>
          </button>
        ))}
      </div>
    );

  return (
    <>
      {mobileOpen && (
        <div className="vault-tree-backdrop" aria-hidden="true" onClick={onCloseMobile} />
      )}
      <aside
        className={`vault-tree-panel${desktopOpen ? " desk-open" : ""}${mobileOpen ? " mobile-open" : ""}`}
        aria-label="Vault side panel"
      >
        <div className="vault-tree-head">
          <div className="vault-tabs" role="tablist" aria-label="Vault side panel" onKeyDown={onTabKey}>
            {SIDE_TABS.map((t) => (
              <button
                key={t.id}
                ref={(el) => {
                  if (el) tabRefs.current.set(t.id, el);
                  else tabRefs.current.delete(t.id);
                }}
                type="button"
                role="tab"
                id={`vault-tab-${t.id}`}
                aria-controls="vault-side-body"
                aria-selected={tab === t.id}
                tabIndex={tab === t.id ? 0 : -1}
                className={`vault-tab${tab === t.id ? " on" : ""}`}
                onClick={() => onTab(t.id)}
              >
                <span>{t.label}</span>
              </button>
            ))}
          </div>
          {mobileOpen ? (
            <button type="button" className="modal-x vault-tree-close" onClick={onCloseMobile} aria-label="Close the side panel">
              ×
            </button>
          ) : (
            <button type="button" className="vault-side-hide" onClick={onHide} aria-label="Hide the side panel" title="Hide the side panel">
              ‹
            </button>
          )}
        </div>

        <div id="vault-side-body" className="vault-side-body" role="tabpanel" aria-labelledby={`vault-tab-${tab}`}>
        {tab === "tools" ? tools : (<>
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
          <button
            type="button"
            className={`vault-tree-shortcut${!selected && shortcut === "edited" ? " active" : ""}`}
            onClick={() => pickShortcut("edited")}
          >
            <span className="vault-tree-label">Recently edited</span>
            <span className="vault-tree-count">{editedCount}</span>
          </button>
        </div>

        {nodes.length > 0 ? (
          <div className="vault-tree" role="tree" aria-label="Folder hierarchy">
            {renderNodes(nodes, 0, null)}
          </div>
        ) : (
          <div className="vault-tree-empty muted small">No folders yet.</div>
        )}
        </>)}
        </div>
      </aside>
    </>
  );
}
