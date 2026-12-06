import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Puts a dialog straight on <body>. Inside the page it sat in the page's
 * scrolling box, and on iPhones that kept it under the top and tab bars,
 * with Save and Cancel out of reach.
 */
export function portal(el: ReactNode) {
  return createPortal(el, document.body);
}
