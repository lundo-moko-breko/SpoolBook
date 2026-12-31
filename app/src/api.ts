import { demoBackend } from "@demo-backend";
import type { CheckReport, SentReport } from "./tester.pure";
import type { RangeSource } from "./gcodeView/zip";
import { classifyHubPingResponse, validatePairingLink, type HubLinkErrorPayload } from "./hubLink.pure";
import { hubRoute, NOT_WHILE_JOINED } from "./hubRoutes.pure";
import type { HubPorts, HubPortsChange, PortCheckResult } from "./servicePorts.pure";
import type { AddedPreset, AddedRef, Artifact, BackgroundHub, HubCert, HubCertInfo, BleHeardResponse, BleHeardSensor, BleSensorRecord, BleSettings, CameraHealth, CastPlan, Catalog, Companion, DeliveryLogEntry, DonateStatus, EaseCurve, ExportJobStatus, ExportOptions, FamiliarReport, FilamentIn, FilamentPresetDetail, FilamentPresetRow, ForwardDestination, ForwardDestStatus, HomebridgeStatus, HubLink, HubLinkPreview, HubStatus, InOutDone, KeepAwake, LibraryLook, LibraryMoveCheck, LibraryMoveStatus, Live, LiveEntry, LiveTimelapseStatus, Loaded, MediaDownloadToken, MediaFilter, MediaItem, MediaTimelapse, MediaVideoInfo, ModelTrashManifest, NetFind, NetworkSettings, NotificationSettings, NotificationView, NotifyLastResult, PermissionGroup, PhoneNotifyInfo, PlateCheckResult, PlateWatch, PresetKind, PrinterJob, PrinterWatchInfo, PrintPicture, ProjectInfo, ProjectBed, ProjectMesh, ProjectSheet, ProjectView, QueueChoices, QueuedJob, RecipeIn, KeepSettings, ComparePicks, ProjectCompare, RecipePresetRow, RecordKind, RelinkPrompt, ScryingRoute, SensorNow, SensorReading, SlicedFile, SlicerAccount, SlicerConnection, SlicerInfo, SlicerPresets, SlicerStandards, SliceStatus, SlotMap, StandardPreset, Status, StoredRecord, SyncLane, TrashItem, TrashListResponse, TrendSample, UpdateStatus, ValueSource, VaultCategory, VaultDraft, VaultFile, VaultFileLocateResult, VaultInspect, VaultMesh, VaultPart, VaultPlan, VaultStore, VaultStoreCheck, VaultWatcher, VaultWatchers, VaultWork, VideoQuality, WatchArea, WatcherPreviewRow, WatchSensitivity, WatchStatus, WatchTest } from "./types";

// Inside the desktop app we talk to Rust. In a plain browser (`npm run dev`
// without Tauri) we fall back to a preview that keeps your records in memory,
// so the UI can be worked on quickly; see vite.config.ts.
// On a phone or tablet the page comes from a Hub (spec §6e), which marks it,
// and the same commands go over HTTPS with this device's pairing token.
// In the standalone demo build (`npm run build:demo`), `__SPOOLBOOK_DEMO__` is
// true and all calls stay in memory with zero network traffic.
export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export const inDemo = typeof __SPOOLBOOK_DEMO__ !== "undefined" && __SPOOLBOOK_DEMO__;
// A built app outside the desktop window can only have come from a Hub (unless
// it is the standalone demo build); the browser preview is always the dev server.
export const inHub = !inTauri && !inDemo && (import.meta.env.PROD || (typeof document !== "undefined" && !!document.querySelector('meta[name="spoolbook-hub"]')));

const TOKEN_KEY = "spoolbook.hub.token";

/**
 * Opened from a wall link (Hub address + "#wall&t=<key>", made on the computer):
 * keeps the view-only key, takes it out of the address bar, and the app opens
 * All cameras full screen. A bookmark of the plain "#wall" address works after.
 */
export const wallLink: boolean = (() => {
  if (!inHub || typeof location === "undefined" || !location.hash.startsWith("#wall")) return false;
  const t = new URLSearchParams(location.hash.slice(1)).get("t");
  if (t) {
    try {
      localStorage.setItem(TOKEN_KEY, t);
    } catch {
      /* private window: works for this visit only */
    }
    const q = new URLSearchParams(location.hash.slice(1));
    q.delete("t");
    history.replaceState(null, "", `${location.pathname}#${q.toString().replace(/^wall=/, "wall")}`);
  }
  return true;
})();
let bridgeKey: string | null = null;
/**
 * The printer page a slicer shows in its Device tab: `/p/<printer-id>/ui`,
 * served by the Hub's slicer bridge, with the printer's slicer key after the
 * # (`#k=<key>`). The key is kept for this page and taken out of the address.
 */
export const bridgePrinter: string | null = (() => {
  if (!inHub || typeof location === "undefined") return null;
  const m = location.pathname.match(/^\/p\/([A-Za-z0-9_-]+)(?:\/ui)?\/?$/);
  if (!m) return null;
  const k = new URLSearchParams(location.hash.slice(1)).get("k");
  if (k) {
    try {
      localStorage.setItem(TOKEN_KEY, k);
    } catch {
      /* private window: this visit only */
    }
    bridgeKey = k;
    history.replaceState(null, "", location.pathname);
  }
  return m[1];
})();
export function hubToken(): string | null {
  if (bridgeKey) return bridgeKey;
  try {
    const t = localStorage.getItem(TOKEN_KEY);
    if (t) return t;
  } catch {
    /* private window */
  }
  // The iPhone app keeps the token in the keychain, so it works at any of the Hub's addresses.
  return (window as unknown as { spoolbookNative?: { token?: string } }).spoolbookNative?.token ?? null;
}

/** Thrown when this phone isn't paired, so the app can show the pairing page. */
export class NotPaired extends Error {}

/** Whether this phone can reach its Hub right now, from every call and a light ping. */
export type HubLinkState = { state: "checking" | "online" | "offline" | "not_paired"; at?: number; error?: string };
let link: HubLinkState = { state: "checking" };
const linkListeners = new Set<(l: HubLinkState) => void>();
export const hubLink = () => link;
export function onHubLink(f: (l: HubLinkState) => void): () => void {
  linkListeners.add(f);
  return () => linkListeners.delete(f);
}
function setLink(l: HubLinkState) {
  if (l.state === link.state && l.error === link.error && l.state !== "online") return;
  link = l;
  for (const f of linkListeners) f(l);
}
/** A call timed out: if the Hub still answers a ping, the page's connections are stuck, so start over. */
async function noteStuck() {
  stuck += 1;
  if (stuck >= 2 && (await pingHub())) reconnectHub();
}

/**
 * The network changed (Wi-Fi, cellular, Tailscale) or the app came back to the
 * front: cancel calls stuck on the old connections and check the Hub again.
 * If it can't be reached, reopen it from scratch.
 */
export async function refreshHub(): Promise<boolean> {
  for (const c of inflight) c.abort();
  inflight.clear();
  setLink({ state: "checking", at: link.at });
  const ok = await pingHub();
  if (!ok) setTimeout(() => { pingHub().then((again) => { if (!again) reconnectHub(); }); }, 3000);
  return ok;
}

/** Start the connection over: the iPhone app finds the address that answers now and opens a new page; a browser reloads. */
export function reconnectHub() {
  for (const c of inflight) c.abort();
  inflight.clear();
  stuck = 0;
  const native = (window as unknown as { spoolbookNative?: { reconnect?(): Promise<boolean> } }).spoolbookNative;
  if (native?.reconnect) native.reconnect().catch(() => location.reload());
  else location.reload();
}

if (inHub && typeof window !== "undefined") {
  window.addEventListener("spoolbook-network", () => { refreshHub(); });
}

/** Asks the Hub if it's there (a tiny request), and updates the link state. */
export async function pingHub(): Promise<boolean> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    const res = await fetch("/api/hub", { headers: { Authorization: `Bearer ${hubToken() ?? ""}` }, cache: "no-store", signal: ctl.signal });
    clearTimeout(t);
    const body = (await res.json().catch(() => ({}))) as { paired?: boolean; error?: string };
    const verdict = classifyHubPingResponse(res.status, body);
    if (verdict === "not_paired") {
      setLink({ state: "not_paired", at: link.at, error: body.error ?? "This device isn't paired with the Hub." });
      return false;
    }
    if (verdict !== "online") throw new Error(`The Hub said ${res.status}`);
    setLink({ state: "online", at: Date.now() });
    return true;
  } catch (e) {
    setLink({ state: "offline", at: link.at, error: e instanceof Error && e.name === "AbortError" ? "No answer" : String(e).replace(/^\w*Error: /, "") });
    return false;
  }
}

/** Calls to the Hub still waiting for an answer; a network change cancels them. */
const inflight = new Set<AbortController>();
/** Slow commands (big reads, slicer work) get longer before we call them stuck. */
const SLOW = /^(load_|list_|cast|open_|transmogrify|pull|scan|save_records|find_)/;
/** Work the Hub does for a phone that can take minutes (the slicer orienting parts, building a project). */
const VERY_SLOW = /^(vault_make_project|vault_parts_project|vault_step_rebuild|slicer_open_project)$/;
/** Calls that timed out in a row although the Hub answered a ping: the page's connections are stuck. */
let stuck = 0;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (inHub) {
    let res: Response;
    const ctl = new AbortController();
    inflight.add(ctl);
    const t = setTimeout(() => ctl.abort(new DOMException("timeout", "TimeoutError")), VERY_SLOW.test(cmd) ? 600000 : SLOW.test(cmd) ? 90000 : 25000);
    try {
      res = await fetch(`/api/call/${cmd}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${hubToken() ?? ""}` },
        body: JSON.stringify(args ?? {}),
        cache: "no-store",
        signal: ctl.signal,
      });
    } catch (e) {
      const timedOut = ctl.signal.reason instanceof DOMException && ctl.signal.reason.name === "TimeoutError";
      setLink({ state: "offline", at: link.at, error: timedOut ? "No answer" : String(e).replace(/^\w*Error: /, "") });
      if (timedOut) noteStuck();
      throw new Error("Can't reach the Hub right now. Check that the computer running it is on, and that this phone is on the same network.");
    } finally {
      clearTimeout(t);
      inflight.delete(ctl);
    }
    stuck = 0;
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) {
      const msg = body.error ?? "This device isn't paired with the Hub.";
      setLink({ state: "not_paired", at: link.at, error: msg });
      throw new NotPaired(msg);
    }
    setLink({ state: "online", at: Date.now() });
    if (!res.ok) throw new Error(body.error ?? `The Hub said ${res.status}`);
    return body as T;
  }
  return desktop<T>(cmd, args, cmd, args);
}

/** Whether this computer gets its library from a Hub. Asked once, then kept up to date by connecting and disconnecting. */
let joined: Promise<boolean> | null = null;
const isJoined = () => (joined ??= import("@tauri-apps/api/core").then(({ invoke }) => invoke<boolean>("hub_link_joined")).catch((e) => ((joined = null), Promise.reject(e))));
/** Whether this window shows a Hub on another computer. */
export const onJoinedComputer = async () => (inTauri ? await isJoined() : !inHub && !inDemo && previewHubLink.mode === "hub");
const noteJoined = (l: HubLink): HubLink => ((joined = Promise.resolve(l.mode === "hub")), l);

/** Something from the Hub this computer joined, with the errors a phone would get. */
async function fromHub<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    const v = await invoke<T>(cmd, args);
    setLink({ state: "online", at: Date.now() });
    return v;
  } catch (e) {
    const { code, message } = (e ?? {}) as Partial<HubLinkErrorPayload>;
    if (code === "not_paired") {
      setLink({ state: "not_paired", at: link.at, error: message });
      throw new Error(message ?? "This computer is no longer paired with the Hub.");
    }
    if (code === "unreachable") {
      setLink({ state: "offline", at: link.at, error: message });
      throw new Error("Can't reach the Hub right now. Check that the computer running it is on, and that this computer is on the same network.");
    }
    throw new Error(message ?? String(e));
  }
}

/** One command from the app's window: to this computer, or to the Hub it joined. */
async function desktop<T>(cmd: string, args: Record<string, unknown> | undefined, tauriCmd: string, tauriArgs: Record<string, unknown> | undefined): Promise<T> {
  const route = hubRoute(cmd);
  if (route !== "here" && (await isJoined())) {
    if (route === "refused") throw new Error(NOT_WHILE_JOINED);
    return fromHub<T>("hub_link_call", { cmd, args: args ?? {} });
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(tauriCmd, tauriArgs);
}

/** Bytes from the Hub this computer joined, and how big the whole file is. */
async function hubBytes(path: string, from?: number, to?: number): Promise<{ size: number; bytes: Uint8Array }> {
  const b = await fromHub<ArrayBuffer>("hub_link_bytes", { path, from: from ?? null, to: to ?? null });
  const v = new DataView(b);
  return { size: v.getUint32(0, true) + v.getUint32(4, true) * 2 ** 32, bytes: new Uint8Array(b, 8) };
}

/** A made-up check, for the browser preview. */
function previewCheck(maker: string, model: string): CheckReport {
  return {
    format: 1, app: "0.5.0", os: "macos", maker, model, family: "moonraker", supported: true,
    live: { online: true, state: "printing", progress: 0.42, temps: [{ name: "nozzle", actual: 214.8, target: 215 }, { name: "bed", actual: 60.1, target: 60 }], slots: [{ index: 0, status: "loaded", material: "PLA" }, { index: 1, status: "empty" }], camera: false },
    sections: [
      { id: "ports", title: "Ways to connect that are open", ok: true, data: [{ port: 80, usual_use: "Web page" }, { port: 7125, usual_use: "Moonraker" }] },
      { id: "moonraker-info", title: "Klipper: version and state", ok: true, data: { status: 200, body: { result: { state: "ready", hostname: "(hidden)", software_version: "v0.12.0-85-gd785b396" } } } },
      { id: "moonraker-cameras", title: "Moonraker: cameras", ok: false, data: "No readable answer." },
    ],
  };
}

const remote = inTauri || inHub;

/** Vault commands: one Tauri command on the desktop, the command's own name on the Hub. */
async function vcall<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (inHub) return call<T>(cmd, args);
  if (!inTauri) throw new Error("This needs the desktop app.");
  return desktop<T>(cmd, args, "vault", { cmd, args: args ?? {} });
}

/** Camera watching: one Tauri command on the desktop, the command's own name on the Hub. */
async function wcall<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (inHub) return call<T>(cmd, args);
  return desktop<T>(cmd, args, "watch", { cmd, args: args ?? {} });
}

// Browser preview: watching on, one printer watching and one with an alert, so the pages can be worked on.
let previewWatch: WatchStatus = {
  settings: { on: true, every_secs: 10, sensitivity: "normal", plate_check: true, finished_picture: true, phone_media_delete: false, timelapse_ease_secs: 3, timelapse_ease_curve: "normal", timelapse_hold_secs: 1.5 },
  runner: { device: "preview", name: "Preview Mac", at: new Date().toISOString(), model: "ready", done: 0, total: 0, ms_per_picture: 380, capacity: 13, watching: 3 },
  model: { id: "obico-2026-11-23", size: 202223918, credit: "Obico (TheSpaghettiDetective/obico-server)", license: "AGPL-3.0" },
  device: "preview",
  runs_here: true,
  runs_on: "preview",
  hub: null,
  printers: [],
};

let previewSlice: (SliceStatus & { at: number }) | null = null;

const WATCH_TOKENS = ["FilenameNoExt", "FilenameWithExt", "Ext", "Folder", "Category", "Subcategory", "Ownership", "WatcherName", "IngestDate", "IngestDateTime", "IngestTime", "Counter"];
let previewWatchers: VaultWatcher[] = [
  { id: "downloads-1a2b", name: "Downloads", folders: { hub: "/Users/you/Downloads" }, runs_on: "hub", paused: false, subfolders: false, types: ["3mf", "stl", "step", "stp"], group: "file", mode: "move", settle_secs: 10, poll_secs: 30, duplicates: "skip", ownership: "personal", category: "", tags: [], review: true, pattern: "[Sidecar:title|FilenameNoExt]", project: "plate", taken: 12, last_taken_at: new Date(Date.now() - 3600e3).toISOString(), problems: [{ path: "broken.3mf", message: "That .3mf couldn't be read.", at: new Date(Date.now() - 7200e3).toISOString(), moved_to: "_spoolbook-failed/broken.3mf" }], recent: [], runs_here: false, folder_here: null, state: "elsewhere", status: null },
  { id: "kits-9f3e", name: "Sample kits", folders: { hub: "/Models/Incoming/Kits" }, runs_on: "hub", paused: true, subfolders: false, types: ["stl", "zip"], group: "folder", mode: "copy", settle_secs: 30, poll_secs: 60, duplicates: "skip", ownership: "personal", category: "art", subcategory: "figures", tags: ["kit"], review: true, pattern: "[Category]-[FilenameNoExt]_watch", project: "none", taken: 3, recent: [], runs_here: false, folder_here: null, state: "paused", status: null },
];

// Browser preview: a store and a few models, so the Vault page can be worked on.
const previewModelFolderMode = !remote && typeof location !== "undefined" ? new URLSearchParams(location.search).get("preview_model_folder") : null;
let previewStore: VaultStore = {
  id: "preview",
  location: previewModelFolderMode === "not_set_here" || previewModelFolderMode === "prompt" ? "elsewhere" : "library",
  path: previewModelFolderMode === "not_set_here" || previewModelFolderMode === "prompt" ? "" : "~/SpoolBook/models",
  default_path: "~/SpoolBook/models",
  ready: !(previewModelFolderMode === "not_set_here" || previewModelFolderMode === "prompt"),
  reason: previewModelFolderMode === "not_set_here" || previewModelFolderMode === "prompt" ? "not_set_here" : null,
  problem: previewModelFolderMode === "not_set_here" || previewModelFolderMode === "prompt" ? "This library keeps its models in a separate folder. Tell SpoolBook where that folder is on this computer." : null,
  device: "preview",
  categories: [
    { name: "Tools", folder: "tools", subs: [{ name: "3D printer tools", folder: "3d-printer-tools" }, { name: "Jigs", folder: "jigs" }] },
    { name: "Home and decor", folder: "home-and-decor", subs: [{ name: "Organization", folder: "organization" }, { name: "Kitchen", folder: "kitchen" }] },
    { name: "Art", folder: "art", subs: [{ name: "Figures", folder: "figures" }] },
    { name: "Toys and games", folder: "toys-and-games", subs: [] },
    { name: "Other", folder: "other", subs: [] },
  ],
};
const previewFile = (path: string, role: string, size = 900_000): VaultFile => ({ path, role, size, sha256: "0".repeat(64) });
let previewArtifacts: Artifact[] = [
  { id: "swing-bin", title: "Swing Bin", description: "A stackable bin with a swinging front. 🧩\nPrints without supports on any textured PEI bed. ✨\n\nRecommended settings:\n- 0.20 mm layer height, 3 walls, 15% gyroid infill\n- PLA or PETG both work great for the hinge pins\n- Keep seam aligned to the back corner for a clean front face\n\nAssembly guide and remix files (https://models.example.test/en/models/12345-stackable-swing-bin-organizer-with-reinforced-hinges-and-modular-labels?ref=spoolbook_preview_long_query_param_0123456789abcdef).\n\nChange log:\n- r2: Thicker hinge pins for smoother swing action 🖨️\n- r3: Added 150 mm tall variant for larger hardware and spools\n- Tip: Lightly chamfer the bottom edge if printing with a brim.", tags: ["multicolor", "tested"], ownership: "personal", category: "home-and-decor", subcategory: "organization", store: "preview", folder: "personal/home-and-decor/organization/swing-bin", source: { kind: "3mf", original_name: "Swing_Bin.3mf", url: "https://makerworld.com/en/models/12345", designer: "Lundo", license: "CC-BY-4.0" }, cover: "images/cover.png", files: [previewFile("swing-bin.3mf", "base", 3_400_000), previewFile("swing-bin_r1.3mf", "revision", 3_300_000), previewFile("swing-bin_tall.3mf", "variant", 3_600_000), previewFile("images/cover.png", "image", 90_000), previewFile("images/photo-1.jpg", "image", 400_000)], branches: { main: "r2", tall: "r3" }, revisions: [{ id: "r1", branch: "main", parents: [], file: "swing-bin_r1.3mf", sha256: "a", created_at: "2026-12-10T15:00:00Z" }, { id: "r2", branch: "main", parents: ["r1"], file: "swing-bin.3mf", sha256: "b", notes: "Thicker hinge pins", created_at: "2026-12-12T18:20:00Z" }, { id: "r3", branch: "tall", parents: ["r2"], file: "swing-bin_tall.3mf", sha256: "c", notes: "150 mm tall", created_at: "2026-12-13T02:10:00Z" }], plates: 2, objects: ["Bin body", "Front"], created_at: "2026-12-10T15:00:00Z", updated_at: "2026-12-13T02:10:00Z", print_pictures: [{ path: "media/kobra/2026/20261222-143000-finished.jpg", favourite: true, crop: [0.1, 0.1, 0.8, 0.8] }] },
  { id: "dragon-kit", title: "Dragon Kit", tags: ["kit", "gift"], ownership: "personal", category: "art", subcategory: "figures", genre: "Fantasy", universe: "D&D", scale: "75 mm", kind: "Kit", store: "preview", folder: "personal/art/figures/dragon-kit", source: { kind: "folder", original_name: "Dragon Kit" }, cover: "source/render.png", files: [previewFile("source/Head/head_01.stl", "model"), previewFile("source/Head/horn_l.stl", "model"), previewFile("source/Head/horn_r.stl", "model"), previewFile("source/Body/torso.stl", "model", 12_000_000), previewFile("source/Body/Left arm/arm.stl", "model"), previewFile("source/Assembly guide.pdf", "doc", 2_000_000), previewFile("source/render.png", "image")], parts: [{ path: "source/Head/head_01.stl", name: "head_01", group: "Head", qty: 1 }, { path: "source/Head/horn_l.stl", name: "horn_l", group: "Head", qty: 1 }, { path: "source/Head/horn_r.stl", name: "horn_r", group: "Head", qty: 1 }, { path: "source/Body/torso.stl", name: "torso", group: "Body", qty: 1 }, { path: "source/Body/Left arm/arm.stl", name: "arm", group: "Body/Left arm", qty: 2 }], created_at: "2026-12-11T15:00:00Z" },
  { id: "hex-key-holder", title: "Hex Key Holder", tags: ["workshop"], ownership: "personal", category: "tools", subcategory: "3d-printer-tools", store: "preview", folder: "personal/tools/3d-printer-tools/hex-key-holder", link: { paths: { other: "/Archive/Hex Key Holder" } }, source: { kind: "folder", original_name: "Hex Key Holder" }, files: [previewFile("hex.stl", "model")], parts: [{ path: "hex.stl", name: "hex", qty: 1 }], created_at: "2026-12-12T15:00:00Z" },
];
let previewTrashedModels: ModelTrashManifest[] = [];
const previewMedia: MediaItem[] = [
  { path: "media/kobra/2026/20261222-143000-finished.jpg", kind: "picture", role: "finished", taken_at: "2026-12-22T14:30:00Z", status: "finished", plate: "Textured PEI", companion: "kobra-s1-max", file: "Swing_Bin_plate_1.gcode.3mf", print_id: "pr-swing-1", model_id: "swing-bin", favourite: true },
  { path: "media/kobra/2026/20261222-140000-timelapse.json", kind: "timelapse", role: "timelapse", taken_at: "2026-12-22T14:00:00Z", ended_at: "2026-12-22T14:30:00Z", status: "finished", companion: "kobra-s1-max", file: "Swing_Bin_plate_1.gcode.3mf", print_id: "pr-swing-1", model_id: "swing-bin", frame_count: 90, first_frame: "media/kobra/2026/20261222-140000-timelapse/0001.jpg", last_frame: "media/kobra/2026/20261222-140000-timelapse/0090.jpg", interval_secs: 20, gaps: 0 },
  { path: "media/a1/2026/20261221-191500-finished.jpg", kind: "picture", role: "finished", taken_at: "2026-12-21T19:15:00Z", status: "cancelled", plate: "Smooth PEI", companion: "bambu-a1", file: "Swing_Bin_plate_2.gcode.3mf", print_id: "pr-swing-2", model_id: "swing-bin", favourite: false },
];
const previewExportJobs = new Map<string, { path: string; startedAt: number; total: number; cancelled: boolean }>();
const previewLiveTimelapse = new Map<string, LiveTimelapseStatus>();
/** A placeholder picture for the browser preview. */
function previewPicture(seed: string): string {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480"><rect width="480" height="480" fill="hsl(${h} 35% 88%)"/><path d="M140 330 240 140 340 330z" fill="hsl(${h} 45% 55%)"/><circle cx="240" cy="300" r="60" fill="hsl(${(h + 40) % 360} 45% 45%)"/></svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

async function preview<T>(file: string, fallback?: T): Promise<T> {
  const res = await fetch(`/__preview/${file}`);
  if (!res.ok) {
    if (fallback !== undefined) return fallback;
    throw new Error(`Preview data missing (${file}). Run the app with \`npm run tauri dev\`.`);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new Error(`Preview data ${file} isn't readable. If you opened this on a phone, reload the page from the Hub's address.`);
  }
}

// ---- browser preview: records kept in memory -----------------------------
const mem = new Map<string, StoredRecord<unknown>>();
let memLoading: Promise<void> | null = null;
const dirOf = (k: RecordKind) => ({ reagent: "reagents/", companion: "companions/", stash_filament: "stash/filaments/", spool: "stash/spools/", place: "stash/places/", setting: "settings/", label: "labels/", journal: "journal/", preset: "presets/", attunement: "attunements/", pack: "stash/packs/", print: "prints/", artifact: "artifacts/", watcher: "watchers/", notice: "notices/", alert_log: "alert-log/", ticket: "tickets/", maintenance: "maintenance/", note: "notes/", shopping_item: "shopping/" })[k];
function loadMem(): Promise<void> {
  if (inDemo) return Promise.resolve();
  // One shared load, so calls made in parallel all wait for the seed data.
  memLoading ??= seedMem();
  return memLoading;
}
async function seedMem() {
  if (inDemo) return;
  for (const [kind, file] of [["companion", "companions.json"], ["stash_filament", "stash.json"], ["spool", "spools.json"], ["place", "places.json"], ["setting", "settings.json"], ["label", "labels.json"], ["journal", "journal.json"], ["notice", "notices.json"], ["alert_log", "alert-log.json"], ["ticket", "tickets.json"], ["maintenance", "maintenance.json"], ["print", "prints.json"], ["note", "notes.json"]] as const) {
    const recs = await preview<{ id: string; at?: string }[]>(file, []);
    for (const r of recs) {
      const year = kind === "alert_log" && typeof r.at === "string" && /^\d{4}/.test(r.at) ? `${r.at.slice(0, 4)}/` : "";
      const p = `${dirOf(kind)}${year}${r.id}.json`;
      mem.set(p, { path: p, version: "1", record: r });
    }
  }
}

export const isPreview = !remote;
/** On the computer (the desktop app, or the browser preview), not a phone or demo. */
export const onComputer = !inHub && !inDemo;
const previewDrafts: VaultDraft[] = [
  { device: "d2", computer: "Workshop Laptop", file: "swing-bin.3mf", from: "swing-bin.3mf", size: 3_600_000, at: "2026-12-12T18:42:00Z", mine: false },
];
let previewHb: HomebridgeStatus["settings"] = null;
const PREVIEW_SENSORS: SensorNow[] = [
  { id: "homebridge:0E:AA:7", name: "Garage Sensor", maker: "Meross", model: "MS100", temperature_c: 18.4, humidity_pct: 41, battery_low: false },
  { id: "homebridge:0E:AA:12", name: "Dry Box Hygrometer", maker: "Xiaomi", model: "LYWSD03MMC", temperature_c: 20.1, humidity_pct: 16 },
];
let previewNetwork: NetworkSettings = { enabled: false, sweep: false, hidden: [] };
let previewSeen = false;
const previewFinds: NetFind[] = [
  { ip: "10.0.0.45", mac: "0c:8b:95:12:34:56", kind: "bambu", maker: "Bambu Lab", model_code: "N2S", name: "Shop A1", serial: "03919A0000000000", firmware: "01.04.00.00", ports: [], how: ["announced"], sure: true, key: "mac:0c:8b:95:12:34:56", t: "2026-12-05T03:00:00Z", by: ["This Mac"], hidden: false },
  { ip: "10.0.0.61", mac: "a4:c1:38:65:43:21", kind: "anycubic", maker: "Anycubic", ports: [9883, 18910], how: ["port check"], sure: false, key: "mac:a4:c1:38:65:43:21", t: "2026-12-05T03:00:00Z", by: ["This Mac"], hidden: false },
  { ip: "10.0.0.77", mac: "d8:3a:dd:11:22:33", kind: "moonraker", host: "sparkx-i8", ports: [7125, 4408], how: ["port check"], sure: true, key: "mac:d8:3a:dd:11:22:33", t: "2026-12-05T03:00:00Z", by: ["Garage Familiar"], hidden: false },
];
let previewFamiliars: FamiliarReport[] = [
  {
    id: "fam1",
    name: "Wall mini",
    t: new Date(Date.now() - 3 * 60_000).toISOString().replace(/\.\d+Z$/, "Z"),
    version: "0.1.0",
    os: "macos",
    modules: ["apple-home"],
    sensors: [{ id: "apple-home:5f1c-garage", name: "Garage · Meross Sensor", maker: "Meross", model: "MS100", temperature_c: 17.9, humidity_pct: 43 }],
    notes: [],
  },
];
const std = (slicer: string, kind: PresetKind, name: string, vendor: string, printer: string, extra: Partial<StandardPreset> = {}) => ({ slicer, kind, name, vendor, layer_height: null, nozzle: 0.4, printers: [printer], filament_type: null, filament_vendor: null, quality: null, ...extra });
const A1 = "Bambu Lab A1 0.4 nozzle";
const S1 = "Anycubic Kobra S1 Max 0.4 nozzle";
const previewStandards: (StandardPreset & { slicer: string })[] = [
  std("bambu-studio", "process", "0.08mm Extra Fine @BBL A1", "BBL", A1, { layer_height: 0.08, quality: "extra fine" }),
  std("bambu-studio", "process", "0.12mm Fine @BBL A1", "BBL", A1, { layer_height: 0.12, quality: "fine" }),
  std("bambu-studio", "process", "0.20mm Standard @BBL A1", "BBL", A1, { layer_height: 0.2, quality: "standard" }),
  std("bambu-studio", "process", "0.20mm Strength @BBL A1", "BBL", A1, { layer_height: 0.2, quality: "strength" }),
  std("bambu-studio", "process", "0.28mm Extra Draft @BBL A1", "BBL", A1, { layer_height: 0.28, quality: "extra draft" }),
  std("bambu-studio", "filament", "Bambu PLA Basic @BBL A1", "BBL", A1, { filament_type: "PLA", filament_vendor: "Bambu Lab" }),
  std("bambu-studio", "filament", "Generic PETG @BBL A1", "BBL", A1, { filament_type: "PETG", filament_vendor: "Generic" }),
  std("bambu-studio", "filament", "Generic PLA @BBL A1", "BBL", A1, { filament_type: "PLA", filament_vendor: "Generic" }),
  std("anycubic-slicer-next", "filament", "Anycubic PLA @Anycubic Kobra S1 Max", "Anycubic", S1, { filament_type: "PLA", filament_vendor: "Anycubic" }),
  std("bambu-studio", "filament", "SUNLU PETG @BBL A1", "BBL", A1, { filament_type: "PETG", filament_vendor: "SUNLU" }),
  std("bambu-studio", "machine", A1, "BBL", A1, { printers: [] }),
  std("anycubic-slicer-next", "process", "0.12mm Fine @Anycubic Kobra S1 Max", "Anycubic", S1, { layer_height: 0.12, quality: "fine" }),
  std("anycubic-slicer-next", "process", "0.20mm Standard @Anycubic Kobra S1 Max", "Anycubic", S1, { layer_height: 0.2, quality: "standard" }),
  std("anycubic-slicer-next", "process", "0.28mm Draft @Anycubic Kobra S1 Max", "Anycubic", S1, { layer_height: 0.28, quality: "draft" }),
  std("anycubic-slicer-next", "filament", "Anycubic PETG @Anycubic Kobra S1 Max", "Anycubic", S1, { filament_type: "PETG", filament_vendor: "Anycubic" }),
  std("anycubic-slicer-next", "filament", "Generic PETG @Anycubic Kobra S1 Max", "Anycubic", S1, { filament_type: "PETG", filament_vendor: "Generic" }),
  std("anycubic-slicer-next", "machine", S1, "Anycubic", S1, { printers: [] }),
];
const previewAdded: AddedPreset[] = [
  { slicer: "bambu-studio", slicer_name: "Bambu Studio", account: "default", kind: "filament", file: "SB · SUNLU PETG @BBL A1.json", name: "SB · SUNLU PETG @BBL A1", state: "same", at: "2026-12-07T20:11:00Z", spec_path: "reagent:sunlu-petg" },
  { slicer: "bambu-studio", slicer_name: "Bambu Studio", account: "default", kind: "filament", file: "SB · Inland PLA @BBL A1.json", name: "SB · Inland PLA @BBL A1", state: "changed", at: "2026-12-06T18:02:00Z", spec_path: "reagent:inland-pla" },
  { slicer: "bambu-studio", slicer_name: "Bambu Studio", account: "default", kind: "process", file: "SB · Easy support removal @Bambu Lab A1 0.4 nozzle.json", name: "SB · Easy support removal @Bambu Lab A1 0.4 nozzle", state: "same", at: "2026-12-08T01:20:00Z", spec_path: "recipe:easy-supports" },
  { slicer: "anycubic-slicer-next", slicer_name: "Anycubic Slicer Next", account: "default", kind: "filament", file: "SB · Anycubic PLA Basic @Anycubic Kobra S1 Max.json", name: "SB · Anycubic PLA Basic @Anycubic Kobra S1 Max", state: "missing", at: "2026-12-05T15:40:00Z", spec_path: "reagent:anycubic-pla-basic" },
];
const previewCast = new Set<string>();
const previewFound: { slicer: string; account: string; kind: PresetKind; name: string; file: string; inherits: string; hash: string; values: Record<string, unknown> }[] = [
  { slicer: "bambu-studio", account: "default", kind: "filament" as PresetKind, name: "Inland PLA @BBL A1", file: "Inland PLA @BBL A1.json", inherits: "Generic PLA @BBL A1", hash: "a1", values: { filament_max_volumetric_speed: ["24"], textured_plate_temp: ["60"], filament_cost: ["18"] } },
  { slicer: "bambu-studio", account: "default", kind: "filament" as PresetKind, name: "SUNLU PETG @BBL A1", file: "SUNLU PETG @BBL A1.json", inherits: "Generic PETG @BBL A1", hash: "b2", values: { nozzle_temperature: ["245"], filament_max_volumetric_speed: ["12"] } },
  { slicer: "bambu-studio", account: "default", kind: "process", name: "0.20 Fast @BBL A1", file: "0.20 Fast @BBL A1.json", inherits: "0.20mm Standard @BBL A1", hash: "c3", values: { outer_wall_speed: ["250"], sparse_infill_density: ["12%"] } },
  { slicer: "anycubic-slicer-next", account: "default", kind: "filament" as PresetKind, name: "Inland PLA Galaxy Frosty", file: "Inland PLA Galaxy Frosty.json", inherits: "Anycubic PLA @Anycubic Kobra S1 0.4 nozzle", hash: "d4", values: { nozzle_temperature: ["215"] } },
];
function previewPresetScan(): SlicerPresets[] {
  return previewSlicers
    .filter((s) => s.watch && s.family === "orca")
    .map((s) => {
      const found = previewFound
        .filter((f) => f.slicer === s.id)
        .map((f) => {
          const spec = [...mem.values()].find((r) => r.path.startsWith("presets/") && (r.record as { source?: { file?: string } }).source?.file === f.file);
          return { ...f, account_key: "default", updated: 1780000000, status: (spec ? "imported" : "new") as "imported" | "new", spec_path: spec?.path ?? null, changes: [] };
        });
      return { slicer: s.id, name: s.name, running: s.id === "bambu-studio", accounts: [{ folder: "default", key: "default", signed_in: false, presets: found.length, newest: 1780000000 }, { folder: "1234567890", key: "9f3a1c2b7d40", signed_in: true, presets: 0, newest: null }], found, skipped: 0, error: null };
    });
}
let previewSlicers: SlicerInfo[] = [
  { id: "bambu-studio", name: "Bambu Studio", family: "orca", path: "/Applications/BambuStudio.app", custom: false, missing: false, version: "02.08.04.61", presets: "~/Library/Application Support/BambuStudio" },
  { id: "orcaslicer", name: "OrcaSlicer", family: "orca", path: "/Applications/OrcaSlicer.app", custom: false, missing: false, version: "2.5.4", presets: "~/Library/Application Support/OrcaSlicer" },
  { id: "anycubic-slicer-next", name: "Anycubic Slicer Next", family: "orca", path: "/Applications/AnycubicSlicerNext.app", custom: false, missing: false, version: "1.3.7", presets: "~/Library/Application Support/AnycubicSlicerNext" },
  { id: "creality-print", name: "Creality Print", family: "orca", path: "/Applications/CrealityPrint.app", custom: false, missing: false, version: "7.3.0", presets: null },
  { id: "elegoo-slicer", name: "ElegooSlicer", family: "orca", path: null, custom: false, missing: false, version: null, presets: null },
  { id: "prusaslicer", name: "PrusaSlicer", family: "prusa", path: null, custom: false, missing: false, version: null, presets: null },
  { id: "cura", name: "UltiMaker Cura", family: "cura", path: null, custom: false, missing: false, version: null, presets: null },
];
let previewName = "Preview";

/** The last filament catalog from the app or Hub, and its stamp (see `reagents`). */
let reagentsCache: { stamp: string; loaded: Loaded } | null = null;

export type SaveItem = { kind: RecordKind; record: { id: string; brand?: unknown }; path?: string; version?: string };
export type SaveOutcome = { path: string; version: string; record?: unknown } | { error: string };
export type ReconcileStats = { listed: number; reread: number; removed: number; problems: number; ms: number };

// Preview: a made-up print, so the monitor can be seen without a printer.
function previewLiveOne(host = "", idle = false): Live {
  if (host === "offline") return { online: false, state: "offline", temps: [], slots: [], camera: false, thumbnail: false, problem: "The printer isn't answering. Is it on, and is this the right address?" };
  const t = (Date.now() / 1000) % 3600;
  const p = Math.min(1, t / 3600);
  return {
    online: true, state: "printing", file: "benchy.gcode", progress: p, layer: Math.round(p * 120), layers: 120,
    elapsed_s: t, remaining_s: 3600 - t, used_g: 41 * p, total_g: 41,
    temps: [{ name: "nozzle", actual: 219.6, target: 220 }, { name: "bed", actual: 60.1, target: 60 }, { name: "chamber", actual: 38.2 }],
    slots: [
      { index: 0, status: "loaded", material: "TPU", color: "#000000", remain_pct: 86, unit: "ACE" },
      { index: 1, status: "loaded", material: "PETG", color: "#ffffff", name: "PETG White", unit: "ACE" },
      { index: 2, status: "loaded", material: "PETG", color: "#f2f2f2", name: "Anycubic PETG White", vendor: "Anycubic", remain_pct: 50, unit: "ACE" },
      { index: 3, status: "loaded", material: "PETG", color: "#3a3a3a", name: "Anycubic PETG Dark Grey", vendor: "Anycubic", remain_pct: 23, unit: "ACE" },
    ],
    active_slot: 1, camera: true, thumbnail: false, model: "Anycubic Kobra S1 Max", firmware: "v0.12.0", control: "anycubic",
    options: [{ name: "Bed leveling", on: true }, { name: "Resonance compensation", on: true }, { name: "Flow calibration", on: false }, { name: "Timelapse", on: true }, { name: "AI failure detection", on: true }],
    fans: [{ id: "part", name: "Part cooling", pct: 100, settable: true }, { id: "aux", name: "Aux", pct: 30, settable: true }, { id: "box", name: "Chamber", pct: 0, settable: true }],
    feeders: [{ unit: "ACE", id: 0, temp: 41, humidity: 18, drying: { target: 55, remain_min: 130 }, can_dry: true }],
    ...(host === "h2d" ? {
      model: "Bambu Lab H2D", control: "bambu", options: undefined, feeders: undefined, active_slot: 4, nozzle_slots: [3, 4], active_nozzle: 2,
      temps: [{ name: "nozzle", actual: 219.6, target: 220 }, { name: "nozzle2", actual: 220, target: 250 }, { name: "bed", actual: 65.1, target: 65 }, { name: "chamber", actual: 34 }],
      slots: [
        { index: 0, status: "loaded", material: "PLA", color: "#2f6fd6", name: "PLA Basic", remain_pct: 70, unit: "AMS 1" },
        { index: 1, status: "loaded", material: "PLA", color: "#e8442e", name: "PLA Basic", remain_pct: 35, unit: "AMS 1" },
        { index: 2, status: "empty", unit: "AMS 1" },
        { index: 3, status: "loaded", material: "PETG", color: "#f2f2f2", name: "PETG HF", unit: "AMS 1" },
        { index: 4, status: "loaded", material: "PLA-CF", color: "#3a3a3a", name: "PLA-CF Dark Grey", remain_pct: 80, unit: "AMS HT" },
        { index: 5, status: "loaded", material: "TPU", color: "#f5c518", name: "TPU 95A", unit: "External spool" },
      ],
    } : {}),
    ...(host === "u1" ? {
      model: "Snapmaker U1", control: undefined, options: undefined, feeders: undefined, active_slot: 1, nozzle_slots: [0, 1, 2, 3], active_nozzle: 2,
      temps: [{ name: "nozzle", actual: 170, target: 170 }, { name: "nozzle2", actual: 220, target: 220 }, { name: "nozzle3", actual: 120, target: 170 }, { name: "nozzle4", actual: 30 }, { name: "bed", actual: 60, target: 60 }],
      slots: [
        { index: 0, status: "loaded", material: "PLA", color: "#ffffff", unit: "Tool 1" },
        { index: 1, status: "loaded", material: "PLA", color: "#e8442e", unit: "Tool 2" },
        { index: 2, status: "loaded", material: "PLA", color: "#2f6fd6", unit: "Tool 3" },
        { index: 3, status: "loaded", material: "PETG", color: "#222222", unit: "Tool 4" },
      ],
    } : {}),
    ...(host === "mx" ? {
      model: "InfiMech MX Pro", control: undefined, options: undefined, feeders: undefined, active_slot: 0, nozzle_slots: [0, 1, 2, 3, 4, 5, 6, 7], active_nozzle: 5,
      temps: [...[215, 150, 30, 30, 30, 220, 30, 30].map((a, i) => ({ name: i ? `nozzle${i + 1}` : "nozzle", actual: a, ...(a > 100 ? { target: 220 } : {}) })), { name: "bed", actual: 60, target: 60 }, { name: "chamber", actual: 40, target: 45 }],
      slots: [
        { index: 0, status: "loaded", material: "PLA", color: "#ffffff", unit: "Holder 1" },
        { index: 1, status: "loaded", material: "PLA", color: "#e8442e", unit: "Holder 2" },
        { index: 2, status: "loaded", material: "PLA", color: "#2f6fd6", unit: "Holder 3" },
        { index: 3, status: "loaded", material: "PLA", color: "#222222", unit: "Holder 4" },
        { index: 4, status: "loaded", material: "PLA", color: "#f5c518", unit: "Holder 5" },
        { index: 5, status: "loaded", material: "PLA", color: "#3cb371", unit: "Holder 6" },
        { index: 6, status: "loaded", material: "PLA", color: "#9b59b6", unit: "Holder 7" },
        { index: 7, status: "loaded", material: "PLA", color: "#ff8c00", unit: "Holder 8" },
      ],
    } : {}),
    ...(host === "i8" ? {
      model: "Creality SPARKX i8", control: undefined, options: undefined, feeders: undefined, active_slot: 2,
      temps: [{ name: "nozzle", actual: 215, target: 215 }, { name: "bed", actual: 60, target: 60 }],
      slots: [
        { index: 0, status: "loaded", material: "PLA", color: "#5aa9e6", unit: "Spool holders" },
        { index: 1, status: "loaded", material: "PLA", color: "#c06cc0", unit: "Spool holders" },
        { index: 2, status: "loaded", material: "PLA", color: "#6cc04a", unit: "Spool holders" },
        { index: 3, status: "loaded", material: "PLA", color: "#e6c98a", unit: "Spool holders" },
      ],
    } : {}),
    ...(host === "a1" ? {
      model: "Bambu Lab A1", control: "bambu", options: undefined, feeders: undefined, active_slot: 4,
      temps: [{ name: "nozzle", actual: 219.6, target: 220 }, { name: "bed", actual: 65.1, target: 65 }],
      slots: [
        { index: 0, status: "loaded", material: "PLA", color: "#2f6fd6", name: "PLA Basic", remain_pct: 70, unit: "AMS" },
        { index: 1, status: "loaded", material: "PLA", color: "#e8442e", name: "PLA Basic", remain_pct: 35, unit: "AMS" },
        { index: 2, status: "empty", unit: "AMS" },
        { index: 3, status: "loaded", material: "PETG", color: "#f2f2f2", name: "PETG HF", unit: "AMS" },
        { index: 4, status: "loaded", material: "PLA", color: "#3cb371", name: "Generic PLA", unit: "External spool" },
      ],
    } : {}),
    ...(idle ? { state: "idle" as const, file: undefined, progress: undefined, layer: undefined, layers: undefined, elapsed_s: undefined, remaining_s: undefined, used_g: undefined, total_g: undefined, temps: [{ name: "nozzle", actual: 24, target: 0 }, { name: "bed", actual: 23 }] } : {}),
  };
}
function previewTrend(): TrendSample[] {
  const now = Date.now();
  const out: TrendSample[] = [];
  for (let i = 0; i < 300; i++) {
    const t = now - (300 - i) * 10000;
    const k = i / 300;
    const heat = Math.min(1, i / 25);
    out.push({
      t,
      temps: {
        nozzle: [24 + (219.5 - 24) * heat + Math.sin(i / 3) * 0.5, 220],
        bed: [23 + (59.5 - 23) * Math.min(1, i / 40) + Math.sin(i / 7) * 0.4, 60],
        chamber: [24 + 14 * Math.min(1, i / 120) + Math.sin(i / 11) * 0.6, 0],
      },
      progress: i < 30 ? 0 : Math.min(1, (k - 0.1) * 0.6),
    });
  }
  return out;
}
async function previewLive(): Promise<LiveEntry[]> {
  await loadMem();
  const out: LiveEntry[] = [];
  for (const r of mem.values()) {
    if (!r.path.startsWith("companions/")) continue;
    const c = r.record as Companion;
    const route = c.scrying as ScryingRoute | undefined;
    if (!route) continue;
    out.push({ id: c.id, nickname: c.nickname, kind: route.kind, host: route.host ?? c.network?.ip, live: previewLiveOne(route.host, route.host === "idle"), at: new Date().toISOString() });
  }
  return out;
}

/** A sample project for the 3D viewer in the browser preview. */
function previewProjectView(): ProjectView {
  return {
    bed: { width: 256, depth: 256, origin: [0, 0], shape: [[0, 0], [256, 0], [256, 256], [0, 256]] },
    plates: [
      { index: 1, name: "Main Body", offset: [0, 0] },
      { index: 2, name: "Lid & Pins", offset: [307.2, 0] },
    ],
    objects: [
      { id: "3D/3dmodel.model#1", name: "Bin Body", plate: 1, filament: 1, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 88, 95, 0], triangles: 12, painted_colors: [2] },
      { id: "3D/3dmodel.model#2", name: "Swing Front", plate: 2, filament: 2, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 96, 108, 0], triangles: 12 },
    ],
    filaments: [
      { index: 1, color: "#2E8B57", kind: "PLA", name: "Bambu PLA Basic @BBL A1", filaments: [1] },
      { index: 2, color: "#E67E22", kind: "PETG", name: "Generic PETG @BBL A1", filaments: [2] },
    ],
    slicer: "bambu-studio",
    thinned: false,
  };
}
function previewProjectMesh(objectId: string): ProjectMesh {
  const isSecond = objectId.endsWith("#2");
  const [sx, sy, sz] = isSecond ? [64, 40, 22] : [80, 66, 48];
  const v = (x: number, y: number, z: number) => [x * sx, y * sy, z * sz];
  const q = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
  const p = [v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 1, 0), v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)];
  const f = [...q(p[0], p[3], p[2], p[1]), ...q(p[4], p[5], p[6], p[7]), ...q(p[0], p[1], p[5], p[4]), ...q(p[1], p[2], p[6], p[5]), ...q(p[2], p[3], p[7], p[6]), ...q(p[3], p[0], p[4], p[7])];
  const bytes = new Uint8Array(new Float32Array(f).buffer);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  if (isSecond) return { data: btoa(bin), triangles: 12 };
  // Paint the top face (triangles 2 and 3) of the Bin Body with color 2.
  const colBytes = new Uint8Array([0, 0, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
  let colBin = "";
  for (const b of colBytes) colBin += String.fromCharCode(b);
  return { data: btoa(bin), triangles: 12, colors: btoa(colBin) };
}

/** A painted egg in cyan, magenta, yellow, black, white and their mixes, for Try colors in the browser preview. */
function previewEggView(): ProjectView {
  const own = (index: number, color: string, name: string) => ({ index, color, kind: "PLA", name, filaments: [index] });
  const mix = (index: number, color: string, filaments: number[], shares: number[]) => ({ index, color, kind: "PLA", name: null, filaments, shares });
  return {
    ...previewProjectView(),
    plates: [{ index: 1, name: "Painted egg", offset: [0, 0] }],
    objects: [{ id: "egg", name: "Painted egg", plate: 1, filament: 5, transform: [1, 0, 0, 0, 1, 0, 0, 0, 1, 128, 128, 0], triangles: 4800, painted_colors: [1, 2, 3, 4, 6, 7, 8, 9] }],
    filaments: [
      own(1, "#00A3E0", "PLA Cyan"), own(2, "#E0218A", "PLA Magenta"), own(3, "#FFDD00", "PLA Yellow"), own(4, "#1A1A1A", "PLA Black"), own(5, "#F5F5F5", "PLA White"),
      mix(6, "#12729A", [1, 4], [0.7, 0.3]), mix(7, "#EE78BF", [2, 5], [0.5, 0.5]), mix(8, "#F49F67", [2, 3, 5], [0.34, 0.33, 0.33]), mix(9, "#7ED6F1", [1, 5], [0.4, 0.6]),
    ],
  };
}
function previewEggMesh(rings = 40, around = 60): ProjectMesh {
  const at = (i: number, j: number) => {
    const t = (i / rings) * Math.PI, a = (j / around) * 2 * Math.PI;
    const r = 34 * Math.sin(t) * (1 + 0.18 * Math.cos(t / 1.2));
    return [r * Math.cos(a), r * Math.sin(a), 48 * (1 - Math.cos(t))];
  };
  const bands = [5, 9, 1, 6, 4, 7, 2, 8, 3, 5];
  const f: number[] = [], colors: number[] = [];
  for (let i = 0; i < rings; i++) for (let j = 0; j < around; j++) {
    const [a, b, c, d] = [at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)];
    f.push(...a, ...b, ...c, ...a, ...c, ...d);
    // Bands that go up and down a little, like a painted egg.
    const band = bands[Math.min(9, Math.max(0, Math.floor((i / rings) * 10 + 0.5 * Math.sin((j / around) * 12 * Math.PI))))];
    colors.push(band, band);
  }
  const text = (bytes: Uint8Array) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
  return { data: text(new Uint8Array(new Float32Array(f).buffer)), triangles: colors.length, colors: text(new Uint8Array(colors)) };
}

export const api = {
  status: (): Promise<Status> =>
    inDemo && demoBackend
      ? Promise.resolve(demoBackend.status())
      : remote
        ? call("get_status")
        : Promise.resolve({
            library:
              previewHubLink.mode === "none" || previewLibraryAway
                ? null
                : previewHubLink.mode === "hub"
                  ? { path: previewHubLink.address ?? "(hub)", name: previewHubLink.library_name ?? "Workshop Library", id: "hub-preview" }
                  : { path: previewHubLink.kept_folder ?? "(browser preview)", name: previewName, id: "preview" },
            library_error: previewLibraryAway ? "Folder not found: ~/NAS/SpoolBook_Library. If it is on a network or cloud drive, check that the drive is connected." : null,
            lore_dir: "(preview)",
            device_id: "preview",
          }),

  // ---- Moving the library to another folder (desktop only) ----
  async libraryMoveCheck(to: string): Promise<LibraryMoveCheck> {
    if (inTauri) return call("library_move_check", { to });
    if (inHub || inDemo) throw new Error("The library is moved from the computer it's on.");
    const problem = /full/i.test(to) ? "There isn't enough free space in that place." : /nonempty|busy/i.test(to) ? "That folder isn't empty (holiday.jpg). Pick an empty one." : undefined;
    return { from: "~/Library/Mobile Documents/com~apple~CloudDocs/SpoolBook", from_cloud: "iCloud Drive", to, to_cloud: /dropbox/i.test(to) ? "Dropbox" : undefined, files: 4210, bytes: 6.4e9, free: 412e9, problem };
  },
  /** Starts the move and returns at once; ask `libraryMoveStatus` how far it is. */
  async libraryMoveStart(to: string): Promise<LibraryMoveStatus> {
    if (inTauri) return call("library_move_start", { to });
    const c = await this.libraryMoveCheck(to);
    if (c.problem) throw new Error(c.problem);
    previewMove = { at: Date.now(), to, from: c.from };
    return this.libraryMoveStatus();
  },
  async libraryMoveStatus(): Promise<LibraryMoveStatus> {
    if (inTauri) return call("library_move_status");
    const none: LibraryMoveStatus = { state: "none", files: 0, files_total: 0, bytes: 0, bytes_total: 0, from: "", to: "" };
    if (!previewMove) return none;
    // The pretend move takes ten seconds. "fail" in the folder's name makes it go wrong.
    const { at, stopped, to, from } = previewMove;
    const part = Math.min(1, ((stopped ?? Date.now()) - at) / 8000);
    const s = { ...none, from, to, files: Math.round(4210 * part), files_total: 4210, bytes: Math.round(6.4e9 * part), bytes_total: 6.4e9 };
    if (stopped) return { ...s, state: "stopped" };
    if (part > 0.5 && /fail/i.test(to)) return { ...s, state: "failed", error: "The new place is full. Nothing changed." };
    if (part < 1) return { ...s, state: "copying" };
    return { ...s, state: Date.now() - at < 10000 ? "finishing" : "done" };
  },
  async libraryMoveStop(): Promise<LibraryMoveStatus> {
    if (inTauri) return call("library_move_stop");
    if (previewMove && (await this.libraryMoveStatus()).state === "copying") previewMove.stopped = Date.now();
    return this.libraryMoveStatus();
  },

  // ---- The Hub in the background (desktop only) ----
  async backgroundHubStatus(): Promise<BackgroundHub> {
    if (inTauri) return call("background_hub_status");
    if (inHub || inDemo) return { supported: false, installed: false, running: false };
    return previewBackgroundHub;
  },
  /** Sets it up to start at sign-in, and starts it. Turns the Hub on if it is off. */
  async backgroundHubInstall(): Promise<BackgroundHub> {
    if (inTauri) return call("background_hub_install");
    return (previewBackgroundHub = { supported: true, installed: true, running: true, version: "0.5.0", log: "~/Library/Logs/SpoolBook/hub.log" });
  },
  async backgroundHubRestart(): Promise<BackgroundHub> {
    if (inTauri) return call("background_hub_restart");
    return this.backgroundHubInstall();
  },
  /** Ends SpoolBook and its Hub until it is opened again or the next sign-in. */
  async backgroundHubQuit(): Promise<void> {
    if (inTauri) return call("background_hub_quit");
  },
  /** Stops it and no longer starts it at sign-in. The library and paired devices stay. */
  async backgroundHubRemove(): Promise<BackgroundHub> {
    if (inTauri) return call("background_hub_remove");
    return (previewBackgroundHub = { supported: true, installed: false, running: false });
  },

  // ---- The person's own certificate for the Hub (the Hub's computer only) ----
  async hubCertStatus(): Promise<HubCert> {
    if (inTauri) return call("hub_cert_status");
    return previewHubCert;
  },
  /** Reads the two PEM files and says what is in them, or what is wrong. Saves nothing. */
  async hubCertCheck(cert: string, key: string): Promise<HubCertInfo> {
    if (inTauri) return call("hub_cert_check", { cert, key });
    if (/wrong/i.test(key)) throw new Error("That key doesn't belong to that certificate.");
    return previewHubCertInfo;
  },
  /** Uses them from now on. `follow`: read them again when a program renews them; otherwise SpoolBook keeps a copy. */
  async hubCertSet(cert: string, key: string, follow: boolean): Promise<HubCert> {
    if (inTauri) return call("hub_cert_set", { cert, key, follow });
    return (previewHubCert = { ...previewHubCertSet, follows: follow ? { cert, key } : undefined });
  },
  /** Back to the Hub's own certificate everywhere. Followed files stay where they are. */
  async hubCertRemove(): Promise<HubCert> {
    if (inTauri) return call("hub_cert_remove");
    return (previewHubCert = { set: false, addresses: [] });
  },

  /** Read-only check of a folder before opening or creating a library there. */
  async libraryLook(path: string): Promise<LibraryLook> {
    if (remote) return call("library_look", { path });
    const cleaned = path.trim();
    if (/unreadable|denied/i.test(cleaned)) {
      return { readable: false, empty: false, library: null };
    }
    if (/existing|workshop/i.test(cleaned)) {
      return { readable: true, empty: false, library: { id: "lib-existing", name: "Workshop Library" } };
    }
    if (/nonempty|other|busy/i.test(cleaned)) {
      return { readable: true, empty: false, library: null };
    }
    return { readable: true, empty: true, library: null };
  },

  async setLibrary(path: string): Promise<Status> {
    if (remote) return call("set_library", { path });
    const cleaned = path.trim();
    const name = cleaned.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "Preview";
    previewName = name;
    previewHubLink = { mode: "folder", kept_folder: cleaned };
    return api.status();
  },

  /** Renames the library everywhere (its library.json); the folder keeps its name. */
  async renameLibrary(name: string): Promise<Status> {
    if (inDemo && demoBackend) return demoBackend.renameLibrary(name);
    if (inTauri) return call("rename_library", { name });
    const s = await api.status();
    previewName = name.trim();
    return s;
  },

  /** Reconciles the local SQLite index against the library folder on disk. */
  async rescanLibrary(): Promise<ReconcileStats> {
    if (remote) return call("rescan_library", {});
    return { listed: 0, reread: 0, removed: 0, problems: 0, ms: 0 };
  },

  async reagents(): Promise<Loaded> {
    if (inDemo && demoBackend) return demoBackend.reagents();
    if (remote) {
      // The catalog is big (thousands of filaments): ask for it again only when
      // your own filaments changed. An older Hub just sends it every time.
      const r = await call<Loaded & { stamp?: string; unchanged?: boolean }>("load_reagents_cmd", { known: reagentsCache?.stamp ?? null });
      if (r.unchanged && reagentsCache) return reagentsCache.loaded;
      const loaded: Loaded = { reagents: r.reagents, issues: r.issues };
      reagentsCache = r.stamp ? { stamp: r.stamp, loaded } : null;
      return loaded;
    }
    const loaded = await preview<Loaded>("reagents.json");
    // Overlay in-memory personal reagents (preview only, no variant inheritance).
    for (const rec of mem.values()) {
      if (!rec.path.startsWith("reagents/")) continue;
      const r = rec.record as Loaded["reagents"][number]["reagent"];
      const base = r.variant_of ? loaded.reagents.find((x) => x.id === r.variant_of) : undefined;
      const merged = { ...(base?.reagent ?? {}), ...r };
      const field_layers = Object.fromEntries(Object.keys(merged).map((k) => [k, k in r ? "personal" : "core"])) as Record<string, "personal" | "core">;
      const entry = { id: r.id, reagent: merged, hits: [{ layer: "personal" as const, path: rec.path, version: rec.version }], field_layers, inherited: Object.keys(base?.reagent ?? {}).filter((k) => !(k in r)) };
      const i = loaded.reagents.findIndex((x) => x.id === r.id);
      if (i >= 0) loaded.reagents[i] = entry;
      else loaded.reagents.push(entry);
    }
    return loaded;
  },

  printers: (): Promise<Catalog> => (inDemo && demoBackend ? Promise.resolve(demoBackend.printers()) : remote ? call("load_printers") : preview("printers.json")),

  async listRecords<T>(kind: RecordKind): Promise<{ records: StoredRecord<T>[]; problems: string[] }> {
    if (inDemo && demoBackend) return demoBackend.listRecords<T>(kind);
    if (remote) return call("list_records", { kind });
    await loadMem();
    const records = [...mem.values()].filter((r) => r.path.startsWith(dirOf(kind))) as StoredRecord<T>[];
    return { records, problems: [] };
  },

  async saveRecord<T extends { id: string; brand?: unknown }>(kind: RecordKind, record: T, path?: string, version?: string): Promise<StoredRecord<T>> {
    if (inDemo && demoBackend) return demoBackend.saveRecord(kind, record, path);
    if (remote) {
      const res = await call<{ path: string; version: string; record?: T }>("save_record", { kind, record, path: path ?? null, version: version ?? null });
      return { path: res.path, version: res.version, record: res.record ?? record };
    }
    await loadMem();
    const atStr = (record as unknown as { at?: string }).at;
    const year = kind === "alert_log" && typeof atStr === "string" && /^\d{4}/.test(atStr) ? `${atStr.slice(0, 4)}/` : "";
    const p = path ?? `${dirOf(kind)}${year}${record.id}.json`;
    if (!path && mem.has(p)) throw new Error(`${p} already exists`);
    const v = String(Number(mem.get(p)?.version ?? 0) + 1);
    mem.set(p, { path: p, version: v, record });
    return { path: p, version: v, record };
  },

  /**
   * Saves several records in one trip (a bulk scan, a batch move). Each one
   * is saved on its own, in order: the answer says per record whether it
   * saved, so one stale record doesn't undo the rest.
   */
  async saveRecords(items: SaveItem[]): Promise<SaveOutcome[]> {
    if (!items.length) return [];
    if (remote) {
      try {
        return await call<SaveOutcome[]>("save_records", { items: items.map((i) => ({ ...i, path: i.path ?? null, version: i.version ?? null })) });
      } catch (e) {
        // An older Hub doesn't know batches yet: one at a time.
        if (!/Unknown command|only be done on the computer/i.test(String(e))) throw e;
      }
    }
    const out: SaveOutcome[] = [];
    for (const i of items) {
      try {
        out.push(await api.saveRecord(i.kind, i.record, i.path, i.version));
      } catch (e) {
        out.push({ error: String(e) });
      }
    }
    return out;
  },

  async deleteRecord(path: string, version: string): Promise<void> {
    if (inDemo && demoBackend) {
      demoBackend.deleteRecord(path);
      return;
    }
    if (remote) return call("delete_record", { path, version });
    mem.delete(path);
  },

  /** Asks where to save, then writes the file. In the browser preview it downloads instead. */
  async saveFile(defaultName: string, data: Uint8Array, filter?: { name: string; extensions: string[] }): Promise<string | null> {
    if (!inTauri) {
      const url = URL.createObjectURL(new Blob([data as BlobPart]));
      const a = document.createElement("a");
      a.href = url;
      a.download = defaultName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      return defaultName;
    }
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({ defaultPath: defaultName, filters: filter ? [filter] : undefined });
    if (!path) return null;
    await call("save_file", { path, data: Array.from(data) });
    return path;
  },
  /** Whether this app can read label text from photos (the computer's own reader, or the Hub's). */
  canReadLabels: remote,
  /** Reads barcodes and printed text from a photo, on the computer (Apple Vision on a Mac). */
  async readLabel(image: Blob): Promise<{ codes: { text: string; format: string }[]; lines: string[] }> {
    if (!remote) throw new Error("Reading label text works in the desktop app, or on a phone paired with it.");
    const b64 = await new Promise<string>((ok, bad) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result));
      r.onerror = () => bad(r.error);
      r.readAsDataURL(image);
    });
    return call("read_label", { image: b64 });
  },
  // ---- sensors (Homebridge), on the computer; readings anywhere ----
  async homebridgeStatus(): Promise<HomebridgeStatus> {
    if (inDemo) return { settings: null, login_here: false };
    if (remote) return call("homebridge_status");
    return { settings: previewHb, login_here: !!previewHb?.has_login };
  },
  async homebridgeConnect(url: string, username: string, password: string, everyMin: number): Promise<SensorNow[]> {
    if (remote) return call("homebridge_connect", { url, username, password, everyMin });
    if (!url.trim()) throw new Error("Type Homebridge's address, like http://homebridge.local:8581");
    previewHb = { url: url.includes("://") ? url : `http://${url}:8581`, enabled: true, every_min: everyMin, has_login: !!username };
    return PREVIEW_SENSORS;
  },
  async homebridgeDisconnect(): Promise<void> {
    if (remote) return call("homebridge_disconnect");
    if (previewHb) previewHb = { ...previewHb, enabled: false, has_login: false };
  },
  async sensorList(): Promise<SensorNow[]> {
    if (inDemo) return [];
    if (remote) return call("sensor_list");
    return PREVIEW_SENSORS;
  },
  /** Every printer with live status set up, read now (on a phone: through the Hub). */
  async printersLive(): Promise<LiveEntry[]> {
    if (inDemo && demoBackend) return demoBackend.printersLive();
    if (remote) {
      const list = await call<LiveEntry[]>("printers_live");
      return list.map((e) => (e.ended ? { ...e, live: { ...e.live, ended: e.ended, plate_watch: e.plate_watch } } : e));
    }
    return previewLive();
  },
  /** Switches a printer's light; answers the new state. */
  async printerLight(id: string, on: boolean): Promise<boolean> {
    if (inDemo && demoBackend) return demoBackend.printerLight(id, on);
    if (remote) return call("printer_light", { id, on });
    return on;
  },
  /** A printer's temperatures and progress over the last hour (every 10 s while watched). */
  async printerTrend(id: string): Promise<TrendSample[]> {
    if (inDemo && demoBackend) return demoBackend.printerTrend(id);
    if (remote) return call("printer_trend", { id });
    return previewTrend();
  },
  /** Sets a fan, 0 to 100 % (the app asks first). */
  async printerFan(id: string, fan: string, pct: number): Promise<boolean> {
    if (remote) return call("printer_fan", { args: { id, fan, pct } });
    return true;
  },
  /** Starts or stops a filament unit's dryer (Anycubic ACE). */
  async printerDry(id: string, unit: number, on: boolean, temp?: number, minutes?: number): Promise<boolean> {
    const args = { id, unit, on, temp, minutes };
    if (remote) return call("printer_dry", { args });
    return true;
  },
  /** Pause, resume or stop a printer's current print (the app asks first). */
  async printerJob(id: string, action: "pause" | "resume" | "stop"): Promise<boolean> {
    if (inDemo && demoBackend) return demoBackend.printerJob(id, action);
    if (remote) return call("printer_job", { id, action });
    return true;
  },
  // ---- Camera watching (spec §6c) ----
  /** Whether watching is on, who watches, and each printer's state and alert. */
  async watchStatus(): Promise<WatchStatus> {
    if (inDemo && demoBackend) return demoBackend.watchStatus();
    if (remote) return wcall("watch_status");
    if (!previewWatch.printers.length) {
      const all = await previewLive();
      // The printing one with a camera first, so it's the one with the alert.
      const live = [...all.filter((e) => e.live.camera && e.live.state === "printing"), ...all.filter((e) => !(e.live.camera && e.live.state === "printing"))];
      const at = new Date(Date.now() - 4 * 60e3).toISOString();
      previewWatch.printers = live.map((e, i) => ({
        id: e.id,
        nickname: e.nickname,
        watch: { pause_when_sure: i === 0 },
        plate: { key: "plate", name: "Textured PEI", has_picture: i !== 1 },
        state: {
          printer: e.id, at, checked_at: new Date(Date.now() - 6e3).toISOString(), last_score: i === 0 ? 1.4 : 0, last_boxes: i === 0 ? [{ conf: 0.8, x: 0.42, y: 0.55, w: 0.18, h: 0.16 }] : [], baseline: 0, state: i === 0 ? "alert" : "watching", frames: 120, level: i === 0 ? 1.1 : 0.04, recent: Array.from({ length: 40 }, (_, k) => (i === 0 && k > 30 ? (k - 30) * 0.15 : 0.03)), alerts: [],
          ...(i === 0 ? { file: e.live.file, alert: { id: "a1", kind: "failure" as const, at, layer: 37, level: 1.1, frame: "watching/frames/preview.jpg", boxes: [{ conf: 0.8, x: 0.42, y: 0.55, w: 0.18, h: 0.16 }, { conf: 0.5, x: 0.3, y: 0.62, w: 0.1, h: 0.1 }], status: "open" as const } } : {}),
        },
      }));
    }
    return previewWatch;
  },
  /** Turns watching on or off, sets how often and how sure, or moves it to this computer (here) or back to the Hub's. */
  async watchSettings(a: { on?: boolean; every_secs?: number; sensitivity?: WatchSensitivity; plate_check?: boolean; finished_picture?: boolean; phone_media_delete?: boolean; timelapse_ease_secs?: number; timelapse_ease_curve?: EaseCurve; timelapse_hold_secs?: number; timelapse_video?: boolean; timelapse_quality?: VideoQuality; timelapse_fps?: 15 | 24 | 30; timelapse_length_secs?: number; here?: boolean }): Promise<WatchStatus> {
    if (remote) return wcall("watch_settings", a);
    previewWatch = { ...previewWatch, settings: { ...previewWatch.settings, ...a } };
    return previewWatch;
  },
  /** A printer's own choices: watched or not, sensitivity (null = the default), Pause when sure. */
  async watchPrinter(a: { id: string; on?: boolean; sensitivity?: WatchSensitivity | null; pause_when_sure?: boolean; area?: WatchArea | null; finished_wait_secs?: number | null; timelapse_default?: boolean; timelapse_every_secs?: number | null; timelapse_style?: "interval" | "steady" | null; timelapse_light?: "keep" | "whole_print" | "per_frame" | null; timelapse_finish_secs?: number | null }): Promise<WatchStatus> {
    if (remote) return wcall("watch_printer", a);
    if (a.area !== undefined || a.finished_wait_secs !== undefined || a.timelapse_default !== undefined || a.timelapse_every_secs !== undefined || a.timelapse_style !== undefined || a.timelapse_light !== undefined || a.timelapse_finish_secs !== undefined) {
      previewWatch = {
        ...previewWatch,
        printers: previewWatch.printers.map((p) =>
          p.id === a.id
            ? {
                ...p,
                watch: {
                  ...p.watch,
                  ...(a.area !== undefined ? { area: a.area ?? undefined } : {}),
                  ...(a.finished_wait_secs !== undefined ? { finished_wait_secs: a.finished_wait_secs ?? undefined } : {}),
                  ...(a.timelapse_default !== undefined ? { timelapse_default: a.timelapse_default } : {}),
                  ...(a.timelapse_every_secs !== undefined ? { timelapse_every_secs: a.timelapse_every_secs ?? undefined } : {}),
                  ...(a.timelapse_style !== undefined ? { timelapse_style: a.timelapse_style ?? undefined } : {}),
                  ...(a.timelapse_light !== undefined ? { timelapse_light: a.timelapse_light ?? undefined } : {}),
                  ...(a.timelapse_finish_secs !== undefined ? { timelapse_finish_secs: a.timelapse_finish_secs ?? undefined } : {}),
                },
              }
            : p,
        ),
      };
    }
    return previewWatch;
  },
  /** Check now: the model on the camera right now (on the watching computer; "asked" until it answers). */
  async watchTest(id: string): Promise<WatchTest> {
    if (remote) return wcall("watch_test", { id });
    return { printer: id, status: "done", at: new Date().toISOString(), picture: await api.printerCamera(id), boxes: [{ conf: 0.31, x: 0.45, y: 0.6, w: 0.12, h: 0.1 }, { conf: 0.04, x: 0.2, y: 0.5, w: 0.08, h: 0.08 }], score: 0.31, ms: 420, by: "Preview Mac" };
  },
  async watchTestResult(id: string): Promise<WatchTest | null> {
    if (remote) return wcall("watch_test_result", { id });
    return null;
  },
  /** What you did about an alert. "pause" pauses the printer first. */
  async watchFeedback(printer: string, alert: string, action: "pause" | "ignore" | "not_a_problem" | "dismiss"): Promise<WatchStatus> {
    if (remote) return wcall("watch_feedback", { printer, alert, action });
    previewWatch = { ...previewWatch, printers: previewWatch.printers.map((p) => (p.id === printer && p.state.alert?.id === alert ? { ...p, state: { ...p.state, state: "watching", alert: undefined, alerts: [{ ...p.state.alert, status: action === "pause" ? "paused" : action === "ignore" ? "ignored" : action === "not_a_problem" ? "not_a_problem" : "cleared" }] } } : p)) };
    return previewWatch;
  },
  /** An alert's picture (data URL). */
  async watchFrame(path: string): Promise<string> {
    if (remote) return wcall("watch_frame", { path });
    return api.printerCamera("preview");
  },
  /** Pictures (and other media) linked to a print record. */
  async mediaForPrint(printId: string): Promise<MediaItem[]> {
    if (inDemo && demoBackend) return demoBackend.mediaForPrint(printId);
    if (remote) return call("media_for_print", { printId });
    const favs = new Set(previewArtifacts.flatMap((a) => (a.print_pictures ?? []).filter((p) => p.favourite).map((p) => p.path)));
    return previewMedia.filter((m) => m.print_id === printId).map((m) => ({ ...m, favourite: !!m.path && favs.has(m.path) }));
  },
  /** Pictures linked to a Vault model, newest first. */
  async mediaForModel(modelId: string): Promise<MediaItem[]> {
    if (inDemo && demoBackend) return demoBackend.mediaForModel(modelId);
    if (remote) return call("media_for_model", { modelId });
    const favs = new Set(previewArtifacts.flatMap((a) => (a.print_pictures ?? []).filter((p) => p.favourite).map((p) => p.path)));
    return previewMedia.filter((m) => m.model_id === modelId).map((m) => ({ ...m, favourite: !!m.path && favs.has(m.path) }));
  },
  /** All print pictures for the Media gallery, filtered and paged (100/page). */
  async mediaList(filter: MediaFilter = {}): Promise<MediaItem[]> {
    if (inDemo && demoBackend) return demoBackend.mediaList(filter);
    if (remote) return call("media_list", { filter });
    const favs = new Set(previewArtifacts.flatMap((a) => (a.print_pictures ?? []).filter((p) => p.favourite).map((p) => p.path)));
    const titles = new Map(previewArtifacts.map((a) => [a.id, a.title.toLowerCase()]));
    let items = previewMedia.filter((m) => !!m.path).map((m) => ({ ...m, favourite: !!m.path && favs.has(m.path) }));
    if (filter.printer) items = items.filter((m) => m.companion === filter.printer);
    if (filter.status) items = items.filter((m) => (m.status ?? "").toLowerCase() === filter.status!.toLowerCase());
    if (filter.role) items = items.filter((m) => (m.role ?? "").toLowerCase() === filter.role!.toLowerCase());
    if (filter.from) items = items.filter((m) => m.taken_at.slice(0, 10) >= filter.from!);
    if (filter.to) items = items.filter((m) => m.taken_at.slice(0, 10) <= filter.to!);
    if (filter.favourites_only) items = items.filter((m) => m.favourite);
    if (filter.model?.trim()) {
      const q = filter.model.trim().toLowerCase();
      items = items.filter((m) => (m.model_id ?? "").toLowerCase().includes(q) || (m.model_id ? titles.get(m.model_id)?.includes(q) : false) || (m.file ?? "").toLowerCase().includes(q));
    }
    const pageSize = Math.max(1, Math.min(filter.page_size ?? 100, 100));
    const start = (filter.page ?? 0) * pageSize;
    return items.slice(start, start + pageSize);
  },
  /** Takes a fresh picture from the printer's camera and saves it to Media with role "snapshot". */
  async mediaSnapshot(printer: string): Promise<MediaItem> {
    if (inDemo && demoBackend) return demoBackend.mediaSnapshot(printer);
    if (remote) return call("media_snapshot", { printer });
    return {
      path: `media/${printer}/2026/preview-snapshot.jpg`,
      kind: "picture",
      role: "snapshot",
      taken_at: new Date().toISOString(),
      status: "complete",
      companion: printer,
    };
  },
  /** A library media picture as a data URL. */
  async mediaPicture(path: string): Promise<string> {
    if (inDemo && demoBackend) return demoBackend.mediaPicture(path);
    if (remote) return call("media_picture", { path });
    return previewPicture(path);
  },
  /** Lists the frame paths in a recorded SpoolBook timelapse. */
  async mediaTimelapse(path: string): Promise<MediaTimelapse> {
    if (remote) return call("media_timelapse", { path });
    const base = path.replace(/\.json$/i, "");
    const frames = Array.from({ length: 18 }, (_, i) => `${base}/${String(i + 1).padStart(4, "0")}.jpg`);
    const existing = previewMedia.find((m) => m.path === path);
    return {
      frames,
      video: existing?.video ?? null,
      video_size: existing?.video_size ?? null,
      encoder_available: true,
    };
  },
  /** Runs frame alignment and deflicker analysis on a timelapse (local desktop only). */
  async mediaTimelapseAnalyse(path: string): Promise<MediaTimelapse> {
    if (inTauri) return call("media_timelapse_analyse", { path });
    if (inHub) throw new Error("Analysing a timelapse can only be done on the computer running SpoolBook.");
    const res = await this.mediaTimelapse(path);
    return {
      frames: res.frames,
      style_used: res.style_used ?? "interval",
      meta: res.frames.map((f) => ({ file: f.split("/").pop() || f, dx: 0, dy: 0, gain: 1 })),
      video: res.video ?? null,
      video_size: res.video_size ?? null,
      encoder_available: true,
    };
  },
  /** Starts making a timelapse's `.m4v`, the way Settings say when `options` is left out. */
  async mediaTimelapseExport(path: string, options?: ExportOptions): Promise<string> {
    if (remote) return call("media_timelapse_export", { path, options });
    const id = `preview-exp-${Date.now()}`;
    const end = options?.trim_end ?? 17;
    const selected = Math.max(1, end - (options?.trim_start ?? 0) + 1);
    const bodyFrames = options?.target_secs ? Math.max(1, Math.round(options.target_secs * options.fps)) : selected;
    const total = bodyFrames + (options ? options.hold_secs * options.fps : 36);
    previewExportJobs.set(id, { path, startedAt: Date.now(), total, cancelled: false });
    return id;
  },
  /** How far a timelapse video job is. */
  async mediaExportStatus(job: string): Promise<ExportJobStatus> {
    if (remote) return call("media_export_status", { job });
    const entry = previewExportJobs.get(job);
    if (!entry) throw new Error("Export job not found.");
    if (entry.cancelled) {
      return { job, state: "cancelled", frame: 0, total: entry.total };
    }
    const elapsed = Date.now() - entry.startedAt;
    const frac = Math.min(1, elapsed / 1400);
    const frame = Math.round(entry.total * frac);
    if (frac >= 1) {
      const videoPath = entry.path.replace(/\.json$/i, ".m4v");
      const sizeBytes = 1_842_000;
      const item = previewMedia.find((m) => m.path === entry.path);
      if (item) {
        item.video = videoPath;
        item.video_size = sizeBytes;
      }
      return { job, state: "done", frame: entry.total, total: entry.total, video_path: videoPath, size_bytes: sizeBytes };
    }
    return { job, state: "running", frame, total: entry.total };
  },
  /** Cancels a timelapse video job. */
  async mediaExportCancel(job: string): Promise<ExportJobStatus> {
    if (remote) return call("media_export_cancel", { job });
    const entry = previewExportJobs.get(job);
    if (!entry) throw new Error("Export job not found.");
    entry.cancelled = true;
    return { job, state: "cancelled", frame: 0, total: entry.total };
  },
  /** The Hub's address for a timelapse video. `stamp` changes when the video is made again, so an old copy isn't played. */
  mediaVideoStream(path: string, stamp: string): string {
    return `/api/media/video?path=${encodeURIComponent(path)}&t=${encodeURIComponent(hubToken() ?? "")}&v=${encodeURIComponent(stamp)}`;
  },
  /** A whole timelapse video. */
  async mediaVideoBlob(path: string, stamp: string): Promise<Blob> {
    const query = `path=${encodeURIComponent(path)}&v=${encodeURIComponent(stamp)}`;
    if (inTauri && (await isJoined())) return new Blob([(await hubBytes(`/api/media/video?${query}`)).bytes as BlobPart], { type: "video/mp4" });
    if (inTauri) return new Blob([await call<ArrayBuffer>("media_video_data", { path })], { type: "video/mp4" });
    if (!inHub) throw new Error("There are no real videos in the preview.");
    const res = await fetch(`/api/media/video?${query}`, { headers: { Authorization: `Bearer ${hubToken() ?? ""}` } });
    if (!res.ok) throw new Error(`The Hub said ${res.status}`);
    return new Blob([await res.arrayBuffer()], { type: "video/mp4" });
  },
  /** Metadata for an exported timelapse `.m4v` video. */
  async mediaVideo(path: string): Promise<MediaVideoInfo> {
    if (remote) return call("media_video", { path });
    return { path, size_bytes: 1_842_000, mime: "video/mp4" };
  },
  /** Reveals a library media file (such as an exported `.m4v`) in Finder / Explorer (desktop only). */
  async mediaReveal(path: string): Promise<void> {
    if (inTauri) return call("media_reveal", { path });
    if (inHub) throw new Error("Opening the file location is only available on the computer running SpoolBook.");
  },
  /** Saves a copy of a library media file to a chosen path on disk (desktop only). */
  async mediaSaveCopy(path: string, dest: string): Promise<void> {
    if (inTauri) return call("media_save_copy", { path, dest });
    if (inHub) throw new Error("Saving to a chosen folder is only available on desktop.");
  },
  /** Requests a short-lived signed download URL for a media file from the Hub (owner & paired devices only). */
  async mediaDownloadToken(path: string): Promise<MediaDownloadToken> {
    if (inHub || (inTauri && (await isJoined()))) return call("media_download_token", { path });
    throw new Error("Signed download links are only used through the Hub.");
  },
  /**
   * Downloads a picture or exported video clip:
   * - Desktop: Save dialog + `media_save_copy`.
   * - Hub / phone: short-lived signed URL (`/api/media/download/<token>`).
   *   On iOS / mobile with Web Share Level 2, offers the native share sheet (`Save Image` / `Save Video`),
   *   falling back to a direct download link.
   */
  async downloadMedia(path: string, suggestedName?: string): Promise<boolean> {
    const fallbackName = suggestedName || path.split("/").pop() || "spoolbook-media";
    if (inTauri) {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const ext = fallbackName.includes(".") ? fallbackName.split(".").pop()! : "";
      const filters = ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined;
      const dest = await save({ defaultPath: fallbackName, filters });
      if (!dest) return false;
      if (await isJoined()) await fromHub<void>("hub_link_save", { path: (await this.mediaDownloadToken(path)).url, dest });
      else await this.mediaSaveCopy(path, dest);
      return true;
    }
    if (inHub) {
      const info = await this.mediaDownloadToken(path);
      const isIOS = typeof navigator !== "undefined" && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
      if (isIOS && typeof navigator !== "undefined" && typeof navigator.share === "function" && typeof navigator.canShare === "function") {
        try {
          const res = await fetch(info.url, { cache: "no-store" });
          if (res.ok) {
            const blob = await res.blob();
            const file = new File([blob], info.filename || fallbackName, { type: info.content_type || blob.type });
            if (navigator.canShare({ files: [file] })) {
              await navigator.share({ files: [file], title: info.filename || fallbackName });
              return true;
            }
          }
        } catch (e) {
          if (e instanceof DOMException && e.name === "AbortError") return false;
        }
      }
      const a = document.createElement("a");
      a.href = info.url;
      a.download = info.filename || fallbackName;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      a.remove();
      return true;
    }
    if (inDemo) {
      return false;
    }
    // Browser preview: download a placeholder.
    const dataUrl = previewPicture(path);
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = fallbackName;
    a.click();
    return true;
  },
  /** Saves or clears (`start = null, end = null`) the non-destructive trim range on a timelapse. */
  async mediaTimelapseTrim(path: string, start: number | null, end: number | null): Promise<MediaTimelapse> {
    if (remote) return call("media_timelapse_trim", { path, start, end });
    const res = await this.mediaTimelapse(path);
    return { ...res, trim: start !== null && end !== null ? { start, end } : null };
  },
  /** Soft-deletes a picture or timelapse (frames + video + sidecar) into the library Trash (30-day retention). */
  async mediaDelete(path: string): Promise<TrashItem> {
    if (inDemo && demoBackend) {
      demoBackend.mediaDelete(path);
      return {
        id: `demo-${Date.now()}`,
        kind: "media_picture",
        title: path.split("/").pop() || "Picture",
        from: path,
        deleted_at: new Date().toISOString(),
        days_left: 30,
        size: 0,
      };
    }
    if (remote) return call("media_delete", { path });
    const idx = previewMedia.findIndex((m) => m.path === path);
    const removed = idx >= 0 ? previewMedia.splice(idx, 1)[0] : null;
    return {
      id: `preview-${Date.now()}`,
      kind: removed?.kind === "timelapse" ? "media_timelapse" : "media_picture",
      title: removed?.file || path.split("/").pop() || "Media",
      from: path,
      deleted_at: new Date().toISOString(),
      days_left: 30,
      size: removed?.video_size ?? 120_000,
    };
  },
  /** Lists all trashed Vault models, Vault files, and Media items (owner-only, desktop only). */
  async trashList(): Promise<TrashListResponse> {
    if (inDemo && demoBackend) return demoBackend.trashList();
    if (inTauri) return call("trash_list");
    if (inHub) throw new Error("Trash is only available on the computer running SpoolBook.");
    const covers: Record<string, string> = {};
    const items: TrashItem[] = previewTrashedModels.map((m) => {
      covers[`model:${m.id}`] = previewPicture(m.artifact.title);
      return {
        id: m.id,
        kind: "vault_model",
        title: m.artifact.title,
        from: `Vault · deleted by ${m.deleted_by}`,
        deleted_at: m.deleted_at,
        days_left: null,
        size: m.size,
        thumbnail: `model:${m.id}`,
        artifact_id: m.artifact.id,
        files_count: m.files_count,
        linked: m.linked,
      };
    });
    return { items, covers };
  },
  /** Restores a trashed Vault model, Vault file, or Media item (owner-only, desktop only). */
  async trashRestore(item: { kind: TrashItem["kind"]; id: string; artifact_id?: string | null; trash_name?: string | null }): Promise<void> {
    if (inDemo && demoBackend) {
      demoBackend.trashRestore(item);
      return;
    }
    if (inTauri) return call("trash_restore", { kind: item.kind, id: item.id, artifactId: item.artifact_id ?? null, trashName: item.trash_name ?? null });
    if (inHub) throw new Error("Trash is only available on the computer running SpoolBook.");
    if (item.kind === "vault_model") {
      const idx = previewTrashedModels.findIndex((m) => m.id === item.id);
      if (idx >= 0) {
        const [entry] = previewTrashedModels.splice(idx, 1);
        if (!previewArtifacts.some((a) => a.id === entry.artifact.id)) previewArtifacts.push(entry.artifact);
      }
    }
  },
  /** Permanently deletes one item from Trash (owner-only, desktop only). */
  async trashDelete(item: { kind: TrashItem["kind"]; id: string; artifact_id?: string | null; trash_name?: string | null }): Promise<void> {
    if (inDemo && demoBackend) {
      demoBackend.trashDelete(item);
      return;
    }
    if (inTauri) return call("trash_delete", { kind: item.kind, id: item.id, artifactId: item.artifact_id ?? null, trashName: item.trash_name ?? null });
    if (inHub) throw new Error("Trash is only available on the computer running SpoolBook.");
    if (item.kind === "vault_model") {
      previewTrashedModels = previewTrashedModels.filter((m) => m.id !== item.id);
    }
  },
  /** Permanently empties all items from Trash (owner-only, desktop only). */
  async trashEmpty(): Promise<{ removed: number; vault_error?: string | null }> {
    if (inDemo && demoBackend) return demoBackend.trashEmpty();
    if (inTauri) return call("trash_empty");
    if (inHub) throw new Error("Trash is only available on the computer running SpoolBook.");
    const removed = previewTrashedModels.length;
    previewTrashedModels = [];
    return { removed };
  },
  /** Direct Hub streaming/download URL for an exported timelapse `.m4v` video. */
  mediaVideoDownloadUrl(path: string, download = true): string {
    const params = new URLSearchParams({ path });
    if (download) params.set("download", "1");
    const tok = hubToken();
    if (tok) params.set("t", tok);
    return `/api/media/video?${params.toString()}`;
  },
  /** Live timelapse recording status for a printer. */
  async mediaTimelapseLive(printer: string): Promise<LiveTimelapseStatus> {
    if (inDemo) {
      return {
        printer,
        state: "stopped",
        frame_count: 0,
        can_start: false,
        cannot_start_reason: "Not in the demo.",
      };
    }
    if (remote) return call("media_timelapse_live", { printer });
    const cur = previewLiveTimelapse.get(printer);
    if (cur) return cur;
    const base: LiveTimelapseStatus = {
      printer,
      state: "recording",
      frame_count: 18,
      style_used: "steady",
      pacing: "steady",
      interval_secs: 20,
      last_frame: "media/kobra/2026/20261222-140000-timelapse/0018.jpg",
      sidecar_path: "media/kobra/2026/20261222-140000-timelapse.json",
      folder: "media/kobra/2026/20261222-140000-timelapse",
      started_at: new Date(Date.now() - 18 * 20_000).toISOString(),
      can_start: true,
    };
    previewLiveTimelapse.set(printer, base);
    return base;
  },
  /** Starts or stops SpoolBook timelapse recording for an active print. */
  async mediaTimelapseControl(printer: string, action: "start" | "stop"): Promise<LiveTimelapseStatus> {
    if (inDemo) throw new Error("Not in the demo.");
    if (remote) return call("media_timelapse_control", { printer, action });
    const prev = await this.mediaTimelapseLive(printer);
    const next: LiveTimelapseStatus =
      action === "stop"
        ? { ...prev, state: "stopped", can_start: true }
        : { ...prev, state: "recording", frame_count: Math.max(prev.frame_count, 1), can_start: true, reason: null, reason_detail: null };
    previewLiveTimelapse.set(printer, next);
    return next;
  },
  /** The empty-plate picture for the plate on the printer now. */
  async watchPlate(id: string): Promise<{ key: string; name: string; picture: string | null }> {
    if (remote) return wcall("watch_plate", { id });
    return { key: "plate", name: "the plate", picture: null };
  },
  /** Saves the picture you looked at as the empty-plate picture for the plate on the printer now. */
  async watchPlateSave(id: string, picture: string): Promise<{ key: string; name: string; picture: string | null }> {
    if (remote) return wcall("watch_plate_save", { id, picture });
    return { key: "plate", name: "the plate", picture };
  },
  /** Takes a picture now and compares it with the empty-plate picture. */
  async watchPlateCheck(id: string): Promise<PlateCheckResult> {
    if (remote) return wcall("watch_plate_check", { id });
    return { key: "plate", name: "the plate", has_picture: false, now: await api.printerCamera(id) };
  },
  // ---- Vault (spec §4.8, §6f) ----
  /** Where the model store is, and the categories. */
  async vaultStore(): Promise<VaultStore> {
    if (inDemo && demoBackend) return demoBackend.vaultStore();
    if (remote) return vcall("vault_store");
    return { ...previewStore };
  },
  async vaultStoreSet(location: "library" | "elsewhere", path?: string | null, categories?: VaultCategory[]): Promise<VaultStore> {
    if (remote) return vcall("vault_store_set", { location, path: path ?? null, categories: categories ?? null });
    const nextPath = location === "library" ? previewStore.default_path : path ?? "";
    const ready = location === "library" || nextPath.trim().length > 0;
    previewStore = { ...previewStore, location, path: nextPath, ready, reason: ready ? null : "not_set_here", problem: ready ? null : "This library keeps its models in a separate folder. Tell SpoolBook where that folder is on this computer.", categories: categories ?? previewStore.categories };
    return { ...previewStore };
  },
  /** Sets this computer's local path for an external model store without touching shared library settings. */
  async vaultStoreSetPath(path: string): Promise<VaultStore> {
    if (inTauri) return vcall("vault_store_set_path", { path });
    if (inHub) throw new Error("Setting this computer's model folder can only be done on the computer running SpoolBook.");
    const trimmed = path.trim();
    previewStore = { ...previewStore, path: trimmed, ready: trimmed.length > 0, reason: trimmed.length > 0 ? null : "not_set_here", problem: trimmed.length > 0 ? null : "This library keeps its models in a separate folder. Tell SpoolBook where that folder is on this computer." };
    return { ...previewStore };
  },
  /** Checks whether a candidate folder contains any of this library's model folders (folder names only). */
  async vaultStoreCheck(path: string): Promise<VaultStoreCheck> {
    if (inTauri) return vcall("vault_store_check", { path });
    if (inHub) throw new Error("Checking a model folder can only be done on the computer running SpoolBook.");
    return { total: previewArtifacts.length, matched: !/empty|wrong/i.test(path) };
  },
  async vaultList(): Promise<StoredRecord<Artifact>[]> {
    if (inDemo && demoBackend) return demoBackend.vaultList();
    if (remote) return (await call<{ records: StoredRecord<Artifact>[] }>("list_records", { kind: "artifact" })).records;
    return previewArtifacts.map((a) => ({ path: `artifacts/${a.id}.json`, version: "v", record: a }));
  },
  /** Looks at a file, folder or zip before it comes in (desktop). */
  async vaultInspect(path: string): Promise<VaultInspect> {
    if (remote) return vcall("vault_inspect", { path });
    const folder = !/\.[a-z0-9]+$/i.test(path);
    const name = path.split(/[\\/]/).pop() || path;
    return { kind: folder ? "folder" : "3mf", name, title: name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "), designer: folder ? null : "Lundo", license: folder ? null : "CC-BY-4.0", description: null, url: null, files: [{ path: name, size: 1_250_000, role: "model" }], total: 1_250_000, models: folder ? 12 : 1, images: folder ? 3 : 1, docs: folder ? 1 : 0, plates: folder ? null : 2, objects: [], can_link: folder, cover: previewPicture(name) };
  },
  async vaultAdd(path: string, plan: VaultPlan): Promise<StoredRecord<Artifact>> {
    if (remote) return vcall("vault_add", { path, plan });
    const id = plan.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "model";
    const a: Artifact = { id, title: plan.title, tags: plan.tags, ownership: "personal", category: plan.category, subcategory: plan.subcategory ?? undefined, genre: plan.genre?.trim() || undefined, universe: plan.universe?.trim() || undefined, scale: plan.scale?.trim() || undefined, kind: plan.kind?.trim() || undefined, store: "preview", folder: `personal/${plan.category}/${id}`, source: { kind: "3mf", original_name: path }, files: [], created_at: new Date().toISOString() };
    previewArtifacts.push(a);
    return { path: `artifacts/${id}.json`, version: "v", record: a };
  },
  /** A model started from just a name: its folder, with no files yet. */
  async vaultNew(plan: VaultPlan): Promise<StoredRecord<Artifact>> {
    if (remote) return vcall("vault_new", { ...plan });
    const id = plan.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "model";
    const a: Artifact = { id, title: plan.title, tags: plan.tags, ownership: "personal", category: plan.category, subcategory: plan.subcategory ?? undefined, genre: plan.genre?.trim() || undefined, universe: plan.universe?.trim() || undefined, scale: plan.scale?.trim() || undefined, kind: plan.kind?.trim() || undefined, store: "preview", folder: `personal/${plan.category}/${id}`, source: { kind: "new", original_name: "" }, files: [], created_at: new Date().toISOString() };
    previewArtifacts.push(a);
    return { path: `artifacts/${id}.json`, version: "v", record: a };
  },
  async vaultRevision(id: string, path: string, branch: string, notes: string): Promise<StoredRecord<Artifact>> {
    if (remote) return vcall("vault_revision", { id, path, branch, notes });
    throw new Error("Revisions need the desktop app.");
  },
  async vaultUpdate(id: string, changes: Partial<{ title: string; description: string; tags: string[]; url: string; designer: string; license: string; ownership: string; owner: string; category: string; subcategory: string; genre: string; universe: string; scale: string; kind: string; cover: string; parts: VaultPart[]; print_pictures: PrintPicture[] }>): Promise<StoredRecord<Artifact>> {
    if (inDemo && demoBackend) return demoBackend.vaultUpdate(id, changes);
    if (remote) return vcall("vault_update", { id, ...changes });
    const a = previewArtifacts.find((x) => x.id === id);
    if (!a) throw new Error(`No model ${id} in the Vault.`);
    const { ownership, owner, category, subcategory, ...rest } = changes;
    Object.assign(a, rest);
    if (changes.genre !== undefined) a.genre = changes.genre.trim() || undefined;
    if (changes.universe !== undefined) a.universe = changes.universe.trim() || undefined;
    if (changes.scale !== undefined) a.scale = changes.scale.trim() || undefined;
    if (changes.kind !== undefined) a.kind = changes.kind.trim() || undefined;
    if (ownership !== undefined) a.ownership = ownership;
    if (owner !== undefined) a.owner = owner.trim() ? owner.trim() : undefined;
    if (category !== undefined) a.category = category;
    if (subcategory !== undefined) a.subcategory = subcategory.trim() ? subcategory.trim() : undefined;
    if (ownership !== undefined || owner !== undefined || category !== undefined || subcategory !== undefined) {
      const slug = a.folder.split("/").pop() || a.id;
      const ownSeg = a.ownership || "personal";
      const hasOwner = ownSeg === "for-sale" || ownSeg === "client-owned" || ownSeg === "client";
      const ownerSeg = hasOwner && a.owner ? a.owner.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") : "";
      const catSeg = a.category || "other";
      const subSeg = a.subcategory || "";
      a.folder = [ownSeg, ownerSeg, catSeg, subSeg, slug].filter(Boolean).join("/");
    }
    if (changes.cover?.startsWith("media/")) a.cover = "images/print-cover.jpg";
    a.updated_at = new Date().toISOString();
    if (changes.url !== undefined || changes.designer !== undefined || changes.license !== undefined) a.source = { ...a.source, url: changes.url ?? a.source.url, designer: changes.designer ?? a.source.designer, license: changes.license ?? a.source.license };
    return { path: `artifacts/${id}.json`, version: "v", record: { ...a } };
  },
  /** A picture of the model (its grid picture when no path), as a data URL. */
  async vaultImage(id: string, path?: string): Promise<string | null> {
    if (inDemo && demoBackend) return demoBackend.vaultImage(id);
    if (remote) return vcall("vault_image", { id, path: path ?? null });
    const a = previewArtifacts.find((x) => x.id === id);
    return a ? previewPicture(path ?? a.title) : null;
  },
  /** Opens a model's file (or its folder) in its own app, in Finder/Explorer, or in a slicer (desktop). */
  async vaultOpen(id: string, how: "open" | "reveal" | "slicer", path?: string, slicer?: string): Promise<void> {
    if (how === "slicer" && path && slicer && (await onJoinedComputer())) {
      if (inTauri) await fromHub("hub_copy_open", { id, path, work: false, slicer });
      return;
    }
    if (remote) return vcall("vault_open", { id, how, path: path ?? null, slicer: slicer ?? null });
  },
  async vaultRefresh(id: string): Promise<StoredRecord<Artifact>> {
    if (remote) return vcall("vault_refresh", { id });
    const a = previewArtifacts.find((x) => x.id === id)!;
    return { path: `artifacts/${id}.json`, version: "v", record: a };
  },
  async vaultLocate(id: string, path: string): Promise<StoredRecord<Artifact>> {
    return vcall("vault_locate", { id, path });
  },
  async vaultRemove(id: string): Promise<void> {
    if (remote) return vcall("vault_remove", { id });
    previewArtifacts = previewArtifacts.filter((a) => a.id !== id);
  },
  /** Moves a whole model to Trash in the model store and deletes its Library record. */
  async vaultModelTrash(id: string): Promise<ModelTrashManifest> {
    if (inDemo && demoBackend) return demoBackend.vaultModelTrash(id);
    if (remote) return vcall("vault_model_trash", { id });
    const idx = previewArtifacts.findIndex((a) => a.id === id);
    if (idx < 0) throw new Error(`No model ${id} in the Vault.`);
    const [art] = previewArtifacts.splice(idx, 1);
    const linked = Boolean(art.link);
    const manifest: ModelTrashManifest = {
      id: `preview-model-${Date.now()}-${art.id}`,
      artifact: art,
      from_folder: art.folder,
      deleted_at: new Date().toISOString(),
      deleted_by: "This Mac",
      size: linked ? 0 : art.files.reduce((s, f) => s + (f.size || 0), 0),
      files_count: art.files.length,
      linked,
    };
    previewTrashedModels.unshift(manifest);
    return manifest;
  },
  /** Models in the store that the Vault doesn't list. */
  async vaultFound(): Promise<{ id: string; title: string; folder: string; files: number; linked: boolean }[]> {
    if (remote) return vcall("vault_found");
    return [];
  },
  /** Makes a model's .3mf project from its parts: as they are, or oriented by OrcaSlicer. */
  async vaultMakeProject(id: string, orient: boolean): Promise<{ record: StoredRecord<Artifact>; notes: string[] }> {
    if (remote) return vcall("vault_make_project", { id, orient });
    const a = previewArtifacts.find((x) => x.id === id)!;
    return { record: { path: `artifacts/${id}.json`, version: "v", record: a }, notes: orient ? ["Orientation was chosen automatically: check it before printing."] : [] };
  },
  // ---- Model sites (spec "Portals") ----
  async portalSites(): Promise<{ id: string; name: string; url: string; open: boolean; page?: string | null }[]> {
    if (inDemo) return [];
    if (inTauri) {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke("portal_sites");
    }
    return [
      { id: "makerworld", name: "MakerWorld", url: "https://makerworld.com/", open: true, page: "https://makerworld.com/en/models/12345" },
      { id: "printables", name: "Printables", url: "https://www.printables.com/", open: false },
      { id: "thingiverse", name: "Thingiverse", url: "https://www.thingiverse.com/", open: false },
      { id: "thangs", name: "Thangs", url: "https://thangs.com/", open: false },
      { id: "cults3d", name: "Cults3D", url: "https://cults3d.com/", open: false },
      { id: "myminifactory", name: "MyMiniFactory", url: "https://www.myminifactory.com/", open: false },
    ];
  },
  async portalOpen(site: string, url?: string): Promise<void> {
    if (inDemo) return;
    if (!inTauri) {
      window.open(url ?? "about:blank", "_blank");
      return;
    }
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke("portal_open", { args: { site, url: url ?? null } });
  },
  async portalGo(site: string, how: "back" | "forward" | "reload" | "home"): Promise<void> {
    if (!inTauri) return;
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke("portal_go", { args: { site, how } });
  },
  // ---- Vault watchers (spec §6f Watchers) ----
  async vaultWatchers(): Promise<VaultWatchers> {
    if (inDemo) return { device: "demo", device_name: "Demo", hub: null, tokens: WATCH_TOKENS, types: ["3mf", "stl"], default_pattern: "[FilenameNoExt]", review_tag: "incoming-review", watchers: [] };
    if (remote) return vcall("vault_watchers");
    return { device: "preview", device_name: "This Mac", hub: { device: "hub", name: "40-Eridani-A" }, tokens: WATCH_TOKENS, types: ["3mf", "stl", "obj", "step", "stp", "zip"], default_pattern: "[Sidecar:title|FilenameNoExt]", review_tag: "incoming-review", watchers: previewWatchers };
  },
  async vaultWatcherSave(watcher: Partial<VaultWatcher>, folder: string, takeExisting: boolean): Promise<VaultWatcher> {
    if (remote) return vcall("vault_watcher_save", { watcher: { id: "", ...watcher }, folder, take_existing: takeExisting });
    const w = { ...(previewWatchers.find((x) => x.id === watcher.id) ?? {}), ...watcher, id: watcher.id || `w${previewWatchers.length + 1}`, folders: { [watcher.runs_on || "hub"]: folder }, runs_here: false, folder_here: folder, state: "elsewhere" } as VaultWatcher;
    previewWatchers = [...previewWatchers.filter((x) => x.id !== w.id), w];
    return w;
  },
  async vaultWatcherDelete(id: string): Promise<void> {
    if (remote) return vcall("vault_watcher_delete", { id });
    previewWatchers = previewWatchers.filter((x) => x.id !== id);
  },
  async vaultWatcherPause(id: string, paused: boolean): Promise<VaultWatcher> {
    if (remote) return vcall("vault_watcher_pause", { id, paused });
    const w = previewWatchers.find((x) => x.id === id)!;
    w.paused = paused;
    w.state = paused ? "paused" : "elsewhere";
    return w;
  },
  async vaultWatcherRun(id: string): Promise<{ taken: number; duplicates: number; failed: number; waiting: number; models: string[] }> {
    if (remote) return vcall("vault_watcher_run", { id });
    return { taken: 0, duplicates: 0, failed: 0, waiting: 0, models: [] };
  },
  async vaultWatcherTakeover(id: string, folder: string): Promise<VaultWatcher> {
    return vcall("vault_watcher_takeover", { id, folder });
  },
  async vaultWatcherRetry(id: string, file: string): Promise<VaultWatcher> {
    return vcall("vault_watcher_retry", { id, file });
  },
  async vaultWatcherDry(watcher: Partial<VaultWatcher>, folder: string): Promise<WatcherPreviewRow[]> {
    if (remote) return vcall("vault_watcher_dry", { watcher: { id: "", name: "", ...watcher }, folder });
    return [
      { path: "Cable Clip.stl", is_dir: false, size: 84_000, action: "take", title: "Cable Clip", folder: "personal/other/cable-clip" },
      { path: "Benchy.3mf", is_dir: false, size: 3_100_000, action: "wait", title: "Benchy", folder: "personal/other/benchy" },
    ];
  },
  async vaultWatcherName(pattern: string, sample: string, name: string, category: string, subcategory: string, ownership: string): Promise<{ title: string; folder: string }> {
    if (remote) return vcall("vault_watcher_name", { pattern, sample, name, category, subcategory, ownership });
    const stem = sample.replace(/\.[^.]+$/, "");
    const title = pattern.replace(/\[([^\]]+)\]/g, (_, t: string) => (t.includes("FilenameNoExt") ? stem : t === "Category" ? category : t === "WatcherName" ? name : t === "FilenameWithExt" ? sample : "")).replace(/^[-_ ]+|[-_ ]+$/g, "") || stem;
    return { title, folder: `personal/${category || "other"}/${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` };
  },
  /** How many models are tagged Incoming review (for the sidebar). */
  async vaultReviewCount(): Promise<number> {
    if (remote) return vcall("vault_review_count");
    return previewArtifacts.filter((a) => a.tags.includes("incoming-review")).length;
  },
  async vaultRestore(folders: string[]): Promise<number> {
    return vcall("vault_restore", { folders });
  },
  /** Working copies in the model's work folder: opened in a slicer, or new projects. */
  async vaultWork(id: string): Promise<VaultWork[]> {
    if (inDemo) return [];
    if (inTauri && (await isJoined())) {
      // The copies on this computer still show while the Hub is away.
      const [mine, hubs] = await Promise.all([fromHub<VaultWork[]>("hub_copy_list", { id }), vcall<VaultWork[]>("vault_work", { id }).catch(() => [])]);
      return [...mine.map((w) => ({ ...w, here: true })), ...hubs];
    }
    if (remote) return vcall("vault_work", { id });
    if (id === "swing-bin" && previewHubLink.mode === "hub") return [{ file: "swing-bin.3mf", from: "swing-bin.3mf", rev: null, changed: true, size: 3_500_000, note: "", kind: "project", here: true, backed_up: true }, { file: "swing-bin_AC-KobraS1M.3mf", from: "", rev: null, changed: true, size: 2_100_000, note: "Set up for Big One", kind: "project" }];
    return id === "swing-bin" ? [{ file: "swing-bin.3mf", from: "swing-bin.3mf", rev: "r2", changed: true, size: 3_500_000, note: "", kind: "project" }, { file: "swing-bin_AC-KobraS1M.gcode.3mf", from: "", rev: null, changed: true, size: 2_100_000, note: "", kind: "sliced" }] : [];
  },
  async vaultWorkKeep(id: string, file: string, branch: string, notes: string, here = false): Promise<StoredRecord<Artifact>> {
    if (inTauri && here) {
      const path = await fromHub<string>("hub_copy_path", { id, file });
      const kept = await vcall<StoredRecord<Artifact>>("vault_revision", { id, path, branch, notes });
      // It's in the Vault now, so a copy that can't be removed doesn't make this fail.
      await fromHub("hub_copy_discard", { id, file }).catch(() => {});
      return kept;
    }
    return vcall("vault_work_keep", { id, file, branch, notes });
  },
  /** Puts a working copy over the revision it came from (the old file goes to the model's trash). */
  async vaultWorkOverwrite(id: string, file: string, notes: string): Promise<StoredRecord<Artifact>> {
    return vcall("vault_work_overwrite", { id, file, notes });
  },
  /** Copies (or links loose parts) more files into a model: parts into a group, documents, pictures. */
  async vaultAddFiles(id: string, paths: string[], kind: "part" | "doc" | "image", group = "", link = false): Promise<StoredRecord<Artifact>> {
    if (remote) return vcall("vault_add_files", { id, paths, kind, group, link });
    const a = previewArtifacts.find((x) => x.id === id)!;
    for (const p of paths) {
      const name = p.split(/[\\/]/).pop()!;
      const path = kind === "part" ? `source/${group ? `${group}/` : ""}${name}` : `${kind === "doc" ? "guides" : "images"}/${name}`;
      const canLink = link && kind === "part" && /\.(stl|obj|step|stp|ply|amf)$/i.test(name);
      a.files.push({ path, size: 1000, sha256: "", role: kind === "part" ? "model" : kind, ...(canLink ? { linked: { preview: p } } : {}) });
      if (kind === "part") a.parts = [...(a.parts ?? []), { path, name: name.replace(/\.[^.]+$/, ""), group, qty: 1 }];
    }
    return { path: `artifacts/${id}.json`, version: "v", record: a };
  },
  /** Points a missing per-file link to its new path on the Hub's computer. */
  async vaultFileLocate(id: string, path: string, target: string, acceptChanged = false): Promise<VaultFileLocateResult> {
    if (remote) return vcall("vault_file_locate", { id, path, target, accept_changed: acceptChanged });
    const a = previewArtifacts.find((x) => x.id === id)!;
    const f = a.files.find((x) => x.path === path);
    if (f) {
      f.linked = { ...(f.linked ?? {}), preview: target };
      f.missing = false;
    }
    return { status: "ok", record: { path: `artifacts/${id}.json`, version: "v", record: { ...a } } };
  },
  /** Copies a linked file, all linked files, or a linked folder into the model store. */
  async vaultCopyIn(id: string, opts: { path?: string; all?: boolean } = {}): Promise<StoredRecord<Artifact>> {
    if (remote) return vcall("vault_copy_in", { id, path: opts.path ?? null, all: !!opts.all });
    const a = previewArtifacts.find((x) => x.id === id)!;
    if (a.link) {
      delete a.link;
    } else if (opts.all) {
      for (const f of a.files) {
        delete f.linked;
        delete f.missing;
      }
    } else if (opts.path) {
      const f = a.files.find((x) => x.path === opts.path);
      if (f) {
        delete f.linked;
        delete f.missing;
      }
    }
    return { path: `artifacts/${id}.json`, version: "v", record: { ...a } };
  },
  /** The Vault model a queued sliced file came from (by its name), if any. */
  async vaultSlicedMatch(printer: string, job: string): Promise<{ artifact: string; title: string; from: string } | null> {
    if (remote) return vcall("vault_sliced_match", { id: printer, job });
    return { artifact: "swing-bin", title: "Swing Bin", from: ".spoolbook/work/swing-bin_AC-KobraS1M.3mf" };
  },
  /** Keeps a queued sliced file in a model's sliced/ folder. */
  async vaultSlicedKeep(printer: string, job: string, artifact: string, code?: string, from?: string): Promise<StoredRecord<Artifact>> {
    return vcall("vault_sliced_keep", { id: printer, job, artifact, code: code ?? null, from: from ?? null });
  },
  /** Time, grams, filaments and the picture of a sliced file kept with a model. */
  async vaultSlicedInfo(artifact: string, path: string, work = false): Promise<SlicedFile> {
    if (inDemo && demoBackend) return demoBackend.vaultSlicedInfo(artifact, path);
    if (remote) return vcall("vault_sliced_info", { artifact, path, work });
    return { name: path.split("/").pop() || path, size: 2_100_000, kind: "gcode.3mf", plate: 1, time_s: 5400, total_g: 41.2, printer: "Anycubic Kobra S1 Max", filaments: [{ index: 0, material: "PLA", color: "#2f6fd6", grams: 41.2 }] };
  },
  /**
   * A sliced file kept with a model, readable a piece at a time, for the G-code
   * preview: the Hub answers byte ranges on a phone, the app reads the file on
   * the computer.
   */
  async vaultSlicedSource(artifact: string, path: string, work = false): Promise<RangeSource> {
    if (inHub) {
      const url = `/api/sliced?${new URLSearchParams({ artifact, path, work: work ? "true" : "false" })}`;
      const piece = async (from: number, to: number): Promise<Response> => {
        let res: Response;
        try {
          res = await fetch(url, { headers: { Authorization: `Bearer ${hubToken() ?? ""}`, Range: `bytes=${from}-${to}` }, cache: "no-store" });
        } catch {
          throw new Error("Can't reach the Hub right now.");
        }
        if (res.status === 401) throw new NotPaired("This device isn't paired with the Hub.");
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `The Hub said ${res.status}`);
        return res;
      };
      const first = await piece(0, 0);
      const size = Number(first.headers.get("Content-Range")?.split("/")[1] ?? NaN);
      if (!Number.isFinite(size)) throw new Error("The Hub didn't say how big the file is. Update SpoolBook on the computer.");
      return {
        size,
        async read(offset, length) {
          const out = new Uint8Array(length);
          let got = 0;
          // The Hub sends at most 32 MB a time; ask again for the rest.
          while (got < length) {
            const b = new Uint8Array(await (await piece(offset + got, offset + length - 1)).arrayBuffer());
            if (!b.length) break;
            out.set(b.subarray(0, length - got), got);
            got += b.length;
          }
          return got < length ? out.subarray(0, got) : out;
        },
      };
    }
    if (!inTauri) {
      // Browser preview: one sample file stands in for every sliced file.
      const res = await fetch("/__preview/sample.gcode.3mf");
      if (!res.ok) throw new Error("Previewing a kept file needs the desktop app or the Hub. Open a sliced file from this computer instead.");
      const blob = await res.blob();
      return { size: blob.size, read: async (o, n) => new Uint8Array(await blob.slice(o, o + n).arrayBuffer()) };
    }
    if (await isJoined()) {
      const url = `/api/sliced?${new URLSearchParams({ artifact, path, work: work ? "true" : "false" })}`;
      const { size } = await hubBytes(url, 0, 0);
      return {
        size,
        async read(offset, length) {
          const out = new Uint8Array(length);
          let got = 0;
          while (got < length && offset + got < size) {
            const { bytes } = await hubBytes(url, offset + got, offset + length - 1);
            if (!bytes.length) break;
            out.set(bytes.subarray(0, length - got), got);
            got += bytes.length;
          }
          return got < length ? out.subarray(0, got) : out;
        },
      };
    }
    const { invoke } = await import("@tauri-apps/api/core");
    const bytes = async (offset: number, len: number) => new Uint8Array(await invoke<ArrayBuffer>("vault_sliced_piece", { artifact, path, work, offset, len }));
    const sz = await bytes(0, 0);
    const size = new DataView(sz.buffer, sz.byteOffset, 8).getUint32(0, true) + new DataView(sz.buffer, sz.byteOffset, 8).getUint32(4, true) * 2 ** 32;
    return { size, read: (offset, length) => bytes(offset, length) };
  },
  /** A .3mf's details: settings, filaments, plates with their objects and pictures. */
  async vaultProjectSheet(id: string, path: string, work = false): Promise<ProjectSheet> {
    if (remote) return vcall("vault_project_sheet", { id, path, work });
    return {
      info: { app: "OrcaSlicer-2.5.4", printer: "Bambu Lab A1 0.4 nozzle", process: "0.20mm Standard @BBL A1", nozzle: 0.4, filaments: ["Generic PLA", "Inland PLA+"], colors: ["#1a1a1a", "#3aa655"], types: ["PLA", "PLA"], objects: [{ name: "Bin", size: [120, 80, 60] }, { name: "Hinge pin", size: [4, 4, 70] }], plates: 2, painted: false, object_settings: [], used: [true, true] },
      problem: null,
      printer_model: "Bambu Lab A1",
      plates: [
        { index: 1, name: "Bin", objects: [{ name: "Bin", count: 1, filament: 1 }] },
        { index: 2, name: "", objects: [{ name: "Hinge pin", count: 4, filament: 2 }] },
        // Long names, so the layout check sees plate cards with text that must wrap.
        { index: 3, name: "Freya cabinet drawer fronts and handles, second batch", objects: [{ name: "Freya_cabinet_Drawer_plain_plate01_PLA_0.16_7h27m.stl", count: 2, filament: 1 }] },
      ],
    };
  },
  /** Slicers on the computer with the model store that can slice from their command line. */
  async vaultSliceSlicers(): Promise<{ id: string; name: string }[]> {
    if (inDemo) return [];
    if (remote) return vcall("vault_slice_slicers");
    return [{ id: "orcaslicer", name: "OrcaSlicer" }];
  },
  /** Slices a .3mf of a model in the background with the project's own settings; returns the job. */
  async vaultSliceStart(id: string, path: string, opts: { work?: boolean; plate?: number; strict?: boolean; mixTemp?: boolean; slicer?: string } = {}): Promise<string> {
    if (remote) return vcall("vault_slice_start", { id, path, work: !!opts.work, plate: opts.plate ?? 0, strict: !!opts.strict, mix_temp: !!opts.mixTemp, slicer: opts.slicer ?? null });
    previewSlice = { job: "preview", state: "running", artifact: id, source: path, slicer: "OrcaSlicer", seconds: 0, stage: "Slicing", warnings: [], error: "", file: "", at: Date.now() };
    return "preview";
  },
  /** Where a slice is; a finished one is kept in its model. */
  async vaultSliceStatus(job: string): Promise<SliceStatus> {
    if (remote) return vcall("vault_slice_status", { job });
    if (!previewSlice) throw new Error("That slice isn't known here any more.");
    const s = previewSlice;
    s.seconds = Math.round((Date.now() - s.at) / 1000);
    const stages = ["Opening the project", "Generating walls", "Generating infill toolpath", "Generating G-code", "Saving the sliced project"];
    if (s.state === "running") Object.assign(s, { percent: Math.min(97, ((Date.now() - s.at) / 4000) * 100), plate: 1, plate_count: 1, stage: stages[Math.min(4, Math.floor((Date.now() - s.at) / 800))] });
    if (s.state === "running" && s.seconds >= 4)
      Object.assign(s, {
        state: "done", stage: "", percent: 100, file: `sliced/${s.source.split("/").pop()!.replace(/\.3mf$/i, "")}.gcode.3mf`,
        plates: [{ plate: 1, time_s: 4930, grams: 61.4, cost: 1.23, layers: 240, filament_changes: 12, support_g: 4.2, tower_g: 3.1, flush_g: 9.8, filaments: [{ id: 1, grams: 48.2, meters: 16.1 }, { id: 2, grams: 13.2, meters: 4.4 }], objects: [{ name: "Bin", grams: 48.3, support_g: 4.2 }] }],
      });
    return { ...s };
  },
  async vaultSliceCancel(job: string): Promise<SliceStatus> {
    if (remote) return vcall("vault_slice_cancel", { job });
    if (previewSlice) previewSlice.state = "cancelled";
    return { ...previewSlice! };
  },
  /** The slice running now on the computer with the model store, if any. */
  async vaultSliceCurrent(): Promise<SliceStatus | null> {
    if (remote) return vcall("vault_slice_current");
    return previewSlice?.state === "running" ? { ...previewSlice } : null;
  },
  /** Puts a sliced file kept with a model into a printer's queue; returns the job. */
  async vaultSlicedQueue(printer: string, artifact: string, path: string, work = false): Promise<string> {
    return vcall("vault_sliced_queue", { id: printer, artifact, path, work });
  },
  /** Your label, notes, status and favorite on a file; `rename` gives it a new file name. */
  async vaultFileEdit(id: string, path: string, edit: { label?: string; notes?: string; status?: string; favorite?: boolean; rename?: string }): Promise<StoredRecord<Artifact>> {
    if (remote) return vcall("vault_file_edit", { id, path, ...edit });
    const a = previewArtifacts.find((x) => x.id === id)!;
    const f = a.files.find((x) => x.path === path)!;
    Object.assign(f, { label: edit.label ?? f.label, notes: edit.notes ?? f.notes, status: edit.status ?? f.status, favorite: edit.favorite ?? f.favorite });
    if (edit.rename) f.path = `${path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : ""}${edit.rename}`;
    return { path: `artifacts/${id}.json`, version: "v", record: a };
  },
  /** Moves a file to the model's trash (30 days). */
  async vaultFileDelete(id: string, path: string): Promise<StoredRecord<Artifact>> {
    if (remote) return vcall("vault_file_delete", { id, path });
    const a = previewArtifacts.find((x) => x.id === id)!;
    a.files = a.files.filter((x) => x.path !== path);
    return { path: `artifacts/${id}.json`, version: "v", record: a };
  },
  async vaultTrash(id: string): Promise<{ file: string; from: string; at: string; size: number }[]> {
    if (inDemo) return [];
    if (remote) return vcall("vault_trash", { id });
    return id === "swing-bin" ? [{ file: "20261214T2310_swing-bin_old.gcode.3mf", from: "sliced/swing-bin_old.gcode.3mf", at: "2026-12-14T23:10:00Z", size: 1_800_000 }] : [];
  },
  async vaultTrashRestore(id: string, file: string): Promise<StoredRecord<Artifact>> {
    return vcall("vault_trash_restore", { id, path: file });
  },
  async vaultWorkDiscard(id: string, file: string, here = false): Promise<void> {
    if (inTauri && here) return fromHub("hub_copy_discard", { id, file });
    if (remote) return vcall("vault_work_discard", { id, file });
  },
  /** Opens a working copy again in a slicer, or shows it in Finder/Explorer (no slicer). */
  async vaultWorkOpen(id: string, file: string, slicer?: string, here = false): Promise<void> {
    if (inTauri && here) return fromHub("hub_copy_again", { id, file, slicer: slicer ?? null });
    // A copy on the Hub, from a computer connected to it: get it, then open it here.
    if (inTauri && slicer && (await isJoined())) return fromHub("hub_copy_open", { id, path: file, work: true, slicer });
    if (remote) return vcall("vault_work_open", { id, file, slicer: slicer ?? null });
  },
  /** On a computer connected to a Hub: changed copies here that aren't a revision yet. */
  async vaultUnsent(): Promise<{ id: string; file: string; backed_up: boolean }[]> {
    if (!(await onJoinedComputer())) return [];
    return inTauri ? fromHub("hub_copy_unsent", {}) : [{ id: "swing-bin", file: "swing-bin.3mf", backed_up: true }];
  },
  /** Backups on the Hub of a model's working copies on the computers connected to it. */
  async vaultDrafts(id: string): Promise<VaultDraft[]> {
    if (inTauri) return vcall("vault_drafts", { id });
    if (inHub || inDemo || id !== "swing-bin") return [];
    const here = (await onJoinedComputer()) ? [{ ...previewDrafts[0], device: "d1", computer: "This computer", mine: true }] : [];
    return [...here, ...previewDrafts];
  },
  /** Makes such a backup the newest revision. The copy on that computer stays. */
  async vaultDraftKeep(id: string, device: string, file: string, branch: string, notes: string): Promise<StoredRecord<Artifact>> {
    return vcall("vault_draft_keep", { id, device, file, branch, notes });
  },
  /** Throws such a backup away: only on the Hub's computer. */
  async vaultDraftDiscard(id: string, device: string, file: string): Promise<void> {
    return vcall("vault_draft_discard", { id, device, file });
  },
  /** A file's full path on this computer (kept, or a working copy). */
  async vaultPath(id: string, path: string, work = false): Promise<string> {
    if (remote) return vcall("vault_path", { id, path, work });
    return `/Models/${id}/${path}`;
  },
  /** A model's triangles for the 3D viewer. */
  async vaultMesh(id: string, path: string, work = false): Promise<VaultMesh> {
    if (remote) return vcall("vault_mesh", { id, path, work });
    // A small box, so the viewer can be tried in the browser preview.
    const v = (x: number, y: number, z: number) => [x * 40, y * 25, z * 18];
    const q = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
    const p = [v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(0, 1, 0), v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)];
    const f = [...q(p[0], p[3], p[2], p[1]), ...q(p[4], p[5], p[6], p[7]), ...q(p[0], p[1], p[5], p[4]), ...q(p[1], p[2], p[6], p[5]), ...q(p[2], p[3], p[7], p[6]), ...q(p[3], p[0], p[4], p[7])];
    const bytes = new Uint8Array(new Float32Array(f).buffer);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return { data: btoa(bin), triangles: 12, thinned: false, size: [40, 25, 18] };
  },
  /** A .3mf project's plates, bed geometry, filaments, and object placements (desktop-only). */
  async vaultProjectView(id: string, path: string, work = false): Promise<ProjectView> {
    if (inTauri) {
      return call("vault_project_view", { id, path, work });
    }
    if (inHub) throw new Error("The .3mf project viewer is only available in the desktop app.");
    return path.endsWith("_tall.3mf") ? previewEggView() : previewProjectView();
  },
  /** One object's triangles in object space for the .3mf project viewer (desktop-only). */
  async vaultProjectMesh(id: string, path: string, work = false, objectId: string, budget?: number): Promise<ProjectMesh> {
    if (inTauri) {
      return call("vault_project_mesh", { id, path, work, objectId, budget: budget ?? null });
    }
    if (inHub) throw new Error("The .3mf project viewer is only available in the desktop app.");
    return objectId === "egg" ? previewEggMesh() : previewProjectMesh(objectId);
  },
  /** A small drawn picture of one part. */
  async vaultPartThumb(id: string, path: string): Promise<string | null> {
    if (remote) return vcall("vault_part_thumb", { id, path });
    return previewPicture(path);
  },
  /** The chosen parts as a project, and where the copy fitted to the printer goes. */
  /** `slots`: the printer's loaded slots in order (project filament N = slot N); `extruders`: part path → filament number. */
  async vaultPartsProject(id: string, parts: string[], center: [number, number], code: string, printer: string, from?: string, printerId?: string, slots?: { color: string; material: string; name: string }[], extruders?: Record<string, number>, bed?: { x: number; y: number; z: number }, round?: boolean): Promise<{ source: string; output: string; rebuilt?: string[]; plates?: number; notes?: string[] }> {
    if (remote) return vcall("vault_parts_project", { id, parts, center, code, printer, from: from ?? null, printer_id: printerId ?? null, slots: slots ?? [], extruders: extruders ?? {}, bed: bed ?? null, round: !!round });
    return { source: from ? `/Models/${id}/${from}` : `/Models/${id}/.spoolbook/work/parts/${id}.3mf`, output: `/Models/${id}/.spoolbook/work/${id}_${code}.3mf`, rebuilt: [], plates: from ? undefined : 1, notes: [] };
  },
  /** Fetches a kept .3mf from the Hub into this computer's working copies and reserves a local output path for Fit to a printer. */
  async hubCopyFit(id: string, from: string, code: string, printer: string, printerId?: string): Promise<{ source: string; output: string; rebuilt?: string[]; plates?: number; notes?: string[] }> {
    if (inTauri) return fromHub("hub_copy_fit", { id, from, code, printer, printerId: printerId ?? null });
    return { source: `/Models/${id}/${from}`, output: `/Models/${id}/.spoolbook/work/${id}_${code}.3mf`, rebuilt: [] };
  },
  /** Builds a loose-parts .3mf on the Hub, fetches it locally, and reserves a local output path for New project for a printer. */
  async hubPartsFit(id: string, parts: string[], center: [number, number], code: string, printer: string, printerId?: string, slots?: { color: string; material: string; name: string }[], extruders?: Record<string, number>, bed?: { x: number; y: number; z: number }, round?: boolean): Promise<{ source: string; output: string; rebuilt?: string[]; plates?: number; notes?: string[] }> {
    if (inTauri) return fromHub("hub_parts_fit", { id, parts, center, code, printer, printerId: printerId ?? null, slots: slots ?? [], extruders: extruders ?? {}, bed: bed ?? null, round: !!round });
    return { source: `/Models/${id}/.spoolbook/work/parts/${id}.3mf`, output: `/Models/${id}/.spoolbook/work/${id}_${code}.3mf`, rebuilt: [], plates: 1, notes: [] };
  },
  /** Rebuilds the cached STL mesh for a STEP/STP part via OrcaSlicer. */
  async vaultStepRebuild(id: string, path: string): Promise<{ path: string; rebuilt: boolean }> {
    if (remote) return vcall("vault_step_rebuild", { id, path });
    return { path: `.spoolbook/parts/preview.stl`, rebuilt: true };
  },
  /** Projects SpoolBook made for the slicer lately (desktop). */
  async vaultRecentProjects(): Promise<{ path: string; name: string; at: string }[]> {
    if (inDemo) return [];
    if (remote) return vcall("vault_recent_projects");
    return [{ path: "/tmp/projects/1/Kobra S1 Max.3mf", name: "Kobra S1 Max", at: new Date().toISOString() }];
  },
  /** Picks a model file or a folder to bring into the Vault (desktop). */
  async pickModel(folder: boolean): Promise<string | null> {
    if (!inTauri) return folder ? "~/Downloads/Dragon Kit" : "~/Downloads/Swing_Bin.3mf";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open(folder ? { directory: true, multiple: false, title: "Choose the model's folder" } : { directory: false, multiple: false, title: "Choose a model", filters: [{ name: "Model", extensions: ["3mf", "stl", "step", "stp", "obj", "zip"] }] });
    return typeof picked === "string" ? picked : null;
  },
  /** Picks one or more model files to bring into the Vault (desktop). */
  async pickModels(): Promise<string[]> {
    if (!inTauri) return ["~/Downloads/Swing_Bin.3mf", "~/Downloads/Cable_Clip.stl"];
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: false, multiple: true, title: "Choose model files", filters: [{ name: "Model", extensions: ["3mf", "stl", "step", "stp", "obj", "zip"] }] });
    return Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
  },
  /** Picks files to add to a model (desktop). */
  async pickFiles(kind: "part" | "doc" | "image"): Promise<string[]> {
    if (!inTauri) return kind === "part" ? ["~/Downloads/tail.stl"] : kind === "doc" ? ["~/Downloads/Assembly.pdf"] : ["~/Downloads/painted.jpg"];
    const { open } = await import("@tauri-apps/plugin-dialog");
    const filters = {
      part: [{ name: "Model files", extensions: ["stl", "3mf", "obj", "step", "stp", "amf", "ply"] }],
      doc: [{ name: "Documents", extensions: ["pdf", "txt", "md", "html", "htm", "rtf", "doc", "docx", "odt"] }],
      image: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
    }[kind];
    const picked = await open({ directory: false, multiple: true, title: kind === "part" ? "Choose parts to add" : kind === "doc" ? "Choose documents to add" : "Choose pictures to add", filters });
    return Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
  },
  /** Picks a single replacement part file for Locate… (desktop). */
  async pickPartFile(title: string, ext: string): Promise<string | null> {
    const cleanExt = ext.replace(/^\./, "").toLowerCase();
    if (!inTauri) return `~/Downloads/located.${cleanExt || "stl"}`;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const exts = cleanExt === "step" || cleanExt === "stp" ? ["step", "stp"] : cleanExt ? [cleanExt] : ["stl", "obj", "step", "stp", "ply", "amf"];
    const picked = await open({ directory: false, multiple: false, title, filters: [{ name: "Model file", extensions: exts }] });
    return typeof picked === "string" ? picked : null;
  },
  /** Picks a folder (desktop). */
  async pickAnyFolder(title: string): Promise<string | null> {
    if (!inTauri) return "/Models";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: true, multiple: false, title });
    return typeof picked === "string" ? picked : null;
  },
  /** Picks a sliced file to print (desktop). */
  async pickSliced(): Promise<string | null> {
    if (inDemo && demoBackend) return demoBackend.vaultSampleModels()[0]?.file ?? null;
    if (!inTauri) return "~/Prints/Benchy_plate_1.gcode.3mf";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: false, multiple: false, title: "Choose a sliced file to print", filters: [{ name: "Sliced file", extensions: ["3mf", "gcode", "gco", "g"] }] });
    return typeof picked === "string" ? picked : null;
  },
  /** What a sliced file needs: its filaments, grams, time. */
  async printerPrintInfo(path: string): Promise<SlicedFile> {
    if (inDemo && demoBackend) return demoBackend.printerPrintInfo(path);
    if (remote && !inHub) return call("printer_print_info", { path });
    return {
      name: path.split("/").pop() || path,
      size: 2_400_000,
      kind: "gcode.3mf",
      plate: 1,
      time_s: 5400,
      total_g: 41.3,
      filaments: [
        { index: 0, material: "PLA", color: "#f2f2f2", grams: 30.1 },
        { index: 1, material: "PLA", color: "#1a1a1a", grams: 11.2 },
      ],
    };
  },
  /** Hands the file to the printer and starts it with the chosen slots (desktop). */
  async printerPrintStart(args: { id: string; path: string; map: SlotMap[]; timelapse?: boolean; spoolbook_timelapse?: boolean; print_id?: string; ai_detect?: boolean; auto_leveling?: boolean; vibration_compensation?: boolean; flow_calibration?: boolean; name?: string; dry?: { temp: number; minutes: number } }): Promise<boolean> {
    if (inDemo && demoBackend) return demoBackend.printerPrintStart(args);
    if (remote && !inHub) return call("printer_print_start", { args });
    if (inHub) throw new Error("Start prints from the computer running the Hub for now.");
    return true;
  },
  async printerCamera(id: string): Promise<string> {
    if (inDemo && demoBackend) return demoBackend.printerCamera(id);
    if (remote) return call("printer_camera", { id });
    // Preview: a plain picture standing in for a camera.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#3a3f47"/><rect x="220" y="230" width="200" height="40" fill="#6b7280"/><text x="320" y="190" fill="#cbd5e1" font-family="sans-serif" font-size="28" text-anchor="middle">${id} camera (preview)</text></svg>`;
    return `data:image/svg+xml;base64,${btoa(svg)}`;
  },
  async cameraHealth(id: string): Promise<CameraHealth | null> {
    if (remote) return call("printer_camera_health", { id });
    return { connected: true, viewers: 1, fps: 12, last_frame_age_ms: 120, fails: 0, last_error: null };
  },
  /** "Bed cleared", for every device. Nothing is sent to the printer. */
  async printerBedCleared(id: string): Promise<boolean> {
    if (remote) return call("printer_bed_cleared", { id });
    return true;
  },
  async plateWatch(id: string): Promise<PlateWatch | null> {
    if (remote) return call("printer_plate_watch", { id });
    return null;
  },
  async printerWatchInfo(id: string): Promise<PrinterWatchInfo> {
    if (remote) return call("printer_watch_info", { id });
    return { watching_on: false, printer_watch_on: false, timelapse_default: false, has_camera: true, has_light: true };
  },
  async printerThumbnail(id: string): Promise<string | null> {
    if (remote) return call("printer_thumbnail", { id });
    return null;
  },
  async printerHistory(id: string, limit = 10): Promise<PrinterJob[]> {
    if (inDemo && demoBackend) return demoBackend.printerHistory(id, limit);
    if (remote) return call("printer_history", { id, limit });
    const now = Date.now() / 1000;
    return [
      { id: "000003", file: "benchy.gcode", status: "completed", start: now - 90000, end: now - 86000, print_s: 3900, used_mm: 4210, used_g: 12.6 },
      { id: "000002", file: "gridfinity-bin-2x3.gcode", status: "cancelled", start: now - 200000, end: now - 199000, print_s: 950, used_mm: 820, used_g: 2.4 },
    ];
  },
  /** Tries an address before saving it. */
  async printerTest(kind: string, host: string): Promise<Live> {
    if (remote && !inHub) return call("printer_test", { kind, host });
    if (!host.trim()) throw new Error("Type the printer's address first.");
    return previewLiveOne(host);
  },
  /** Tries a Bambu printer before saving (desktop only). The code typed now, else the saved one, is used and not stored. */
  async printerBambuTest(id: string | undefined, host: string, serial: string, code?: string): Promise<{ live: Live; pin: string }> {
    if (remote && !inHub) return call("printer_bambu_test", { id, host, serial, code });
    if (inHub) throw new Error("Set up a Bambu printer's access code on the computer running the Hub.");
    if (!host.trim() || !serial.trim()) throw new Error("Type the printer's address and serial number first.");
    return { live: await previewLiveOne(host), pin: "preview" };
  },
  // ---- Printer check (desktop only): see tester.pure.ts ----
  /** Asks a printer read-only questions; private details are hidden in the answer. */
  async testerCheck(args: { id?: string; host: string; maker: string; model: string; kind: string; serial?: string; code?: string; hide: string[] }): Promise<CheckReport> {
    if (inTauri) return call("tester_check", { args });
    if (inHub || inDemo) throw new Error("Printer check works in SpoolBook on a computer.");
    return previewCheck(args.maker, args.model);
  },
  /** Sends a report, exactly as given, to SpoolBook's private inbox. */
  async testerSend(report: unknown): Promise<SentReport> {
    if (inTauri) return call("tester_send", { report });
    throw new Error("Sending works in SpoolBook on a computer.");
  },
  async testerReports(refresh = false): Promise<SentReport[]> {
    if (inTauri) return call("tester_reports", { refresh });
    return inHub || inDemo ? [] : [{ id: "0123456789abcdef", at: "2026-12-20T18:00:00Z", printer: "Sovol SV08", status: "try_this", message: "Temperatures should show now. Please check again.", version: "0.5.1", changed: "2026-12-22T18:00:00Z" }];
  },
  /** Deletes a sent report from the inbox. */
  async testerRemove(id: string): Promise<void> {
    if (inTauri) return call("tester_remove", { id });
  },
  /** Saves (or with "" forgets) a Bambu printer's access code in this computer's keychain. */
  async printerBambuCode(id: string, code: string): Promise<boolean> {
    if (remote && !inHub) return call("printer_bambu_code", { id, code });
    if (inHub) throw new Error("Set up a Bambu printer's access code on the computer running the Hub.");
    return !!code.trim();
  },
  async printerBambuHasCode(id: string): Promise<boolean> {
    if (remote && !inHub) return call("printer_bambu_has_code", { id });
    return false;
  },
  async sensorReadings(days = 7): Promise<SensorReading[]> {
    if (inDemo) return [];
    if (remote) return call("sensor_readings", { days });
    // A made-up week: a dry box creeping up as its desiccant gives out, a room going up and down.
    const out: SensorReading[] = [];
    const now = Date.now();
    for (let i = days * 48; i >= 0; i--) {
      const t = new Date(now - i * 30 * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
      const day = (now - i * 30 * 60_000) / 86_400_000;
      out.push({ t, id: PREVIEW_SENSORS[0].id, c: 19 + 3 * Math.sin(day * 2 * Math.PI), rh: 42 + 6 * Math.sin(day * 2 * Math.PI + 1) });
      out.push({ t, id: PREVIEW_SENSORS[1].id, c: 20, rh: 9 + (days * 48 - i) / (days * 48) * 8 });
      out.push({ t, id: "apple-home:5f1c-garage", c: 17 + 2 * Math.sin(day * 2 * Math.PI), rh: 44 + 5 * Math.sin(day * 2 * Math.PI + 2) });
      out.push({ t, id: "ble:A4:C1:38:C0:A6:01", c: 21.4 + 0.6 * Math.sin(day * 2 * Math.PI), rh: 18 + 2 * Math.sin(day * 2 * Math.PI + 0.5) });
    }
    return out;
  },
  /** Ambiguous Apple Home / Homebridge sensors that need confirmation to re-link. */
  async sensorRelinkCandidates(): Promise<RelinkPrompt[]> {
    if (remote && !inHub) return call("sensor_relink_candidates");
    return [];
  },
  /** Confirms re-linking a silent Apple Home / Homebridge sensor to a new sensor ID. */
  async sensorRelinkConfirm(oldId: string, newId: string, newName: string, maker?: string, model?: string): Promise<void> {
    if (remote && !inHub) {
      return call("sensor_relink_confirm", {
        oldId,
        newId,
        newName,
        maker: maker ?? null,
        model: model ?? null,
      });
    }
  },
  /** Familiars that have reported, with what they hear. */
  async familiarList(): Promise<FamiliarReport[]> {
    if (inDemo) return [];
    if (remote && !inHub) return call("familiar_list");
    if (remote) return [];
    return previewFamiliars;
  },
  async familiarForget(id: string): Promise<void> {
    if (remote) return call("familiar_forget", { id });
    previewFamiliars = previewFamiliars.filter((f) => f.id !== id);
  },
  // ---- find printers on my network (computer only, opt-in) ----
  async networkSettings(): Promise<NetworkSettings> {
    if (remote && !inHub) return call("network_settings");
    return previewNetwork;
  },
  async networkSettingsSave(settings: NetworkSettings): Promise<NetworkSettings> {
    if (remote && !inHub) return call("network_settings_save", { settings });
    previewNetwork = settings;
    return settings;
  },
  async networkScan(): Promise<{ finds: Omit<NetFind, "key" | "t" | "by" | "hidden">[]; notes: string[]; checked: number }> {
    if (remote && !inHub) return call("network_scan");
    if (!previewNetwork.enabled) throw new Error("Turn on “Find printers on my network” first.");
    await new Promise((r) => setTimeout(r, 600));
    previewSeen = true;
    return { finds: previewFinds, notes: [], checked: 53 };
  },
  async networkFinds(): Promise<NetFind[]> {
    if (remote && !inHub) return call("network_finds");
    if (remote || !previewSeen) return [];
    return previewFinds.map((f) => ({ ...f, hidden: previewNetwork.hidden.includes(f.key) }));
  },
  sensorError: (): Promise<string | null> => (remote && !inHub ? call("sensor_error") : Promise.resolve(null)),

  // ---- the Hub: run on the computer ----
  hubStatus: (): Promise<HubStatus> => call("hub_status"),
  async hubSetEnabled(enabled: boolean, takeOver = false): Promise<HubStatus> {
    if (remote) return call("hub_set_enabled", { enabled, takeOver });
    return { enabled, running: enabled, info: enabled ? { port: 7130, host: "workshop.local", urls: ["https://workshop.local:7130"] } : null, devices: [], error: null };
  },
  hubPairing: (): Promise<{ url: string; expires_in_s: number }> => call("hub_pair"),
  hubRevoke: (id: string): Promise<HubStatus> => call("hub_revoke", { id }),
  hubSetOtherAddresses: (addresses: string[]): Promise<HubStatus> => call("hub_set_other_addresses", { addresses }),
  /** A view-only link that opens All cameras on another screen (adds it as a device). */
  hubWallLink: (name: string): Promise<string> => call("hub_wall_link", { name }),
  /** A slicer key for one printer and the addresses to paste into the slicer. Replaces the printer's earlier key. */
  hubSlicerKey: (id: string, name?: string): Promise<{ key: string; urls: string[] }> =>
    remote && !inHub ? call("hub_slicer_key", { id, name: name ?? null }) : Promise.resolve({ key: "preview-key-not-real", urls: [`http://127.0.0.1:7130/p/${id}`, `http://demo-hub.local:7130/p/${id}`] }),
  hubSlicerUrls: (id: string): Promise<string[]> => (remote && !inHub ? call("hub_slicer_urls", { id }) : Promise.resolve([`http://127.0.0.1:7130/p/${id}`, `http://demo-hub.local:7130/p/${id}`])),

  // ---- each printer's queue: files from a slicer, a watch folder or SpoolBook ----
  async printerQueue(id: string): Promise<QueuedJob[]> {
    if (remote) return call("printer_queue", { id });
    return [];
  },
  /** Starts a queued file (the first unless `job` names one) with the Start print card's choices. */
  async queueStart(args: { id: string; job?: string } & QueueChoices["args"]): Promise<boolean> {
    if (remote) return call("printer_queue_start", { args });
    return true;
  },
  /** Keeps the card's choices with a queued file, for "Plate cleared, start next". */
  async queueSave(id: string, job: string, choices: QueueChoices): Promise<boolean> {
    if (remote) return call("printer_queue_save", { id, job, choices });
    return true;
  },
  async queueRemove(id: string, job: string): Promise<boolean> {
    if (remote) return call("printer_queue_remove", { id, job });
    return true;
  },
  /** Adds a sliced file on this computer to a printer's queue. Returns its job id. */
  async queueAdd(id: string, path: string): Promise<string> {
    if (remote && !inHub) return call("printer_queue_add", { id, path });
    if (inHub) throw new Error("Add files to the queue from the computer running the Hub, or send them from the slicer.");
    return "preview-job";
  },
  /** What OrcaSlicer's filament Sync gets for a printer: lane_data from its slots. */
  async printerLanes(id: string): Promise<Record<string, SyncLane>> {
    if (remote && !inHub) return ((await call("printer_lanes", { id })) as { value: Record<string, SyncLane> }).value;
    return {
      lane1: { lane: "0", material: "PLA", color: "#1a1a1a", filament_id: "OFmjN2bc", preset: "Anycubic PLA @Anycubic Kobra S1 Max 0.4 nozzle", why: "the maker's preset", vendor: "Anycubic", filament_name: "Anycubic PLA" },
      lane2: { lane: "1", material: "PLA", color: "#2e7d32", filament_id: "OF5CgdDq", preset: "Polymaker PolyLite PLA", why: "what the printer has set for this slot", vendor: "Inland", filament_name: "Inland PLA" },
      lane3: { lane: "2", material: "" },
    };
  },
  /** This printer's watch folder on this computer, if one is set. */
  async watchFolder(id: string): Promise<string | null> {
    if (remote && !inHub) return call("printer_watch_folder", { id });
    return null;
  },
  async setWatchFolder(id: string, path: string | null): Promise<void> {
    if (remote && !inHub) return call("printer_set_watch_folder", { id, path });
  },
  async pickWatchFolder(title: string): Promise<string | null> {
    if (!inTauri) return "~/Prints/Desk A1";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: true, multiple: false, title });
    return typeof picked === "string" ? picked : null;
  },


  // ---- the Hub: on a phone ----
  /** Pairs this phone with the code from the computer's QR, and remembers its token. */
  async pair(secret: string, name: string): Promise<void> {
    const res = await fetch("/api/pair", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret, name }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `Pairing failed (${res.status})`);
    localStorage.setItem(TOKEN_KEY, body.token);
    (window as unknown as { spoolbookNative?: { saveToken?(t: string): Promise<boolean> } }).spoolbookNative?.saveToken?.(body.token).catch(() => {});
  },
  async hubInfo(): Promise<{ name: string; id: string; paired: boolean }> {
    const res = await fetch("/api/hub", { headers: { Authorization: `Bearer ${hubToken() ?? ""}` } });
    try {
      return await res.json();
    } catch {
      throw new Error("This page isn't coming from a SpoolBook Hub.");
    }
  },
  forgetHub() {
    // In the iPhone app, go back to its own pairing screen.
    (window as unknown as { spoolbookNative?: { forget(): Promise<boolean> } }).spoolbookNative?.forget().catch(() => {});
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* nothing saved */
    }
  },

  /** Slicers on this computer: found, or set by hand. */
  async slicerList(): Promise<SlicerInfo[]> {
    if (inDemo) return [];
    if (remote) return call("slicer_list");
    return previewSlicers;
  },
  async slicerSetPath(id: string, path: string): Promise<SlicerInfo[]> {
    if (remote) return call("slicer_set_path", { id, path });
    previewSlicers = previewSlicers.map((s) => (s.id === id ? { ...s, path: path || (s.id === "bambu-studio" ? "/Applications/BambuStudio.app" : null), custom: !!path, missing: false } : s));
    return previewSlicers;
  },
  async slicerSetSwitches(id: string, watch: boolean, cast: boolean): Promise<SlicerInfo[]> {
    if (remote) return call("slicer_set_switches", { id, watch, cast });
    previewSlicers = previewSlicers.map((s) => (s.id === id ? { ...s, watch, cast } : s));
    return previewSlicers;
  },
  /** User presets in every watched slicer, matched to the library. */
  async presetsScan(): Promise<SlicerPresets[]> {
    if (remote) return call("presets_scan");
    await loadMem();
    return previewPresetScan();
  },
  /** Pulls a slicer preset into the library (new, or onto `specPath`). Returns the spec's path. */
  async presetPull(slicer: string, account: string, kind: PresetKind, file: string, specPath?: string | null): Promise<string> {
    if (remote) return call("preset_pull", { slicer, account, kind, file, specPath: specPath ?? null });
    await loadMem();
    const f = previewFound.find((x) => x.slicer === slicer && x.file === file)!;
    const id = f.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const p = specPath ?? `presets/${id}.json`;
    const old = mem.get(p);
    const rec = { id, kind: f.kind, name: f.name, base: f.inherits, values: f.values, source: { slicer, account_key: "default", file, hash: f.hash }, history: [...((old?.record as { history?: unknown[] })?.history ?? []), { at: new Date().toISOString(), slicer, note: old ? "Brought back from the slicer" : "Pulled from the slicer", changes: [] }] };
    mem.set(p, { path: p, version: String(Number(old?.version ?? 0) + 1), record: rec });
    return p;
  },
  /** A slicer's built-in presets of one kind, read where the slicer keeps them. */
  async slicerStandards(slicer: string, kind: PresetKind): Promise<SlicerStandards> {
    if (remote) return call("slicer_standards", { slicer, kind });
    const all = previewStandards.filter((s) => s.slicer === slicer);
    return { slicer, name: previewSlicers.find((s) => s.id === slicer)?.name ?? slicer, printers: [...new Set(all.flatMap((s) => s.printers))], presets: all.filter((s) => s.kind === kind) };
  },
  /** The standard in another slicer that does the same job on `printer`. */
  async standardPair(fromSlicer: string, kind: PresetKind, name: string, toSlicer: string, printer: string): Promise<string | null> {
    if (remote) return call("standard_pair", { fromSlicer, kind, name, toSlicer, printer });
    const from = previewStandards.find((s) => s.slicer === fromSlicer && s.name === name);
    const hit = previewStandards.find((s) => s.slicer === toSlicer && s.kind === kind && s.printers.includes(printer) && (kind !== "process" || (s.layer_height === from?.layer_height && s.quality === from?.quality)) && (kind !== "filament" || s.filament_type === from?.filament_type));
    return hit?.name ?? null;
  },
  /** The preset SpoolBook would cast for each filament on a printer. */
  async filamentPresets(slicer: string, account: string, printer: string, filaments: FilamentIn[]): Promise<FilamentPresetRow[]> {
    if (remote) return call("filament_presets", { slicer, account, printer, filaments });
    return filaments.map((f) => {
      const mat = f.facts.material.toUpperCase();
      const own = previewStandards.find((s) => s.slicer === slicer && s.kind === "filament" && s.printers.includes(printer) && s.filament_type === mat && s.filament_vendor?.toLowerCase() === f.facts.brand.toLowerCase());
      const gen = previewStandards.find((s) => s.slicer === slicer && s.kind === "filament" && s.printers.includes(printer) && s.filament_type === mat && s.filament_vendor === "Generic");
      const base = f.base || own?.name || gen?.name || null;
      const label = f.facts.name.toLowerCase().startsWith(f.facts.brand.toLowerCase()) ? f.facts.name : `${f.facts.brand} ${f.facts.name}`;
      const name = `SB · ${label}${f.variant ? ` · ${f.variant}` : ""} @${printer}`;
      const values: Record<string, unknown> = {};
      const sources: Record<string, ValueSource> = {};
      const put = (k: string, v: unknown, src: ValueSource) => { if (v !== null && v !== undefined) { values[k] = [String(v)]; sources[k] = src; } };
      put("nozzle_temperature", f.facts.nozzle, "library");
      put("filament_max_volumetric_speed", f.facts.max_volumetric_speed, "library");
      put("filament_density", f.facts.density, "library");
      put("filament_cost", f.facts.cost_per_kg && Math.round(f.facts.cost_per_kg), "library");
      if (f.facts.color) { values.default_filament_colour = [f.facts.color]; sources.default_filament_colour = "library"; }
      // A rough stand-in for the slicers crate's tuning styles.
      const t = f.facts.nozzle ?? 220, mvs = f.facts.max_volumetric_speed ?? 12;
      const style: Record<string, [number, number]> = { quality: [-5, 0.7], fast: [10, 1.3], strong: [10, 0.85], draft: [15, 1.5] };
      if (f.style && style[f.style]) { put("nozzle_temperature", t + style[f.style][0], "style"); put("filament_max_volumetric_speed", Math.round(mvs * style[f.style][1] * 10) / 10, "style"); }
      if (f.style === "large") { values.filament_shrink = ["99.7%"]; sources.filament_shrink = "style"; put("fan_max_speed", 50, "style"); }
      const a = f.attuned ?? {};
      put("filament_flow_ratio", a.flow_ratio, "attuned");
      if (a.pressure_advance !== undefined) { put("enable_pressure_advance", 1, "attuned"); put("pressure_advance", a.pressure_advance, "attuned"); }
      put("filament_max_volumetric_speed", a.max_volumetric_speed, "attuned");
      put("nozzle_temperature", a.nozzle_temp, "attuned");
      put("filament_retraction_length", a.retraction_length, "attuned");
      put("filament_retraction_speed", a.retraction_speed, "attuned");
      for (const [k, v] of Object.entries(f.inherited ?? {})) { values[k] = v; sources[k] = "main"; }
      for (const [k, v] of Object.entries(f.overrides ?? {})) { values[k] = v; sources[k] = "yours"; }
      const donor = !own && slicer === "bambu-studio" && f.facts.brand === "Anycubic" ? { slicer: "anycubic-slicer-next", slicer_name: "Anycubic Slicer Next", preset: `Anycubic ${mat} @Anycubic Kobra S1 Max` } : null;
      if (donor) { values.fan_max_speed = ["60"]; sources.fan_max_speed = "brand"; values.slow_down_layer_time = ["8"]; sources.slow_down_layer_time = "brand"; }
      const how = f.base ? "picked" : own ? "brand" : gen ? "generic" : "none";
      return { reagent_id: f.reagent_id, variant: f.variant ?? "", style: f.style ?? "", donor, values, sources, name, file: `${name}.json`, base, how, state: !base ? "none" : previewCast.has(`${slicer}|${name}`) ? "current" : "new", unknown_keys: [] } as FilamentPresetRow;
    });
  },
  async filamentPresetDetail(slicer: string, account: string, printer: string, filament: FilamentIn): Promise<FilamentPresetDetail> {
    if (remote) return call("filament_preset_detail", { slicer, account, printer, filament });
    const [row] = await this.filamentPresets(slicer, account, printer, [filament]);
    return { row, base_values: { nozzle_temperature: ["240"], nozzle_temperature_initial_layer: ["240"], nozzle_temperature_range_low: ["220"], nozzle_temperature_range_high: ["260"], textured_plate_temp: ["70"], hot_plate_temp: ["70"], cool_plate_temp: ["0"], filament_flow_ratio: ["0.95"], filament_max_volumetric_speed: ["12"], pressure_advance: ["0.02"], fan_min_speed: ["10"], fan_max_speed: ["40"], slow_down_layer_time: ["12"], filament_density: ["1.27"], filament_diameter: ["1.75"], filament_cost: ["20"], filament_retraction_length: ["nil"], filament_start_gcode: ["; filament start gcode"], default_filament_colour: [""] } };
  },
  /** overwrite: also replace presets changed in the slicer (the slicer's files are backed up first). */
  async filamentPresetsCast(slicer: string, account: string, printer: string, filaments: FilamentIn[], overwrite = false): Promise<{ cast: number; skipped: string[]; running: boolean; backup: string | null }> {
    if (remote) return call("filament_presets_cast", { slicer, account, printer, filaments, overwrite });
    const rows = await this.filamentPresets(slicer, account, printer, filaments);
    const todo = rows.filter((r) => r.state === "new" || r.state === "outdated" || (overwrite && r.state === "edited"));
    todo.forEach((r) => previewCast.add(`${slicer}|${r.name}`));
    return { cast: todo.length, skipped: rows.filter((r) => r.state === "none").map((r) => r.name), running: slicer === "bambu-studio", backup: todo.length ? "slicer-backups/…" : null };
  },
  /** Each process recipe as an "SB ·" preset on a printer, built on that printer's default process. */
  async recipePresets(slicer: string, account: string, printer: string, recipes: RecipeIn[]): Promise<RecipePresetRow[]> {
    if (remote) return call("recipe_presets", { slicer, account, printer, recipes });
    return recipes.map((r) => {
      const name = `SB · ${r.name.trim()} @${printer}`;
      const values = Object.fromEntries(Object.entries(r.values).filter(([, v]) => v.trim()));
      return { id: r.id, name, file: `${name}.json`, base: "0.20mm Standard @BBL A1", state: previewCast.has(`${slicer}|${name}`) ? "current" : "new", unknown_keys: [], left_out: [], values };
    });
  },
  async recipePresetsCast(slicer: string, account: string, printer: string, recipes: RecipeIn[], overwrite = false): Promise<{ cast: number; skipped: string[]; running: boolean; backup: string | null }> {
    if (remote) return call("recipe_presets_cast", { slicer, account, printer, recipes, overwrite });
    const rows = await this.recipePresets(slicer, account, printer, recipes);
    const todo = rows.filter((r) => r.state === "new" || r.state === "outdated" || (overwrite && r.state === "edited"));
    todo.forEach((r) => previewCast.add(`${slicer}|${r.name}`));
    return { cast: todo.length, skipped: [], running: false, backup: todo.length ? "slicer-backups/…" : null };
  },
  /** The presets SpoolBook added to slicers on this computer, and the ones taken out. */
  async slicerAdded(): Promise<AddedPreset[]> {
    if (remote) return call("slicer_added", {});
    return previewAdded.map((x) => ({ ...x }));
  },
  /** Takes presets SpoolBook added out of their slicer (backup first). */
  async slicerTakeOut(items: AddedRef[], changedToo: boolean): Promise<InOutDone> {
    if (remote) return call("slicer_take_out", { items, changedToo });
    let done = 0;
    const skipped: string[] = [];
    for (const it of items) {
      const x = previewAdded.find((p) => p.slicer === it.slicer && p.file === it.file);
      if (!x || x.state === "out") continue;
      if (x.state === "changed" && !changedToo) { skipped.push(`${x.name} (changed in ${x.slicer_name})`); continue; }
      x.state = "out";
      done++;
    }
    return { done, skipped, running: [], backups: done ? ["slicer-backups/…"] : [] };
  },
  /** Puts taken-out presets back into their slicer. */
  async slicerPutBack(items: AddedRef[]): Promise<InOutDone> {
    if (remote) return call("slicer_put_back", { items });
    let done = 0;
    for (const it of items) {
      const x = previewAdded.find((p) => p.slicer === it.slicer && p.file === it.file && p.state === "out");
      if (x) { x.state = "same"; done++; }
    }
    return { done, skipped: [], running: [], backups: [] };
  },
  /** Opens a slicer on its own. */
  async slicerOpen(id: string): Promise<void> {
    if (remote) return call("slicer_open", { id });
  },
  /** Writes a blank project set to a printer, process and the loaded filaments, and opens it in the slicer. */
  /**
   * Makes a project and opens it in the slicer. With `source` (Transmogrify),
   * that .3mf is rewritten for this printer into a NEW file next to it, with
   * one filament per slot of the original, in the original's order.
   */
  async slicerOpenProject(slicer: string, account: string, printer: string, process: string, slots: { filament: FilamentIn | null; color: string }[], title: string, recipes?: RecipeIn[], source?: string, processName?: string, bedType?: string, remap?: number[], connection?: string, output?: string, open = true, keep?: KeepSettings, picks?: ComparePicks, mixes?: { from: number; color: string }[]): Promise<{ file: string; skipped: string[]; warnings?: string[] }> {
    if (remote) return call("slicer_open_project", { slicer, account, printer, process, slots, title, recipes: recipes?.length ? recipes : null, source: source ?? null, processName: processName ?? null, bedType: bedType ?? null, remap: remap?.length ? remap : null, connection: connection || null, output: output ?? null, open, keep: keep ?? null, picks: picks ?? null, mixes: mixes?.length ? mixes : null });
    if (output) return { file: output, skipped: [] };
    if (source) return { file: source.replace(/\.3mf$/i, ` · transmogrified for ${title}.3mf`), skipped: [], warnings: ["Dragon (300 × 10 × 50 mm) is bigger than this printer's 256 × 256 × 256 mm build space: scale or split it in the slicer."] };
    return { file: `projects/${title.toLowerCase().replace(/\W+/g, "-")}.3mf`, skipped: [] };
  },
  /** The project's own settings beside the printer's process and what the new project would get. Writes nothing. */
  async slicerCompareProject(args: { slicer: string; account: string; printer: string; process: string; source: string; recipes: RecipeIn[]; remap: number[]; keep?: KeepSettings; picks: ComparePicks }): Promise<ProjectCompare> {
    if (remote) return call("slicer_compare_project", { args });
    const file: Record<string, string> = { wall_loops: "4", sparse_infill_density: "25%", sparse_infill_pattern: "gyroid", enable_support: "1", outer_wall_speed: "200", layer_height: "0.2" };
    const printer: Record<string, string> = { wall_loops: "2", sparse_infill_density: "15%", sparse_infill_pattern: "grid", enable_support: "0", outer_wall_speed: "160", layer_height: "0.2", ironing_type: "no ironing" };
    const changed = ["wall_loops", "sparse_infill_density", "sparse_infill_pattern", "enable_support"];
    const under: Record<string, string> = { ...printer, ...Object.fromEntries(Object.entries(file).filter(([k]) => args.keep === "all" || (args.keep === "changes" && changed.includes(k)))) };
    const result = { ...under };
    for (const r of args.recipes) for (const [k, v] of Object.entries(r.values)) result[k] = v.startsWith("*") ? String(Math.round(Number.parseFloat(under[k] ?? "0") * Number(v.slice(1)))) : v;
    for (const [k, side] of Object.entries(args.picks)) result[k] = (side === "file" ? file : printer)[k] ?? result[k];
    const rows = [...new Set([...Object.keys(file), ...Object.keys(result)])]
      .map((key) => ({ key, file: file[key] ?? null, printer: printer[key] ?? null, result: result[key] ?? null, changed: changed.includes(key) }))
      .filter((r) => r.file !== r.result || r.printer !== r.result);
    return { rows, notes: [] };
  },
  /** Reads an existing .3mf project's printer, process, filaments and objects (Transmogrify). */
  async projectRead(path: string): Promise<ProjectInfo> {
    if (remote) return call("project_read", { path });
    return {
      app: "BambuStudio-02.04.00.70",
      printer: "Bambu Lab A1 0.4 nozzle",
      process: "0.20mm Standard @BBL A1",
      nozzle: 0.4,
      filaments: ["Bambu PLA Basic @BBL A1", "Bambu PLA Basic @BBL A1", "Bambu PETG HF @BBL A1", "Generic PETG @BBL A1", "Bambu PLA Basic @BBL A1"],
      colors: ["#FFFFFF", "#C8312B", "#1B1B1B", "#2F9B4B", "#E08A7C"],
      types: ["PLA", "PLA", "PETG", "PETG", "PLA"],
      objects: [{ name: "Dragon", size: [120, 80, 95] }, { name: "Stand", size: [90, 90, 12] }],
      plates: 2,
      painted: true,
      object_settings: ["wall_loops", "nozzle_temperature"],
      used: [true, true, true, false, true],
      mixes: [{ number: 5, components: [1, 2], shares: [0.4, 0.6], gradient: false }],
      has_process: true,
      layer_height: 0.2,
      process_changes: [{ key: "wall_loops", value: "4" }, { key: "sparse_infill_density", value: "25%" }, { key: "sparse_infill_pattern", value: "gyroid" }, { key: "enable_support", value: "1" }],
      filament_changes: [[{ key: "nozzle_temperature", value: "225" }], [], [], [], []],
      printer_changes: [],
    };
  },
  /** The plates of a .3mf on this computer, and the bed of the printer it's being fitted to. Writes nothing. */
  async projectFileView(path: string, slicer: string, account: string, printer: string): Promise<ProjectView & { fit_bed?: ProjectBed | null }> {
    if (remote) return call("project_file_view", { path, slicer, account, printer });
    return { ...previewProjectView(), fit_bed: { width: 350, depth: 350, origin: [0, 0], shape: [[0, 0], [350, 0], [350, 350], [0, 350]] } };
  },
  /** One object of that .3mf, for the plate viewer. */
  async projectFileMesh(path: string, objectId: string): Promise<ProjectMesh> {
    if (remote) return call("project_file_mesh", { path, objectId });
    return previewProjectMesh(objectId);
  },
  /** Picks a .3mf project to transmogrify. */
  async pick3mf(): Promise<string | null> {
    if (!inTauri) return "~/Models/Dragon.3mf";
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: false, multiple: false, title: "Choose a project to transmogrify", filters: [{ name: "3MF project", extensions: ["3mf"] }] });
    return typeof picked === "string" ? picked : null;
  },
  /** Makes a calibration test project (flow1, flow2) and opens it in the slicer. */
  async calibrationProject(slicer: string, account: string, printer: string, process: string, filament: FilamentIn, color: string, test: string): Promise<{ file: string; flow_ratio: number | null }> {
    if (remote) return call("calibration_project", { slicer, account, printer, process, filament, color, test });
    return { file: `projects/${test}.3mf`, flow_ratio: filament.attuned?.flow_ratio ?? 0.98 };
  },
  async slicerAccounts(slicer: string): Promise<SlicerAccount[]> {
    if (remote) return call("slicer_accounts", { slicer });
    return [{ folder: "default", key: "default", signed_in: false, presets: 3, newest: 1780000000 }, { folder: "1234567890", key: "9f3a1c2b7d40", signed_in: true, presets: 0, newest: null }];
  },
  async slicerBases(slicer: string, kind: PresetKind, account?: string): Promise<{ name: string; concrete: boolean }[]> {
    if (remote) return call("slicer_bases", { slicer, kind, account: account ?? null });
    return ["Generic PLA @BBL A1", "Generic PETG @BBL A1", "Bambu PLA Basic @BBL A1", "Generic PLA @Anycubic Kobra S1 0.4 nozzle", "fdm_filament_pla"].map((name) => ({ name, concrete: !name.startsWith("fdm_") }));
  },
  async presetCastPlan(path: string, slicer: string, account: string, name: string, base?: string | null): Promise<CastPlan> {
    if (remote) return call("preset_cast_plan", { path, slicer, account, name, base: base ?? null });
    await loadMem();
    const spec = mem.get(path)!.record as { kind: PresetKind; base?: string; values: Record<string, unknown> };
    const b = base || (slicer === "anycubic-slicer-next" ? null : spec.base ?? null);
    return { kind: spec.kind, name, file: `${name}.json`, account, base: b, base_found: !!b, exists: name.includes("Inland"), unknown_keys: slicer === "anycubic-slicer-next" ? ["filament_cooling_final_speed"] : [], unknown_printers: [], foreign: name.includes("Inland"), running: slicer === "bambu-studio", slicer_name: previewSlicers.find((s) => s.id === slicer)?.name ?? slicer, suggested_base: slicer === "anycubic-slicer-next" ? null : spec.base ?? null };
  },
  async presetCast(path: string, slicer: string, account: string, name: string, base: string | null, replace: boolean): Promise<{ file: string; running: boolean; backup: string }> {
    if (remote) return call("preset_cast", { path, slicer, account, name, base, replace });
    const plan = await this.presetCastPlan(path, slicer, account, name, base);
    if (plan.foreign && !replace) throw new Error(`${plan.slicer_name} already has a preset called ${name}, and SpoolBook didn't make it. Choose another name, or replace it.`);
    return { file: plan.file, running: plan.running, backup: "~/Library/Application Support/app.spoolbook/slicer-backups/…" };
  },
  /** The printer presets made in a slicer for this printer that have a connection set (address and type only). */
  async slicerConnections(slicer: string, account: string, printer: string): Promise<SlicerConnection[]> {
    if (remote) return call("slicer_connections", { slicer, account, printer });
    return [];
  },
  async pickFile(title: string): Promise<string | null> {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: false, multiple: false, title });
    return typeof picked === "string" ? picked : null;
  },

  async pickFolder(): Promise<string | null> {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ directory: true, multiple: false, title: "Choose your SpoolBook library folder" });
    return typeof picked === "string" ? picked : null;
  },

  // ---- Log forwarding (Lore L8, desktop-only) ----
  async forwardGet(): Promise<ForwardDestination[]> {
    if (inTauri) return call("forward_get");
    if (inHub) throw new Error("Log forwarding is configured on the desktop app.");
    return previewForwardDests.map((d) => ({ ...d, categories: [...d.categories] }));
  },
  async forwardSet(destinations: ForwardDestination[]): Promise<ForwardDestination[]> {
    if (inTauri) return call("forward_set", { destinations });
    if (inHub) throw new Error("Log forwarding is configured on the desktop app.");
    for (const d of destinations) {
      if (d.transport === "tls" && d.enabled) {
        throw new Error("TLS forwarding is coming in the next update and cannot be enabled yet.");
      }
    }
    previewForwardDests = destinations.map((d) => ({ ...d, categories: [...d.categories] }));
    for (const d of previewForwardDests) {
      if (!previewForwardStats.has(d.id)) {
        previewForwardStats.set(d.id, { id: d.id, queued: 0, sent: 0, dropped: 0, last_ok_at: null, last_error: null });
      }
    }
    return previewForwardDests.map((d) => ({ ...d, categories: [...d.categories] }));
  },
  async forwardStatus(): Promise<ForwardDestStatus[]> {
    if (inTauri) return call("forward_status");
    if (inHub) throw new Error("Log forwarding is configured on the desktop app.");
    return previewForwardDests.map(
      (d) =>
        previewForwardStats.get(d.id) ?? {
          id: d.id,
          queued: 0,
          sent: 0,
          dropped: 0,
          last_ok_at: null,
          last_error: null,
        },
    );
  },
  async forwardSetClientIdentity(id: string, pem: string): Promise<string> {
    if (inTauri) return call("forward_set_client_identity", { id, pem });
    if (inHub) throw new Error("Log forwarding is configured on the desktop app.");
    if (!pem.includes("CERTIFICATE") || !pem.includes("PRIVATE KEY")) throw new Error("The PEM needs both a certificate and its private key.");
    return id;
  },
  async forwardClearClientIdentity(id: string): Promise<void> {
    if (inTauri) return call("forward_clear_client_identity", { id });
  },
  async forwardTest(id: string): Promise<void> {
    if (inTauri) return call("forward_test", { id });
    if (inHub) throw new Error("Log forwarding is configured on the desktop app.");
    const dest = previewForwardDests.find((d) => d.id === id);
    if (!dest) throw new Error(`Destination not found: ${id}`);
    const prev = previewForwardStats.get(id) ?? { id, queued: 0, sent: 0, dropped: 0, last_ok_at: null, last_error: null };
    previewForwardStats.set(id, { ...prev, sent: prev.sent + 1, last_ok_at: new Date().toISOString(), last_error: null });
  },

  // ---- OS permissions and checks (desktop-only) ----
  async osPermissions(): Promise<PermissionGroup[]> {
    if (inTauri) return call("os_permissions");
    if (inHub) throw new Error("System permissions are only checked on the computer running SpoolBook.");
    return previewOsPermissions;
  },
  async osOpenSettings(id: string): Promise<void> {
    if (inTauri) return call("os_open_settings", { id });
    if (inHub) throw new Error("System settings can only be opened on the computer running SpoolBook.");
  },
  async keepAwakeGet(): Promise<KeepAwake> {
    if (inTauri) return call("keep_awake_get");
    if (inHub) throw new Error("Keep awake is only available on the computer running SpoolBook.");
    return { ...previewKeepAwake };
  },
  async keepAwakeSet(enabled: boolean): Promise<KeepAwake> {
    if (inTauri) return call("keep_awake_set", { enabled });
    if (inHub) throw new Error("Keep awake is only available on the computer running SpoolBook.");
    previewKeepAwake = { ...previewKeepAwake, enabled, active: enabled };
    return { ...previewKeepAwake };
  },

  // ---- Passive Bluetooth sensors (desktop-only) ----
  async bleSettings(): Promise<BleSettings> {
    if (inTauri) return call("ble_settings");
    if (inHub) throw new Error("Bluetooth sensors are configured on the computer running SpoolBook.");
    return { listening: previewBleListening, running: previewBleListening, error: null };
  },
  async bleSetListening(enabled: boolean): Promise<BleSettings> {
    if (inTauri) return call("ble_set_listening", { enabled });
    if (inHub) throw new Error("Bluetooth sensors are configured on the computer running SpoolBook.");
    previewBleListening = enabled;
    return { listening: previewBleListening, running: previewBleListening, error: null };
  },
  async bleHeard(): Promise<BleHeardResponse> {
    if (inTauri) return call("ble_heard");
    if (inHub) throw new Error("Bluetooth sensors are configured on the computer running SpoolBook.");
    const addedIds = new Set(previewBleAdded.map((a) => a.id));
    return {
      listening: previewBleListening,
      running: previewBleListening,
      error: null,
      heard: previewBleHeard.map((h) => ({ ...h, added: addedIds.has(h.id), added_id: addedIds.has(h.id) ? h.id : null })),
      added: previewBleAdded.map((a) => ({ ...a })),
    };
  },
  async bleSensorAdd(
    id: string,
    name: string,
    model?: string,
    opts?: { radioId?: string; serial?: string; note?: string; separate?: boolean },
  ): Promise<BleSensorRecord> {
    if (inTauri) {
      return call("ble_sensor_add", {
        id,
        name,
        model: model ?? null,
        radioId: opts?.radioId ?? null,
        serial: opts?.serial ?? null,
        note: opts?.note ?? null,
        separate: opts?.separate ?? null,
      });
    }
    if (inHub) throw new Error("Bluetooth sensors are configured on the computer running SpoolBook.");
    const norm = id.startsWith("ble:") ? id : `ble:${id}`;
    const live = previewBleHeard.find((h) => h.id === norm || (opts?.radioId && h.radio_id === opts.radioId));
    const existing = previewBleAdded.find((a) => a.id === norm);
    const rec: BleSensorRecord = {
      id: norm,
      name: name.trim() || norm,
      model: model ?? live?.model ?? existing?.model,
      last_battery_pct: live?.battery_pct ?? existing?.last_battery_pct,
      last_heard: live?.last_heard ?? existing?.last_heard,
      short_id: live?.short_id ?? existing?.short_id,
      serial: opts?.serial?.trim() || existing?.serial,
      note: opts?.note?.trim() || existing?.note,
    };
    previewBleAdded = [...previewBleAdded.filter((a) => a.id !== norm), rec];
    return { ...rec };
  },
  async bleSensorLinkRadio(sensorId: string, radioId: string): Promise<BleSensorRecord> {
    if (inTauri) return call("ble_sensor_link_radio", { sensorId, radioId });
    if (inHub) throw new Error("Bluetooth sensors are configured on the computer running SpoolBook.");
    const existing = previewBleAdded.find((a) => a.id === sensorId);
    if (!existing) throw new Error(`Bluetooth sensor not found: ${sensorId}`);
    const rec: BleSensorRecord = { ...existing, radios: { ...(existing.radios ?? {}), preview: radioId } };
    previewBleAdded = previewBleAdded.map((a) => (a.id === sensorId ? rec : a));
    return { ...rec };
  },
  async bleSensorUpdate(
    id: string,
    name: string,
    opts?: { serial?: string; note?: string },
  ): Promise<BleSensorRecord> {
    if (inTauri) {
      return call("ble_sensor_update", {
        id,
        name,
        serial: opts?.serial ?? null,
        note: opts?.note ?? null,
      });
    }
    if (inHub) throw new Error("Bluetooth sensors are configured on the computer running SpoolBook.");
    const norm = id.startsWith("ble:") ? id : `ble:${id}`;
    const existing = previewBleAdded.find((a) => a.id === norm);
    if (!existing) throw new Error(`Bluetooth sensor not found: ${norm}`);
    const rec: BleSensorRecord = {
      ...existing,
      name: name.trim() || existing.name,
      serial: opts?.serial !== undefined ? opts.serial.trim() || undefined : existing.serial,
      note: opts?.note !== undefined ? opts.note.trim() || undefined : existing.note,
    };
    previewBleAdded = previewBleAdded.map((a) => (a.id === norm ? rec : a));
    return { ...rec };
  },
  async bleSensorForget(id: string): Promise<void> {
    if (inTauri) return call("ble_sensor_forget", { id });
    if (inHub) throw new Error("Bluetooth sensors are configured on the computer running SpoolBook.");
    const norm = id.startsWith("ble:") ? id : `ble:${id}`;
    previewBleAdded = previewBleAdded.filter((a) => a.id !== norm);
  },
  // ---- Notifications (desktop config + phone info & delivery log) ----
  async notificationsGet(): Promise<NotificationView> {
    if (inTauri) return call("notifications_get");
    if (inHub) throw new Error("Notification destinations are configured on the desktop app.");
    return previewNotificationsView();
  },
  async notificationsSave(settings: NotificationSettings): Promise<NotificationView> {
    if (inTauri) return call("notifications_save", { settings });
    if (inHub) throw new Error("Notification destinations are configured on the desktop app.");
    previewNotifySettings = settings;
    return previewNotificationsView();
  },
  async notificationsSetSecret(destId: string, key: "ntfy_token" | "webhook_secret" | "pushover_user" | "pushover_token", value: string): Promise<NotificationView> {
    if (inTauri) return call("notifications_set_secret", { destId, key, value });
    if (inHub) throw new Error("Notification secrets are stored on the desktop app.");
    const cur = previewNotifySecrets.get(destId) ?? { ntfy_token: false, webhook_secret: false, pushover_user: false, pushover_token: false };
    cur[key] = value.trim().length > 0;
    previewNotifySecrets.set(destId, cur);
    return previewNotificationsView();
  },
  async notificationsClearSecret(destId: string, key: "ntfy_token" | "webhook_secret" | "pushover_user" | "pushover_token"): Promise<NotificationView> {
    if (inTauri) return call("notifications_clear_secret", { destId, key });
    if (inHub) throw new Error("Notification secrets are stored on the desktop app.");
    const cur = previewNotifySecrets.get(destId);
    if (cur) cur[key] = false;
    return previewNotificationsView();
  },
  async notificationsGenerateTopic(): Promise<string> {
    if (inTauri) return call("notifications_generate_topic");
    const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
    let out = "spoolbook-";
    for (let i = 0; i < 20; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
    return out;
  },
  async notificationsTest(destId: string): Promise<NotifyLastResult> {
    if (inTauri) return call("notifications_test", { destId });
    if (inHub) throw new Error("Send test notifications from the desktop app.");
    const res: NotifyLastResult = { ok: true, at: new Date().toISOString(), http_status: 200, error: null };
    previewNotifySettings = {
      ...previewNotifySettings,
      destinations: previewNotifySettings.destinations.map((d) => (d.id === destId ? { ...d, last_result: res } : d)),
    };
    return res;
  },
  async notificationsLog(days = 14, limit = 100): Promise<DeliveryLogEntry[]> {
    if (remote) return call("notifications_log", { days, limit });
    return previewNotifyLog.slice(0, limit);
  },
  async notificationsPhoneInfo(): Promise<PhoneNotifyInfo> {
    if (remote) return call("notifications_phone_info");
    const ntfy = previewNotifySettings.destinations.find((d) => d.kind === "ntfy" && d.enabled);
    const srv = ntfy?.ntfy_server || ("https://" + "ntfy" + ".sh");
    const topic = ntfy?.ntfy_topic ?? null;
    return {
      ntfy_enabled: Boolean(ntfy),
      ntfy_server: ntfy ? srv : null,
      ntfy_topic: topic,
      ntfy_subscribe_url: ntfy && topic ? `${srv.replace(/^https?:\/\//, "ntfy://")}/${topic}` : null,
      is_public_ntfy: srv.includes("ntfy" + ".sh"),
      configured_hosts: [],
    };
  },
  async donateGet(): Promise<DonateStatus> {
    if (inDemo) return { desktop: false, app_version: "0.4.0", donated: false, use_days: [] };
    if (inTauri) return call("donate_get");
    if (inHub) return { desktop: false, app_version: "", donated: false, use_days: [] };
    return { ...previewDonate, use_days: [...previewDonate.use_days] };
  },
  async donateSet(args: { lastPromptVersion?: string; donated?: boolean; donatedAt?: string }): Promise<DonateStatus> {
    if (inTauri) {
      return call("donate_set", {
        lastPromptVersion: args.lastPromptVersion ?? null,
        donated: args.donated ?? null,
        donatedAt: args.donatedAt ?? null,
      });
    }
    if (inHub) throw new Error("Support SpoolBook is only available on desktop.");
    if (args.lastPromptVersion !== undefined) previewDonate.last_prompt_version = args.lastPromptVersion || undefined;
    if (args.donated !== undefined) {
      previewDonate.donated = args.donated;
      previewDonate.donated_at = args.donated ? (args.donatedAt ?? new Date().toISOString()) : undefined;
    }
    return { ...previewDonate, use_days: [...previewDonate.use_days] };
  },

  // ---- New versions of SpoolBook (desktop-only) ----
  async updateStatus(): Promise<UpdateStatus> {
    if (inDemo) return { current: "0.4.0", way: "manual", apt: false, auto: false, last_checked: null, phase: "idle", available: null, skipped: false, downloaded: 0, total: null, error: null };
    if (inTauri) return call("update_status");
    if (inHub) throw new Error("SpoolBook updates itself on the computer running it.");
    return { ...previewUpdate };
  },
  async updateCheck(): Promise<UpdateStatus> {
    if (inTauri) return call("update_check");
    if (inHub) throw new Error("SpoolBook updates itself on the computer running it.");
    previewUpdate = { ...previewUpdate, last_checked: new Date().toISOString() };
    return { ...previewUpdate };
  },
  async updateSet(args: { auto?: boolean; skip?: string }): Promise<UpdateStatus> {
    if (inTauri) return call("update_set", { auto: args.auto ?? null, skip: args.skip ?? null });
    if (inHub) throw new Error("SpoolBook updates itself on the computer running it.");
    if (args.auto !== undefined) previewUpdate = { ...previewUpdate, auto: args.auto };
    if (args.skip !== undefined) previewUpdate = { ...previewUpdate, skipped: args.skip === previewUpdate.available?.version };
    return { ...previewUpdate };
  },
  async updateInstall(version: string): Promise<void> {
    if (inTauri) return call("update_install", { version });
    throw new Error("The browser preview can't install a new version.");
  },

  // ---- Connecting a desktop computer to a SpoolBook Hub (0.5.0, desktop-only) ----
  async hubLinkStatus(): Promise<HubLink> {
    if (inDemo || inHub) throw { code: "other", message: "Connecting to a Hub is only available in the desktop app." } satisfies HubLinkErrorPayload;
    if (inTauri) return noteJoined(await call<HubLink>("hub_link_status"));
    return { ...previewHubLink };
  },
  async hubLinkCheck(link: string): Promise<HubLinkPreview> {
    if (inDemo || inHub) throw { code: "other", message: "Connecting to a Hub is only available in the desktop app." } satisfies HubLinkErrorPayload;
    if (inTauri) return call("hub_link_check", { link });
    const checked = validatePairingLink(link);
    if (!checked.ok) {
      throw { code: "not_a_link", message: checked.error.message } satisfies HubLinkErrorPayload;
    }
    const parsed = new URL(checked.link);
    const hostLower = parsed.hostname.toLowerCase();
    const codeLower = (parsed.hash.replace(/^#/, "").split("&")[0] ?? "").toLowerCase();
    if (hostLower.includes("wrongcert") || codeLower.includes("wrongcert") || codeLower.includes("badcert")) {
      throw { code: "wrong_certificate", message: "Hub certificate does not match pairing link." } satisfies HubLinkErrorPayload;
    }
    if (hostLower.includes("offline") || hostLower.includes("unreachable") || codeLower.includes("unreachable")) {
      throw { code: "unreachable", message: "Hub unreachable." } satisfies HubLinkErrorPayload;
    }
    if (codeLower.includes("expired") || codeLower.includes("used")) {
      throw { code: "expired_or_used", message: "Pairing link expired or already used." } satisfies HubLinkErrorPayload;
    }
    if (codeLower.includes("notpaired")) {
      throw { code: "not_paired", message: "This computer is not paired." } satisfies HubLinkErrorPayload;
    }
    if (codeLower.includes("tooold") || codeLower.includes("oldhub")) {
      throw { code: "hub_too_old", message: "Hub version is too old." } satisfies HubLinkErrorPayload;
    }
    if (codeLower.includes("other") || codeLower.includes("error")) {
      throw { code: "other", message: "Unexpected Hub error." } satisfies HubLinkErrorPayload;
    }
    const already = codeLower.includes("already") || (previewHubLink.mode === "hub" && previewHubLink.address === parsed.origin);
    return {
      library_name: "Workshop Library",
      address: parsed.origin,
      already_connected: already,
    };
  },
  async hubLinkConnect(link: string, computerName: string): Promise<HubLink> {
    if (inDemo || inHub) throw { code: "other", message: "Connecting to a Hub is only available in the desktop app." } satisfies HubLinkErrorPayload;
    if (inTauri) return noteJoined(await call<HubLink>("hub_link_connect", { link, computerName }));
    const checked = await api.hubLinkCheck(link);
    if (checked.already_connected) {
      throw { code: "already_connected", message: "This computer is already connected to this Hub." } satisfies HubLinkErrorPayload;
    }
    previewHubLink = {
      mode: "hub",
      library_name: checked.library_name,
      library_id: "hub-preview",
      hub_name: "Bench Mini",
      address: checked.address,
      state: "online",
      last_seen: new Date().toISOString(),
      kept_folder: previewHubLink.kept_folder,
    };
    return { ...previewHubLink };
  },
  async hubLinkDisconnect(): Promise<HubLink> {
    if (inDemo || inHub) throw { code: "other", message: "Connecting to a Hub is only available in the desktop app." } satisfies HubLinkErrorPayload;
    if (inTauri) return noteJoined(await call<HubLink>("hub_link_disconnect"));
    previewHubLink = previewHubLink.kept_folder
      ? { mode: "folder", kept_folder: previewHubLink.kept_folder }
      : { mode: "none" };
    return { ...previewHubLink };
  },
  async hubLinkFolders(folders: { library_folder?: string; vault_folder?: string; cache_folder?: string }): Promise<HubLink> {
    if (inDemo || inHub) throw { code: "other", message: "Connecting to a Hub is only available in the desktop app." } satisfies HubLinkErrorPayload;
    if (inTauri) return call("hub_link_folders", { folders });
    if (folders.library_folder && /wrong|different/i.test(folders.library_folder)) {
      throw { code: "wrong_library", message: "That folder belongs to a different library." } satisfies HubLinkErrorPayload;
    }
    previewHubLink = {
      ...previewHubLink,
      ...(folders.library_folder !== undefined ? { library_folder: folders.library_folder || undefined } : {}),
      ...(folders.vault_folder !== undefined ? { vault_folder: folders.vault_folder || undefined } : {}),
      ...(folders.cache_folder !== undefined ? { cache_folder: folders.cache_folder || undefined } : {}),
    };
    return { ...previewHubLink };
  },

  // ---- Hub host ports (desktop Hub host only) ----
  async hubPorts(): Promise<HubPorts> {
    if (inDemo || inHub) throw new Error("Port settings are only available on the computer running the Hub.");
    if (inTauri) return call("hub_ports");
    return {
      hub: { ...previewHubPorts.hub, automatic: [...previewHubPorts.hub.automatic] },
      bridge: { ...previewHubPorts.bridge, automatic: [...previewHubPorts.bridge.automatic] },
      old: [...previewHubPorts.old],
      old_answering: [...previewHubPorts.old_answering],
    };
  },
  async hubPortsCheck(port: number): Promise<PortCheckResult> {
    if (inDemo || inHub) throw new Error("Port settings are only available on the computer running the Hub.");
    if (inTauri) return call("hub_ports_check", { port });
    if (port === 80 || port === 443) {
      return { free: false, trouble: "not_allowed", message: `Port ${port} requires system privileges.` };
    }
    if (port === 3000) {
      return { free: false, trouble: "in_use", message: "Port 3000 is being used by Other App.", suggest: 3001 };
    }
    return { free: true };
  },
  async hubPortsSet(change: HubPortsChange): Promise<HubPorts> {
    if (inDemo || inHub) throw new Error("Port settings are only available on the computer running the Hub.");
    if (inTauri) return call("hub_ports_set", { change });
    const next: HubPorts = {
      hub: { ...previewHubPorts.hub, automatic: [...previewHubPorts.hub.automatic] },
      bridge: { ...previewHubPorts.bridge, automatic: [...previewHubPorts.bridge.automatic] },
      old: [...previewHubPorts.old],
      old_answering: [...previewHubPorts.old_answering],
    };
    if (change.hub !== undefined) {
      const prev = next.hub.using;
      if (change.hub === "auto") {
        next.hub.chosen = undefined;
        next.hub.using = next.hub.automatic[0];
      } else {
        next.hub.chosen = change.hub;
        next.hub.using = change.hub;
      }
      if (prev != null && next.hub.using !== prev && !next.old.includes(prev)) {
        next.old = [prev, ...next.old].slice(0, 3);
        next.old_answering = [prev, ...next.old_answering].slice(0, 3);
      }
    }
    if (change.bridge !== undefined) {
      if (change.bridge === "off") {
        next.bridge.off = true;
        next.bridge.chosen = undefined;
        next.bridge.using = undefined;
      } else if (change.bridge === "auto") {
        next.bridge.off = false;
        next.bridge.chosen = undefined;
        next.bridge.using = next.bridge.automatic[0];
      } else {
        next.bridge.off = false;
        next.bridge.chosen = change.bridge;
        next.bridge.using = change.bridge;
      }
    }
    if (change.forget_old) {
      next.old = [];
      next.old_answering = [];
    }
    previewHubPorts = next;
    return api.hubPorts();
  },
};

let previewHubPorts: HubPorts = {
  hub: { automatic: [443, 8443, 9443, 10443], using: 443, off: false },
  bridge: { automatic: [7130, 7131, 7132, 7133], using: 7130, off: false },
  old: [],
  old_answering: [],
};

const previewHubCertInfo: HubCertInfo = { names: ["prints.example.com", "*.shop.example.com"], kept_by_hub: [], issuer: "Let's Encrypt", until: Math.floor(Date.now() / 1000) + 61 * 86400, expired: false };
const previewHubCertSet: HubCert = { set: true, cert: previewHubCertInfo, addresses: ["https://prints.example.com", "https://*.shop.example.com"] };
/** For the browser preview: `?preview_cert=set|soon|expired|broken|partly`. */
let previewHubCert: HubCert = (() => {
  const in_ = (days: number) => Math.floor(Date.now() / 1000) + days * 86400;
  switch (new URLSearchParams(typeof location === "undefined" ? "" : location.search).get("preview_cert")) {
    case "set": return previewHubCertSet;
    case "soon": return { ...previewHubCertSet, cert: { ...previewHubCertInfo, until: in_(6) }, follows: { cert: "~/certs/fullchain.pem", key: "~/certs/privkey.pem" } };
    case "expired": return { ...previewHubCertSet, addresses: [], cert: { ...previewHubCertInfo, until: in_(-2), expired: true } };
    case "broken": return { set: true, addresses: [], error: "Couldn't read the key file: No such file or directory", follows: { cert: "~/certs/fullchain.pem", key: "~/certs/privkey.pem" } };
    case "partly": return { ...previewHubCertSet, addresses: ["https://prints.example.com"], cert: { ...previewHubCertInfo, names: ["prints.example.com", "workshop.example.com"], kept_by_hub: ["workshop.example.com"] } };
    default: return { set: false, addresses: [] };
  }
})();

/** `?preview_library_away`: the library folder can't be reached. */
const previewLibraryAway = !remote && !inDemo && typeof location !== "undefined" && new URLSearchParams(location.search).has("preview_library_away");
const previewHubLinkParam = !remote && !inDemo && typeof location !== "undefined" ? new URLSearchParams(location.search).get("preview_hub_link") : null;
/** A pretend move of the library, for the browser preview. */
// Browser preview: ?preview_background=off | running | keychain | restart | stopped | unsupported
let previewBackgroundHub: BackgroundHub = (() => {
  const on: BackgroundHub = { supported: true, installed: true, running: true, version: "0.5.0", log: "~/Library/Logs/SpoolBook/hub.log" };
  switch (typeof location === "undefined" ? null : new URLSearchParams(location.search).get("preview_background")) {
    case "running": return on;
    case "keychain": return { ...on, waiting: "keychain" as const };
    case "restart": return { ...on, version: "0.4.2", needs_restart: true };
    case "stopped": return { ...on, running: false, version: undefined, error: "It stopped shortly after it started." };
    case "unsupported": return { supported: false, why_not: "This copy of SpoolBook runs from a disk image. Move it to Applications first.", installed: false, running: false };
    default: return { supported: true, installed: false, running: false };
  }
})();
let previewMove: { at: number; to: string; from: string; stopped?: number } | null = null;
let previewHubLink: HubLink = (() => {
  switch (previewHubLinkParam) {
    case "none":
    case "connect":
      return { mode: "none" };
    case "hub_online":
      return {
        mode: "hub",
        library_name: "Workshop Library",
        hub_name: "Bench Mini",
        address: "https://workshop.local:7130",
        state: "online",
        last_seen: new Date(Date.now() - 45_000).toISOString(),
        kept_folder: "~/SpoolBook_Library",
      };
    case "hub_offline":
      return {
        mode: "hub",
        library_name: "Workshop Library",
        hub_name: "Bench Mini",
        address: "https://workshop.local:7130",
        state: "offline",
        last_seen: new Date(Date.now() - 18 * 60_000).toISOString(),
        kept_folder: "~/SpoolBook_Library",
      };
    case "hub_not_paired":
      return {
        mode: "hub",
        library_name: "Workshop Library",
        hub_name: "Bench Mini",
        address: "https://workshop.local:7130",
        state: "not_paired",
        last_seen: new Date(Date.now() - 2 * 3600_000).toISOString(),
        kept_folder: "~/SpoolBook_Library",
      };
    default:
      return { mode: "folder", kept_folder: "~/SpoolBook_Library" };
  }
})();

let previewUpdate: UpdateStatus = {
  current: "0.4.0",
  way: "itself",
  apt: false,
  auto: true,
  last_checked: "2026-12-23T15:00:00Z",
  phase: "idle",
  available: {
    version: "0.5.0",
    notes: "### What's new\n\n- A sample of what changed, for the browser preview.\n- **Timelapses** can be shared from your phone.\n\n### Fixed\n\n- Spools keep their place when you move a shelf.",
    date: "2026-12-23T12:00:00Z",
  },
  skipped: false,
  downloaded: 0,
  total: null,
  error: null,
};

let previewForwardDests: ForwardDestination[] = [
  {
    id: "homelab-syslog",
    name: "Homelab syslog",
    enabled: true,
    host: "127.0.0.1",
    port: 5514,
    transport: "udp",
    format: "rfc5424",
    min_severity: "info",
    categories: ["alert", "ticket", "maintenance", "print", "audit"],
  },
];
const previewForwardStats = new Map<string, ForwardDestStatus>([
  ["homelab-syslog", { id: "homelab-syslog", queued: 0, sent: 14, dropped: 0, last_ok_at: new Date(Date.now() - 120_000).toISOString(), last_error: null }],
]);

const previewOsPermissions: PermissionGroup[] = [
  {
    id: "app",
    label: "SpoolBook app",
    kind: "app",
    installed: true,
    running: true,
    checks: [
      {
        id: "local_network",
        label: "Local Network",
        state: "ok",
        detail: "SpoolBook can reach 2 printers on your local network.",
        fix: null,
        settings_url: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork",
      },
      {
        id: "keychain",
        label: "Keychain",
        state: "ok",
        detail: "Found 2 SpoolBook keychain items without prompting.",
        fix: "If macOS asks for your keychain password repeatedly after a new build, choose Always Allow so it stops asking.",
        settings_url: null,
      },
      {
        id: "notifications",
        label: "Notifications",
        state: "unknown",
        detail: "SpoolBook does not trigger a permission prompt during this check. Check System Settings to see if desktop alerts are allowed.",
        fix: "Open System Settings › Notifications › SpoolBook to allow alerts.",
        settings_url: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
      },
      {
        id: "camera",
        label: "Camera",
        state: "not_needed",
        detail: "Camera permission is not needed unless camera watch or a local USB camera is set up on this computer.",
        fix: null,
        settings_url: "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
      },
      {
        id: "login_item",
        label: "Open at login",
        state: "not_needed",
        detail: "Open at login is not enabled for SpoolBook.",
        fix: "Manage login items in System Settings › General › Login Items & Extensions.",
        settings_url: "x-apple.systempreferences:com.apple.LoginItems-Settings.extension",
      },
    ],
  },
];

let previewKeepAwake: KeepAwake = {
  enabled: false,
  active: false,
  note: "On a laptop, closing the lid can still put this Mac to sleep unless it is on power with an external display.",
};

let previewBleListening = true;
let previewBleAdded: BleSensorRecord[] = [
  {
    id: "ble:govee:H5074:A601",
    name: "Dry Box 1",
    model: "Govee H5074",
    short_id: "A601",
    last_battery_pct: 84,
    last_heard: new Date(Date.now() - 45_000).toISOString().replace(/\.\d+Z$/, "Z"),
  },
];
const previewBleHeard: BleHeardSensor[] = [
  {
    id: "ble:govee:H5074:A601",
    radio_id: "A4:C1:38:C0:A6:01",
    stable_key: "ble:govee:H5074:A601",
    short_id: "A601",
    name: "Govee_H5074_A601",
    model: "Govee H5074",
    temp_c: 21.4,
    rh: 18.2,
    battery_pct: 84,
    rssi: -58,
    last_heard: new Date(Date.now() - 45_000).toISOString().replace(/\.\d+Z$/, "Z"),
    added: true,
    added_id: "ble:govee:H5074:A601",
  },
  {
    id: "ble:mac:A4:C1:38:7B:42:19",
    radio_id: "A4:C1:38:7B:42:19",
    stable_key: "ble:mac:A4:C1:38:7B:42:19",
    short_id: "7B4219",
    name: "ATC_7B4219",
    model: "Xiaomi LYWSD03MMC",
    temp_c: 20.8,
    rh: 39.5,
    battery_pct: 12,
    rssi: -71,
    last_heard: new Date(Date.now() - 120_000).toISOString().replace(/\.\d+Z$/, "Z"),
    added: false,
  },
];
let previewNotifySettings: NotificationSettings = {
  id: "notifications",
  include_file_names: true,
  offline_minutes: 5,
  quiet_hours: { enabled: false, start: "22:00", end: "07:00", allow_urgent: true },
  destinations: [
    {
      id: "desktop",
      name: "This computer",
      kind: "desktop",
      enabled: false,
      events: {
        print_finished: true,
        print_failed: true,
        printer_paused: true,
        camera_alert: true,
        timelapse_ready: false,
        dryer_finished: true,
        sensor_out_of_range: true,
        printer_offline: true,
        plate_cleared: false,
      },
    },
  ],
};
const previewNotifySecrets = new Map<string, { ntfy_token: boolean; webhook_secret: boolean; pushover_user: boolean; pushover_token: boolean }>();
const previewNotifyLog: DeliveryLogEntry[] = [];

function previewNotificationsView(): NotificationView {
  const defaultNtfy = "https://" + "ntfy" + ".sh";
  return {
    settings: previewNotifySettings,
    destinations: previewNotifySettings.destinations.map((d) => {
      const srv = d.ntfy_server || defaultNtfy;
      const isPublic = srv.includes("ntfy" + ".sh");
      return {
        ...d,
        secrets: previewNotifySecrets.get(d.id) ?? { ntfy_token: false, webhook_secret: false, pushover_user: false, pushover_token: false },
        ntfy_subscribe_url: d.kind === "ntfy" && d.ntfy_topic ? `${srv.replace(/^https?:\/\//, "ntfy://")}/${d.ntfy_topic}` : null,
        is_public_ntfy: d.kind === "ntfy" && isPublic,
        effective_pictures: d.include_pictures ?? (d.kind === "ntfy" ? !isPublic : true),
      };
    }),
    configured_hosts: [],
    is_sender_owner: true,
  };
}
const previewDonate: DonateStatus = {
  desktop: true,
  app_version: "0.3.0",
  donated: false,
  use_days: [],
};
