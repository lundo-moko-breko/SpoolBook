import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react";

export type LoreContextKind =
  | "companion"
  | "reagent"
  | "stash_filament"
  | "spool"
  | "artifact"
  | "ticket"
  | "print";

export interface LoreContext {
  kind: LoreContextKind;
  id: string;
  /** Human-readable label used in the sidebar header and pre-filled `@`-tags. */
  label?: string;
  /** Optional reagent_id when `kind === "stash_filament"` (if distinct from `id`). */
  reagentId?: string;
  /** Optional Vault artifact file names (paths, original_name, title) for filename-based print matching. */
  artifactFiles?: string[];
}

interface StackEntry {
  token: string;
  ctx: LoreContext;
}

interface LoreContextStore {
  current: LoreContext | null;
  setEntry: (token: string, ctx: LoreContext | null) => void;
}

const LoreCtx = createContext<LoreContextStore | null>(null);

/**
 * Provides the active record context to the Lore sidebar.
 * Maintains a registration stack so nested detail views (e.g. a SpoolDetail modal
 * opened over My filaments) temporarily override the underlying page context and
 * cleanly restore it on unmount.
 */
export function LoreContextProvider(props: { children: ReactNode }) {
  const [stack, setStack] = useState<StackEntry[]>([]);

  const setEntry = useCallback((token: string, ctx: LoreContext | null) => {
    setStack((prev) => {
      const idx = prev.findIndex((e) => e.token === token);
      if (!ctx) {
        if (idx === -1) return prev;
        return prev.filter((e) => e.token !== token);
      }
      if (idx !== -1) {
        const cur = prev[idx].ctx;
        const sameFiles =
          cur.artifactFiles === ctx.artifactFiles ||
          (Array.isArray(cur.artifactFiles) &&
            Array.isArray(ctx.artifactFiles) &&
            cur.artifactFiles.length === ctx.artifactFiles.length &&
            cur.artifactFiles.every((f, i) => f === ctx.artifactFiles![i]));
        if (
          cur.kind === ctx.kind &&
          cur.id === ctx.id &&
          cur.label === ctx.label &&
          cur.reagentId === ctx.reagentId &&
          sameFiles
        ) {
          return prev;
        }
        const next = prev.slice();
        next[idx] = { token, ctx };
        return next;
      }
      return [...prev, { token, ctx }];
    });
  }, []);

  const current = stack.length > 0 ? stack[stack.length - 1].ctx : null;
  const value = useMemo(() => ({ current, setEntry }), [current, setEntry]);

  return <LoreCtx.Provider value={value}>{props.children}</LoreCtx.Provider>;
}

/**
 * Registers the currently open record as the Lore sidebar's context.
 * Pass `null` when no record is open; automatically clears on unmount.
 */
export function useLoreContext(ctx: LoreContext | null): void {
  const store = useContext(LoreCtx);
  const setEntry = store?.setEntry;
  const token = useId();
  const kind = ctx?.kind;
  const id = ctx?.id;
  const label = ctx?.label;
  const reagentId = ctx?.reagentId;
  const filesKey = ctx?.artifactFiles?.join("\0") ?? "";

  useEffect(() => {
    if (!setEntry) return;
    if (!kind || !id) {
      setEntry(token, null);
      return;
    }
    setEntry(token, {
      kind,
      id,
      ...(label !== undefined ? { label } : {}),
      ...(reagentId !== undefined ? { reagentId } : {}),
      ...(filesKey ? { artifactFiles: filesKey.split("\0") } : {}),
    });
    return () => {
      setEntry(token, null);
    };
  }, [setEntry, token, kind, id, label, reagentId, filesKey]);
}

/** Reads the active Lore context (or `null` for the general Lore summary). */
export function useCurrentLoreContext(): LoreContext | null {
  return useContext(LoreCtx)?.current ?? null;
}
