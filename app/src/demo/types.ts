import type {
  Artifact,
  Catalog,
  LiveEntry,
  Loaded,
  MediaFilter,
  MediaItem,
  PrinterJob,
  RecordKind,
  SlicedFile,
  SlotMap,
  Status,
  StoredRecord,
  TrendSample,
  VaultStore,
  WatchStatus,
} from "../types";

export interface DemoSampleModel {
  id: string;
  title: string;
  file: string;
  material: string;
  defaultColor: string;
  grams: number;
  layers: number;
  durationSec: number;
  gcode: () => string;
}

export interface DemoActivePrintInfo {
  printerId: string;
  modelId: string;
  file: string;
  color: string;
  state: "idle" | "printing" | "paused" | "complete" | "cancelled" | "offline";
  stage?: string;
  progress: number;
  layer: number;
  layers: number;
  nozzleActual: number;
  nozzleTarget: number;
  bedActual: number;
  bedTarget: number;
  gcode: string;
}

export interface DemoBackend {
  status(): Status;
  renameLibrary(name: string): Status;
  reagents(): Loaded;
  printers(): Catalog;
  listRecords<T>(kind: RecordKind): { records: StoredRecord<T>[]; problems: string[] };
  saveRecord<T extends { id: string }>(kind: RecordKind, record: T, path?: string, version?: string): StoredRecord<T>;
  deleteRecord(path: string): void;
  printersLive(): LiveEntry[];
  printerTrend(id: string): TrendSample[];
  printerJob(id: string, action: "pause" | "resume" | "stop"): boolean;
  printerPrintInfo(path: string): SlicedFile;
  printerPrintStart(args: { id: string; path: string; map: SlotMap[]; name?: string; print_id?: string }): boolean;
  printerCamera(id: string): string;
  printerHistory(id: string, limit?: number): PrinterJob[];
  printerLight(id: string, on: boolean): boolean;
  watchStatus(): WatchStatus;
  mediaList(filter?: MediaFilter): MediaItem[];
  mediaForPrint(printId: string): MediaItem[];
  mediaForModel(modelId: string): MediaItem[];
  mediaPicture(path: string): string;
  mediaSnapshot(printer: string): MediaItem;
  mediaDelete(path: string): void;
  trashList(): import("../types").TrashListResponse;
  trashRestore(item: { kind: import("../types").TrashItem["kind"]; id: string; artifact_id?: string | null; trash_name?: string | null }): void;
  trashDelete(item: { kind: import("../types").TrashItem["kind"]; id: string; artifact_id?: string | null; trash_name?: string | null }): void;
  trashEmpty(): { removed: number; vault_error?: string | null };
  vaultStore(): VaultStore;
  vaultList(): StoredRecord<Artifact>[];
  vaultUpdate(id: string, changes: Record<string, unknown>): StoredRecord<Artifact>;
  vaultModelTrash(id: string): import("../types").ModelTrashManifest;
  vaultImage(id: string, path?: string): string | null;
  vaultSlicedInfo(artifact: string, path: string): SlicedFile;
  vaultSampleModels(): DemoSampleModel[];
  activePrintInfo(printerId: string): DemoActivePrintInfo | null;
  setFrameCapture(printerId: string, fn: (() => string | null) | null): void;
  consumeSettled(): boolean;
}
