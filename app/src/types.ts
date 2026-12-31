// Mirrors the Rust types in crates/spoolbook-core (model.rs, lore.rs).

export type Layer = "core" | "catalog" | "community" | "guild" | "personal";

export interface NozzleTemp {
  min?: number;
  max?: number;
  recommended?: number;
  first_layer?: number;
}

export interface BedTemp {
  default?: number;
  range?: [number, number];
  textured_pei?: number;
  smooth_pei?: number;
  cool_plate?: number;
  engineering?: number;
  supertack?: number;
}

export interface Confidence {
  level: "draft" | "tested" | "proven" | "verified";
  proved_by: number;
  printers_tested: string[];
}

/** One package of a color: spool size, barcode, measured empty spool weight. */
export interface ColorPackage {
  weight_g?: number;
  diameter?: number;
  gtin?: string;
  spool_weight_g?: number;
  spool_type?: string;
  refill?: boolean;
  source?: string;
}

/**
 * Multicolor filament: `split` has the colors side by side in the strand (dual,
 * tri, coextruded; OpenPrintTag's "coaxial"); `gradient` changes color along
 * its length (rainbow; "longitudinal").
 */
export type ColorPattern = "split" | "gradient";

/** A color a filament line comes in, as the catalogs list it. */
export interface CatalogColor {
  name: string;
  hex?: string;
  /** Several hexes for multicolor filament. */
  hexes?: string[];
  /** How the colors of a multicolor filament sit: split along the strand (dual, tri), or changing along its length. */
  pattern?: ColorPattern;
  /** Other codes the filament is known to report for this color (e.g. over NFC): not extra colors. */
  hex_aliases?: string[];
  hex_source?: "manufacturer" | "community" | "measured" | "user" | "estimated";
  td?: number;
  traits?: string[];
  packages?: ColorPackage[];
  /** Where it's sold, with the store's own codes: `{ store: "microcenter", sku: "532150", item: "662239" }`. */
  retail?: RetailListing[];
  /** Ids of this color in the open databases: ofd, openprinttag, spoolmandb. */
  catalog?: Record<string, string>;
  discontinued?: boolean;
}

export interface Source {
  kind: string;
  name?: string;
  url?: string;
  ref?: string;
  preset?: string;
  file?: string;
  note?: string;
  date?: string;
  variants?: number;
  tuned_for?: string[];
  [k: string]: unknown;
}

/** A color as a store sells it: its SKU there, and the price last seen. */
export interface RetailListing {
  store: string;
  sku: string;
  /** The store's own item id (in its product URL). */
  item?: string;
  /** The maker's part number the store lists. */
  part?: string;
  /** What it cost at that store on the day it was seen, and its regular price when it was on sale then. */
  price?: { now: number; regular?: number; currency: string; seen: string };
}

export interface Reagent {
  id: string;
  schema?: number;
  brand: string;
  name: string;
  family: string;
  material?: string;
  traits?: string[];
  colors?: CatalogColor[];
  diameter?: number;
  density?: number;
  nozzle_temp?: NozzleTemp;
  bed_temp?: BedTemp;
  chamber_temp?: number;
  max_volumetric_speed?: number;
  flow_ratio?: number;
  fan?: { min?: number; max?: number; overhang?: number };
  /** `range` is what the maker recommends; `max_c` is the hottest that doesn't harm the spool. */
  drying?: { temp?: number; hours?: number; range?: [number, number]; hours_range?: [number, number]; max_c?: number };
  /** Target maximum storage relative humidity (%). */
  storage_rh_max?: number;
  /** Days an opened spool is fine in open air before it's worth drying. */
  open_air_days?: number;
  needs_enclosure?: boolean;
  abrasive?: boolean;
  soluble?: boolean;
  support_role?: unknown;
  notes?: string;
  sources?: Source[];
  confidence?: Confidence;
  /** Temperature by print speed, when the maker gives it. */
  speed_temps?: { nozzle: [number, number]; speed: [number, number] }[];
  /** "Shore 62D", "Rockwell R110": as the maker states it. */
  hardness?: string;
  /** Recommended print speed, mm/s. */
  print_speed?: { min?: number; max?: number };
  tensile_mpa?: number;
  elongation_pct?: number;
  /** Diameter tolerance, ± mm. */
  diameter_tolerance?: number;
  /** Carbon or glass fiber content, % by weight. */
  fiber_pct?: number;
  /** "upcoming": a store lists it but it isn't on sale yet. Hidden from pickers until searched for. */
  status?: string;
  /** Set on your own variants: the reagent this one is based on. */
  variant_of?: string;
  [k: string]: unknown;
}

export interface Hit {
  layer: Layer;
  path: string;
  version: string;
}

export interface ResolvedReagent {
  id: string;
  reagent: Reagent;
  hits: Hit[];
  field_layers: Record<string, Layer>;
  /** For a variant: fields taken from its base reagent. */
  inherited?: string[];
}

export interface Issue {
  layer: Layer;
  path: string;
  message: string;
}

export interface Loaded {
  reagents: ResolvedReagent[];
  issues: Issue[];
}

export interface CatalogPrinter {
  id: string;
  brand: string;
  model: string;
  model_id?: string;
  family?: string;
  nozzles?: number[];
  build_volume?: { x: number; y: number; z: number };
  default_plate?: string;
  /** brass, hardened_steel... from the slicer profile. */
  nozzle_type?: string;
  firmware?: string;
  host_type?: string;
  /** Frame type from the slicer profile: i3 (bed slinger), corexy, hbot, delta. */
  structure?: string;
  /** Bed moves in Y (i3-style bedslinger); defaults timelapse style to steady. */
  bedslinger?: boolean;
  /** The slicer profile can set and hold a chamber temperature. */
  chamber_control?: boolean;
  air_filtration?: boolean;
  max_speed?: number;
  max_accel?: number;
  default_filaments?: string[];
  cover?: string;
  control?: string[];
  machine_presets?: string[];
  /** One print can mix materials that need different nozzle temperatures (unset: yes). From Lore's printer traits. */
  mixed_temps?: boolean;
  mixed_temps_why?: string;
}

/** A material that makes a clean support interface for a main material (Lore). */
export interface SupportInterface {
  main: string[];
  interface: string;
  /** Matched against the filament's name, for support filaments with no material of their own. */
  match?: string;
  /** Skips this brand's filaments (their own products have their own entries). */
  not_brand?: string;
  kind?: string;
  /** Prints at the main material's temperature. */
  same_temp?: boolean;
  /** When it may not work ("test it first"). */
  conditional?: string;
  /** The maker's nozzle range, °C. */
  nozzle?: [number, number];
  /** The maker's handling notes (drying, speed, plate). */
  tips?: string;
  level?: string;
  source?: string;
}

/** A filament a unit can't feed: every field given must match. */
export interface FeederRule {
  what: string;
  material?: string;
  name?: string;
  brand?: string;
  not_brand?: string;
  not_name?: string;
  why?: string;
  /** "warn": the unit takes it, but its maker doesn't recommend it. Unset: it can't feed it. */
  level?: "warn";
}
/** What one kind of multi-material unit can't feed (Lore). */
export interface FeederLimits {
  id: string;
  name: string;
  /** Pattern on the feed's name ("Bambu AMS Lite"). */
  match: string;
  not_supported: FeederRule[];
  dry_first?: string[];
  /** Name pattern for fills it takes but that wear its path (fiber-filled). */
  wear?: string;
  level?: string;
  sources?: string[];
  note?: string;
}

export type StorageUnitKind =
  | "feed_unit"
  | "dryer"
  | "inline_dryer"
  | "drying_cabinet"
  | "dry_box"
  | "feeder_box"
  | "dehumidifier_cabinet"
  | "storage_rack"
  | "vacuum_bag"
  | "add_on";

export type SpoolKind = "plastic" | "cardboard" | "metal" | "other";

export type ExhaustType = "auto_vent" | "manual" | "passive" | "none";

/** A cataloged feed unit, dryer, dry box, cabinet, rack or add-on (Lore). */
export interface StorageUnit {
  id: string;
  maker?: string;
  model?: string;
  /** Optional display name (personal overrides); falls back to `maker` + `model`. */
  name?: string;
  aliases?: string[];
  /** Canonical lore field (`feed_unit`, `dryer`, `feeder_box`, `dehumidifier_cabinet`, `storage_rack`, `vacuum_bag`, `add_on`). */
  type?: StorageUnitKind | string;
  /** Alias for `type` in personal overrides. */
  kind?: StorageUnitKind | string;
  slots?: number;
  /** Subset of 1-based slot numbers that have active heating (e.g. AMS 3H: [1, 2]; AMS 3P add-on: [2, 4]). */
  heated_slots?: number[];
  powered?: boolean;
  can_dry?: boolean;
  max_dry_c?: number;
  dry_temps_c?: number[] | { min?: number; max?: number };
  dries_while_printing?: boolean;
  power_w?: number;
  exhaust?: ExhaustType;
  storage?: Storage;
  feed_ports?: "ptfe" | "spigot" | "none" | string;
  feed_port?: "ptfe" | "none";
  rfid?: boolean;
  chainable?: number;
  bypass_outlet?: boolean;
  neutral_storage?: boolean;
  max_spool_kg?: number;
  max_spool_mm?: { dia: number; width: number };
  refuses_spool_kinds?: SpoolKind[];
  zones?: { id: string; name: string; slots: number[] }[];
  printers?: string[];
  works_with?: string[];
  upgrades?: string;
  successor?: string;
  feeder_limits_id?: string;
  status?: string;
  note?: string;
  notes?: string;
  sources?: string[];
  [k: string]: unknown;
}

export interface Catalog {
  schema: number;
  source: { name: string; url: string; ref: string; commit?: string };
  printers: CatalogPrinter[];
  support_interfaces?: SupportInterface[];
  feeder_limits?: FeederLimits[];
  storage_units?: StorageUnit[];
}

export interface Status {
  /** `cloud`: the cloud drive its folder is in, such as "iCloud Drive". */
  library: { path: string; name: string; id: string; cloud?: string } | null;
  library_error: string | null;
  lore_dir: string;
  device_id: string;
}

/** Read-only check of a candidate library folder before opening or creating it. */
export interface LibraryLook {
  readable: boolean;
  empty: boolean;
  library: { id: string; name: string } | null;
  /** The cloud drive the folder is in, such as "iCloud Drive" or "OneDrive". */
  cloud?: string;
  /** The library that was here was moved away: where to, and when. */
  moved?: { to: string; at: string };
}

/** What moving the library would be, before anything is written. */
export interface LibraryMoveCheck {
  from: string;
  to: string;
  from_cloud?: string;
  to_cloud?: string;
  files: number;
  bytes: number;
  /** Free space in the new place, when the system tells. */
  free?: number;
  /** The Vault's folder when it isn't in the library: it stays where it is. */
  vault_elsewhere?: string;
  /** Why it can't be moved there now, in words. Moving is refused while this is set. */
  problem?: string;
}

export interface LibraryMoveStatus {
  /** It can only be stopped while `copying`. */
  state: "none" | "copying" | "switching" | "finishing" | "done" | "failed" | "stopped";
  files: number;
  files_total: number;
  bytes: number;
  bytes_total: number;
  /** The old folder, which stays as a backup. */
  from: string;
  to: string;
  error?: string;
  /** Done, but there's something to know or do. */
  notes?: string[];
}

export type RecordKind = "reagent" | "companion" | "stash_filament" | "spool" | "place" | "setting" | "label" | "journal" | "preset" | "attunement" | "pack" | "print" | "artifact" | "watcher" | "notice" | "alert_log" | "ticket" | "maintenance" | "note" | "shopping_item";

/** How you keep track of filament: every spool, or just which brands and colors you have. */
export type Inventory = "spools" | "colors";

/** What a label is stuck on. A printer slot names its feed and slot. */
export interface LabelTarget {
  kind: "spool" | "place" | "slot" | "companion" | "item";
  id: string;
  feed?: string;
  slot?: number;
}

/** `labels/<code>.json`: a printed label's code and what it's stuck on (none = blank). */
export interface LabelRecord {
  /** 6 characters, stored lowercase, shown uppercase. */
  id: string;
  target?: LabelTarget;
  created?: string;
  /** Each time it was printed: when, with which address in the QR, on which layout. */
  printed?: { at: string; address: string; layout: string; variant_of?: string; sheet?: string; text?: string; profile?: string }[];
  /** Someone else's codes that mean this label, e.g. the serial on a filament box's sticker. */
  aliases?: string[];
  /** Where it was stuck before, newest last. */
  was?: { target: LabelTarget; until: string }[];
  [k: string]: unknown;
}

/** `settings/labels.json`. */
/** Who shares the library (settings/hub.json), written by the computer that hosts the Hub. */
export interface HubRecord {
  id: "hub";
  host_device: string;
  host_name: string;
  running: boolean;
  urls: string[];
  devices: { name: string; paired_at: string }[];
  updated_at: string;
}

export interface LabelSettings {
  id: "labels";
  /** Host name printed in label links, e.g. "spoolbook.home.arpa". */
  address?: string;
  layout?: string;
  /** Per-layout fine tuning from a test page, mm. */
  nudge?: Record<string, { dx: number; dy: number; dpx: number; dpy: number }>;
  /** Your label sheets: which codes were made together, and the ways you print them. */
  sheets?: LabelSheet[];
  /** Your own label templates (see labelTemplates.ts), and the one new sheets use. */
  templates?: unknown[];
  default_template?: string;
  /** Default template per kind of thing a label is on, per shape: { printer: { round: "…", rect: "…" } }. */
  kind_defaults?: Partial<Record<"spool" | "place" | "slot" | "companion" | "item" | "blank", { round?: string; rect?: string }>>;
  /** Your own label stocks (page size, grid, margins), see labels.ts Layout. */
  stocks?: unknown[];
  /** Paper printers' own corrections (labels.ts PaperPrinter), shared by every computer. */
  paper_printers?: unknown[];
  [k: string]: unknown;
}

/** A set of label codes made together, like one sheet of stickers. */
export interface LabelSheet {
  id: string;
  name?: string;
  created: string;
  codes: string[];
  /** Ways to print these codes: on which stock, starting at which label. */
  variants: LabelVariant[];
  /** Deleted from the list (kept so older print history doesn't bring it back). */
  hidden?: boolean;
  /** Made from codes you already had (a reprint): deleting it never deletes codes. */
  reprint?: boolean;
}

export interface LabelVariant {
  id: string;
  layout: string;
  /** Labels to skip on the first page (a part-used sheet). */
  skip: number;
  /** Template to print with; else the library's default. */
  template?: string;
  /** When it was printed, UTC, newest last. */
  printed?: string[];
  /** The paper printer profile it last printed with (labels.ts PaperPrinter), reused for reprints. */
  profile?: string;
}

/** `settings/stash.json`: library-wide, so every computer agrees. */
export interface StashSettings {
  id: "stash";
  inventory?: Inventory;
  /** ISO 4217 code for prices, e.g. "USD". */
  currency?: string;
  /** Ask for a weight when a spool is opened, stored and used up. */
  weigh_steps?: boolean;
  /** Smart Scan: a spool at or under this share of a full one counts as low (default 15). */
  low_pct?: number;
  /** Workflow preferences: what this library tracks (see workflow.ts). */
  workflow?: Partial<import("./workflow").LibraryWorkflow>;
  /** When a print that ended goes back to Idle (finishedRule.pure.ts). */
  finished?: Partial<FinishedRule>;
  /** Set to true when the user clicks "Not now" on the gentle level move-up suggestion. */
  level_nudge_dismissed?: boolean;
  [k: string]: unknown;
}

/** `settings/lore.json`: library-wide Lore settings. */
export interface LoreSettings {
  id: "lore";
  /** Months to keep alert history (1, 3, 6, 12 = default, 24, 0 = keep forever). */
  alert_history_months?: number;
  [k: string]: unknown;
}

export type WeighStep = "added" | "opened" | "stored" | "check" | "used_up";

/** One reading from a scale: spool on the scale, empty spool, filament. */
export interface Weighing {
  at: string;
  step: WeighStep;
  gross_g: number;
  tare_g?: number;
  net_g?: number;
  /** "manual", or the scale's id. */
  source: string;
  /** When it was corrected later: what the scale reading was typed as before. */
  was_gross_g?: number;
}

export type JournalIssue = "tangle" | "brittle" | "wet" | "clog" | "adhesion" | "stringing" | "warping" | "diameter" | "color" | "spool" | "feed" | "other";

/** A note or issue, `journal/<id>.json`: about a filament, spool, printer or feed. */
export interface JournalEntry {
  id: string;
  at: string;
  text?: string;
  issue?: JournalIssue;
  /** 1 minor, 2 a failed print, 3 ruined or unusable. */
  severity?: 1 | 2 | 3;
  links: { reagent?: string; color?: string; spool?: string; companion?: string; feed?: string };
  [k: string]: unknown;
}

export interface StoredRecord<T> {
  path: string;
  version: string;
  record: T;
}

/** One of your printers. */
export type CompanionStatus = "on_order" | "active" | "retired";

export interface Companion {
  id: string;
  schema?: number;
  nickname: string;
  /** The place it sits in (a room, a bench). */
  in?: string;
  catalog_id?: string;
  brand: string;
  model: string;
  nozzles?: string[];
  plates?: string[];
  unit?: string;
  /** Filament slots: 1 without a multi-material unit, 4 per AMS/ACE/CFS. */
  slots?: number;
  /** How its filament feed keeps moisture out. Unset = the usual for its unit. */
  feed_storage?: Storage;
  /** Every way filament reaches the head. Unset = one feed made from `unit`. */
  feeds?: Feed[];
  /** Nozzles that print independently (an H2D has 2). Unset = 1. */
  heads?: number;
  /** One nozzle with a channel per filament that meet only in the tip (SPARKX i8 QuarTeks: 4). Unset = known from the model. */
  nozzle_channels?: number;
  /**
   * How the heads work: one head; one head with two nozzles (H2D, `heads` = 2); independent heads (IDEX, several heads on one rail);
   * INDX = one smart head that docks thin induction-heated nozzle tools, each with its own
   * filament (Bondtech, e.g. on a Prusa Core One; `heads` = tool count);
   * nozzle changer = nozzles without filament swapped onto the heads;
   * a tool changer (U1, MX Pro); one nozzle with a channel per filament; or heads
   * with a nozzle changer. Unset = one head, or independent heads when `heads` > 1.
   */
  head_kind?: HeadKind;
  /** open, enclosed (passive heat) or heated (active chamber heater), stock or add-on. */
  enclosure?: Enclosure;
  /** Of the feeds sharing the external spool input through a Y, the one feeding now (feed id). */
  ext_feed?: string;
  /** Manual feeds switched in right now, by feed id. */
  manual_in_use?: string[];
  /** Nozzles and build plates you own for this printer, with how many. */
  gear?: GearItem[];
  /** What's on it now: a nozzle (gear id) per print head, and the plate. Later filled in from the printer where it reports them. */
  installed?: { nozzles?: (string | null)[]; plate?: string | null };
  /** Where it is on the network, once linked to a find: kept up to date when DHCP moves it. */
  network?: PrinterNetwork;
  /** Slicers for this printer: the one you use, and the ones that can't print to it (unset: every slicer found can). */
  slicers?: { preferred?: string; off?: string[]; /** Per slicer: the name of the printer preset made in that slicer (with its connection) projects should open with. "" = the slicer's own. */ connection?: Record<string, string> };
  /** How SpoolBook reads its live status (Printer monitor). Unset: it doesn't. */
  scrying?: ScryingRoute;
  /** Printer lifecycle status. Unset = active. */
  status?: "on_order" | "active" | "retired";
  /** What SpoolBook does when a slicer sends with Print (default "ask": open Start print sheet; "auto": start right away when everything matches). */
  slicer_print_mode?: "ask" | "auto";
  /** Starred: shown first where you pick a printer. */
  favorite?: boolean;
  notes?: string;
  [k: string]: unknown;
}

export interface GearItem {
  id: string;
  kind: "nozzle" | "plate";
  /** Nozzle diameter in mm. */
  size?: number;
  /** Nozzle: brass, hardened_steel, stainless_steel, tungsten_carbide, ruby. Plate: its surface, e.g. Textured PEI. */
  type?: string;
  /** Nozzle: a high-flow one (longer melt zone). */
  high_flow?: boolean;
  /** Your own name for it, e.g. "Bambu 0.4 hardened (spare)". */
  name?: string;
  count: number;
  notes?: string;
}

/** Minimum stock target for a filament or one of its colors (B13 L6). */
export interface KeepStocked {
  min_spools?: number;
  min_g?: number;
}

export interface OwnedColor {
  name: string;
  hex?: string;
  /** Multicolor: every color in the strand, the first one also in `hex`. */
  hexes?: string[];
  pattern?: ColorPattern;
  /** Older spools without their own Spool record. New saves write 0. */
  spools: number;
  /** Product barcodes you taught SpoolBook for this color (ones the catalog doesn't know). */
  gtins?: string[];
  /** Optional per-color minimum stock target (overrides filament-wide target for this color). */
  keep_stocked?: KeepStocked;
  [k: string]: unknown;
}

/** A filament you own: which reagent, in which colors. */
export interface StashFilament {
  id: string;
  schema?: number;
  reagent_id: string;
  colors: OwnedColor[];
  notes?: string;
  /** What a spool usually costs you, in the library's currency. */
  price?: number;
  /** Would you buy it again? */
  buy_again?: "yes" | "maybe" | "no";
  /** Optional filament-wide minimum stock target. */
  keep_stocked?: KeepStocked;
  [k: string]: unknown;
}

/** One kind of roll in a pack, and how many of it. */
export interface PackItem {
  reagent_id: string;
  color: string;
  hex?: string;
  hexes?: string[];
  pattern?: ColorPattern;
  count: number;
  /** Filament on one roll, grams. */
  weight_g?: number;
  /** The roll's own barcode or product code, when it's also sold alone. */
  gtin?: string;
}

/**
 * A box of several spools sold under one code (stash/packs/<id>.json):
 * scanning the box adds one spool for each roll inside.
 */
export interface PackRecord {
  id: string;
  schema?: number;
  /** e.g. "Inland PLA Basic CMYK 4-pack". */
  name: string;
  /** The box's barcodes and product codes. */
  codes: string[];
  items: PackItem[];
  /** What the whole pack usually costs, in the library's currency. */
  price?: number;
  notes?: string;
  [k: string]: unknown;
}

/** One physical spool, in stash/spools/<id>.json. No location = in the Stash. */
export interface SpoolRecord {
  id: string;
  schema?: number;
  reagent_id: string;
  color: string;
  hex?: string;
  /** Filament on a full spool, grams. */
  weight_g?: number;
  /** The empty spool, grams. */
  spool_weight_g?: number;
  /** Filament left, grams. Unset = not weighed. */
  remaining_g?: number;
  gtin?: string;
  added?: string;
  opened?: string;
  emptied?: string;
  /** Last time it was dried (the day). */
  dried?: string;
  /** The moment it was last dried, UTC. */
  dried_at?: string;
  /** When it last moved, to count time in open air. */
  moved?: string;
  /** Loaded in a printer slot, or kept in one of your places. Unset = on the shelf. */
  /** Where it is. Loaded from a docked box: `box` is that box, and unloading puts it back in. */
  location?: { companion?: string; feed?: string; slot?: number; place?: string; box?: string };
  /** Physical spool body material (some feed units refuse cardboard spools). */
  spool_kind?: SpoolKind;
  /** Outer spool diameter (mm), when measured or known. */
  spool_dia_mm?: number;
  /** Spool width (mm), when measured or known. */
  spool_width_mm?: number;
  /** Move history, newest last (capped at 50). */
  moves?: MoveRecord[];
  notes?: string;
  /** What you paid, in the library's currency. */
  price?: number;
  /** The pack it came in (stash/packs/<id>.json), if it came in one. */
  pack?: string;
  /** NFC tags written for this spool, newest last; one without `removed` is on it now. */
  runes?: SpoolRune[];
  store?: string;
  /** When you bought it (YYYY-MM-DD). */
  purchased?: string;
  lot?: string;
  weighings?: Weighing[];
  [k: string]: unknown;
}

/** An NFC tag on a spool: which chip, what was written, when. */
export interface SpoolRune {
  uid: string;
  /** "openspool" | "ace" */
  format: string;
  /** "NTAG215", or the chip family when the model isn't known. */
  chip?: string;
  /** When it was last written (UTC). */
  written: string;
  /** When it was taken off or lost (UTC). */
  removed?: string;
}

/** One recorded move for a container, spool, or powered feed unit. */
export interface MoveRecord {
  at: string;
  from?: string;
  to: string;
  by?: string;
}

/** Identity and move history of a powered feed unit (AMS, ACE, CFS...). */
export interface FeedUnit {
  id: string;
  model?: string;
  serial?: string;
  added_at?: string;
  catalog_id?: string;
  moves?: MoveRecord[];
}

/** open air, enclosed without desiccant, enclosed with desiccant, actively dried. */
export type Storage = "open" | "enclosed" | "desiccant" | "drying";

export type PlaceKind = "site" | "room" | "shelf" | "dry_box" | "feeder_box" | "humidity_bin" | "dryer" | "vacuum_bag" | "cabinet" | "other";

/** A place where you keep spools, in stash/places/<id>.json. */
export interface Place {
  id: string;
  schema?: number;
  name: string;
  kind: PlaceKind | string;
  /** How many spools fit. Unset = no limit. */
  slots?: number;
  /** How well it keeps moisture out. Unset = the usual for its kind. */
  storage?: Storage;
  /** Target humidity, %. */
  humidity_pct?: number;
  /** The place it sits in (a room, a shelf...). Unset = top level. */
  in?: string;
  /** A box docked to a printer slot, feeding it (its spool shows as loaded there). */
  docked?: { companion: string; feed?: string; slot?: number };
  /** How filament exits a docked container: "ptfe" stays sealed, "none" counts as open while docked. */
  feed_port?: "ptfe" | "none";
  /** Dries what's in it on demand, like a humidity bin with a heater (dryers always do). */
  can_dry?: boolean;
  /** Drying temperatures supported by this dryer/container (°C), or max temperature. */
  dry_temps_c?: number[];
  max_dry_c?: number;
  /** Subset of 1-based slot numbers with active heating. */
  heated_slots?: number[];
  /** Maximum spool dimensions accepted (mm). */
  max_spool_mm?: { dia: number; width: number };
  /** Optional catalog id from storage-units.json. */
  catalog_id?: string;
  /** Move history, newest last (capped at 50). */
  moves?: MoveRecord[];
  desiccant?: Desiccant;
  /**
   * A site: the library's default site. Anything else: the default shelf for
   * its site or room, where new spools go when you don't say.
   */
  default?: boolean;
  /** A site's street address, optional. */
  address?: string;
  /** A temperature/humidity sensor read for this location (Homebridge, Familiar, or Bluetooth). */
  sensor?: { source: "homebridge" | "familiar" | "ble"; id: string; name: string; maker?: string; model?: string };
  notes?: string;
  [k: string]: unknown;
}

export type Enclosure = "open" | "enclosed" | "heated";

export type HeadKind = "single" | "dual" | "independent" | "toolchanger" | "indx" | "channels" | "changer";

export type FeedKind = "unit" | "holder" | "port" | "direct" | "other";

/** One filament feed on a printer: an AMS, the spool holder, a side port... */
export interface Feed {
  /** Stable id spools refer to. Older printers' first feed is "main". */
  id: string;
  name: string;
  kind: FeedKind | string;
  slots: number;
  storage?: Storage;
  /** Switched over by hand; while in use, the automatic feeds on its nozzle pause. */
  manual?: boolean;
  /** Which nozzle it feeds, from 1, on printers with more than one. */
  head?: number;
  /**
   * A box that feeds several nozzles: the nozzle for each slot, in slot order
   * ([1, 2] = 1 to 1; [1, 1, 1, 1] = a 4-to-1 hub). Unset = every slot goes to `head`.
   */
  slot_heads?: number[];
  /** Where the unit sits, if not on the printer (an AMS on the shelf above). It still feeds this printer. */
  in?: string;
  /**
   * Goes into the printer's one external spool input (a Bambu printer's "External spool"),
   * maybe with others through a Y splitter. Unset on every feed = the spool holder does.
   */
  ext_port?: boolean;
  /** Dries what's in it (ACE 2 Pro, AMS 2 Pro). Unset = the usual for that unit. */
  can_dry?: boolean;
  /** Drying temperatures supported by this feed unit (°C), or max temperature. */
  dry_temps_c?: number[];
  max_dry_c?: number;
  /** Subset of 1-based slot numbers with active heating. */
  heated_slots?: number[];
  /** Max spool weight supported (kg), e.g. 1 for InfiMech MX Pro feeder. */
  max_spool_kg?: number;
  /** Maximum spool dimensions accepted (mm). */
  max_spool_mm?: { dia: number; width: number };
  /** Spool body kinds this feed unit refuses (e.g. ["cardboard"] for QIDI Box). */
  refuses_spool_kinds?: SpoolKind[];
  /** Persistent identity of a powered feed unit so it can move between printers. */
  unit?: FeedUnit;
  desiccant?: Desiccant;
  [k: string]: unknown;
}

/** Desiccant in a place or feed, and when it was last changed. */
export interface Desiccant {
  /** false = this one has none (for kinds that usually do). */
  has?: boolean;
  /** Last fresh or recharged, UTC. */
  changed?: string;
  /** How often to change it. Unset = 30 days. */
  every_days?: number;
  /** Humidity readings, newest last (kept short). */
  readings?: { at: string; pct: number }[];
}

/** The Hub on this computer (spec §6e). */
export interface HubStatus {
  enabled: boolean;
  running: boolean;
  info: { port: number; host: string; urls: string[] } | null;
  devices: { id: string; name: string; paired_at: string; last_seen?: string; kind?: string }[];
  error: string | null;
  /** What a starting Hub waits on ("keychain"). */
  stage?: string | null;
  /** Extra hostnames or IPs this Hub also answers on (desktop-only, never synced). */
  other_addresses?: string[];
}

/** What is in the person's own certificate. */
export interface HubCertInfo {
  /** Host names; one can start with `*.`. */
  names: string[];
  /** Names the Hub uses itself. Paired devices use them, so they keep the Hub's own certificate. */
  kept_by_hub: string[];
  issuer: string;
  /** Unix seconds. */
  until: number;
  expired: boolean;
}

/** The person's own certificate for the Hub. */
export interface HubCert {
  /** One was set, even if it can't be used right now (`error`). */
  set: boolean;
  /** Left out while the Hub is off or the certificate can't be used. */
  cert?: HubCertInfo;
  /** Addresses that use it now; `*.` stands for a name the person picks. */
  addresses: string[];
  /** The files it follows; left out when SpoolBook keeps a copy. */
  follows?: { cert: string; key: string };
  /** Why it isn't used, or why a renewed one wasn't taken (then `cert` is still the older one). */
  error?: string;
}

/** The Hub running without a window on this computer (Hub Settings › Overview, desktop only). */
export interface BackgroundHub {
  /** False where it can't be set up; `why_not` says why, in words for people. */
  supported: boolean;
  why_not?: string;
  /** Set up to start when this person signs in to the computer. */
  installed: boolean;
  running: boolean;
  /** Running, but the system is asking for permission to read SpoolBook's saved keys. */
  waiting?: "keychain";
  /** The version that is running, and whether a restart is needed because the app is newer. */
  version?: string;
  needs_restart?: boolean;
  /** Why it isn't running although it is set up. */
  error?: string;
  /** The file with its messages. */
  log?: string;
}

/** A temperature/humidity sensor, as Homebridge lists it now. */
export interface SensorNow {
  id: string;
  name: string;
  maker?: string;
  model?: string;
  temperature_c?: number;
  humidity_pct?: number;
  battery_low?: boolean;
}

/** One saved reading: UTC time, sensor id, °C, % RH. */
export interface SensorReading {
  t: string;
  id: string;
  c?: number;
  rh?: number;
}

/** A slicer on this computer (Device Settings › Slicers). */
export interface SlicerInfo {
  id: string;
  name: string;
  family: "orca" | "prusa" | "cura" | string;
  path: string | null;
  custom: boolean;
  missing: boolean;
  version: string | null;
  presets: string | null;
  /** Opt-in: watch this slicer's presets, and cast SpoolBook's into it. */
  watch?: boolean;
  cast?: boolean;
}

export type PresetKind = "filament" | "process" | "machine";

/** One setting that differs between two presets. Values are in the slicer's own form (strings, or lists of strings). */
export interface PresetChange {
  key: string;
  before?: unknown;
  after?: unknown;
}

/** A slicer preset kept in the library as a spec (presets/<kind>/<id>.json). */
export interface PresetSpec {
  id: string;
  kind: PresetKind;
  name: string;
  /** The slicer preset it builds on (Orca's inherits). */
  base?: string | null;
  values: Record<string, unknown>;
  source?: { slicer: string; account_key: string; file: string; hash: string; updated?: number | null } | null;
  /** A tuned preset for one of your filaments on one printer (values = your own changes). */
  reagent_id?: string;
  slicer?: string;
  printer?: string;
  /** "" for the main one, else e.g. "Fast". */
  variant?: string;
  /** The tuning style it starts from (High quality, Fast...). */
  style?: string;
  /** A variant that stands alone instead of building on the main preset's changes. */
  detached?: boolean;
  /** The one used for this filament on this printer when a project is converted. */
  default?: boolean;
  history?: { at: string; slicer?: string; note: string; changes?: PresetChange[] }[];
  notes?: string;
}

export interface SlicerAccount {
  folder: string;
  key: string;
  signed_in: boolean;
  presets: number;
  newest: number | null;
}

export interface FoundPreset {
  account: string;
  account_key: string;
  kind: PresetKind;
  name: string;
  file: string;
  inherits: string | null;
  updated: number | null;
  hash: string;
  values: Record<string, unknown>;
  status: "new" | "imported" | "changed" | "ours" | "edited";
  spec_path: string | null;
  changes: PresetChange[];
}

export interface SlicerPresets {
  slicer: string;
  name: string;
  running: boolean;
  accounts: SlicerAccount[];
  found: FoundPreset[];
  skipped: number;
  error: string | null;
}

/** One of a slicer's built-in presets. */
export interface StandardPreset {
  kind: PresetKind;
  name: string;
  vendor: string;
  layer_height: number | null;
  nozzle: number | null;
  printers: string[];
  filament_type: string | null;
  filament_vendor: string | null;
  quality: string | null;
}

export interface SlicerStandards {
  slicer: string;
  name: string;
  printers: string[];
  presets: StandardPreset[];
}

/** Standards you've paired across printers by hand (settings/preset-pairs.json). */
export interface PresetPairs {
  id: "preset-pairs";
  pairs: { kind: PresetKind; from: { slicer: string; name: string }; to: { slicer: string; printer: string; name: string } }[];
}

/** What SpoolBook knows about a filament, for its slicer preset. */
export interface FilamentFacts {
  brand: string;
  name: string;
  material: string;
  diameter?: number | null;
  density?: number | null;
  nozzle?: number | null;
  nozzle_first_layer?: number | null;
  nozzle_min?: number | null;
  nozzle_max?: number | null;
  bed_textured?: number | null;
  bed_smooth?: number | null;
  bed_cool?: number | null;
  bed_engineering?: number | null;
  bed_supertack?: number | null;
  bed?: number | null;
  max_volumetric_speed?: number | null;
  flow_ratio?: number | null;
  fan_min?: number | null;
  fan_max?: number | null;
  cost_per_kg?: number | null;
  color?: string | null;
  /** The printing values are only a copy of a slicer's bundled preset (Lore core). */
  from_slicer?: boolean;
}

/** One filament going into a preset: its facts, and your saved choices for it on this printer. */
export interface FilamentIn {
  reagent_id: string;
  facts: FilamentFacts;
  base?: string | null;
  overrides?: Record<string, unknown>;
  variant?: string;
  /** The tuning style it starts from; "" or "balanced" for none. */
  style?: string;
  /** For a variant that follows the main preset: the main one's changes, under its own. */
  inherited?: Record<string, unknown>;
  /** Calibrated values (Attunement) for this printer, filament and nozzle. */
  attuned?: import("./attune").Attuned;
  /** Cast with the filament's color (off: one preset serves every color of the line). */
  keep_color?: boolean;
}

export type ValueSource = "material" | "brand" | "library" | "style" | "attuned" | "main" | "yours";

export interface FilamentPresetRow {
  reagent_id: string;
  variant: string;
  style: string;
  donor: { slicer: string; slicer_name: string; preset: string } | null;
  values: Record<string, unknown>;
  sources: Record<string, ValueSource>;
  name: string;
  file: string;
  base: string | null;
  how: "brand" | "generic" | "type" | "related" | "material" | "picked" | "none";
  state: "new" | "current" | "outdated" | "edited" | "foreign" | "none";
  unknown_keys: string[];
  /** When edited: each setting where the slicer's copy (before) differs from SpoolBook's (after). */
  slicer_changes?: SlicerChange[];
}

export interface SlicerChange {
  key: string;
  before: unknown;
  after: unknown;
}

export interface FilamentPresetDetail {
  row: FilamentPresetRow;
  base_values: Record<string, unknown>;
}

/** settings/presets.json: which of your filaments get presets, and bases picked by hand. */
/** A process recipe in the library (settings/recipes.json). */
export interface Recipe {
  id: string;
  name: string;
  group: string;
  about?: string;
  /** Orca-family process settings, as text. "*0.7" scales the printer's own value. */
  values: Record<string, string>;
  /** Per printer (companion id): settings over the recipe's own on that printer. */
  tuned?: Record<string, Record<string, string>>;
  /** The plug-in it came with. */
  from?: string;
  /** Made by you (not one of SpoolBook's starters). */
  mine?: boolean;
  /** Kept in every slicer: "Cast to all slicers" casts it to each of your printers. */
  cast?: boolean;
  /** A filament can adjust an enchantment: settings over its own, by material ("PETG"). */
  materials?: Record<string, Record<string, string>>;
  /** Per slicer (slicer id, e.g. "bambu-studio"): overrides over the enchantment's own values; `null` removes a key. */
  slicers?: Record<string, Record<string, string | null>>;
}

/** An enchantment: a goal plus a few process settings (the Recipe record, by its spell name). */
export type Enchantment = Recipe;

/**
 * A recipe from the Enchantments lab: a base (the slicers' own process at a
 * layer height) plus enchantments in order, named. SpoolBook builds a version
 * for each printer and slicer.
 */
export interface RecipeCombo {
  id: string;
  name: string;
  /** Base layer height in mm; none: each printer's default process. */
  layer?: number;
  /** Enchantment ids, in order: a later one wins where two set the same setting. */
  enchantments: string[];
  /** Main material it's made for ("PETG"): enchantments use their adjustments for it. */
  material?: string;
  about?: string;
  cast?: boolean;
}

export interface RecipeSettings {
  id: "recipes";
  /** Your recipes, and starters you changed (by the same id). */
  recipes?: Recipe[];
  /** Starters you hid. */
  hidden?: string[];
  /** Your recipes from the Enchantments lab. */
  combos?: RecipeCombo[];
  [k: string]: unknown;
}

export interface RecipeIn {
  id: string;
  name: string;
  values: Record<string, string>;
  /** Built on the printer's own process at this layer height. */
  layer?: number;
  /** The exact preset name instead of "SB · <name> @<printer>" (Print setup's process). */
  full_name?: string;
  /** The process to build on instead of the printer's default. */
  base?: string;
  /** Print setup with an existing project: its own settings go on the base first. */
  from_file?: { path: string; keep?: KeepSettings; remap: number[]; picks?: ComparePicks };
}

export interface RecipePresetRow {
  id: string;
  name: string;
  file: string;
  base: string | null;
  state: FilamentPresetRow["state"];
  unknown_keys: string[];
  left_out: string[];
  values: Record<string, unknown>;
  slicer_changes?: SlicerChange[];
}

export interface PresetSettings {
  id: "presets";
  /** in_stock (default): filaments with a spool not used up; loaded: in a printer now; picked: the ones ticked. */
  cast_scope?: "in_stock" | "loaded" | "picked";
  picked?: string[];
  /** Base presets picked by hand, by "slicer|printer|reagent id". */
  bases?: Record<string, string>;
}

export interface CastPlan {
  kind: PresetKind;
  name: string;
  file: string;
  account: string;
  base: string | null;
  base_found: boolean;
  exists: boolean;
  unknown_keys: string[];
  unknown_printers: string[];
  foreign: boolean;
  running: boolean;
  slicer_name: string;
  suggested_base: string | null;
}

/** What a Familiar (a helper near the printers) last reported through the Hub. */
export interface FamiliarReport {
  id: string;
  name: string;
  /** When it last reported (UTC). */
  t: string;
  version?: string;
  os?: string;
  modules: string[];
  sensors: SensorNow[];
  notes: string[];
}

export interface HomebridgeStatus {
  settings: { url: string; enabled: boolean; every_min: number; has_login: boolean } | null;
  /** Whether this computer's keychain has the login. */
  login_here: boolean;
}

/** What SpoolBook knows about a printer's place on the network (linked by you). */
export interface PrinterNetwork {
  ip?: string;
  mac?: string;
  serial?: string;
  host?: string;
  /** The name the printer calls itself. */
  name?: string;
  model_code?: string;
  /** When it was last seen (UTC). */
  last_seen?: string;
}

/** A printer preset a user made in a slicer with a connection to the printer (never the login). */
export interface SlicerConnection {
  name: string;
  /** "moonraker", "octoprint"... */
  host_type: string;
  host: string;
}

/** A printer (or likely printer) seen on the network. */
export interface NetFind {
  ip: string;
  mac?: string;
  kind: string;
  maker?: string;
  model?: string;
  model_code?: string;
  name?: string;
  serial?: string;
  firmware?: string;
  host?: string;
  ports: number[];
  how: string[];
  /** The printer said what it is; false means a port clue only. */
  sure: boolean;
  key: string;
  t: string;
  by: string[];
  hidden: boolean;
}

export interface NetworkSettings {
  enabled: boolean;
  sweep: boolean;
  hidden: string[];
}

/** How SpoolBook reads a printer's live status (Scrying), on the printer record as `scrying`. */
export interface ScryingRoute {
  /** "moonraker" (Klipper, incl. Rinkhals) "bambu" (Bambu Lab, local network) or "anycubic" (Anycubic LAN Mode). */
  kind: "moonraker" | "bambu" | "anycubic";
  /** Address with optional port. Unset: the printer's linked network address. */
  host?: string;
  /** Bambu: the serial number. Unset: the one Find on my network linked. */
  serial?: string;
  /** Bambu: the printer's certificate fingerprint, trusted on first use. The access code lives in the keychain, never here. */
  pin?: string;
}

export interface LiveTemp {
  name: string;
  actual: number;
  target?: number;
}

export interface LiveSlot {
  index: number;
  status: "loaded" | "empty" | "unknown";
  material?: string;
  color?: string;
  name?: string;
  vendor?: string;
  spool_id?: string;
  /** 0 to 100, where the printer measures it (Bambu AMS, tagged Bambu spools). */
  remain_pct?: number;
  /** The spool's tag as the printer read it (Bambu tray UUID). */
  tag?: string;
  /** "AMS", "AMS 2", "External spool". */
  unit?: string;
  /** The printer's own filament preset id (Bambu tray_info_idx). */
  preset_id?: string;
}

/** A printer's state right now, the same for every kind of printer. */
export interface Live {
  online: boolean;
  state: "idle" | "printing" | "paused" | "complete" | "cancelled" | "error" | "offline";
  message?: string;
  file?: string;
  progress?: number;
  layer?: number;
  layers?: number;
  elapsed_s?: number;
  remaining_s?: number;
  used_mm?: number;
  used_g?: number;
  total_g?: number;
  temps: LiveTemp[];
  slots: LiveSlot[];
  active_slot?: number;
  /**
   * Printers with several nozzles (H2D, toolchangers): the slot loaded in each
   * nozzle, nozzle 1 first (null = none or unknown). Unset: `active_slot` is nozzle 1's.
   */
  nozzle_slots?: (number | null)[];
  /** The nozzle printing now, from 1 (toolchangers, H2D). */
  active_nozzle?: number;
  camera: boolean;
  thumbnail: boolean;
  model?: string;
  firmware?: string;
  /** The printer's light, where SpoolBook can switch it. */
  light?: boolean;
  problem?: string;
  /**
   * Set by the app, not the printer: the last print ended (finished or
   * cancelled) and when SpoolBook first saw that. Once the library's rule says
   * it is over, `state` reads idle in the monitor and this keeps the news.
   */
  ended?: EndedPrint;
  /** The printer's own id for the current job. */
  job_id?: string;
  /** How the last job ended, where the printer still says (Anycubic LAN Mode). */
  last_job?: PrinterJob;
  /** How SpoolBook can control this printer: "anycubic" (LAN Mode: start, pause, stop), "bambu" (LAN + Developer Mode: start, pause, stop) or "moonraker" (pause, stop). */
  control?: "anycubic" | "bambu" | "moonraker";
  /** What the printer is doing within the print, in plain words ("Bed leveling", "Flow calibration"). */
  stage?: string;
  /** The print options the printer says the job runs with. */
  options?: { name: string; on: boolean }[];
  /** Fans the printer reports. */
  fans?: LiveFan[];
  /** Filament units with their own sensors or dryer (ACE, AMS). */
  feeders?: LiveFeeder[];
  /** Automatic plate-cleared watch state from the watching computer, when active. */
  plate_watch?: PlateWatch;
}

export interface LiveFan {
  /** What printerFan takes: "part", "aux", "box" or a Klipper fan name. */
  id: string;
  name: string;
  /** 0 to 100. */
  pct: number;
  settable?: boolean;
}

export interface LiveFeeder {
  /** The same name the slots carry in `unit`. */
  unit: string;
  /** The printer's number for the unit, from 0. */
  id: number;
  temp?: number;
  humidity?: number;
  drying?: { target?: number; remain_min?: number };
  can_dry?: boolean;
}

/** One look at a printer for the history lines: temps name → [actual, target or 0]. */
export interface TrendSample {
  t: number;
  temps: Record<string, [number, number]>;
  progress?: number;
}

/** What a sliced file needs (Start print). */
export interface SlicedFilament {
  /** The file's filament, from 0. */
  index: number;
  material?: string;
  color?: string;
  grams?: number;
  meters?: number;
  preset_id?: string;
}
/** What the Start print card chose for a queued file, kept so "Plate cleared, start next" can start it. */
export interface QueueChoices {
  /** The start command's arguments, without the file (it's the queued one). */
  args: { map: SlotMap[]; timelapse?: boolean; spoolbook_timelapse?: boolean; print_id?: string; ai_detect?: boolean; auto_leveling?: boolean; vibration_compensation?: boolean; flow_calibration?: boolean; name?: string; dry?: { temp: number; minutes: number }; allow_nozzle?: boolean; allow_unknown?: boolean };
  /** The job name and the print record's plan, for taking filament off the spools afterwards. */
  name: string;
  plan: { index: number; slot: number; spool?: string; material?: string; color?: string; planned_g?: number; planned_m?: number }[];
  total_g?: number;
}

/** A file waiting in a printer's queue: from a slicer, a watch folder, or SpoolBook. */
export interface QueuedJob {
  job: string;
  name: string;
  /** The slicer asked to print right away ("Upload and print"). */
  print: boolean;
  plate?: number;
  /** "Slicer → Desk A1", "Watch folder", "SpoolBook". */
  from?: string;
  at?: string;
  choices?: QueueChoices;
  file: SlicedFile;
}

export interface SlicedFile {
  name: string;
  size: number;
  kind: "gcode.3mf" | "gcode";
  filaments: SlicedFilament[];
  plate?: number;
  time_s?: number;
  total_g?: number;
  printer?: string;
  nozzle?: number;
  thumbnail?: string;
}
/** Which printer slot feeds one of the file's filaments. */
export interface SlotMap {
  paint_index: number;
  slot: number;
  paint_color: string;
  slot_color: string;
  material: string;
}

export type LiveNeeds = "needs_access_code" | "needs_address" | "needs_serial";

export interface LiveEntry {
  id: string;
  nickname: string;
  kind: string;
  host?: string;
  live: Live;
  needs?: LiveNeeds;
  at: string;
  /** How the last print ended, worked out where the printers are read. An older Hub leaves it out. */
  ended?: EndedPrint;
  plate_watch?: PlateWatch;
}

export interface EndedPrint {
  state: "complete" | "cancelled";
  at: string;
  file?: string;
  /** The library's rule says it is over: show Idle. */
  over?: boolean;
  /** Someone or the plate check said the plate is empty. Time alone never does. */
  cleared?: boolean;
  /** It was over before SpoolBook first looked, so `at` isn't when it ended. */
  unseen?: boolean;
}

/** When a print that ended goes back to Idle; the same for the whole library. */
export interface FinishedRule {
  /** `picture`: the plate check decides, and time does for a printer without one. */
  rule: "time" | "picture" | "either";
  /** 0: until the next print. */
  minutes: number;
}

export interface CameraHealth {
  connected: boolean;
  viewers: number;
  fps: number;
  last_frame_age_ms: number | null;
  fails: number;
  last_error: string | null;
}

export type PlateState = "no_empty_picture" | "waiting" | "objects" | "clear" | "unsure";

/** Read-only watching summary for one printer, safe for slicer bridge pages. */
export interface PrinterWatchInfo {
  watching_on: boolean;
  printer_watch_on: boolean;
  timelapse_default: boolean;
  has_camera: boolean;
  has_light: boolean;
  online?: boolean;
  needs?: LiveNeeds;
}

export interface PlateWatch {
  state: PlateState;
  ended_at: string | null;
  checked_at: string | null;
  cleared_at: string | null;
  finished_picture: string | null;
}

/** A print from the printer's own history. */
export interface PrinterJob {
  id: string;
  file: string;
  status: string;
  start?: number;
  end?: number;
  print_s?: number;
  used_mm?: number;
  used_g?: number;
}

/** A preset SpoolBook added to a slicer (Print setup › Slicers › Added by SpoolBook). */
export interface AddedPreset {
  slicer: string;
  slicer_name: string;
  account: string;
  kind: "filament" | "process" | "machine";
  file: string;
  name: string;
  /** same: as SpoolBook wrote it · changed: edited in the slicer · missing: gone · out: taken out, can go back. */
  state: "same" | "changed" | "missing" | "out";
  at: string;
  spec_path: string;
}

export interface AddedRef {
  slicer: string;
  account: string;
  kind: string;
  file: string;
}

export interface InOutDone {
  done: number;
  skipped: string[];
  running: string[];
  backups: string[];
}

/** How much of an existing project's own process to keep: everything, or only what was changed for the model. */
export type KeepSettings = "all" | "changes";
export interface FileSetting { key: string; value: string }

/** Compare: which side a setting is taken from, over everything else. */
export type ComparePicks = Record<string, "file" | "printer">;
/** One setting where the file, the printer's process and the new project aren't all the same. */
export interface CompareRow {
  key: string;
  /** null: it can't come along to this printer. */
  file: string | null;
  /** null: the slicer's default. */
  printer: string | null;
  result: string | null;
  /** Changed for this model, as the file says. */
  changed: boolean;
}
export interface ProjectCompare { rows: CompareRow[]; notes: string[] }

/** What an existing .3mf project holds (Transmogrify). */
export interface ProjectInfo {
  app: string;
  printer: string;
  process: string;
  nozzle: number | null;
  filaments: string[];
  colors: string[];
  types: string[];
  objects: { name: string; size: [number, number, number] }[];
  plates: number;
  painted: boolean;
  object_settings: string[];
  /** Per filament slot: whether any object, painted face, support or the wipe tower uses it. */
  used?: boolean[];
  /** Whether it has a process of its own to keep (not just shapes and colors). */
  has_process?: boolean;
  layer_height?: number | null;
  /** The process settings changed from the slicer's own; null when the file doesn't say. */
  process_changes?: FileSetting[] | null;
  /** Per filament slot: settings changed from its preset. These stay behind. */
  filament_changes?: FileSetting[][];
  /** Printer settings changed in the project. These stay behind too. */
  printer_changes?: string[];
  /** Its mixed filaments: each is one of the slots above. */
  mixes?: ProjectMix[];
}

/** A mixed filament in a project (OrcaSlicer 2.5, Bambu Studio 2.5.3 and newer). */
export interface ProjectMix {
  /** Its filament number, from 1. */
  number: number;
  /** The filament numbers it's made of, and each one's share (adding up to 1). */
  components: number[];
  shares: number[];
  /** The shares change with height. */
  gradient: boolean;
}

/** One slot as OrcaSlicer's filament Sync reads it (Moonraker lane_data). */
export interface SyncLane {
  lane: string;
  /** Empty when the slot is empty. */
  material: string;
  color?: string;
  filament_id?: string;
  /** The slicer preset that id belongs to, and why it was chosen. */
  preset?: string;
  why?: string;
  vendor?: string;
  filament_name?: string;
  spool_id?: string;
}

// ---- Vault (spec §4.8, §6f) ----------------------------------------------------

export interface VaultFile {
  path: string;
  size: number;
  sha256: string;
  /** base, variant, revision, model, design, image, doc, sliced or other. */
  role: string;
  /** A sliced file: what it was sliced for, read when it was kept. */
  sliced?: { printer?: string; nozzle?: number; plate?: number; time_s?: number; total_g?: number; received_by?: string; from_rev?: string; kept_at?: string };
  /** Your own name for it. */
  label?: string;
  notes?: string;
  /** tested, good, failed or archived. */
  status?: string;
  favorite?: boolean;
  /** Per-file link: device id -> absolute path on that computer. */
  linked?: Record<string, string>;
  /** Last seen modification time of a linked file (nanoseconds, so not exact here). */
  mtime?: number;
  /** True when a linked original wasn't found on the last refresh. */
  missing?: boolean;
}

export type VaultFileLocateResult =
  | { status: "ok"; record: StoredRecord<Artifact> }
  | { status: "hash_mismatch"; expected_sha256: string; actual_sha256: string; actual_size: number };
export interface VaultPart {
  path: string;
  name: string;
  group?: string;
  qty: number;
  notes?: string;
  material?: string;
  color?: string;
  /** todo, printed, failed or done. */
  status?: string;
  supports?: boolean;
}
/** A working copy in the model's work folder. */
export interface VaultWork {
  file: string;
  from: string;
  rev: string | null;
  changed: boolean;
  size: number;
  note: string;
  kind: "project" | "sliced" | "model";
  /** On a computer connected to a Hub: a copy on this computer, not one on the Hub. */
  here?: boolean;
  /** With `here`: the Hub has a backup of it as it is now. */
  backed_up?: boolean;
}
/** The Hub's last backup of a working copy that is open on a computer connected to it. */
export interface VaultDraft {
  /** The computer's id on the Hub, and its name. */
  device: string;
  computer: string;
  file: string;
  from: string;
  size: number;
  at: string;
  /** It's this computer's own. */
  mine: boolean;
}
export interface VaultMesh {
  data: string;
  triangles: number;
  thinned: boolean;
  size: [number, number, number];
}
export interface ProjectBed {
  width: number;
  depth: number;
  origin: [number, number];
  shape: [number, number][];
}
export interface ProjectPlate {
  index: number;
  name: string | null;
  offset: [number, number];
}
export interface ProjectViewObject {
  id: string;
  name: string;
  plate: number;
  filament: number | null;
  transform: number[];
  triangles: number;
  /**
   * 1-based color slots painted on this object's faces (empty/omitted when unpainted).
   * Always already in this `ProjectView`'s own filament numbering (already remapped by
   * `fitProjectView`); never apply `ProjectView.paintRemap` to these values.
   */
  painted_colors?: number[];
}
export interface ProjectViewFilament {
  index: number;
  color: string;
  kind: string | null;
  name: string | null;
  /** 1-based filament numbers behind this color entry: `[index]` for a normal filament, multiple for a mix. */
  filaments?: number[];
  /** Each component's share (adding up to 1), for a mixed slot. */
  shares?: number[];
  /** True when a mixed slot's shares change with height. */
  gradient?: boolean;
}
export interface ProjectView {
  bed: ProjectBed;
  plates: ProjectPlate[];
  objects: ProjectViewObject[];
  filaments: ProjectViewFilament[];
  slicer: string | null;
  thinned: boolean;
  /**
   * Optional 1-based color remap applied to raw mesh color bytes (`ProjectMesh.colors`)
   * when previewing a fitted project. Applies only to raw mesh bytes, never to
   * `ProjectViewObject.painted_colors` (which are already remapped).
   */
  paintRemap?: number[];
}
export interface ProjectMesh {
  data: string;
  triangles: number;
  /** Optional base64 bytes (1 per triangle): 0 = object's own filament, 1..=32 = painted color slot. */
  colors?: string;
}
export interface VaultRevision {
  id: string;
  branch: string;
  parents: string[];
  file: string;
  sha256: string;
  notes?: string;
  created_at: string;
  created_by?: string;
  /** Times its file was overwritten in place. */
  amended?: { at: string; by?: string; previous: string; notes?: string }[];
  /** Previous relative paths before this revision's file was renamed. */
  renamed_from?: string[];
  /** Its file was deleted; the history stays. */
  removed?: boolean;
}
/** A print picture favourited or cropped for a Vault model. */
export interface PrintPicture {
  path: string;
  favourite: boolean;
  /** Crop rectangle [x, y, w, h] as fractions 0-1 of the original picture. */
  crop?: [number, number, number, number];
}
/** A model in the Vault: the index of its folder in the model store. */
export interface Artifact {
  id: string;
  title: string;
  description?: string;
  tags: string[];
  ownership: string;
  owner?: string;
  category: string;
  subcategory?: string;
  genre?: string;
  universe?: string;
  scale?: string;
  kind?: string;
  store: string;
  folder: string;
  link?: { paths: Record<string, string> };
  source: { kind: string; original_name: string; url?: string; designer?: string; license?: string };
  cover?: string;
  files: VaultFile[];
  parts?: VaultPart[];
  branches?: Record<string, string>;
  revisions?: VaultRevision[];
  plates?: number;
  objects?: string[];
  created_at: string;
  updated_at?: string;
  /** Brought in by a watcher: where from, and anything to check. */
  incoming?: { watcher: string; watcher_name?: string; file: string; at: string; notes?: string[] };
  /** Favourites and crop rectangles for print pictures linked to this model. */
  print_pictures?: PrintPicture[];
}
/** A folder that feeds the Vault (spec §6f Watchers). */
export interface VaultWatcher {
  id: string;
  name: string;
  folders: Record<string, string>;
  runs_on: string;
  paused: boolean;
  subfolders: boolean;
  types: string[];
  group: "file" | "folder";
  mode: "move" | "copy";
  settle_secs: number;
  poll_secs: number;
  duplicates: "skip" | "add";
  ownership: string;
  owner?: string | null;
  category: string;
  subcategory?: string | null;
  tags: string[];
  review: boolean;
  pattern: string;
  /** Make a .3mf from STL/OBJ/STEP files: none, plate (as they are) or orient. */
  project: "none" | "plate" | "orient";
  counter?: number;
  taken?: number;
  last_taken_at?: string | null;
  problems?: { path: string; message: string; at: string; moved_to?: string | null }[];
  created_at?: string;
  // Added by the list:
  recent?: { path: string; outcome: string; model?: string | null; at: string }[];
  runs_here?: boolean;
  folder_here?: string | null;
  state?: "watching" | "paused" | "elsewhere" | "no-folder" | "error";
  status?: { state: string; last_look?: string | null; waiting: number; message?: string | null } | null;
}
export interface VaultWatchers {
  device: string;
  device_name: string;
  hub: { device: string; name: string } | null;
  tokens: string[];
  types: string[];
  default_pattern: string;
  review_tag: string;
  watchers: VaultWatcher[];
}
export interface WatcherPreviewRow {
  path: string;
  is_dir: boolean;
  size: number;
  action: "take" | "wait" | "seen";
  title: string;
  folder: string;
}
export interface VaultCategory {
  name: string;
  folder: string;
  subs: { name: string; folder: string }[];
}
export type VaultStoreReason = "not_set_here" | "not_reachable";
export interface VaultStore {
  id: string;
  location: "library" | "elsewhere";
  path: string;
  default_path: string;
  ready: boolean;
  reason?: VaultStoreReason | null;
  problem: string | null;
  categories: VaultCategory[];
  device: string;
}
export interface VaultStoreCheck {
  total: number;
  matched: boolean;
}
export interface VaultInspect {
  kind: "3mf" | "model" | "folder" | "zip";
  name: string;
  title: string;
  designer: string | null;
  license: string | null;
  description: string | null;
  url: string | null;
  files: { path: string; size: number; role: string }[];
  total: number;
  models: number;
  images: number;
  docs: number;
  plates: number | null;
  objects: string[];
  can_link: boolean;
  cover: string | null;
}
export interface VaultPlan {
  title: string;
  category: string;
  subcategory?: string | null;
  tags: string[];
  description?: string | null;
  url?: string | null;
  designer?: string | null;
  license?: string | null;
  genre?: string | null;
  universe?: string | null;
  scale?: string | null;
  kind?: string | null;
  link: boolean;
}

/** A slice running in the background on the computer with the model store. */
export interface SliceStatus {
  job: string;
  /** running, done, failed, cancelled */
  state: string;
  artifact: string;
  source: string;
  slicer: string;
  seconds: number;
  stage: string;
  warnings: string[];
  error: string;
  /** The kept file in the model (sliced/…), once done. */
  file: string;
  /** How far along, 0–100, when the slicer says (or plates done). */
  percent?: number | null;
  /** The plate being sliced now (from 1) and how many; 0 = not known. */
  plate?: number;
  plate_count?: number;
  /** What each plate takes, once done (slicers that export statistics). */
  plates?: SlicePlateStats[];
}

/** One sliced plate's totals, from the slicer's statistics. */
export interface SlicePlateStats {
  plate: number;
  time_s: number;
  grams: number;
  cost: number;
  layers: number;
  filament_changes: number;
  support_g: number;
  tower_g: number;
  flush_g: number;
  filaments: { id: number; grams: number; meters: number }[];
  objects: { name: string; grams: number; support_g: number }[];
}

/** A project's details for the Vault's project sheet. */
export interface ProjectSheet {
  info: ProjectInfo | null;
  /** Why there are no slicer settings (a plain .3mf model). */
  problem: string | null;
  /** The printer model ("Bambu Lab A1"), beside the preset name in info.printer. */
  printer_model: string;
  plates: { index: number; name: string; objects: { name: string; count: number; filament?: number }[]; picture?: string }[];
}

// ---- Camera watching (spec §6c, Watching for failures) ----

export type WatchSensitivity = "low" | "normal" | "high";

export interface WatchBox {
  conf: number;
  /** Left, top, width, height as fractions of the picture. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface WatchAlert {
  id: string;
  kind: "failure";
  at: string;
  file?: string;
  layer?: number;
  progress?: number;
  level: number;
  /** Library path of the picture. */
  frame: string;
  boxes: WatchBox[];
  status: "open" | "paused" | "ignored" | "not_a_problem" | "cleared";
  paused_by_spoolbook?: boolean;
  pause_error?: string;
  paused_at?: string;
  closed_at?: string;
}

export interface WatchPrinterState {
  printer: string;
  at: string;
  last_printing_at?: string;
  state: "idle" | "starting" | "watching" | "alert" | "paused" | "no_camera" | "offline" | "error" | "";
  file?: string;
  frames: number;
  level: number;
  recent: number[];
  alert?: WatchAlert;
  alerts: WatchAlert[];
  message?: string;
  /** The last look: when, its own score, and the boxes the model drew (from 0.08). */
  checked_at?: string;
  last_score?: number;
  last_boxes?: WatchBox[];
  /** The camera's normal level this print is measured against. */
  baseline?: number;
}

/** A part of the picture, as fractions. */
export interface WatchArea {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Check now: what the model sees in the camera right now. */
export interface WatchTest {
  printer: string;
  status: "asked" | "done" | "error";
  at: string;
  picture?: string;
  /** From 0.02, so near misses show too. */
  boxes: WatchBox[];
  score: number;
  area?: WatchArea;
  ms?: number;
  message?: string;
  by?: string;
}

export type TimelapseLightMode = "keep" | "whole_print" | "per_frame";

export interface WatchPrinter {
  id: string;
  nickname: string;
  watch: { on?: boolean; sensitivity?: WatchSensitivity; pause_when_sure: boolean; area?: WatchArea; finished_wait_secs?: number; timelapse_default?: boolean; timelapse_every_secs?: number; timelapse_style?: "interval" | "steady"; timelapse_light?: TimelapseLightMode; timelapse_finish_secs?: number };
  default_finished_wait_secs?: number;
  default_timelapse_every_secs?: number;
  default_timelapse_finish_secs?: number;
  has_light?: boolean;
  bedslinger?: boolean;
  default_timelapse_style?: "interval" | "steady";
  state: WatchPrinterState;
  plate: { key: string; name: string; has_picture: boolean };
}

export interface WatchRunner {
  device: string;
  name: string;
  at: string;
  model: "missing" | "downloading" | "loading" | "ready" | "error";
  done: number;
  total: number;
  message?: string;
  ms_per_picture?: number;
  capacity?: number;
  watching: number;
}

export type EaseCurve = "gentle" | "normal" | "sharp";
export type VideoQuality = "small" | "standard" | "high";

export interface WatchStatus {
  settings: {
    on: boolean;
    runs_on?: string;
    runs_on_name?: string;
    every_secs: number;
    sensitivity: WatchSensitivity;
    plate_check: boolean;
    finished_picture?: boolean;
    phone_media_delete?: boolean;
    timelapse_ease_secs?: number;
    timelapse_ease_curve?: EaseCurve;
    timelapse_hold_secs?: number;
    timelapse_video?: boolean;
    timelapse_quality?: VideoQuality;
    timelapse_fps?: 15 | 24 | 30;
    /** 0: every picture is used once. */
    timelapse_length_secs?: number;
  };
  runner: WatchRunner | null;
  model: { id: string; size: number; credit: string; license: string };
  device: string;
  runs_here: boolean;
  runs_on?: string | null;
  hub: { device: string; name: string } | null;
  printers: WatchPrinter[];
}

export interface MediaItem {
  path: string | null;
  kind: string;
  role: string;
  taken_at: string;
  status?: string | null;
  plate?: string | null;
  reason?: string | null;
  reason_detail?: string | null;
  companion?: string | null;
  file?: string | null;
  print_id?: string | null;
  model_id?: string | null;
  favourite?: boolean;
  frame_count?: number | null;
  first_frame?: string | null;
  last_frame?: string | null;
  ended_at?: string | null;
  interval_secs?: number | null;
  gaps?: number | null;
  video?: string | null;
  video_size?: number | null;
  late?: boolean;
  progress?: number | null;
  layer?: number | null;
}

export interface TimelapseTrim {
  start: number;
  end: number;
}

export interface TimelapseFrameMeta {
  file: string;
  score?: number;
  dx?: number;
  dy?: number;
  align?: string;
  gain?: number;
  phase?: "finish" | string;
  steady?: boolean;
}

export interface TimelapseExportMeta {
  fps: number;
  hold_secs: number;
  trim_start: number;
  trim_end: number;
  align: boolean;
  deflicker: boolean;
  target_secs?: number | null;
  ease_end?: boolean;
  ease_secs?: number;
  ease_curve?: EaseCurve;
  quality?: VideoQuality;
  dropped_dead_frames?: number;
  width: number;
  height: number;
  size_bytes: number;
  exported_at: string;
}

export interface ExportOptions {
  fps: 15 | 24 | 30;
  hold_secs: number;
  trim_start: number;
  trim_end?: number | null;
  align: boolean;
  deflicker: boolean;
  target_secs?: number | null;
  ease_end?: boolean;
  ease_secs?: number;
  ease_curve?: EaseCurve;
  quality?: VideoQuality;
}

export interface ExportJobStatus {
  job: string;
  state: "running" | "done" | "cancelled" | "failed";
  frame: number;
  total: number;
  dropped_dead_frames?: number;
  error?: string | null;
  video_path?: string | null;
  size_bytes?: number | null;
}

export interface MediaVideoInfo {
  path: string;
  size_bytes: number;
  mime: string;
  url?: string | null;
}

export interface MediaDownloadToken {
  token: string;
  url: string;
  filename: string;
  content_type: string;
  size: number;
}

export interface TrashItem {
  id: string;
  kind: "vault_file" | "vault_model" | "media_picture" | "media_timelapse" | "unknown";
  title: string;
  from: string;
  deleted_at: string;
  days_left?: number | null;
  size: number;
  thumbnail?: string | null;
  artifact_id?: string | null;
  trash_name?: string | null;
  files_count?: number | null;
  linked?: boolean | null;
}

export interface ModelTrashManifest {
  id: string;
  artifact: Artifact;
  from_folder: string;
  deleted_at: string;
  deleted_by: string;
  size: number;
  files_count: number;
  linked: boolean;
}

export interface TrashListResponse {
  items: TrashItem[];
  covers?: Record<string, string>;
  vault_error?: string | null;
}

export interface MediaTimelapse {
  frames: string[];
  style_used?: string;
  meta?: TimelapseFrameMeta[];
  trim?: TimelapseTrim | null;
  video?: string | null;
  video_size?: number | null;
  export?: TimelapseExportMeta | null;
  encoder_available?: boolean;
  encoder_note?: string | null;
  /** The job making its video right now. */
  export_job?: string | null;
}

export interface LiveTimelapseStatus {
  printer: string;
  state: "recording" | "waiting_first_layer" | "stopped" | "failed" | "off";
  frame_count: number;
  style_used?: string | null;
  pacing?: string | null;
  interval_secs?: number | null;
  last_frame?: string | null;
  sidecar_path?: string | null;
  folder?: string | null;
  started_at?: string | null;
  reason?: string | null;
  reason_detail?: string | null;
  light_mode?: TimelapseLightMode | null;
  light_overridden?: boolean;
  finishing?: boolean;
  can_start: boolean;
  cannot_start_reason?: string | null;
}

export interface MediaFilter {
  printer?: string | null;
  model?: string | null;
  status?: string | null;
  role?: string | null;
  from?: string | null;
  to?: string | null;
  favourites_only?: boolean;
  page?: number;
  page_size?: number;
}

export interface PlateCheck {
  verdict: "clear" | "objects" | "unsure";
  changed: number;
  patches: { x: number; y: number; w: number; h: number; area: number }[];
  light_changed: boolean;
}

export interface PlateCheckResult {
  key: string;
  name: string;
  has_picture: boolean;
  /** The camera now (data URL). */
  now: string;
  empty?: string;
  check?: PlateCheck;
}

/** Kinds of notices: one row each in Hub Settings › Notifications later (spec §6g). */
export type NoticeKind = "print_done" | "print_failed" | "print_paused" | "printer_error" | "printer_offline" | "camera_problem" | "spool_low" | "spool_exposed" | "restock" | "drying_done" | "desiccant_due" | "humidity" | "vault_review" | "watcher_problem" | "maintenance_due" | "sensor_relinked" | "other";

/**
 * Something that wants your attention (spec §6g): `notices/<id>.json` in the
 * library, so every computer and phone sees the same list. The id is the
 * notice's key: the same thing seen twice (or by two computers) is one notice.
 */
export interface Notice {
  id: string;
  kind: NoticeKind;
  level?: "info" | "warning" | "critical";
  title: string;
  text?: string;
  /** When it happened (UTC). */
  at: string;
  /** Where to fix it: a page and what to open there. */
  link?: { page: string; focus?: string; label?: string };
  /** Optional external link (http/https only), e.g. "Reorder" on a restock notice. */
  external?: { url: string; label?: string };
  /** What it's about, for grouping and for clearing itself. */
  about?: { printer?: string; spool?: string; artifact?: string; file?: string };
  /** "condition": goes away by itself once fixed (a low spool swapped). "event": stays until cleared. */
  mode?: "event" | "condition";
  /** Cleared: kept a while so it isn't raised again, then tidied away. */
  cleared_at?: string;
  cleared_by?: string;
  /** Journal entry id when cleared via "Log and Clear" (stored as extra). */
  logged?: string;
}

export type AlertLogHow = "cleared" | "resolved_itself" | "logged";

/** Permanent history of a cleared or resolved notice (`alert-log/<yyyy>/<log id>.json`). */
export interface AlertLog {
  id: string;
  schema?: number;
  notice: string;
  kind: NoticeKind;
  level?: "info" | "warning" | "critical";
  title: string;
  text?: string;
  at: string;
  cleared_at?: string;
  cleared_by?: string;
  how: AlertLogHow;
  about?: { printer?: string; spool?: string; artifact?: string; file?: string };
  journal?: string;
  [k: string]: unknown;
}

export type TicketStatus = "open" | "resolved";
export type TicketKind = "break_fix" | "maintenance" | "other";

export interface TicketActivity {
  at: string;
  by: string;
  text: string;
  photo?: string;
  [k: string]: unknown;
}

export interface TicketLinks {
  reagent?: string;
  spool?: string;
  artifact?: string;
  print?: string;
  journal?: string;
  [k: string]: unknown;
}

/** A break/fix or maintenance ticket (`tickets/<id>.json`). */
export interface Ticket {
  id: string;
  schema: number;
  title: string;
  status: TicketStatus;
  kind: TicketKind;
  companion: string;
  /** Optional feed id on `companion` when this ticket targets a specific feed unit. */
  feed?: string;
  /** Optional standalone dryer/container place id when not targeting a printer. */
  place?: string;
  /** Optional stable `FeedUnit.id` so the ticket follows a moved feed unit across printers. */
  unit_id?: string;
  /** Capabilities disabled while this ticket is open (e.g. "dry", "feed", "heat", "camera", "rfid", or zone names). */
  disables?: string[];
  down: boolean;
  opened_at: string;
  down_from?: string;
  down_to?: string;
  resolved_at?: string;
  resolution?: string;
  activity: TicketActivity[];
  links?: TicketLinks;
  tags?: string[];
  [k: string]: unknown;
}

export type MaintenanceSource = "recommended" | "custom";

export interface MaintenanceEvery {
  hours?: number | null;
  days?: number | null;
  prints?: number | null;
}

export interface MaintenanceDone {
  at: string;
  by: string;
}

/** A recommended or custom maintenance schedule (`maintenance/<id>.json`). Never takes a printer offline. */
export interface Maintenance {
  id: string;
  schema: number;
  companion: string;
  /** Optional feed id on `companion` for feed-unit maintenance. */
  feed?: string;
  /** Optional stable `FeedUnit.id` so maintenance follows a moved feed unit across printers. */
  unit_id?: string;
  task: string;
  every: MaintenanceEvery;
  created_at: string;
  last_done?: MaintenanceDone | null;
  snooze_until?: string | null;
  paused?: boolean;
  source: MaintenanceSource;
  template?: string | null;
  notes?: string | null;
  [k: string]: unknown;
}

export type NoteKind = "note" | "article";

export type NoteMentionKind =
  | "companion"
  | "reagent"
  | "spool"
  | "stash_filament"
  | "artifact"
  | "ticket"
  | "print"
  | "maintenance";

export interface NoteMention {
  kind: NoteMentionKind;
  id: string;
}

/** One item on the shared shopping list (`shopping/<id>.json`). */
export interface ShoppingItem {
  id: string;
  schema?: number;
  reagent_id?: string;
  brand?: string;
  material?: string;
  name: string;
  color?: string;
  hex?: string;
  qty: number;
  note?: string;
  store?: string;
  store_url?: string;
  price?: number;
  buy_again?: "yes" | "maybe" | "no";
  ticked?: boolean;
  ticked_at?: string;
  bought_at?: string;
  bought_spools?: string[];
  /** Every bought spool was added, so one deleted later isn't offered again. */
  bought_done?: boolean;
  bought_place?: string;
  deleted_at?: string;
  added_at?: string;
  updated_at?: string;
  updated_by?: string;
  [k: string]: unknown;
}

/** A private note or article with `@`-mentions (`notes/<id>.json`). */
export interface NoteRecord {
  id: string;
  schema: number;
  kind: NoteKind;
  title: string;
  body: string;
  tags?: string[];
  mentions?: NoteMention[];
  visibility: "private";
  pinned?: boolean;
  created_at: string;
  updated_at?: string;
  [k: string]: unknown;
}

// ---- Log forwarding (Lore L8, desktop-only) ---------------------------------

export type ForwardSeverity =
  | "emergency"
  | "alert"
  | "critical"
  | "error"
  | "warning"
  | "notice"
  | "info"
  | "debug";

export type ForwardCategory =
  | "alert"
  | "ticket"
  | "maintenance"
  | "print"
  | "stock"
  | "device"
  | "audit"
  | "test";

export type ForwardFormat = "rfc5424" | "cef" | "json_lines";

export type ForwardTransport = "udp" | "tcp" | "tls";

export interface ForwardTlsOptions {
  ca_pem?: string;
  server_name?: string;
  client_cert_ref?: string;
}

export interface ForwardDestination {
  id: string;
  name: string;
  enabled: boolean;
  host: string;
  port: number;
  transport: ForwardTransport;
  format: ForwardFormat;
  min_severity: ForwardSeverity;
  categories: ForwardCategory[];
  /** Stored and passed through untouched for the upcoming TLS update. */
  tls?: ForwardTlsOptions;
  /** Keychain account name; never the secret itself. */
  secret_ref?: string;
}

export interface ForwardDestStatus {
  id: string;
  queued: number;
  sent: number;
  dropped: number;
  last_ok_at: string | null;
  last_error: string | null;
}

// ---- OS permissions and checks (Device Settings › Permissions, desktop-only) -----

export type PermissionState = "ok" | "blocked" | "unknown" | "not_needed";

export interface PermissionCheck {
  id: string;
  label: string;
  state: PermissionState;
  detail: string;
  fix?: string | null;
  settings_url?: string | null;
}

export type PermissionGroupKind =
  | "app"
  | "launch_agent"
  | "launch_daemon"
  | "windows_service"
  | "systemd_unit";

export interface PermissionGroup {
  id: string;
  label: string;
  kind: PermissionGroupKind;
  installed: boolean;
  running?: boolean | null;
  checks: PermissionCheck[];
}

export interface KeepAwake {
  enabled: boolean;
  active: boolean;
  note?: string | null;
}

// ---- Passive Bluetooth sensors (Hub Settings › Sensors, desktop-only) -----------

export interface BleSettings {
  listening: boolean;
  running: boolean;
  error?: string | null;
}

export interface BleSensorRecord {
  id: string;
  name: string;
  model?: string;
  last_battery_pct?: number;
  last_heard?: string;
  radios?: Record<string, string>;
  per_computer?: boolean;
  aliases?: string[];
  serial?: string;
  note?: string;
  short_id?: string;
}

export interface BleHeardSensor {
  id: string;
  radio_id: string;
  stable_key?: string | null;
  short_id?: string | null;
  name?: string | null;
  model: string;
  temp_c?: number | null;
  rh?: number | null;
  battery_pct?: number | null;
  rssi?: number | null;
  last_heard: string;
  added: boolean;
  added_id?: string | null;
  clash_with_id?: string | null;
  clash_with_name?: string | null;
}

export interface BleHeardResponse {
  listening: boolean;
  running: boolean;
  error?: string | null;
  heard: BleHeardSensor[];
  added: BleSensorRecord[];
}

/** Ambiguous Apple Home / Homebridge sensor re-link prompt (Hub Settings › Sensors). */
export interface RelinkPrompt {
  old_id: string;
  old_name: string;
  place_id: string;
  place_name: string;
  source: string;
  candidates: SensorNow[];
}
export type NotifyDestinationKind = "desktop" | "ntfy" | "webhook" | "pushover";

export interface EventToggles {
  print_finished: boolean;
  print_failed: boolean;
  printer_paused: boolean;
  camera_alert: boolean;
  timelapse_ready: boolean;
  dryer_finished: boolean;
  sensor_out_of_range: boolean;
  printer_offline: boolean;
  plate_cleared: boolean;
}

export interface QuietHours {
  enabled: boolean;
  start: string;
  end: string;
  allow_urgent: boolean;
}

export interface NotifyLastResult {
  ok: boolean;
  at: string;
  http_status?: number | null;
  error?: string | null;
}

export interface NotifyDestination {
  id: string;
  name: string;
  kind: NotifyDestinationKind;
  enabled: boolean;
  events: EventToggles;
  ntfy_server?: string | null;
  ntfy_topic?: string | null;
  include_pictures?: boolean | null;
  webhook_url?: string | null;
  last_result?: NotifyLastResult | null;
}

export interface NotificationSettings {
  id: string;
  include_file_names: boolean;
  offline_minutes: number;
  quiet_hours: QuietHours;
  destinations: NotifyDestination[];
}

export interface SecretStatus {
  ntfy_token: boolean;
  webhook_secret: boolean;
  pushover_user: boolean;
  pushover_token: boolean;
}

export interface DestinationView extends NotifyDestination {
  secrets: SecretStatus;
  ntfy_subscribe_url?: string | null;
  is_public_ntfy: boolean;
  effective_pictures: boolean;
}

export interface ConfiguredHost {
  destination_id: string;
  destination_name: string;
  kind: NotifyDestinationKind;
  host: string;
  is_lan_http: boolean;
}

export interface NotificationView {
  settings: NotificationSettings;
  destinations: DestinationView[];
  configured_hosts: ConfiguredHost[];
  is_sender_owner: boolean;
}

export interface DeliveryLogEntry {
  at: string;
  sent_by: string;
  sent_by_name: string;
  destination_id: string;
  destination_name: string;
  destination_kind: NotifyDestinationKind;
  event: string;
  title: string;
  ok: boolean;
  http_status?: number | null;
  error?: string | null;
}

export interface PhoneNotifyInfo {
  ntfy_enabled: boolean;
  ntfy_server?: string | null;
  ntfy_topic?: string | null;
  ntfy_subscribe_url?: string | null;
  is_public_ntfy: boolean;
  configured_hosts: ConfiguredHost[];
}

/** Local desktop-only donation prompt and About-page state. */
export interface DonateStatus {
  desktop: boolean;
  app_version: string;
  last_prompt_version?: string;
  donated: boolean;
  donated_at?: string;
  use_days: string[];
}

/** A newer SpoolBook, and what changed in it (Markdown). */
export interface NewVersion {
  version: string;
  notes: string;
  date: string | null;
}

/** This computer's SpoolBook version, and whether there is a newer one. */
export interface UpdateStatus {
  current: string;
  /** itself: installs new versions. package: a Linux package. manual: download it yourself. */
  way: "itself" | "package" | "manual";
  /** A Linux package with SpoolBook's apt repository set up. */
  apt: boolean;
  auto: boolean;
  last_checked: string | null;
  phase: "idle" | "checking" | "downloading" | "installing";
  available: NewVersion | null;
  skipped: boolean;
  downloaded: number;
  total: number | null;
  error: string | null;
}

export type { HubLink, HubLinkPreview, LibraryMode } from "./hubLink.pure";

