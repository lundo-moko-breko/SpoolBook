// Pure draft-row helpers for confirming a newly scanned multi-roll box.
// Zero DOM, Vite, or API imports so `node --test` can run directly.

import type { LabelText } from "./identify.pure.ts";

/** Editable row when confirming a newly read multi-roll box. */
export interface DraftPackRow {
  color: string;
  count: number;
  hex?: string;
  weight_g?: number;
}

/**
 * Build initial pack rows from a multi-roll label reading.
 * Never guesses a color that was not read from the label: any unread rolls
 * become a row with an empty color ("Color not read" in the UI).
 */
export function draftRowsFromLabel(
  label: LabelText,
  findHex?: (name: string) => string | undefined,
): DraftPackRow[] {
  const colors = label.colors?.length ? label.colors : label.color ? [label.color] : [];
  const total = label.count && label.count > 1 ? label.count : Math.max(colors.length, 2);

  if (colors.length === 0) {
    return [{ color: "", count: total, weight_g: label.weight_g }];
  }

  const rows: DraftPackRow[] = colors.map((color) => ({
    color,
    count: 1,
    hex: findHex?.(color),
    weight_g: label.weight_g,
  }));

  if (total > colors.length) {
    rows.push({
      color: "",
      count: total - colors.length,
      weight_g: label.weight_g,
    });
  }

  return rows;
}

/** True when there is one read color and at least one unread row that could match it. */
export function canApplyAllSameColor(rows: DraftPackRow[]): boolean {
  const named = rows.filter((r) => r.color.trim().length > 0 && r.count > 0);
  const unread = rows.filter((r) => r.color.trim().length === 0 && r.count > 0);
  return named.length === 1 && unread.length >= 1;
}

/** Collapse one named row + unread row(s) into a single row with the combined spool count. */
export function applyAllSameColor(rows: DraftPackRow[]): DraftPackRow[] {
  if (!canApplyAllSameColor(rows)) return rows;
  const named = rows.find((r) => r.color.trim().length > 0 && r.count > 0)!;
  const total = rows.reduce((n, r) => n + Math.max(0, r.count), 0);
  return [{ ...named, count: Math.max(1, total) }];
}

/** "Yes, add these spools" stays disabled until a filament is chosen and every row has a color. */
export function canConfirmPack(hasReagent: boolean, rows: DraftPackRow[]): boolean {
  return hasReagent && rows.length > 0 && rows.every((r) => r.color.trim().length > 0 && r.count > 0);
}

/** Total spool count across all draft rows. */
export function packDraftTotal(rows: DraftPackRow[]): number {
  return rows.reduce((n, r) => n + Math.max(0, r.count), 0);
}

/** Count of spools still missing a color name. */
export function missingColorCount(rows: DraftPackRow[]): number {
  return rows.filter((r) => !r.color.trim()).reduce((n, r) => n + Math.max(0, r.count), 0);
}

/** Adjust a row's spool count via stepper buttons, clamped to [1, 20]. */
export function stepPackRowCount(rows: DraftPackRow[], index: number, delta: number): DraftPackRow[] {
  return rows.map((row, i) =>
    i === index ? { ...row, count: Math.max(1, Math.min(20, row.count + delta)) } : row,
  );
}

/** Short label for the pack codes that will be saved with the box. */
export function packCodesLabel(codes: string[]): string {
  if (!codes.length) return "";
  return codes.length === 1 ? `Pack code: ${codes[0]}` : `Pack codes: ${codes.join(", ")}`;
}
