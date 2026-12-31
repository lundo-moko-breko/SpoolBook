import PageHelpLink from "../components/PageHelpLink";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, bridgePrinter, inHub, wallLink } from "../api";
import { useWorkshop } from "../workshop";
import type { Artifact, MediaFilter, MediaItem, StoredRecord } from "../types";
import type { PrintRecord } from "../prints";
import { isRun } from "../printRuns";
import { useWatch } from "../components/CameraWatch";
import TimelapsePlayer, { timelapseDuration } from "../components/TimelapsePlayer";
import TimelapseExportDialog from "../components/TimelapseExportDialog";
import { ThumbSizeSlider, useThumbSize } from "../components/ThumbSizeSlider";
import { THUMB_SIZES, groupMediaByModel, mediaStatusLabel, readBoolPref, writeBoolPref } from "../partB.pure";

const PAGE_SIZE = 100;

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

function fmtShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function statusLabel(s?: string | null): string {
  if (!s) return "";
  if (s === "finished" || s === "complete" || s === "completed") return "Finished";
  if (s === "failed" || s === "error") return "Failed";
  return mediaStatusLabel(s) || s;
}

function printFilaments(p?: PrintRecord): string {
  if (!p || !isRun(p) || !p.plan.length) return "";
  const names = p.plan
    .map((f) => [f.color, f.material].filter(Boolean).join(" ").trim())
    .filter(Boolean);
  return [...new Set(names)].join(", ");
}

function MediaThumb(props: { path: string; alt: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let dead = false;
    setSrc(null);
    api.mediaPicture(props.path).then((u) => {
      if (!dead) setSrc(u);
    }).catch(() => {});
    return () => {
      dead = true;
    };
  }, [props.path]);
  if (!src) return <div className="media-thumb-ph" aria-hidden="true" />;
  return <img src={src} alt={props.alt} loading="lazy" />;
}

export default function MediaPage(props: { focus?: string }) {
  const ws = useWorkshop();
  const watch = useWatch();
  const canDownload = !wallLink && !bridgePrinter;
  const canDelete = !inHub || (!wallLink && !bridgePrinter && !!watch?.settings.phone_media_delete);

  const [printer, setPrinter] = useState("");
  const [modelQuery, setModelQuery] = useState("");
  const [status, setStatus] = useState("");
  const [role, setRole] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [favouritesOnly, setFavouritesOnly] = useState(false);
  const [groupByModel, setGroupByModelState] = useState<boolean>(() => readBoolPref("spoolbook.media.groupByModel", false));
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
  const [thumbSize, setThumbSize] = useThumbSize(THUMB_SIZES.media);
  const savedScrollRef = useRef<number>(0);
  const focusOpenedRef = useRef<string | null>(null);
  const [page, setPage] = useState(0);

  const [items, setItems] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [artifacts, setArtifacts] = useState<StoredRecord<Artifact>[]>([]);
  const [openItem, setOpenItem] = useState<MediaItem | null>(null);
  const [exportItem, setExportItem] = useState<MediaItem | null>(null);
  const [openSrc, setOpenSrc] = useState<string | null>(null);
  const [focusHandled, setFocusHandled] = useState<string | undefined>(undefined);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const setGroupByModel = (next: boolean) => {
    setGroupByModelState(next);
    writeBoolPref("spoolbook.media.groupByModel", next);
    setSelectedGroupKey(null);
  };

  const openGroup = (key: string) => {
    // The Media page itself scrolls (see .media-page in styles.css).
    const page = document.querySelector(".media-page");
    savedScrollRef.current = page?.scrollTop ?? 0;
    setSelectedGroupKey(key);
    if (page) page.scrollTop = 0;
  };

  const closeGroup = () => {
    setSelectedGroupKey(null);
    requestAnimationFrame(() => {
      const page = document.querySelector(".media-page");
      if (page) page.scrollTop = savedScrollRef.current;
    });
  };

  const markVideoExported = (sidecarPath: string | null, videoPath: string, sizeBytes: number) => {
    if (!sidecarPath) return;
    setItems((prev) =>
      prev.map((it) => (it.path === sidecarPath ? { ...it, video: videoPath, video_size: sizeBytes } : it)),
    );
    setOpenItem((prev) =>
      prev && prev.path === sidecarPath ? { ...prev, video: videoPath, video_size: sizeBytes } : prev,
    );
    setExportItem((prev) =>
      prev && prev.path === sidecarPath ? { ...prev, video: videoPath, video_size: sizeBytes } : prev,
    );
  };

  const removeItem = (path: string | null) => {
    if (!path) return;
    setItems((prev) => prev.filter((it) => it.path !== path));
    setOpenItem((prev) => (prev?.path === path ? null : prev));
    setExportItem((prev) => (prev?.path === path ? null : prev));
  };

  const triggerDownload = (path: string) => {
    setErr(null);
    api.downloadMedia(path).catch((e) => setErr(String(e).replace(/^Error:\s*/, "")));
  };

  const deleteOpenItem = async () => {
    if (!openItem?.path || deleting) return;
    setDeleting(true);
    setErr(null);
    try {
      await api.mediaDelete(openItem.path);
      const p = openItem.path;
      setConfirmDeleteOpen(false);
      removeItem(p);
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setDeleting(false);
    }
  };

  useEffect(() => {
    api.vaultList().then(setArtifacts).catch(() => {});
  }, []);

  const companionById = useMemo(
    () => new Map(ws.companions.map((c) => [c.record.id, c.record.nickname])),
    [ws.companions],
  );
  const artifactById = useMemo(
    () => new Map(artifacts.map((a) => [a.record.id, a.record])),
    [artifacts],
  );
  const printById = useMemo(
    () => new Map(ws.prints.map((p) => [p.record.id, p.record])),
    [ws.prints],
  );

  // Reset to page 0 when filters change.
  useEffect(() => {
    setPage(0);
  }, [printer, modelQuery, status, role, from, to, favouritesOnly]);

  useEffect(() => {
    let dead = false;
    setLoading(true);
    setErr(null);
    const filter: MediaFilter = {
      printer: printer || null,
      model: modelQuery.trim() || null,
      status: status || null,
      role: role || null,
      from: from || null,
      to: to || null,
      favourites_only: favouritesOnly,
      page,
      page_size: PAGE_SIZE,
    };
    api
      .mediaList(filter)
      .then((res) => {
        if (!dead) {
          setItems(res);
          if (props.focus && focusOpenedRef.current !== props.focus) {
            const hit = res.find((it) => it.path === props.focus);
            if (hit) {
              focusOpenedRef.current = props.focus;
              setOpenItem(hit);
            }
          }
        }
      })
      .catch((e) => {
        if (!dead) setErr(String(e).replace(/^Error:\s*/, ""));
      })
      .finally(() => {
        if (!dead) setLoading(false);
      });
    return () => {
      dead = true;
    };
  }, [printer, modelQuery, status, role, from, to, favouritesOnly, page]);

  // Deep link: ?focus=<picture path> opens that picture in the large view.
  useEffect(() => {
    if (!props.focus || props.focus === focusHandled || loading) return;
    const hit = items.find((i) => i.path === props.focus);
    setFocusHandled(props.focus);
    if (hit) {
      setOpenItem(hit);
    } else {
      setOpenItem({
        path: props.focus,
        kind: "picture",
        role: "finished",
        taken_at: "",
      });
    }
  }, [props.focus, focusHandled, loading, items]);

  useEffect(() => {
    setConfirmDeleteOpen(false);
    if (!openItem?.path || openItem.kind === "timelapse") {
      setOpenSrc(null);
      return;
    }
    let dead = false;
    setOpenSrc(null);
    api.mediaPicture(openItem.path).then((u) => {
      if (!dead) setOpenSrc(u);
    }).catch(() => {});
    return () => {
      dead = true;
    };
  }, [openItem?.path]);

  useEffect(() => {
    if (!openItem) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenItem(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openItem]);

  const hasFilters = !!(printer || modelQuery.trim() || status || role || from || to || favouritesOnly);
  const clearFilters = () => {
    setPrinter("");
    setModelQuery("");
    setStatus("");
    setRole("");
    setFrom("");
    setTo("");
    setFavouritesOnly(false);
    setPage(0);
  };

  const openPrint = openItem?.print_id ? printById.get(openItem.print_id) : undefined;
  const openModel = openItem?.model_id ? artifactById.get(openItem.model_id) : undefined;
  const openPrinterName = openItem?.companion ? (companionById.get(openItem.companion) ?? openItem.companion) : "";
  const openFilament = printFilaments(openPrint);

  const modelTitleMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of artifacts) m.set(a.record.id, a.record.title);
    return m;
  }, [artifacts]);

  const mediaGroups = useMemo(() => {
    if (!groupByModel) return [];
    const wrapped = items
      .filter((it) => !!it.path)
      .map((it) => ({
        id: it.path!,
        model_id: it.model_id,
        job_name: it.file,
        taken_at: it.taken_at,
        item: it,
      }));
    return groupMediaByModel(wrapped, modelTitleMap);
  }, [groupByModel, items, modelTitleMap]);

  const activeGroup = useMemo(
    () => (groupByModel && selectedGroupKey ? mediaGroups.find((g) => g.key === selectedGroupKey) ?? null : null),
    [groupByModel, selectedGroupKey, mediaGroups],
  );

  const renderMediaCard = (item: MediaItem) => {
    if (!item.path) return null;
    const pName = item.companion ? (companionById.get(item.companion) ?? item.companion) : "";
    const mTitle = item.model_id ? (artifactById.get(item.model_id)?.title ?? "") : "";
    const isTl = item.kind === "timelapse";
    const isSnap = item.role === "snapshot";
    const snapDetail = [item.progress != null ? `${item.progress} %` : "", item.layer != null ? `layer ${item.layer}` : ""].filter(Boolean).join(" · ");
    const st = isSnap ? (snapDetail ? `Snapshot · ${snapDetail}` : "Snapshot") : statusLabel(item.status);
    const thumbPath = isTl ? (item.last_frame || item.first_frame || null) : item.path;
    const showCardActions = isTl ? (!inHub || (canDownload && !!item.video)) : canDownload;
    return (
      <div
        key={item.path}
        className={`media-card${isTl ? " media-card-tl" : ""}`}
      >
        <button
          type="button"
          className="media-card-open"
          onClick={() => setOpenItem(item)}
        >
          <div className="media-card-img">
            {thumbPath ? (
              <MediaThumb path={thumbPath} alt={mTitle || item.file || (isTl ? "Timelapse" : "Print picture")} />
            ) : (
              <div className="media-thumb-ph" aria-hidden="true" />
            )}
            {isTl && (
              <span className="tl-badge">
                ▶ <span className="tl-badge-frames">{item.frame_count ?? 0} frames · </span>{timelapseDuration(item.frame_count, 15)}
              </span>
            )}
            {isTl && item.video && (
              <span className="tl-video-badge">Video</span>
            )}
            {item.favourite && (
              <span className="media-fav-badge" title="Favourite" aria-label="Favourite">★</span>
            )}
            {st && <span className={`media-status-pill ${isSnap ? "snapshot" : (item.status ?? "")}`}>{st}</span>}
          </div>
          <div className="media-card-meta">
            <div className="media-card-title">{mTitle || item.file || (isTl ? "Timelapse" : "Print picture")}</div>
            <div className="media-card-sub muted small">
              {[isTl ? "Timelapse" : item.role === "snapshot" ? "Snapshot" : "", pName, item.taken_at ? fmtShortDate(item.taken_at) : ""].filter(Boolean).join(" · ")}
            </div>
          </div>
        </button>
        {showCardActions && (
          <div className="media-card-actions">
            {isTl ? (
              <>
                {!inHub && (
                  <button
                    type="button"
                    className="btn small-btn"
                    onClick={() => setExportItem(item)}
                  >
                    {item.video ? "Change video…" : "Make video…"}
                  </button>
                )}
                {!inHub && item.video && (
                  <button
                    type="button"
                    className="btn ghost small-btn"
                    onClick={() => api.mediaReveal(item.video!).catch(() => {})}
                  >
                    Show
                  </button>
                )}
                {canDownload && item.video && (
                  <button
                    type="button"
                    className="btn small-btn"
                    onClick={() => triggerDownload(item.video!)}
                  >
                    Download
                  </button>
                )}
              </>
            ) : (
              canDownload && (
                <button
                  type="button"
                  className="btn small-btn"
                  onClick={() => triggerDownload(item.path!)}
                >
                  Download
                </button>
              )
            )}
          </div>
        )}
      </div>
    );
  };

  const gridStyle = { "--media-thumb-min": `${thumbSize}px` } as React.CSSProperties;

  return (
    <div className="page media-page">
      <div className="page-head">
        <div>
          <div className="page-title-row">
            <h1>Media</h1>
            <PageHelpLink slug="media-and-timelapses" />
          </div>
          <p className="muted">Finished print pictures and timelapses across your workshop, newest first.</p>
        </div>
      </div>

      <div className="media-filters">
        <select aria-label="Filter by printer" value={printer} onChange={(e) => setPrinter(e.target.value)}>
          <option value="">All printers</option>
          {ws.companions.map((c) => (
            <option key={c.record.id} value={c.record.id}>
              {c.record.nickname}
            </option>
          ))}
        </select>

        <input
          type="search"
          aria-label="Filter by model"
          placeholder="Search model or file…"
          value={modelQuery}
          onChange={(e) => setModelQuery(e.target.value)}
        />

        <select aria-label="Filter by result" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All results</option>
          <option value="finished">Finished</option>
          <option value="cancelled">Cancelled</option>
          <option value="failed">Failed</option>
        </select>

        <select aria-label="Filter by type" value={role} onChange={(e) => setRole(e.target.value)}>
          <option value="">All types</option>
          <option value="finished">Finished</option>
          <option value="snapshot">Snapshot</option>
          <option value="timelapse">Timelapse</option>
        </select>

        <label className="media-date-field">
          <span className="muted small">From</span>
          <input type="date" aria-label="From date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>

        <label className="media-date-field">
          <span className="muted small">To</span>
          <input type="date" aria-label="To date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>

        <label className="media-fav-toggle">
          <input
            type="checkbox"
            checked={favouritesOnly}
            onChange={(e) => setFavouritesOnly(e.target.checked)}
          />
          <span>★ Favourites only</span>
        </label>

        <label className="media-fav-toggle">
          <input
            type="checkbox"
            checked={groupByModel}
            onChange={(e) => setGroupByModel(e.target.checked)}
          />
          <span>Group by model</span>
        </label>

        <ThumbSizeSlider config={THUMB_SIZES.media} value={thumbSize} onChange={setThumbSize} label="Thumbnail size" />

        {hasFilters && (
          <button type="button" className="btn ghost small" onClick={clearFilters}>
            Clear
          </button>
        )}
      </div>

      {err && <div className="notice error">{err}</div>}

      {loading ? (
        <p className="muted">Loading pictures…</p>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <p>{hasFilters ? "No print pictures match these filters." : "No print pictures yet."}</p>
          {hasFilters ? (
            <button type="button" className="btn small" onClick={clearFilters}>
              Clear filters
            </button>
          ) : (
            <p className="muted small">Finished pictures appear here automatically once camera watching takes them at the end of a print.</p>
          )}
        </div>
      ) : groupByModel && activeGroup ? (
        <>
          <div className="media-group-head">
            <button type="button" className="btn small" onClick={closeGroup}>
              ‹ All media
            </button>
            <h2>{activeGroup.title}</h2>
            <span className="muted small">({activeGroup.count})</span>
            <span style={{ flex: 1 }} />
            {activeGroup.modelId && artifactById.has(activeGroup.modelId) && (
              <button type="button" className="btn small" onClick={() => ws.go("vault", activeGroup.modelId!)}>
                Open in Vault →
              </button>
            )}
          </div>
          <div className="media-grid" style={gridStyle}>
            {activeGroup.items.map((w) => renderMediaCard(w.item))}
          </div>
        </>
      ) : groupByModel ? (
        <>
          <div className="media-grid media-stack-grid" style={gridStyle}>
            {mediaGroups.map((g) => {
              const top = g.newest.item;
              const isTl = top.kind === "timelapse";
              const thumbPath = isTl ? (top.last_frame || top.first_frame || null) : top.path;
              return (
                <button
                  key={g.key}
                  type="button"
                  className={`media-stack-card${g.count > 1 ? " has-stack" : ""}`}
                  onClick={() => openGroup(g.key)}
                >
                  <div className="media-stack-layers" aria-hidden="true">
                    {g.count > 2 && <span className="media-stack-layer media-stack-layer-2" />}
                    {g.count > 1 && <span className="media-stack-layer media-stack-layer-1" />}
                  </div>
                  <div className="media-stack-front">
                    <div className="media-card-img">
                      {thumbPath ? (
                        <MediaThumb path={thumbPath} alt={g.title} />
                      ) : (
                        <div className="media-thumb-ph" aria-hidden="true" />
                      )}
                      <span className="media-stack-count" aria-label={`${g.count} items`}>
                        {g.count}
                      </span>
                    </div>
                    <div className="media-card-meta">
                      <div className="media-card-title">{g.title}</div>
                      <div className="media-card-sub muted small">
                        {[g.kind === "model" ? "Vault model" : g.kind === "other" ? "Unlinked" : "File", top.taken_at ? fmtShortDate(top.taken_at) : ""].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {(page > 0 || items.length === PAGE_SIZE) && (
            <div className="media-pager">
              <button type="button" className="btn small" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                Previous
              </button>
              <span className="muted small">Page {page + 1}</span>
              <button type="button" className="btn small" disabled={items.length < PAGE_SIZE} onClick={() => setPage((p) => p + 1)}>
                Next
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <div className="media-grid" style={gridStyle}>
            {items.map((item) => renderMediaCard(item))}
          </div>

          {(page > 0 || items.length === PAGE_SIZE) && (
            <div className="media-pager">
              <button type="button" className="btn small" disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                Previous
              </button>
              <span className="muted small">Page {page + 1}</span>
              <button type="button" className="btn small" disabled={items.length < PAGE_SIZE} onClick={() => setPage((p) => p + 1)}>
                Next
              </button>
            </div>
          )}
        </>
      )}

      {openItem && openItem.kind === "timelapse" && (
        <TimelapsePlayer
          item={openItem}
          title={openModel?.title || openItem.file || "Timelapse"}
          subtitle={[openPrinterName, openItem.taken_at ? fmtDateTime(openItem.taken_at) : "", openItem.role === "snapshot" ? (["Snapshot", openItem.progress != null ? `${openItem.progress} %` : "", openItem.layer != null ? `layer ${openItem.layer}` : ""].filter(Boolean).join(" · ")) : statusLabel(openItem.status)].filter(Boolean).join(" · ")}
          onVideoExported={(vp, sz) => markVideoExported(openItem.path, vp, sz)}
          onDeleted={() => removeItem(openItem.path)}
          onClose={() => setOpenItem(null)}
        />
      )}

      {exportItem && (
        <TimelapseExportDialog
          item={exportItem}
          title={(exportItem.model_id ? artifactById.get(exportItem.model_id)?.title : null) || exportItem.file || "Timelapse"}
          onVideoExported={(vp, sz) => markVideoExported(exportItem.path, vp, sz)}
          onClose={() => setExportItem(null)}
        />
      )}

      {openItem && openItem.kind !== "timelapse" && (
        <div className="modal-scrim media-lightbox-scrim" role="dialog" aria-modal="true" aria-label="Print picture" onClick={() => setOpenItem(null)}>
          <div className="modal media-lightbox" onClick={(e) => e.stopPropagation()}>
            <div className="media-lightbox-head">
              <div>
                <h3>{openModel?.title || openItem.file || "Print picture"}</h3>
                <p className="muted small">
                  {[openPrinterName, openItem.taken_at ? fmtDateTime(openItem.taken_at) : "", openItem.role === "snapshot" ? (["Snapshot", openItem.progress != null ? `${openItem.progress} %` : "", openItem.layer != null ? `layer ${openItem.layer}` : ""].filter(Boolean).join(" · ")) : statusLabel(openItem.status)].filter(Boolean).join(" · ")}
                </p>
              </div>
              <button type="button" className="btn ghost small" onClick={() => setOpenItem(null)} aria-label="Close">×</button>
            </div>

            <div className="media-lightbox-img">
              {openSrc ? <img src={openSrc} alt={openModel?.title || openItem.file || "Print picture"} /> : <div className="media-thumb-ph" />}
            </div>

            <div className="media-lightbox-details">
              {openItem.file && (
                <div>
                  <span className="muted small">Job file</span>
                  <div className="mono small">{openItem.file}</div>
                </div>
              )}
              {openFilament && (
                <div>
                  <span className="muted small">Filament</span>
                  <div className="small">{openFilament}</div>
                </div>
              )}
              {openItem.plate && (
                <div>
                  <span className="muted small">Plate</span>
                  <div className="small">{openItem.plate}</div>
                </div>
              )}
            </div>

            {confirmDeleteOpen && (
              <div className="notice error small" role="alert" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                <span style={{ flex: 1 }}>
                  Move this picture and its sidecar to Trash? It stays in Trash for 30 days and its link is cleared from the print log.
                </span>
                <button type="button" className="btn small-btn danger" disabled={deleting} onClick={deleteOpenItem}>
                  {deleting ? "Moving…" : "Move to Trash"}
                </button>
                <button type="button" className="btn small-btn" disabled={deleting} onClick={() => setConfirmDeleteOpen(false)}>
                  Cancel
                </button>
              </div>
            )}

            <div className="media-lightbox-actions">
              {canDownload && openItem.path && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => triggerDownload(openItem.path!)}
                >
                  Download
                </button>
              )}
              {canDelete && openItem.path && (
                <button
                  type="button"
                  className="btn small danger"
                  disabled={deleting}
                  onClick={() => setConfirmDeleteOpen((v) => !v)}
                >
                  Delete
                </button>
              )}
              {openItem.model_id && artifactById.has(openItem.model_id) && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    const id = openItem.model_id!;
                    setOpenItem(null);
                    ws.go("vault", id);
                  }}
                >
                  Open model
                </button>
              )}
              {(openItem.print_id || openItem.companion) && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    const target = openItem.print_id ?? openItem.companion ?? undefined;
                    setOpenItem(null);
                    ws.go("prints", target);
                  }}
                >
                  Open print record
                </button>
              )}
              <button type="button" className="btn primary small" onClick={() => setOpenItem(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
