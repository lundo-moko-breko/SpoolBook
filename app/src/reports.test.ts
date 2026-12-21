import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PrintRecord } from "./prints.ts";
import {
  buildMaterialsReport,
  buildPrinterReport,
  csvCell,
  downtimeHours,
  evaluateKeepStocked,
  exportFilename,
  isSafeHttpUrl,
  keepStockedToCsv,
  mergeIntervalsMs,
  monthlyTrendToCsv,
  planRestockNotices,
  printerReportToCsv,
  printGramsAndCost,
  reagentStoreUrl,
  restockNoticeId,
  spoolCostPerGram,
  stockNowToCsv,
  toCsv,
  usageByMaterialToCsv,
  weeklyHoursToCsv,
} from "./reports.pure.ts";
import type {
  Companion,
  JournalEntry,
  Maintenance,
  ResolvedReagent,
  SpoolRecord,
  StashFilament,
  StoredRecord,
  Ticket,
} from "./types.ts";

const NOW_ISO = "2026-12-20T12:00:00Z";
const NOW_MS = Date.parse(NOW_ISO);

function makeReagent(id: string, brand: string, name: string, material: string, storeUrl?: string): ResolvedReagent {
  return {
    id,
    hits: [],
    field_layers: {},
    reagent: {
      id,
      brand,
      name,
      family: material,
      material,
      ...(storeUrl ? { sources: [{ kind: "vendor_page", url: storeUrl }] } : {}),
    },
  };
}

function makeStash(id: string, reagent_id: string, extra: Partial<StashFilament> = {}): StashFilament {
  return {
    id,
    reagent_id,
    colors: [],
    ...extra,
  };
}

function makeSpool(id: string, reagent_id: string, color: string, extra: Partial<SpoolRecord> = {}): SpoolRecord {
  return {
    id,
    reagent_id,
    color,
    weight_g: 1000,
    remaining_g: 1000,
    ...extra,
  };
}

function makePrint(id: string, companion: string, start: string, extra: Record<string, unknown> = {}): PrintRecord {
  return {
    id,
    companion,
    file: `${id}.3mf`,
    start,
    status: "completed",
    print_s: 3600,
    ...extra,
  } as PrintRecord;
}

function stored<T>(record: T, path: string): StoredRecord<T> {
  return { path, version: "1", record };
}

describe("reports.pure — cost per gram & print cost", () => {
  it("uses spool price/weight, falls back to stash price, and returns null (never 0) when unknown", () => {
    const stashMap = new Map<string, StashFilament>([
      ["pla-a", makeStash("st-a", "pla-a", { price: 20 })],
      ["pla-b", makeStash("st-b", "pla-b")], // no price
    ]);

    const s1 = makeSpool("sp-1", "pla-a", "Black", { price: 25, weight_g: 1000 });
    assert.equal(spoolCostPerGram(s1, stashMap), 0.025);

    const s2 = makeSpool("sp-2", "pla-a", "White", { weight_g: 500 });
    assert.equal(spoolCostPerGram(s2, stashMap), 0.04); // 20 / 500

    const s3 = makeSpool("sp-3", "pla-a", "Gray", { weight_g: undefined });
    assert.equal(spoolCostPerGram(s3, stashMap), 0.02); // 20 / 1000 default

    const s4 = makeSpool("sp-4", "pla-b", "Red", { weight_g: 1000 });
    assert.equal(spoolCostPerGram(s4, stashMap), null); // unknown, never 0

    const spoolMap = new Map([s1, s4].map((s) => [s.id, s]));
    const run = makePrint("p-1", "c1", "2026-12-10T10:00:00Z", {
      source: "spoolbook",
      plan: [
        { spool: "sp-1", used_g: 100 },
        { spool: "sp-4", used_g: 50 },
      ],
    });
    const out = printGramsAndCost(run, spoolMap, stashMap);
    assert.equal(out.totalG, 150);
    assert.equal(out.knownCostG, 100);
    assert.ok(Math.abs(out.knownCost - 2.5) < 1e-9);

    // Non-SpoolBook print never guesses a spool cost
    const ext = makePrint("p-2", "c1", "2026-12-11T10:00:00Z", { used_g: 80 });
    const extOut = printGramsAndCost(ext, spoolMap, stashMap);
    assert.equal(extOut.isSpoolBookRun, false);
    assert.equal(extOut.totalG, 80);
    assert.equal(extOut.knownCostG, 0);
    assert.equal(extOut.knownCost, 0);
  });
});

describe("reports.pure — downtime merge & period clip", () => {
  it("merges overlapping down tickets, clips to period, and ignores non-down tickets", () => {
    const startMs = Date.parse("2026-12-01T00:00:00Z");
    const endMs = Date.parse("2026-12-11T00:00:00Z"); // 240h
    const tickets: Ticket[] = [
      // Starts before period, ends 24h into period -> 24h
      {
        schema: 1,
        id: "t1",
        companion: "c1",
        title: "Nozzle jam",
        kind: "break_fix",
        status: "resolved",
        down: true,
        opened_at: "2026-11-28T00:00:00Z",
        resolved_at: "2026-12-02T00:00:00Z",
        activity: [],
      },
      // Overlaps t1 from Dec 1 12:00 to Dec 2 12:00 -> extends merged interval to 36h total
      {
        schema: 1,
        id: "t2",
        companion: "c1",
        title: "Fan rattle",
        kind: "break_fix",
        status: "resolved",
        down: true,
        opened_at: "2026-12-01T12:00:00Z",
        down_from: "2026-12-01T12:00:00Z",
        down_to: "2026-12-02T12:00:00Z",
        activity: [],
      },
      // Separate open down ticket from Dec 10 12:00 to now (Dec 20), clipped at Dec 11 00:00 -> +12h
      {
        schema: 1,
        id: "t3",
        companion: "c1",
        title: "Belt snap",
        kind: "maintenance",
        status: "open",
        down: true,
        opened_at: "2026-12-10T12:00:00Z",
        activity: [],
      },
      // Not down -> ignored
      {
        schema: 1,
        id: "t4",
        companion: "c1",
        title: "Minor rattle",
        kind: "break_fix",
        status: "open",
        down: false,
        opened_at: "2026-12-05T00:00:00Z",
        activity: [],
      },
    ];
    assert.equal(mergeIntervalsMs([[0, 10], [5, 20], [30, 40]]), 30);
    const downH = downtimeHours(tickets, "c1", startMs, endMs, NOW_MS);
    assert.equal(downH, 48); // 36h + 12h
  });
});

describe("reports.pure — mid-period printer uptime & verdict overrides", () => {
  it("clips printer uptime window to printer origin and separates verdict-failed overrides", () => {
    const comp: Companion = {
      id: "c-new",
      brand: "Bambu Lab",
      model: "P1S",
      nickname: "Forge",
      created_at: "2026-12-10T12:00:00Z", // 10 days (240h) before NOW_MS
    };
    const tickets: Ticket[] = [
      {
        schema: 1,
        id: "t-down",
        companion: "c-new",
        title: "Hotend swap",
        kind: "maintenance",
        status: "resolved",
        down: true,
        opened_at: "2026-12-15T00:00:00Z",
        resolved_at: "2026-12-16T00:00:00Z", // 24h down
        activity: [],
      },
    ];
    const prints: PrintRecord[] = [
      makePrint("p1", "c-new", "2026-12-12T10:00:00Z", { status: "completed", print_s: 7200 }),
      makePrint("p2", "c-new", "2026-12-13T10:00:00Z", { status: "completed", verdict: "failed", print_s: 3600, reasons: ["adhesion: lifted"] }),
      makePrint("p3", "c-new", "2026-12-14T10:00:00Z", { status: "cancelled", print_s: 1800, reasons: ["adhesion: warped"] }),
      makePrint("p4", "c-new", "2026-12-17T10:00:00Z", { status: "error", print_s: 1800, reasons: ["filament: tangle"] }),
    ];
    const journal: JournalEntry[] = [
      { id: "j1", at: "2026-12-18", text: "Maintenance done: Clean carbon rods", links: { companion: "c-new" } },
    ];
    const maintenance: Maintenance[] = [
      {
        schema: 1,
        id: "m1",
        companion: "c-new",
        task: "Lubricate lead screws",
        source: "custom",
        every: { days: 5 },
        created_at: "2026-12-01T00:00:00Z",
        last_done: { at: "2026-12-01T00:00:00Z", by: "ryan" },
      },
    ];

    const report = buildPrinterReport(
      { companions: [comp], prints, tickets, spools: [], stash: [], journal, maintenance },
      "30d",
      NOW_MS,
    );
    assert.equal(report.printers.length, 1);
    const row = report.printers[0];
    assert.equal(row.periodHours, 240);
    assert.equal(row.downtimeHours, 24);
    assert.equal(row.availableHours, 216);
    assert.equal(row.uptimePct, 90);
    assert.equal(row.completed, 1);
    assert.equal(row.markedFailedWhenDone, 1);
    assert.equal(row.cancelled, 1);
    assert.equal(row.error, 1);
    assert.equal(row.totalPrints, 4);
    assert.equal(row.successRate, 0.25);
    assert.equal(row.printHours, 4);
    assert.ok(Math.abs((row.utilizationPct ?? 0) - (4 / 216) * 100) < 1e-6);
    assert.equal(row.maintenanceDone, 1);
    assert.equal(row.maintenanceOverdue, 1);
    assert.deepEqual(row.topFailureReasons[0], { cause: "adhesion", count: 2 });
  });
});

describe("reports.pure — burn rate, days left & Keep stocked", () => {
  it("computes 90d burn rate, days left (null on zero burn), and low/out/ok per filament and color", () => {
    const storeUrl = ["https://", "vendor.test", "/petg"].join("");
    const reagents = [
      makeReagent("r-petg", "Prusament", "PETG", "PETG", storeUrl),
      makeReagent("r-pla", "Bambu", "PLA Basic", "PLA"),
    ];
    const stash: StashFilament[] = [
      makeStash("st-petg", "r-petg", {
        keep_stocked: { min_spools: 2 },
        colors: [
          { name: "Jet Black", spools: 1, keep_stocked: { min_spools: 1, min_g: 500 } },
          { name: "Signal White", spools: 0, keep_stocked: { min_g: 300 } },
        ],
      }),
      makeStash("st-pla", "r-pla", {
        keep_stocked: { min_g: 1000 },
        colors: [{ name: "Jade", spools: 2 }],
      }),
    ];
    const spools: SpoolRecord[] = [
      // PETG Jet Black: 1 opened spool with 450g -> unopened=0 (<1), remaining=450 (<500) -> low
      makeSpool("sp-jb", "r-petg", "Jet Black", { opened: "2026-11-01", remaining_g: 450 }),
      // PETG Signal White: 0 spools -> out
      // PLA Jade: 2 unopened spools (2000g) -> ok
      makeSpool("sp-j1", "r-pla", "Jade", { remaining_g: 1000 }),
      makeSpool("sp-j2", "r-pla", "Jade", { remaining_g: 1000 }),
    ];
    // 900g of PETG Jet Black burned in last 90 days -> 10g/day -> 45 days left
    const prints: PrintRecord[] = [
      makePrint("p-burn", "c1", "2026-11-15T10:00:00Z", {
        source: "spoolbook",
        plan: [{ spool: "sp-jb", used_g: 900 }],
      }),
    ];

    const ks = evaluateKeepStocked(stash, spools, prints, reagents, NOW_MS);
    const whiteRow = ks.find((r) => r.color === "Signal White");
    const blackRow = ks.find((r) => r.color === "Jet Black");
    const petgWide = ks.find((r) => r.reagentId === "r-petg" && !r.color);
    const plaWide = ks.find((r) => r.reagentId === "r-pla" && !r.color);

    assert.equal(whiteRow?.status, "out");
    assert.equal(whiteRow?.daysLeft, null); // zero burn
    assert.equal(blackRow?.status, "low");
    assert.equal(blackRow?.burnRateGPerDay, 10);
    assert.equal(blackRow?.daysLeft, 45);
    assert.equal(petgWide?.status, "low"); // 0 unopened < 2
    assert.equal(plaWide?.status, "ok");

    const mat = buildMaterialsReport(
      { companions: [], prints, tickets: [], spools, stash, journal: [], maintenance: [], reagents },
      "90d",
      NOW_MS,
    );
    const petgStock = mat.stockNow.find((s) => s.reagentId === "r-petg");
    const plaStock = mat.stockNow.find((s) => s.reagentId === "r-pla");
    assert.equal(petgStock?.burnRateGPerDay, 10);
    assert.equal(petgStock?.daysLeft, 45);
    assert.equal(plaStock?.burnRateGPerDay, 0);
    assert.equal(plaStock?.daysLeft, null);
  });
});

describe("reports.pure — restock notice planning & URL safety", () => {
  it("raises info condition notices when low/out, attaches safe http(s) store URL, and clears on recovery", () => {
    const safeUrl = ["https://", "shop.test", "/buy"].join("");
    const badUrl = ["java", "script:alert(1)"].join("");
    assert.equal(isSafeHttpUrl(safeUrl), true);
    assert.equal(isSafeHttpUrl(badUrl), false);
    assert.equal(isSafeHttpUrl("file:///etc/passwd"), false);

    const reagents = [
      makeReagent("r-1", "Prusament", "PETG", "PETG", safeUrl),
      makeReagent("r-bad", "Sketchy", "PLA", "PLA", badUrl),
    ];
    assert.equal(reagentStoreUrl(reagents[0].reagent), safeUrl);
    assert.equal(reagentStoreUrl(reagents[1].reagent), undefined);

    const stashRec = stored(
      makeStash("st-1", "r-1", { keep_stocked: { min_spools: 2 } }),
      "stash/st-1.json",
    );
    const lowSpools = [stored(makeSpool("sp-1", "r-1", "Black"), "spools/sp-1.json")];
    const raised = planRestockNotices([stashRec], lowSpools, [], reagents, NOW_MS);
    assert.equal(raised.length, 1);
    assert.equal(raised[0].id, restockNoticeId("st-1"));
    assert.equal(raised[0].kind, "restock");
    assert.equal(raised[0].level, "info");
    assert.equal(raised[0].mode, "condition");
    assert.equal(raised[0].external?.url, safeUrl);
    assert.equal(raised[0].external?.label, "Reorder");

    // Stock recovers to 2 unopened spools -> no restock notices planned (condition auto-clears)
    const recoveredSpools = [
      ...lowSpools,
      stored(makeSpool("sp-2", "r-1", "Black"), "spools/sp-2.json"),
    ];
    const cleared = planRestockNotices([stashRec], recoveredSpools, [], reagents, NOW_MS);
    assert.equal(cleared.length, 0);
  });
});

describe("reports.pure — CSV quoting, formula-injection guard & dataset exports (L6b)", () => {
  it("quotes commas, quotes, and newlines per RFC 4180 with UTF-8 BOM and CRLF", () => {
    assert.equal(csvCell("plain"), "plain");
    assert.equal(csvCell("hello, world"), '"hello, world"');
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell("line1\nline2"), '"line1\nline2"');
    assert.equal(csvCell("cr\rhere"), '"cr\rhere"');
    assert.equal(csvCell(null), "");
    assert.equal(csvCell(undefined), "");
    assert.equal(csvCell(Number.NaN), "");

    const csv = toCsv(["a", "b"], [["x,y", 12.5]]);
    assert.equal(csv.startsWith("\uFEFF"), true);
    assert.equal(csv, '\uFEFFa,b\r\n"x,y",12.5\r\n');
  });

  it("prefixes formula-injection triggers on strings while keeping negative numbers numeric", () => {
    assert.equal(csvCell("=SUM(A1:A2)"), "'=SUM(A1:A2)");
    assert.equal(csvCell("+cmd"), "'+cmd");
    assert.equal(csvCell("-1+1"), "'-1+1");
    assert.equal(csvCell("@mention"), "'@mention");
    assert.equal(csvCell("\tindented"), "'\tindented");
    assert.equal(csvCell("\rleading"), `"'` + `\rleading"`);
    assert.equal(csvCell("=1,2"), `"'=1,2"`);

    // Real numbers (including negative) remain unquoted and unguarded
    assert.equal(csvCell(-42.5), "-42.5");
    assert.equal(csvCell(0), "0");
    assert.equal(csvCell(3.14), "3.14");
  });

  it("exports empty cells for unknown cost and matches report numbers across all 6 CSV builders", () => {
    const reagents = [
      makeReagent("r-pla", "Bambu", "PLA Basic", "PLA", "https://shop.test/pla"),
      makeReagent("r-petg", "Prusament", "PETG", "PETG"),
    ];
    const comp: Companion = {
      id: "c1",
      brand: "Bambu Lab",
      model: "P1S",
      nickname: "=Forge, One",
      created_at: "2026-11-01T00:00:00Z",
    };
    const stash: StashFilament[] = [
      makeStash("st-pla", "r-pla", { price: 20, keep_stocked: { min_spools: 2 } }),
      makeStash("st-petg", "r-petg"), // no price -> unknown cost
    ];
    const spools: SpoolRecord[] = [
      makeSpool("sp-pla", "r-pla", "Jade", { weight_g: 1000, remaining_g: 600, opened: "2026-12-01" }),
      makeSpool("sp-petg", "r-petg", "Black", { weight_g: 1000, remaining_g: 800, opened: "2026-12-01" }),
    ];
    const prints: PrintRecord[] = [
      makePrint("p1", "c1", "2026-12-10T10:00:00Z", {
        source: "spoolbook",
        print_s: 7200,
        plan: [{ spool: "sp-pla", used_g: 100 }], // known cost: $2.00
      }),
      makePrint("p2", "c1", "2026-12-12T10:00:00Z", {
        source: "spoolbook",
        print_s: 3600,
        plan: [{ spool: "sp-petg", used_g: 50 }], // unknown cost -> empty cell
      }),
    ];
    const inputs = { companions: [comp], prints, tickets: [], spools, stash, journal: [], maintenance: [], reagents };
    const pr = buildPrinterReport(inputs, "30d", NOW_MS);
    const mr = buildMaterialsReport(inputs, "30d", NOW_MS);

    // Filename helper
    assert.equal(exportFilename("Printer report", "30d", "pdf", NOW_MS), "spoolbook-printer-report-30d-2026-12-20.pdf");
    assert.equal(exportFilename("usage-by-material", "90d", "csv", NOW_MS), "spoolbook-usage-by-material-90d-2026-12-20.csv");

    // 1. Printer report CSV: formula-guarded nickname + matching numbers
    const prLines = printerReportToCsv(pr, "USD").replace(/^\uFEFF/, "").trim().split("\r\n");
    assert.equal(prLines.length, 3); // header + 1 printer + total
    assert.ok(prLines[0].includes("known_cost_usd"));
    assert.ok(prLines[1].includes(`"'=Forge, One"`));
    assert.ok(prLines[1].includes(",2,2,0,0,0,100,3,150,100,2,"));

    // 2. Weekly hours CSV
    const whLines = weeklyHoursToCsv(pr).replace(/^\uFEFF/, "").trim().split("\r\n");
    assert.equal(whLines.length, 1 + pr.printers[0].weeklyHours.length + pr.total.weeklyHours.length);

    // 3. Usage by material & color CSV: PETG has unknown cost -> empty cell (never 0)
    const usageLines = usageByMaterialToCsv(mr, "USD").replace(/^\uFEFF/, "").trim().split("\r\n");
    assert.equal(usageLines.length, 3);
    const plaCols = usageLines[1].split(",");
    const petgCols = usageLines[2].split(",");
    assert.equal(plaCols[7], "100"); // used_g
    assert.equal(plaCols[8], "100"); // known_cost_g
    assert.equal(plaCols[9], "2");   // known_cost_usd
    assert.equal(petgCols[7], "50"); // used_g
    assert.equal(petgCols[8], "0");  // known_cost_g
    assert.equal(petgCols[9], "");   // unknown cost is empty cell, never 0

    // 4. Monthly trend CSV
    const trendLines = monthlyTrendToCsv(mr).replace(/^\uFEFF/, "").trim().split("\r\n");
    assert.equal(trendLines.length, 13); // header + 12 months
    assert.equal(trendLines[0], "month,PLA_g,PETG_g");
    assert.equal(trendLines[12], "2026-12,100,50");

    // 5. Stock now CSV
    const stockLines = stockNowToCsv(mr).replace(/^\uFEFF/, "").trim().split("\r\n");
    assert.equal(stockLines.length, 3);
    assert.ok(stockLines.some((l) => l.startsWith("r-pla,Bambu PLA Basic,PLA,0,600,")));

    // 6. Keep stocked CSV
    const ksLines = keepStockedToCsv(mr).replace(/^\uFEFF/, "").trim().split("\r\n");
    assert.equal(ksLines.length, 2);
    assert.ok(ksLines[1].startsWith("low,r-pla,Bambu PLA Basic,,2,,0,600,"));
    assert.ok(ksLines[1].endsWith(",https://shop.test/pla"));
  });
});
