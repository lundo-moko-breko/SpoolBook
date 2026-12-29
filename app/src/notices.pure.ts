// Pure notice helpers (zero DOM/API imports so `node --test` can execute directly).

import { exposure } from "./exposure.pure.ts";
import type { Companion, Notice, NoticeKind, Place, ResolvedReagent, SpoolRecord, StashFilament, StoredRecord } from "./types.ts";
import { slugify } from "./util.ts";

/** How each kind reads, for the list and Hub Settings › Notifications. */
export const NOTICE_KINDS: Record<NoticeKind, { label: string; icon: string }> = {
  print_done: { label: "Print finished", icon: "hourglass" },
  print_failed: { label: "Print failed or stopped", icon: "hourglass" },
  print_paused: { label: "Print paused", icon: "hourglass" },
  printer_error: { label: "Printer error", icon: "anvil" },
  printer_offline: { label: "Printer offline", icon: "anvil" },
  camera_problem: { label: "Camera saw a problem", icon: "mirror" },
  spool_low: { label: "Filament running low", icon: "flask" },
  spool_exposed: { label: "Open too long", icon: "flask" },
  drying_done: { label: "Drying done", icon: "flask" },
  desiccant_due: { label: "Desiccant due", icon: "flask" },
  humidity: { label: "Humidity climbing", icon: "spire" },
  sensor_relinked: { label: "Sensor re-linked", icon: "spire" },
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

export interface ExposedNoticeInputs {
  spools: StoredRecord<SpoolRecord>[];
  stash: StoredRecord<StashFilament>[];
  companions: StoredRecord<Companion>[];
  places: StoredRecord<Place>[];
  reagents?: ResolvedReagent[];
  spoolName: (s: SpoolRecord) => string;
}

/**
 * Builds desired `spool_exposed` condition notices for open spools sitting out
 * of dry storage past their material's usual open-air limit.
 */
export function planExposedNotices(i: ExposedNoticeInputs, now = Date.now()): Notice[] {
  const iso = new Date(now).toISOString();
  const reagentById = new Map((i.reagents ?? []).map((r) => [r.id, r.reagent]));
  const stashByReagent = new Map(i.stash.map((s) => [s.record.reagent_id, s.record.id]));
  const out: Notice[] = [];
  for (const s of i.spools) {
    const r = s.record;
    const msg = exposure(r, reagentById.get(r.reagent_id), i.companions, i.places, now);
    if (!msg) continue;
    const id = slugify(`exposed-${r.id}`);
    const stashId = stashByReagent.get(r.reagent_id) ?? r.reagent_id;
    out.push({
      id,
      kind: "spool_exposed",
      level: "info",
      mode: "condition",
      title: `${i.spoolName(r)} has been open too long`,
      text: msg,
      at: iso,
      link: { page: "my-filaments", focus: `${stashId}#${r.id}`, label: "Open the filament" },
      about: { spool: r.id },
    });
  }
  return out;
}

/**
 * Pure diff of `spool_exposed` condition notices against existing notices:
 * raises new ones, updates text/title while open, and removes ones whose spool
 * returned to dry storage or was used up (so AlertLog archives `resolved_itself`).
 */
export function reconcileExposedNotices(
  existing: NoticeRec[],
  inputs: ExposedNoticeInputs,
  now = Date.now(),
): { raise: Notice[]; update: { rec: NoticeRec; record: Notice }[]; remove: NoticeRec[] } {
  const byId = new Map(existing.map((n) => [n.record.id, n]));
  const desired = planExposedNotices(inputs, now);
  const want = new Set<string>();
  const raise: Notice[] = [];
  const update: { rec: NoticeRec; record: Notice }[] = [];
  const remove: NoticeRec[] = [];

  for (const n of desired) {
    want.add(n.id);
    const old = byId.get(n.id);
    if (!old) {
      raise.push(n);
    } else if (!old.record.cleared_at && (old.record.title !== n.title || old.record.text !== n.text)) {
      update.push({ rec: old, record: { ...old.record, title: n.title, text: n.text } });
    }
  }

  for (const n of existing) {
    if (n.record.kind === "spool_exposed" && n.record.mode === "condition" && !want.has(n.record.id)) {
      remove.push(n);
    }
  }

  return { raise, update, remove };
}

export interface AlertMarkerSummary {
  count: number;
  level: "info" | "warning" | "critical";
  notices: NoticeRec[];
  tooltip: string;
}

function summarizeMarker(list: NoticeRec[]): AlertMarkerSummary | null {
  if (list.length === 0) return null;
  let level: "info" | "warning" | "critical" = "info";
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const n of list) {
    const l = n.record.level ?? "info";
    if (l === "critical") level = "critical";
    else if (l === "warning" && level !== "critical") level = "warning";
    const lbl = (NOTICE_KINDS[n.record.kind]?.label ?? "Alert").toLowerCase();
    if (!seen.has(lbl)) {
      seen.add(lbl);
      labels.push(lbl);
    }
  }
  const noun = list.length === 1 ? "alert" : "alerts";
  return {
    count: list.length,
    level,
    notices: list,
    tooltip: `${list.length} ${noun}: ${labels.join(", ")}`,
  };
}

/** Open notices whose `about.spool` matches a specific spool. */
export function spoolAlerts(notices: NoticeRec[], spoolId: string): AlertMarkerSummary | null {
  const matched = openNotices(notices).filter((n) => n.record.about?.spool === spoolId);
  return summarizeMarker(matched);
}

/**
 * Generic spool -> filament alert aggregation: returns a summary whenever any
 * open notice has `about.spool` matching a spool belonging to `reagentId`.
 */
export function filamentAlerts(
  notices: NoticeRec[],
  spools: StoredRecord<SpoolRecord>[],
  reagentId: string,
): AlertMarkerSummary | null {
  const ids = new Set<string>();
  for (const s of spools) {
    if (s.record.reagent_id === reagentId) ids.add(s.record.id);
  }
  if (ids.size === 0) return null;
  const matched = openNotices(notices).filter((n) => {
    const sid = n.record.about?.spool;
    return !!sid && ids.has(sid);
  });
  return summarizeMarker(matched);
}

/** Open notices matching any spool of a specific filament + color. */
export function colorAlerts(
  notices: NoticeRec[],
  spools: StoredRecord<SpoolRecord>[],
  reagentId: string,
  color: string,
): AlertMarkerSummary | null {
  const wantColor = color.trim().toLowerCase();
  const ids = new Set<string>();
  for (const s of spools) {
    if (s.record.reagent_id === reagentId && s.record.color.trim().toLowerCase() === wantColor) {
      ids.add(s.record.id);
    }
  }
  if (ids.size === 0) return null;
  const matched = openNotices(notices).filter((n) => {
    const sid = n.record.about?.spool;
    return !!sid && ids.has(sid);
  });
  return summarizeMarker(matched);
}
