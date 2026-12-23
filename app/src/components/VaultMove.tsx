import { useMemo, useState } from "react";
import type { Artifact } from "../types";
import { fieldsForBranch, sameLocation, type TreeNode } from "../vaultTree.pure";
import CloseX from "./CloseX";

function hasChildBranches(node: TreeNode): boolean {
  return node.children.some((c) => !c.modelId);
}

/** Branches-only tree picker modal for moving a model without drag-and-drop. */
export function VaultMovePicker(props: {
  model: Artifact;
  nodes: TreeNode[];
  onPick: (branchKey: string) => void;
  onClose: () => void;
}) {
  const { model, nodes, onPick, onClose } = props;
  // Start with top-level ownership branches expanded so destinations are one tap away.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(nodes.map((n) => n.key)));

  const toggle = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const branchNodes = useMemo(() => nodes.filter((n) => !n.modelId), [nodes]);

  const renderBranches = (list: TreeNode[], depth: number) =>
    list
      .filter((n) => !n.modelId)
      .map((node) => {
        const subBranches = node.children.filter((c) => !c.modelId);
        const expandable = subBranches.length > 0;
        const isExpanded = expandable && expanded.has(node.key);
        const fields = fieldsForBranch(nodes, node.key);
        const isCurrent = fields ? sameLocation(model, fields) : true;

        return (
          <div key={node.key} className="vault-move-branch">
            <div className="vault-move-row" style={{ paddingLeft: `${8 + depth * 16}px` }}>
              {expandable ? (
                <button
                  type="button"
                  className={`vault-tree-chev${isExpanded ? " open" : ""}`}
                  aria-expanded={isExpanded}
                  aria-label={`${isExpanded ? "Collapse" : "Expand"} ${node.label}`}
                  onClick={() => toggle(node.key)}
                >
                  <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                    <path d="M4 2.5 L8 6 L4 9.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              ) : (
                <span className="vault-move-spacer" aria-hidden="true" />
              )}
              <button
                type="button"
                className={`vault-move-pick${isCurrent ? " current" : ""}`}
                disabled={isCurrent}
                onClick={() => onPick(node.key)}
              >
                <span className="vault-tree-label">{node.label}</span>
                {isCurrent ? (
                  <span className="vault-move-here">Current</span>
                ) : (
                  <span className="vault-tree-count">{node.count}</span>
                )}
              </button>
            </div>
            {isExpanded && hasChildBranches(node) && (
              <div className="vault-tree-group">{renderBranches(subBranches, depth + 1)}</div>
            )}
          </div>
        );
      });

  return (
    <div className="overlay center" onClick={onClose}>
      <div
        className="modal vault-move-picker"
        role="dialog"
        aria-label={`Move ${model.title}`}
        onClick={(e) => e.stopPropagation()}
      >
        <CloseX />
        <h2>Move “{model.title}” to…</h2>
        <p className="muted small">Choose a folder branch. Its folder will move in the model store.</p>
        {branchNodes.length > 0 ? (
          <div className="vault-move-tree" role="group" aria-label="Destination folders">
            {renderBranches(branchNodes, 0)}
          </div>
        ) : (
          <div className="muted small">No folders available yet.</div>
        )}
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/** Confirmation card shown before moving a model to a new folder branch. */
export function VaultMoveConfirm(props: {
  model: Artifact;
  targetPath: string;
  busy: boolean;
  error: string | null;
  onConfirm: (skipFuture: boolean) => void;
  onCancel: () => void;
}) {
  const [skip, setSkip] = useState(false);

  return (
    <div className="overlay center" onClick={props.busy ? undefined : props.onCancel}>
      <div
        className="modal vault-move-confirm"
        role="dialog"
        aria-label={`Move ${props.model.title}`}
        onClick={(e) => e.stopPropagation()}
      >
        <CloseX />
        <h2>
          Move “{props.model.title}” to {props.targetPath}?
        </h2>
        <p className="muted small">Its folder will move in the model store.</p>
        {props.error && <div className="notice error">{props.error}</div>}
        <label className="vault-move-skip">
          <input
            type="checkbox"
            checked={skip}
            disabled={props.busy}
            onChange={(e) => setSkip(e.target.checked)}
          />
          <span>Don&apos;t ask again on this device</span>
        </label>
        <div className="modal-foot">
          <button type="button" className="btn" disabled={props.busy} onClick={props.onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={props.busy}
            onClick={() => props.onConfirm(skip)}
          >
            {props.busy ? "Moving…" : "Move"}
          </button>
        </div>
      </div>
    </div>
  );
}
