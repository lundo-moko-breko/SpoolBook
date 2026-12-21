// Pure notice helpers (zero DOM/API imports so `node --test` can execute directly).

import type { Notice, NoticeKind, StoredRecord } from "./types.ts";

/** How each kind reads, for the list and Settings › Notifications. */
export const NOTICE_KINDS: Record<NoticeKind, { label: string; icon: string }> = {
  print_done: { label: "Print finished", icon: "hourglass" },
  print_failed: { label: "Print failed or stopped", icon: "hourglass" },
  print_paused: { label: "Print paused", icon: "hourglass" },
  printer_error: { label: "Printer error", icon: "anvil" },
  printer_offline: { label: "Printer offline", icon: "anvil" },
  camera_problem: { label: "Camera saw a problem", icon: "mirror" },
  spool_low: { label: "Filament running low", icon: "flask" },
  drying_done: { label: "Drying done", icon: "flask" },
  desiccant_due: { label: "Desiccant due", icon: "flask" },
  humidity: { label: "Humidity climbing", icon: "spire" },
  vault_review: { label: "Models to look at", icon: "vault" },
  watcher_problem: { label: "Watch folder problem", icon: "vault" },
  maintenance_due: { label: "Maintenance due", icon: "anvil" },
  restock: { label: "Time to reorder", icon: "flask" },
  other: { label: "Other", icon: "rune" },
};

export type NoticeRec = StoredRecord<Notice>;

/** Cleared notices are kept this long, then removed. */
export const KEEP_CLEARED_MS = 7 * 86_400_000;

export const isOpen = (n: Notice) => !n.cleared_at;
export const openNotices = (all: NoticeRec[]) => all.filter((n) => isOpen(n.record));

/** Newest first; critical before the rest at the same time. */
export function sortNotices(all: NoticeRec[]): NoticeRec[] {
  const rank = (n: Notice) => (n.level === "critical" ? 0 : n.level === "warning" ? 1 : 2);
  return [...all].sort((a, b) => b.record.at.localeCompare(a.record.at) || rank(a.record) - rank(b.record));
}
