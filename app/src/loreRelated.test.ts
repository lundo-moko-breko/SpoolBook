import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { describe, it } from "node:test";
import { relatedLore, type RelatedLoreWorkspace } from "./loreRelated.pure.ts";
import type { PrintRecord } from "./prints.ts";
import type {
  AlertLog,
  Artifact,
  Companion,
  JournalEntry,
  Maintenance,
  NoteRecord,
  Notice,
  ResolvedReagent,
  SpoolRecord,
  StashFilament,
  StoredRecord,
  Ticket,
} from "./types.ts";

const NOW_ISO = "2026-12-21T12:00:00Z";
const NOW_MS = Date.parse(NOW_ISO);

function rec<T extends { id: string }>(record: T, prefix = "rec"): StoredRecord<T> {
  return { path: `${prefix}/${record.id}.json`, version: "1", record };
}

function emptyWs(over: Partial<RelatedLoreWorkspace> = {}): RelatedLoreWorkspace {
  return {
    companions: [],
    stash: [],
    spools: [],
    reagents: [],
    notices: [],
    alertLogs: [],
    tickets: [],
    maintenance: [],
    notes: [],
    journal: [],
    prints: [],
    artifacts: [],
    ...over,
  };
}

function makeReagent(id: string, brand: string, name: string, material = "PETG"): ResolvedReagent {
  return {
    id,
    hits: [],
    field_layers: {},
    reagent: { id, brand, name, family: material, material },
  };
}

function makePrint(id: string, companion: string, start: string, extra: Record<string, unknown> = {}): StoredRecord<PrintRecord> {
  return rec(
    {
      id,
      companion,
      file: `${id}.3mf`,
      start,
      status: "completed",
      print_s: 3600,
      ...extra,
    } as PrintRecord,
    "prints",
  );
}

describe("loreRelated.pure — general summary (null context)", () => {
  it("returns open alerts, due/soon maintenance, and open tickets with badge count", () => {
    const ws = emptyWs({
      companions: [rec<Companion>({ id: "p1", brand: "Bambu Lab", model: "P1S", nickname: "Forge" })],
      notices: [
        rec<Notice>({ id: "n1", kind: "printer_error", level: "critical", title: "Nozzle temp fault", at: "2026-12-21T11:00:00Z", about: { printer: "p1" } }),
        rec<Notice>({ id: "n2", kind: "print_done", level: "info", title: "Done", at: "2026-12-21T10:00:00Z", cleared_at: "2026-12-21T10:05:00Z" }),
      ],
      tickets: [
        rec<Ticket>({ id: "t1", schema: 1, title: "Hotend clog", status: "open", kind: "break_fix", companion: "p1", down: true, opened_at: "2026-12-21T09:00:00Z", activity: [] }),
        rec<Ticket>({ id: "t2", schema: 1, title: "Old belt", status: "resolved", kind: "break_fix", companion: "p1", down: false, opened_at: "2026-12-01T09:00:00Z", resolved_at: "2026-12-02T09:00:00Z", activity: [] }),
      ],
      maintenance: [
        rec<Maintenance>({
          id: "m1",
          schema: 1,
          companion: "p1",
          task: "Clean carbon rods",
          source: "recommended",
          every: { days: 10 },
          created_at: "2026-11-01T00:00:00Z",
          last_done: { at: "2026-12-01T00:00:00Z", by: "ryan" },
        }),
        rec<Maintenance>({
          id: "m2",
          schema: 1,
          companion: "p1",
          task: "Grease lead screws",
          source: "recommended",
          every: { days: 100 },
          created_at: "2026-12-15T00:00:00Z",
          last_done: { at: "2026-12-15T00:00:00Z", by: "ryan" },
        }),
      ],
    });

    const out = relatedLore(null, ws, NOW_MS);
    assert.equal(out.mode, "general");
    assert.equal(out.alerts.items.length, 1);
    assert.equal(out.tickets.items.length, 1);
    assert.equal(out.maintenance.items.length, 1);
    assert.equal(out.maintenance.items[0].rec.record.id, "m1");
    assert.equal(out.badgeCount, 2); // 1 open alert + 1 overdue maintenance
    assert.equal(out.stock, null);
  });
});

describe("loreRelated.pure — printer (companion) context, limits, and sort order", () => {
  it("enforces section limits, open-first + 2 recent resolved tickets, pinned-first notes, and failure reasons", () => {
    const ws = emptyWs({
      companions: [rec<Companion>({ id: "p1", brand: "Bambu Lab", model: "P1S", nickname: "Forge" })],
      notices: Array.from({ length: 7 }, (_, i) =>
        rec<Notice>({
          id: `n${i}`,
          kind: "printer_error",
          level: i === 6 ? "critical" : "warning",
          title: `Alert ${i}`,
          at: `2026-12-21T0${i}:00:00Z`,
          about: { printer: "p1" },
        }),
      ),
      tickets: [
        rec<Ticket>({ id: "t-open-1", schema: 1, title: "Open 1", status: "open", kind: "break_fix", companion: "p1", down: true, opened_at: "2026-12-20T10:00:00Z", activity: [] }),
        rec<Ticket>({ id: "t-open-2", schema: 1, title: "Open 2", status: "open", kind: "maintenance", companion: "p1", down: false, opened_at: "2026-12-21T10:00:00Z", activity: [] }),
        rec<Ticket>({ id: "t-res-1", schema: 1, title: "Resolved oldest", status: "resolved", kind: "break_fix", companion: "p1", down: false, opened_at: "2026-12-01T10:00:00Z", resolved_at: "2026-12-02T10:00:00Z", activity: [] }),
        rec<Ticket>({ id: "t-res-2", schema: 1, title: "Resolved mid", status: "resolved", kind: "break_fix", companion: "p1", down: false, opened_at: "2026-12-05T10:00:00Z", resolved_at: "2026-12-06T10:00:00Z", activity: [] }),
        rec<Ticket>({ id: "t-res-3", schema: 1, title: "Resolved newest", status: "resolved", kind: "break_fix", companion: "p1", down: false, opened_at: "2026-12-10T10:00:00Z", resolved_at: "2026-12-11T10:00:00Z", activity: [] }),
      ],
      maintenance: [
        rec<Maintenance>({ id: "m-due", schema: 1, companion: "p1", task: "Due task", source: "custom", every: { days: 10 }, created_at: "2026-12-01T00:00:00Z", last_done: { at: "2026-12-11T00:00:00Z", by: "ryan" } }),
        rec<Maintenance>({ id: "m-over", schema: 1, companion: "p1", task: "Overdue task", source: "custom", every: { days: 5 }, created_at: "2026-12-01T00:00:00Z", last_done: { at: "2026-12-01T00:00:00Z", by: "ryan" } }),
        rec<Maintenance>({ id: "m-ok", schema: 1, companion: "p1", task: "OK task", source: "custom", every: { days: 90 }, created_at: "2026-12-20T00:00:00Z", last_done: { at: "2026-12-20T00:00:00Z", by: "ryan" } }),
      ],
      notes: [
        rec<NoteRecord>({ id: "note-new", schema: 1, kind: "note", title: "Newer unpinned", body: "@[Forge](companion:p1)", visibility: "private", created_at: "2026-12-21T09:00:00Z", mentions: [{ kind: "companion", id: "p1" }] }),
        rec<NoteRecord>({ id: "note-pin", schema: 1, kind: "note", title: "Older pinned", body: "@[Forge](companion:p1)", visibility: "private", pinned: true, created_at: "2026-12-01T09:00:00Z", mentions: [{ kind: "companion", id: "p1" }] }),
      ],
      journal: [
        rec<JournalEntry>({ id: "j1", at: "2026-12-18", text: "Swapped nozzle", links: { companion: "p1" } }),
        rec<JournalEntry>({ id: "j2", at: "2026-12-20", text: "Leveled bed", links: { companion: "p1" } }),
      ],
      prints: [
        makePrint("pr1", "p1", "2026-12-21T01:00:00Z"),
        makePrint("pr2", "p1", "2026-12-21T02:00:00Z"),
        makePrint("pr3", "p1", "2026-12-21T03:00:00Z"),
        makePrint("pr4", "p1", "2026-12-21T04:00:00Z"),
        makePrint("pr5", "p1", "2026-12-21T05:00:00Z"),
        makePrint("pr6", "p1", "2026-12-21T06:00:00Z", { verdict: "failed", reasons: ["adhesion: lifted off plate"] }),
      ],
      alertLogs: Array.from({ length: 5 }, (_, i) =>
        rec<AlertLog>({
          id: `al${i}`,
          notice: `n${i}`,
          kind: "print_done",
          title: `Log ${i}`,
          at: `2026-12-1${i}T12:00:00Z`,
          how: "cleared",
          about: { printer: "p1" },
        }),
      ),
    });

    const out = relatedLore({ kind: "companion", id: "p1" }, ws, NOW_MS);
    assert.equal(out.title, "Forge");
    assert.equal(out.alerts.items.length, 5);
    assert.equal(out.alerts.total, 7);
    assert.equal(out.alerts.items[0].record.id, "n6");

    // Tickets: 2 open (newest first) + 2 most recent resolved (newest resolved_at first)
    assert.deepEqual(
      out.tickets.items.map((t) => t.record.id),
      ["t-open-2", "t-open-1", "t-res-3", "t-res-2"],
    );

    // Maintenance: overdue before due, OK excluded
    assert.deepEqual(
      out.maintenance.items.map((m) => m.rec.record.id),
      ["m-over", "m-due"],
    );

    // Notes: pinned first
    assert.deepEqual(
      out.notes.items.map((n) => n.record.id),
      ["note-pin", "note-new"],
    );

    // Journal: newest first
    assert.deepEqual(
      out.journal.items.map((j) => j.record.id),
      ["j2", "j1"],
    );

    // Prints: last 5, newest first, failure marked with top failure reason
    assert.equal(out.prints.items.length, 5);
    assert.equal(out.prints.items[0].rec.record.id, "pr6");
    assert.equal(out.prints.items[0].isFailure, true);
    assert.equal(out.prints.items[0].topFailureReason, "lifted off plate");

    // Alert history: last 3, newest first
    assert.deepEqual(
      out.alertHistory.items.map((a) => a.record.id),
      ["al4", "al3", "al2"],
    );
    assert.equal(out.alertHistory.total, 5);

    // Badge: 7 open alerts + 2 due/overdue maintenance = 9
    assert.equal(out.badgeCount, 9);
  });
});

describe("loreRelated.pure — filament through spools to SpoolBook runs & Stock", () => {
  it("traces filament -> spools -> SpoolBook runs and computes Stock summary via reports.pure", () => {
    const reagents = [makeReagent("r-petg", "Prusament", "PETG", "PETG")];
    const ws = emptyWs({
      reagents,
      stash: [
        rec<StashFilament>({
          id: "st-petg",
          reagent_id: "r-petg",
          colors: [{ name: "Jet Black", spools: 1 }],
          keep_stocked: { min_spools: 2, min_g: 1000 },
        }),
      ],
      spools: [
        rec<SpoolRecord>({ id: "sp-1", reagent_id: "r-petg", color: "Jet Black", weight_g: 1000, remaining_g: 450, opened: "2026-11-01" }),
        rec<SpoolRecord>({ id: "sp-other", reagent_id: "r-pla", color: "White", weight_g: 1000, remaining_g: 900 }),
      ],
      prints: [
        makePrint("run-1", "p1", "2026-12-01T10:00:00Z", {
          source: "spoolbook",
          plan: [{ spool: "sp-1", used_g: 900 }],
        }),
        // Non-spoolbook print should NOT be attributed to the filament
        makePrint("ext-1", "p1", "2026-12-10T10:00:00Z", { used_g: 120 }),
        // SpoolBook run using a different filament's spool should NOT match
        makePrint("run-other", "p1", "2026-12-12T10:00:00Z", {
          source: "spoolbook",
          plan: [{ spool: "sp-other", used_g: 100 }],
        }),
      ],
      notices: [
        rec<Notice>({ id: "low-sp-1", kind: "spool_low", level: "warning", title: "Spool low", at: "2026-12-20T10:00:00Z", about: { spool: "sp-1" } }),
      ],
      alertLogs: [
        rec<AlertLog>({ id: "al-sp-1", notice: "old", kind: "spool_low", title: "Old low", at: "2026-11-20T10:00:00Z", how: "resolved_itself", about: { spool: "sp-1" } }),
      ],
    });

    const out = relatedLore({ kind: "stash_filament", id: "st-petg" }, ws, NOW_MS);
    assert.equal(out.title, "Prusament PETG");
    assert.deepEqual(out.prints.items.map((p) => p.rec.record.id), ["run-1"]);
    assert.equal(out.alerts.items.length, 1);
    assert.equal(out.alertHistory.items.length, 1);
    assert.ok(out.stock);
    assert.equal(out.stock.remainingG, 450);
    assert.equal(out.stock.burnRateGPerDay, 10);
    assert.equal(out.stock.daysLeft, 45);
    assert.equal(out.stock.keepStockedStatus, "low");
  });
});

describe("loreRelated.pure — spool, artifact (file names), ticket, print, and missing record", () => {
  it("matches artifact prints by artifact id AND by file name/stem", () => {
    const artifact: Artifact = {
      id: "art-gridfinity",
      title: "Gridfinity 2x3 Bin",
      tags: [],
      ownership: "mine",
      category: "Organizers",
      store: "main",
      folder: "gridfinity-2x3",
      source: { kind: "file", original_name: "gridfinity_bin_2x3.3mf" },
      files: [{ path: "sliced/bin_2x3_p1s.gcode.3mf", size: 100, sha256: "abc", role: "sliced" }],
      created_at: "2026-12-01T00:00:00Z",
    };
    const ws = emptyWs({
      artifacts: [artifact],
      prints: [
        makePrint("p-by-id", "p1", "2026-12-18T10:00:00Z", { artifact: "art-gridfinity", file: "plate1.3mf" }),
        makePrint("p-by-base", "p1", "2026-12-19T10:00:00Z", { file: "bin_2x3_p1s.gcode.3mf" }),
        makePrint("p-by-stem", "p1", "2026-12-20T10:00:00Z", { file: "/jobs/gridfinity_bin_2x3.gcode" }),
        makePrint("p-unrelated", "p1", "2026-12-21T10:00:00Z", { file: "benchy.3mf" }),
      ],
      tickets: [
        rec<Ticket>({ id: "t-art", schema: 1, title: "Warping on bin", status: "open", kind: "other", companion: "p1", down: false, opened_at: "2026-12-20T12:00:00Z", activity: [], links: { artifact: "art-gridfinity" } }),
      ],
      notes: [
        rec<NoteRecord>({ id: "n-art", schema: 1, kind: "note", title: "Brim needed", body: "Add 5mm brim for @[Gridfinity 2x3 Bin](artifact:art-gridfinity)", visibility: "private", created_at: "2026-12-20T12:00:00Z" }),
      ],
    });

    const out = relatedLore({ kind: "artifact", id: "art-gridfinity" }, ws, NOW_MS);
    assert.deepEqual(
      out.prints.items.map((p) => p.rec.record.id),
      ["p-by-stem", "p-by-base", "p-by-id"],
    );
    assert.equal(out.tickets.items.length, 1);
    assert.equal(out.notes.items.length, 1);
  });

  it("handles spool, ticket, print, and missing records without crashing", () => {
    const ws = emptyWs({
      spools: [rec<SpoolRecord>({ id: "sp-1", reagent_id: "r1", color: "Blue" })],
      tickets: [rec<Ticket>({ id: "tk-1", schema: 1, title: "Jam", status: "open", kind: "break_fix", companion: "p1", down: true, opened_at: "2026-12-20T10:00:00Z", activity: [] })],
      prints: [
        makePrint("pr-1", "p1", "2026-12-20T12:00:00Z", { source: "spoolbook", plan: [{ spool: "sp-1", used_g: 50 }] }),
      ],
      notes: [
        rec<NoteRecord>({ id: "n-sp", schema: 1, kind: "note", title: "Spool note", body: "@[Blue](spool:sp-1)", visibility: "private", created_at: "2026-12-20T12:00:00Z" }),
        rec<NoteRecord>({ id: "n-tk", schema: 1, kind: "note", title: "Ticket note", body: "@[Jam](ticket:tk-1)", visibility: "private", created_at: "2026-12-20T12:00:00Z" }),
        rec<NoteRecord>({ id: "n-pr", schema: 1, kind: "note", title: "Print note", body: "@[pr-1](print:pr-1)", visibility: "private", created_at: "2026-12-20T12:00:00Z" }),
      ],
    });

    assert.equal(relatedLore({ kind: "spool", id: "sp-1" }, ws, NOW_MS).prints.items.length, 1);
    assert.equal(relatedLore({ kind: "spool", id: "sp-1" }, ws, NOW_MS).notes.items.length, 1);
    assert.equal(relatedLore({ kind: "ticket", id: "tk-1" }, ws, NOW_MS).notes.items.length, 1);
    assert.equal(relatedLore({ kind: "print", id: "pr-1" }, ws, NOW_MS).notes.items.length, 1);

    // Missing records return empty sections and never throw
    for (const kind of ["companion", "reagent", "stash_filament", "spool", "artifact", "ticket", "print"] as const) {
      const missing = relatedLore({ kind, id: "does-not-exist" }, ws, NOW_MS);
      assert.equal(missing.alerts.items.length, 0);
      assert.equal(missing.tickets.items.length, 0);
      assert.equal(missing.notes.items.length, 0);
      assert.equal(missing.prints.items.length, 0);
      assert.equal(missing.alertHistory.items.length, 0);
    }
  });
});

describe("loreRelated.pure — micro-benchmark (1,000 notes, 5,000 prints, 2,000 alert logs)", () => {
  it("evaluates printer, filament, artifact, and general contexts quickly", () => {
    const companions = Array.from({ length: 10 }, (_, i) =>
      rec<Companion>({ id: `p${i}`, brand: "Bambu Lab", model: "P1S", nickname: `Printer ${i}` }),
    );
    const spools = Array.from({ length: 40 }, (_, i) =>
      rec<SpoolRecord>({ id: `sp-${i}`, reagent_id: `r-${i % 5}`, color: `Color ${i % 4}`, weight_g: 1000, remaining_g: 600 }),
    );
    const stash = Array.from({ length: 5 }, (_, i) =>
      rec<StashFilament>({ id: `st-${i}`, reagent_id: `r-${i}`, colors: [{ name: "Color 0", spools: 2 }], keep_stocked: { min_spools: 2 } }),
    );
    const notes = Array.from({ length: 1000 }, (_, i) =>
      rec<NoteRecord>({
        id: `note-${i}`,
        schema: 1,
        kind: i % 5 === 0 ? "article" : "note",
        title: `Note ${i}`,
        body: `Body text for note ${i}`,
        visibility: "private",
        pinned: i % 100 === 0,
        created_at: `2026-12-${String((i % 20) + 1).padStart(2, "0")}T12:00:00Z`,
        mentions: [{ kind: "companion", id: `p${i % 10}` }],
      }),
    );
    const prints = Array.from({ length: 5000 }, (_, i) =>
      makePrint(`pr-${i}`, `p${i % 10}`, `2026-12-${String((i % 20) + 1).padStart(2, "0")}T12:00:00Z`, {
        source: i % 2 === 0 ? "spoolbook" : "printer",
        ...(i % 2 === 0 ? { plan: [{ spool: `sp-${i % 40}`, used_g: 25 }] } : {}),
        file: i % 50 === 0 ? "gridfinity_bin_2x3.3mf" : `part_${i}.3mf`,
      }),
    );
    const alertLogs = Array.from({ length: 2000 }, (_, i) =>
      rec<AlertLog>({
        id: `al-${i}`,
        notice: `n-${i}`,
        kind: "print_done",
        title: `Archived ${i}`,
        at: `2026-12-${String((i % 20) + 1).padStart(2, "0")}T12:00:00Z`,
        how: "cleared",
        about: { printer: `p${i % 10}`, spool: `sp-${i % 40}` },
      }),
    );
    const ws = emptyWs({ companions, spools, stash, notes, prints, alertLogs });

    // Warmup
    relatedLore({ kind: "companion", id: "p0" }, ws, NOW_MS);
    relatedLore({ kind: "stash_filament", id: "st-0" }, ws, NOW_MS);

    const RUNS = 20;
    const t0 = performance.now();
    for (let r = 0; r < RUNS; r++) {
      relatedLore({ kind: "companion", id: "p0" }, ws, NOW_MS);
      relatedLore({ kind: "stash_filament", id: "st-0" }, ws, NOW_MS);
      relatedLore({ kind: "artifact", id: "art-1", artifactFiles: ["gridfinity_bin_2x3.3mf"] }, ws, NOW_MS);
      relatedLore(null, ws, NOW_MS);
    }
    const elapsedMs = performance.now() - t0;
    const avgPerCallMs = elapsedMs / (RUNS * 4);
    console.log(
      `[benchmark] relatedLore (1,000 notes, 5,000 prints, 2,000 alertLogs): ${avgPerCallMs.toFixed(2)} ms/call avg (${elapsedMs.toFixed(1)} ms for ${RUNS * 4} calls)`,
    );
    assert.ok(avgPerCallMs < 50, `Expected < 50 ms/call, got ${avgPerCallMs.toFixed(2)} ms`);
  });
});
