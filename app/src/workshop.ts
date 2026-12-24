import { createContext, useContext } from "react";
import type { LibraryWorkflow } from "./workflow";
import type { PrintRecord } from "./prints";
import type { AlertLog, Catalog, Companion, JournalEntry, LabelRecord, LoreSettings, Maintenance, NoteRecord, Notice, PackRecord, LabelSettings, Loaded, Place, RecordKind, StashSettings, ResolvedReagent, SpoolRecord, StashFilament, Status, StoredRecord, HubRecord, ShoppingItem, Ticket } from "./types";

/** Everything the screens share: the bundled Lore plus your own records. */
export interface Workshop {
  status: Status | null;
  loaded: Loaded | null;
  catalog: Catalog | null;
  companions: StoredRecord<Companion>[];
  stash: StoredRecord<StashFilament>[];
  /** Every individual spool, used up ones included. */
  spools: StoredRecord<SpoolRecord>[];
  /** Your storage places: shelves, dry boxes, dryers... */
  places: StoredRecord<Place>[];
  /** Printed label codes, blank or stuck on something. */
  labels: StoredRecord<LabelRecord>[];
  journal: StoredRecord<JournalEntry>[];
  /** Boxes of several spools under one code. */
  packs: StoredRecord<PackRecord>[];
  /** Notices for your attention, newest first, cleared ones included (spec §6g). */
  notices: StoredRecord<Notice>[];
  /** Permanent alert history (`alert-log/<yyyy>/<id>.json`). */
  alertLogs: StoredRecord<AlertLog>[];
  /** Break/fix and maintenance tickets (`tickets/<id>.json`). */
  tickets: StoredRecord<Ticket>[];
  /** Recommended and custom maintenance schedules (`maintenance/<id>.json`). */
  maintenance: StoredRecord<Maintenance>[];
  /** Print log records (`prints/<yyyy>/<id>.json`). */
  prints: StoredRecord<PrintRecord>[];
  /** Private notes and articles (`notes/<id>.json`). */
  notes: StoredRecord<NoteRecord>[];
  shoppingItems: StoredRecord<ShoppingItem>[];
  /** ISO currency for prices. */
  currency: string;
  /** settings/labels.json, if it's been saved. */
  labelSettings: StoredRecord<LabelSettings> | undefined;
  /** Who shares this library from which computer, if anyone. */
  hubRecord: HubRecord | undefined;
  /** settings/stash.json, if it's been saved. */
  stashSettings: StoredRecord<StashSettings> | undefined;
  /** settings/lore.json, if it's been saved. */
  loreSettings: StoredRecord<LoreSettings> | undefined;
  /** "Just brands and colors": no spool counts, weights or locations. */
  colorsOnly: boolean;
  /** What this library tracks (weighing, labels, drying...), defaults filled in. */
  workflow: LibraryWorkflow;
  reagentById: Map<string, ResolvedReagent>;
  stashById: Map<string, StoredRecord<StashFilament>>;
  reload: () => Promise<void>;
  patchRecord: <T extends { id: string }>(kind: RecordKind, item: StoredRecord<T>) => void;
  go: (page: Page, focus?: string) => void;
}

export type Page = "home" | "monitor" | "my-printers" | "my-filaments" | "scan" | "bulk-add" | "edit-spools" | "settings" | "filaments" | "printers" | "lore" | "library" | "tool" | "labels" | "places" | "presets" | "prints" | "vault" | "media" | "sites" | "notices" | "tickets" | "maintenance" | "notes" | "reports" | "trash" | "shopping";

export const WorkshopContext = createContext<Workshop | null>(null);

export function useWorkshop(): Workshop {
  const ws = useContext(WorkshopContext);
  if (!ws) throw new Error("WorkshopContext missing");
  return ws;
}

/** Common filament colors for quick picking. */
export const COMMON_COLORS: { name: string; hex: string }[] = [
  { name: "Black", hex: "#1b1b1b" },
  { name: "White", hex: "#f4f4f1" },
  { name: "Gray", hex: "#8a8d91" },
  { name: "Silver", hex: "#c4c7cc" },
  { name: "Red", hex: "#c8312b" },
  { name: "Orange", hex: "#ee7d2b" },
  { name: "Yellow", hex: "#f2c531" },
  { name: "Light Green", hex: "#8fd46b" },
  { name: "Green", hex: "#2f9b4b" },
  { name: "Teal", hex: "#1f9a9a" },
  { name: "Light Blue", hex: "#7cc3ef" },
  { name: "Blue", hex: "#2a5fc9" },
  { name: "Purple", hex: "#7a46b8" },
  { name: "Pink", hex: "#ef8fb8" },
  { name: "Brown", hex: "#7a4e2d" },
  { name: "Beige", hex: "#e3d3b0" },
  { name: "Gold", hex: "#c9a43a" },
  { name: "Clear", hex: "#e8f1f4" },
];
