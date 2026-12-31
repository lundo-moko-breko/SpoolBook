import type { Artifact, StoredRecord, VaultInspect, VaultPart, VaultPlan } from "./types";

export const ONE_MODEL_STORAGE_KEY = "spoolbook.vault.dropOneModel";
export const ONE_MODEL_PRINTER_KEY = "spoolbook.vault.dropPrinterId";
export const LINK_WARNING =
  "SpoolBook only notes where they are. If you move, rename or delete them, or the drive isn't connected, SpoolBook can't open or print them.";

export interface SkippedDrop {
  path: string;
  name: string;
  reason: string;
}

export interface ReadyDrop {
  path: string;
  name: string;
  look: VaultInspect;
  title: string;
}

export interface Eligibility {
  ok: boolean;
  reason?: string;
}

/** Last path segment for display, handling both `/` and `\`. */
export function basenameOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** Removes blanks and duplicate paths while keeping the first occurrence order. */
export function dedupePaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    const p = raw.trim();
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}

/** Formats a clear summary of files that could not be used. */
export function formatSkippedDrops(skipped: readonly SkippedDrop[]): string {
  if (!skipped.length) return "";
  const heading =
    skipped.length === 1
      ? "1 item couldn't be used:"
      : `${skipped.length} items couldn't be used:`;
  const lines = skipped.map((s) => `${s.name} — ${s.reason}`);
  return `${heading} ${lines.join("; ")}`;
}

/** True when a file name matches a model file the parts list knows (matches Rust `naming::role_of`). */
export function isPartsListFileName(name: string): boolean {
  const lower = basenameOf(name).toLowerCase();
  if (lower.endsWith(".gcode.3mf") || lower.endsWith(".gcode") || lower.endsWith(".bgcode")) {
    return false;
  }
  return /\.(3mf|stl|step|stp|obj|amf|ply)$/i.test(lower);
}

/** True when a file name is a loose part that FitToPrinter can turn into a .3mf. */
export function isLoosePartFileName(name: string): boolean {
  return /\.(stl|obj|step|stp)$/i.test(basenameOf(name));
}

/** True when a file name is a loose part that may be linked in place (STL, OBJ, STEP, PLY, AMF). */
export function isLinkablePartFileName(name: string): boolean {
  const lower = basenameOf(name).toLowerCase();
  if (lower.endsWith(".3mf") || lower.endsWith(".zip")) return false;
  return /\.(stl|obj|step|stp|ply|amf)$/i.test(lower);
}

/** True when a path sits in Downloads, Desktop, or a temporary/cache folder that people often clear. */
export function isTempOrClearedFolder(path: string): boolean {
  const norm = path.replace(/\\/g, "/").toLowerCase();
  if (/(^|\/)var\/folders\//.test(norm) || /(^|\/)appdata\/local\/temp(\/|$)/.test(norm)) {
    return true;
  }
  const segments = norm.split("/").filter(Boolean);
  const parentSegments = segments.slice(0, -1);
  return parentSegments.some((s) => s === "downloads" || s === "desktop" || s === "tmp" || s === "temp" || s === "caches");
}

/** Whether a dropped/chosen batch may be combined into a single model. */
export function canCombineAsOneModel(items: readonly ReadyDrop[]): Eligibility {
  if (items.length < 2) return { ok: false };
  const hasContainer = items.some(
    (item) => item.look.kind === "folder" || item.look.kind === "zip" || /\.zip$/i.test(item.name),
  );
  if (hasContainer) {
    return { ok: false, reason: "Folders and .zip files are added as their own models." };
  }
  const hasUnsupported = items.some((item) => !isPartsListFileName(item.name));
  if (hasUnsupported) {
    return { ok: false, reason: "Only model files (STL, OBJ, STEP, 3MF) can be put in one model." };
  }
  return { ok: true };
}

/** Whether a batch has at least one loose STL/OBJ/STEP part for making a .3mf. */
export function canMake3mfFromBatch(items: readonly ReadyDrop[]): Eligibility {
  if (items.some((item) => isLoosePartFileName(item.name))) {
    return { ok: true };
  }
  return { ok: false, reason: "Needs at least one STL, OBJ, or STEP file to make a .3mf." };
}

function stemOf(name: string): string {
  const base = basenameOf(name);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

/**
 * Suggests a model name from the common start of the file names if it has at
 * least 3 letters; otherwise falls back to the first item's name.
 */
export function suggestCombinedModelName(items: readonly Pick<ReadyDrop, "name" | "title">[]): string {
  if (!items.length) return "";
  const stems = items.map((i) => stemOf(i.name).trim()).filter(Boolean);
  if (stems.length >= 2) {
    let prefix = stems[0];
    for (let i = 1; i < stems.length && prefix.length > 0; i += 1) {
      const next = stems[i];
      const max = Math.min(prefix.length, next.length);
      let j = 0;
      while (j < max && prefix[j].toLowerCase() === next[j].toLowerCase()) {
        j += 1;
      }
      prefix = prefix.slice(0, j);
    }
    const cleaned = prefix
      .replace(/[\s_\-.,]+$/g, "")
      .replace(/[_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const letterCount = (cleaned.match(/\p{L}/gu) ?? []).length;
    if (letterCount >= 3) {
      return cleaned;
    }
  }
  return items[0].title.trim() || stems[0] || items[0].name;
}

/** Modal heading for a batch drop. */
export function batchHeading(count: number, oneModel = false): string {
  if (count <= 1) return "Add a model to the Vault";
  return oneModel ? `Add ${count} files as one model` : `Add ${count} models to the Vault`;
}

/** Primary button label for adding one or more models in a batch. */
export function batchAddLabel(count: number, oneModel = false, retrying = false): string {
  if (retrying) return "Try again";
  if (oneModel) {
    return count === 1 ? "Add 1 file to the model" : `Add ${count} files as one model`;
  }
  return count === 1 ? "Add to the Vault" : `Add ${count} models to the Vault`;
}

export interface OneModelAddOps {
  vaultNew: (plan: VaultPlan) => Promise<StoredRecord<Artifact>>;
  vaultAddFiles: (id: string, paths: string[], kind: "part" | "doc" | "image", group?: string, link?: boolean) => Promise<StoredRecord<Artifact>>;
  vaultUpdate: (id: string, changes: { parts: VaultPart[] }) => Promise<StoredRecord<Artifact>>;
  onProgress?: (text: string) => void;
  onModelUpdated?: (model: StoredRecord<Artifact>) => void;
  formatError?: (e: unknown) => string;
}

export interface OneModelAddResult {
  model: StoredRecord<Artifact> | null;
  remaining: ReadyDrop[];
  failed: SkippedDrop[];
  succeededCount: number;
}

/**
 * Adds a batch of files into a single model via `vaultNew` (only when
 * `existingModel` is null) followed by one `vaultAddFiles(id, [path], "part")`
 * call per file. Preserves edited part names and supports retrying only failed
 * files into the same model.
 */
export async function executeOneModelAdd(
  items: readonly ReadyDrop[],
  existingModel: StoredRecord<Artifact> | null,
  plan: VaultPlan,
  ops: OneModelAddOps,
): Promise<OneModelAddResult> {
  const fmt = ops.formatError ?? ((e: unknown) => String(e).replace(/^Error: /, ""));
  let model = existingModel;
  if (!model) {
    ops.onProgress?.("Making its folder…");
    model = await ops.vaultNew({ ...plan, link: false });
    ops.onModelUpdated?.(model);
  }
  const failed: SkippedDrop[] = [];
  const remaining: ReadyDrop[] = [];
  const nameOverrides = new Map<string, string>();
  let succeededCount = 0;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    ops.onProgress?.(`Adding ${i + 1} of ${items.length}…`);
    const beforePaths = new Set((model.record.parts ?? []).map((p) => p.path));
    try {
      const linkThis = Boolean(plan.link && isLinkablePartFileName(item.name));
      const next = await ops.vaultAddFiles(model.record.id, [item.path], "part", "", linkThis);
      model = next;
      succeededCount += 1;
      const addedPart = (next.record.parts ?? []).find((p) => !beforePaths.has(p.path));
      const wantedName = item.title.trim();
      if (addedPart && wantedName && addedPart.name !== wantedName) {
        nameOverrides.set(addedPart.path, wantedName);
      }
      ops.onModelUpdated?.(model);
    } catch (e) {
      failed.push({ path: item.path, name: item.name, reason: fmt(e) });
      remaining.push(item);
    }
  }

  if (nameOverrides.size > 0 && model.record.parts?.length) {
    const updatedParts = model.record.parts.map((p) => {
      const wanted = nameOverrides.get(p.path);
      return wanted ? { ...p, name: wanted } : p;
    });
    try {
      model = await ops.vaultUpdate(model.record.id, { parts: updatedParts });
      ops.onModelUpdated?.(model);
    } catch {
      // Files are already safely in the model; keep going if renaming parts fails.
    }
  }

  return { model, remaining, failed, succeededCount };
}
