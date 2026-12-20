import { useEffect } from "react";

/**
 * The Back button in the phone's top bar (far right, where a thumb finds it):
 * a page with a view inside it (a Vault model…) registers how to go back.
 * Dialogs need nothing: the bar's Back closes the top one.
 */
type Handler = () => void;
const stack: Handler[] = [];
const subs = new Set<() => void>();
const changed = () => subs.forEach((f) => f());

export function onBackChange(f: () => void): () => void {
  subs.add(f);
  return () => subs.delete(f);
}
export const topBack = (): Handler | undefined => stack[stack.length - 1];

/** While `back` is set, the phone's top bar shows Back, which calls it. */
export function useBack(back: Handler | null | undefined) {
  useEffect(() => {
    if (!back) return;
    stack.push(back);
    changed();
    return () => {
      const i = stack.lastIndexOf(back);
      if (i >= 0) stack.splice(i, 1);
      changed();
    };
  }, [back]);
}
