import PageHelpLink from "../components/PageHelpLink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, bridgePrinter, inDemo, inHub, onJoinedComputer, wallLink } from "../api";
import { useBack } from "../phoneBack";
import type { Artifact, MediaItem, ModelTrashManifest, PrintPicture, SliceStatus, SlicerInfo, StoredRecord, TrashItem, VaultCategory, VaultInspect, VaultPart, VaultStore } from "../types";
import CropModal, { type CropRect } from "../components/CropModal";
import { useWatch } from "../components/CameraWatch";
import TimelapsePlayer, { timelapseDuration } from "../components/TimelapsePlayer";
import { isRun } from "../printRuns";
import ModelViewer from "../components/ModelViewer";
import ProjectViewer from "../components/ProjectViewer";
import View3dButton from "../components/View3dButton";
import { isProject3mf } from "../projectView";
import GcodeViewer, { type GcodeSource } from "../components/GcodeViewer";
import { fileSource } from "../gcodeView/zip";
import { viewable, AddFiles, EditParts, PartsBrowser } from "../components/VaultParts";
import { EditFile, fileStatusLabel, FitToPrinter, PrintSliced, ReadyToPrint, RecentlyDeleted, SliceDialog, UnsentCopies, WorkCopies } from "../components/VaultWork";
import { useWorkshop } from "../workshop";
import { printerCode } from "../printerCode";
import { showWhen } from "../time";
import CloseX from "../components/CloseX";
import ProjectSheet from "../components/ProjectSheet";
import LicensePicker from "../components/LicensePicker";
import { PictureShelf, pictureKey } from "../vaultImages.pure";
import { matchLicense } from "../licenses.pure";
import WatchersSheet from "../components/VaultWatchers";
import { RecordNotesSection } from "../components/lore/Notes";
import { onSiteDownload, takeSiteDownload } from "../siteDownloads";
import { useLoreContext } from "../loreContext";
import VaultTree from "../components/VaultTree";
import { VaultColumnsControl } from "../components/VaultColumns";
import { VaultMoveConfirm, VaultMovePicker } from "../components/VaultMove";
import { useModelFolderPicker, VAULT_STORE_CHANGED_EVENT } from "../components/ModelFolderPrompt";
import { useModelDrag } from "../useModelDrag";
import { ThumbSizeSlider, useThumbSize } from "../components/ThumbSizeSlider";
import {
  THUMB_SIZES,
  collectArtifactStems,
  computeSingleRowCapacity,
  mediaStatusLabel,
  printMatchesArtifact,
  readBoolPref,
  sortPrintPictures,
  writeBoolPref,
} from "../partB.pure";
import {
  VAULT_COLUMNS_SETTING_ID,
  clampColumnWidth,
  computePrintStatsByModel,
  createLayout,
  deleteLayout,
  filesCountOf,
  fitColumnWidth,
  formatBytesShort,
  getVisibleColumnsInOrder,
  hasPrintBasedColumn,
  loadVaultColumnPrefs,
  normalizeVaultColumnLayouts,
  phoneColumnWidth,
  readyPrintersOf,
  renameLayout,
  revisionsCountOf,
  saveVaultColumnPrefs,
  sourceSiteOf,
  totalSizeOf,
  type VaultColumnKey,
  type VaultColumnLayout,
  type VaultColumnPrefs,
  type VaultColumnSettings,
} from "../vaultColumns.pure";
import {
  DEFAULT_VAULT_LIST_SORT,
  loadModelTreeOpen,
  loadVaultViewMode,
  ownershipDisplay,
  partsCountOf,
  saveModelTreeOpen,
  saveVaultViewMode,
  sortVaultList,
  toggleVaultListSort,
  type VaultListSort,
  type VaultListSortKey,
  type VaultViewMode,
} from "../vaultList.pure";
import {
  branchPathLabel,
  buildVaultTree,
  collectBranchKeys,
  fieldsForBranch,
  loadVaultTreeState,
  locationFieldsOf,
  modelsUnder,
  recentlyEditedIds,
  sameLocation,
  serializeVaultTreeState,
  treeTrail,
  VAULT_MOVE_SKIP_CONFIRM_KEY,
  VAULT_TREE_STORAGE_KEY,
  type BranchFields,
  type VaultTreeShortcut,
} from "../vaultTree.pure";
import { fitStartOf, loadVaultViewPrefs, recentlyAddedFor, saveVaultViewPrefs, type VaultSideTab, type VaultViewPrefs } from "../vaultViewPrefs.pure";
import { vaultAccess } from "../hubRoutes.pure";
import VaultTools from "../components/VaultTools";
import { GENRE_DEFAULTS, KIND_DEFAULTS, SCALE_DEFAULTS, distinctValues, suggestValues } from "../vaultDetails.pure";
import { splitDescriptionLinks } from "../vaultDesc.pure";
import {
  basenameOf,
  batchAddLabel,
  batchHeading,
  canCombineAsOneModel,
  canMake3mfFromBatch,
  dedupePaths,
  executeOneModelAdd,
  formatSkippedDrops,
  isLinkablePartFileName,
  isTempOrClearedFolder,
  LINK_WARNING,
  ONE_MODEL_PRINTER_KEY,
  ONE_MODEL_STORAGE_KEY,
  suggestCombinedModelName,
  type ReadyDrop,
  type SkippedDrop,
} from "../vaultDrop.pure";

/** The built-in tag for things to check (spec §6f Incoming review). */
export const REVIEW_TAG = "incoming-review";
export const tagLabel = (t: string) => (t === REVIEW_TAG ? "Incoming review" : t);

/** Collapsible Vault model notes (~8 lines) with safe tappable http(s) links and overflow measurement. */
function VaultDescription({ modelId, text }: { modelId: string; text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [clamped, setClamped] = useState(false);
  const pRef = useRef<HTMLParagraphElement>(null);
  const segments = useMemo(() => splitDescriptionLinks(text), [text]);

  useEffect(() => {
    setExpanded(false);
  }, [modelId]);

  useEffect(() => {
    const el = pRef.current;
    if (!el) return;
    const measure = () => {
      const style = window.getComputedStyle(el);
      const lineH = parseFloat(style.lineHeight) || (parseFloat(style.fontSize) || 14) * 1.45;
      const maxCollapsed = Math.ceil(lineH * 8) + 2;
      const hidden = expanded ? el.scrollHeight > maxCollapsed : el.scrollHeight > el.clientHeight + 1;
      setClamped(hidden);
    };
    measure();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [text, expanded]);

  return (
    <div className={`vault-desc-block${clamped ? " is-clamped" : ""}${expanded ? " is-expanded" : " is-collapsed"}`}>
      <div className="vault-desc-wrap">
        <p ref={pRef} className="vault-desc">
          {segments.map((seg, i) =>
            seg.kind === "link" ? (
              inDemo ? (
                <span key={i}>{seg.label}</span>
              ) : (
                <a
                  key={i}
                  className="vault-desc-link"
                  href={seg.href}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {seg.label}
                </a>
              )
            ) : (
              seg.text
            ),
          )}
        </p>
      </div>
      {clamped && (
        <button
          type="button"
          className="btn ghost small vault-show-more vault-desc-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

/** A description that came in as HTML (often escaped twice, from MakerWorld) as readable text. */
export function readableText(s: string): string {
  if (!/&lt;|<\/?(p|br|li|ul|ol|h\d|strong|em|a)\b/i.test(s)) return s;
  const decode = (x: string) => {
    const t = document.createElement("textarea");
    t.innerHTML = x;
    return t.value;
  };
  let h = s;
  for (let i = 0; i < 3 && /&lt;/.test(h); i++) h = decode(h);
  const doc = new DOMParser().parseFromString(h, "text/html");
  doc.querySelectorAll("li").forEach((li) => li.prepend("• "));
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href") ?? "";
    if (/^https?:/.test(href) && a.textContent?.trim() !== href) a.append(` (${href})`);
  });
  doc.querySelectorAll("p, br, li, div, ul, ol, h1, h2, h3, h4, h5, h6").forEach((e) => {
    e.before("\n");
    e.after("\n");
  });
  let text = doc.body.textContent ?? "";
  if (/&[#a-z0-9]+;/i.test(text)) text = decode(text);
  return text
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l && l !== "•")
    .join("\n");
}

/** The Vault (spec §4.8, §6f): your models, each a folder in the model store. */
export default function VaultPage(props: { focus?: string | null }) {
  const ws = useWorkshop();
  const [store, setStore] = useState<VaultStore | null>(null);
  const [list, setList] = useState<StoredRecord<Artifact>[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [tag, setTag] = useState("");
  const [genre, setGenre] = useState("");
  const [scale, setScale] = useState("");
  const [kind, setKind] = useState("");
  const [universe, setUniverse] = useState("");
  const [openId, setOpenId] = useState<string | null>(props.focus ?? null);
  const [treeState, setTreeState] = useState(() => {
    try {
      return loadVaultTreeState(window.localStorage.getItem(VAULT_TREE_STORAGE_KEY));
    } catch {
      return loadVaultTreeState(null);
    }
  });
  const [modelTreeOpen, setModelTreeOpen] = useState<boolean>(() =>
    loadModelTreeOpen(typeof window !== "undefined" ? window.localStorage : null),
  );
  const [viewMode, setViewMode] = useState<VaultViewMode>(() =>
    loadVaultViewMode(typeof window !== "undefined" ? window.localStorage : null),
  );
  const [gridThumbSize, setGridThumbSize] = useThumbSize(THUMB_SIZES.vaultGrid);
  const [listThumbSize, setListThumbSize] = useThumbSize(THUMB_SIZES.vaultList);
  const [listSort, setListSort] = useState<VaultListSort>(DEFAULT_VAULT_LIST_SORT);
  const [colPrefs, setColPrefs] = useState<VaultColumnPrefs>(() =>
    loadVaultColumnPrefs(typeof window !== "undefined" ? window.localStorage : null),
  );
  const [layoutsRec, setLayoutsRec] = useState<StoredRecord<VaultColumnSettings> | null>(null);
  const [colLayouts, setColLayouts] = useState<VaultColumnLayout[]>([]);
  const [layoutBusy, setLayoutBusy] = useState(false);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [isPhone, setIsPhone] = useState<boolean>(() =>
    typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(max-width: 599px)").matches : false,
  );
  const listTableRef = useRef<HTMLTableElement>(null);
  const justResizedRef = useRef(false);
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);
  const [movePickerModelId, setMovePickerModelId] = useState<string | null>(null);
  const [pendingMove, setPendingMove] = useState<{
    model: Artifact;
    branchKey: string;
    targetPath: string;
    fields: BranchFields;
  } | null>(null);
  const [moving, setMoving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [undoToast, setUndoToast] = useState<{
    modelId: string;
    title: string;
    targetPath: string;
    prev: Required<BranchFields>;
    undoing?: boolean;
  } | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const closeModel = useCallback(() => setOpenId(null), []);
  const [adding, setAdding] = useState<string[] | true | null>(null);
  const [found, setFound] = useState<{ id: string; title: string; folder: string; files: number; linked: boolean }[]>([]);
  const [watching, setWatching] = useState(false);
  const [viewPrefs, setViewPrefs] = useState<VaultViewPrefs>(() => loadVaultViewPrefs(typeof window !== "undefined" ? window.localStorage : null));
  /** The open model that Tools › Fit this model was picked for. */
  const [fitAsked, setFitAsked] = useState<{ id: string; printer?: string; partsOnly?: boolean } | null>(null);
  /** What to know about a file on its way into Add model. */
  const [addNote, setAddNote] = useState<string | null>(null);
  const [localPreview, setLocalPreview] = useState<GcodeSource | null>(null);
  // The page a downloaded model came from, kept as its source.
  const [fromPage, setFromPage] = useState<string | null>(null);
  useEffect(() => {
    const pick = () => {
      const d = takeSiteDownload();
      if (d?.ok) {
        setOpenId(null);
        setFromPage(d.page || null);
        setAddNote(d.note || null);
        setAdding([d.path]);
      }
    };
    pick();
    return onSiteDownload(pick);
  }, []);
  const desktop = !inHub && !inDemo;
  const [joined, setJoined] = useState(false);
  useEffect(() => {
    onJoinedComputer().then(setJoined).catch(() => {});
  }, []);
  const canMove = !wallLink && !bridgePrinter;
  const canTrash = !wallLink && !bridgePrinter;
  const canUndoTrash = (!inHub && !joined) || inDemo;
  const canSaveLayouts = !wallLink && !bridgePrinter && Boolean(ws.status?.library);
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmBulkTrash, setConfirmBulkTrash] = useState(false);
  const [bulkTrashing, setBulkTrashing] = useState(false);
  const [trashUndoToast, setTrashUndoToast] = useState<{ items: TrashItem[]; label: string; undoing?: boolean } | null>(null);
  const trashUndoTimerRef = useRef<number | null>(null);

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);
  const clearTrashUndoTimer = useCallback(() => {
    if (trashUndoTimerRef.current !== null) {
      window.clearTimeout(trashUndoTimerRef.current);
      trashUndoTimerRef.current = null;
    }
  }, []);
  useEffect(() => () => { clearUndoTimer(); clearTrashUndoTimer(); }, [clearUndoTimer, clearTrashUndoTimer]);

  const load = useCallback(async () => {
    try {
      const [s, l] = await Promise.all([api.vaultStore(), api.vaultList()]);
      setStore(s);
      setList(l.sort((a, b) => a.record.title.localeCompare(b.record.title)));
      setLoaded(true);
      setError(null);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  }, []);
  const modelFolderPicker = useModelFolderPicker({
    libraryId: ws.status?.library?.id,
    onSaved: (saved) => {
      setStore(saved);
      void load();
    },
  });
  useEffect(() => {
    load();
    // A slicer can keep a file in a model at any time: look again on coming back, and now and then.
    const t = window.setInterval(() => document.visibilityState === "visible" && load(), 15000);
    window.addEventListener("focus", load);
    window.addEventListener(VAULT_STORE_CHANGED_EVENT, load);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("focus", load);
      window.removeEventListener(VAULT_STORE_CHANGED_EVENT, load);
    };
  }, [load]);
  useEffect(() => {
    if (desktop && store?.ready) api.vaultFound().then(setFound).catch(() => setFound([]));
  }, [desktop, store?.ready, list.length]);

  // Drop a file or folder on the window to bring it in (desktop).
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let un: (() => void) | undefined;
    let gone = false;
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((e) => {
          if (e.payload.type === "drop" && e.payload.paths.length) {
            const dropped = dedupePaths(e.payload.paths);
            if (dropped.length) setAdding(dropped);
          }
        }),
      )
      .then((f) => (gone ? f() : (un = f)))
      .catch(() => {});
    return () => {
      gone = true;
      un?.();
    };
  }, []);

  const cats = store?.categories ?? [];
  const models = useMemo(() => list.map((r) => r.record), [list]);
  const tags = useMemo(() => [...new Set(list.flatMap((r) => r.record.tags ?? []))].filter((t) => t !== REVIEW_TAG).sort(), [list]);
  const toReview = useMemo(() => list.filter((r) => (r.record.tags ?? []).includes(REVIEW_TAG)).length, [list]);
  const treeNodes = useMemo(() => {
    const catName = (folder: string) => cats.find((c) => c.folder === folder)?.name ?? folder;
    const subName = (catFolder: string, subFolder: string) =>
      cats.find((c) => c.folder === catFolder)?.subs.find((s) => s.folder === subFolder)?.name ?? subFolder;
    return buildVaultTree(models, catName, subName);
  }, [models, cats]);
  const validBranchKeys = useMemo(() => collectBranchKeys(treeNodes), [treeNodes]);
  const expandedSet = useMemo(() => new Set(treeState.expanded), [treeState.expanded]);

  // Persist per-device tree and view state.
  useEffect(() => {
    try {
      window.localStorage.setItem(VAULT_TREE_STORAGE_KEY, serializeVaultTreeState(treeState));
    } catch {
      // Ignore storage errors (private mode / quota).
    }
  }, [treeState]);
  useEffect(() => {
    saveModelTreeOpen(modelTreeOpen, typeof window !== "undefined" ? window.localStorage : null);
  }, [modelTreeOpen]);
  useEffect(() => {
    saveVaultViewPrefs(viewPrefs, typeof window !== "undefined" ? window.localStorage : null);
  }, [viewPrefs]);
  useEffect(() => {
    saveVaultViewMode(viewMode, typeof window !== "undefined" ? window.localStorage : null);
  }, [viewMode]);
  useEffect(() => {
    saveVaultColumnPrefs(colPrefs, typeof window !== "undefined" ? window.localStorage : null);
  }, [colPrefs]);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(max-width: 599px)");
    const onChange = (e: MediaQueryListEvent) => {
      setIsPhone(e.matches);
      // Turned on its side, the panel sits beside the models again: no drawer.
      if (!e.matches) setMobileTreeOpen(false);
    };
    setIsPhone(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const readLayouts = useCallback(async () => {
    const { records } = await api.listRecords<VaultColumnSettings>("setting");
    const found = records.find((r) => r.record?.id === VAULT_COLUMNS_SETTING_ID) ?? null;
    setLayoutsRec(found);
    setColLayouts(normalizeVaultColumnLayouts(found?.record?.layouts));
  }, []);
  useEffect(() => {
    // Ignore if settings cannot be read.
    readLayouts().catch(() => {});
  }, [readLayouts]);

  const persistLayouts = useCallback(
    async (nextLayouts: VaultColumnLayout[]): Promise<boolean> => {
      if (!canSaveLayouts) return false;
      setLayoutBusy(true);
      setLayoutError(null);
      try {
        const rec: VaultColumnSettings = { id: VAULT_COLUMNS_SETTING_ID, layouts: nextLayouts };
        const saved = await api.saveRecord("setting", rec, layoutsRec?.path, layoutsRec?.version);
        setLayoutsRec(saved);
        setColLayouts(normalizeVaultColumnLayouts(saved.record?.layouts));
        return true;
      } catch (e) {
        setLayoutError(String(e).replace(/^Error: /, ""));
        // Another computer may have saved layouts since: show those, so a second try works.
        await readLayouts().catch(() => {});
        return false;
      } finally {
        setLayoutBusy(false);
      }
    },
    [canSaveLayouts, layoutsRec, readLayouts],
  );
  const handleSaveLayout = useCallback(
    async (name: string) => {
      const res = createLayout(colLayouts, name, colPrefs);
      if (!res) return false;
      if (!(await persistLayouts(res.layouts))) return false;
      setColPrefs((cur) => ({ ...cur, activeLayoutId: res.created.id }));
      return true;
    },
    [colLayouts, colPrefs, persistLayouts],
  );
  const handleRenameLayout = useCallback(
    async (id: string, name: string) => {
      await persistLayouts(renameLayout(colLayouts, id, name));
    },
    [colLayouts, persistLayouts],
  );
  const handleDeleteLayout = useCallback(
    async (id: string) => {
      const next = deleteLayout(colLayouts, id);
      if (!(await persistLayouts(next))) return;
      setColPrefs((cur) => (cur.activeLayoutId === id ? { ...cur, activeLayoutId: null } : cur));
    },
    [colLayouts, persistLayouts],
  );
  // Keep current Vault model in history state so Back from Print log returns directly here.
  useEffect(() => {
    if (wallLink || bridgePrinter || typeof window === "undefined") return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("page", "vault");
      if (openId) url.searchParams.set("model", openId);
      else url.searchParams.delete("model");
      window.history.replaceState({ page: "vault", focus: openId ?? undefined }, "", url.toString());
    } catch {
      /* ignore */
    }
  }, [openId]);

  // Silently drop any remembered branch or review shortcut that no longer exists.
  useEffect(() => {
    if (!loaded) return;
    const staleSelected = treeState.selected !== null && !validBranchKeys.has(treeState.selected);
    const staleReview = !treeState.selected && treeState.shortcut === "review" && toReview === 0;
    const nextExpanded = treeState.expanded.filter((k) => validBranchKeys.has(k));
    const expandedChanged = nextExpanded.length !== treeState.expanded.length;
    if (!staleSelected && !staleReview && !expandedChanged) return;
    setTreeState((prev) => ({
      ...prev,
      selected: staleSelected ? null : prev.selected,
      shortcut: staleReview ? "all" : prev.shortcut,
      expanded: expandedChanged ? nextExpanded : prev.expanded,
    }));
  }, [loaded, validBranchKeys, toReview, treeState.selected, treeState.shortcut, treeState.expanded]);

  const activeBranch = treeState.selected && validBranchKeys.has(treeState.selected) ? treeState.selected : null;
  const activeShortcut: VaultTreeShortcut = activeBranch
    ? "all"
    : treeState.shortcut === "review" && toReview === 0
      ? "all"
      : treeState.shortcut;
  const branchIds = useMemo(() => (activeBranch ? modelsUnder(treeNodes, activeBranch) : null), [treeNodes, activeBranch]);
  const addedIds = useMemo(() => recentlyAddedFor(models, viewPrefs.added), [models, viewPrefs.added]);
  const recentIds = activeShortcut === "recent" ? addedIds : null;
  const editedIds = useMemo(() => recentlyEditedIds(models, viewPrefs.edited), [models, viewPrefs.edited]);
  const breadcrumb = useMemo(() => (activeBranch ? treeTrail(treeNodes, activeBranch) : []), [treeNodes, activeBranch]);

  const toggleExpand = useCallback((key: string) => {
    setTreeState((prev) => {
      const has = prev.expanded.includes(key);
      return {
        ...prev,
        expanded: has ? prev.expanded.filter((k) => k !== key) : [...prev.expanded, key],
      };
    });
  }, []);
  const expandBranch = useCallback((key: string) => {
    setTreeState((prev) => (prev.expanded.includes(key) ? prev : { ...prev, expanded: [...prev.expanded, key] }));
  }, []);
  const selectBranch = useCallback((key: string) => {
    setTreeState((prev) => ({ ...prev, selected: key, shortcut: "all" }));
    setOpenId(null);
  }, []);
  const selectShortcut = useCallback((shortcut: VaultTreeShortcut) => {
    setTreeState((prev) => ({ ...prev, selected: null, shortcut }));
    setOpenId(null);
  }, []);
  const clearTreeFilter = useCallback(() => {
    setTreeState((prev) => ({ ...prev, selected: null, shortcut: "all" }));
  }, []);

  const vaultValues = useMemo<VaultDetailValues>(() => ({
    genres: distinctValues(list.map((r) => r.record.genre)),
    universes: distinctValues(list.map((r) => r.record.universe)),
    scales: distinctValues(list.map((r) => r.record.scale)),
    kinds: distinctValues(list.map((r) => r.record.kind)),
  }), [list]);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = list.filter(({ record: a }) => {
      if (branchIds && !branchIds.has(a.id)) return false;
      if (activeShortcut === "review" && !(a.tags ?? []).includes(REVIEW_TAG)) return false;
      if (recentIds && !recentIds.has(a.id)) return false;
      if (activeShortcut === "edited" && !editedIds.includes(a.id)) return false;
      if (cat && a.category !== cat) return false;
      if (tag && !(a.tags ?? []).includes(tag)) return false;
      if (genre && a.genre !== genre) return false;
      if (scale && a.scale !== scale) return false;
      if (kind && a.kind !== kind) return false;
      if (universe && a.universe !== universe) return false;
      const hay = [a.title, a.description, a.source.designer, a.category, a.subcategory, a.genre, a.universe, a.scale, a.kind, ...(a.tags ?? []), ...(a.parts ?? []).map((p) => p.name)].join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    if (activeShortcut === "recent") {
      return [...filtered].sort((a, b) => (b.record.created_at ?? "").localeCompare(a.record.created_at ?? ""));
    }
    if (activeShortcut === "edited") {
      const rank = new Map(editedIds.map((id, i) => [id, i]));
      return [...filtered].sort((a, b) => (rank.get(a.record.id) ?? 0) - (rank.get(b.record.id) ?? 0));
    }
    return filtered;
  }, [list, q, cat, tag, genre, scale, kind, universe, branchIds, activeShortcut, recentIds, editedIds]);
  const visibleCols = useMemo(() => getVisibleColumnsInOrder(colPrefs), [colPrefs]);
  const needsPrintStats = useMemo(
    () => viewMode === "list" && hasPrintBasedColumn(visibleCols.map((c) => c.key)),
    [viewMode, visibleCols],
  );
  const printStats = useMemo(() => {
    if (!needsPrintStats) return undefined;
    return computePrintStatsByModel(
      ws.prints.map((p) => p.record),
      list.map((r) => r.record),
    );
  }, [needsPrintStats, ws.prints, list]);
  const needsReadyPrinters = useMemo(
    () => viewMode === "list" && visibleCols.some((c) => c.key === "ready_to_print"),
    [viewMode, visibleCols],
  );
  const readyPrintersById = useMemo(() => {
    const map = new Map<string, string>();
    if (!needsReadyPrinters) return map;
    const comps = ws.companions.map((c) => c.record);
    for (const { record: a } of list) {
      const printers = readyPrintersOf(a, comps);
      if (printers.length > 0) map.set(a.id, printers.join(", "));
    }
    return map;
  }, [needsReadyPrinters, list, ws.companions]);
  const shownList = useMemo(
    () =>
      sortVaultList(shown, listSort, (a) => placeOf(a, cats), {
        printStats,
        readyPrinters: (a) => readyPrintersById.get(a.id) ?? "",
        tagLabel,
      }),
    [shown, listSort, cats, printStats, readyPrintersById],
  );
  const open = list.find((r) => r.record.id === openId);
  useBack(open ? closeModel : null);

  const onSaved = useCallback((r: StoredRecord<Artifact>) => {
    setList((l) => [...l.filter((x) => x.record.id !== r.record.id), r].sort((a, b) => a.record.title.localeCompare(b.record.title)));
  }, []);

  const executeMove = useCallback(
    async (model: Artifact, targetPath: string, fields: BranchFields) => {
      const prev = locationFieldsOf(model);
      setMoving(true);
      setMoveError(null);
      clearUndoTimer();
      setUndoToast(null);
      try {
        const updated = await api.vaultUpdate(model.id, fields);
        onSaved(updated);
        setPendingMove(null);
        setUndoToast({ modelId: model.id, title: model.title, targetPath, prev });
        undoTimerRef.current = window.setTimeout(() => {
          undoTimerRef.current = null;
          setUndoToast(null);
        }, 10000);
      } catch (e) {
        setMoveError(errText(e));
        setPendingMove(null);
      } finally {
        setMoving(false);
        load();
      }
    },
    [clearUndoTimer, load, onSaved],
  );

  const requestMoveToBranch = useCallback(
    (modelId: string, branchKey: string) => {
      if (!canMove) return;
      const model = models.find((m) => m.id === modelId);
      if (!model) return;
      const fields = fieldsForBranch(treeNodes, branchKey);
      if (!fields || sameLocation(model, fields)) return;
      const targetPath = branchPathLabel(treeNodes, branchKey);
      setMovePickerModelId(null);
      setMoveError(null);
      let skip = false;
      try {
        skip = window.localStorage.getItem(VAULT_MOVE_SKIP_CONFIRM_KEY) === "1";
      } catch {
        skip = false;
      }
      if (skip) {
        void executeMove(model, targetPath, fields);
      } else {
        setPendingMove({ model, branchKey, targetPath, fields });
      }
    },
    [canMove, executeMove, models, treeNodes],
  );

  const { dragging, dropTargetKey, dragProps } = useModelDrag({
    enabled: canMove,
    onDrop: requestMoveToBranch,
    onExpandBranch: expandBranch,
  });

  const confirmPendingMove = useCallback(
    (skipFuture: boolean) => {
      if (!pendingMove) return;
      if (skipFuture) {
        try {
          window.localStorage.setItem(VAULT_MOVE_SKIP_CONFIRM_KEY, "1");
        } catch {
          // Ignore storage errors (private mode / quota).
        }
      }
      void executeMove(pendingMove.model, pendingMove.targetPath, pendingMove.fields);
    },
    [executeMove, pendingMove],
  );

  const runUndo = useCallback(async () => {
    if (!undoToast || undoToast.undoing) return;
    clearUndoTimer();
    const snap = undoToast;
    setUndoToast({ ...snap, undoing: true });
    setMoveError(null);
    try {
      const updated = await api.vaultUpdate(snap.modelId, snap.prev);
      onSaved(updated);
      setUndoToast(null);
    } catch (e) {
      setUndoToast(null);
      setMoveError(errText(e));
    } finally {
      load();
    }
  }, [clearUndoTimer, load, onSaved, undoToast]);

  const manifestToTrashItem = (m: ModelTrashManifest): TrashItem => ({
    kind: "vault_model",
    id: m.id,
    title: m.artifact.title,
    from: m.from_folder,
    deleted_at: m.deleted_at,
    size: m.size,
    artifact_id: m.artifact.id,
    files_count: m.files_count,
    linked: m.linked,
  });

  const showTrashUndo = useCallback(
    (items: TrashItem[], label: string) => {
      clearTrashUndoTimer();
      setTrashUndoToast({ items, label });
      trashUndoTimerRef.current = window.setTimeout(() => {
        trashUndoTimerRef.current = null;
        setTrashUndoToast(null);
      }, 10000);
    },
    [clearTrashUndoTimer],
  );

  const runUndoTrash = useCallback(async () => {
    if (!trashUndoToast || trashUndoToast.undoing) return;
    clearTrashUndoTimer();
    const snap = trashUndoToast;
    setTrashUndoToast({ ...snap, undoing: true });
    setError(null);
    try {
      for (const it of snap.items) {
        await api.trashRestore(it);
      }
      setTrashUndoToast(null);
    } catch (e) {
      setTrashUndoToast(null);
      setError(errText(e));
    } finally {
      load();
    }
  }, [clearTrashUndoTimer, load, trashUndoToast]);

  const toggleSelectModel = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectedRecords = useMemo(
    () => list.filter((r) => selectedIds.has(r.record.id)),
    [list, selectedIds],
  );

  const runBulkTrash = useCallback(async () => {
    if (bulkTrashing || selectedRecords.length === 0) return;
    setBulkTrashing(true);
    setError(null);
    const trashed: TrashItem[] = [];
    const failed: string[] = [];
    for (const r of selectedRecords) {
      try {
        const m = await api.vaultModelTrash(r.record.id);
        trashed.push(manifestToTrashItem(m));
      } catch (e) {
        failed.push(`${r.record.title}: ${errText(e)}`);
      }
    }
    setBulkTrashing(false);
    setConfirmBulkTrash(false);
    setSelecting(false);
    setSelectedIds(new Set());
    if (trashed.length > 0) {
      const label =
        trashed.length === 1
          ? `Moved “${trashed[0].title}” to Trash`
          : `Moved ${trashed.length} models to Trash`;
      showTrashUndo(trashed, label);
    }
    if (failed.length > 0) {
      setError(failed.join(" · "));
    }
    load();
  }, [bulkTrashing, load, selectedRecords, showTrashUndo]);

  const movePickerModel = movePickerModelId ? models.find((m) => m.id === movePickerModelId) ?? null : null;

  const moveOverlays = (
    <>
      {movePickerModel && (
        <VaultMovePicker
          model={movePickerModel}
          nodes={treeNodes}
          onPick={(branchKey) => requestMoveToBranch(movePickerModel.id, branchKey)}
          onClose={() => setMovePickerModelId(null)}
        />
      )}
      {pendingMove && (
        <VaultMoveConfirm
          model={pendingMove.model}
          targetPath={pendingMove.targetPath}
          busy={moving}
          error={moveError}
          onConfirm={confirmPendingMove}
          onCancel={() => setPendingMove(null)}
        />
      )}
      {undoToast && (
        <div className="notice-toast vault-move-toast" role="status" aria-live="polite">
          <span className="vault-move-toast-msg">
            Moved “{undoToast.title}” to {undoToast.targetPath}
          </span>
          <span className="vault-move-toast-acts">
            <button type="button" className="btn small-btn" disabled={undoToast.undoing} onClick={runUndo}>
              {undoToast.undoing ? "Undoing…" : "Undo"}
            </button>
            <button
              type="button"
              className="vault-tree-crumb-clear"
              aria-label="Dismiss"
              onClick={() => {
                clearUndoTimer();
                setUndoToast(null);
              }}
            >
              ×
            </button>
          </span>
        </div>
      )}
      {trashUndoToast && (
        <div className="notice-toast vault-move-toast" role="status" aria-live="polite">
          <span className="vault-move-toast-msg">{trashUndoToast.label}</span>
          <span className="vault-move-toast-acts">
            {canUndoTrash && (
              <button type="button" className="btn small-btn" disabled={trashUndoToast.undoing} onClick={runUndoTrash}>
                {trashUndoToast.undoing ? "Undoing…" : "Undo"}
              </button>
            )}
            <button
              type="button"
              className="vault-tree-crumb-clear"
              aria-label="Dismiss"
              onClick={() => {
                clearTrashUndoTimer();
                setTrashUndoToast(null);
              }}
            >
              ×
            </button>
          </span>
        </div>
      )}
      {dragging && (
        <div
          className="vault-drag-chip"
          style={{ left: `${dragging.x + 14}px`, top: `${dragging.y + 14}px` }}
          aria-hidden="true"
        >
          {dragging.label}
        </div>
      )}
    </>
  );

  const isModelOpen = Boolean(openId);
  const setPanelOpen = (on: boolean) => (isModelOpen ? setModelTreeOpen(on) : setTreeState((prev) => ({ ...prev, open: on })));
  const showTab = (tab: VaultSideTab) => {
    setViewPrefs((p) => ({ ...p, tab }));
    if (!mobileTreeOpen) setPanelOpen(true);
  };
  const openFit = open ? fitStartOf(open.record) : null;
  const canFitOpen = Boolean(open && store && !inDemo && canMove && openFit && (!open.record.link || open.record.link.paths[store.device]));
  const fitFile = async () => {
    const path = await api.pick3mf();
    if (path) ws.go("presets", `fit:${path}`);
  };
  const startColumnResize = (e: React.PointerEvent<HTMLDivElement>, key: VaultColumnKey) => {
    if (isPhone) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const th = e.currentTarget.closest("th");
    const startWidth = th ? th.getBoundingClientRect().width : colPrefs.widths[key];
    let moved = false;
    document.body.classList.add("vault-col-resizing");
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (Math.abs(dx) > 2) moved = true;
      const nextW = clampColumnWidth(key, startWidth + dx);
      setColPrefs((cur) =>
        cur.widths[key] === nextW ? cur : { ...cur, widths: { ...cur.widths, [key]: nextW } },
      );
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("vault-col-resizing");
      if (moved) {
        justResizedRef.current = true;
        window.setTimeout(() => {
          justResizedRef.current = false;
        }, 0);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };
  const autoFitColumn = (key: VaultColumnKey) => {
    const table = listTableRef.current;
    if (!table) return;
    let max = 0;
    const header = table.querySelector<HTMLElement>(`th[data-col="${key}"] .vault-list-sort`);
    const cells = table.querySelectorAll<HTMLElement>(`td[data-col="${key}"]`);
    if (header) max = Math.max(max, header.scrollWidth);
    cells.forEach((cell) => {
      max = Math.max(max, cell.scrollWidth);
    });
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.font = "13px system-ui, -apple-system, sans-serif";
      let textMax = 0;
      cells.forEach((cell) => {
        const t = (cell.textContent ?? "").trim();
        if (t) textMax = Math.max(textMax, ctx.measureText(t).width);
      });
      if (header) {
        const ht = (header.textContent ?? "").trim();
        ctx.font = "600 13px system-ui, -apple-system, sans-serif";
        if (ht) textMax = Math.max(textMax, ctx.measureText(ht).width + 16);
      }
      if (textMax > 0) max = textMax;
    }
    const nextW = fitColumnWidth(key, max, 28);
    setColPrefs((cur) => ({ ...cur, widths: { ...cur.widths, [key]: nextW } }));
  };
  const handleResizeKey = (e: React.KeyboardEvent<HTMLDivElement>, key: VaultColumnKey) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.shiftKey ? 32 : 12;
    const delta = e.key === "ArrowRight" ? step : -step;
    setColPrefs((cur) => ({
      ...cur,
      widths: { ...cur.widths, [key]: clampColumnWidth(key, cur.widths[key] + delta) },
    }));
  };
  const colWidth = (key: VaultColumnKey) => (isPhone ? phoneColumnWidth(key, colPrefs.widths[key]) : colPrefs.widths[key]);
  const sortBtn = (key: VaultListSortKey, label: string, colClass: string, align?: "left" | "right") => {
    const active = listSort.key === key;
    return (
      <th
        key={key}
        data-col={key}
        className={`${colClass}${align === "right" ? " is-right" : ""}`}
        aria-sort={active ? (listSort.dir === "asc" ? "ascending" : "descending") : "none"}
        style={{ width: colWidth(key), minWidth: colWidth(key) }}
      >
        <button
          type="button"
          className={`vault-list-sort${active ? " active" : ""}`}
          onClick={() => {
            if (justResizedRef.current) return;
            setListSort((cur) => toggleVaultListSort(cur, key));
          }}
        >
          <span>{label}</span>
          {active && <span className="vault-list-sort-arrow" aria-hidden="true">{listSort.dir === "asc" ? "▲" : "▼"}</span>}
        </button>
        {!isPhone && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={`Resize ${label} column`}
            tabIndex={0}
            className="vault-col-resizer"
            onPointerDown={(e) => startColumnResize(e, key)}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              autoFitColumn(key);
            }}
            onKeyDown={(e) => handleResizeKey(e, key)}
          />
        )}
      </th>
    );
  };
  const renderVaultCell = (a: Artifact, key: VaultColumnKey) => {
    switch (key) {
      case "title":
        return (
          <>
            <span className="vault-list-title">{a.title}</span>
            {(a.tags ?? []).includes(REVIEW_TAG) && <span className="tag review vault-list-review">Review</span>}
          </>
        );
      case "category":
        return placeOf(a, cats);
      case "designer":
        return a.source?.designer || "";
      case "genre":
        return a.genre || "";
      case "scale":
        return a.scale || "";
      case "kind":
        return a.kind || "";
      case "parts": {
        const parts = partsCountOf(a);
        return parts > 0 ? parts : "";
      }
      case "added":
        return a.created_at ? showWhen(a.created_at) : "";
      case "ownership":
        return ownershipDisplay(a);
      case "universe":
        return a.universe || "";
      case "tags":
        return (a.tags ?? []).filter((t) => t !== REVIEW_TAG).map(tagLabel).join(", ");
      case "owner":
        return a.owner || "";
      case "updated":
        return a.updated_at ? showWhen(a.updated_at) : "";
      case "files": {
        const n = filesCountOf(a);
        return n > 0 ? n : "";
      }
      case "total_size":
        return formatBytesShort(totalSizeOf(a));
      case "revisions": {
        const n = revisionsCountOf(a);
        return n > 0 ? n : "";
      }
      case "times_printed": {
        const count = printStats?.get(a.id)?.count ?? 0;
        return count > 0 ? count : "";
      }
      case "last_printed": {
        const last = printStats?.get(a.id)?.lastAt;
        return last ? showWhen(last) : "";
      }
      case "ready_to_print":
        return readyPrintersById.get(a.id) ?? "";
      case "source_site":
        return sourceSiteOf(a.source?.url);
      case "store":
        return a.store || "";
    }
  };

  return (
    <>
      {!isModelOpen && (
        <div className="page-head">
          <h1>Vault</h1>
        <PageHelpLink slug="vault-and-models" />
          <button
            type="button"
            className="btn vault-tree-toggle-mob"
            aria-expanded={mobileTreeOpen}
            onClick={() => setMobileTreeOpen(true)}
          >
            Folders and tools
          </button>
          <div className="vault-view-toggle" role="group" aria-label="Vault view">
            <button
              type="button"
              className={`btn${viewMode === "grid" ? " active" : ""}`}
              aria-pressed={viewMode === "grid"}
              onClick={() => setViewMode("grid")}
            >
              Grid
            </button>
            <button
              type="button"
              className={`btn${viewMode === "list" ? " active" : ""}`}
              aria-pressed={viewMode === "list"}
              onClick={() => setViewMode("list")}
            >
              List
            </button>
          </div>
          <ThumbSizeSlider
            config={viewMode === "list" ? THUMB_SIZES.vaultList : THUMB_SIZES.vaultGrid}
            value={viewMode === "list" ? listThumbSize : gridThumbSize}
            onChange={viewMode === "list" ? setListThumbSize : setGridThumbSize}
            label="Thumbnail size"
          />
          <input className="search" type="search" placeholder="Search models, parts, tags" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the Vault" />
          {cats.length > 0 && (
            <select className="area-filter" aria-label="Category" value={cat} onChange={(e) => setCat(e.target.value)}>
              <option value="">All categories</option>
              {cats.map((c) => (
                <option key={c.folder} value={c.folder}>{c.name}</option>
              ))}
            </select>
          )}
          {canTrash && list.length > 0 && (
            <button
              type="button"
              className={`btn${selecting ? " active" : ""}`}
              aria-pressed={selecting}
              onClick={() => {
                setSelecting((v) => !v);
                setSelectedIds(new Set());
                setConfirmBulkTrash(false);
              }}
            >
              {selecting ? "Done" : "Select"}
            </button>
          )}
          {desktop && (
            <button className="btn primary" disabled={!ws.status?.library || !store?.ready} onClick={() => setAdding(true)}>
              + Add model
            </button>
          )}
        </div>
      )}
      {localPreview && <GcodeViewer source={localPreview} onClose={() => setLocalPreview(null)} />}
      <div className="vault-layout">
        <VaultTree
          nodes={treeNodes}
          totalCount={list.length}
          reviewCount={toReview}
          recentCount={addedIds.size}
          editedCount={editedIds.length}
          expanded={expandedSet}
          selected={activeBranch}
          activeModelId={openId}
          shortcut={activeShortcut}
          tab={viewPrefs.tab}
          onTab={showTab}
          onHide={() => setPanelOpen(false)}
          tools={
            <VaultTools
              prefs={viewPrefs}
              onPrefs={setViewPrefs}
              onPreview={(f) => {
                setMobileTreeOpen(false);
                setLocalPreview({ name: f.name, title: f.name.replace(/\.(gcode\.3mf|gcode|gco|3mf)$/i, ""), open: async () => fileSource(f) });
              }}
              onFitFile={desktop ? fitFile : undefined}
              fitModel={canFitOpen && open ? { title: open.record.title, go: () => { setMobileTreeOpen(false); setFitAsked({ id: open.record.id }); } } : undefined}
              onWatchers={vaultAccess({ inHub, inDemo, joined, wallLink: !!wallLink, bridgePrinter: !!bridgePrinter }).showWatchers ? () => { setMobileTreeOpen(false); setWatching(true); } : undefined}
              watchersOff={!ws.status?.library}
            />
          }
          desktopOpen={isModelOpen ? modelTreeOpen : treeState.open}
          mobileOpen={mobileTreeOpen}
          canMove={canMove}
          dropTargetKey={dropTargetKey}
          dragProps={canMove ? dragProps : undefined}
          onToggleExpand={toggleExpand}
          onSelectBranch={selectBranch}
          onSelectShortcut={selectShortcut}
          onOpenModel={(id) => {
            setModelTreeOpen(true);
            setOpenId(id);
          }}
          onMoveModel={(id) => setMovePickerModelId(id)}
          onCloseMobile={() => setMobileTreeOpen(false)}
        />
        {openId ? (
          open && store ? (
            <div className="vault-model-main">
              <ArtifactView
                key={open.record.id}
                rec={open}
                store={store}
                vaultValues={vaultValues}
                moveError={moveError}
                onClearMoveError={() => setMoveError(null)}
                onMoveTo={canMove ? () => setMovePickerModelId(open.record.id) : undefined}
                fitAsked={fitAsked?.id === open.record.id ? fitAsked : null}
                onFitTaken={() => setFitAsked(null)}
                mobileTreeOpen={mobileTreeOpen}
                onOpenMobileTree={() => setMobileTreeOpen(true)}
                onBack={() => setOpenId(null)}
                onSaved={onSaved}
                onRemoved={() => {
                  setOpenId(null);
                  load();
                }}
                onTrashed={(m) => {
                  setOpenId(null);
                  showTrashUndo([manifestToTrashItem(m)], `Moved “${m.artifact.title}” to Trash`);
                  load();
                }}
              />
            </div>
          ) : loaded && !open ? (
            <div className="vault-model-main">
              <div className="page-head">
                <button className="btn" onClick={() => setOpenId(null)}>‹ Vault</button>
                <h1>Model not found</h1>
              </div>
              <div className="grid-wrap vault-view">
                <div className="notice">
                  This model is no longer in the Vault.
                </div>
              </div>
            </div>
          ) : (
            <div className="vault-model-main">
              <div className="page-head">
                <button className="btn" onClick={() => setOpenId(null)}>‹ Vault</button>
                <h1>{list.find((r) => r.record.id === openId)?.record.title ?? "Loading model…"}</h1>
              </div>
              <div className="grid-wrap vault-view">
                <div className="vault-model-skeleton" role="status" aria-live="polite">
                  <div className="vault-skel-bar" style={{ width: "42%", height: 20 }} />
                  <div className="vault-skel-card" style={{ height: 220 }} />
                  <div className="vault-skel-card" style={{ height: 110 }} />
                </div>
              </div>
            </div>
          )
        ) : (
        <div className="grid-wrap vault-wrap vault-main">
          {error && <div className="notice error">{error}</div>}
          {desktop && <UnsentCopies titleOf={(id) => list.find((r) => r.record.id === id)?.record.title} onOpen={setOpenId} />}
          {moveError && (
            <div className="notice error vault-move-error">
              <span>{moveError}</span>
              <button type="button" className="btn small-btn" onClick={() => setMoveError(null)}>Dismiss</button>
            </div>
          )}
        {store && !store.ready && (
          <div className="notice vault-store-notice">
            <span>{store.problem}</span>
            {desktop && store.reason === "not_set_here" && (
              <button
                type="button"
                className="btn small-btn primary"
                disabled={modelFolderPicker.busy}
                onClick={() => void modelFolderPicker.pick()}
              >
                {modelFolderPicker.busy ? "Checking…" : "Choose folder…"}
              </button>
            )}
            {desktop && (
              <button type="button" className="linkish" onClick={() => ws.go("settings", "models")}>
                Open Hub Settings › Vault
              </button>
            )}
          </div>
        )}
        {modelFolderPicker.error && !modelFolderPicker.hasMismatch && (
          <div className="notice error">{modelFolderPicker.error}</div>
        )}
        {found.length > 0 && (
          <div className="notice">
            {found.length === 1 ? "1 model is" : `${found.length} models are`} in the model store but not in the Vault.{" "}
            <button
              className="linkish"
              onClick={async () => {
                try {
                  await api.vaultRestore(found.map((f) => f.folder));
                  await load();
                } catch (e) {
                  setError(String(e).replace(/^Error: /, ""));
                }
              }}
            >
              Add {found.length === 1 ? "it" : "them"} back
            </button>
          </div>
        )}
        {store?.ready && list.length === 0 && (
          <div className="hero">
            <div className="hero-title">Keep your models here</div>
            <div className="muted">
              Bring in a .3mf project, an STL, a whole folder or a .zip. Each model gets its own folder in the model store, with its pictures, parts and every revision, and you can browse it in {navigator.platform.startsWith("Win") ? "Explorer" : "Finder"} too.
            </div>
            {desktop && <button className="btn primary" onClick={() => setAdding(true)}>+ Add model</button>}
            {desktop && <div className="muted small">{joined ? "Or drop files on this window." : "Or drop files or folders on this window."}</div>}
          </div>
        )}
        {(vaultValues.genres.length > 0 || vaultValues.scales.length > 0 || vaultValues.kinds.length > 0 || vaultValues.universes.length > 0) && (
          <div className="vault-filters">
            {vaultValues.genres.length > 0 && (
              <select className="area-filter" aria-label="Genre" value={genre} onChange={(e) => setGenre(e.target.value)}>
                <option value="">All genres</option>
                {vaultValues.genres.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            )}
            {vaultValues.scales.length > 0 && (
              <select className="area-filter" aria-label="Scale" value={scale} onChange={(e) => setScale(e.target.value)}>
                <option value="">All scales</option>
                {vaultValues.scales.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            )}
            {vaultValues.kinds.length > 0 && (
              <select className="area-filter" aria-label="Type" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="">All types</option>
                {vaultValues.kinds.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            )}
            {vaultValues.universes.length > 0 && (
              <select className="area-filter" aria-label="Universe" value={universe} onChange={(e) => setUniverse(e.target.value)}>
                <option value="">All universes</option>
                {vaultValues.universes.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            )}
          </div>
        )}
        {(tags.length > 0 || toReview > 0) && (
          <div className="chips vault-tags" role="group" aria-label="Tags">
            {toReview > 0 && (
              <button className={`chip review ${tag === REVIEW_TAG ? "on" : ""}`} onClick={() => setTag(tag === REVIEW_TAG ? "" : REVIEW_TAG)} title="Models brought in by a watcher, or marked to check">
                Incoming review ({toReview})
              </button>
            )}
            {tags.map((t) => (
              <button key={t} className={`chip ${tag === t ? "on" : ""}`} onClick={() => setTag(tag === t ? "" : t)}>
                {t}
              </button>
            ))}
          </div>
        )}
        {(breadcrumb.length > 0 || activeShortcut !== "all") && (
          <div className="vault-tree-crumb" aria-label="Active folder filter">
            {breadcrumb.length > 0 ? (
              <span className="vault-tree-crumb-path">
                {breadcrumb.map((node, i) => (
                  <span key={node.key} className="vault-tree-crumb-seg">
                    {i > 0 && <span className="vault-tree-crumb-sep" aria-hidden="true">›</span>}
                    {i < breadcrumb.length - 1 ? (
                      <button type="button" className="linkish" onClick={() => selectBranch(node.key)}>
                        {node.label}
                      </button>
                    ) : (
                      <span className="vault-tree-crumb-cur">{node.label}</span>
                    )}
                  </span>
                ))}
              </span>
            ) : (
              <span className="vault-tree-crumb-cur">
                {activeShortcut === "review" ? "Incoming review" : activeShortcut === "edited" ? "Recently edited" : "Recently added"}
              </span>
            )}
            <button
              type="button"
              className="vault-tree-crumb-clear"
              onClick={clearTreeFilter}
              aria-label="Clear folder filter"
              title="Clear folder filter"
            >
              ×
            </button>
          </div>
        )}
        {list.length > 0 && shown.length === 0 && (
          <div className="muted small">
            Nothing matches. <button className="linkish" onClick={() => { setQ(""); setCat(""); setTag(""); setGenre(""); setScale(""); setKind(""); setUniverse(""); clearTreeFilter(); }}>Show all</button>
          </div>
        )}
        {selecting && (
          <div className="vault-select-bar">
            <b>{selectedIds.size} selected</b>
            <button
              type="button"
              className="btn small-btn"
              onClick={() => setSelectedIds(new Set(shown.map((r) => r.record.id)))}
            >
              Select all
            </button>
            <button
              type="button"
              className="btn small-btn"
              disabled={selectedIds.size === 0}
              onClick={() => { setSelectedIds(new Set()); setConfirmBulkTrash(false); }}
            >
              Clear
            </button>
            <span style={{ flex: 1 }} />
            <button
              type="button"
              className="btn danger small-btn"
              disabled={selectedIds.size === 0 || bulkTrashing}
              onClick={() => setConfirmBulkTrash(true)}
            >
              Move to Trash…
            </button>
          </div>
        )}
        {selecting && confirmBulkTrash && selectedRecords.length > 0 && (() => {
          const fileCount = selectedRecords.reduce((n, r) => n + r.record.files.length, 0);
          const totalBytes = selectedRecords.reduce((n, r) => n + r.record.files.reduce((s, f) => s + f.size, 0), 0);
          const anyLinked = selectedRecords.some((r) => Boolean(r.record.link || r.record.files.some((f) => f.linked && Object.keys(f.linked).length > 0)));
          return (
            <div className="notice error" role="alert">
              Move {selectedRecords.length === 1 ? `“${selectedRecords[0].record.title}”` : `${selectedRecords.length} models`} to Trash? ({fileCount} {fileCount === 1 ? "file" : "files"}, {size(totalBytes)}).{" "}
              {anyLinked && (selectedRecords.every((r) => Boolean(r.record.link)) ? "Your own files stay where they are. " : "For linked models, your own files stay where they are. ")}
              {(inHub || joined) && "It can be put back or deleted for good on the Hub's computer. "}
              <button type="button" className="btn danger small-btn" disabled={bulkTrashing} onClick={runBulkTrash}>
                {bulkTrashing ? "Moving…" : "Move to Trash"}
              </button>{" "}
              <button type="button" className="btn small-btn" disabled={bulkTrashing} onClick={() => setConfirmBulkTrash(false)}>
                Cancel
              </button>
            </div>
          );
        })()}
        {viewMode === "list" ? (
          shownList.length > 0 && (
            <div className="vault-list-wrap" style={{ "--vault-list-thumb": `${listThumbSize}px` } as React.CSSProperties}>
              <table ref={listTableRef} className={`vault-list${isPhone ? " is-phone" : ""}`}>
                <colgroup>
                  {selecting && <col style={{ width: 28 }} />}
                  <col className="vault-col-thumb" />
                  {visibleCols.map((col) => (
                    <col key={col.key} style={{ width: colWidth(col.key) }} />
                  ))}
                  <col className="vault-col-actions" />
                </colgroup>
                <thead>
                  <tr>
                    {selecting && <th aria-label="Select" />}
                    <th className="vault-col-thumb" aria-label="Thumbnail" />
                    {visibleCols.map((col) =>
                      sortBtn(col.key, col.label, `vault-col-${col.key}`, col.align),
                    )}
                    <th className="vault-col-actions" aria-label="Columns">
                      <VaultColumnsControl
                        prefs={colPrefs}
                        layouts={colLayouts}
                        canSaveLayouts={canSaveLayouts}
                        isPhone={isPhone}
                        layoutBusy={layoutBusy}
                        layoutError={layoutError}
                        onChangePrefs={setColPrefs}
                        onSaveLayout={handleSaveLayout}
                        onRenameLayout={handleRenameLayout}
                        onDeleteLayout={handleDeleteLayout}
                        onClearLayoutError={() => setLayoutError(null)}
                      />
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shownList.map(({ record: a }) => {
                    const isPicked = selecting && selectedIds.has(a.id);
                    return (
                      <tr
                        key={a.id}
                        className={`vault-list-row${isPicked ? " picked" : ""}`}
                        tabIndex={0}
                        onClick={() => (selecting ? toggleSelectModel(a.id) : setOpenId(a.id))}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            if (selecting) toggleSelectModel(a.id);
                            else setOpenId(a.id);
                          }
                        }}
                        {...(selecting ? {} : dragProps(a.id, a.title))}
                      >
                        {selecting && (
                          <td>
                            <input type="checkbox" checked={isPicked} readOnly tabIndex={-1} aria-hidden="true" />
                          </td>
                        )}
                        <td className="vault-col-thumb">
                          <VaultImage id={a.id} alt="" className="vault-list-thumb" stamp={a.updated_at} />
                        </td>
                        {visibleCols.map((col) => (
                          <td
                            key={col.key}
                            data-col={col.key}
                            className={`vault-col-${col.key}${col.align === "right" ? " is-right" : ""}`}
                            style={{ width: colWidth(col.key), maxWidth: colWidth(col.key) }}
                          >
                            {renderVaultCell(a, col.key)}
                          </td>
                        ))}
                        <td className="vault-col-actions" aria-hidden="true" />
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : (
          <div className="vault-grid" style={{ "--vault-grid-thumb": `${gridThumbSize}px` } as React.CSSProperties}>
            {shown.map(({ record: a }) => {
              const isPicked = selecting && selectedIds.has(a.id);
              return (
                <button
                  key={a.id}
                  className={`vault-card${isPicked ? " picked" : ""}`}
                  onClick={() => (selecting ? toggleSelectModel(a.id) : setOpenId(a.id))}
                  {...(selecting ? {} : dragProps(a.id, a.title))}
                >
                  {selecting && (
                    <input type="checkbox" className="vault-card-check" checked={isPicked} readOnly tabIndex={-1} aria-hidden="true" />
                  )}
                  <VaultImage id={a.id} alt="" className="vault-thumb" stamp={a.updated_at} />
                  <span className="vault-card-text">
                    <span className="vault-title">{a.title}</span>
                    <span className="small muted">{placeOf(a, cats)}</span>
                    <span className="chips">
                      {(a.tags ?? []).includes(REVIEW_TAG) && <span className="tag review">Incoming review</span>}
                      {kindTags(a).map((t) => (
                        <span key={t} className="tag">{t}</span>
                      ))}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        </div>
        )}
      </div>
      {moveOverlays}
      {modelFolderPicker.mismatchModal}
      {vaultAccess({ inHub, inDemo, joined, wallLink: !!wallLink, bridgePrinter: !!bridgePrinter }).showWatchers && watching && <WatchersSheet cats={cats} readOnly={vaultAccess({ inHub, inDemo, joined }).watchersReadOnly} onClose={() => setWatching(false)} onTook={load} />} 
      {adding && store && (
        <AddModel
          store={store}
          vaultValues={vaultValues}
          joined={joined}
          start={Array.isArray(adding) ? adding : null}
          startUrl={fromPage}
          note={addNote}
          onClose={() => {
            setAddNote(null);
            setAdding(null);
            setFromPage(null);
          }}
          onAdded={(r) => {
            setAddNote(null);
            setAdding(null);
            setFromPage(null);
            onSaved(r);
            setOpenId(r.record.id);
          }}
          onAddedAndFit={(r, printerId) => {
            setAddNote(null);
            setAdding(null);
            setFromPage(null);
            onSaved(r);
            setOpenId(r.record.id);
            setFitAsked({ id: r.record.id, printer: printerId, partsOnly: true });
          }}
          onAddedBatch={(records, close) => {
            for (const r of records) onSaved(r);
            if (close) {
              setAddNote(null);
              setAdding(null);
              setFromPage(null);
              if (records.length === 1) setOpenId(records[0].record.id);
            }
          }}
        />
      )}
    </>
  );
}

// ---- helpers ------------------------------------------------------------------------

function errText(e: unknown) {
  return String(e).replace(/^Error: /, "");
}

export function size(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${n} B`;
}

/** "Home and decor › Organization" from folder names. */
function placeOf(a: Artifact, cats: VaultCategory[]): string {
  const c = cats.find((x) => x.folder === a.category);
  const s = c?.subs.find((x) => x.folder === a.subcategory);
  return [c?.name ?? a.category, s?.name ?? a.subcategory].filter(Boolean).join(" › ");
}

/** Short facts for a card: kit size, plates, revisions, linked. */
function kindTags(a: Artifact): string[] {
  const out: string[] = [];
  const parts = a.parts?.length ?? 0;
  if (a.files.length === 0 && !a.link) out.push("Empty");
  if (parts > 1) out.push(`${parts} parts`);
  if (a.plates && a.plates > 1) out.push(`${a.plates} plates`);
  const revs = a.revisions?.length ?? 0;
  if (revs > 1) out.push(`${revs} revisions`);
  if (a.files.some((f) => f.role === "sliced")) out.push("Sliced");
  if (a.link || a.files.some((f) => f.linked && Object.keys(f.linked).length > 0)) out.push("Linked");
  return out;
}

/** The same folder names the store uses (spec §6f): lowercase, dashes. */
function slug(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\+/g, " plus ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
}

const pictures = new PictureShelf();

/**
 * A model picture, asked for when it comes near the screen. `small` is for
 * the row of tiny ones: the full pictures can be megabytes each. `first` is a
 * picture to show until this one is here.
 */
function VaultImage(props: { id: string; path?: string; alt: string; className?: string; stamp?: string; small?: boolean; first?: string }) {
  const { id, path, small } = props;
  const key = pictureKey(id, path, props.stamp, small);
  const [got, setGot] = useState<{ key: string; src: string | null } | null>(null);
  const el = useRef<HTMLElement | null>(null);
  useEffect(() => {
    let gone = false;
    const ask = async () => {
      // A Hub from before small pictures of pictures answers null.
      const s = small && path ? await api.vaultPartThumb(id, path).catch(() => null) : null;
      return s ?? api.vaultImage(id, path);
    };
    const load = () => pictures.get(key, ask).then((src) => !gone && setGot({ key, src })).catch(() => !gone && setGot({ key, src: pictures.peek(key) ?? null }));
    const node = el.current;
    let io: IntersectionObserver | undefined;
    if (!node || !("IntersectionObserver" in window)) void load();
    else {
      io = new IntersectionObserver((es) => {
        if (!es.some((e) => e.isIntersecting)) return;
        io?.disconnect();
        void load();
      }, { rootMargin: "300px" });
      io.observe(node);
    }
    return () => {
      gone = true;
      io?.disconnect();
    };
  }, [key, id, path, small]);
  const mine = got?.key === key ? got.src : pictures.peek(key);
  const src = mine === undefined && props.first ? pictures.peek(props.first) : mine;
  const ref = (n: HTMLElement | null) => {
    el.current = n;
  };
  if (!src) return <span ref={ref} className={`${props.className ?? ""} vault-noimg`} aria-hidden="true">{src === undefined ? "" : "▱"}</span>;
  return <img ref={ref} src={src} alt={props.alt} className={props.className} decoding="async" />;
}

export function CategoryPick(props: { cats: VaultCategory[]; category: string; sub: string; onChange: (category: string, sub: string) => void }) {
  const c = props.cats.find((x) => x.folder === props.category);
  return (
    <>
      <label className="field">
        <span>Category</span>
        <select value={props.category} onChange={(e) => props.onChange(e.target.value, "")}>
          {props.cats.map((x) => (
            <option key={x.folder} value={x.folder}>{x.name}</option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Subcategory</span>
        <select value={props.sub} onChange={(e) => props.onChange(props.category, e.target.value)} disabled={!c?.subs.length}>
          <option value="">{c?.subs.length ? "None" : "None for this category"}</option>
          {c?.subs.map((x) => (
            <option key={x.folder} value={x.folder}>{x.name}</option>
          ))}
        </select>
      </label>
    </>
  );
}

const tagList = (s: string) => s.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);

interface VaultDetailValues {
  genres: string[];
  universes: string[];
  scales: string[];
  kinds: string[];
}

function DetailsFields(props: {
  idPrefix: string;
  vaultValues: VaultDetailValues;
  genre: string;
  universe: string;
  scale: string;
  kind: string;
  onGenre: (v: string) => void;
  onUniverse: (v: string) => void;
  onScale: (v: string) => void;
  onKind: (v: string) => void;
}) {
  const genreOpts = useMemo(() => suggestValues(props.vaultValues.genres, GENRE_DEFAULTS), [props.vaultValues.genres]);
  const universeOpts = useMemo(() => distinctValues(props.vaultValues.universes), [props.vaultValues.universes]);
  const scaleOpts = useMemo(() => suggestValues(props.vaultValues.scales, SCALE_DEFAULTS), [props.vaultValues.scales]);
  const kindOpts = useMemo(() => suggestValues(props.vaultValues.kinds, KIND_DEFAULTS), [props.vaultValues.kinds]);
  return (
    <div className="field wide">
      <span>Details</span>
      <div className="vault-details-row">
        <label className="field">
          <span>Genre</span>
          <input list={`${props.idPrefix}-genre`} value={props.genre} onChange={(e) => props.onGenre(e.target.value)} placeholder="Sci-fi, Fantasy…" />
          <datalist id={`${props.idPrefix}-genre`}>{genreOpts.map((v) => <option key={v} value={v} />)}</datalist>
        </label>
        <label className="field">
          <span>Universe</span>
          <input list={`${props.idPrefix}-universe`} value={props.universe} onChange={(e) => props.onUniverse(e.target.value)} placeholder="Star Wars, D&D…" />
          <datalist id={`${props.idPrefix}-universe`}>{universeOpts.map((v) => <option key={v} value={v} />)}</datalist>
        </label>
        <label className="field">
          <span>Scale</span>
          <input list={`${props.idPrefix}-scale`} value={props.scale} onChange={(e) => props.onScale(e.target.value)} placeholder="28 mm, 1:48…" />
          <datalist id={`${props.idPrefix}-scale`}>{scaleOpts.map((v) => <option key={v} value={v} />)}</datalist>
        </label>
        <label className="field">
          <span>Type</span>
          <input list={`${props.idPrefix}-kind`} value={props.kind} onChange={(e) => props.onKind(e.target.value)} placeholder="Game piece, Kit…" />
          <datalist id={`${props.idPrefix}-kind`}>{kindOpts.map((v) => <option key={v} value={v} />)}</datalist>
        </label>
      </div>
    </div>
  );
}

// ---- bringing a model in --------------------------------------------------------------

function AddModel(props: { store: VaultStore; vaultValues: VaultDetailValues; joined?: boolean; start: string[] | null; startUrl?: string | null; note?: string | null; onClose: () => void; onAdded: (r: StoredRecord<Artifact>) => void; onAddedAndFit: (r: StoredRecord<Artifact>, printerId: string) => void; onAddedBatch: (records: StoredRecord<Artifact>[], close: boolean) => void }) {
  const ws = useWorkshop();
  const printers = ws.companions.map((c) => c.record);
  const [paths, setPaths] = useState<string[]>(() => (props.start ? dedupePaths(props.start) : []));
  const [path, setPath] = useState<string | null>(null);
  const [look, setLook] = useState<VaultInspect | null>(null);
  const [batch, setBatch] = useState<ReadyDrop[]>([]);
  const [skipped, setSkipped] = useState<SkippedDrop[]>([]);
  /** Starting from just a name, with no file. */
  const [blank, setBlank] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recent, setRecent] = useState<{ path: string; name: string; at: string }[]>([]);
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("other");
  const [sub, setSub] = useState("");
  const [genre, setGenre] = useState("");
  const [universe, setUniverse] = useState("");
  const [scale, setScale] = useState("");
  const [kind, setKind] = useState("");
  const [tags, setTags] = useState("");
  const [designer, setDesigner] = useState("");
  const [license, setLicense] = useState("");
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const canChooseLink = !props.joined && !inHub;
  // Copying is the default, every time.
  const [linkPicked, setLink] = useState(false);
  const link = canChooseLink && linkPicked;
  const [oneModelPref, setOneModelPref] = useState<boolean>(() => {
    try {
      return localStorage.getItem(ONE_MODEL_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [make3mf, setMake3mf] = useState(false);
  const [fitPrinterId, setFitPrinterId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(ONE_MODEL_PRINTER_KEY);
      if (saved && printers.some((p) => p.id === saved)) return saved;
    } catch {
      // ignore storage errors
    }
    return printers[0]?.id ?? "";
  });
  const [modelTitle, setModelTitle] = useState("");
  const [modelTitleEdited, setModelTitleEdited] = useState(false);
  const [createdModel, setCreatedModel] = useState<StoredRecord<Artifact> | null>(null);

  useEffect(() => {
    if (printers.length && !printers.some((p) => p.id === fitPrinterId)) {
      setFitPrinterId(printers[0].id);
    }
  }, [printers, fitPrinterId]);
  useEffect(() => {
    api.vaultRecentProjects().then(setRecent).catch(() => setRecent([]));
  }, []);
  useEffect(() => {
    if (props.start && props.start.length) setPaths(dedupePaths(props.start));
  }, [props.start]);
  useEffect(() => {
    if (!paths.length) return;
    let gone = false;
    setError(null);
    setLook(null);
    setPath(null);
    setBatch([]);
    setSkipped([]);
    setBlank(false);
    setCreatedModel(null);
    setMake3mf(false);
    setModelTitle("");
    setModelTitleEdited(false);
    void (async () => {
      const ready: ReadyDrop[] = [];
      const bad: SkippedDrop[] = [];
      for (let i = 0; i < paths.length; i += 1) {
        if (gone) return;
        const p = paths[i];
        setBusy(paths.length === 1 ? "Looking at it…" : `Looking at ${i + 1} of ${paths.length}…`);
        try {
          const l = await api.vaultInspect(p);
          ready.push({ path: p, name: basenameOf(p), look: l, title: l.title });
        } catch (e) {
          bad.push({ path: p, name: basenameOf(p), reason: errText(e) });
        }
      }
      if (gone) return;
      setBusy(null);
      setSkipped(bad);
      if (ready.length === 0) {
        setError(bad.length === 1 ? `${bad[0].name}: ${bad[0].reason}` : formatSkippedDrops(bad));
        return;
      }
      if (ready.length === 1) {
        const only = ready[0];
        setPath(only.path);
        setLook(only.look);
        setTitle(only.look.title);
        setDesigner(only.look.designer ?? "");
        setLicense(only.look.license ?? "");
        setUrl(only.look.url || props.startUrl || "");
        setDescription(only.look.description ?? "");
        return;
      }
      setBatch(ready);
      setModelTitle(suggestCombinedModelName(ready));
      setModelTitleEdited(false);
      setDesigner("");
      setLicense("");
      setUrl("");
      setDescription("");
    })();
    return () => {
      gone = true;
    };
  }, [paths]);

  const pick = async (folder: boolean) => {
    const p = await api.pickModel(folder);
    if (p) setPaths([p]);
  };
  const pickMany = async () => {
    const picked = await api.pickModels();
    if (picked.length) setPaths(dedupePaths(picked));
  };
  const resetPick = () => {
    setPaths([]);
    setPath(null);
    setLook(null);
    setBatch([]);
    setSkipped([]);
    setCreatedModel(null);
    setMake3mf(false);
    setError(null);
  };
  const closeModal = () => {
    if (createdModel) {
      props.onAdded(createdModel);
      return;
    }
    props.onClose();
  };
  const toggleOneModel = (next: boolean) => {
    setOneModelPref(next);
    if (!next) setMake3mf(false);
    try {
      localStorage.setItem(ONE_MODEL_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // ignore storage errors
    }
  };
  const chooseFitPrinter = (nextId: string) => {
    setFitPrinterId(nextId);
    try {
      localStorage.setItem(ONE_MODEL_PRINTER_KEY, nextId);
    } catch {
      // ignore storage errors
    }
  };
  const combineCheck = canCombineAsOneModel(batch);
  const oneModel = Boolean(createdModel) || (batch.length > 1 && combineCheck.ok && oneModelPref);
  const make3mfCheck = createdModel
    ? canMake3mfFromBatch([...batch, ...(createdModel.record.parts ?? []).map((p) => ({ path: p.path, name: basenameOf(p.path), title: p.name, look: batch[0]?.look }))])
    : canMake3mfFromBatch(batch);
  const effectiveMake3mf = oneModel && printers.length > 0 && make3mfCheck.ok && make3mf;
  const where = ["personal", category, sub, slug(title) || "model"].filter(Boolean).join("/");
  const create = async () => {
    if (busy || !title.trim()) return;
    setBusy("Making its folder…");
    setError(null);
    try {
      props.onAdded(await api.vaultNew({ title: title.trim(), category, subcategory: sub || null, tags: [], description, link: false }));
    } catch (e) {
      setError(errText(e));
      setBusy(null);
    }
  };
  const add = async () => {
    if (!path || !look) return;
    const effectiveLink = canChooseLink && Boolean(look.can_link) && link;
    setBusy(effectiveLink ? "Linking…" : "Copying into the model store…");
    setError(null);
    try {
      const r = await api.vaultAdd(path, { title: title.trim(), category, subcategory: sub || null, tags: tagList(tags), designer, license, genre: genre.trim() || null, universe: universe.trim() || null, scale: scale.trim() || null, kind: kind.trim() || null, url, description, link: effectiveLink });
      props.onAdded(r);
    } catch (e) {
      setError(errText(e));
      setBusy(null);
    }
  };
  const addBatch = async () => {
    if (!batch.length) return;
    setError(null);
    if (oneModel) {
      try {
        const result = await executeOneModelAdd(
          batch,
          createdModel,
          {
            title: modelTitle.trim() || suggestCombinedModelName(batch),
            category,
            subcategory: sub || null,
            tags: tagList(tags),
            designer: designer.trim() || null,
            license: license.trim() || null,
            genre: genre.trim() || null,
            universe: universe.trim() || null,
            scale: scale.trim() || null,
            kind: kind.trim() || null,
            url: url.trim() || null,
            description: description.trim() || null,
            link: canChooseLink && link,
          },
          {
            vaultNew: (p) => api.vaultNew(p),
            vaultAddFiles: (id, ps, k, g, l) => api.vaultAddFiles(id, ps, k, g, l),
            vaultUpdate: (id, changes) => api.vaultUpdate(id, changes),
            onProgress: (msg) => setBusy(msg),
            onModelUpdated: (m) => {
              setCreatedModel(m);
              props.onAddedBatch([m], false);
            },
            formatError: errText,
          },
        );
        setBusy(null);
        if (!result.failed.length && result.model) {
          if (effectiveMake3mf && fitPrinterId) {
            props.onAddedAndFit(result.model, fitPrinterId);
          } else {
            props.onAdded(result.model);
          }
          return;
        }
        setBatch(result.remaining);
        setError(formatSkippedDrops(result.failed));
      } catch (e) {
        setBusy(null);
        setError(errText(e));
      }
      return;
    }
    const added: StoredRecord<Artifact>[] = [];
    const failed: SkippedDrop[] = [];
    const remaining: ReadyDrop[] = [];
    for (let i = 0; i < batch.length; i += 1) {
      const item = batch[i];
      setBusy(`Adding ${i + 1} of ${batch.length}…`);
      try {
        const r = await api.vaultAdd(item.path, {
          title: item.title.trim() || item.look.title,
          category,
          subcategory: sub || null,
          tags: tagList(tags),
          designer: designer.trim() || item.look.designer || "",
          license: license.trim() || item.look.license || "",
          genre: genre.trim() || null,
          universe: universe.trim() || null,
          scale: scale.trim() || null,
          kind: kind.trim() || null,
          url: item.look.url || "",
          description: description.trim() || item.look.description || "",
          link: canChooseLink && Boolean(item.look.can_link) && link,
        });
        added.push(r);
      } catch (e) {
        failed.push({ path: item.path, name: item.name, reason: errText(e) });
        remaining.push(item);
      }
    }
    setBusy(null);
    if (!failed.length) {
      props.onAddedBatch(added, true);
      return;
    }
    if (added.length) props.onAddedBatch(added, false);
    setBatch(remaining);
    setError(formatSkippedDrops(failed));
  };
  const hasSelection = Boolean(look || batch.length > 0);

  return (
    <div className="overlay center" onClick={busy ? undefined : closeModal}>
      <div className="modal vault-add" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>{blank ? "New empty model" : createdModel ? `Add the rest to ${createdModel.record.title}` : batch.length > 0 ? batchHeading(batch.length, oneModel) : "Add a model to the Vault"}</h2>
        {props.note && <div className="notice">{props.note}</div>}
        {!hasSelection && !blank && (
          <>
            <p className="muted">
              {props.joined
                ? "A .3mf project, an STL, STEP or OBJ, or a .zip. You can pick several files at once; the originals stay where they are."
                : "A .3mf project, an STL, STEP or OBJ, a whole folder (a kit with many parts, pictures and guides) or a .zip. The original stays where it is."}
            </p>
            <div className="vault-pick">
              {props.joined ? (
                <button className="btn primary" disabled={!!busy} onClick={pickMany}>Choose files…</button>
              ) : (
                <>
                  <button className="btn primary" disabled={!!busy} onClick={() => pick(false)}>Choose a file…</button>
                  <button className="btn" disabled={!!busy} onClick={() => pick(true)}>Choose a folder…</button>
                </>
              )}
              <button className="btn" disabled={!!busy} onClick={() => { setError(null); setBlank(true); }}>New empty model…</button>
            </div>
            <p className="muted small">
              {props.joined
                ? "Or drop files on the SpoolBook window. No files yet? A new empty model needs only a name, and you add to it later."
                : "Or drop files or folders on the SpoolBook window. No files yet? A new empty model needs only a name, and you add to it later."}
            </p>
            {recent.length > 0 && (
              <details className="vault-recent">
                <summary>Projects SpoolBook made for your slicers ({recent.length})</summary>
                <p className="muted small">SpoolBook keeps only its newest 20. Bring in the ones worth keeping.</p>
                {recent.map((r) => (
                  <button key={r.path} className="vault-recent-row" onClick={() => setPaths([r.path])}>
                    <b>{r.name}</b> <span className="muted small">{showWhen(r.at)}</span>
                  </button>
                ))}
              </details>
            )}
          </>
        )}
        {busy && <div className="muted">{busy}</div>}
        {skipped.length > 0 && hasSelection && <div className="notice error">{formatSkippedDrops(skipped)}</div>}
        {error && <div className="notice error">{error}</div>}
        {blank && (
          <div className="form-grid">
            <label className="field wide">
              <span>Name</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && create()} autoFocus />
            </label>
            <CategoryPick cats={props.store.categories} category={category} sub={sub} onChange={(c, s) => { setCategory(c); setSub(s); }} />
            <label className="field wide">
              <span>Notes</span>
              <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
            <div className="field wide"><span className="from">Makes the folder {props.store.path.replace(/\/$/, "")}/{where}/</span></div>
          </div>
        )}
        {batch.length > 0 && (
          <div className="form-grid">
            {(batch.length > 1 || createdModel) && (
              <div className="field wide vault-drop-options">
                <label className="check vault-drop-check">
                  <input
                    type="checkbox"
                    checked={oneModel}
                    disabled={!!busy || !combineCheck.ok || !!createdModel}
                    onChange={(e) => toggleOneModel(e.target.checked)}
                  />
                  <span>Put them all in one model</span>
                </label>
                {!combineCheck.ok && !createdModel && combineCheck.reason && (
                  <span className="small muted">{combineCheck.reason}</span>
                )}
                {oneModel && printers.length > 0 && (
                  <div className="vault-drop-printer">
                    <label className="check vault-drop-check">
                      <input
                        type="checkbox"
                        checked={effectiveMake3mf}
                        disabled={!!busy || !make3mfCheck.ok}
                        onChange={(e) => setMake3mf(e.target.checked)}
                      />
                      <span>Then make a .3mf for a printer</span>
                    </label>
                    {effectiveMake3mf && (
                      <select
                        aria-label="Printer for new .3mf"
                        value={fitPrinterId}
                        disabled={!!busy}
                        onChange={(e) => chooseFitPrinter(e.target.value)}
                      >
                        {printers.map((pr) => (
                          <option key={pr.id} value={pr.id}>{pr.nickname}</option>
                        ))}
                      </select>
                    )}
                    {!make3mfCheck.ok && make3mfCheck.reason && (
                      <span className="small muted">{make3mfCheck.reason}</span>
                    )}
                  </div>
                )}
              </div>
            )}
            {oneModel && (
              <label className="field wide">
                <span>Name</span>
                <input
                  value={modelTitle}
                  disabled={!!busy || !!createdModel}
                  onChange={(e) => { setModelTitle(e.target.value); setModelTitleEdited(true); }}
                  autoFocus
                />
              </label>
            )}
            <div className="field wide">
              <span>{oneModel ? `Parts to add (${batch.length})` : `Models to add (${batch.length})`}</span>
              <div className="vault-batch-list">
                {batch.map((item, idx) => (
                  <div key={item.path} className="vault-batch-row">
                    <input
                      value={item.title}
                      aria-label={oneModel ? `Part name for ${item.name}` : `Name for ${item.name}`}
                      disabled={!!busy}
                      onChange={(e) => setBatch((cur) => cur.map((x, i) => (i === idx ? { ...x, title: e.target.value } : x)))}
                    />
                    <span className="small muted vault-batch-meta">{item.name} · {size(item.look.total)}</span>
                    <button
                      type="button"
                      className="btn small-btn"
                      disabled={!!busy}
                      aria-label={`Remove ${item.name}`}
                      onClick={() => {
                        const next = batch.filter((_, i) => i !== idx);
                        if (createdModel) {
                          if (!next.length) {
                            props.onAdded(createdModel);
                            return;
                          }
                          setBatch(next);
                          return;
                        }
                        if (next.length === 1) {
                          const only = next[0];
                          setBatch([]);
                          setPath(only.path);
                          setLook(only.look);
                          setTitle(oneModel && modelTitleEdited && modelTitle.trim() ? modelTitle.trim() : only.title);
                          setDesigner(only.look.designer ?? "");
                          setLicense(only.look.license ?? "");
                          setUrl(only.look.url || "");
                          setDescription(only.look.description ?? "");
                        } else {
                          setBatch(next);
                          if (!modelTitleEdited) setModelTitle(suggestCombinedModelName(next));
                        }
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            </div>
            {/* The model has these already once it's made. */}
            {!createdModel && <>
            {canChooseLink && batch.some((b) => b.look.can_link || isLinkablePartFileName(b.name)) && (
              <div className="field wide">
                <span>Keep the files</span>
                <div className="seg">
                  <button type="button" className={!link ? "on" : ""} disabled={!!busy} onClick={() => setLink(false)}>Copy into the model store</button>
                  <button type="button" className={link ? "on" : ""} disabled={!!busy} onClick={() => setLink(true)}>Leave them where they are</button>
                </div>
                <span className="from">
                  {link
                    ? LINK_WARNING
                    : "Copied into source/ inside each model's folder in the model store."}
                </span>
                {link && batch.some((b) => (b.look.can_link || isLinkablePartFileName(b.name)) && isTempOrClearedFolder(b.path)) && (
                  <span className="from">Some of these files are in Downloads, Desktop or a temporary folder that gets cleaned out. Consider moving them or copying them into the model store instead.</span>
                )}
                {link && batch.some((b) => !b.look.can_link && !isLinkablePartFileName(b.name)) && (
                  <span className="from">.3mf projects, .zip archives and pictures are always copied into the model store.</span>
                )}
              </div>
            )}
            <CategoryPick cats={props.store.categories} category={category} sub={sub} onChange={(c, s) => { setCategory(c); setSub(s); }} />
            <DetailsFields idPrefix="vault-add-batch" vaultValues={props.vaultValues} genre={genre} universe={universe} scale={scale} kind={kind} onGenre={setGenre} onUniverse={setUniverse} onScale={setScale} onKind={setKind} />
            <label className="field wide">
              <span>Tags (commas between)</span>
              <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="gift, multicolor, tested" />
            </label>
            <label className="field">
              <span>{oneModel ? "Designer" : "Designer (optional, overrides file)"}</span>
              <input value={designer} onChange={(e) => setDesigner(e.target.value)} />
            </label>
            <LicensePicker value={license} onChange={setLicense} />
            </>}
          </div>
        )}
        {look && (
          <div className="vault-add-body">
            <div className="vault-add-pic">
              {look.cover ? <img src={look.cover} alt="" /> : <span className="vault-noimg">▱</span>}
              <div className="small muted">
                {look.name}
                <br />
                {[look.models === 1 ? "1 model file" : `${look.models} model files`, look.images ? `${look.images} picture${look.images === 1 ? "" : "s"}` : "", look.docs ? `${look.docs} document${look.docs === 1 ? "" : "s"}` : "", look.plates && look.plates > 1 ? `${look.plates} plates` : "", size(look.total)].filter(Boolean).join(" · ")}
              </div>
            </div>
            <div className="form-grid">
              <label className="field wide">
                <span>Name</span>
                <input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
              </label>
              <CategoryPick cats={props.store.categories} category={category} sub={sub} onChange={(c, s) => { setCategory(c); setSub(s); }} />
              <DetailsFields idPrefix="vault-add" vaultValues={props.vaultValues} genre={genre} universe={universe} scale={scale} kind={kind} onGenre={setGenre} onUniverse={setUniverse} onScale={setScale} onKind={setKind} />
              <label className="field wide">
                <span>Tags (commas between)</span>
                <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="gift, multicolor, tested" />
              </label>
              <label className="field">
                <span>Designer</span>
                <input value={designer} onChange={(e) => setDesigner(e.target.value)} />
              </label>
              <LicensePicker value={license} onChange={setLicense} />
              <label className="field wide">
                <span>Where it came from (a link)</span>
                <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" />
              </label>
              <label className="field wide">
                <span>Notes</span>
                <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
              </label>
              {canChooseLink && look.can_link && (
                <div className="field wide">
                  <span>Keep the files</span>
                  <div className="seg">
                    <button type="button" className={!link ? "on" : ""} disabled={!!busy} onClick={() => setLink(false)}>Copy into the model store</button>
                    <button type="button" className={link ? "on" : ""} disabled={!!busy} onClick={() => setLink(true)}>Leave them where they are</button>
                  </div>
                  <span className="from">
                    {link
                      ? (look.kind === "folder"
                          ? `Linked: SpoolBook lists the folder where it is and puts a LOCATION.txt with a shortcut in the model store. ${LINK_WARNING}`
                          : LINK_WARNING)
                      : `Copied as it is into source/, in ${props.store.path.replace(/\/$/, "")}/${where}/`}
                  </span>
                  {link && look.kind !== "folder" && path && isTempOrClearedFolder(path) && (
                    <span className="from">This file is in Downloads, Desktop or a temporary folder that gets cleaned out. Consider moving it or copying it into the model store instead.</span>
                  )}
                </div>
              )}
              {(!canChooseLink || !look.can_link) && (
                <div className="field wide">
                  <span className="from">
                    {!look.can_link ? ".3mf projects and .zip archives are always copied into the model store. " : ""}
                    Goes to {props.store.path.replace(/\/$/, "")}/{where}/
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
        <div className="modal-foot">
          {hasSelection && !createdModel && <button className="btn" disabled={!!busy} onClick={resetPick}>Pick another</button>}
          {blank && <button className="btn" disabled={!!busy} onClick={() => { setBlank(false); setError(null); }}>Back</button>}
          <button className="btn" disabled={!!busy} onClick={closeModal}>{createdModel ? "Open model" : "Cancel"}</button>
          {blank && <button className="btn primary" disabled={!!busy || !title.trim()} onClick={create}>Create</button>}
          {look && <button className="btn primary" disabled={!!busy || !title.trim()} onClick={add}>{canChooseLink && look.can_link && link ? "Link it" : "Add to the Vault"}</button>}
          {batch.length > 0 && (
            <button
              className="btn primary"
              disabled={!!busy || batch.some((b) => !b.title.trim()) || (oneModel && !modelTitle.trim())}
              onClick={addBatch}
            >
              {batchAddLabel(batch.length, oneModel, Boolean(createdModel))}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---- one model ------------------------------------------------------------------------

const ROLE_ORDER = ["base", "variant", "revision"];

function ArtifactView(props: {
  rec: StoredRecord<Artifact>;
  store: VaultStore;
  vaultValues: VaultDetailValues;
  moveError?: string | null;
  onClearMoveError?: () => void;
  onMoveTo?: () => void;
  /** Fit to a printer was picked under Tools, or requested right after adding parts. */
  fitAsked?: { printer?: string; partsOnly?: boolean } | null;
  onFitTaken?: () => void;
  mobileTreeOpen?: boolean;
  onOpenMobileTree?: () => void;
  onBack: () => void;
  onSaved: (r: StoredRecord<Artifact>) => void;
  onRemoved: () => void;
  onTrashed?: (m: ModelTrashManifest) => void;
}) {
  const a = props.rec.record;
  const ws = useWorkshop();
  useLoreContext({
    kind: "artifact",
    id: a.id,
    label: a.title,
    artifactFiles: [
      a.source?.original_name,
      ...(a.files ?? []).map((f) => f.path),
      ...(a.revisions ?? []).map((r) => r.file),
    ].filter((x): x is string => Boolean(x)),
  });
  const desktop = !inHub && !inDemo;
  const [pic, setPic] = useState<string | undefined>(a.cover);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [revising, setRevising] = useState(false);
  const [slicers, setSlicers] = useState<SlicerInfo[]>([]);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmTrash, setConfirmTrash] = useState(false);
  const [trashing, setTrashing] = useState(false);
  const linkedFiles = a.files.filter((f) => f.linked && Object.keys(f.linked).length > 0);
  const hasPerFileLinks = linkedFiles.length > 0;
  const [locateConfirm, setLocateConfirm] = useState<{ path: string; target: string; expectedSha: string; actualSha: string; actualSize: number } | null>(null);
  const [copyingIn, setCopyingIn] = useState<string | null>(null);
  const locateLinkedFile = async (relPath: string) => {
    setError(null);
    const name = relPath.split("/").pop() ?? relPath;
    const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
    const picked = await api.pickPartFile(`Where is ${name} now?`, ext);
    if (!picked) return;
    try {
      const res = await api.vaultFileLocate(a.id, relPath, picked, false);
      if (res.status === "ok" && res.record) {
        props.onSaved(res.record);
        setNote("Found it.");
      } else if (res.status === "hash_mismatch") {
        setLocateConfirm({
          path: relPath,
          target: picked,
          expectedSha: res.expected_sha256 ?? "",
          actualSha: res.actual_sha256 ?? "",
          actualSize: res.actual_size ?? 0,
        });
      }
    } catch (e) {
      setError(errText(e));
    }
  };
  const confirmLocateMismatch = async () => {
    if (!locateConfirm) return;
    setError(null);
    try {
      const res = await api.vaultFileLocate(a.id, locateConfirm.path, locateConfirm.target, true);
      if (res.status === "ok" && res.record) {
        props.onSaved(res.record);
        setNote("Updated the linked file.");
      }
      setLocateConfirm(null);
    } catch (e) {
      setError(errText(e));
    }
  };
  const copyIn = async (opts: { path?: string; all?: boolean }, key: string) => {
    setCopyingIn(key);
    setError(null);
    try {
      const r = await api.vaultCopyIn(a.id, opts);
      props.onSaved(r);
      setNote(opts.path ? "Copied into the model store. Your original file stays where it is." : "Copied into the model store. Your original files stay where they are.");
    } catch (e) {
      setError(errText(e));
    } finally {
      setCopyingIn(null);
    }
  };
  const [workCount, setWorkCount] = useState<number | null>(null);
  const [viewing, setViewing] = useState<{ path: string; work?: boolean; title: string } | null>(null);
  const [previewing, setPreviewing] = useState<GcodeSource | null>(null);
  const preview = (path: string, work: boolean) => setPreviewing({ name: path.split("/").pop() ?? path, title: a.title, open: () => api.vaultSlicedSource(a.id, path, work) });
  const [editParts, setEditParts] = useState<VaultPart[] | null>(null);
  const [fitting, setFitting] = useState<{ parts?: string[]; from?: string; printer?: string; thenSlice?: boolean } | null>(null);
  const [printing, setPrinting] = useState<{ path: string; work: boolean } | null>(null);
  const [editingFile, setEditingFile] = useState<string | null>(null);
  const [workStamp, setWorkStamp] = useState(0);
  const [justSlicedFile, setJustSlicedFile] = useState<string | null>(null);
  const [linkedPrintIds, setLinkedPrintIds] = useState<Set<string>>(() => new Set());
  const artifactStems = useMemo(() => collectArtifactStems(a), [a]);
  const printHistoryCount = useMemo(
    () => ws.prints.filter((p) => printMatchesArtifact(p.record, a, linkedPrintIds, artifactStems)).length,
    [ws.prints, a, linkedPrintIds, artifactStems],
  );
  // Slicing here: the dialog, and the slice the page follows (it keeps going when the dialog closes).
  // A problem is said at the top of the page, which may be scrolled away from the button that caused it.
  const sayRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (error) sayRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  // Connected to a Hub: the model's folder is on another computer, and a slicer gets a copy from there.
  const [joined, setJoined] = useState(false);
  useEffect(() => {
    onJoinedComputer().then(setJoined).catch(() => {});
  }, []);
  const [opening, setOpening] = useState<string | null>(null);
  const openInSlicer = (path: string, slicer: SlicerInfo) => {
    if (opening) return;
    setOpening(path);
    run(async () => {
      if (joined) setNote(`Getting ${path} from the Hub…`);
      try {
        await api.vaultOpen(a.id, "slicer", path, slicer.id);
      } catch (e) {
        setNote(null);
        throw e;
      }
      setWorkStamp(Date.now());
    }, joined
      ? `Opened a copy of ${path} in ${slicer.name}. Save there as usual: the copy shows up under Working copies, where you can keep it as a new revision on the Hub.`
      : `Opened a working copy of ${path} in ${slicer.name}. Save there as usual: it shows up under Working copies, and ${path} stays as it is.`).finally(() => setOpening(null));
  };
  const [slicing, setSlicing] = useState<{ path: string; work: boolean } | null>(null);
  const [sheetFor, setSheetFor] = useState<string | null>(null);
  const [sliceJob, setSliceJob] = useState<string | null>(null);
  const [slice, setSlice] = useState<SliceStatus | null>(null);
  useEffect(() => {
    api.vaultSliceCurrent().then((c) => { if (c && c.artifact === props.rec.record.id) { setSliceJob(c.job); setSlice(c); } }).catch(() => {});
  }, [props.rec.record.id]);
  useEffect(() => {
    if (!sliceJob) return;
    let gone = false;
    const tick = async () => {
      try {
        const s = await api.vaultSliceStatus(sliceJob);
        if (gone) return;
        setSlice(s);
        if (s.state === "running") {
          timer = window.setTimeout(tick, 1000);
          return;
        }
        setSliceJob(null);
        if (s.state === "done") {
          setJustSlicedFile(s.source);
          setWorkStamp(Date.now());
          api.vaultRefresh(props.rec.record.id).then(props.onSaved).catch(() => {});
        }
      } catch (e) {
        if (!gone) setError(String(e).replace(/^\w*Error: /, ""));
        setSliceJob(null);
      }
    };
    let timer = window.setTimeout(tick, 600);
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [sliceJob]);
  const closeSlice = () => {
    // A clean finish, closed: say so on the page.
    if (slice?.state === "done" && !slice.warnings.length) setNote(`Sliced ${slice.source.split("/").pop()} in ${Math.floor(slice.seconds / 60)}:${String(slice.seconds % 60).padStart(2, "0")}. It's under Ready to print.`);
    if (slice && slice.state !== "running") setSlice(null);
    setSlicing(null);
  };
  const [addingFiles, setAddingFiles] = useState<"part" | "doc" | "image" | null>(null);
  const [slicer, setSlicerState] = useState<string>(() => {
    try {
      return localStorage.getItem("spoolbook.vault.slicer") ?? "";
    } catch {
      return "";
    }
  });
  const setSlicer = (id: string) => {
    setSlicerState(id);
    try {
      localStorage.setItem("spoolbook.vault.slicer", id);
    } catch {
      /* private window */
    }
  };
  useEffect(() => {
    if (desktop) api.slicerList().then((l) => setSlicers(l.filter((s) => s.path && !s.missing && s.family === "orca"))).catch(() => {});
  }, [desktop]);
  const useSlicer = slicers.find((s) => s.id === slicer) ?? slicers.find((s) => s.id === "orcaslicer") ?? slicers[0];

  const here = !a.link || !!a.link.paths[props.store.device];
  // Originals can move at any time: look once when the model opens, so a
  // missing one says so and offers Locate….
  const checkLinks = hasPerFileLinks && desktop && !joined;
  const onSavedRef = useRef(props.onSaved);
  onSavedRef.current = props.onSaved;
  useEffect(() => {
    if (!checkLinks) return;
    let gone = false;
    api.vaultRefresh(a.id).then((r) => { if (!gone) onSavedRef.current(r); }).catch(() => {});
    return () => { gone = true; };
  }, [a.id, checkLinks]);
  const { fitAsked, onFitTaken } = props;
  useEffect(() => {
    if (!fitAsked) return;
    onFitTaken?.();
    if (fitAsked.partsOnly) {
      const parts = (a.parts ?? []).filter((p) => /\.(stl|obj|step|stp)$/i.test(p.path)).map((p) => p.path);
      if (parts.length) setFitting({ parts, printer: fitAsked.printer });
      return;
    }
    const start = fitStartOf(a);
    if (start) setFitting(start);
  }, [fitAsked]); // eslint-disable-line react-hooks/exhaustive-deps
  const images = a.files.filter((f) => f.role === "image");
  const projects = a.files.filter((f) => ROLE_ORDER.includes(f.role)).sort((x, y) => ROLE_ORDER.indexOf(x.role) - ROLE_ORDER.indexOf(y.role) || x.path.localeCompare(y.path));
  const docs = a.files.filter((f) => f.role === "doc");
  const revOf = (file: string) => a.revisions?.find((r) => r.file === file);
  const cats = props.store.categories;

  const run = async (f: () => Promise<unknown>, done?: string) => {
    setError(null);
    setNote(null);
    try {
      await f();
      if (done) setNote(done);
    } catch (e) {
      setError(errText(e));
    }
  };
  const save = (f: () => Promise<StoredRecord<Artifact>>, done?: string) =>
    run(async () => {
      props.onSaved(await f());
    }, done);
  const [making, setMaking] = useState<"plate" | "orient" | null>(null);
  const [rebuildingStep, setRebuildingStep] = useState<string | null>(null);
  const makeProject = async (orient: boolean) => {
    setMaking(orient ? "orient" : "plate");
    setError(null);
    setNote(null);
    try {
      const r = await api.vaultMakeProject(a.id, orient);
      props.onSaved(r.record);
      setNote([`Made ${r.record.record.revisions?.slice(-1)[0]?.file ?? "the project"}.`, ...r.notes].join(" "));
    } catch (e) {
      setError(errText(e));
    } finally {
      setMaking(null);
    }
  };
  const rebuildStep = async (p: VaultPart) => {
    setRebuildingStep(p.path);
    setError(null);
    setNote(null);
    try {
      await api.vaultStepRebuild(a.id, p.path);
      setNote(`Rebuilt mesh for ${p.name}.`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setRebuildingStep(null);
    }
  };

  return (
    <>
      <div className="page-head">
        <button className="btn" onClick={props.onBack}>‹ Vault</button>
        {props.onOpenMobileTree && (
          <button
            type="button"
            className="btn vault-tree-toggle-mob"
            aria-expanded={Boolean(props.mobileTreeOpen)}
            onClick={props.onOpenMobileTree}
          >
            Folders and tools
          </button>
        )}
        <h1>{a.title}</h1>
        <span className="muted small">{placeOf(a, cats)}</span>
        <span style={{ flex: 1 }} />
        <button
          type="button"
          className="btn"
          onClick={() => ws.go("prints", `model:${a.id}`)}
          title="View prints of this model in the Print log"
        >
          Print history ({printHistoryCount})
        </button>
        {props.onMoveTo && <button className="btn" onClick={props.onMoveTo}>Move to…</button>}
        {desktop && here && !joined && <button className="btn" onClick={() => run(() => api.vaultOpen(a.id, "reveal"))}>Show folder</button>}
        {desktop && <button className="btn" onClick={() => setEditing(true)}>Edit details</button>}
        {!desktop && <button className="btn" onClick={() => setEditing(true)}>Edit</button>}
      </div>
      <div className="grid-wrap vault-view">
        <div ref={sayRef} style={{ scrollMarginTop: 90 }} />
        {error && <div className="notice error" role="alert">{error}</div>}
        {props.moveError && (
          <div className="notice error vault-move-error">
            <span>{props.moveError}</span>
            {props.onClearMoveError && <button type="button" className="btn small-btn" onClick={props.onClearMoveError}>Dismiss</button>}
          </div>
        )}
        {note && <div className="notice">{note}</div>}
        {slice && !slicing && (
          <div className={`notice vault-slicing ${slice.state === "failed" ? "error" : ""}`}>
            {slice.state === "running" ? <>{slice.stage && slice.stage !== "Slicing" ? slice.stage : "Slicing"} {slice.source.split("/").pop()} with {slice.slicer}…{slice.percent != null ? ` ${Math.round(slice.percent)}%` : ""} {Math.floor(slice.seconds / 60)}:{String(slice.seconds % 60).padStart(2, "0")}</> : slice.state === "done" ? <>Sliced {slice.source.split("/").pop()}: it's under Ready to print{slice.warnings.length ? `, with ${slice.warnings.length} warning${slice.warnings.length === 1 ? "" : "s"}` : ""}.</> : slice.state === "failed" ? <>Slicing {slice.source.split("/").pop()} failed: {slice.error}</> : <>Slicing stopped.</>}
            <button className="btn small-btn" onClick={() => setSlicing({ path: slice.source, work: false })}>{slice.state === "running" ? "Show" : "Details"}</button>
            {slice.state !== "running" && <button className="btn small-btn" onClick={() => setSlice(null)}>Dismiss</button>}
          </div>
        )}
        {a.tags.includes(REVIEW_TAG) && (
          <div className="notice vault-review">
            <div style={{ flex: 1 }}>
              <b>Incoming review.</b>{" "}
              {a.incoming ? (a.incoming.watcher === "phone" ? <>Downloaded on {a.incoming.watcher_name || "a phone"} as <code>{a.incoming.file}</code>, {showWhen(a.incoming.at)}. Check its name, category and details.</> : <>Brought in by the {a.incoming.watcher_name || "watcher"} watcher from <code>{a.incoming.file}</code>, {showWhen(a.incoming.at)}. Check its name, category and details.</>) : "Marked to check."}
              {(a.incoming?.notes ?? []).length > 0 && (
                <ul className="small">
                  {(a.incoming?.notes ?? []).map((n) => <li key={n}>{n}</li>)}
                </ul>
              )}
            </div>
            <button className="btn small-btn" onClick={() => setEditing(true)}>Edit details</button>
            <button className="btn small-btn primary" onClick={() => save(() => api.vaultUpdate(a.id, { tags: a.tags.filter((t) => t !== REVIEW_TAG) }), "Marked reviewed.")}>Mark reviewed</button>
          </div>
        )}
        {!here && (
          <div className="notice">
            This model is linked to a folder on another computer{a.link ? ` (${Object.values(a.link.paths)[0]})` : ""}.{" "}
            {desktop && !joined && (
              <button className="linkish" onClick={async () => { const p = await api.pickAnyFolder(`Where is ${a.title} on this computer?`); if (p) save(() => api.vaultLocate(a.id, p), "Found it."); }}>
                Locate it on this computer
              </button>
            )}
          </div>
        )}
        {a.link && here && desktop && !joined && (
          <div className="notice">
            This model is linked to a folder on this computer ({a.link.paths[props.store.device]}).{" "}
            <button className="btn small-btn" disabled={!!copyingIn} onClick={() => void copyIn({ all: true }, "folder")}>
              {copyingIn === "folder" ? "Copying…" : "Copy into the store"}
            </button>
          </div>
        )}
        {!a.link && hasPerFileLinks && desktop && !joined && (
          <div className="notice">
            {linkedFiles.length === 1 ? "1 part file is linked outside the model store." : `${linkedFiles.length} part files are linked outside the model store.`}{" "}
            <button className="btn small-btn" disabled={!!copyingIn} onClick={() => void copyIn({ all: true }, "all")}>
              {copyingIn === "all" ? "Copying…" : linkedFiles.length === 1 ? "Copy into the store" : "Copy all linked files into the store"}
            </button>
          </div>
        )}
        {a.files.length === 0 && !a.link && (
          <div className="notice vault-empty">
            <div>
              <b>This model is empty.</b>{" "}
              {desktop
                ? joined ? "Add a .3mf project, parts or pictures here." : "Add a .3mf project, parts or pictures here. Or put files in its folder yourself, then choose Check files."
                : "Add files to it in SpoolBook on a computer."}
            </div>
            {desktop && (
              <div className="vault-pick">
                <button className="btn small-btn primary" onClick={() => setRevising(true)}>+ Add a project…</button>
                <button className="btn small-btn" onClick={() => setAddingFiles("part")}>+ Add parts…</button>
                <button className="btn small-btn" onClick={() => setAddingFiles("image")}>+ Add pictures…</button>
                {!joined && <button className="btn small-btn" onClick={() => run(() => api.vaultOpen(a.id, "reveal"))}>Show folder</button>}
                {!joined && <button className="btn small-btn" onClick={() => save(() => api.vaultRefresh(a.id), "The file list is up to date.")}>Check files</button>}
              </div>
            )}
          </div>
        )}
        <div className="vault-top">
          <div className="vault-gallery">
            <VaultImage id={a.id} path={pic ?? undefined} alt={a.title} className="vault-hero" stamp={a.updated_at} first={pictureKey(a.id, undefined, a.updated_at)} />
            {images.length > 1 && (
              <div className="vault-strip">
                {images.slice(0, 24).map((f) => (
                  <button key={f.path} className={pic === f.path ? "on" : ""} onClick={() => setPic(f.path)} title={f.path}>
                    <VaultImage id={a.id} path={f.path} alt="" stamp={f.sha256} small />
                  </button>
                ))}
              </div>
            )}
            {desktop && pic && pic !== a.cover && <button className="btn small-btn" onClick={() => save(() => api.vaultUpdate(a.id, { cover: pic }), "That picture is the cover now.")}>Use as the cover</button>}
          </div>
          <div className="card vault-facts">
            <h3>About</h3>
            {a.description ? <VaultDescription modelId={a.id} text={readableText(a.description)} /> : <p className="muted small">No notes yet.</p>}
            <dl>
              {a.genre && (<><dt>Genre</dt><dd>{a.genre}</dd></>)}
              {a.universe && (<><dt>Universe</dt><dd>{a.universe}</dd></>)}
              {a.scale && (<><dt>Scale</dt><dd>{a.scale}</dd></>)}
              {a.kind && (<><dt>Type</dt><dd>{a.kind}</dd></>)}
              {a.source.designer && (<><dt>Designer</dt><dd>{a.source.designer}</dd></>)}
              {a.source.license && (<><dt>License</dt><dd>{matchLicense(a.source.license)?.label ?? a.source.license}{matchLicense(a.source.license) && <span className="muted small"> · {matchLicense(a.source.license)!.note}</span>}</dd></>)}
              {a.source.url && (<><dt>From</dt><dd>{inDemo ? <span>{a.source.url.replace(/^https?:\/\//, "").slice(0, 48)}</span> : <a href={a.source.url} target="_blank" rel="noreferrer">{a.source.url.replace(/^https?:\/\//, "").slice(0, 48)}</a>}</dd></>)}
              {a.source.kind === "new" ? (<><dt>Started</dt><dd>As an empty model <span className="muted small">({showWhen(a.created_at)})</span></dd></>) : (<><dt>Came in as</dt>
              <dd>{a.source.original_name} <span className="muted small">({{ "3mf": "a project", model: "a model file", folder: "a folder", zip: "a zip" }[a.source.kind] ?? a.source.kind}, {showWhen(a.created_at)})</span></dd></>)}
              <dt>Folder</dt>
              <dd className="vault-path">{a.link ? `Linked · ${a.folder}` : a.folder}</dd>
              {a.plates ? (<><dt>Plates</dt><dd>{a.plates}</dd></>) : null}
              {a.objects?.length ? (<><dt>Objects</dt><dd>{a.objects.slice(0, 12).join(", ")}{a.objects.length > 12 ? "…" : ""}</dd></>) : null}
            </dl>
            {a.tags.length > 0 && (
              <div className="chips">
                {a.tags.map((t) => <span key={t} className={`tag ${t === REVIEW_TAG ? "review" : ""}`}>{tagLabel(t)}</span>)}
              </div>
            )}
          </div>
        </div>

        <PrintPicturesSection
          a={a}
          onLinkedPrints={setLinkedPrintIds}
          onSaved={(r, msg) => {
            props.onSaved(r);
            if (r.record.cover) setPic(r.record.cover);
            if (msg) setNote(msg);
          }}
          onError={setError}
        />

        <ReadyToPrint
          a={a}
          canPrint={here}
          stamp={workStamp}
          justSliced={justSlicedFile}
          onPrint={(path, work) => setPrinting({ path, work })}
          onPreview={here ? preview : undefined}
          onEdit={here ? setEditingFile : undefined}
          onFit={desktop && here ? (printer) => {
            setFitting({ ...(fitStartOf(a) ?? { parts: [] }), printer });
          } : undefined}
        />

        {(projects.length > 0 || (desktop && !a.link)) && (
          <div className="card">
            <h3>Projects and revisions</h3>
            {desktop && here && slicers.length > 1 && projects.length > 0 && (
              <label className="vault-open-with small">
                Open with{" "}
                <select className="area-filter" value={useSlicer?.id ?? ""} onChange={(e) => setSlicer(e.target.value)}>
                  {slicers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
            )}
            {projects.length === 0 && <p className="muted small">No .3mf project yet. Add one as the first revision once you've set the model up in a slicer.</p>}
            {projects.length > 0 && (
              <table className="vault-table">
                <tbody>
                  {projects.map((f) => {
                    const r = revOf(f.path);
                    return (
                      <tr key={f.path}>
                        <td>
                          <div className="vault-project">
                            {here && viewable(f.path) && <View3dButton name={f.label || f.path} onClick={() => setViewing({ path: f.path, title: a.title })} />}
                            <div className="vault-project-text"><button className="linkish vault-name" onClick={() => setSheetFor(f.path)} title="Details, plates and tools"><b>{f.favorite ? "★ " : ""}{f.label || f.path}</b></button>{f.label && <span className="muted small"> {f.path}</span>}{f.status && <span className={`tag vault-fstatus fs-${f.status}`}>{fileStatusLabel(f.status)}</span>}<div className="muted small">{f.role === "base" ? "Newest on main" : f.role === "variant" ? `Newest on ${r?.branch ?? "its branch"}` : "Kept revision"}{r?.notes ? ` · ${r.notes}` : ""}</div></div>
                          </div>
                        </td>
                        <td className="muted small vault-meta">{r ? `${r.id} · ${showWhen(r.created_at)}` : ""}</td>
                        <td className="muted small vault-meta">{size(f.size)}</td>
                        <td className="vault-actions">
                          {desktop && here && useSlicer && (
                            <button className="btn small-btn" disabled={!!opening} onClick={() => openInSlicer(f.path, useSlicer)}>{opening === f.path ? "Opening…" : `Open in ${useSlicer.name}`}</button>
                          )}
                          {desktop && here && !a.link && (
                            <button className="btn small-btn" onClick={() => setEditingFile(f.path)}>Rename…</button>
                          )}
                          <button className="btn small-btn" onClick={() => setSheetFor(f.path)}>Details…</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {desktop && !a.link && <button className="btn small-btn" onClick={() => setRevising(true)}>+ Add a revision…</button>}
          </div>
        )}

        {desktop && here && (
          <WorkCopies
            a={a}
            slicer={useSlicer}
            joined={joined}
            stamp={workStamp}
            onSaved={(r, msg) => { props.onSaved(r); setNote(msg); }}
            onPrint={(path, work) => setPrinting({ path, work })}
            onSlice={a.link ? undefined : (file) => { setSlice(sliceJob ? slice : null); setSlicing({ path: file, work: true }); }}
            onView={(file) => setViewing({ path: file, work: true, title: a.title })}
            onError={setError}
          />
        )}

        {here && !a.link && (a.parts ?? []).some((p) => /\.(stl|obj|step|stp)$/i.test(p.path)) && (
          <div className="card vault-make">
            <h3>Make a .3mf project</h3>
            <p className="muted small">
              {(a.revisions?.length ?? 0) === 0 ? "This model has no .3mf project yet. Make one from its parts, so it can be opened, fitted to a printer and sliced." : "Make a new revision on main from the parts."}{" "}
              The part files stay in source/ as they are.{!desktop && " The Hub does the work; you can leave this page."}
            </p>
            <div className="vault-make-btns">
              <button className="btn small-btn" disabled={!!making} onClick={() => makeProject(false)} title="Each part keeps the orientation from its file and is arranged across as many 256 mm plates as needed">{making === "plate" ? "Making…" : "On a plate, as they are"}</button>
              <button className="btn small-btn" disabled={!!making} onClick={() => makeProject(true)} title="OrcaSlicer turns each part to the side that needs the least support, then spreads them out">{making === "orient" ? "Orienting…" : "Auto-orient with OrcaSlicer"}</button>
              {(a.parts ?? []).some((p) => /\.(stl|obj|step|stp)$/i.test(p.path)) && (
                <button className="btn small-btn primary" disabled={!!making} onClick={() => setFitting({ parts: (a.parts ?? []).filter((p) => /\.(stl|obj|step|stp)$/i.test(p.path)).map((p) => p.path) })} title="Pick a printer and which loaded filament prints each part, then the process; the project is set up for that printer">
                  For a printer, pick filaments…
                </button>
              )}
            </div>
          </div>
        )}
        {(a.parts?.length ?? 0) > 0 && (
          <PartsBrowser
            a={a}
            canOpen={here}
            canEdit={true}
            device={props.store.device}
            canManageLinks={desktop && !joined}
            onLocateFile={locateLinkedFile}
            onCopyInFile={(p) => void copyIn({ path: p }, p)}
            onView={(p) => here && setViewing({ path: p.path, title: p.name })}
            onShow={(p) => desktop && here && !joined && run(() => api.vaultOpen(a.id, "reveal", p.path))}
            onEdit={setEditParts}
            onProject={(ps) => setFitting({ parts: ps.map((p) => p.path) })}
            onAdd={desktop && !a.link ? () => setAddingFiles("part") : undefined}
            onRebuildStep={here ? rebuildStep : undefined}
            rebuildingStep={rebuildingStep}
          />
        )}
        {(a.parts?.length ?? 0) === 0 && desktop && !a.link && (
          <div className="card">
            <h3>Parts</h3>
            <p className="muted small">No separate part files. Add STLs or other model files here, in groups, to build a kit.</p>
            <button className="btn small-btn" onClick={() => setAddingFiles("part")}>+ Add parts…</button>
          </div>
        )}

        {(docs.length > 0 || (desktop && !a.link)) && (
          <div className="card">
            <h3>Guides and documents</h3>
            {docs.length === 0 && <p className="muted small">Instructions, assembly guides, a license or notes that belong with the model.</p>}
            {docs.map((f) => (
              <div key={f.path} className="vault-doc">
                <span>{f.label || f.path.split("/").pop()}{f.notes ? <span className="muted small"> · {f.notes}</span> : null}</span>
                <span className="muted small">{size(f.size)}</span>
                {desktop && here && !joined && <button className="btn small-btn" onClick={() => run(() => api.vaultOpen(a.id, "open", f.path))}>Open</button>}
                {here && <button className="btn small-btn" onClick={() => setEditingFile(f.path)}>Edit…</button>}
              </div>
            ))}
            {desktop && !a.link && (
              <div className="vault-actions" style={{ justifyContent: "flex-start", marginTop: 8 }}>
                <button className="btn small-btn" onClick={() => setAddingFiles("doc")}>+ Add documents…</button>
                <button className="btn small-btn" onClick={() => setAddingFiles("image")}>+ Add pictures…</button>
              </div>
            )}
          </div>
        )}

        <RecordNotesSection kind="artifact" id={a.id} label={a.title} />

        <details className="card vault-files">
          <summary><h3>All files ({a.files.length}, {size(a.files.reduce((n, f) => n + f.size, 0))})</h3></summary>
          <table className="vault-table">
            <tbody>
              {a.files.map((f) => {
                const linkedPath = f.linked ? (f.linked[props.store.device] ?? Object.values(f.linked)[0]) : undefined;
                return (
                <tr key={f.path}>
                  <td className="vault-path">
                    {f.path}
                    {f.label ? <span className="muted"> · {f.label}</span> : null}
                    {linkedPath && <span className="tag" title={linkedPath}>Linked</span>}
                    {f.missing && <span className="tag vault-stale">Not found</span>}
                  </td>
                  <td className="muted small">{f.role}</td>
                  <td className="muted small vault-meta">{size(f.size)}</td>
                  <td className="vault-actions">
                    {f.missing && desktop && !joined && (
                      <button className="btn small-btn" onClick={() => void locateLinkedFile(f.path)}>Locate…</button>
                    )}
                    {linkedPath && !f.missing && desktop && !joined && (
                      <button className="btn small-btn" disabled={!!copyingIn} onClick={() => void copyIn({ path: f.path }, f.path)}>
                        {copyingIn === f.path ? "Copying…" : "Copy into the store"}
                      </button>
                    )}
                    {here && <button className="btn small-btn" onClick={() => setEditingFile(f.path)}>Edit…</button>}
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
          <RecentlyDeleted a={a} stamp={a.updated_at ?? ""} onRestored={(r) => { props.onSaved(r); setNote("Restored."); }} onError={setError} />
          {desktop && here && !joined && <button className="btn small-btn" onClick={() => save(() => api.vaultRefresh(a.id), "The file list is up to date.")}>Check files</button>}
        </details>

        {(!wallLink && !bridgePrinter || vaultAccess({ inHub, inDemo, joined }).canRemove) && (() => {
          const canTrashModel = !wallLink && !bridgePrinter;
          const canRemoveModel = vaultAccess({ inHub, inDemo, joined }).canRemove;
          const totalBytes = a.files.reduce((n, f) => n + f.size, 0);
          return (
            <div className="vault-danger">
              {confirmTrash ? (
                <div className="notice error" role="alert">
                  Move “{a.title}” to Trash? ({a.files.length} {a.files.length === 1 ? "file" : "files"}, {size(totalBytes)}
                  {workCount && workCount > 0 ? `, ${workCount} unsaved working ${workCount === 1 ? "copy" : "copies"}` : ""}).{" "}
                  {(a.link || hasPerFileLinks) && "Your own files stay where they are. "}
                  {(inHub || joined) && "It can be put back or deleted for good on the Hub's computer. "}
                  <button
                    type="button"
                    className="btn danger small-btn"
                    disabled={trashing}
                    onClick={() =>
                      run(async () => {
                        setTrashing(true);
                        try {
                          const m = await api.vaultModelTrash(a.id);
                          props.onTrashed?.(m);
                        } finally {
                          setTrashing(false);
                        }
                      })
                    }
                  >
                    {trashing ? "Moving…" : "Move to Trash"}
                  </button>{" "}
                  <button type="button" className="btn small-btn" disabled={trashing} onClick={() => setConfirmTrash(false)}>Cancel</button>
                </div>
              ) : confirmRemove ? (
                <div className="notice">
                  Stop listing it. Its files stay in the model store.{" "}
                  <button className="btn danger small-btn" onClick={() => run(async () => { await api.vaultRemove(a.id); props.onRemoved(); })}>Remove</button>{" "}
                  <button className="btn small-btn" onClick={() => setConfirmRemove(false)}>Keep it</button>
                </div>
              ) : (
                <>
                  {canTrashModel && (
                    <button
                      type="button"
                      className="btn danger small-btn"
                      onClick={() => {
                        setConfirmRemove(false);
                        setConfirmTrash(true);
                        setWorkCount(null);
                        api.vaultWork(a.id).then((w) => setWorkCount(w.length)).catch(() => setWorkCount(0));
                      }}
                    >
                      Move to Trash…
                    </button>
                  )}
                  {canRemoveModel && (
                    <button
                      type="button"
                      className="btn danger small-btn"
                      onClick={() => {
                        setConfirmTrash(false);
                        setConfirmRemove(true);
                      }}
                    >
                      Remove from the Vault…
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })()}
      </div>
      {editing && <EditDetails a={a} cats={cats} vaultValues={props.vaultValues} onClose={() => setEditing(false)} onSaved={(r) => { setEditing(false); props.onSaved(r); }} />}
      {addingFiles && <AddFiles joined={joined} a={a} kind={addingFiles} onClose={() => setAddingFiles(null)} onSaved={(r) => { const k = addingFiles; setAddingFiles(null); props.onSaved(r); setNote(k === "part" ? "Parts added." : k === "doc" ? "Documents added." : "Pictures added."); }} />}
      {sheetFor && (
        <ProjectSheet
          a={a}
          path={sheetFor}
          onClose={() => setSheetFor(null)}
          tools={{
            openIn: desktop && here && useSlicer ? { name: useSlicer.name, go: () => { const f = sheetFor; setSheetFor(null); openInSlicer(f, useSlicer); } } : undefined,
            slice: here && !a.link ? () => { setSlice(sliceJob ? slice : null); setSlicing({ path: sheetFor, work: false }); } : undefined,
            fit: here ? () => { setFitting({ from: sheetFor }); setSheetFor(null); } : undefined,
            view: here ? () => setViewing({ path: sheetFor, title: a.title }) : undefined,
            show: desktop && here && !joined ? () => run(() => api.vaultOpen(a.id, "reveal", sheetFor)) : undefined,
            edit: here ? () => setEditingFile(sheetFor) : undefined,
            printSliced: here ? (p) => { setSheetFor(null); setPrinting({ path: p, work: false }); } : undefined,
            previewSliced: here ? (p) => preview(p, false) : undefined,
          }}
        />
      )}
      {locateConfirm && (
        <div className="overlay center" onClick={() => setLocateConfirm(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>File has changed</h2>
            <p>
              The file you picked ({locateConfirm.target}) does not match the original content recorded for <code>{locateConfirm.path}</code> ({size(locateConfirm.actualSize)}).
            </p>
            <p className="muted small">
              If you edited the file or want to use this version instead, you can accept it and SpoolBook will update the record.
            </p>
            <div className="modal-foot">
              <button className="btn" onClick={() => setLocateConfirm(null)}>Cancel</button>
              <button className="btn primary" onClick={() => void confirmLocateMismatch()}>Use this file anyway</button>
            </div>
          </div>
        </div>
      )}
      {editingFile && <EditFile a={a} path={editingFile} onClose={() => setEditingFile(null)} onSaved={(r, msg) => { setEditingFile(null); setSheetFor(null); props.onSaved(r); setNote(msg); }} />}
      {previewing && <GcodeViewer source={previewing} onClose={() => setPreviewing(null)} />}
      {viewing && (desktop && isProject3mf(viewing.path) ? <ProjectViewer id={a.id} path={viewing.path} work={viewing.work} title={viewing.title} onClose={() => setViewing(null)} /> : <ModelViewer id={a.id} path={viewing.path} work={viewing.work} title={viewing.title} onClose={() => setViewing(null)} />)}
      {editParts && <EditParts a={a} parts={editParts} onClose={() => setEditParts(null)} onSaved={(r) => { setEditParts(null); props.onSaved(r); }} />}
      {slicing && (
        <SliceDialog
          a={a}
          path={slicing.path}
          work={slicing.work}
          status={slice}
          onStarted={(job, slicerName) => { setSliceJob(job); setSlice({ job, state: "running", artifact: a.id, source: slicing.work ? `.spoolbook/work/${slicing.path}` : slicing.path, slicer: slicerName, seconds: 0, stage: "Starting", warnings: [], error: "", file: "" }); }}
          onCancel={() => slice && api.vaultSliceCancel(slice.job).then((s) => { setSlice(s); setSliceJob(null); }).catch((e) => setError(String(e)))}
          onClose={closeSlice}
          onFilaments={
            !slicing.work && !a.link
              ? () => {
                  // The printer the project was set up for, by the model code in its name (…_ac-kobras1m.3mf).
                  const name = slicing.path.split("/").pop()!.toLowerCase();
                  const printer = ws.companions.map((c) => c.record).find((p) => name.includes(`_${printerCode(p.brand, p.model).toLowerCase()}`))?.id;
                  setFitting({ from: slicing.path, printer, thenSlice: true });
                  closeSlice();
                }
              : undefined
          }
        />
      )}
      {fitting && <FitToPrinter a={a} parts={fitting.parts} from={fitting.from} printerId={fitting.printer} joined={joined} onClose={() => { setFitting(null); setWorkStamp(Date.now()); }} onOpened={(msg) => { setWorkStamp(Date.now()); if (msg) setNote(msg); }} onKept={props.onSaved} onSlice={desktop && !fitting.thenSlice ? undefined : (file) => { setSlice(sliceJob ? slice : null); setSlicing({ path: file, work: false }); }} />}
      {printing && <PrintSliced artifact={a.id} path={printing.path} work={printing.work} onClose={() => setPrinting(null)} onStarted={(m) => { setPrinting(null); setNote(m); }} />}
      {revising && <AddRevision a={a} onClose={() => setRevising(false)} onSaved={(r) => { setRevising(false); props.onSaved(r); setNote((a.revisions?.length ?? 0) === 0 ? "Project added." : "Revision added. The one before it is kept."); }} />}
    </>
  );
}

function EditDetails(props: { a: Artifact; cats: VaultCategory[]; vaultValues: VaultDetailValues; onClose: () => void; onSaved: (r: StoredRecord<Artifact>) => void }) {
  const a = props.a;
  const [title, setTitle] = useState(a.title);
  const [category, setCategory] = useState(a.category);
  const [sub, setSub] = useState(a.subcategory ?? "");
  const [genre, setGenre] = useState(a.genre ?? "");
  const [universe, setUniverse] = useState(a.universe ?? "");
  const [scale, setScale] = useState(a.scale ?? "");
  const [kind, setKind] = useState(a.kind ?? "");
  const [tags, setTags] = useState(a.tags.join(", "));
  const [designer, setDesigner] = useState(a.source.designer ?? "");
  const [license, setLicense] = useState(a.source.license ?? "");
  const [url, setUrl] = useState(a.source.url ?? "");
  const [description, setDescription] = useState(readableText(a.description ?? ""));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const moves = category !== a.category || sub !== (a.subcategory ?? "");
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const changes: Parameters<typeof api.vaultUpdate>[1] = { title, tags: tagList(tags), designer, license, genre, universe, scale, kind, url, description };
      if (moves) Object.assign(changes, { category, subcategory: sub });
      props.onSaved(await api.vaultUpdate(a.id, changes));
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <div className="overlay center" onClick={busy ? undefined : props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Edit {a.title}</h2>
        {error && <div className="notice error">{error}</div>}
        <div className="form-grid">
          <label className="field wide"><span>Name</span><input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          {!inHub && <CategoryPick cats={props.cats} category={category} sub={sub} onChange={(c, s) => { setCategory(c); setSub(s); }} />}
          {moves && <div className="field wide"><span className="from">Its folder moves to {["personal", category, sub].filter(Boolean).join("/")}/ in the model store.</span></div>}
          <DetailsFields idPrefix="vault-edit" vaultValues={props.vaultValues} genre={genre} universe={universe} scale={scale} kind={kind} onGenre={setGenre} onUniverse={setUniverse} onScale={setScale} onKind={setKind} />
          <label className="field wide"><span>Tags (commas between)</span><input value={tags} onChange={(e) => setTags(e.target.value)} /></label>
          <label className="field"><span>Designer</span><input value={designer} onChange={(e) => setDesigner(e.target.value)} /></label>
          <LicensePicker value={license} onChange={setLicense} />
          <label className="field wide"><span>Where it came from (a link)</span><input value={url} onChange={(e) => setUrl(e.target.value)} /></label>
          <label className="field wide"><span>Notes</span><textarea rows={4} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        </div>
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !title.trim()} onClick={save}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </div>
  );
}

function AddRevision(props: { a: Artifact; onClose: () => void; onSaved: (r: StoredRecord<Artifact>) => void }) {
  const branches = Object.keys(props.a.branches ?? {});
  const [path, setPath] = useState<string | null>(null);
  const [branch, setBranch] = useState("main");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!path) return;
    setBusy(true);
    setError(null);
    try {
      props.onSaved(await api.vaultRevision(props.a.id, path, branch, notes));
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <div className="overlay center" onClick={busy ? undefined : props.onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <CloseX />
        <h2>Add a revision</h2>
        <p className="muted">A .3mf you saved from the slicer after changing the model. It becomes the newest on its branch, and the one before stays, renamed with its revision number.</p>
        {error && <div className="notice error">{error}</div>}
        <div className="form-grid">
          <div className="field wide">
            <span>Project file</span>
            <div className="vault-pick">
              <button className="btn" onClick={async () => { const p = await api.pickModel(false); if (p) setPath(p); }}>Choose a .3mf…</button>
              <span className="small">{path ? path.split(/[\\/]/).pop() : "None chosen"}</span>
            </div>
          </div>
          <label className="field">
            <span>Branch</span>
            <input list="vault-branches" value={branch} onChange={(e) => setBranch(e.target.value)} />
            <datalist id="vault-branches">{branches.map((b) => <option key={b} value={b} />)}</datalist>
            <span className="from">main, or a name for a variant ("imperial", "tall")</span>
          </label>
          <label className="field"><span>What changed</span><input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Thicker walls" /></label>
        </div>
        <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={props.onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !path || !branch.trim()} onClick={save}>{busy ? "Adding…" : "Add revision"}</button>
        </div>
      </div>
    </div>
  );
}

const PRINT_PICS_EXPANDED_KEY = "spoolbook.vault.printPicsExpanded";

function PrintPicturesSection(props: {
  a: Artifact;
  onLinkedPrints?: (ids: Set<string>) => void;
  onSaved: (r: StoredRecord<Artifact>, msg?: string) => void;
  onError: (msg: string) => void;
}) {
  const ws = useWorkshop();
  const watch = useWatch();
  const canDownload = !wallLink && !bridgePrinter;
  const canDelete = !inHub || (!wallLink && !bridgePrinter && !!watch?.settings.phone_media_delete);
  const [items, setItems] = useState<MediaItem[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<MediaItem | null>(null);
  const [cropping, setCropping] = useState<MediaItem | null>(null);
  const [cropSaving, setCropSaving] = useState(false);
  const [cropError, setCropError] = useState<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [thumbSize, setThumbSize] = useThumbSize(THUMB_SIZES.vaultPrintPics);
  const [expanded, setExpanded] = useState<boolean>(() => readBoolPref(PRINT_PICS_EXPANDED_KEY, false));
  const [containerWidth, setContainerWidth] = useState<number>(760);
  const [isPhone, setIsPhone] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 599px)").matches : false,
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const requestedRef = useRef<Set<string>>(new Set());

  const toggleExpanded = () => {
    setExpanded((prev) => {
      const next = !prev;
      writeBoolPref(PRINT_PICS_EXPANDED_KEY, next);
      return next;
    });
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 599px)");
    const onMq = () => setIsPhone(mq.matches);
    onMq();
    mq.addEventListener("change", onMq);
    return () => mq.removeEventListener("change", onMq);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    setContainerWidth(el.clientWidth || 760);
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) setContainerWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [items.length]);

  useEffect(() => {
    let dead = false;
    requestedRef.current = new Set();
    setUrls({});
    api
      .mediaForModel(props.a.id)
      .then((list) => {
        if (dead) return;
        const pics = list.filter((m) => !!m.path);
        setItems(pics);
        if (props.onLinkedPrints) {
          const ids = new Set<string>();
          for (const m of list) {
            if (m.print_id) ids.add(m.print_id);
          }
          props.onLinkedPrints(ids);
        }
      })
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, [props.a.id]);

  const picMeta = (path: string): PrintPicture | undefined => (props.a.print_pictures ?? []).find((p) => p.path === path);

  const sortedItems = useMemo(() => {
    const wrapped = items.map((m) => ({
      id: m.path ?? "",
      favorite: (m.path ? picMeta(m.path)?.favourite : undefined) ?? !!m.favourite,
      taken_at: m.taken_at,
      item: m,
    }));
    return sortPrintPictures(wrapped).map((w) => w.item);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, props.a.print_pictures]);

  const nonSnapItems = sortedItems.filter((m) => m.role !== "snapshot");
  const snapItems = sortedItems.filter((m) => m.role === "snapshot");
  const rowCapacity = computeSingleRowCapacity(containerWidth, thumbSize, 10, isPhone);
  const firstRowItems = nonSnapItems.slice(0, rowCapacity);
  const extraItems = [...nonSnapItems.slice(rowCapacity), ...snapItems];
  const toLoad = expanded ? [...nonSnapItems, ...snapItems] : firstRowItems;

  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  // Lazy-load only visible thumbnails while collapsed; load the rest when expanded.
  useEffect(() => {
    // Not stopped by a redraw: each picture is asked for once, so it would stay blank.
    const pending = toLoad.filter((m) => m.path && !requestedRef.current.has(m.path));
    if (!pending.length) return;
    for (const m of pending) requestedRef.current.add(m.path!);
    void (async () => {
      for (const m of pending) {
        const thumbPath = m.kind === "timelapse" ? (m.last_frame || m.first_frame || null) : m.path;
        if (!m.path || !thumbPath) continue;
        try {
          const u = await api.mediaPicture(thumbPath);
          if (!gone.current) setUrls((prev) => ({ ...prev, [m.path!]: u }));
        } catch {
          /* best-effort */
        }
      }
    })();
  }, [toLoad]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const companionName = (id?: string | null) => {
    if (!id) return "";
    return ws.companions.find((c) => c.record.id === id)?.record.nickname ?? id;
  };
  const statusText = (s?: string | null) => {
    if (!s) return "";
    if (s === "finished" || s === "complete" || s === "completed") return "Finished";
    if (s === "failed" || s === "error") return "Failed";
    return mediaStatusLabel(s) || s;
  };

  const toggleFav = async (path: string) => {
    const list = [...(props.a.print_pictures ?? [])];
    const idx = list.findIndex((p) => p.path === path);
    if (idx >= 0) {
      list[idx] = { ...list[idx], favourite: !list[idx].favourite };
    } else {
      list.push({ path, favourite: true });
    }
    try {
      const saved = await api.vaultUpdate(props.a.id, { print_pictures: list });
      props.onSaved(saved);
    } catch (e) {
      props.onError(errText(e));
    }
  };

  const saveCrop = async (path: string, crop: CropRect) => {
    setCropSaving(true);
    setCropError(null);
    const list = [...(props.a.print_pictures ?? [])];
    const idx = list.findIndex((p) => p.path === path);
    if (idx >= 0) {
      list[idx] = { ...list[idx], crop };
    } else {
      list.push({ path, favourite: false, crop });
    }
    try {
      const saved = await api.vaultUpdate(props.a.id, { print_pictures: list, cover: path });
      setCropping(null);
      setOpen(null);
      props.onSaved(saved, "Model picture updated from print picture.");
    } catch (e) {
      setCropError(errText(e));
    } finally {
      setCropSaving(false);
    }
  };

  if (items.length === 0) return null;

  const openPrint = open?.print_id ? ws.prints.find((p) => p.record.id === open.print_id)?.record : undefined;
  const openFilament = openPrint && isRun(openPrint) && openPrint.plan.length
    ? [...new Set(openPrint.plan.map((f) => [f.color, f.material].filter(Boolean).join(" ").trim()).filter(Boolean))].join(", ")
    : "";

  const renderPicCard = (item: MediaItem) => {
    if (!item.path) return null;
    const isTl = item.kind === "timelapse";
    const url = urls[item.path];
    const meta = picMeta(item.path);
    const fav = meta?.favourite ?? !!item.favourite;
    const isSnap = item.role === "snapshot";
    const st = isSnap
      ? ["Snapshot", [item.progress != null ? `${item.progress} %` : "", item.layer != null ? `layer ${item.layer}` : ""].filter(Boolean).join(" · ")].filter(Boolean).join(" · ")
      : statusText(item.status);
    return (
      <div key={item.path} className="vault-print-pic-card">
        <button
          type="button"
          className="vault-print-pic-thumb"
          onClick={() => setOpen(item)}
          title={isTl ? "Play timelapse" : "View print picture"}
        >
          {url ? <img src={url} alt={item.file || (isTl ? "Timelapse" : "Print picture")} loading="lazy" /> : <div className="media-thumb-ph" />}
          {isTl && (
            <span className="tl-badge">
              ▶ <span className="tl-badge-frames">{item.frame_count ?? 0} frames · </span>{timelapseDuration(item.frame_count, 15)}
            </span>
          )}
          {st && <span className={`media-status-pill ${isSnap ? "snapshot" : (item.status ?? "")}`}>{st}</span>}
          {fav && <span className="media-fav-badge" title="Favourite" aria-label="Favourite">★</span>}
        </button>
        <div className="vault-print-pic-meta small muted">
          {[isTl ? "Timelapse" : isSnap ? "Snapshot" : "", companionName(item.companion), item.taken_at ? showWhen(item.taken_at) : ""].filter(Boolean).join(" · ")}
        </div>
        {(!wallLink && !isTl) || (canDownload && isTl && item.video) ? (
          <div className="vault-print-pic-actions">
            {!wallLink && !isTl && (
              <>
                <button
                  type="button"
                  className={`btn small-btn ${fav ? "primary" : ""}`}
                  aria-pressed={fav}
                  title={fav ? "Remove from favourites" : "Mark as favourite"}
                  onClick={() => toggleFav(item.path!)}
                >
                  {fav ? "★ Favourite" : "☆ Favourite"}
                </button>
                <button
                  type="button"
                  className="btn small-btn"
                  onClick={() => {
                    setCropError(null);
                    setCropping(item);
                  }}
                >
                  Use as model picture
                </button>
              </>
            )}
            {canDownload && (!isTl || item.video) && (
              <button
                type="button"
                className="btn small-btn"
                onClick={() => {
                  api.downloadMedia(isTl ? item.video! : item.path!).catch((e) => props.onError(errText(e)));
                }}
              >
                Download
              </button>
            )}
          </div>
        ) : null}
      </div>
    );
  };

  const colsStyle = { "--vault-pic-cols": String(rowCapacity) } as React.CSSProperties;

  return (
    <div className="card vault-print-pics" ref={containerRef}>
      <div className="vault-print-pics-head">
        <h3>Print pictures ({items.length})</h3>
        <ThumbSizeSlider
          config={THUMB_SIZES.vaultPrintPics}
          value={thumbSize}
          onChange={setThumbSize}
          label="Print picture size"
        />
      </div>
      <div className="vault-print-pics-row" style={colsStyle}>
        {firstRowItems.map((item) => renderPicCard(item))}
      </div>
      {extraItems.length > 0 && (
        <>
          <div className={`slide-collapse${expanded ? " open" : ""}`} aria-hidden={!expanded}>
            <div className="slide-collapse-inner">
              <div className="vault-print-pics-extra" style={colsStyle}>
                {extraItems.map((item) => renderPicCard(item))}
              </div>
            </div>
          </div>
          <button type="button" className="btn ghost small vault-show-more" onClick={toggleExpanded}>
            {expanded ? "Show less" : `Show more (${extraItems.length})`}
          </button>
        </>
      )}

      {open && open.kind === "timelapse" && (
        <TimelapsePlayer
          item={open}
          title={props.a.title}
          subtitle={[companionName(open.companion), open.taken_at ? showWhen(open.taken_at) : "", statusText(open.status)].filter(Boolean).join(" · ")}
          onDeleted={() => {
            if (open.path) setItems((prev) => prev.filter((x) => x.path !== open.path));
          }}
          onClose={() => setOpen(null)}
        />
      )}

      {open && open.path && open.kind !== "timelapse" && (
        <div className="modal-scrim media-lightbox-scrim" role="dialog" aria-modal="true" aria-label="Print picture" onClick={() => setOpen(null)}>
          <div className="modal media-lightbox" onClick={(e) => e.stopPropagation()}>
            <div className="media-lightbox-head">
              <div>
                <h3>{props.a.title}</h3>
                <p className="muted small">
                  {[companionName(open.companion), open.taken_at ? showWhen(open.taken_at) : "", statusText(open.status)].filter(Boolean).join(" · ")}
                </p>
              </div>
              <button type="button" className="btn ghost small" onClick={() => setOpen(null)} aria-label="Close">×</button>
            </div>
            <div className="media-lightbox-img">
              {urls[open.path] ? <img src={urls[open.path]} alt={open.file || props.a.title} /> : <div className="media-thumb-ph" />}
            </div>
            <div className="media-lightbox-details">
              {open.file && (
                <div>
                  <span className="muted small">Job file</span>
                  <div className="mono small">{open.file}</div>
                </div>
              )}
              {openFilament && (
                <div>
                  <span className="muted small">Filament</span>
                  <div className="small">{openFilament}</div>
                </div>
              )}
              {open.plate && (
                <div>
                  <span className="muted small">Plate</span>
                  <div className="small">{open.plate}</div>
                </div>
              )}
            </div>
            {confirmDeleteOpen && (
              <div className="notice error small" role="alert" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                <span style={{ flex: 1 }}>
                  Move this picture and its sidecar to Trash? It stays in Trash for 30 days and its link is cleared from the print log.
                </span>
                <button
                  type="button"
                  className="btn small-btn danger"
                  disabled={deleting}
                  onClick={async () => {
                    if (!open.path) return;
                    setDeleting(true);
                    try {
                      await api.mediaDelete(open.path);
                      const p = open.path;
                      setItems((prev) => prev.filter((x) => x.path !== p));
                      setConfirmDeleteOpen(false);
                      setOpen(null);
                    } catch (e) {
                      props.onError(errText(e));
                    } finally {
                      setDeleting(false);
                    }
                  }}
                >
                  {deleting ? "Moving…" : "Move to Trash"}
                </button>
                <button type="button" className="btn small-btn" disabled={deleting} onClick={() => setConfirmDeleteOpen(false)}>Cancel</button>
              </div>
            )}
            <div className="media-lightbox-actions">
              {canDownload && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    api.downloadMedia(open.path!).catch((e) => props.onError(errText(e)));
                  }}
                >
                  Download
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  className="btn small danger"
                  disabled={deleting}
                  onClick={() => setConfirmDeleteOpen((v) => !v)}
                >
                  Delete
                </button>
              )}
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  const p = open.path!;
                  setOpen(null);
                  ws.go("media", p);
                }}
              >
                Open in Media
              </button>
              {!wallLink && (
                <>
                  <button
                    type="button"
                    className={`btn small ${(picMeta(open.path)?.favourite ?? open.favourite) ? "primary" : ""}`}
                    onClick={() => toggleFav(open.path!)}
                  >
                    {(picMeta(open.path)?.favourite ?? open.favourite) ? "★ Favourite" : "☆ Favourite"}
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => {
                      setCropError(null);
                      setCropping(open);
                    }}
                  >
                    Use as model picture
                  </button>
                </>
              )}
              <button type="button" className="btn primary small" onClick={() => { setConfirmDeleteOpen(false); setOpen(null); }}>Close</button>
            </div>
          </div>
        </div>
      )}

      {cropping && cropping.path && urls[cropping.path] && (
        <CropModal
          src={urls[cropping.path]}
          initial={picMeta(cropping.path)?.crop}
          saving={cropSaving}
          error={cropError}
          onSave={(crop) => saveCrop(cropping.path!, crop)}
          onClose={() => setCropping(null)}
        />
      )}
    </div>
  );
}
