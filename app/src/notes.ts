import { api } from "./api";
import type { Artifact, NoteKind, NoteMention, NoteMentionKind, NoteRecord, StoredRecord } from "./types";
import type { Page, Workshop } from "./workshop";
import { makeNoteId, parseMentions } from "./notes.pure";

export const MENTION_KIND_LABEL: Record<NoteMentionKind, string> = {
  companion: "Printer",
  reagent: "Filament",
  spool: "Spool",
  stash_filament: "My filament",
  artifact: "Vault",
  ticket: "Ticket",
  print: "Print",
  maintenance: "Maintenance",
};

export interface MentionCandidate {
  kind: NoteMentionKind;
  id: string;
  label: string;
  subtitle?: string;
}

/** Builds the searchable list of mentionable records across the workshop + Vault. */
export function buildMentionCandidates(ws: Workshop, artifacts: Artifact[]): MentionCandidate[] {
  const out: MentionCandidate[] = [];

  for (const c of ws.companions) {
    out.push({
      kind: "companion",
      id: c.record.id,
      label: c.record.nickname,
      subtitle: `${c.record.brand} ${c.record.model}`,
    });
  }

  // Owned filaments first (stash_filament), plus all catalog reagents
  const ownedIds = new Set(ws.stash.map((s) => s.record.reagent_id));
  for (const s of ws.stash) {
    const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
    const label = r ? `${r.brand} ${r.name}` : s.record.reagent_id;
    out.push({
      kind: "stash_filament",
      id: s.record.id,
      label,
      subtitle: r?.family ?? "Owned filament",
    });
  }

  for (const r of ws.loaded?.reagents ?? []) {
    out.push({
      kind: "reagent",
      id: r.id,
      label: `${r.reagent.brand} ${r.reagent.name}`,
      subtitle: ownedIds.has(r.id) ? `${r.reagent.family} · in stash` : r.reagent.family,
    });
  }

  for (const sp of ws.spools) {
    const r = ws.reagentById.get(sp.record.reagent_id)?.reagent;
    const base = r ? `${r.brand} ${r.name}` : sp.record.reagent_id;
    out.push({
      kind: "spool",
      id: sp.record.id,
      label: `${base} (${sp.record.color})`,
      subtitle: sp.record.id,
    });
  }

  for (const a of artifacts) {
    out.push({
      kind: "artifact",
      id: a.id,
      label: a.title,
      subtitle: a.category,
    });
  }

  for (const t of ws.tickets) {
    out.push({
      kind: "ticket",
      id: t.record.id,
      label: t.record.title,
      subtitle: `${t.record.status} · ${t.record.kind}`,
    });
  }

  for (const p of ws.prints.slice(0, 60)) {
    out.push({
      kind: "print",
      id: p.record.id,
      label: p.record.file || p.record.id,
      subtitle: p.record.start.slice(0, 10),
    });
  }

  for (const m of ws.maintenance) {
    const printer = ws.companions.find((c) => c.record.id === m.record.companion)?.record.nickname ?? m.record.companion;
    out.push({
      kind: "maintenance",
      id: m.record.id,
      label: m.record.task,
      subtitle: printer,
    });
  }

  return out;
}

export interface ResolvedMention {
  exists: boolean;
  label: string;
  page?: Page;
  focus?: string;
}

/** Resolves a `@[Label](kind:id)` mention to its live record and navigation target. */
export function resolveMention(
  mention: NoteMention,
  fallbackLabel: string,
  ws: Workshop,
  artifacts: Artifact[],
): ResolvedMention {
  switch (mention.kind) {
    case "companion": {
      const c = ws.companions.find((x) => x.record.id === mention.id)?.record;
      return c
        ? { exists: true, label: c.nickname, page: "my-printers", focus: c.id }
        : { exists: false, label: fallbackLabel };
    }
    case "reagent": {
      const r = ws.reagentById.get(mention.id)?.reagent;
      return r
        ? { exists: true, label: `${r.brand} ${r.name}`, page: "filaments", focus: mention.id }
        : { exists: false, label: fallbackLabel };
    }
    case "stash_filament": {
      const s = ws.stashById.get(mention.id)?.record;
      if (!s) return { exists: false, label: fallbackLabel };
      const r = ws.reagentById.get(s.reagent_id)?.reagent;
      return {
        exists: true,
        label: r ? `${r.brand} ${r.name}` : s.reagent_id,
        page: "my-filaments",
        focus: s.id,
      };
    }
    case "spool": {
      const sp = ws.spools.find((x) => x.record.id === mention.id)?.record;
      if (!sp) return { exists: false, label: fallbackLabel };
      const r = ws.reagentById.get(sp.reagent_id)?.reagent;
      const base = r ? `${r.brand} ${r.name}` : sp.reagent_id;
      return {
        exists: true,
        label: `${base} (${sp.color})`,
        page: "my-filaments",
        focus: sp.reagent_id,
      };
    }
    case "artifact": {
      const a = artifacts.find((x) => x.id === mention.id);
      return a
        ? { exists: true, label: a.title, page: "vault", focus: a.id }
        : { exists: false, label: fallbackLabel };
    }
    case "ticket": {
      const t = ws.tickets.find((x) => x.record.id === mention.id)?.record;
      return t
        ? { exists: true, label: t.title, page: "tickets", focus: t.id }
        : { exists: false, label: fallbackLabel };
    }
    case "print": {
      const p = ws.prints.find((x) => x.record.id === mention.id)?.record;
      return p
        ? { exists: true, label: p.file || p.id, page: "prints", focus: p.companion }
        : { exists: false, label: fallbackLabel };
    }
    case "maintenance": {
      const m = ws.maintenance.find((x) => x.record.id === mention.id)?.record;
      return m
        ? { exists: true, label: m.task, page: "maintenance", focus: m.companion }
        : { exists: false, label: fallbackLabel };
    }
  }
}

export interface NoteDraftInput {
  kind: NoteKind;
  title: string;
  body: string;
  tags: string[];
  pinned: boolean;
}

function cleanTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const t = raw.trim().toLowerCase();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

/** Creates a new private note, re-deriving `mentions` from `body`. */
export async function createNote(
  draft: NoteDraftInput,
  existingNotes: StoredRecord<NoteRecord>[],
): Promise<StoredRecord<NoteRecord>> {
  const title = draft.title.trim();
  if (!title) throw new Error("A note needs a title.");
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const existingIds = new Set(existingNotes.map((n) => n.record.id));
  const id = makeNoteId(title, existingIds);
  const record: NoteRecord = {
    id,
    schema: 1,
    kind: draft.kind,
    title,
    body: draft.body,
    tags: cleanTags(draft.tags),
    mentions: parseMentions(draft.body),
    visibility: "private",
    pinned: !!draft.pinned,
    created_at: now,
    updated_at: now,
  };
  return api.saveRecord("note", record);
}

/** Updates an existing note, re-deriving `mentions` from `body` and preserving `visibility: "private"`. */
export async function updateNote(
  existing: StoredRecord<NoteRecord>,
  draft: NoteDraftInput,
): Promise<StoredRecord<NoteRecord>> {
  const title = draft.title.trim();
  if (!title) throw new Error("A note needs a title.");
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const record: NoteRecord = {
    ...existing.record,
    schema: existing.record.schema ?? 1,
    kind: draft.kind,
    title,
    body: draft.body,
    tags: cleanTags(draft.tags),
    mentions: parseMentions(draft.body),
    visibility: "private",
    pinned: !!draft.pinned,
    updated_at: now,
  };
  return api.saveRecord("note", record, existing.path, existing.version);
}

/** Toggles pin status on an existing note. */
export async function toggleNotePinned(
  existing: StoredRecord<NoteRecord>,
): Promise<StoredRecord<NoteRecord>> {
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const record: NoteRecord = {
    ...existing.record,
    visibility: "private",
    pinned: !existing.record.pinned,
    mentions: parseMentions(existing.record.body ?? ""),
    updated_at: now,
  };
  return api.saveRecord("note", record, existing.path, existing.version);
}

export async function deleteNote(existing: StoredRecord<NoteRecord>): Promise<void> {
  await api.deleteRecord(existing.path, existing.version);
}
