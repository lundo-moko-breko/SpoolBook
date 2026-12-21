import { api } from "./api";
import type { StoredRecord, Ticket, TicketActivity, TicketKind } from "./types";

export type TicketRec = StoredRecord<Ticket>;

export const TICKET_KIND_LABEL: Record<TicketKind, string> = {
  break_fix: "Break / fix",
  maintenance: "Maintenance",
  other: "Other",
};

/**
 * Derived "Under Maintenance" state (never stored on the printer record):
 * true when any open ticket for this printer has `down === true`.
 */
export function underMaintenance(companionId: string, tickets: TicketRec[]): boolean {
  return tickets.some((t) => t.record.companion === companionId && t.record.status === "open" && t.record.down);
}

/** Open tickets (optionally scoped to one printer), newest first. */
export function openTickets(tickets: TicketRec[], companionId?: string): TicketRec[] {
  return tickets
    .filter((t) => t.record.status === "open" && (!companionId || t.record.companion === companionId))
    .sort((a, b) => b.record.opened_at.localeCompare(a.record.opened_at));
}

/** All tickets: open first, then newest opened_at first. */
export function sortTickets(tickets: TicketRec[]): TicketRec[] {
  return [...tickets].sort((a, b) => {
    if (a.record.status !== b.record.status) return a.record.status === "open" ? -1 : 1;
    return b.record.opened_at.localeCompare(a.record.opened_at);
  });
}

function slug(s: string): string {
  const out = s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  return out || "ticket";
}

function newTicketId(title: string): string {
  const rand = Math.random().toString(36).slice(2, 6);
  const ts = Date.now().toString(36).slice(-4);
  return `${slug(title)}-${ts}${rand}`;
}

function isConflictError(err: unknown): boolean {
  const msg = String(err).toLowerCase();
  return msg.includes("changed") || msg.includes("conflict") || msg.includes("stale") || msg.includes("version");
}

function deviceLabel(fallback?: string): string {
  if (fallback && fallback.trim()) return fallback.trim();
  return "this-device";
}

export async function createTicket(input: {
  companion: string;
  title: string;
  kind: TicketKind;
  down: boolean;
  note?: string;
  tags?: string[];
  by?: string;
}): Promise<TicketRec> {
  const now = new Date().toISOString();
  const title = input.title.trim();
  const note = input.note?.trim();
  const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean);
  const activity: TicketActivity[] = note ? [{ at: now, by: deviceLabel(input.by), text: note }] : [];
  const record: Ticket = {
    id: newTicketId(title),
    schema: 1,
    title,
    status: "open",
    kind: input.kind,
    companion: input.companion,
    down: input.down,
    opened_at: now,
    ...(input.down ? { down_from: now } : {}),
    activity,
    ...(tags.length ? { tags } : {}),
  };
  return api.saveRecord<Ticket>("ticket", record);
}

/**
 * Re-reads the ticket and appends an activity entry. On a version conflict,
 * retries once against the fresh record so neither side's entry is dropped.
 */
export async function appendTicketActivity(
  rec: TicketRec,
  text: string,
  opts?: { by?: string; photo?: string },
): Promise<TicketRec> {
  const entry: TicketActivity = {
    at: new Date().toISOString(),
    by: deviceLabel(opts?.by),
    text: text.trim(),
    ...(opts?.photo ? { photo: opts.photo } : {}),
  };
  return saveWithConflictRetry(rec, (cur) => ({
    ...cur,
    activity: [...(cur.activity ?? []), entry],
  }));
}

export async function resolveTicket(rec: TicketRec, resolution: string, by?: string): Promise<TicketRec> {
  const now = new Date().toISOString();
  const text = resolution.trim();
  return saveWithConflictRetry(rec, (cur) => {
    const next: Ticket = {
      ...cur,
      status: "resolved",
      resolved_at: now,
      ...(cur.down ? { down_to: now } : {}),
      ...(text ? { resolution: text } : {}),
      activity: text
        ? [...(cur.activity ?? []), { at: now, by: deviceLabel(by), text: `Resolved: ${text}` }]
        : cur.activity ?? [],
    };
    return next;
  });
}

export async function reopenTicket(rec: TicketRec, by?: string): Promise<TicketRec> {
  const now = new Date().toISOString();
  return saveWithConflictRetry(rec, (cur) => {
    const { resolved_at: _r, down_to: _dt, ...rest } = cur;
    void _r;
    void _dt;
    return {
      ...rest,
      status: "open",
      ...(cur.down && !cur.down_from ? { down_from: now } : {}),
      activity: [...(cur.activity ?? []), { at: now, by: deviceLabel(by), text: "Reopened ticket." }],
    };
  });
}

async function fetchFresh(rec: TicketRec): Promise<TicketRec> {
  const { records } = await api.listRecords<Ticket>("ticket");
  return records.find((r) => r.path === rec.path || r.record.id === rec.record.id) ?? rec;
}

/** Re-read, apply transform, save; retry once on version conflict. */
export async function saveWithConflictRetry(
  rec: TicketRec,
  mutate: (current: Ticket) => Ticket,
  deps?: {
    loadFresh?: (r: TicketRec) => Promise<TicketRec>;
    save?: (record: Ticket, path: string, version: string) => Promise<TicketRec>;
  },
): Promise<TicketRec> {
  const loadFresh = deps?.loadFresh ?? fetchFresh;
  const save = deps?.save ?? ((record, path, version) => api.saveRecord<Ticket>("ticket", record, path, version));
  const first = await loadFresh(rec);
  try {
    return await save(mutate(first.record), first.path, first.version);
  } catch (err) {
    if (!isConflictError(err)) throw err;
    const second = await loadFresh(first);
    return await save(mutate(second.record), second.path, second.version);
  }
}
