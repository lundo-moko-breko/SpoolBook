import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { portal } from "./portal";

/**
 * A page's side panel with file folder tabs. On a wide page it sits beside the
 * content (put away, its tabs stay at the edge); otherwise it slides out as a drawer,
 * put on <body> so an iPhone doesn't draw the top bar over its tabs.
 */
export default function SidePanel<T extends string>(props: {
  /** For screen readers and element ids: "Vault", "My filaments". */
  name: string;
  id: string;
  tabs: readonly { id: T; label: string }[];
  tab: T;
  /** Brings a tab to the front, and opens the panel if it's put away. */
  onTab: (tab: T) => void;
  onHide: () => void;
  desktopOpen: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  className?: string;
  children: ReactNode;
}) {
  const { id, tabs, tab, onTab, desktopOpen, mobileOpen } = props;
  const label = `${props.name} side panel`;
  const tabRefs = useRef(new Map<T, HTMLButtonElement>());
  const onTabKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const i = tabs.findIndex((t) => t.id === tab) + (e.key === "ArrowRight" ? 1 : -1);
    const next = tabs[(i + tabs.length) % tabs.length].id;
    onTab(next);
    tabRefs.current.get(next)?.focus();
  };

  if (!desktopOpen && !mobileOpen)
    return (
      <div className="vault-rail" role="group" aria-label={label}>
        {tabs.map((t) => (
          <button key={t.id} type="button" className="vault-rail-tab" aria-expanded={false} title={`Show ${t.label.toLowerCase()}`} onClick={() => onTab(t.id)}>
            <span>{t.label}</span>
          </button>
        ))}
      </div>
    );

  const panel = (
    <>
      {mobileOpen && <div className={`vault-tree-backdrop ${props.className ?? ""}`} aria-hidden="true" onClick={props.onCloseMobile} />}
      <aside
        className={`vault-tree-panel${desktopOpen ? " desk-open" : ""}${mobileOpen ? " mobile-open" : ""} ${props.className ?? ""}`}
        aria-label={label}
      >
        <div className="vault-tree-head">
          <div className="vault-tabs" role="tablist" aria-label={label} onKeyDown={onTabKey}>
            {tabs.map((t) => (
              <button
                key={t.id}
                ref={(el) => {
                  if (el) tabRefs.current.set(t.id, el);
                  else tabRefs.current.delete(t.id);
                }}
                type="button"
                role="tab"
                id={`${id}-tab-${t.id}`}
                aria-controls={`${id}-side-body`}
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
            <button type="button" className="modal-x vault-tree-close" onClick={props.onCloseMobile} aria-label="Close the side panel">
              ×
            </button>
          ) : (
            <button type="button" className="vault-side-hide" onClick={props.onHide} aria-label="Hide the side panel" title="Hide the side panel">
              ‹
            </button>
          )}
        </div>
        <div id={`${id}-side-body`} className="vault-side-body" role="tabpanel" aria-labelledby={`${id}-tab-${tab}`}>
          {props.children}
        </div>
      </aside>
    </>
  );
  return mobileOpen ? portal(panel) : panel;
}
