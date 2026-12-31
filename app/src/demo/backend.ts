// In-memory backend for the standalone SpoolBook demo build (`npm run build:demo`).
// Loaded only when `mode === "demo"` via Vite's `@demo-backend` alias.
// Nothing is persisted to disk or localStorage; reloading resets cleanly.

import type {
  Artifact,
  Catalog,
  Companion,
  Live,
  LiveEntry,
  LiveSlot,
  Loaded,
  MediaFilter,
  MediaItem,
  ModelTrashManifest,
  PrinterJob,
  RecordKind,
  ShoppingItem,
  SlicedFile,
  SlotMap,
  SpoolRecord,
  Status,
  StoredRecord,
  TrashItem,
  TrashListResponse,
  TrendSample,
  VaultStore,
  WatchStatus,
} from "../types";
import type { PrintRecord } from "../prints";
import type { RunFields, SpoolUse } from "../printRuns";
import {
  computeDemoSnapshot,
  pauseDemoJob,
  resumeDemoJob,
  settleDemoSpool,
  stopDemoJob,
  type DemoPrintJob,
  type DemoPrinterSnapshot,
} from "./demoPrinter.pure.ts";
import {
  createDemoArtifacts,
  createDemoCatalog,
  createDemoCompanions,
  createDemoLabels,
  createDemoMaintenance,
  createDemoMedia,
  createDemoNotes,
  createDemoNotices,
  createDemoPlaces,
  createDemoPrints,
  createDemoReagents,
  createDemoSettings,
  createDemoSpools,
  createDemoStash,
  createDemoVaultStore,
} from "./sampleData.ts";
import { renderGcodeDataUrl } from "./renderGcodeFrame.ts";
import { DEMO_SAMPLE_MODELS, sampleModelByIdOrFile } from "./sampleGcode.ts";
import { demoModelPicture, demoOfflineCameraPicture } from "./samplePictures.ts";
import type { DemoActivePrintInfo, DemoBackend } from "./types.ts";

const DIR_OF: Record<RecordKind, string> = {
  reagent: "reagents/",
  companion: "companions/",
  stash_filament: "stash/filaments/",
  spool: "stash/spools/",
  place: "stash/places/",
  setting: "settings/",
  label: "labels/",
  journal: "journal/",
  preset: "presets/",
  attunement: "attunements/",
  pack: "stash/packs/",
  print: "prints/",
  artifact: "artifacts/",
  watcher: "watchers/",
  notice: "notices/",
  alert_log: "alert-log/",
  ticket: "tickets/",
  maintenance: "maintenance/",
  note: "notes/",
  shopping_item: "shopping/",
};

const DEMO_HEATING_MS = 15_000;
const DEMO_DURATION_MS = 120_000;

function targetsForMaterial(material?: string): { nozzle: number; bed: number } {
  const m = (material ?? "PLA").toUpperCase();
  if (m.includes("PETG")) return { nozzle: 245, bed: 75 };
  if (m.includes("TPU")) return { nozzle: 230, bed: 45 };
  if (m.includes("ABS") || m.includes("ASA")) return { nozzle: 260, bed: 100 };
  return { nozzle: 210, bed: 60 };
}

export interface DemoBackendOptions {
  now?: () => number;
}

export function createDemoBackend(opts: DemoBackendOptions = {}): DemoBackend {
  const originWallMs = Date.now();
  const getNow = (): number => {
    if (opts.now) return opts.now();
    const scale = (globalThis as { __spoolbookDemoClockScale?: number }).__spoolbookDemoClockScale;
    if (typeof scale === "number" && scale > 1) {
      return originWallMs + (Date.now() - originWallMs) * scale;
    }
    return Date.now();
  };

  let libraryName = "Maker Workshop";
  const reagentsData: Loaded = createDemoReagents();
  const catalogData: Catalog = createDemoCatalog();
  const vaultStoreData: VaultStore = createDemoVaultStore();
  const artifacts: Artifact[] = createDemoArtifacts();
  let media: MediaItem[] = createDemoMedia();
  let trashedModels: { manifest: ModelTrashManifest; thumb: string | null }[] = [];
  let trashedMedia: { id: string; item: MediaItem; picture: string | null; deleted_at: string }[] = [];
  const mediaPictures = new Map<string, string>([
    ["media/maple/2026/demo-cable-clip-finished.svg", demoModelPicture("cable-clip", "#2E7D4F", "Finished")],
    ["media/birch/2026/demo-desk-caddy-finished.svg", demoModelPicture("desk-caddy", "#C95B3C", "Finished")],
    ["media/maple/2026/demo-cal-cube-cancelled.svg", demoModelPicture("cal-cube", "#2A62B6", "Cancelled")],
  ]);
  const lights = new Map<string, boolean>([
    ["maple", true],
    ["birch", true],
    ["cedar", false],
  ]);
  const frameCapturers = new Map<string, () => string | null>();
  const jobs = new Map<string, DemoPrintJob>();
  const settledPrints = new Set<string>();
  let settledDirty = false;

  const mem = new Map<string, StoredRecord<unknown>>();
  function seedKind<T extends { id: string }>(kind: RecordKind, items: T[]) {
    for (const item of items) {
      const p = `${DIR_OF[kind]}${item.id}.json`;
      mem.set(p, { path: p, version: "1", record: item });
    }
  }
  seedKind("place", createDemoPlaces());
  seedKind("companion", createDemoCompanions());
  seedKind("stash_filament", createDemoStash());
  seedKind("spool", createDemoSpools());
  seedKind("setting", createDemoSettings());
  seedKind("label", createDemoLabels());
  seedKind("print", createDemoPrints());
  seedKind("notice", createDemoNotices());
  seedKind("maintenance", createDemoMaintenance());
  seedKind("note", createDemoNotes());
  seedKind("shopping_item", [
    {
      id: "demo-shop-1",
      schema: 1,
      reagent_id: "pinespool-pla-matte",
      name: "PineSpool Matte PLA",
      color: "Forest Green",
      hex: "#2E7D4F",
      material: "PLA",
      brand: "PineSpool",
      qty: 2,
      ticked: false,
      note: "Restock for planter prints",
      buy_again: "yes",
      price: 22,
      added_at: new Date(getNow() - 86_400_000 * 2).toISOString(),
    } satisfies ShoppingItem,
    {
      id: "demo-shop-2",
      schema: 1,
      reagent_id: "clearview-petg",
      name: "Glassbrook High-Flow PETG",
      color: "Cobalt Blue",
      hex: "#2A62B6",
      material: "PETG",
      brand: "Glassbrook",
      qty: 1,
      ticked: true,
      ticked_at: new Date(getNow() - 86_400_000 * 1).toISOString(),
      note: "Backup spool for outdoor brackets",
      buy_again: "yes",
      price: 24,
      added_at: new Date(getNow() - 86_400_000 * 7).toISOString(),
    } satisfies ShoppingItem,
  ]);

  // Pre-seed Birch with an active print already underway (~50 s in).
  {
    const nowMs = getNow();
    const herb = sampleModelByIdOrFile("herb-planter");
    const birchStartMs = nowMs - 50_000;
    const birchPrintId = "demo-print-birch-live";
    jobs.set("birch", {
      id: "birch",
      printId: birchPrintId,
      modelId: herb.id,
      file: herb.file,
      color: "#6B9080",
      material: "PETG",
      slotIndex: 0,
      spoolId: "sp-sage-5",
      startMs: birchStartMs,
      pauses: [],
      heatingMs: DEMO_HEATING_MS,
      durationMs: DEMO_DURATION_MS,
      totalLayers: herb.layers,
      totalGrams: herb.grams,
      nozzleTarget: 245,
      bedTarget: 75,
    });
    const birchRec: PrintRecord & RunFields = {
      id: birchPrintId,
      companion: "birch",
      status: "printing",
      start: new Date(birchStartMs).toISOString(),
      file: herb.file,
      source: "spoolbook",
      plan: [
        {
          index: 0,
          slot: 0,
          spool: "sp-sage-5",
          material: "PETG",
          color: "#6B9080",
          planned_g: herb.grams,
        },
      ],
      planned_g: herb.grams,
      seen_printing: true,
    };
    const p = `${DIR_OF.print}${birchPrintId}.json`;
    mem.set(p, { path: p, version: "1", record: birchRec });
  }

  function spoolsForPrinter(printerId: string): LiveSlot[] {
    const comp = [...mem.values()]
      .filter((r) => r.path.startsWith(DIR_OF.companion))
      .map((r) => r.record as Companion)
      .find((c) => c.id === printerId);
    const feed = comp?.feeds?.[0];
    const slotCount = feed?.slots ?? comp?.slots ?? 1;
    const unitName = feed?.name ?? "Spool holder";
    const spools = [...mem.values()]
      .filter((r) => r.path.startsWith(DIR_OF.spool))
      .map((r) => r.record as SpoolRecord)
      .filter((s) => s.location?.companion === printerId);
    const out: LiveSlot[] = [];
    for (let i = 0; i < slotCount; i++) {
      const sp = spools.find((s) => (s.location?.slot ?? 1) === i + 1);
      if (sp) {
        const reagent = reagentsData.reagents.find((r) => r.id === sp.reagent_id)?.reagent;
        const pct =
          sp.weight_g && sp.remaining_g !== undefined
            ? Math.max(0, Math.min(100, Math.round((sp.remaining_g / sp.weight_g) * 100)))
            : undefined;
        out.push({
          index: i,
          status: "loaded",
          material: reagent?.material ?? reagent?.family ?? "PLA",
          color: sp.hex ?? "#64748b",
          name: `${reagent?.brand ?? ""} ${sp.color}`.trim(),
          vendor: reagent?.brand,
          spool_id: sp.id,
          remain_pct: pct,
          unit: unitName,
        });
      } else {
        out.push({ index: i, status: "empty", unit: unitName });
      }
    }
    return out;
  }

  function settleJobIfNeeded(job: DemoPrintJob, snap: DemoPrinterSnapshot): void {
    if (snap.phase !== "complete" && snap.phase !== "cancelled") return;
    if (settledPrints.has(job.printId)) return;
    settledPrints.add(job.printId);
    settledDirty = true;

    const endMs = snap.finishedAtMs ?? getNow();
    const endIso = new Date(endMs).toISOString();
    const status = snap.phase === "complete" ? "completed" : "cancelled";

    // 1. Deduct grams from the spool once.
    if (job.spoolId && snap.usedG > 0) {
      const spoolPath = `${DIR_OF.spool}${job.spoolId}.json`;
      const stored = mem.get(spoolPath) as StoredRecord<SpoolRecord> | undefined;
      if (stored) {
        const sp = stored.record;
        const existingUses = (sp.used_in as SpoolUse[] | undefined) ?? [];
        const alreadyRecorded = existingUses.some((u) => u.print === job.printId);
        const { nextRemainingG, deductedG } = settleDemoSpool(
          sp.remaining_g,
          sp.weight_g,
          snap.usedG,
          alreadyRecorded,
        );
        if (deductedG > 0) {
          const updated: SpoolRecord = {
            ...sp,
            remaining_g: nextRemainingG,
            opened: sp.opened ?? endIso.slice(0, 10),
            used_in: [...existingUses, { print: job.printId, g: deductedG, at: endIso }],
          };
          mem.set(spoolPath, {
            path: spoolPath,
            version: String(Number(stored.version) + 1),
            record: updated,
          });
        }
      }
    }

    // 2. Update or create the PrintRecord in Print log.
    const printPath = `${DIR_OF.print}${job.printId}.json`;
    const existingPrint = mem.get(printPath) as StoredRecord<PrintRecord> | undefined;
    const baseRecord: PrintRecord = existingPrint?.record ?? {
      id: job.printId,
      companion: job.id,
      status,
      start: new Date(job.startMs).toISOString(),
      file: job.file,
      source: "spoolbook",
    };
    const nextPrint: PrintRecord & RunFields = {
      ...baseRecord,
      id: job.printId,
      companion: job.id,
      status,
      start: baseRecord.start || new Date(job.startMs).toISOString(),
      end: endIso,
      file: baseRecord.file || job.file,
      print_s: snap.elapsedS,
      used_g: snap.usedG,
      source: "spoolbook",
      progress: snap.shareUsed,
      seen_printing: true,
      settled: true,
      planned_g: job.totalGrams,
      plan: [
        {
          index: 0,
          slot: job.slotIndex,
          ...(job.spoolId ? { spool: job.spoolId } : {}),
          material: job.material,
          color: job.color,
          planned_g: job.totalGrams,
          used_g: snap.usedG,
        },
      ],
    };
    mem.set(printPath, {
      path: printPath,
      version: String(Number(existingPrint?.version ?? 0) + 1),
      record: nextPrint,
    });

    // 3. Add finished/cancelled picture to Media (always the last frame of the animation).
    const model = sampleModelByIdOrFile(job.modelId);
    const finalFrameInfo: DemoActivePrintInfo = {
      printerId: job.id,
      modelId: job.modelId,
      file: job.file,
      color: job.color,
      state: snap.liveState,
      stage: snap.stage,
      progress: snap.progress,
      layer: snap.layer,
      layers: snap.layers,
      nozzleActual: snap.nozzleActual,
      nozzleTarget: snap.nozzleTarget,
      bedActual: snap.bedActual,
      bedTarget: snap.bedTarget,
      gcode: model.gcode(),
    };
    const renderedLastFrame = renderGcodeDataUrl(finalFrameInfo, { light: lights.get(job.id) ?? true });
    const captured = frameCapturers.get(job.id)?.();
    const label = status === "completed" ? "Finished" : `Stopped at ${Math.round(snap.shareUsed * 100)}%`;
    const dataUrl = renderedLastFrame || captured || demoModelPicture(job.modelId, job.color, label);
    const ext = dataUrl.startsWith("data:image/png") ? "png" : "svg";
    const mediaYear = new Date(endMs).getUTCFullYear();
    const mediaPath = `media/${job.id}/${mediaYear}/${job.printId}-finished.${ext}`;
    mediaPictures.set(mediaPath, dataUrl);
    const mediaItem: MediaItem = {
      path: mediaPath,
      kind: "picture",
      role: "finished",
      taken_at: endIso,
      status: status === "completed" ? "finished" : "cancelled",
      plate: "Textured PEI",
      companion: job.id,
      file: job.file,
      print_id: job.printId,
      model_id: job.modelId,
      favourite: false,
    };
    media = [mediaItem, ...media.filter((m) => m.path !== mediaPath)];
  }

  function snapshotFor(printerId: string): { job: DemoPrintJob; snap: DemoPrinterSnapshot } | null {
    const job = jobs.get(printerId);
    if (!job) return null;
    const snap = computeDemoSnapshot(job, getNow());
    settleJobIfNeeded(job, snap);
    return { job, snap };
  }

  function buildLiveForPrinter(comp: Companion): Live {
    const slots = spoolsForPrinter(comp.id);
    if (comp.id === "cedar") {
      return {
        online: false,
        state: "offline",
        temps: [],
        slots,
        camera: false,
        thumbnail: false,
        model: `${comp.brand} ${comp.model}`,
        problem: "Cedar is switched off in this demo studio.",
      };
    }

    const control = comp.scrying?.kind === "anycubic" ? "anycubic" : "bambu";
    const active = snapshotFor(comp.id);
    if (active) {
      const { job, snap } = active;
      const isRunning = snap.phase === "heating" || snap.phase === "printing" || snap.phase === "paused";
      return {
        online: true,
        state: snap.liveState,
        stage: snap.stage,
        file: job.file,
        progress: snap.progress,
        layer: snap.layer,
        layers: snap.layers,
        elapsed_s: snap.elapsedS,
        remaining_s: snap.remainingS,
        used_g: snap.usedG,
        total_g: snap.totalG,
        temps: [
          { name: "nozzle", actual: snap.nozzleActual, target: snap.nozzleTarget },
          { name: "bed", actual: snap.bedActual, target: snap.bedTarget },
          ...(comp.enclosure === "enclosed" ? [{ name: "chamber", actual: isRunning ? 36.4 : 26.0 }] : []),
        ],
        slots,
        active_slot: job.slotIndex,
        camera: true,
        thumbnail: false,
        light: lights.get(comp.id) ?? true,
        model: `${comp.brand} ${comp.model}`,
        firmware: "demo-1.0",
        control,
        ...(isRunning
          ? {
              fans: [
                { id: "part", name: "Part cooling", pct: snap.phase === "heating" ? 0 : 60, settable: true },
                { id: "aux", name: "Aux", pct: snap.phase === "heating" ? 0 : 25, settable: true },
              ],
            }
          : {}),
        ...(comp.id === "birch"
          ? { feeders: [{ unit: "ACE Feeder", id: 0, temp: 42, humidity: 17, can_dry: true }] }
          : {}),
      };
    }

    return {
      online: true,
      state: "idle",
      temps: [
        { name: "nozzle", actual: 24.5, target: 0 },
        { name: "bed", actual: 23.2, target: 0 },
        ...(comp.enclosure === "enclosed" ? [{ name: "chamber", actual: 24.0 }] : []),
      ],
      slots,
      camera: true,
      thumbnail: false,
      light: lights.get(comp.id) ?? true,
      model: `${comp.brand} ${comp.model}`,
      firmware: "demo-1.0",
      control,
    };
  }

  return {
    status(): Status {
      return {
        library: { path: "(demo)", name: libraryName, id: "demo" },
        library_error: null,
        lore_dir: "(demo)",
        device_id: "demo",
      };
    },
    renameLibrary(name: string): Status {
      libraryName = name.trim() || "Maker Workshop";
      return this.status();
    },
    reagents(): Loaded {
      return {
        reagents: reagentsData.reagents.map((r) => ({ ...r })),
        issues: [],
      };
    },
    printers(): Catalog {
      return catalogData;
    },
    listRecords<T>(kind: RecordKind): { records: StoredRecord<T>[]; problems: string[] } {
      // Ensure any completed demo jobs settle before returning spools/prints.
      for (const printerId of jobs.keys()) snapshotFor(printerId);
      const prefix = DIR_OF[kind];
      const records = [...mem.values()].filter((r) => r.path.startsWith(prefix)) as StoredRecord<T>[];
      return { records, problems: [] };
    },
    saveRecord<T extends { id: string }>(kind: RecordKind, record: T, path?: string): StoredRecord<T> {
      const p = path ?? `${DIR_OF[kind]}${record.id}.json`;
      const prev = mem.get(p);
      const version = String(Number(prev?.version ?? 0) + 1);
      const stored: StoredRecord<T> = { path: p, version, record };
      mem.set(p, stored);
      return stored;
    },
    deleteRecord(path: string): void {
      mem.delete(path);
    },
    printersLive(): LiveEntry[] {
      const nowIso = new Date(getNow()).toISOString();
      const comps = [...mem.values()]
        .filter((r) => r.path.startsWith(DIR_OF.companion))
        .map((r) => r.record as Companion);
      return comps
        .filter((c) => !!c.scrying)
        .map((c) => ({
          id: c.id,
          nickname: c.nickname,
          kind: c.scrying!.kind,
          host: c.scrying!.host,
          live: buildLiveForPrinter(c),
          at: nowIso,
        }));
    },
    printerTrend(id: string): TrendSample[] {
      const nowMs = getNow();
      const job = jobs.get(id);
      const out: TrendSample[] = [];
      for (let i = 0; i < 40; i++) {
        const t = nowMs - (39 - i) * 3_000;
        if (job && t >= job.startMs) {
          const s = computeDemoSnapshot(job, t);
          out.push({
            t,
            temps: {
              nozzle: [s.nozzleActual, s.nozzleTarget],
              bed: [s.bedActual, s.bedTarget],
            },
            progress: s.progress,
          });
        } else {
          out.push({
            t,
            temps: { nozzle: [24.5, 0], bed: [23.2, 0] },
            progress: 0,
          });
        }
      }
      return out;
    },
    printerJob(id: string, action: "pause" | "resume" | "stop"): boolean {
      const job = jobs.get(id);
      if (!job) return false;
      const nowMs = getNow();
      const next =
        action === "pause"
          ? pauseDemoJob(job, nowMs)
          : action === "resume"
            ? resumeDemoJob(job, nowMs)
            : stopDemoJob(job, nowMs);
      jobs.set(id, next);
      const snap = computeDemoSnapshot(next, nowMs);
      settleJobIfNeeded(next, snap);
      return true;
    },
    printerPrintInfo(path: string): SlicedFile {
      const model = sampleModelByIdOrFile(path);
      return {
        name: model.file,
        size: 64_000,
        kind: "gcode",
        plate: 1,
        time_s: Math.round(DEMO_DURATION_MS / 1000),
        total_g: model.grams,
        printer: "MapleWorks Loom 256",
        nozzle: 0.4,
        filaments: [
          {
            index: 0,
            material: model.material,
            color: model.defaultColor,
            grams: model.grams,
          },
        ],
      };
    },
    printerPrintStart(args: { id: string; path: string; map: SlotMap[]; name?: string; print_id?: string }): boolean {
      if (args.id === "cedar") throw new Error("Cedar is offline in the demo.");
      const model = sampleModelByIdOrFile(args.path);
      const slots = spoolsForPrinter(args.id);
      const slotIndex = args.map[0]?.slot ?? 0;
      const slot = slots.find((s) => s.index === slotIndex) ?? slots.find((s) => s.status === "loaded");
      const material = slot?.material ?? args.map[0]?.material ?? model.material;
      const color = slot?.color ?? args.map[0]?.slot_color ?? model.defaultColor;
      const targets = targetsForMaterial(material);
      const nowMs = getNow();
      const printId = args.print_id || `${args.id}-demo-${nowMs}`;

      const job: DemoPrintJob = {
        id: args.id,
        printId,
        modelId: model.id,
        file: args.name?.trim() ? `${args.name.trim()}.gcode` : model.file,
        color,
        material,
        slotIndex: slot?.index ?? slotIndex,
        spoolId: slot?.spool_id,
        startMs: nowMs,
        pauses: [],
        heatingMs: DEMO_HEATING_MS,
        durationMs: DEMO_DURATION_MS,
        totalLayers: model.layers,
        totalGrams: model.grams,
        nozzleTarget: targets.nozzle,
        bedTarget: targets.bed,
      };
      jobs.set(args.id, job);
      return true;
    },
    printerCamera(id: string): string {
      const capture = frameCapturers.get(id);
      const frame = capture?.();
      if (frame) return frame;
      if (id === "cedar") return demoOfflineCameraPicture("Cedar");
      const info = this.activePrintInfo(id);
      const rendered = renderGcodeDataUrl(info, { light: lights.get(id) ?? true });
      if (rendered) return rendered;
      if (info) {
        return demoModelPicture(info.modelId, info.color, info.stage);
      }
      return demoModelPicture("cable-clip", "#2E7D4F", "Ready");
    },
    printerHistory(id: string, limit = 10): PrinterJob[] {
      for (const printerId of jobs.keys()) snapshotFor(printerId);
      const prints = [...mem.values()]
        .filter((r) => r.path.startsWith(DIR_OF.print))
        .map((r) => r.record as PrintRecord)
        .filter((p) => p.companion === id && p.status !== "printing" )
        .sort((a, b) => b.start.localeCompare(a.start))
        .slice(0, limit);
      return prints.map((p, idx) => ({
        id: p.job ?? `demo-${idx + 1}`,
        file: p.file,
        status: p.status,
        start: Math.round(Date.parse(p.start) / 1000),
        end: p.end ? Math.round(Date.parse(p.end) / 1000) : undefined,
        print_s: p.print_s,
        used_g: p.used_g,
      }));
    },
    printerLight(id: string, on: boolean): boolean {
      lights.set(id, on);
      return on;
    },
    watchStatus(): WatchStatus {
      return {
        settings: {
          on: false,
          every_secs: 10,
          sensitivity: "normal",
          plate_check: false,
          finished_picture: true,
          phone_media_delete: false,
        },
        runner: null,
        model: { id: "demo", size: 0, credit: "SpoolBook Demo", license: "AGPL-3.0" },
        device: "demo",
        runs_here: false,
        runs_on: null,
        hub: null,
        printers: [],
      };
    },
    mediaList(filter: MediaFilter = {}): MediaItem[] {
      for (const printerId of jobs.keys()) snapshotFor(printerId);
      let items = [...media];
      if (filter.printer) items = items.filter((m) => m.companion === filter.printer);
      if (filter.status) items = items.filter((m) => (m.status ?? "").toLowerCase() === filter.status!.toLowerCase());
      if (filter.role) items = items.filter((m) => (m.role ?? "").toLowerCase() === filter.role!.toLowerCase());
      if (filter.from) items = items.filter((m) => m.taken_at.slice(0, 10) >= filter.from!);
      if (filter.to) items = items.filter((m) => m.taken_at.slice(0, 10) <= filter.to!);
      if (filter.favourites_only) items = items.filter((m) => m.favourite);
      if (filter.model?.trim()) {
        const q = filter.model.trim().toLowerCase();
        items = items.filter(
          (m) =>
            (m.model_id ?? "").toLowerCase().includes(q) ||
            (m.file ?? "").toLowerCase().includes(q),
        );
      }
      const pageSize = Math.max(1, Math.min(filter.page_size ?? 100, 100));
      const start = (filter.page ?? 0) * pageSize;
      return items.slice(start, start + pageSize);
    },
    mediaForPrint(printId: string): MediaItem[] {
      for (const printerId of jobs.keys()) snapshotFor(printerId);
      return media.filter((m) => m.print_id === printId);
    },
    mediaForModel(modelId: string): MediaItem[] {
      for (const printerId of jobs.keys()) snapshotFor(printerId);
      return media.filter((m) => m.model_id === modelId);
    },
    mediaPicture(path: string): string {
      const hit = mediaPictures.get(path);
      if (hit) return hit;
      const model = sampleModelByIdOrFile(path);
      return demoModelPicture(model.id, model.defaultColor);
    },
    mediaSnapshot(printer: string): MediaItem {
      const takenAt = new Date(getNow()).toISOString();
      const dataUrl = this.printerCamera(printer);
      const ext = dataUrl.startsWith("data:image/png") ? "png" : "svg";
      const snapYear = new Date(takenAt).getUTCFullYear();
      const path = `media/${printer}/${snapYear}/demo-snapshot-${Date.now()}.${ext}`;
      mediaPictures.set(path, dataUrl);
      const active = jobs.get(printer);
      const item: MediaItem = {
        path,
        kind: "picture",
        role: "snapshot",
        taken_at: takenAt,
        status: "complete",
        companion: printer,
        ...(active ? { file: active.file, print_id: active.printId, model_id: active.modelId } : {}),
      };
      media = [item, ...media];
      return item;
    },
    mediaDelete(path: string): void {
      const idx = media.findIndex((m) => m.path === path);
      const removed = idx >= 0 ? media[idx] : null;
      media = media.filter((m) => m.path !== path);
      const pic = mediaPictures.get(path) ?? null;
      mediaPictures.delete(path);
      if (removed) {
        trashedMedia.unshift({
          id: `demo-media-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
          item: removed,
          picture: pic,
          deleted_at: new Date(getNow()).toISOString(),
        });
      }
    },
    trashList(): TrashListResponse {
      const items: TrashItem[] = [];
      const covers: Record<string, string> = {};
      for (const entry of trashedModels) {
        const m = entry.manifest;
        items.push({
          id: m.id,
          kind: "vault_model",
          title: m.artifact.title,
          from: `Vault · deleted by ${m.deleted_by}`,
          deleted_at: m.deleted_at,
          days_left: null,
          size: m.size,
          thumbnail: entry.thumb ? `model:${m.id}` : null,
          artifact_id: m.artifact.id,
          files_count: m.files_count,
          linked: m.linked,
        });
        if (entry.thumb) covers[`model:${m.id}`] = entry.thumb;
      }
      for (const entry of trashedMedia) {
        items.push({
          id: entry.id,
          kind: entry.item.kind === "timelapse" ? "media_timelapse" : "media_picture",
          title: entry.item.file || entry.item.path?.split("/").pop() || "Picture",
          from: entry.item.path || "Media",
          deleted_at: entry.deleted_at,
          days_left: 30,
          size: entry.item.video_size ?? 120_000,
          thumbnail: entry.picture ? `media:${entry.id}` : null,
        });
        if (entry.picture) covers[`media:${entry.id}`] = entry.picture;
      }
      items.sort((a, b) => b.deleted_at.localeCompare(a.deleted_at));
      return { items, covers };
    },
    trashRestore(item: { kind: TrashItem["kind"]; id: string }): void {
      if (item.kind === "vault_model") {
        const idx = trashedModels.findIndex((t) => t.manifest.id === item.id);
        if (idx < 0) throw new Error("That trashed model isn't there any more.");
        const entry = trashedModels[idx];
        if (artifacts.some((a) => a.id === entry.manifest.artifact.id)) {
          throw new Error("A model with that id is already in the Vault.");
        }
        artifacts.push(entry.manifest.artifact);
        trashedModels.splice(idx, 1);
        return;
      }
      const idx = trashedMedia.findIndex((t) => t.id === item.id);
      if (idx >= 0) {
        const entry = trashedMedia.splice(idx, 1)[0];
        if (entry.item.path && entry.picture) mediaPictures.set(entry.item.path, entry.picture);
        media = [entry.item, ...media];
      }
    },
    trashDelete(item: { kind: TrashItem["kind"]; id: string }): void {
      if (item.kind === "vault_model") {
        trashedModels = trashedModels.filter((t) => t.manifest.id !== item.id);
      } else {
        trashedMedia = trashedMedia.filter((t) => t.id !== item.id);
      }
    },
    trashEmpty(): { removed: number; vault_error?: string | null } {
      const removed = trashedModels.length + trashedMedia.length;
      trashedModels = [];
      trashedMedia = [];
      return { removed };
    },
    vaultStore(): VaultStore {
      return { ...vaultStoreData };
    },
    vaultList(): StoredRecord<Artifact>[] {
      return artifacts.map((a) => ({ path: `artifacts/${a.id}.json`, version: "1", record: a }));
    },
    vaultUpdate(id: string, changes: Record<string, unknown>): StoredRecord<Artifact> {
      const a = artifacts.find((x) => x.id === id);
      if (!a) throw new Error(`No model ${id} in the demo library.`);
      Object.assign(a, changes, { updated_at: new Date(getNow()).toISOString() });
      return { path: `artifacts/${id}.json`, version: "2", record: { ...a } };
    },
    vaultModelTrash(id: string): ModelTrashManifest {
      const idx = artifacts.findIndex((x) => x.id === id);
      if (idx < 0) throw new Error(`No model ${id} in the demo library.`);
      const art = artifacts.splice(idx, 1)[0];
      const linked = Boolean(art.link);
      const size = linked ? 0 : art.files.reduce((s, f) => s + (f.size || 0), 0);
      const manifest: ModelTrashManifest = {
        id: `demo-model-${Date.now()}-${art.id}`,
        artifact: art,
        from_folder: art.folder,
        deleted_at: new Date(getNow()).toISOString(),
        deleted_by: "Demo",
        size,
        files_count: art.files.length,
        linked,
      };
      const model = sampleModelByIdOrFile(art.id);
      const thumb = demoModelPicture(model.id, model.defaultColor);
      trashedModels.unshift({ manifest, thumb });
      return manifest;
    },
    vaultImage(id: string): string | null {
      const model = sampleModelByIdOrFile(id);
      return demoModelPicture(model.id, model.defaultColor);
    },
    vaultSlicedInfo(artifact: string): SlicedFile {
      return this.printerPrintInfo(artifact);
    },
    vaultSampleModels() {
      return DEMO_SAMPLE_MODELS;
    },
    activePrintInfo(printerId: string): DemoActivePrintInfo | null {
      if (printerId === "cedar") return null;
      const active = snapshotFor(printerId);
      if (!active) return null;
      const { job, snap } = active;
      const model = sampleModelByIdOrFile(job.modelId);
      return {
        printerId,
        modelId: job.modelId,
        file: job.file,
        color: job.color,
        state: snap.liveState,
        stage: snap.stage,
        progress: snap.progress,
        layer: snap.layer,
        layers: snap.layers,
        nozzleActual: snap.nozzleActual,
        nozzleTarget: snap.nozzleTarget,
        bedActual: snap.bedActual,
        bedTarget: snap.bedTarget,
        gcode: model.gcode(),
      };
    },
    setFrameCapture(printerId: string, fn: (() => string | null) | null): void {
      if (fn) frameCapturers.set(printerId, fn);
      else frameCapturers.delete(printerId);
    },
    consumeSettled(): boolean {
      if (!settledDirty) return false;
      settledDirty = false;
      return true;
    },
  };
}

export const demoBackend: DemoBackend | null = createDemoBackend();
