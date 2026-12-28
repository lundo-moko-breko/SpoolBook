// Dedicated sample library for the SpoolBook demo build.
// All names, printers, filaments, places, models, and prints are invented.

import type {
  Artifact,
  Catalog,
  Companion,
  LabelRecord,
  LabelSettings,
  Loaded,
  Maintenance,
  MediaItem,
  NoteRecord,
  Notice,
  Place,
  Reagent,
  ResolvedReagent,
  SpoolRecord,
  StashFilament,
  StashSettings,
  VaultStore,
} from "../types";
import type { PrintRecord } from "../prints";
import { DEMO_SAMPLE_MODELS } from "./sampleGcode.ts";

function resolveReagent(r: Reagent): ResolvedReagent {
  return {
    id: r.id,
    reagent: r,
    hits: [{ layer: "catalog", path: `demo/reagents/${r.id}.json`, version: "1" }],
    field_layers: Object.fromEntries(Object.keys(r).map((k) => [k, "catalog"])),
  };
}

export function createDemoReagents(): Loaded {
  const list: Reagent[] = [
    {
      id: "pinespool-pla-matte",
      brand: "PineSpool",
      name: "Matte PLA",
      family: "PLA",
      material: "PLA",
      traits: ["matte"],
      diameter: 1.75,
      density: 1.24,
      nozzle_temp: { min: 195, max: 225, recommended: 210, first_layer: 215 },
      bed_temp: { default: 60, textured_pei: 60, smooth_pei: 55 },
      max_volumetric_speed: 20,
      flow_ratio: 0.98,
      drying: { temp: 50, hours: 6 },
      storage_rh_max: 45,
      open_air_days: 30,
      colors: [
        { name: "Forest Green", hex: "#2E7D4F", packages: [{ weight_g: 1000, spool_weight_g: 210 }] },
        { name: "Warm White", hex: "#F4F1EA", packages: [{ weight_g: 1000, spool_weight_g: 210 }] },
        { name: "Terracotta", hex: "#C95B3C", packages: [{ weight_g: 1000, spool_weight_g: 210 }] },
        { name: "Matte Charcoal", hex: "#2C3036", packages: [{ weight_g: 1000, spool_weight_g: 210 }] },
        { name: "Dusty Rose", hex: "#C47A8A", packages: [{ weight_g: 1000, spool_weight_g: 210 }] },
      ],
    },
    {
      id: "pinespool-pla-basic",
      brand: "PineSpool",
      name: "Basic PLA",
      family: "PLA",
      material: "PLA",
      diameter: 1.75,
      density: 1.24,
      nozzle_temp: { min: 200, max: 230, recommended: 215, first_layer: 220 },
      bed_temp: { default: 60, textured_pei: 60, smooth_pei: 55 },
      max_volumetric_speed: 22,
      flow_ratio: 0.98,
      drying: { temp: 50, hours: 6 },
      storage_rh_max: 45,
      open_air_days: 30,
      colors: [
        { name: "Signal Orange", hex: "#E86A17", packages: [{ weight_g: 1000, spool_weight_g: 200 }] },
        { name: "Mustard Yellow", hex: "#D9A426", packages: [{ weight_g: 1000, spool_weight_g: 200 }] },
      ],
    },
    {
      id: "clearview-petg",
      brand: "Glassbrook",
      name: "High-Flow PETG",
      family: "PETG",
      material: "PETG",
      diameter: 1.75,
      density: 1.27,
      nozzle_temp: { min: 230, max: 255, recommended: 245, first_layer: 245 },
      bed_temp: { default: 75, textured_pei: 75, smooth_pei: 70 },
      max_volumetric_speed: 16,
      flow_ratio: 0.96,
      drying: { temp: 65, hours: 8 },
      storage_rh_max: 30,
      open_air_days: 10,
      colors: [
        { name: "Sage", hex: "#6B9080", packages: [{ weight_g: 1000, spool_weight_g: 220 }] },
        { name: "Cobalt Blue", hex: "#2A62B6", packages: [{ weight_g: 1000, spool_weight_g: 220 }] },
        { name: "Slate Blue", hex: "#4A6572", packages: [{ weight_g: 1000, spool_weight_g: 220 }] },
      ],
    },
    {
      id: "flexcore-tpu-95a",
      brand: "BendCraft",
      name: "TPU 95A",
      family: "TPU",
      material: "TPU",
      hardness: "Shore 95A",
      diameter: 1.75,
      density: 1.21,
      nozzle_temp: { min: 220, max: 240, recommended: 230, first_layer: 230 },
      bed_temp: { default: 45, textured_pei: 45 },
      max_volumetric_speed: 6,
      drying: { temp: 55, hours: 8 },
      storage_rh_max: 25,
      open_air_days: 5,
      colors: [
        { name: "Clear Natural", hex: "#D9E2EC", packages: [{ weight_g: 500, spool_weight_g: 180 }] },
      ],
    },
    {
      id: "silkline-pla",
      brand: "LoomSilk",
      name: "Metallic Silk PLA",
      family: "PLA",
      material: "PLA",
      traits: ["silk"],
      diameter: 1.75,
      density: 1.24,
      nozzle_temp: { min: 205, max: 230, recommended: 220, first_layer: 220 },
      bed_temp: { default: 60, textured_pei: 60 },
      max_volumetric_speed: 14,
      drying: { temp: 50, hours: 6 },
      storage_rh_max: 40,
      open_air_days: 21,
      colors: [
        { name: "Copper Silk", hex: "#B87333", packages: [{ weight_g: 1000, spool_weight_g: 210 }] },
      ],
    },
  ];
  return { reagents: list.map(resolveReagent), issues: [] };
}

export function createDemoCatalog(): Catalog {
  return {
    schema: 1,
    source: { name: "Maker Workshop", url: "", ref: "demo" },
    printers: [
      {
        id: "demo-maple-loom",
        brand: "MapleWorks",
        model: "Loom 256",
        family: "Loom",
        nozzles: [0.4, 0.6],
        build_volume: { x: 256, y: 256, z: 256 },
        default_plate: "Textured PEI",
        structure: "i3",
        bedslinger: true,
        max_speed: 500,
      },
      {
        id: "demo-birch-corexy",
        brand: "BirchCraft",
        model: "CoreXY Pro 250",
        family: "CoreXY",
        nozzles: [0.4, 0.6],
        build_volume: { x: 250, y: 250, z: 250 },
        default_plate: "Textured PEI",
        structure: "corexy",
        chamber_control: true,
        max_speed: 600,
      },
      {
        id: "demo-cedar-mini",
        brand: "CedarLab",
        model: "Workshop Mini",
        family: "Mini",
        nozzles: [0.4],
        build_volume: { x: 180, y: 180, z: 180 },
        default_plate: "Smooth PEI",
        structure: "i3",
        bedslinger: true,
        max_speed: 350,
      },
    ],
  };
}

export function createDemoPlaces(): Place[] {
  return [
    { id: "room-workshop", name: "Workshop Room", kind: "room" },
    { id: "rack-main", name: "Shelf Rack", kind: "cabinet", in: "room-workshop", storage: "open" },
    { id: "shelf-top", name: "Top Shelf", kind: "shelf", in: "rack-main", storage: "open", default: true },
    { id: "shelf-bottom", name: "Bottom Shelf", kind: "shelf", in: "rack-main", storage: "open" },
    {
      id: "drybox-a",
      name: "Dry Box A",
      kind: "dry_box",
      in: "room-workshop",
      slots: 4,
      storage: "desiccant",
      humidity_pct: 18,
      desiccant: { has: true, changed: "2026-12-10T12:00:00Z", every_days: 30 },
    },
    { id: "corner-printers", name: "Printer Corner", kind: "other", in: "room-workshop", storage: "open" },
  ];
}

export function createDemoCompanions(): Companion[] {
  return [
    {
      id: "maple",
      nickname: "Maple",
      in: "corner-printers",
      catalog_id: "demo-maple-loom",
      brand: "MapleWorks",
      model: "Loom 256",
      enclosure: "open",
      slots: 4,
      favorite: true,
      feeds: [
        { id: "ams", name: "AMS 1", kind: "unit", slots: 4, storage: "desiccant" },
      ],
      gear: [
        { id: "n-maple-04", kind: "nozzle", size: 0.4, type: "hardened_steel", count: 2 },
        { id: "p-maple-pei", kind: "plate", type: "Textured PEI", count: 1 },
      ],
      installed: { nozzles: ["n-maple-04"], plate: "p-maple-pei" },
      scrying: { kind: "bambu", host: "demo-maple" },
      notes: "Idle and ready to print a sample model.",
    },
    {
      id: "birch",
      nickname: "Birch",
      in: "corner-printers",
      catalog_id: "demo-birch-corexy",
      brand: "BirchCraft",
      model: "CoreXY Pro 250",
      enclosure: "enclosed",
      slots: 4,
      feeds: [
        { id: "feeder", name: "ACE Feeder", kind: "unit", slots: 4, storage: "drying", can_dry: true },
      ],
      gear: [
        { id: "n-birch-04", kind: "nozzle", size: 0.4, type: "hardened_steel", count: 1 },
        { id: "p-birch-pei", kind: "plate", type: "Textured PEI", count: 1 },
      ],
      installed: { nozzles: ["n-birch-04"], plate: "p-birch-pei" },
      scrying: { kind: "anycubic", host: "demo-birch" },
      notes: "Enclosed CoreXY running a live demo print.",
    },
    {
      id: "cedar",
      nickname: "Cedar",
      in: "corner-printers",
      catalog_id: "demo-cedar-mini",
      brand: "CedarLab",
      model: "Workshop Mini",
      enclosure: "open",
      slots: 1,
      feeds: [
        { id: "holder", name: "Spool holder", kind: "holder", slots: 1, storage: "open" },
      ],
      gear: [
        { id: "n-cedar-04", kind: "nozzle", size: 0.4, type: "brass", count: 1 },
        { id: "p-cedar-smooth", kind: "plate", type: "Smooth PEI", count: 1 },
      ],
      installed: { nozzles: ["n-cedar-04"], plate: "p-cedar-smooth" },
      scrying: { kind: "moonraker", host: "demo-cedar" },
      notes: "Switched off in this sample studio.",
    },
  ];
}

export function createDemoStash(): StashFilament[] {
  return [
    {
      id: "pinespool-pla-matte",
      reagent_id: "pinespool-pla-matte",
      price: 22,
      buy_again: "yes",
      colors: [
        { name: "Forest Green", hex: "#2E7D4F", spools: 0 },
        { name: "Warm White", hex: "#F4F1EA", spools: 0 },
        { name: "Terracotta", hex: "#C95B3C", spools: 0 },
        { name: "Matte Charcoal", hex: "#2C3036", spools: 0, keep_stocked: { min_spools: 2 } },
        { name: "Dusty Rose", hex: "#C47A8A", spools: 0 },
      ],
    },
    {
      id: "pinespool-pla-basic",
      reagent_id: "pinespool-pla-basic",
      price: 19,
      buy_again: "yes",
      colors: [
        { name: "Signal Orange", hex: "#E86A17", spools: 0 },
        { name: "Mustard Yellow", hex: "#D9A426", spools: 0 },
      ],
    },
    {
      id: "clearview-petg",
      reagent_id: "clearview-petg",
      price: 24,
      buy_again: "yes",
      colors: [
        { name: "Sage", hex: "#6B9080", spools: 0 },
        { name: "Cobalt Blue", hex: "#2A62B6", spools: 0 },
        { name: "Slate Blue", hex: "#4A6572", spools: 0 },
      ],
    },
    {
      id: "flexcore-tpu-95a",
      reagent_id: "flexcore-tpu-95a",
      price: 28,
      buy_again: "yes",
      colors: [{ name: "Clear Natural", hex: "#D9E2EC", spools: 0 }],
    },
    {
      id: "silkline-pla",
      reagent_id: "silkline-pla",
      price: 26,
      buy_again: "maybe",
      colors: [{ name: "Copper Silk", hex: "#B87333", spools: 0 }],
    },
  ];
}

export function createDemoSpools(): SpoolRecord[] {
  return [
    // Loaded in Maple (AMS 1, slots 1..2)
    { id: "sp-forest-1", reagent_id: "pinespool-pla-matte", color: "Forest Green", hex: "#2E7D4F", weight_g: 1000, spool_weight_g: 210, remaining_g: 780, opened: "2026-12-02", location: { companion: "maple", feed: "ams", slot: 1 } },
    { id: "sp-white-2", reagent_id: "pinespool-pla-matte", color: "Warm White", hex: "#F4F1EA", weight_g: 1000, spool_weight_g: 210, remaining_g: 640, opened: "2026-11-28", location: { companion: "maple", feed: "ams", slot: 2 } },
    // Top Shelf (Shelf Rack) — 3 spools
    { id: "sp-terracotta-3", reagent_id: "pinespool-pla-matte", color: "Terracotta", hex: "#C95B3C", weight_g: 1000, spool_weight_g: 210, remaining_g: 850, opened: "2026-12-08", location: { place: "shelf-top" } },
    { id: "sp-charcoal-4", reagent_id: "pinespool-pla-matte", color: "Matte Charcoal", hex: "#2C3036", weight_g: 1000, spool_weight_g: 210, remaining_g: 510, opened: "2026-11-19", location: { place: "shelf-top" } },
    { id: "sp-orange-7", reagent_id: "pinespool-pla-basic", color: "Signal Orange", hex: "#E86A17", weight_g: 1000, spool_weight_g: 200, remaining_g: 430, opened: "2026-11-14", location: { place: "shelf-top" } },
    // Loaded in Birch (ACE Feeder, slots 1..2)
    { id: "sp-sage-5", reagent_id: "clearview-petg", color: "Sage", hex: "#6B9080", weight_g: 1000, spool_weight_g: 220, remaining_g: 720, opened: "2026-12-05", dried: "2026-12-18", location: { companion: "birch", feed: "feeder", slot: 1 } },
    { id: "sp-cobalt-6", reagent_id: "clearview-petg", color: "Cobalt Blue", hex: "#2A62B6", weight_g: 1000, spool_weight_g: 220, remaining_g: 890, opened: "2026-12-12", dried: "2026-12-18", location: { companion: "birch", feed: "feeder", slot: 2 } },
    // Loaded in Cedar (holder, slot 1) — low spool
    { id: "sp-mustard-9", reagent_id: "pinespool-pla-basic", color: "Mustard Yellow", hex: "#D9A426", weight_g: 1000, spool_weight_g: 200, remaining_g: 120, opened: "2026-10-20", location: { companion: "cedar", feed: "holder", slot: 1 }, notes: "Running low — good for small clips." },
    // Dry Box A — 2 spools (TPU + low PETG)
    { id: "sp-tpu-8", reagent_id: "flexcore-tpu-95a", color: "Clear Natural", hex: "#D9E2EC", weight_g: 500, spool_weight_g: 180, remaining_g: 360, opened: "2026-12-01", dried: "2026-12-19", location: { place: "drybox-a" } },
    { id: "sp-slate-10", reagent_id: "clearview-petg", color: "Slate Blue", hex: "#4A6572", weight_g: 1000, spool_weight_g: 220, remaining_g: 95, opened: "2026-10-08", dried: "2026-12-10", location: { place: "drybox-a" }, notes: "Low PETG spool kept dry." },
    // Bottom Shelf (Shelf Rack) — 2 spools
    { id: "sp-rose-11", reagent_id: "pinespool-pla-matte", color: "Dusty Rose", hex: "#C47A8A", weight_g: 1000, spool_weight_g: 210, remaining_g: 145, opened: "2026-11-02", location: { place: "shelf-bottom" } },
    { id: "sp-copper-12", reagent_id: "silkline-pla", color: "Copper Silk", hex: "#B87333", weight_g: 1000, spool_weight_g: 210, remaining_g: 1000, added: "2026-12-15", location: { place: "shelf-bottom" } },
  ];
}

export function createDemoVaultStore(): VaultStore {
  return {
    id: "demo",
    location: "library",
    path: "Maker Workshop/models",
    default_path: "Maker Workshop/models",
    ready: true,
    reason: null,
    problem: null,
    device: "demo",
    categories: [
      { name: "Organization", folder: "organization", subs: [{ name: "Desk", folder: "desk" }] },
      { name: "Home & Garden", folder: "home-garden", subs: [{ name: "Planters", folder: "planters" }] },
      { name: "Tools", folder: "tools", subs: [{ name: "Calibration", folder: "calibration" }] },
    ],
  };
}

export function createDemoArtifacts(): Artifact[] {
  const descriptions: Record<string, string> = {
    "cable-clip": "Compact snap-fit desk cable clip that holds up to three USB-C cords cleanly along a shelf edge. Prints without supports.",
    "herb-planter": "Fluted 12-rib tabletop planter designed for kitchen herbs. Watertight in PETG with 3 perimeters.",
    "desk-caddy": "Twin-chamber hexagonal organizer for calipers, hex keys, and pens. Prints flat with zero supports.",
    "cal-cube": "Chamfered 24 mm calibration cube with a recessed top cross for quick dimensional checks.",
  };
  const categories: Record<string, [string, string, string[]]> = {
    "cable-clip": ["organization", "desk", ["desk", "practical", "no-supports"]],
    "herb-planter": ["home-garden", "planters", ["planter", "petg", "decor"]],
    "desk-caddy": ["organization", "desk", ["organizer", "workshop", "tested"]],
    "cal-cube": ["tools", "calibration", ["calibration", "quick-print"]],
  };
  return DEMO_SAMPLE_MODELS.map((m, idx) => {
    const [category, subcategory, tags] = categories[m.id];
    return {
      id: m.id,
      title: m.title,
      description: descriptions[m.id],
      tags,
      ownership: "personal",
      category,
      subcategory,
      store: "demo",
      folder: `personal/${category}/${subcategory}/${m.id}`,
      source: {
        kind: "3mf",
        original_name: m.file,
        designer: "SpoolBook Demo Studio",
        license: "CC0-1.0",
      },
      cover: `images/${m.id}-cover.svg`,
      files: [
        {
          path: `sliced/${m.file}`,
          role: "sliced",
          size: 48_000 + idx * 12_000,
          sha256: `demo-${m.id}`,
          sliced: {
            printer: "Loom 256",
            nozzle: 0.4,
            plate: 1,
            time_s: m.durationSec,
            total_g: m.grams,
          },
        },
      ],
      plates: 1,
      objects: [m.title],
      created_at: `2026-12-${12 + idx}T14:00:00Z`,
    };
  });
}

export function createDemoPrints(): PrintRecord[] {
  return [
    {
      id: "demo-print-cable-clip",
      companion: "maple",
      status: "completed",
      start: "2026-12-22T15:10:00Z",
      end: "2026-12-22T15:52:00Z",
      file: "Desk_Cable_Clip_PLA.gcode",
      print_s: 2520,
      used_g: 18.4,
      verdict: "good",
      source: "spoolbook",
      note: "Clean snap fit on the first try.",
      settled: true,
    },
    {
      id: "demo-print-desk-caddy",
      companion: "birch",
      status: "completed",
      start: "2026-12-21T18:00:00Z",
      end: "2026-12-21T20:15:00Z",
      file: "Hex_Desk_Caddy_PLA.gcode",
      print_s: 8100,
      used_g: 54.0,
      verdict: "good",
      source: "spoolbook",
      note: "Terracotta matte hides layer lines well.",
      settled: true,
    },
    {
      id: "demo-print-cal-cube",
      companion: "maple",
      status: "cancelled",
      start: "2026-12-20T11:20:00Z",
      end: "2026-12-20T11:32:00Z",
      file: "Bench_Calibration_Cube_PLA.gcode",
      print_s: 720,
      used_g: 5.8,
      verdict: "failed",
      reasons: ["process:Wrong file or plate"],
      source: "spoolbook",
      note: "Stopped halfway to switch filament.",
      settled: true,
    },
  ];
}

export function createDemoMedia(): MediaItem[] {
  return [
    {
      path: "media/maple/2026/demo-cable-clip-finished.svg",
      kind: "picture",
      role: "finished",
      taken_at: "2026-12-22T15:52:00Z",
      status: "finished",
      plate: "Textured PEI",
      companion: "maple",
      file: "Desk_Cable_Clip_PLA.gcode",
      print_id: "demo-print-cable-clip",
      model_id: "cable-clip",
      favourite: true,
    },
    {
      path: "media/birch/2026/demo-desk-caddy-finished.svg",
      kind: "picture",
      role: "finished",
      taken_at: "2026-12-21T20:15:00Z",
      status: "finished",
      plate: "Textured PEI",
      companion: "birch",
      file: "Hex_Desk_Caddy_PLA.gcode",
      print_id: "demo-print-desk-caddy",
      model_id: "desk-caddy",
      favourite: false,
    },
    {
      path: "media/maple/2026/demo-cal-cube-cancelled.svg",
      kind: "picture",
      role: "finished",
      taken_at: "2026-12-20T11:32:00Z",
      status: "cancelled",
      plate: "Textured PEI",
      companion: "maple",
      file: "Bench_Calibration_Cube_PLA.gcode",
      print_id: "demo-print-cal-cube",
      model_id: "cal-cube",
      favourite: false,
    },
  ];
}

export function createDemoSettings(): (StashSettings | LabelSettings)[] {
  return [
    {
      id: "stash",
      inventory: "spools",
      currency: "USD",
      low_pct: 15,
    },
    {
      id: "labels",
      address: "maker-workshop.local",
      layout: "avery-5224",
      sheets: [
        {
          id: "s-demo-spools",
          name: "Workshop spool stickers",
          created: "2026-12-12T10:30:00Z",
          codes: ["k7q2mx", "m4p8tn", "r9v3wk", "h6n5yb", "t2c7df", "w8j4zp", "x3b9qr", "p5g6vn"],
          variants: [
            {
              id: "v-demo-spools-1",
              layout: "avery-5224",
              skip: 0,
              printed: ["2026-12-12T10:35:00Z"],
            },
          ],
        },
        {
          id: "s-demo-places",
          name: "Shelves and dry box",
          created: "2026-12-16T15:00:00Z",
          codes: ["d4f8hk", "f6m2np", "g9r3st", "n8w5xy"],
          variants: [
            {
              id: "v-demo-places-1",
              layout: "avery-5366",
              skip: 0,
            },
          ],
        },
      ],
    },
  ];
}

export function createDemoLabels(): LabelRecord[] {
  const printedAt = "2026-12-12T10:35:00Z";
  const addr = "maker-workshop.local";
  return [
    // Sheet 1: Workshop spool stickers (5 linked to spools, 3 blank)
    { id: "k7q2mx", created: "2026-12-12", target: { kind: "spool", id: "sp-forest-1" }, printed: [{ at: printedAt, address: addr, layout: "avery-5224", sheet: "s-demo-spools" }] },
    { id: "m4p8tn", created: "2026-12-12", target: { kind: "spool", id: "sp-white-2" }, printed: [{ at: printedAt, address: addr, layout: "avery-5224", sheet: "s-demo-spools" }] },
    { id: "r9v3wk", created: "2026-12-12", target: { kind: "spool", id: "sp-terracotta-3" }, printed: [{ at: printedAt, address: addr, layout: "avery-5224", sheet: "s-demo-spools" }] },
    { id: "h6n5yb", created: "2026-12-12", target: { kind: "spool", id: "sp-sage-5" }, printed: [{ at: printedAt, address: addr, layout: "avery-5224", sheet: "s-demo-spools" }] },
    { id: "t2c7df", created: "2026-12-12", target: { kind: "spool", id: "sp-slate-10" }, printed: [{ at: printedAt, address: addr, layout: "avery-5224", sheet: "s-demo-spools" }] },
    { id: "w8j4zp", created: "2026-12-12", printed: [{ at: printedAt, address: addr, layout: "avery-5224", sheet: "s-demo-spools" }] },
    { id: "x3b9qr", created: "2026-12-12", printed: [{ at: printedAt, address: addr, layout: "avery-5224", sheet: "s-demo-spools" }] },
    { id: "p5g6vn", created: "2026-12-12", printed: [{ at: printedAt, address: addr, layout: "avery-5224", sheet: "s-demo-spools" }] },
    // Sheet 2: Shelves and dry box (4 linked to locations, not printed yet)
    { id: "d4f8hk", created: "2026-12-16", target: { kind: "place", id: "shelf-top" } },
    { id: "f6m2np", created: "2026-12-16", target: { kind: "place", id: "shelf-bottom" } },
    { id: "g9r3st", created: "2026-12-16", target: { kind: "place", id: "drybox-a" } },
    { id: "n8w5xy", created: "2026-12-16", target: { kind: "place", id: "corner-printers" } },
  ];
}

export function createDemoNotices(): Notice[] {
  return [
    {
      id: "demo-low-slate",
      kind: "spool_low",
      level: "warning",
      title: "Slate Blue PETG is running low",
      text: "95 g left on the spool in Dry Box A (10%).",
      at: "2026-12-22T16:00:00Z",
      mode: "condition",
      about: { spool: "sp-slate-10" },
      link: { page: "stash", focus: "sp-slate-10", label: "View spool" },
    },
  ];
}

export function createDemoMaintenance(): Maintenance[] {
  return [
    {
      id: "maint-maple-rails",
      schema: 1,
      companion: "maple",
      task: "Wipe and lubricate X/Y rails",
      every: { hours: 100, days: 30 },
      created_at: "2026-11-01T10:00:00Z",
      last_done: { at: "2026-12-05T10:00:00Z", by: "Demo" },
      source: "recommended",
    },
  ];
}

export function createDemoNotes(): NoteRecord[] {
  return [
    {
      id: "note-demo-welcome",
      schema: 1,
      kind: "note",
      title: "Welcome to the SpoolBook demo",
      body: "Try opening **Maple** in Printers to start a sample print, pause or stop it, and watch filament deduct automatically when it finishes.",
      tags: ["demo"],
      visibility: "private",
      pinned: true,
      created_at: "2026-12-20T12:00:00Z",
    },
  ];
}
