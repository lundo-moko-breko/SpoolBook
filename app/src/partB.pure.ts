// Pure helpers for Part B polish features:
// - Print-to-Vault-model matching (§3)
// - Thumbnail size slider ranges & localStorage persistence (§5)
// - Media grouping by model / file name / Other (§5)
// - Model page Print pictures sorting & single-row capacity (§7)
// - Ready-to-print sorting & per-printer cap (§7)
// - Timelapse status labels (§7)

export interface ThumbSizeConfig {
  key: string;
  defaultSize: number;
  min: number;
  max: number;
  step: number;
}

export const THUMB_SIZES = {
  media: { key: "spoolbook.thumbSize.media", defaultSize: 200, min: 120, max: 320, step: 10 },
  vaultGrid: { key: "spoolbook.thumbSize.vaultGrid", defaultSize: 200, min: 130, max: 320, step: 10 },
  vaultList: { key: "spoolbook.thumbSize.vaultList", defaultSize: 36, min: 28, max: 72, step: 4 },
  prints: { key: "spoolbook.thumbSize.prints", defaultSize: 72, min: 44, max: 140, step: 4 },
  vaultPrintPics: { key: "spoolbook.thumbSize.vaultPrintPics", defaultSize: 180, min: 110, max: 300, step: 10 },
} as const satisfies Record<string, ThumbSizeConfig>;

export function clampThumbSize(value: number, cfg: ThumbSizeConfig): number {
  if (!Number.isFinite(value)) return cfg.defaultSize;
  return Math.max(cfg.min, Math.min(cfg.max, Math.round(value)));
}

export function readThumbSize(
  cfg: ThumbSizeConfig,
  storage?: Pick<Storage, "getItem"> | null,
): number {
  try {
    const s = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    const raw = s?.getItem(cfg.key);
    if (raw == null || raw === "") return cfg.defaultSize;
    const n = Number(raw);
    return Number.isFinite(n) ? clampThumbSize(n, cfg) : cfg.defaultSize;
  } catch {
    return cfg.defaultSize;
  }
}

export function writeThumbSize(
  cfg: ThumbSizeConfig,
  value: number,
  storage?: Pick<Storage, "setItem"> | null,
): number {
  const clamped = clampThumbSize(value, cfg);
  try {
    const s = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    s?.setItem(cfg.key, String(clamped));
  } catch {
    // ignore storage quota / privacy mode errors
  }
  return clamped;
}

export function readBoolPref(
  key: string,
  fallback: boolean,
  storage?: Pick<Storage, "getItem"> | null,
): boolean {
  try {
    const s = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    const raw = s?.getItem(key);
    if (raw === "1" || raw === "true") return true;
    if (raw === "0" || raw === "false") return false;
    return fallback;
  } catch {
    return fallback;
  }
}

export function writeBoolPref(
  key: string,
  value: boolean,
  storage?: Pick<Storage, "setItem"> | null,
): void {
  try {
    const s = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    s?.setItem(key, value ? "1" : "0");
  } catch {
    // ignore
  }
}

/** Normalize a filename/path into a lowercase stem for print-to-model matching. */
export function normalizeFileStem(raw?: string | null): string {
  if (!raw) return "";
  const base = raw.split(/[\\/]/).pop()?.trim() ?? "";
  if (!base) return "";
  let s = base.toLowerCase();
  // Strip common 3D print & slicer extensions repeatedly (e.g. .gcode.3mf, .bgcode)
  const exts = [".gcode.3mf", ".gcode", ".bgcode", ".3mf", ".stl", ".obj", ".step", ".stp", ".amf", ".zip"];
  let changed = true;
  while (changed) {
    changed = false;
    for (const ext of exts) {
      if (s.endsWith(ext) && s.length > ext.length) {
        s = s.slice(0, -ext.length);
        changed = true;
      }
    }
  }
  return s.replace(/[_\-\s]+/g, " ").trim();
}

export interface ArtifactMatchTarget {
  id: string;
  title?: string | null;
  folder?: string | null;
  source?: { original_name?: string | null } | null;
  files?: Array<{ path?: string | null; name?: string | null }> | null;
  revisions?: Array<{ file?: string | null; name?: string | null }> | null;
  sliced?: Array<{ file?: string | null; path?: string | null; name?: string | null }> | null;
}

export interface PrintMatchCandidate {
  id?: string | null;
  model_id?: string | null;
  file?: string | null;
  job?: string | { name?: string | null; file?: string | null } | null;
  name?: string | null;
}

export function collectArtifactStems(artifact: ArtifactMatchTarget): Set<string> {
  const stems = new Set<string>();
  const add = (v?: string | null) => {
    const s = normalizeFileStem(v);
    if (s.length >= 2) stems.add(s);
  };
  add(artifact.source?.original_name);
  add(artifact.folder);
  add(artifact.title);
  for (const f of artifact.files ?? []) {
    add(f.path);
    add(f.name);
  }
  for (const r of artifact.revisions ?? []) {
    add(r.file);
    add(r.name);
  }
  for (const sl of artifact.sliced ?? []) {
    add(sl.file);
    add(sl.path);
    add(sl.name);
  }
  return stems;
}

export function printMatchesArtifact(
  print: PrintMatchCandidate,
  artifact: ArtifactMatchTarget,
  linkedPrintIds?: ReadonlySet<string>,
  precomputedStems?: ReadonlySet<string>,
): boolean {
  if (print.model_id && print.model_id === artifact.id) return true;
  if (print.id && linkedPrintIds?.has(print.id)) return true;
  const stems = precomputedStems ?? collectArtifactStems(artifact);
  if (stems.size === 0) return false;
  const jobObj = print.job && typeof print.job === "object" ? print.job : null;
  const jobStr = typeof print.job === "string" ? print.job : null;
  const candidates = [jobObj?.name, jobObj?.file, jobStr, print.file, print.name];
  for (const c of candidates) {
    const stem = normalizeFileStem(c);
    if (!stem) continue;
    if (stems.has(stem)) return true;
  }
  return false;
}

/** §5: Group media items by Vault model_id, then file/job name, then "Other". */
export interface MediaGroupable {
  id: string;
  model_id?: string | null;
  model_name?: string | null;
  job_name?: string | null;
  print_name?: string | null;
  taken_at?: string | null;
}

export interface MediaGroup<T extends MediaGroupable = MediaGroupable> {
  key: string;
  kind: "model" | "file" | "other";
  title: string;
  modelId: string | null;
  items: T[];
  newest: T;
  count: number;
}

export function groupMediaByModel<T extends MediaGroupable>(
  items: readonly T[],
  modelTitles: ReadonlyMap<string, string> | Record<string, string>,
): MediaGroup<T>[] {
  const titleOf = (id: string): string | undefined =>
    modelTitles instanceof Map ? modelTitles.get(id) : (modelTitles as Record<string, string>)[id];

  // Sort newest first so the first item placed in each group is the cover.
  const sorted = [...items].sort((a, b) => (b.taken_at ?? "").localeCompare(a.taken_at ?? ""));
  const map = new Map<string, MediaGroup<T>>();

  for (const item of sorted) {
    let key: string;
    let kind: "model" | "file" | "other";
    let title: string;
    let modelId: string | null = null;

    if (item.model_id && item.model_id.trim()) {
      modelId = item.model_id.trim();
      key = `model:${modelId}`;
      kind = "model";
      title = titleOf(modelId) || item.model_name?.trim() || modelId;
    } else {
      const rawName = (item.job_name || item.print_name || "").trim();
      const stem = normalizeFileStem(rawName);
      if (stem) {
        key = `file:${stem}`;
        kind = "file";
        title = rawName.split(/[\\/]/).pop() || rawName;
      } else {
        key = "other";
        kind = "other";
        title = "Other";
      }
    }

    const existing = map.get(key);
    if (existing) {
      existing.items.push(item);
      existing.count = existing.items.length;
    } else {
      map.set(key, {
        key,
        kind,
        title,
        modelId,
        items: [item],
        newest: item,
        count: 1,
      });
    }
  }

  return [...map.values()].sort((a, b) => {
    if (a.kind === "other" && b.kind !== "other") return 1;
    if (b.kind === "other" && a.kind !== "other") return -1;
    return (b.newest.taken_at ?? "").localeCompare(a.newest.taken_at ?? "");
  });
}

/** §7: Sort Vault model print pictures — favourites first, then newest first. */
export interface SortablePrintPicture {
  id: string;
  favorite?: boolean;
  taken_at?: string | null;
}

export function sortPrintPictures<T extends SortablePrintPicture>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const fa = a.favorite ? 1 : 0;
    const fb = b.favorite ? 1 : 0;
    if (fa !== fb) return fb - fa;
    return (b.taken_at ?? "").localeCompare(a.taken_at ?? "");
  });
}

/** §7: Compute how many pictures fit in strictly one row (2 on phone). */
export function computeSingleRowCapacity(
  containerWidth: number,
  thumbSize: number,
  gap: number,
  isPhone: boolean,
): number {
  if (isPhone) return 2;
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 3;
  const safeThumb = Math.max(80, thumbSize);
  const safeGap = Math.max(0, gap);
  const count = Math.floor((containerWidth + safeGap) / (safeThumb + safeGap));
  return Math.max(1, count);
}

/** §7: Sort Ready-to-print files per printer: just-sliced/working first, then current before Older revision, newest first. */
export interface SortableReadyFile {
  path: string;
  stale?: boolean;
  working?: boolean;
  modified?: number;
  justSliced?: boolean;
}

export function sortReadyToPrint<T extends SortableReadyFile>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const ja = a.justSliced ? 1 : 0;
    const jb = b.justSliced ? 1 : 0;
    if (ja !== jb) return jb - ja;
    const wa = a.working ? 1 : 0;
    const wb = b.working ? 1 : 0;
    if (wa !== wb) return wb - wa;
    const sa = a.stale ? 1 : 0;
    const sb = b.stale ? 1 : 0;
    if (sa !== sb) return sa - sb; // current (0) before stale/Older revision (1)
    return (b.modified ?? 0) - (a.modified ?? 0);
  });
}

export function visibleReadyToPrint<T extends SortableReadyFile>(
  items: readonly T[],
  expanded: boolean,
  cap = 3,
): { visible: T[]; hidden: T[] } {
  const sorted = sortReadyToPrint(items);
  if (expanded || sorted.length <= cap) {
    return { visible: sorted, hidden: [] };
  }
  // Ensure any just-sliced items are always in the visible slice.
  const visible = sorted.slice(0, cap);
  const hidden = sorted.slice(cap);
  return { visible, hidden };
}

/** §7: Human-readable status labels for timelapses & media. */
export function mediaStatusLabel(s?: string | null): string {
  switch (s) {
    case "completed":
      return "Finished";
    case "cancelled":
      return "Cancelled";
    case "error":
      return "Failed";
    case "printing":
      return "Printing";
    case "recording":
      return "Recording";
    case "stopped":
      return "Stopped early";
    default:
      return "";
  }
}
