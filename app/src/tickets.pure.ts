// Pure ticket helpers (zero DOM/API imports so `node --test` can execute directly).

import type { StoredRecord, Ticket, TicketKind } from "./types.ts";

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
