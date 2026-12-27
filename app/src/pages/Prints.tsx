import { useEffect, useMemo, useRef, useState } from "react";
import { Fragment } from "react";
import {
  hours,
  importHistory,
  loadPrints,
  loadPrintSettings,
  needsFix,
  openFix,
  reasonGroup,
  reasonGroups,
  failedBeforePrinting,
  gramsOf,
  reasonKey,
  reasonWords,
  roomOf,
  saveReasons,
  STATUS_LABEL,
  updatePrint,
  type PrintRec,
  type PrintRecord,
  type PrintSettings,
  type PrintStatus,
  type ReasonGroup,
  type Verdict,
} from "../prints";
import type { Artifact, LiveEntry, MediaItem, StoredRecord, WatchAlert } from "../types";
import { api, bridgePrinter, inDemo, inHub, wallLink } from "../api";
import { isRun, regram } from "../printRuns";
import { dayOf, showWhen } from "../time";
import { useLoreContext } from "../loreContext";
import { useWorkshop } from "../workshop";
import { useWatch } from "../components/CameraWatch";
import ZoomView from "../components/ZoomView";
import TimelapsePlayer, { timelapseDuration } from "../components/TimelapsePlayer";
import { ThumbSizeSlider, useThumbSize } from "../components/ThumbSizeSlider";
import { THUMB_SIZES, collectArtifactStems, printMatchesArtifact } from "../partB.pure";
import { printLogNoPictureText, printLogTimelapseSkippedText } from "../printerNeeds.pure";

const PERIODS = [
  ["7", "Last 7 days"],
  ["30", "Last 30 days"],
  ["90", "Last 90 days"],
  ["365", "Last year"],
  ["", "All time"],
] as const;

function noPictureInfo(m: MediaItem, liveEntry?: LiveEntry): { text: string; needsSetup: boolean } {
  switch (m.reason) {
    case "setting_off":
      return { text: "No picture: finished pictures are off.", needsSetup: false };
    case "no_camera":
      return printLogNoPictureText("no_camera", liveEntry, inHub);
    case "camera_failed":
      return { text: "No picture: the camera didn't answer.", needsSetup: false };
    case "printer_offline":
      return { text: "No picture: the printer went offline.", needsSetup: false };
    case "new_print_started":
      return { text: "No picture: a new print started first.", needsSetup: false };
    case "not_watching":
      return { text: "No picture: camera watch wasn't watching.", needsSetup: false };
    default:
      return { text: "No picture.", needsSetup: false };
  }
}

/** Every print attempt, from each printer's own history, with totals and your verdict. */
export default function PrintsPage(props: { focus?: string | null }) {
  const ws = useWorkshop();
  const [prints, setPrints] = useState<PrintRec[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const initialModelId = props.focus?.startsWith("model:") ? props.focus.slice("model:".length) : "";
  const [printer, setPrinter] = useState(initialModelId ? "" : (props.focus ?? ""));
  const [modelFilterId, setModelFilterId] = useState(initialModelId);
  const [modelArtifact, setModelArtifact] = useState<Artifact | null>(null);
  const [modelLinkedPrintIds, setModelLinkedPrintIds] = useState<Set<string>>(() => new Set());
  const [thumbSize, setThumbSize] = useThumbSize(THUMB_SIZES.prints);
  const [room, setRoom] = useState("");
  const [status, setStatus] = useState<PrintStatus | "">("");
  const [period, setPeriod] = useState(initialModelId ? "" : "30");
  const [verdict, setVerdictFilter] = useState<Verdict | "none" | "">("");
  // Camera watch alerts, as a suggested verdict on the print they happened in.
  const watch = useWatch();
  const canDownload = !wallLink && !bridgePrinter;
  const canDelete = !inHub || (!wallLink && !bridgePrinter && !!watch?.settings.phone_media_delete);
  const watchSaw = (r: PrintRecord): WatchAlert | undefined => {
    if (r.verdict) return undefined;
    const st = watch?.printers.find((x) => x.id === r.companion)?.state;
    const all = [...(st?.alert ? [st.alert] : []), ...(st?.alerts ?? [])];
    const from = Date.parse(r.start);
    const to = r.end ? Date.parse(r.end) + 60_000 : Date.now();
    return all.find((a) => a.status !== "not_a_problem" && Date.parse(a.at) >= from && Date.parse(a.at) <= to);
  };
  const [cause, setCause] = useState("");
  const [fixesOnly, setFixesOnly] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [mediaByPrint, setMediaByPrint] = useState<Record<string, MediaItem[]>>({});
  const [picUrl, setPicUrl] = useState<Record<string, string>>({});
  const [zoom, setZoom] = useState<{ src: string; alt: string } | null>(null);
  const [playingTl, setPlayingTl] = useState<{ printId: string; item: MediaItem; title: string; subtitle: string } | null>(null);
  const askedPrints = useRef<Set<string>>(new Set());
  const askedPics = useRef<Set<string>>(new Set());

  const removeMediaItem = (printId: string, path: string) => {
    setMediaByPrint((prev) => {
      const list = prev[printId];
      if (!list) return prev;
      return { ...prev, [printId]: list.filter((m) => m.path !== path) };
    });
  };

  const clearModelFilter = () => {
    setModelFilterId("");
    setModelArtifact(null);
    setModelLinkedPrintIds(new Set());
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("model");
      window.history.replaceState({ page: "lore", loreTab: "prints", focus: undefined }, "", url.toString());
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    if (!modelFilterId) {
      setModelArtifact(null);
      setModelLinkedPrintIds(new Set());
      return;
    }
    let alive = true;
    Promise.all([
      api.vaultList().catch(() => [] as StoredRecord<Artifact>[]),
      api.mediaForModel(modelFilterId).catch(() => [] as MediaItem[]),
    ]).then(([list, media]) => {
      if (!alive) return;
      const found = list.find((r) => r.record.id === modelFilterId)?.record ?? null;
      setModelArtifact(found);
      const ids = new Set<string>();
      for (const m of media) {
        if (m.print_id) ids.add(m.print_id);
      }
      setModelLinkedPrintIds(ids);
    });
    return () => {
      alive = false;
    };
  }, [modelFilterId]);

  const modelStems = useMemo(
    () => (modelArtifact ? collectArtifactStems(modelArtifact) : new Set<string>()),
    [modelArtifact],
  );

  useEffect(() => {
    if (props.focus === undefined) return;
    const f = props.focus ?? "";
    if (!f) {
      setPrinter("");
      setModelFilterId("");
      return;
    }
    if (f.startsWith("model:")) {
      setModelFilterId(f.slice("model:".length));
      setPrinter("");
      setPeriod("");
      return;
    }
    const byId = prints.find((p) => p.record.id === f);
    if (byId) {
      setPrinter("");
      setModelFilterId("");
      setPeriod("");
      setOpen(byId.path);
    } else if (ws.companions.some((c) => c.record.id === f)) {
      setModelFilterId("");
      setPrinter(f);
    }
  }, [props.focus, prints, ws.companions]);

  const openPrint = open ? prints.find((p) => p.path === open)?.record : undefined;
  useLoreContext(openPrint ? { kind: "print", id: openPrint.id, label: openPrint.file } : null);
  const [settings, setSettings] = useState<StoredRecord<PrintSettings> | undefined>();
  const [editingReasons, setEditingReasons] = useState(false);
  const groups = reasonGroups(settings);
  const watched = ws.companions.filter((c) => c.record.scrying);
  // Read once: it only words why a picture is missing.
  const [liveList, setLiveList] = useState<LiveEntry[]>([]);
  const anyWatched = watched.length > 0;
  useEffect(() => {
    if (anyWatched) api.printersLive().then(setLiveList).catch(() => {});
  }, [anyWatched]);
  const liveById = useMemo(() => new Map(liveList.map((e) => [e.id, e])), [liveList]);

  const refresh = async (fetch: boolean) => {
    setBusy(true);
    setError(null);
    try {
      let have = await loadPrints();
      if (fetch && !inDemo && watched.length) {
        const r = await importHistory(ws.companions, have);
        if (r.added || r.updated) have = await loadPrints();
        setNote(
          [
            r.added ? `${r.added} new print${r.added === 1 ? "" : "s"}` : "",
            r.updated ? `${r.updated} brought up to date` : "",
            r.failed.length ? `couldn't reach ${r.failed.join(", ")}` : "",
          ]
            .filter(Boolean)
            .join(", ") || "Up to date.",
        );
      }
      setPrints(have);
      setSettings(await loadPrintSettings());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    askedPrints.current.clear();
    askedPics.current.clear();
    setMediaByPrint({});
    setPicUrl({});
    void refresh(true);
  }, [ws.status?.library?.id]);

  const companion = (id: string) => ws.companions.find((c) => c.record.id === id)?.record;
  const rooms = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of ws.companions) {
      const r = roomOf(ws.places, c.record);
      if (r) m.set(r.id, r.name);
    }
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [ws.companions, ws.places]);

  const shown = useMemo(() => {
    const since = period ? dayOf(new Date(Date.now() - Number(period) * 86400000)) : "";
    return prints.filter(({ record: p }) => {
      if (modelFilterId) {
        const matched = modelArtifact
          ? printMatchesArtifact(p, modelArtifact, modelLinkedPrintIds, modelStems)
          : modelLinkedPrintIds.has(p.id);
        if (!matched) return false;
      }
      if (printer && p.companion !== printer) return false;
      if (room && roomOf(ws.places, companion(p.companion))?.id !== room) return false;
      if (status && p.status !== status) return false;
      if (since && dayOf(p.start) < since) return false;
      if (verdict === "none" ? p.verdict : verdict && p.verdict !== verdict) return false;
      if (cause && !(p.reasons ?? []).some((r) => reasonGroup(r) === cause)) return false;
      if (fixesOnly && !openFix(p)) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prints, modelFilterId, modelArtifact, modelLinkedPrintIds, modelStems, printer, room, status, period, verdict, cause, fixesOnly, ws.places, ws.companions]);

  // Load finished-print pictures lazily for the visible rows.
  useEffect(() => {
    let alive = true;
    const todo = shown.map((p) => p.record.id).filter((id) => !askedPrints.current.has(id));
    if (!todo.length) return;
    for (const id of todo) askedPrints.current.add(id);
    void (async () => {
      const found: [string, MediaItem[]][] = [];
      for (const id of todo) {
        try {
          const items = await api.mediaForPrint(id);
          if (items.length) found.push([id, items]);
        } catch {
          /* best-effort */
        }
      }
      if (!alive || !found.length) return;
      setMediaByPrint((prev) => {
        const next = { ...prev };
        for (const [id, items] of found) next[id] = items;
        return next;
      });
      const paths = found
        .flatMap(([, items]) => items.map((m) => (m.kind === "timelapse" ? (m.last_frame || m.first_frame || null) : m.path)))
        .filter((p): p is string => !!p && !askedPics.current.has(p));
      for (const path of paths) askedPics.current.add(path);
      for (const path of paths) {
        try {
          const url = await api.mediaPicture(path);
          if (!alive) return;
          setPicUrl((prev) => ({ ...prev, [path]: url }));
        } catch {
          /* best-effort */
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [shown]);

  /** An earlier print of the same file that still waits on a fix. */
  const lastTime = (p: PrintRec) =>
    prints.find((o) => o.record.file === p.record.file && o.record.start < p.record.start && openFix(o.record));
  const openFixes = prints.filter((p) => openFix(p.record)).length;

  const change = async (p: PrintRec, patch: Parameters<typeof updatePrint>[1]) => {
    try {
      await updatePrint(p, patch);
      let list = await loadPrints();
      // A print started from SpoolBook already took its grams off the spools: they follow the new number.
      if ("used_g_you" in patch) {
        const fresh = list.find((x) => x.record.id === p.record.id);
        if (fresh && isRun(fresh.record) && fresh.record.settled) {
          await regram(fresh, patch.used_g_you, ws.spools);
          ws.reload();
          list = await loadPrints();
        }
      }
      setPrints(list);
    } catch (e) {
      setError(String(e));
    }
  };
  const toggleReason = (p: PrintRec, key: string) => {
    const now = p.record.reasons ?? [];
    const reasons = now.includes(key) ? now.filter((r) => r !== key) : [...now, key];
    const fix = needsFix(reasons, groups);
    return change(p, { reasons, fix_needed: fix || undefined, fixed: fix ? p.record.fixed : undefined });
  };

  const totals = useMemo(() => {
    const ended = shown.filter((p) => p.record.status !== "printing" && p.record.status !== "unknown");
    // Your verdict wins over what the printer said: a finished print you marked 👎 didn't succeed.
    const ok = ended.filter((p) => (p.record.verdict ? p.record.verdict === "good" : p.record.status === "completed")).length;
    return {
      count: shown.length,
      secs: shown.reduce((s, p) => s + (p.record.print_s ?? 0), 0),
      grams: shown.reduce((s, p) => s + gramsOf(p.record), 0),
      rate: ended.length ? Math.round((ok / ended.length) * 100) : null,
    };
  }, [shown]);

  const judge = async (p: PrintRec, v: Verdict) => {
    await change(p, { verdict: p.record.verdict === v ? undefined : v });
    // A 👎 or "meh" opens the details, to say why.
    if (v !== "good" && p.record.verdict !== v) setOpen(p.path);
  };

  return (
    <>
      <div className="page-head">
        <h1>Print log</h1>
        <select value={printer} onChange={(e) => setPrinter(e.target.value)} aria-label="Printer">
          <option value="">All printers</option>
          {ws.companions.map((c) => (
            <option key={c.record.id} value={c.record.id}>{c.record.nickname}</option>
          ))}
        </select>
        {rooms.length > 1 && (
          <select value={room} onChange={(e) => setRoom(e.target.value)} aria-label="Room">
            <option value="">All rooms</option>
            {rooms.map(([id, name]) => (
              <option key={id} value={id}>{name}</option>
            ))}
          </select>
        )}
        <select value={status} onChange={(e) => setStatus(e.target.value as PrintStatus | "")} aria-label="How it ended">
          <option value="">Any outcome</option>
          {(["completed", "cancelled", "error", "printing"] as const).map((s) => (
            <option key={s} value={s}>{STATUS_LABEL[s]}</option>
          ))}
        </select>
        <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="When">
          {PERIODS.map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </select>
        <select value={verdict} onChange={(e) => setVerdictFilter(e.target.value as Verdict | "none" | "")} aria-label="Your verdict">
          <option value="">Any verdict</option>
          <option value="good">👍 Good</option>
          <option value="usable">🤷 Usable</option>
          <option value="failed">👎 Failed</option>
          <option value="none">Not rated yet</option>
        </select>
        <select value={cause} onChange={(e) => setCause(e.target.value)} aria-label="Reason">
          <option value="">Any reason</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>{g.label}</option>
          ))}
        </select>
        <label className="check small" title="Prints whose model or slicer settings still need fixing">
          <input type="checkbox" checked={fixesOnly} onChange={(e) => setFixesOnly(e.target.checked)} /> Open fixes{openFixes ? ` (${openFixes})` : ""}
        </label>
        <ThumbSizeSlider config={THUMB_SIZES.prints} value={thumbSize} onChange={setThumbSize} label="Picture size" />
        {!inDemo && (
          <button className="btn" disabled={busy || !watched.length} onClick={() => refresh(true)} title={watched.length ? "Read each monitored printer's recent jobs" : "Set up the Printer monitor for a printer first"}>
            {busy ? "Reading printers…" : "Get from printers"}
          </button>
        )}
      </div>
      <div className="prints-page" style={{ "--prints-thumb": `${thumbSize}px` } as React.CSSProperties}>
        {modelFilterId && (
          <div className="prints-active-filters">
            <span className="prints-model-chip">
              Model: <b>{modelArtifact?.title ?? modelFilterId}</b>
              <button
                type="button"
                className="prints-model-chip-x"
                aria-label="Remove model filter"
                onClick={clearModelFilter}
              >
                ×
              </button>
            </span>
            {modelArtifact && (
              <button type="button" className="linkish small" onClick={() => ws.go("vault", modelArtifact.id)}>
                Open in Vault →
              </button>
            )}
          </div>
        )}
        {error && <div className="notice error">{error}</div>}
        {note && <div className="muted small">{note}</div>}
        <div className="prints-totals">
          <div><b>{totals.count}</b><span>prints</span></div>
          <div><b>{hours(totals.secs)}</b><span>printing</span></div>
          <div><b>{totals.grams >= 1000 ? `${(totals.grams / 1000).toFixed(2)} kg` : `${Math.round(totals.grams)} g`}</b><span>filament</span></div>
          <div><b>{totals.rate === null ? "–" : `${totals.rate}%`}</b><span>came out right (your verdict first)</span></div>
        </div>
        {!watched.length && !prints.length && (
          <div className="notice">
            Prints come from each printer's own history. Set one up in the{" "}
            <button className="linkish" onClick={() => ws.go("monitor")}>Printer monitor</button> and its jobs show up here.
          </div>
        )}
        {shown.length > 0 ? (
          <table className="printer-list prints-table">
            <thead>
              <tr><th>Started</th><th>Printer</th><th>File</th><th>Time</th><th>Filament</th><th>Printer says</th><th>Your verdict</th></tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const r = p.record;
                const prev = lastTime(p);
                const isOpen = open === p.path;
                const pics = mediaByPrint[r.id] ?? [];
                const firstPic =
                  pics.find((m) => m.kind !== "timelapse" && m.role === "finished" && !!m.path) ??
                  pics.find((m) => m.kind === "timelapse" && !!m.path);
                const firstThumb = firstPic ? (firstPic.kind === "timelapse" ? (firstPic.last_frame || firstPic.first_frame || null) : firstPic.path) : null;
                const thumbUrl = firstThumb ? picUrl[firstThumb] : undefined;
                const missingPic = !firstPic ? pics.find((m) => m.role !== "snapshot" && !!m.reason) : undefined;
                return (
                  <Fragment key={p.path}>
                    <tr className={isOpen ? "sel" : ""} onClick={() => setOpen(isOpen ? null : p.path)}>
                      <td className="nowrap">
                        <div className="prints-start-cell">
                          <span>{showWhen(r.start)}</span>
                          {thumbUrl ? (
                            <button
                              type="button"
                              className="prints-thumb-btn"
                              title="View finished-print picture"
                              aria-label={`View finished-print picture for ${r.file}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setZoom({ src: thumbUrl, alt: `${r.file} — finished print` });
                              }}
                            >
                              <img className="prints-thumb" src={thumbUrl} alt="" />
                            </button>
                          ) : missingPic ? (
                            <span className="prints-no-pic small muted" title={missingPic.reason_detail ?? undefined}>
                              {noPictureInfo(missingPic, liveById.get(r.companion)).text}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td>{companion(r.companion)?.nickname ?? r.companion}</td>
                      <td className="prints-file" title={r.file}>
                        {r.file}
                        {(r.reasons?.length || r.note) && <span className="prints-why small muted">{[...(r.reasons ?? []).map(reasonWords), r.note].filter(Boolean).join(" · ")}</span>}
                        {(() => {
                          const a = watchSaw(r);
                          return a ? (
                            <span className="prints-why small warn-text" onClick={(e) => e.stopPropagation()}>
                              The camera watch saw a possible failure at {new Date(a.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}{a.layer ? `, layer ${a.layer}` : ""}.{" "}
                              <button className="linkish" onClick={() => judge(p, "failed")}>Mark it 👎</button>
                            </span>
                          ) : null;
                        })()}
                        {prev && <span className="prints-why small warn-text">Last time: {(prev.record.reasons ?? []).filter((x) => groups.find((g) => g.id === reasonGroup(x))?.fix).map(reasonWords).join(", ") || "needed a fix"} (not marked fixed)</span>}
                      </td>
                      <td className="nowrap muted">{r.print_s ? hours(r.print_s) : ""}</td>
                      <td className="nowrap muted" title={failedBeforePrinting(r) ? "Failed before printing: no filament used" : r.used_g_you !== undefined ? `You set this (the printer said ${r.used_g ?? "nothing"})` : undefined}>{failedBeforePrinting(r) ? "none" : r.used_g_you !== undefined ? `${r.used_g_you} g` : r.used_g ? `${r.used_g} g` : r.used_mm ? `${(r.used_mm / 1000).toFixed(1)} m` : ""}</td>
                      <td><span className={`prints-status ${r.status}`}>{STATUS_LABEL[r.status] ?? r.status}</span></td>
                      <td className="nowrap" onClick={(e) => e.stopPropagation()}>
                        <Votes p={p} judge={judge} />
                        {openFix(r) && <span className="prints-fix" title="The model or slicer settings need a fix">🔧</span>}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="prints-detail-row">
                        <td colSpan={7}>
                          <PrintDetail
                            p={p}
                            groups={groups}
                            media={pics}
                            picUrl={picUrl}
                            liveEntry={liveById.get(r.companion)}
                            onOpenLiveSettings={!inHub ? () => ws.go("my-printers", `${r.companion}:live`) : undefined}
                            canDownload={canDownload}
                            canDelete={canDelete}
                            onZoom={(src, alt) => setZoom({ src, alt })}
                            onPlayTimelapse={(item) =>
                              setPlayingTl({
                                printId: r.id,
                                item,
                                title: r.file,
                                subtitle: [companion(r.companion)?.nickname ?? r.companion, showWhen(r.start)].filter(Boolean).join(" · "),
                              })
                            }
                            onOpenMedia={(path) => ws.go("media", path)}
                            onDownload={(path) => {
                              setError(null);
                              api.downloadMedia(path).catch((e) => setError(String(e).replace(/^Error:\s*/, "")));
                            }}
                            onDeleteMedia={async (path) => {
                              setError(null);
                              try {
                                await api.mediaDelete(path);
                                removeMediaItem(r.id, path);
                              } catch (e) {
                                setError(String(e).replace(/^Error:\s*/, ""));
                              }
                            }}
                            toggle={(k) => toggleReason(p, k)}
                            change={(patch) => change(p, patch)}
                            judge={judge}
                            onEditReasons={() => setEditingReasons(true)}
                          />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        ) : (
          prints.length > 0 && <div className="muted small">No prints match. Try a longer time or "All printers".</div>
        )}
        {editingReasons && (
          <ReasonEditor
            groups={groups}
            onClose={() => setEditingReasons(false)}
            onSave={async (g) => {
              await saveReasons(g);
              setSettings(await loadPrintSettings());
              setEditingReasons(false);
            }}
          />
        )}
        <div className="muted small">
          Times show in this device's time zone. A print's record is kept in your library under prints/, so it stays after the printer forgets it.
        </div>
      </div>
      {zoom && <ZoomView src={zoom.src} alt={zoom.alt} onClose={() => setZoom(null)} />}
      {playingTl && (
        <TimelapsePlayer
          item={playingTl.item}
          title={playingTl.title}
          subtitle={playingTl.subtitle}
          onDeleted={() => {
            if (playingTl.item.path) removeMediaItem(playingTl.printId, playingTl.item.path);
          }}
          onClose={() => setPlayingTl(null)}
        />
      )}
    </>
  );
}

function Votes(props: { p: PrintRec; judge: (p: PrintRec, v: Verdict) => void }) {
  const v = props.p.record.verdict;
  const b = (id: Verdict, icon: string, title: string) => (
    <button className={`btn small prints-vote ${v === id ? "on" : ""}`} aria-pressed={v === id} title={title} onClick={() => props.judge(props.p, id)}>
      {icon}
    </button>
  );
  return (
    <span className="prints-votes">
      {b("good", "👍", "Came out right")}
      {b("usable", "🤷", "Usable, but not right")}
      {b("failed", "👎", "Didn't come out right")}
    </span>
  );
}

/** Why a print came out the way it did: quick reasons by cause, a note, and whether a fix is still owed. */
function PrintDetail(props: {
  p: PrintRec;
  groups: ReasonGroup[];
  media: MediaItem[];
  picUrl: Record<string, string>;
  liveEntry?: LiveEntry;
  onOpenLiveSettings?: () => void;
  canDownload: boolean;
  canDelete: boolean;
  onZoom: (src: string, alt: string) => void;
  onPlayTimelapse: (item: MediaItem) => void;
  onOpenMedia: (path: string) => void;
  onDownload: (path: string) => void;
  onDeleteMedia: (path: string) => Promise<void>;
  toggle: (key: string) => void;
  change: (patch: Parameters<typeof updatePrint>[1]) => void;
  judge: (p: PrintRec, v: Verdict) => void;
  onEditReasons: () => void;
}) {
  const r = props.p.record;
  const [note, setNote] = useState(r.note ?? "");
  const [confirmPath, setConfirmPath] = useState<string | null>(null);
  const [deletingPath, setDeletingPath] = useState<string | null>(null);
  const extra = (r.reasons ?? []).filter((k) => !props.groups.some((g) => g.id === reasonGroup(k) && g.items.includes(reasonWords(k))));
  const readyPics = props.media
    .filter((m) => m.kind !== "timelapse" && m.role !== "snapshot")
    .map((m) => ({ item: m, url: m.path ? props.picUrl[m.path] : undefined }))
    .filter((x): x is { item: MediaItem & { path: string }; url: string } => !!x.url && !!x.item.path);
  const snapPics = props.media
    .filter((m) => m.role === "snapshot")
    .map((m) => ({ item: m, url: m.path ? props.picUrl[m.path] : undefined }))
    .filter((x): x is { item: MediaItem & { path: string }; url: string } => !!x.url && !!x.item.path);
  const timelapses = props.media.filter((m) => m.kind === "timelapse" && !!m.path);
  const missingPic = readyPics.length === 0 && timelapses.length === 0 ? props.media.find((m) => m.role !== "snapshot" && !m.path && !!m.reason) : undefined;
  return (
    <div className="prints-detail">
      {(readyPics.length > 0 || timelapses.length > 0 || snapPics.length > 0) && (
        <div className="prints-detail-pics">
          {readyPics.map(({ item, url }) => (
            <div key={item.path} className="prints-detail-pic-wrap">
              <button
                type="button"
                className="prints-detail-pic"
                title="Click to open full size"
                onClick={() => props.onZoom(url, `${r.file} — finished print`)}
              >
                <img src={url} alt={`${r.file} — finished print`} />
              </button>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <button
                  type="button"
                  className="linkish small"
                  onClick={() => props.onOpenMedia(item.path)}
                >
                  Open in Media
                </button>
                {props.canDownload && (
                  <button
                    type="button"
                    className="linkish small"
                    onClick={() => props.onDownload(item.path)}
                  >
                    Download
                  </button>
                )}
                {props.canDelete && (
                  <button
                    type="button"
                    className="linkish small warn-text"
                    onClick={() => setConfirmPath(confirmPath === item.path ? null : item.path)}
                  >
                    Delete
                  </button>
                )}
              </div>
              {confirmPath === item.path && (
                <div className="notice error small" role="alert" style={{ marginTop: 4 }}>
                  Move this picture to Trash (30 days) and clear its link from this print?{" "}
                  <button
                    type="button"
                    className="btn small-btn danger"
                    disabled={deletingPath === item.path}
                    onClick={async () => {
                      setDeletingPath(item.path);
                      try {
                        await props.onDeleteMedia(item.path);
                        setConfirmPath(null);
                      } finally {
                        setDeletingPath(null);
                      }
                    }}
                  >
                    {deletingPath === item.path ? "Moving…" : "Move to Trash"}
                  </button>{" "}
                  <button type="button" className="btn small-btn" onClick={() => setConfirmPath(null)}>Cancel</button>
                </div>
              )}
            </div>
          ))}
          {snapPics.map(({ item, url }) => (
            <div key={item.path} className="prints-detail-pic-wrap">
              <button
                type="button"
                className="prints-detail-pic"
                title="Click to open full size"
                onClick={() => props.onZoom(url, `${r.file} — snapshot`)}
              >
                <img src={url} alt={`${r.file} — snapshot`} />
              </button>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <span className="small muted">Snapshot{item.progress != null ? ` · ${item.progress} %` : ""}{item.layer != null ? ` · layer ${item.layer}` : ""}</span>
                <button
                  type="button"
                  className="linkish small"
                  onClick={() => props.onOpenMedia(item.path)}
                >
                  Open in Media
                </button>
              </div>
            </div>
          ))}
          {timelapses.map((item) => {
            const thumb = item.last_frame || item.first_frame;
            const url = thumb ? props.picUrl[thumb] : undefined;
            return (
              <div key={item.path!} className="prints-detail-pic-wrap">
                <button
                  type="button"
                  className="prints-detail-pic prints-detail-tl"
                  title="Play timelapse"
                  onClick={() => props.onPlayTimelapse(item)}
                >
                  {url ? <img src={url} alt={`${r.file} — timelapse`} /> : <div className="media-thumb-ph" />}
                  <span className="tl-badge">
                    ▶ <span className="tl-badge-frames">{item.frame_count ?? 0} frames · </span>{timelapseDuration(item.frame_count, 15)}
                  </span>
                </button>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <button
                    type="button"
                    className="linkish small"
                    onClick={() => props.onOpenMedia(item.path!)}
                  >
                    Open in Media
                  </button>
                  {props.canDownload && item.video && (
                    <button
                      type="button"
                      className="linkish small"
                      onClick={() => props.onDownload(item.video!)}
                    >
                      Download
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {missingPic && (() => {
        const info = noPictureInfo(missingPic, props.liveEntry);
        return (
          <div className="small muted">
            {info.text}
            {missingPic.reason_detail && !info.needsSetup ? ` (${missingPic.reason_detail})` : ""}
            {info.needsSetup && props.onOpenLiveSettings && (
              <> <button type="button" className="linkish small" onClick={props.onOpenLiveSettings}>Live status settings</button></>
            )}
          </div>
        );
      })()}
      {r.timelapse_skipped && timelapses.length === 0 && (() => {
        const skip = printLogTimelapseSkippedText(r.timelapse_skipped, props.liveEntry, inHub);
        return (
          <div className="small muted">
            Timelapse skipped: {skip.text}
            {skip.needsSetup && props.onOpenLiveSettings && (
              <> <button type="button" className="linkish small" onClick={props.onOpenLiveSettings}>Live status settings</button></>
            )}
          </div>
        );
      })()}
      <div className="small muted">
        The printer says <b>{STATUS_LABEL[r.status]}</b>. Your verdict is yours alone: a print can finish perfectly and still be wrong.
      </div>
      {props.groups.map((g) => (
        <div key={g.id} className="prints-reasons">
          <span className="small prints-cause">{g.label}{g.fix ? " 🔧" : ""}</span>
          {g.items.map((it) => {
            const k = reasonKey(g.id, it);
            const on = r.reasons?.includes(k);
            return (
              <button key={k} className={`chip ${on ? "on" : ""}`} aria-pressed={on} onClick={() => props.toggle(k)}>
                {it}
              </button>
            );
          })}
        </div>
      ))}
      {extra.length > 0 && (
        <div className="prints-reasons">
          <span className="small prints-cause">Older reasons</span>
          {extra.map((k) => (
            <button key={k} className="chip on" onClick={() => props.toggle(k)}>{reasonWords(k)}</button>
          ))}
        </div>
      )}
      <div className="prints-grams row small">
        <label className="field" style={{ margin: 0 }}>
          Filament used (g)
          <input
            type="number" min={0} step="any" inputMode="decimal" style={{ width: 110 }}
            key={String(r.used_g_you)}
            defaultValue={r.used_g_you ?? ""}
            placeholder={r.used_g ? `${r.used_g} (printer)` : "unknown"}
            onBlur={(e) => {
              const v = e.target.value.trim();
              const n = v === "" ? undefined : Number(v);
              if (n !== undefined && !(Number.isFinite(n) && n >= 0)) return;
              if (n !== r.used_g_you) props.change({ used_g_you: n });
            }}
          />
        </label>
        {r.used_g_you !== 0 && <button className="btn small-btn" onClick={() => props.change({ used_g_you: 0 })} title="It stopped before any filament came out">Failed before printing: no filament</button>}
        {r.used_g_you !== undefined && <button className="linkish small" onClick={() => props.change({ used_g_you: undefined })}>Use the printer's number</button>}
      </div>
      {isRun(r) && (
        <div className="small muted prints-plan">
          {r.settled ? "Taken off the spools: " : "Will come off the spools when it ends: "}
          {r.plan.map((s, i) => (
            <span key={i} className="prints-plan-slot">
              <span className="live-swatch" style={{ background: s.color || "var(--line)" }} /> slot {s.slot + 1} · {(r.settled ? s.used_g : s.planned_g)?.toFixed(1) ?? "?"} g{s.spool ? "" : " (no spool linked)"}
            </span>
          ))}
        </div>
      )}
      <label className="field">
        Note
        <textarea rows={2} value={note} placeholder="What happened, what to change next time" onChange={(e) => setNote(e.target.value)} onBlur={() => note !== (r.note ?? "") && props.change({ note: note.trim() || undefined })} />
      </label>
      <div className="prints-detail-foot">
        {r.fix_needed ? (
          r.fixed ? (
            <span className="small">
              ✓ Fixed {showWhen(r.fixed)}{" "}
              <button className="linkish small" onClick={() => props.change({ fixed: undefined })}>Not fixed after all</button>
            </span>
          ) : (
            <span className="small">
              🔧 The model or its slicer settings need a fix before printing this again.{" "}
              <button className="btn small" onClick={() => props.change({ fixed: new Date().toISOString() })}>Mark fixed</button>
            </span>
          )
        ) : (
          <span className="small muted">Reasons marked 🔧 flag the file to fix; printing it again shows a reminder. They move onto the model once models live in SpoolBook.</span>
        )}
        <button className="linkish small" onClick={props.onEditReasons}>Edit reasons…</button>
      </div>
    </div>
  );
}

/** The quick reasons, editable for the whole library: one per line, per cause. */
function ReasonEditor(props: { groups: ReasonGroup[]; onSave: (g: ReasonGroup[]) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState(() => Object.fromEntries(props.groups.map((g) => [g.id, g.items.join("\n")])));
  const [busy, setBusy] = useState(false);
  return (
    <div className="prints-reason-editor">
      <h3>Quick reasons</h3>
      <div className="small muted">One per line. Shared by everyone using this library. Removing one keeps it on prints that already have it.</div>
      <div className="prints-reason-grid">
        {props.groups.map((g) => (
          <label key={g.id} className="field">
            {g.label}{g.fix ? " 🔧" : ""}
            <textarea rows={6} value={text[g.id]} onChange={(e) => setText({ ...text, [g.id]: e.target.value })} />
          </label>
        ))}
      </div>
      <span className="paper-printer-row">
        <button
          className="btn primary small"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await props.onSave(props.groups.map((g) => ({ ...g, items: [...new Set(text[g.id].split("\n").map((x) => x.trim()).filter(Boolean))] })));
            } finally {
              setBusy(false);
            }
          }}
        >
          Save
        </button>
        <button className="btn small" onClick={props.onClose}>Cancel</button>
      </span>
    </div>
  );
}
