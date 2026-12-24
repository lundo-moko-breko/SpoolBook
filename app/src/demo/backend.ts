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
  PrinterJob,
  RecordKind,
  SlicedFile,
  SlotMap,
  SpoolRecord,
  Status,
  StoredRecord,
  TrendSample,
  VaultStore,
  WatchStatus,
} from "../types";
import type { PrintRecord } from "../prints";
import {
  createDemoArtifacts,
  createDemoCatalog,
  createDemoCompanions,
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
} from "./sampleData";
import { DEMO_SAMPLE_MODELS, sampleModelByIdOrFile } from "./sampleGcode";
import { demoModelPicture, demoOfflineCameraPicture } from "./samplePictures";
import type { DemoActivePrintInfo, DemoBackend } from "./types";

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
};

function createDemoBackend(): DemoBackend {
  let libraryName = "SpoolBook Demo";
  const reagentsData: Loaded = createDemoReagents();
  const catalogData: Catalog = createDemoCatalog();
  const vaultStoreData: VaultStore = createDemoVaultStore();
  let artifacts: Artifact[] = createDemoArtifacts();
  let media: MediaItem[] = createDemoMedia();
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
  seedKind("print", createDemoPrints());
  seedKind("notice", createDemoNotices());
  seedKind("maintenance", createDemoMaintenance());
  seedKind("note", createDemoNotes());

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
        const pct = sp.weight_g && sp.remaining_g !== undefined ? Math.max(0, Math.min(100, Math.round((sp.remaining_g / sp.weight_g) * 100))) : undefined;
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
    if (comp.id === "birch") {
      return {
        online: true,
        state: "printing",
        stage: "Printing",
        file: "Ribbed_Herb_Planter_PETG.gcode",
        progress: 0.42,
        layer: 15,
        layers: 36,
        elapsed_s: 50,
        remaining_s: 70,
        used_g: 19.4,
        total_g: 46.2,
        temps: [
          { name: "nozzle", actual: 244.8, target: 245 },
          { name: "bed", actual: 75.0, target: 75 },
          { name: "chamber", actual: 36.4 },
        ],
        slots,
        active_slot: 0,
        camera: true,
        thumbnail: false,
        light: lights.get(comp.id) ?? true,
        model: `${comp.brand} ${comp.model}`,
        firmware: "demo-1.0",
        control: "anycubic",
        fans: [
          { id: "part", name: "Part cooling", pct: 60, settable: true },
          { id: "aux", name: "Aux", pct: 25, settable: true },
        ],
        feeders: [{ unit: "ACE Feeder", id: 0, temp: 42, humidity: 17, can_dry: true }],
      };
    }
    return {
      online: true,
      state: "idle",
      temps: [
        { name: "nozzle", actual: 24.5, target: 0 },
        { name: "bed", actual: 23.2, target: 0 },
      ],
      slots,
      camera: true,
      thumbnail: false,
      light: lights.get(comp.id) ?? true,
      model: `${comp.brand} ${comp.model}`,
      firmware: "demo-1.0",
      control: "bambu",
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
      libraryName = name.trim() || "SpoolBook Demo";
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
      const nowIso = new Date().toISOString();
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
      const now = Date.now();
      const printing = id === "birch";
      const out: TrendSample[] = [];
      for (let i = 0; i < 60; i++) {
        const t = now - (60 - i) * 10_000;
        const heat = Math.min(1, i / 12);
        out.push({
          t,
          temps: printing
            ? {
                nozzle: [24 + (245 - 24) * heat, 245],
                bed: [23 + (75 - 23) * heat, 75],
              }
            : { nozzle: [24.5, 0], bed: [23.2, 0] },
          progress: printing ? Math.min(0.42, (i / 60) * 0.42) : 0,
        });
      }
      return out;
    },
    printerJob(_id: string, _action: "pause" | "resume" | "stop"): boolean {
      return true;
    },
    printerPrintInfo(path: string): SlicedFile {
      const model = sampleModelByIdOrFile(path);
      return {
        name: model.file,
        size: 64_000,
        kind: "gcode",
        plate: 1,
        time_s: model.durationSec,
        total_g: model.grams,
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
    printerPrintStart(_args: { id: string; path: string; map: SlotMap[]; name?: string; print_id?: string }): boolean {
      return true;
    },
    printerCamera(id: string): string {
      const capture = frameCapturers.get(id);
      const frame = capture?.();
      if (frame) return frame;
      if (id === "cedar") return demoOfflineCameraPicture("Cedar");
      if (id === "birch") return demoModelPicture("herb-planter", "#6B9080", "Printing");
      return demoModelPicture("cable-clip", "#2E7D4F", "Ready");
    },
    printerHistory(id: string, limit = 10): PrinterJob[] {
      const prints = [...mem.values()]
        .filter((r) => r.path.startsWith(DIR_OF.print))
        .map((r) => r.record as PrintRecord)
        .filter((p) => p.companion === id)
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
      return media.filter((m) => m.print_id === printId);
    },
    mediaForModel(modelId: string): MediaItem[] {
      return media.filter((m) => m.model_id === modelId);
    },
    mediaPicture(path: string): string {
      const hit = mediaPictures.get(path);
      if (hit) return hit;
      const model = sampleModelByIdOrFile(path);
      return demoModelPicture(model.id, model.defaultColor);
    },
    mediaSnapshot(printer: string): MediaItem {
      const takenAt = new Date().toISOString();
      const path = `media/${printer}/2026/demo-snapshot-${Date.now()}.png`;
      const dataUrl = this.printerCamera(printer);
      mediaPictures.set(path, dataUrl);
      const item: MediaItem = {
        path,
        kind: "picture",
        role: "snapshot",
        taken_at: takenAt,
        status: "complete",
        companion: printer,
      };
      media = [item, ...media];
      return item;
    },
    mediaDelete(path: string): void {
      media = media.filter((m) => m.path !== path);
      mediaPictures.delete(path);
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
      Object.assign(a, changes, { updated_at: new Date().toISOString() });
      return { path: `artifacts/${id}.json`, version: "2", record: { ...a } };
    },
    vaultImage(id: string): string | null {
      const model = sampleModelByIdOrFile(id);
      return demoModelPicture(model.id, model.defaultColor);
    },
    vaultSlicedInfo(artifact: string, _path: string): SlicedFile {
      return this.printerPrintInfo(artifact);
    },
    vaultSampleModels() {
      return DEMO_SAMPLE_MODELS;
    },
    activePrintInfo(printerId: string): DemoActivePrintInfo | null {
      if (printerId === "birch") {
        const model = sampleModelByIdOrFile("herb-planter");
        return {
          printerId: "birch",
          modelId: model.id,
          file: model.file,
          color: "#6B9080",
          state: "printing",
          stage: "Printing",
          progress: 0.42,
          layer: 15,
          layers: model.layers,
          nozzleActual: 244.8,
          nozzleTarget: 245,
          bedActual: 75,
          bedTarget: 75,
          gcode: model.gcode(),
        };
      }
      return null;
    },
    setFrameCapture(printerId: string, fn: (() => string | null) | null): void {
      if (fn) frameCapturers.set(printerId, fn);
      else frameCapturers.delete(printerId);
    },
  };
}

export const demoBackend: DemoBackend | null = createDemoBackend();
