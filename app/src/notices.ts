// Notices: things that want your attention (spec §6g).
//
// Each notice is a record in the library (`notices/<id>.json`), so the Hub,
// every computer on the same library and every paired phone show the same
// list, and clearing one clears it everywhere. The id is the notice's key:
// the same thing seen twice, or by two computers at once, is one notice.
//
// Two sorts:
// - events (a print finished, a printer error) stay until you clear them;
// - conditions (a low spool, models waiting in the Vault) go away by
//   themselves once fixed, cleared or not.
// A cleared notice is kept for a week so the same thing isn't raised again,
// then tidied away.
//
// Only the computer that keeps the library looks for new notices (like
// taking filament off spools after a print): phones and the preview don't.

import { api } from "./api";
import { DEFAULT_ALERT_HISTORY_MONTHS, filterSafeRemovals, isAlreadyExistsError, planAlertLogs, PRUNE_LIMIT_PER_PASS, selectExpiredAlertLogs } from "./alertlog";
import { planMaintenanceNotices } from "./maintenance.pure";
import { planRestockNotices } from "./reports.pure";
import type { PrintRecord } from "./prints";
import type { AlertLog, Companion, LiveEntry, Maintenance, Notice, NoticeKind, ResolvedReagent, SpoolRecord, StashFilament, StoredRecord } from "./types";
import { slugify } from "./util";

/** How each kind reads, for the list and (later) Settings › Notifications. */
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

/** Clears one notice (it stays a week, so it isn't raised again). */
export async function clearNotice(n: NoticeRec, clearedBy?: string): Promise<void> {
  const record: Notice = { ...n.record, cleared_at: new Date().toISOString(), ...(clearedBy ? { cleared_by: clearedBy } : {}) };
  await api.saveRecord("notice", record, n.path, n.version);
}

/** Puts a cleared notice back in the list. */
export async function restoreNotice(n: NoticeRec): Promise<void> {
  const { cleared_at: _c, cleared_by: _b, ...rest } = n.record;
  await api.saveRecord("notice", rest as Notice, n.path, n.version);
}

/** Clears several; answers how many could be cleared (another device may have got there first). */
export async function clearNotices(list: NoticeRec[], clearedBy?: string): Promise<number> {
  const at = new Date().toISOString();
  const out = await api.saveRecords(list.map((n) => ({ kind: "notice" as const, record: { ...n.record, cleared_at: at, ...(clearedBy ? { cleared_by: clearedBy } : {}) }, path: n.path, version: n.version })));
  return out.filter((o) => !("error" in o)).length;
}

/** What the library looks like right now, for finding notices. */
export interface NoticeInputs {
  notices: NoticeRec[];
  companions: StoredRecord<Companion>[];
  spools: StoredRecord<SpoolRecord>[];
  stash: StoredRecord<StashFilament>[];
  live: LiveEntry[];
  /** Models tagged for a look in the Vault (Incoming review). */
  toReview: number;
  /** A loaded spool at or under this share (%) is low. */
  lowPct: number;
  /** A spool's name, for the text. */
  spoolName: (s: SpoolRecord) => string;
  /** Months to keep alert history (0 = keep forever; unset = 12). */
  alertHistoryMonths?: number;
  /** Recommended & custom maintenance schedules (`maintenance/<id>.json`). */
  maintenance?: StoredRecord<Maintenance>[];
  /** Print log records used to compute print hours and counts since last maintenance. */
  prints?: StoredRecord<PrintRecord>[];
  /** Resolved reagents for readable names and optional store URLs on restock notices. */
  reagents?: ResolvedReagent[];
}

/** What should change in the notice list. */
export interface NoticePlan {
  raise: Notice[];
  update: { rec: NoticeRec; record: Notice }[];
  remove: NoticeRec[];
}

const day = (iso: string) => iso.slice(0, 10).replace(/-/g, "");
const fileName = (f?: string) => (f ?? "").split(/[\\/]/).pop() || "a print";

/**
 * Works out which notices to raise, update and remove. Pure, so it can be
 * tested without a printer: `watchNotices` does the saving.
 */
export function planNotices(i: NoticeInputs, now = Date.now()): NoticePlan {
  const plan: NoticePlan = { raise: [], update: [], remove: [] };
  const byId = new Map(i.notices.map((n) => [n.record.id, n]));
  const want = new Set<string>();
  const iso = new Date(now).toISOString();
  const raise = (n: Notice) => {
    want.add(n.id);
    if (!byId.has(n.id) && !plan.raise.some((x) => x.id === n.id)) plan.raise.push(n);
  };
  const nick = (id: string) => i.companions.find((c) => c.record.id === id)?.record.nickname ?? id;

  // Printers: a print that ended, a pause, an error.
  for (const e of i.live) {
    const l = e.live;
    const name = e.nickname || nick(e.id);
    if (l.ended) {
      const done = l.ended.state === "complete";
      const file = l.ended.file ?? l.file;
      // A print that ended is news once: the key is the printer, file and day.
      const id = slugify(`print-${done ? "done" : "stopped"}-${e.id}-${fileName(file)}-${day(l.ended.at)}`).slice(0, 120);
      // Another computer may have seen it a little earlier or later: same printer and file within 3 h is the same print.
      const near = i.notices.some((n) => n.record.about?.printer === e.id && n.record.about?.file === file && n.record.kind === (done ? "print_done" : "print_failed") && Math.abs(Date.parse(n.record.at) - Date.parse(l.ended!.at)) < 3 * 3600_000);
      if (!near && now - Date.parse(l.ended.at) < 12 * 3600_000)
        raise({
          id, kind: done ? "print_done" : "print_failed", level: done ? "info" : "warning", mode: "event",
          title: done ? `${name} finished ${fileName(file)}` : `${name} stopped ${fileName(file)}`,
          text: done ? "Take it off the plate, and give it a verdict in the Print log if you like." : "The print was cancelled before the end. Say why in the Print log, so the filament use is right.",
          at: l.ended.at, link: { page: "prints", focus: e.id, label: "Open the Print log" }, about: { printer: e.id, file },
        });
    }
    // Pauses and errors: raised while it lasts. Once over (or a new job), a cleared one goes, so
    // the next time can be raised again; one you haven't cleared stays for you to see.
    const latch = (kind: NoticeKind, active: boolean, key: string, make: () => Notice) => {
      if (active) raise(make());
      for (const n of byId.values())
        if (n.record.kind === kind && n.record.about?.printer === e.id && (!active || n.record.id !== key) && n.record.cleared_at) plan.remove.push(n);
    };
    const job = slugify(fileName(l.file)).slice(0, 60) || "idle";
    const errId = `error-${e.id}-${job}`;
    latch("printer_error", l.online && l.state === "error", errId, () => ({
      id: errId, kind: "printer_error", level: "critical", mode: "event",
      title: `${name} reports an error`, text: l.message || l.problem || "The printer stopped with an error. Check it before starting another print.",
      at: iso, link: { page: "monitor", focus: e.id, label: "Open the printer" }, about: { printer: e.id, file: l.file },
    }));
    const pauseId = `paused-${e.id}-${job}`;
    latch("print_paused", l.online && l.state === "paused", pauseId, () => ({
      id: pauseId, kind: "print_paused", level: "warning", mode: "event",
      title: `${name} paused ${fileName(l.file)}`, text: l.message || "The print is waiting. It may need filament, or a look at the plate.",
      at: iso, link: { page: "monitor", focus: e.id, label: "Open the printer" }, about: { printer: e.id, file: l.file },
    }));
  }

  // Loaded spools running low (only the ones in a printer: a half spool on the shelf is fine).
  for (const s of i.spools) {
    const r = s.record;
    if (r.emptied || !r.location?.companion) continue;
    const g = r.remaining_g;
    const full = r.weight_g;
    if (g === undefined || !full) continue;
    const pct = Math.round((g / full) * 100);
    if (pct > i.lowPct) continue;
    const id = slugify(`low-${r.id}`);
    const stash = i.stash.find((x) => x.record.reagent_id === r.reagent_id);
    const text = `${Math.round(g)} g left (${pct}%) in ${nick(r.location.companion)}. Have the next spool ready.`;
    raise({
      id, kind: "spool_low", level: "warning", mode: "condition",
      title: `${i.spoolName(r)} is running low`, text,
      at: iso, link: { page: "my-filaments", focus: stash?.record.id, label: "Open the filament" }, about: { spool: r.id, printer: r.location.companion },
    });
    const old = byId.get(id);
    if (old && old.record.text !== text && !old.record.cleared_at) plan.update.push({ rec: old, record: { ...old.record, text } });
  }

  // Models waiting for a look in the Vault: one notice, its count kept current.
  if (i.toReview > 0) {
    const title = i.toReview === 1 ? "A model is waiting for a look in the Vault" : `${i.toReview} models are waiting for a look in the Vault`;
    raise({
      id: "vault-review", kind: "vault_review", level: "info", mode: "condition",
      title, text: "Watch folders brought them in. Check their names, categories and details.",
      at: iso, link: { page: "vault", label: "Open the Vault" },
    });
    const old = byId.get("vault-review");
    // More came in after you cleared it: show it again.
    if (old && old.record.title !== title) plan.update.push({ rec: old, record: { ...old.record, title, at: iso, ...(old.record.cleared_at ? { cleared_at: undefined } : {}) } });
  }

  // Recommended maintenance reminders: info when due, warning when overdue; auto-remove once done/snoozed/paused.
  const printRecs = (i.prints ?? []).map((p) => p.record);
  if (i.maintenance?.length) {
    for (const mn of planMaintenanceNotices(i.maintenance, printRecs, i.companions, now)) {
      raise(mn);
      const old = byId.get(mn.id);
      if (old && !old.record.cleared_at && (old.record.level !== mn.level || old.record.title !== mn.title || old.record.text !== mn.text)) {
        plan.update.push({ rec: old, record: { ...old.record, level: mn.level, title: mn.title, text: mn.text } });
      }
    }
  }

  // Keep stocked restock reminders: info condition notice when low or out; auto-remove once stock recovers.
  if (i.stash.length) {
    for (const rn of planRestockNotices(i.stash, i.spools, printRecs, i.reagents, now)) {
      raise(rn);
      const old = byId.get(rn.id);
      const extChanged = (old?.record.external?.url ?? "") !== (rn.external?.url ?? "");
      if (old && !old.record.cleared_at && (old.record.title !== rn.title || old.record.text !== rn.text || extChanged)) {
        const next: Notice = { ...old.record, title: rn.title, text: rn.text };
        if (rn.external) next.external = rn.external;
        else delete next.external;
        plan.update.push({ rec: old, record: next });
      }
    }
  }

  // Conditions that are over go; cleared notices older than a week are tidied away.
  for (const n of i.notices) {
    const r = n.record;
    if (plan.remove.includes(n)) continue;
    if (r.mode === "condition" && !want.has(r.id) && (r.kind === "spool_low" || r.kind === "vault_review" || r.kind === "maintenance_due" || r.kind === "restock")) plan.remove.push(n);
    else if (r.cleared_at && now - Date.parse(r.cleared_at) > KEEP_CLEARED_MS) plan.remove.push(n);
  }
  return plan;
}

/** Saves what `planNotices` worked out, archives cleared/resolved notices into AlertLog, and prunes expired history. */
export async function watchNotices(i: NoticeInputs): Promise<boolean> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const plan = planNotices(i, nowMs);
  let changed = false;
  for (const n of plan.raise) {
    // Another computer may have raised it a moment ago: that's fine, it's there.
    await api.saveRecord("notice", n).then(() => (changed = true), () => {});
  }
  for (const u of plan.update) {
    const { cleared_at, ...rest } = u.record;
    await api.saveRecord("notice", (cleared_at ? u.record : rest) as Notice, u.rec.path, u.rec.version).then(() => (changed = true), () => {});
  }

  // Keeper-only AlertLog archival: write AlertLogs for cleared notices and
  // un-cleared removals before removing any notice.
  const existingRes = await api.listRecords<AlertLog>("alert_log").catch(() => null);
  if (existingRes) {
    const existingLogs = existingRes.records;
    const loggedIds = new Set(existingLogs.map((l) => l.record.id));
    const toLog = planAlertLogs(i.notices, plan.remove, loggedIds, nowIso);
    for (const log of toLog) {
      try {
        await api.saveRecord("alert_log", log);
        loggedIds.add(log.id);
        changed = true;
      } catch (e) {
        if (isAlreadyExistsError(e)) loggedIds.add(log.id);
      }
    }
    for (const n of filterSafeRemovals(plan.remove, loggedIds)) {
      await api.deleteRecord(n.path, n.version).then(() => (changed = true), () => {});
    }
    const months = i.alertHistoryMonths ?? DEFAULT_ALERT_HISTORY_MONTHS;
    for (const old of selectExpiredAlertLogs(existingLogs, months, nowMs, PRUNE_LIMIT_PER_PASS)) {
      await api.deleteRecord(old.path, old.version).then(() => (changed = true), () => {});
    }
  }
  return changed;
}
