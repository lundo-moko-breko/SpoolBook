// Pure helpers for Home MonitorBox stability, first-run library messaging,
// Orca handoff toast formatting, and printer-page print log summaries.
// Zero DOM/API imports so `node --test` can execute directly.

export const SHOW_MONITOR_KEY = "spoolbook.home.showMonitor";
export const PRINTER_COUNT_KEY = "spoolbook.home.printerCount";
export const DEFAULT_PRINTER_COUNT = 2;

export interface KeyStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function readShowMonitor(store?: KeyStore | null): boolean {
  try {
    const raw = store?.getItem(SHOW_MONITOR_KEY);
    if (raw === null || raw === undefined) return true;
    return raw !== "0" && raw !== "false";
  } catch {
    return true;
  }
}

export function writeShowMonitor(store: KeyStore | null | undefined, show: boolean): void {
  try {
    store?.setItem(SHOW_MONITOR_KEY, show ? "1" : "0");
  } catch {
    /* private mode or storage unavailable */
  }
}

export function readLastPrinterCount(store?: KeyStore | null): number {
  try {
    const raw = store?.getItem(PRINTER_COUNT_KEY);
    if (raw === null || raw === undefined || raw === "") return DEFAULT_PRINTER_COUNT;
    const n = Number.parseInt(raw, 10);
    if (!Number.isFinite(n) || n < 0) return DEFAULT_PRINTER_COUNT;
    return Math.min(n, 24);
  } catch {
    return DEFAULT_PRINTER_COUNT;
  }
}

export function writeLastPrinterCount(store: KeyStore | null | undefined, count: number): void {
  try {
    const safe = Math.max(0, Math.min(24, Math.floor(count)));
    store?.setItem(PRINTER_COUNT_KEY, String(safe));
  } catch {
    /* private mode or storage unavailable */
  }
}

/**
 * Formats the toast shown when a 3MF project finishes handing off to a slicer.
 * Always matches the requested copy for Orca/slicer launches.
 */
export function slicerOpenedToast(slicer: string, attention: string[] = []): string {
  const base = `Opened in ${slicer}. Save there and it comes back as a new revision.`;
  return attention.length ? `${base} Check: ${attention.join(" ")}` : base;
}

/**
 * Rewrites low-level folder validation errors when choosing a library folder
 * so users who picked a parent/non-empty folder without library.json know what to do.
 */
export function formatLibraryFolderError(rawError: string, folderPath?: string): string {
  const msg = rawError.replace(/^Error:\s*/i, "").trim();
  const notEmptyNoLib = /not empty|already has files|no library\.json|library\.json/i.test(msg);
  if (notEmptyNoLib) {
    const name = folderPath ? folderPath.split(/[\\/]/).filter(Boolean).pop() || folderPath : "That folder";
    return `"${name}" isn't empty and has no library.json file. Choose the folder that contains library.json (for example SpoolBook_Library) to join an existing library, or pick an empty folder to start a new one.`;
  }
  return msg;
}

/**
 * Computes the last-30-days print count and last print's short result label
 * for the printer detail page's "Print log (N)" link.
 */
export function printerLogSummary(
  prints: { companion: string; start: string; status: string; verdict?: string }[],
  companionId: string,
  nowMs = Date.now(),
): { count30d: number; lastResult: string | null } {
  const cutoffMs = nowMs - 30 * 86_400_000;
  const mine = prints
    .filter((p) => p.companion === companionId)
    .sort((a, b) => b.start.localeCompare(a.start));
  const count30d = mine.filter((p) => {
    const t = Date.parse(p.start);
    return Number.isFinite(t) && t >= cutoffMs;
  }).length;
  const latest = mine[0];
  if (!latest) return { count30d, lastResult: null };
  const result = latest.verdict ?? latest.status;
  return { count30d, lastResult: result || null };
}
