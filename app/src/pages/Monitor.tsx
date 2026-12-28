import PageHelpLink from "../components/PageHelpLink";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FeedMap, type FeedGroup } from "../components/FeedMap";
import type { SpinDir } from "../feedInk.pure";
import { loadPrints } from "../prints";
import DemoCameraCanvas from "@demo-camera";
import { api, bridgePrinter, hubToken, inDemo, inHub, wallLink } from "../api";
import { qrSvgPath } from "../labels";
import type { CameraHealth, PlateWatch, QueuedJob, Companion, Feed, Live, LiveEntry, LiveSlot, LiveTimelapseStatus, PrinterJob, SlotMap } from "../types";
import TimelapsePlayer from "../components/TimelapsePlayer";
import { useWorkshop, type Workshop } from "../workshop";
import SpoolDetail from "../components/SpoolDetail";
import { left } from "../components/LoadedSpools";
import { enclosureOf, feedsOf, isAt, spoolColor, spoolNo, type SpoolRec } from "../spools";
import { enclosureTips } from "../drying";
import { labelOf, showCode } from "../labels";
import { isFavorite, toggleFavorite, touchPrinter } from "../printerPrefs";
import { deviceWorkflow } from "../workflow";
import { MaintenanceBadge } from "../components/lore/Tickets";
import { MaintenanceDueChip } from "../components/lore/Maintenance";
import { underMaintenance } from "../tickets";
import ZoomView from "../components/ZoomView";
import Icon from "../components/Icon";
import { useFullscreen } from "../fullscreen";
import StartPrint from "../components/StartPrint";
import { makePrintId, recordStart, type RunSlot } from "../printRuns";
import { fitOf } from "../printFit";
import { autoMapFilaments, evaluateSlicerPrint, nextPrintButtonLabel, queueStatusLabel, usableSlotsFor } from "../slicerPrint";
import { Arrange, Box, EnclosureTips, FeederEnv, type LoadedForDry, Fans, Panels, SlotSpool, TempChart, tempLabel, useTrend } from "../components/MonitorParts";
import { useFold, useLayout, useWide, type SectionId } from "../monitorLayout";
import { portal } from "../components/portal";
import { amountLeft, lowPct } from "../tools/smart";
import { channelsOf, gearLabel, nozzleOnHead, wearWarning } from "../gear";
import { WatchAlertCard, WatchBoxBody, WatchSummary, alertLabel, openAlert, useWatch } from "../components/CameraWatch";
import { nextStyle, saveOverlayPrefs, STYLE_LABEL, useOverlayPrefs, type OverlayPrefs, type OverlayStyle } from "../overlay";
import { useLoreContext } from "../loreContext";
import { capabilities, isActiveCompanion } from "../places.pure";
import { detailCameraNote, offlineStatusNote, partitionWallNoCamera, printerNeedsMessage, timelapseUnavailableText, watchInfoSkipReason } from "../printerNeeds.pure";

/** How often printers are read while a monitor view is on screen. */
const EVERY_MS = 3000;

/** The state in a few words: the printer's own stage while it prints ("Bed leveling"), else the state. */
export function stateText(l: Live): string {
  const busy = l.state === "printing" || l.state === "paused";
  return busy && l.stage ? l.stage : STATE_LABEL[l.state] ?? l.state;
}

/** Stages before the print proper, shown as getting ready. */
const PREP = /level|heat|calibrat|compensat|purg|clean|load|hom|scan|check|fetch|cool/i;

/**
 * The Status panel's headline and detail: the stage while it gets ready ("Bed leveling",
 * with the heaters it's waiting on), the percentage while it prints, and how it ended.
 */
export function statusOf(l: Live, opts?: { noLeft?: boolean }): { head: string; sub: string; kind: string } {
  const text = stateText(l);
  const prep = l.state === "printing" && !!l.stage && PREP.test(l.stage);
  const kind = prep ? "prep" : /paused/i.test(text) ? "paused" : l.state;
  const layer = l.layer !== undefined && l.layers ? `layer ${l.layer} of ${l.layers}` : "";
  const left = l.remaining_s !== undefined ? `${duration(l.remaining_s)} left` : "";
  if (prep) {
    const warming = l.temps.filter((t) => t.target && t.actual < t.target - 3).map((t) => `${short(t.name)} ${Math.round(t.actual)} → ${Math.round(t.target!)}°`);
    return { head: text, sub: warming.join(" · ") || l.message || "Getting ready", kind };
  }
  if (l.state === "printing") {
    return { head: l.progress !== undefined ? `${Math.round(l.progress * 100)}%` : text, sub: [l.stage && l.stage !== "Printing" ? l.stage : "Printing", layer, opts?.noLeft ? "" : left].filter(Boolean).join(" · "), kind };
  }
  if (l.state === "paused") return { head: text, sub: [l.message, layer].filter(Boolean).join(" · ") || "Waiting to resume", kind };
  if (l.state === "error") return { head: "Error", sub: l.message ?? l.problem ?? "", kind };
  if (l.state === "complete" || l.state === "cancelled") {
    const j = l.last_job;
    return { head: text, sub: [fileName(l.ended?.file ?? l.file), j?.print_s ? duration(j.print_s) : "", l.used_g ? `${l.used_g.toFixed(1)} g` : ""].filter(Boolean).join(" · "), kind };
  }
  if (l.state === "offline") return { head: "Offline", sub: l.problem ?? "", kind };
  return { head: text, sub: l.ended ? `Last: ${fileName(l.ended.file)}` : "No print", kind };
}

export const STATE_LABEL: Record<string, string> = {
  idle: "Idle",
  printing: "Printing",
  paused: "Paused",
  complete: "Finished",
  cancelled: "Cancelled",
  error: "Error",
  offline: "Can't reach it",
};

/** Busy printers first, then ones that need a look, then the rest. */
const ORDER: Record<string, number> = { printing: 0, paused: 1, error: 2, complete: 3, cancelled: 4, idle: 5, offline: 6 };
export const byActivity = (a: LiveEntry, b: LiveEntry) => (ORDER[a.live.state] ?? 9) - (ORDER[b.live.state] ?? 9) || a.nickname.localeCompare(b.nickname);

export function duration(s?: number): string {
  if (s === undefined || !isFinite(s)) return "";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${String(m % 60).padStart(2, "0")} min`;
}

function finishesAt(remaining?: number): string {
  if (remaining === undefined) return "";
  const t = new Date(Date.now() + remaining * 1000);
  const sameDay = t.toDateString() === new Date().toDateString();
  return t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + (sameDay ? "" : ` ${t.toLocaleDateString([], { weekday: "short" })}`);
}

/** "benchy.gcode" from "sub/folder/benchy.gcode". */
export const fileName = (f?: string) => f?.split("/").pop() ?? "";

const active = (l: Live) => l.state === "printing" || l.state === "paused";
const short = (n: string) => (n === "nozzle" ? "Nozzle" : n === "bed" ? "Bed" : n === "chamber" ? "Chamber" : n[0].toUpperCase() + n.slice(1));

/** Gives up on an answer that never comes (the phone slept with a request out). */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error("The printer took too long to answer.")), ms))]);
}

/**
 * Calls `run` now and every `everyMs` while the page is visible. Coming back
 * to the app (or the tab) runs it straight away and starts a fresh loop, so a
 * request lost while the phone slept never leaves the screen stale.
 */
export function usePoll(run: () => Promise<void>, everyMs: number, on: boolean, deps: unknown[]) {
  useEffect(() => {
    if (!on) return;
    let gen = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const loop = async (g: number) => {
      if (stopped || g !== gen) return;
      if (document.visibilityState === "visible") {
        try {
          await within(run(), Math.max(8000, everyMs * 3));
        } catch {
          /* `run` shows its own errors */
        }
      }
      if (!stopped && g === gen) timer = setTimeout(() => loop(g), everyMs);
    };
    const restart = () => {
      if (stopped || document.visibilityState !== "visible") return;
      if (timer) clearTimeout(timer);
      gen += 1;
      loop(gen);
    };
    restart();
    document.addEventListener("visibilitychange", restart);
    window.addEventListener("focus", restart);
    window.addEventListener("pageshow", restart);
    window.addEventListener("online", restart);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", restart);
      window.removeEventListener("focus", restart);
      window.removeEventListener("pageshow", restart);
      window.removeEventListener("online", restart);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, everyMs, ...deps]);
}

/**
 * Reads every watched printer every few seconds while `on` and the page is
 * visible. On a phone this goes through the Hub; printers are never reached directly.
 */
export function useLive(on = true): { list: LiveEntry[] | null; error: string | null; at: number } {
  const [list, setList] = useState<LiveEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  // One read at a time; the next waits for this one to finish.
  usePoll(async () => {
    try {
      const raw = await within(api.printersLive(), 10000);
      const plates: Record<string, PlateWatch | null> = {};
      await Promise.all(
        raw
          .filter((e) => e.live.state === "complete" || e.live.state === "cancelled")
          .map(async (e) => {
            plates[e.id] = await api.plateWatch(e.id).catch(() => null);
          }),
      );
      setList(settle(raw, deviceWorkflow().finished_min, Date.now(), plates));
      setAt(Date.now());
      setError(null);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  }, EVERY_MS, on, []);
  return { list, error, at };
}

const ENDED_KEY = "spoolbook.printers.ended";

/**
 * Printers (Klipper especially) keep saying "complete" until the next print
 * starts, which leaves the monitor saying Finished for days. This notes when
 * each print was first seen ending (per device) and, after `minutes`, shows
 * the printer as idle with the last print kept in `ended`.
 */
export function settle(list: LiveEntry[], minutes: number, now = Date.now(), plates?: Record<string, PlateWatch | null>): LiveEntry[] {
  let seen: Record<string, { key: string; at: string; ack?: boolean }> = {};
  try {
    seen = JSON.parse(localStorage.getItem(ENDED_KEY) ?? "{}");
  } catch {
    /* start fresh */
  }
  let changed = false;
  const out = list.map((e) => {
    const st = e.live.state;
    if (st !== "complete" && st !== "cancelled") {
      if ((st === "printing" || st === "paused") && seen[e.id]) {
        delete seen[e.id];
        changed = true;
      }
      return e;
    }
    const key = `${st}|${e.live.file ?? ""}`;
    if (seen[e.id]?.key !== key) {
      seen[e.id] = { key, at: e.at || new Date(now).toISOString() };
      changed = true;
    }
    const pw = plates?.[e.id] ?? undefined;
    const ended = { state: st, at: pw?.ended_at ?? seen[e.id].at, file: e.live.file };
    let old: boolean;
    if (seen[e.id].ack) {
      old = true;
    } else if (pw?.state === "clear") {
      old = true;
    } else if (pw?.state === "objects" || pw?.state === "waiting") {
      old = false;
    } else {
      old = minutes > 0 && now - Date.parse(ended.at) > minutes * 60000;
    }
    return { ...e, live: { ...e.live, ended, plate_watch: pw, ...(old ? { state: "idle" as const } : {}) } };
  });
  if (changed) {
    try {
      localStorage.setItem(ENDED_KEY, JSON.stringify(seen));
    } catch {
      /* private mode */
    }
  }
  return out;
}

/** "Bed cleared": shows the printer as idle now, on this device. Nothing is sent to the printer. */
export function acknowledgeEnded(id: string) {
  try {
    const seen = JSON.parse(localStorage.getItem(ENDED_KEY) ?? "{}");
    if (seen[id]) {
      seen[id].ack = true;
      localStorage.setItem(ENDED_KEY, JSON.stringify(seen));
    }
  } catch {
    /* private mode */
  }
}

/** "finished 2 h ago" for a printer back to idle after a print. */
export function endedLine(l: Live): string | null {
  if (!l.ended || l.state !== "idle") return null;
  const m = Math.max(0, Math.round((Date.now() - Date.parse(l.ended.at)) / 60000));
  const ago = m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
  return `Last print ${l.ended.state === "complete" ? "finished" : "cancelled"} ${ago}`;
}

/** "Updated 4 s ago", turning into a warning once reads stop coming in. */
export function Updated(props: { at: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  if (!props.at) return null;
  const s = Math.max(0, Math.round((Date.now() - props.at) / 1000));
  const stale = s > 15;
  return (
    <span className={`live-updated small ${stale ? "stale" : "muted"}`} title="When SpoolBook last heard from your printers">
      {stale ? "⚠ " : ""}Updated {s < 2 ? "just now" : s < 90 ? `${s} s ago` : `${Math.round(s / 60)} min ago`}
    </span>
  );
}

/** The monitor list's filter: what each choice keeps. */
const FILTERS: { id: string; label: string; keep: (l: Live) => boolean }[] = [
  { id: "all", label: "All", keep: () => true },
  { id: "busy", label: "Printing", keep: (l) => l.state === "printing" || l.state === "paused" },
  { id: "look", label: "Needs a look", keep: (l) => l.state === "error" || l.state === "paused" || l.state === "cancelled" },
  { id: "idle", label: "Idle", keep: (l) => l.state === "idle" || l.state === "complete" },
  { id: "offline", label: "Offline", keep: (l) => l.state === "offline" },
];

/**
 * Printer monitor (Scrying): compact cards for every printer with live status;
 * tap one for its own screen. Read-only.
 */
/** Saves a fresh camera picture to Media with role "snapshot". */
function SavePictureBtn(props: { printer: string }) {
  const ws = useWorkshop();
  const [busy, setBusy] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!savedPath) return;
    const t = window.setTimeout(() => setSavedPath(null), 6000);
    return () => window.clearTimeout(t);
  }, [savedPath]);
  if (wallLink || bridgePrinter) return null;
  const save = async (ev: React.MouseEvent) => {
    ev.stopPropagation();
    if (busy) return;
    setBusy(true);
    setErr(null);
    setSavedPath(null);
    try {
      const item = await api.mediaSnapshot(props.printer);
      setSavedPath(item.path ?? "");
    } catch (e) {
      setErr(String(e).replace(/^Error:\s*/, ""));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className="btn small-btn"
        disabled={busy}
        aria-label="Save picture"
        title="Save picture: a fresh one, maybe a moment later than on screen"
        onClick={save}
      >
        {busy ? "…" : <Icon name="camera" size={14} />}
      </button>
      {savedPath !== null && (
        <button
          type="button"
          className="btn small-btn"
          style={{ marginLeft: 4 }}
          title="Saved to Media. Open Media"
          onClick={(ev) => { ev.stopPropagation(); ws.go("media", savedPath || undefined); }}
        >
          Saved · Open
        </button>
      )}
      {err && <span className="small bad-text" role="alert" style={{ marginLeft: 4 }}>{err}</span>}
    </>
  );
}

export default function MonitorPage(props: { focus?: string }) {
  if (bridgePrinter) return <BridgeMonitor id={bridgePrinter} />;
  return <MonitorPages focus={props.focus} />;
}

/**
 * One printer's page for a slicer's Device tab: no menus, the monitor, and the
 * Start print card for a file the slicer just sent.
 */
function BridgeMonitor(props: { id: string }) {
  const ws = useWorkshop();
  const { list, error, at } = useLive();
  const entry = list?.find((e) => e.id === props.id);
  const printer = ws.companions.find((c) => c.record.id === props.id)?.record;
  return (
    <div className="bridge-page">
      <div className="page-head monitor-head">
        <h1>{printer?.nickname ?? "Printer"}</h1>
        <span style={{ flex: 1 }} />
        <Updated at={at} />
      </div>
      <div className="monitor">
        {error && <div className="notice error">{error}</div>}
        {!printer ? <div className="muted">{ws.companions.length ? "SpoolBook doesn't know this printer. Check the address in the slicer's printer settings." : "Loading…"}</div>
          : entry ? <Detail entry={entry} printer={printer} onSaved={ws.reload} openSent />
          : <div className="muted">Asking {printer.nickname}…</div>}
      </div>
    </div>
  );
}

function MonitorPages(props: { focus?: string }) {
  const ws = useWorkshop();
  const { list, error, at } = useLive();
  const [filter, setFilter] = useState("all");
  const [pageFull, setPageFull] = useFullscreen(wallLink);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (props.focus) touchPrinter(props.focus);
  }, [props.focus]);
  const watched = ws.companions.filter((c) => c.record.scrying && isActiveCompanion(c.record));
  const notWatched = ws.companions.filter((c) => !c.record.scrying && isActiveCompanion(c.record));
  const sorted = [...(list ?? [])].sort(byActivity);
  const focus = props.focus && watched.some((c) => c.record.id === props.focus) ? props.focus : undefined;
  const entry = focus ? list?.find((e) => e.id === focus) : undefined;
  const focusComp = focus ? watched.find((c) => c.record.id === focus)?.record : undefined;
  useLoreContext(focusComp ? { kind: "companion", id: focusComp.id, label: focusComp.nickname } : null);

  if (props.focus === WALL) return <Wall list={list} at={at} error={error} kiosk={pageFull} goKiosk={setPageFull} />;

  if (focus) {
    const printer = watched.find((c) => c.record.id === focus)!.record;
    return (
      <>
        <div className="page-head monitor-head">
          {watched.length > 1 && <button className="btn" onClick={() => ws.go("monitor")} aria-label="All watched printers">‹ All</button>}
          <select className="select monitor-switch" value={focus} onChange={(e) => ws.go("monitor", e.target.value)} aria-label="Printer">
            {[...watched].sort((a, b) => {
              const ea = list?.find((x) => x.id === a.record.id);
              const eb = list?.find((x) => x.id === b.record.id);
              return ea && eb ? byActivity(ea, eb) : a.record.nickname.localeCompare(b.record.nickname);
            }).map((c) => {
              const l = list?.find((x) => x.id === c.record.id)?.live;
              return <option key={c.record.id} value={c.record.id}>{c.record.nickname}{l ? ` · ${STATE_LABEL[l.state] ?? l.state}${l.state === "printing" && l.progress !== undefined ? ` ${Math.round(l.progress * 100)}%` : ""}` : ""}</option>;
            })}
          </select>
          {!pageFull && (
            <>
              <button className={`btn star ${isFavorite(focus) ? "on" : ""}`} aria-pressed={isFavorite(focus)} title="Favorite printers show first on Home (on this device)" onClick={() => { toggleFavorite(focus); redraw((x) => x + 1); }}>
                {isFavorite(focus) ? "★" : "☆"}
              </button>
              {underMaintenance(focus, ws.tickets) && <MaintenanceBadge />}
              <MaintenanceDueChip companionId={focus} />
            </>
          )}
          <span style={{ flex: 1 }} />
          {!pageFull && <Updated at={at} />}
          <button className="btn" onClick={() => setPageFull(!pageFull)} title="Fill the screen. Esc or Back to leave.">{pageFull ? "Exit" : "Full screen"}</button>
          {!pageFull && <button className="btn hide-phone" onClick={() => ws.go("my-printers", focus)}>Printer details</button>}
        </div>
        <div className="monitor">
          {error && <div className="notice error">{error}</div>}
          {entry ? <Detail key={focus} entry={entry} printer={printer} onSaved={ws.reload} /> : <div className="muted">Asking {printer.nickname}…</div>}
        </div>
      </>
    );
  }

  return (
    <>
      <div className="page-head">
        <h1>Printer monitor</h1>
        <PageHelpLink slug="printers-and-monitor" heading="printer-monitor" />
        <span className="muted small hide-phone">Live from your printers. Only reads; nothing here changes what a printer does.</span>
        <span style={{ flex: 1 }} />
        {!pageFull && <Updated at={at} />}
        {!pageFull && sorted.some((e) => e.live.camera) && <button className="btn" onClick={() => ws.go("monitor", WALL)} title="Every printer's camera on one screen">All cameras</button>}
        <button className="btn" onClick={() => setPageFull(!pageFull)} title="Fill the screen. Esc or Back to leave.">{pageFull ? "Exit" : "Full screen"}</button>
        {!pageFull && <button className="btn" onClick={() => ws.go("my-printers")}>My printers</button>}
      </div>
      <div className="monitor">
        {error && <div className="notice error">{error}</div>}
        {list === null && !error && watched.length > 0 && <div className="muted">Asking your printers…</div>}
        {watched.length === 0 && (
          <div className="empty">
            <p>No printers are set up for live status yet.</p>
            <p className="muted small">
              Open a printer in My printers, choose <b>Edit</b>, and under <b>Live status</b> pick how to read it. Klipper printers work now (including an Anycubic Kobra on Rinkhals);
              Bambu printers come next.
            </p>
            <button className="btn primary" onClick={() => ws.go("my-printers")}>Go to My printers</button>
          </div>
        )}
        {sorted.length > 2 && (
          <div className="seg monitor-filter" role="group" aria-label="Show">
            {FILTERS.map((f) => {
              const n = sorted.filter((e) => f.keep(e.live)).length;
              if (f.id !== "all" && !n && filter !== f.id) return null;
              return (
                <button key={f.id} className={filter === f.id ? "on" : ""} onClick={() => setFilter(f.id)}>
                  {f.label} {n}
                </button>
              );
            })}
          </div>
        )}
        <div className="monitor-grid">
          {sorted.filter((e) => (FILTERS.find((f) => f.id === filter) ?? FILTERS[0]).keep(e.live)).map((e) => (
            <CompactCard key={e.id} entry={e} onOpen={() => ws.go("monitor", e.id)} />
          ))}
        </div>
        {watched.length > 0 && notWatched.length > 0 && (
          <div className="muted small" style={{ marginTop: 16 }}>
            Not watched: {notWatched.map((c) => c.record.nickname).join(", ")}. Set up live status in each printer's Edit.
          </div>
        )}
      </div>
    </>
  );
}

/** One printer at a glance; tap for its screen. Also used on the phone's Home. */
export function CompactCard(props: { entry: LiveEntry; onOpen: () => void }) {
  const ws = useWorkshop();
  const { entry: e } = props;
  const l = e.live;
  const busy = active(l);
  const watchAlert = openAlert(useWatch(), e.id);
  const maint = underMaintenance(e.id, ws.tickets);
  return (
    <button className={`live-mini state-${l.state} ${watchAlert ? "watch-alarm" : ""}`} onClick={props.onOpen}>
      <span className="live-head">
        <b className="live-name">{e.nickname}</b>
        {maint && <MaintenanceBadge />}
        <MaintenanceDueChip companionId={e.id} />
        {watchAlert && <span className="watch-mini-label">{alertLabel(watchAlert)}</span>}
        <span className={`live-state ${l.state}`}>{stateText(l)}{busy && l.progress !== undefined ? ` ${Math.round(l.progress * 100)}%` : ""}</span>
      </span>
      {busy && (
        <>
          <span className="live-file small">{fileName(l.file)}</span>
          {l.progress !== undefined && <span className="live-bar"><span style={{ width: `${l.progress * 100}%` }} /></span>}
          <span className="live-facts small muted">
            {l.remaining_s !== undefined && <span>{duration(l.remaining_s)} left · done {finishesAt(l.remaining_s)}</span>}
            {l.layer !== undefined && l.layers ? <span>Layer {l.layer}/{l.layers}</span> : null}
          </span>
        </>
      )}
      {!busy && l.state !== "offline" && l.file && (l.state === "complete" || l.state === "cancelled" || l.state === "error") && <span className="live-file small muted">{fileName(l.file)}</span>}
      {(l.state === "complete" || l.state === "cancelled") && (l.plate_watch?.state === "objects" || l.plate_watch?.state === "waiting") && (
        <span className="plate-not-cleared small">Plate not cleared yet</span>
      )}
      {l.state === "offline" && <span className="small muted">{offlineStatusNote(e, inHub)}</span>}
      {endedLine(l) && <span className="live-file small muted">{endedLine(l)}</span>}
      {l.online && (
        <span className="live-mini-foot small">
          <span className="live-temps">
            {l.temps.map((t) => (
              <span key={t.name}><span className="muted">{short(t.name)[0]}</span> {Math.round(t.actual)}°</span>
            ))}
          </span>
          {l.slots.length > 0 && (
            <span className="live-dots" aria-label="Slots">
              {l.slots.map((s) => (
                <span key={s.index} className={`live-dot ${l.active_slot === s.index ? "on" : ""} slot-${s.status}`} style={{ background: s.status === "empty" ? "transparent" : s.color ?? "var(--line)" }} title={`${s.index + 1}: ${s.status === "empty" ? "empty" : [s.material, s.name].filter(Boolean).join(" ")}`} />
              ))}
            </span>
          )}
        </span>
      )}
    </button>
  );
}

/** One printer's screen: the camera area on top, then the job, temperatures, slots and recent prints. */
/** Whether a spool looks like what the printer says is loaded: same material and a close color. */
export function looksLike(slot: LiveSlot, material: string | undefined, hex: string | undefined): boolean {
  const norm = (m?: string) => (m ?? "").toUpperCase().replace(/[^A-Z]/g, "");
  const a = norm(slot.material), b = norm(material);
  if (a && b && !(a.startsWith(b) || b.startsWith(a))) return false;
  const rgb = (h?: string) => (h && /^#?[0-9a-f]{6}/i.test(h) ? [0, 2, 4].map((i) => parseInt(h.replace("#", "").slice(i, i + 2), 16)) : undefined);
  const x = rgb(slot.color), y = rgb(hex);
  if (!x || !y) return !!(a && b);
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 90;
}

/**
 * Which SpoolBook spool sits in each slot the printer reports. Slots go to the
 * printer's units in order (two AMS = 8 slots). A Bambu "External spool" goes to
 * the feed marked External port (several through a Y: the one picked on the
 * Monitor, else the only one whose spool matches), else the spool holder.
 */
export function slotSpools(ws: Workshop, printer: Companion, l: Live) {
  const feeds = feedsOf(printer);
  const units = feeds.filter((f) => f.kind === "unit");
  const holder = feeds.find((f) => f.kind === "holder");
  const marked = feeds.filter((f) => f.kind !== "unit" && f.ext_port);
  const extFeeds: Feed[] = marked.length ? marked : holder ? [holder] : [];
  const loadedIn = (f: Feed) => ws.spools.find((s) => !s.record.emptied && isAt(s.record, printer, f.id, 1));
  const looksLikeSpool = (slot: LiveSlot, sp: SpoolRec) => looksLike(slot, ws.reagentById.get(sp.record.reagent_id)?.reagent.material, spoolColor(ws.stash, sp.record).hex);
  const extSlot = l.slots.find((s) => s.unit === "External spool");
  const extMatches = extSlot && extSlot.status === "loaded" ? extFeeds.filter((f) => { const sp = loadedIn(f); return sp && looksLikeSpool(extSlot, sp); }) : [];
  const picked = extFeeds.find((f) => f.id === printer.ext_feed);
  const extFeed: Feed | undefined = extFeeds.length === 1 ? extFeeds[0] : picked ?? (extMatches.length === 1 ? extMatches[0] : undefined);
  const placeOf = (slot: LiveSlot): { feed: string; n: number } | undefined => {
    if (slot.unit === "External spool") return extFeed ? { feed: extFeed.id, n: 1 } : undefined;
    let i = slot.index;
    for (const u of units) {
      if (i < u.slots) return { feed: u.id, n: i + 1 };
      i -= u.slots;
    }
    return undefined;
  };
  const spoolIn = (slot: LiveSlot) => {
    const at = placeOf(slot);
    return at ? ws.spools.find((s) => !s.record.emptied && isAt(s.record, printer, at.feed, at.n)) : undefined;
  };
  // The head a slot feeds (from 1): its feed's head, or the slot's own on a box split across heads.
  const headOf = (slot: LiveSlot): number => {
    const heads = Math.max(1, printer.heads ?? 1);
    const at = placeOf(slot);
    const f = at && feeds.find((x) => x.id === at.feed);
    return Math.min(heads, Math.max(1, (f && (f.slot_heads?.[at!.n - 1] ?? f.head)) || 1));
  };
  /** A warning when the slot's filament would wear the nozzle on its head, if you've said which nozzle it is. */
  const nozzleWarning = (slot: LiveSlot, material?: string, abrasive?: boolean): string | undefined => {
    const cat = printer.catalog_id ? ws.catalog?.printers.find((p) => p.id === printer.catalog_id) : undefined;
    const head = headOf(slot);
    return wearWarning(material, abrasive, nozzleOnHead(printer, cat, head), (printer.heads ?? 1) > 1 ? head : undefined);
  };
  return { extFeeds, extFeed, loadedIn, looksLikeSpool, spoolIn, headOf, nozzleWarning };
}

function Detail(props: { entry: LiveEntry; printer: Companion; onSaved: () => void; openSent?: boolean }) {
  const ws = useWorkshop();
  const { entry, printer } = props;
  const l = entry.live;
  // What the picture area shows. The camera if there is one, else the file's picture.
  const [view, setView] = useState<"camera" | "file" | "off">(() => (l.camera ? "camera" : l.thumbnail ? "file" : "off"));
  const [img, setImg] = useState<string | null>(null);
  const [imgError, setImgError] = useState<string | null>(null);
  const [lightError, setLightError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<PrinterJob[] | null>(null);
  const busy = active(l);

  useEffect(() => {
    setImg(null);
    setImgError(null);
    if (view !== "file") return;
    let stop = false;
    api.printerThumbnail(entry.id).then((t) => !stop && (t ? setImg(t) : setImgError("The file has no picture."))).catch((e) => !stop && setImgError(String(e).replace(/^Error: /, "")));
    return () => { stop = true; };
  }, [view, entry.id, l.file]);

  // The camera. On a phone through the Hub it's the printer's live stream (a continuous
  // MJPEG feed the Hub passes on); anywhere else, or if the stream won't start, a new
  // picture as soon as the last one has arrived. Nothing runs while the page is hidden.
  const [streamOk, setStreamOk] = useState(true);
  const [seen, setSeen] = useState(() => document.visibilityState === "visible");
  const [seenN, setSeenN] = useState(0);
  useEffect(() => {
    const f = () => {
      const v = document.visibilityState === "visible";
      setSeen(v);
      if (v) setSeenN((n) => n + 1);
    };
    document.addEventListener("visibilitychange", f);
    return () => document.removeEventListener("visibilitychange", f);
  }, []);
  // A printer with no stream is asked again now and then (a camera that was off may be on).
  useEffect(() => {
    if (streamOk) return;
    const t = setTimeout(() => setStreamOk(true), 60000);
    return () => clearTimeout(t);
  }, [streamOk]);
  const streaming = inHub && view === "camera" && streamOk && seen;
  const streamUrl = streaming ? `/camera/${encodeURIComponent(entry.id)}/stream?t=${encodeURIComponent(hubToken() ?? "")}&n=${seenN}` : null;
  const shown = streamUrl ?? img;
  usePoll(async () => {
    try {
      setImg(await within(api.printerCamera(entry.id), 8000));
      setImgError(null);
    } catch (e) {
      setImgError(String(e).replace(/^Error: /, ""));
    }
  }, 400, !inDemo && view === "camera" && !(inHub && streamOk), [entry.id]);

  const [cleared, setCleared] = useState(false);
  const [spoolOpen, setSpoolOpen] = useState<string | null>(null);
  // Printing and job control: each command asks first.
  const [starting, setStarting] = useState(false);
  // The printer's queue: files from a slicer, a watch folder or SpoolBook. In the
  // slicer's Device tab (openSent) the Start print card opens for a newly sent file.
  const [queue, setQueue] = useState<QueuedJob[]>([]);
  const [queueOpen, setQueueOpen] = useState<QueuedJob | null>(null);
  const [queueOpenReason, setQueueOpenReason] = useState<string | undefined>(undefined);
  const [queueOpenFocus, setQueueOpenFocus] = useState(false);
  const [queueBusy, setQueueBusy] = useState(false);
  const queueSeen = useRef<Set<string> | null>(null);
  const canPrint = l.control === "anycubic" || l.control === "bambu";
  const usable = usableSlotsFor(l);
  const maint = underMaintenance(entry.id, ws.tickets);
  const downTicket = ws.tickets.find((t) => t.record.companion === entry.id && t.record.status === "open" && t.record.down)?.record;
  const maintTip = `This printer is under maintenance${downTicket ? ` (ticket: ${downTicket.title})` : ""}. Resolve the ticket or untick 'down' first.`;
  const [ask, setAsk] = useState<"pause" | "resume" | "stop" | null>(null);
  const [jobBusy, setJobBusy] = useState(false);
  const [jobNote, setJobNote] = useState<string | null>(null);
  const [tlSkipped, setTlSkipped] = useState<string | null>(null);
  const autoStartQueued = async (job: QueuedJob, mapped: Record<number, number>) => {
    const { spoolIn } = slotSpools(ws, printer, l);
    const sm: SlotMap[] = [];
    const plan: RunSlot[] = [];
    for (const f of job.file.filaments) {
      const slot = usable.find((s) => s.index === mapped[f.index]);
      if (!slot || slot.status !== "loaded") {
        setQueueOpen(job);
        setQueueOpenReason(`Slot ${f.index + 1} is empty`);
        setQueueOpenFocus(false);
        return;
      }
      const sp = spoolIn(slot);
      sm.push({
        paint_index: f.index,
        slot: slot.index,
        paint_color: f.color || slot.color || "#808080",
        slot_color: slot.color || f.color || "#808080",
        material: f.material || slot.material || "PLA",
      });
      plan.push({
        index: f.index,
        slot: slot.index,
        ...(sp ? { spool: sp.record.id } : {}),
        ...(f.material ? { material: f.material } : {}),
        ...(f.color ? { color: f.color } : {}),
        ...(f.grams !== undefined ? { planned_g: f.grams } : {}),
        ...(f.meters !== undefined ? { planned_m: f.meters } : {}),
      });
    }
    let savedOpts: { timelapse?: boolean; spoolbookTimelapse?: boolean; ai?: boolean; level?: boolean; resonance?: boolean; flow?: boolean } = {};
    try {
      savedOpts = JSON.parse(localStorage.getItem(`spoolbook.print.opts.${entry.id}`) ?? "{}");
    } catch {
      savedOpts = {};
    }
    const watchInfo = await api.printerWatchInfo(entry.id).catch(() => null);
    const wantSbTl = l.camera ? (savedOpts.spoolbookTimelapse ?? !!watchInfo?.timelapse_default) : false;
    const name = job.file.name.replace(/\.gcode\.3mf$|\.3mf$|\.gcode$/i, "");
    const startIso = new Date().toISOString();
    const printId = makePrintId(printer.id, startIso);
    setQueueBusy(true);
    setJobNote(null);
    try {
      await api.queueStart({
        id: entry.id,
        job: job.job,
        map: sm,
        timelapse: (l.control === "bambu" || l.control === "anycubic") ? !!savedOpts.timelapse : false,
        ...(l.camera ? { spoolbook_timelapse: wantSbTl } : {}),
        print_id: printId,
        ai_detect: !!savedOpts.ai,
        auto_leveling: savedOpts.level ?? true,
        vibration_compensation: !!savedOpts.resonance,
        flow_calibration: !!savedOpts.flow,
        name,
      });
      const skipReason = wantSbTl && watchInfo
        ? (watchInfoSkipReason(watchInfo, entry.nickname, inHub) ?? undefined)
        : undefined;
      setTlSkipped(skipReason ?? null);
      await recordStart(printer.id, name, plan, job.file.total_g, undefined, { id: printId, start: startIso, timelapse_skipped: skipReason }).catch(() => {});
      setJobNote(`Started ${name}.`);
    } catch (e) {
      const msg = String(e).replace(/^Error: /, "");
      setQueueOpen(job);
      setQueueOpenReason(msg);
      setQueueOpenFocus(false);
    } finally {
      setQueueBusy(false);
      loadQueue();
    }
  };
  const loadQueue = async () => {
    const q = await api.printerQueue(entry.id).catch(() => null);
    if (!q) return;
    setQueue(q);
    const before = queueSeen.current;
    queueSeen.current = new Set(q.map((j) => j.job));
    const fresh = before ? q.find((j) => !before.has(j.job) && !j.choices) : undefined;
    if (fresh && props.openSent) {
      const decision = evaluateSlicerPrint({
        job: fresh,
        live: l,
        printer,
        mode: printer.slicer_print_mode ?? "ask",
        maint,
      });
      if (decision.action === "auto_start") {
        void autoStartQueued(fresh, decision.map);
      } else {
        setQueueOpen(fresh);
        setQueueOpenReason(decision.reason);
        setQueueOpenFocus(decision.focusStart);
      }
    }
  };
  usePoll(loadQueue, 4000, canPrint, [entry.id]);
  /** "Plate cleared, start next" / "Start next": starts the first queued file when slots match. */
  const startNext = async () => {
    if (maint) return;
    const next = queue[0];
    if (!next) return;
    const c = next.choices;
    const missing = c?.args.map.filter((m) => !l.slots.some((s) => s.index === m.slot && s.status === "loaded")) ?? [];
    acknowledgeEnded(entry.id);
    setCleared(true);
    if (!c) {
      const mapped = autoMapFilaments(next.file.filaments, usable);
      const fit = fitOf(next.file, printer);
      if (mapped.exact && fit.ok && l.online) {
        await autoStartQueued(next, mapped.map);
        return;
      }
      setQueueOpen(next);
      setQueueOpenReason(fit.ok ? mapped.reason : fit.text);
      setQueueOpenFocus(false);
      return;
    }
    if (missing.length) {
      // A slot it needs is empty now: check it on the card.
      setQueueOpen(next);
      setQueueOpenReason(`Slot ${missing[0].slot + 1} is empty`);
      setQueueOpenFocus(false);
      return;
    }
    setQueueBusy(true);
    setJobNote(null);
    try {
      const startIso = new Date().toISOString();
      const printId = makePrintId(printer.id, startIso);
      await api.queueStart({ id: entry.id, job: next.job, ...c.args, print_id: printId });
      await recordStart(printer.id, c.name, c.plan, c.total_g, undefined, { id: printId, start: startIso }).catch(() => {});
      setJobNote(`Started ${c.name}.`);
    } catch (e) {
      setJobNote(String(e).replace(/^Error: /, ""));
    } finally {
      setQueueBusy(false);
      loadQueue();
    }
  };
  const [tl, setTl] = useState<LiveTimelapseStatus | null>(null);
  const [tlThumb, setTlThumb] = useState<string | null>(null);
  const [tlBusy, setTlBusy] = useState(false);
  const [tlError, setTlError] = useState<string | null>(null);
  const [tlPlayerOpen, setTlPlayerOpen] = useState(false);
  const loadTl = async () => {
    const s = await api.mediaTimelapseLive(entry.id).catch(() => null);
    setTl(s);
  };
  usePoll(loadTl, 4000, busy && !inDemo, [entry.id]);
  useEffect(() => {
    if (!busy) {
      setTl(null);
      setTlThumb(null);
      setTlError(null);
      setTlSkipped(null);
      setTlPlayerOpen(false);
    }
  }, [busy, entry.id]);
  useEffect(() => {
    const path = tl?.last_frame;
    if (!path) {
      setTlThumb(null);
      return;
    }
    let stop = false;
    api.mediaPicture(path).then((u) => !stop && setTlThumb(u)).catch(() => {});
    return () => { stop = true; };
  }, [tl?.last_frame]);
  const controlTimelapse = async (action: "start" | "stop") => {
    setTlBusy(true);
    setTlError(null);
    try {
      const next = await api.mediaTimelapseControl(entry.id, action);
      setTl(next);
    } catch (e) {
      setTlError(String(e).replace(/^Error: /, ""));
    } finally {
      setTlBusy(false);
    }
  };
  useEffect(() => setAsk(null), [l.state]);
  const runJob = async (action: "pause" | "resume" | "stop") => {
    setJobBusy(true);
    setJobNote(null);
    try {
      await api.printerJob(entry.id, action);
      setJobNote(action === "pause" ? "Pausing…" : action === "resume" ? "Resuming…" : "Stopping…");
      setAsk(null);
    } catch (e) {
      setJobNote(String(e).replace(/^Error: /, ""));
    } finally {
      setJobBusy(false);
    }
  };
  // The light as switched here, until the next poll says otherwise.
  const [lightNow, setLightNow] = useState<boolean | undefined>(undefined);
  const [lightBusy, setLightBusy] = useState(false);
  const [full, setFull] = useState(false);
  useEffect(() => setLightNow(undefined), [l.light]);
  const light = lightNow ?? l.light;
  useEffect(() => setCleared(false), [entry.id, l.state]);

  useEffect(() => {
    if (!l.online) return;
    let stop = false;
    // The printer's own history, else what SpoolBook's print log kept for it.
    const fromLog = () =>
      loadPrints()
        .then((all) =>
          all
            .map((p) => p.record)
            .filter((p) => p.companion === printer.id)
            .sort((a, b) => b.start.localeCompare(a.start))
            .slice(0, 8)
            .map((p): PrinterJob => ({ id: p.id, file: p.file, status: p.status === "printing" ? "in_progress" : p.status, end: p.end ? Date.parse(p.end) / 1000 : undefined, print_s: p.print_s, used_g: p.used_g_you ?? p.used_g, used_mm: p.used_mm }) as PrinterJob),
        )
        .catch(() => [] as PrinterJob[]);
    api.printerHistory(entry.id, 8)
      .catch(() => [] as PrinterJob[])
      .then((j) => (j.length ? j : fromLog()))
      .then((j) => !stop && setJobs(j));
    return () => { stop = true; };
  }, [entry.id, printer.id, l.online, l.state]);

  // Which SpoolBook spool sits in each slot the printer reports: the printer's first unit (ACE, AMS).
  // Slots past the first unit's go to the next unit (two AMS = 8 slots); a Bambu "External spool" is the spool holder.
  const { extFeeds, extFeed, loadedIn, looksLikeSpool, spoolIn, nozzleWarning } = slotSpools(ws, printer, l);
  const overlay = useOverlayPrefs();
  const [extBusy, setExtBusy] = useState(false);
  const pickExt = async (f: Feed) => {
    const stored = ws.companions.find((c) => c.record.id === printer.id);
    if (!stored) return;
    setExtBusy(true);
    try {
      const updated = { ...stored.record, ext_feed: f.id } as Companion;
      const saved = await api.saveRecord("companion", updated, stored.path, stored.version);
      ws.patchRecord("companion", saved);
    } finally {
      setExtBusy(false);
    }
  };
  const nameOf = (id: string) => {
    const r = ws.reagentById.get(id)?.reagent;
    return r ? `${r.brand} ${r.name}` : id;
  };

  const [layout, setLayout] = useLayout();
  const [arranging, setArranging] = useState(false);
  const [isOpen, setOpen] = useFold(entry.id);
  const trend = useTrend(entry.id, l);
  const wide = useWide();
  // The phone's slim status bar shows once the Print box has scrolled out of sight.
  const jobRef = useRef<HTMLDivElement>(null);
  const [jobAway, setJobAway] = useState(false);
  useEffect(() => {
    const el = jobRef.current;
    if (!el || typeof IntersectionObserver === "undefined") { setJobAway(false); return; }
    const io = new IntersectionObserver(([e]) => setJobAway(!e.isIntersecting && e.boundingClientRect.top < 0));
    io.observe(el);
    return () => io.disconnect();
  });
  // Slots by the unit that feeds them (ACE 1, ACE 2, AMS, spool holder), in the printer's order.
  const groups: [string, LiveSlot[]][] = [];
  for (const s of l.slots) {
    const u = s.unit ?? "";
    const g = groups.find(([k]) => k === u);
    if (g) g[1].push(s);
    else groups.push([u, [s]]);
  }
  // Printers don't report a live retracting/unloading state yet; FeedMap and SlotSpool
  // accept `reverse` so spin and dash flow can run backwards once live state exposes it.
  const retracting = false;
  const slotTile = (s: LiveSlot, spin?: SpinDir) => {
    const sp = spoolIn(s);
    const c = sp ? spoolColor(ws.stash, sp.record) : undefined;
    const pct = sp ? amountLeft(sp.record).pct : s.remain_pct;
    const feeding = l.state === "printing" && l.active_slot === s.index;
    const btn = (
      <button key={s.index} className={`live-slot ${sp ? "tappable" : ""} ${l.active_slot === s.index ? "on" : ""} slot-${s.status}`} disabled={!sp} onClick={() => sp && setSpoolOpen(sp.record.id)} title={sp ? "Open this spool" : [s.vendor, s.name, s.material].filter(Boolean).join(" ") || undefined}>
        <span className="live-slot-n">{s.unit === "External spool" ? "Ext" : s.index + 1}</span>
        {s.status === "empty" ? (
          <span className="slot-spool-empty" aria-label="Empty" />
        ) : (
          <SlotSpool color={c ?? { name: s.material ?? "Filament", hex: s.color ?? null }} fill={pct !== undefined ? pct / 100 : undefined} feeding={feeding} spin={spin} reverse={retracting} strand={false} title={pct !== undefined ? `About ${Math.round(pct)}% left` : "How much is left isn't known"} />
        )}
        <span className="live-slot-text">
          <span>
            {s.status === "empty" ? "Empty" : s.material ?? "Loaded"}
            {s.status === "loaded" && (sp ? <span className="muted"> · {left(sp)}</span> : s.remain_pct !== undefined ? <span className="muted"> · {Math.round(s.remain_pct)}% left</span> : null)}
            {feeding && <span className="mon-tag">feeding</span>}
          </span>
          {sp ? (
            <>
              <span className="muted small">{nameOf(sp.record.reagent_id)} {sp.record.color}</span>
              <span className="muted small">{(() => { const lb = labelOf(ws.labels, { kind: "spool", id: sp.record.id }); return lb ? showCode(lb.record.id) : `#${spoolNo(sp.record)}`; })()}</span>
            </>
          ) : s.status === "loaded" ? (
            <>
              {s.name && <span className="muted small">{s.name}</span>}
              <span className="muted small">{s.unit === "External spool" && extFeeds.length > 1 && !extFeed ? "Which feed is it on?" : "Not linked to a spool in SpoolBook"}</span>
            </>
          ) : null}
          {sp && s.status === "loaded" && s.unit === "External spool" && !looksLikeSpool(s, sp) && (
            <span className="small warn-text">The printer's External spool setting doesn't match this spool. Update it on the printer so it prints with the right settings.</span>
          )}
        </span>
      </button>
    );
    if (s.unit !== "External spool" || extFeeds.length < 2) return btn;
    return (
      <div key={s.index} className="live-ext">
        {btn}
        <label className="feedmap-ext-pick">
          <span className="muted">Feeding from</span>
          <select value={extFeed?.id ?? ""} disabled={extBusy} onChange={(e) => { const f = extFeeds.find((x) => x.id === e.target.value); if (f) pickExt(f); }} aria-label="Which feed goes into the external spool input">
            {!extFeed && <option value="">Choose…</option>}
            {extFeeds.map((f) => {
              const fsp = loadedIn(f);
              return <option key={f.id} value={f.id}>{f.name}{fsp ? ` · ${nameOf(fsp.record.reagent_id)} ${fsp.record.color}` : ""}</option>;
            })}
          </select>
        </label>
      </div>
    );
  };

  // What a dryer needs to know about each loaded slot: its material and the maker's drying figures.
  const loadedForDry = (slots: LiveSlot[]): LoadedForDry[] =>
    slots.filter((s) => s.status === "loaded").map((s) => {
      const sp = spoolIn(s);
      const rg = sp ? ws.reagentById.get(sp.record.reagent_id)?.reagent : undefined;
      return { slot: s.index, material: rg?.material ?? s.material, ...(rg?.drying?.max_c != null ? { max_c: rg.drying.max_c } : {}), ...(rg?.drying?.temp ? { maker: { name: `${rg.brand} ${rg.name}`, temp: rg.drying.temp, hours: rg.drying.hours } } : {}) };
    });
  // Enclosed printers: tips for what's printing (the feeding slot), else for what's loaded.
  const enclosed = (enclosureOf(printer, ws.catalog) ?? (l.temps.some((t) => t.name === "chamber") ? "enclosed" : "open")) !== "open";
  const feedingSlot = busy && l.active_slot !== undefined ? l.slots.find((s) => s.index === l.active_slot) : undefined;
  const tips = enclosed && l.online
    ? enclosureTips(feedingSlot ? [feedingSlot.material] : l.slots.filter((s) => s.status === "loaded").map((s) => s.material), busy ? l.temps.find((t) => t.name === "chamber")?.actual : undefined)
    : [];
  const section = (id: SectionId): ReactNode => {
    const box = (title: ReactNode, body: ReactNode, summary?: ReactNode) => (
      <Box key={id} title={title} open={isOpen(id)} onToggle={(o) => setOpen(id, o)} summary={summary}>{body}</Box>
    );
    switch (id) {
      case "enclosure":
        if (!tips.length) return null;
        return box("Enclosure tips", <EnclosureTips tips={tips} />, <span className="muted">{tips[0].kind === "closed" ? "Keep it closed" : tips[0].kind === "vent" ? "Let it breathe" : "Chamber warm"}</span>);
      case "job": {
        if (!l.online && !l.file) return null;
        const st = statusOf(l, { noLeft: true });
        return box(
          "Print",
          <div className="live-job" ref={jobRef}>
            <div className={`mon-status status-${st.kind}`} role="status" aria-live="polite">
              <span className="status-dot" aria-hidden />
              <b className="mon-status-head">{st.head}</b>
              {st.sub && <span className="mon-status-sub">{st.sub}</span>}
            </div>
            {busy && l.progress !== undefined && (
              <span className="mon-march" role="progressbar" aria-label="Progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(l.progress * 100)}>
                <span style={{ width: `${l.progress * 100}%` }} />
              </span>
            )}
            {l.file && <div className="live-file" title={fileName(l.file)}><b>{fileName(l.file)}</b></div>}
            {l.options && l.options.length > 0 && (
              <div className="live-options small" title="What the printer says this print runs with">
                <span className="muted">Printer confirmed:</span>
                {l.options.map((o) => <span key={o.name} className={o.on ? "on" : "off"}>{o.on ? "✓" : "✕"} {o.name}</span>)}
              </div>
            )}
            {busy && (
              <div className="live-stats">
                {l.remaining_s !== undefined && <div><b>{duration(l.remaining_s)}</b><span>left, about {finishesAt(l.remaining_s)}</span></div>}
                {l.elapsed_s !== undefined && <div><b>{duration(l.elapsed_s)}</b><span>printing</span></div>}
                {l.used_g !== undefined && <div><b>{l.used_g.toFixed(1)} g</b><span>{l.total_g ? `of ${l.total_g.toFixed(0)} g` : "used"}</span></div>}
              </div>
            )}
            {!inDemo && busy && tl && (() => {
              const modeLabel = tl.style_used === "steady"
                ? "steady (per layer)"
                : tl.style_used === "interval_fallback"
                ? "interval (no layer info)"
                : tl.pacing === "layer"
                ? "per layer"
                : tl.interval_secs
                ? `every ${tl.interval_secs} s`
                : "interval";
              const reasonText = entry.needs || !l.online
                ? (timelapseUnavailableText(entry, tl.reason, tl.cannot_start_reason, inHub) ?? "couldn't start")
                : (tl.reason_detail || (
                    tl.reason === "no_camera" ? "no camera"
                    : tl.reason === "low_space" ? "low disk space"
                    : tl.reason === "camera_failed" ? "camera couldn't be read"
                    : tl.reason ?? "couldn't start"
                  ));
              const cannotStartText = timelapseUnavailableText(entry, tl.reason, tl.cannot_start_reason, inHub);
              const frameLabel = `${tl.frame_count} ${tl.frame_count === 1 ? "frame" : "frames"}`;
              let statusText: string;
              if (tl.state === "recording") {
                const lightLabel =
                  tl.light_overridden
                    ? ""
                    : tl.light_mode === "per_frame"
                      ? "light on for frames"
                      : tl.light_mode === "whole_print"
                        ? "light on for print"
                        : "";
                const phaseLabel = tl.finishing ? "finishing" : "";
                statusText = [`Recording`, frameLabel, modeLabel, lightLabel, phaseLabel].filter(Boolean).join(" · ");
              } else if (tl.state === "waiting_first_layer") {
                statusText = "Waiting for first layer";
              } else if (tl.state === "stopped") {
                statusText = tl.frame_count > 0 ? `Stopped · ${frameLabel}` : "Stopped";
              } else if (tl.state === "failed") {
                statusText = `Couldn't start: ${reasonText}`;
              } else {
                statusText = "Off";
              }
              const isRec = tl.state === "recording" || tl.state === "waiting_first_layer";
              const canPreview = tl.frame_count > 0 && !!tl.sidecar_path;
              return (
                <div className="mon-tl-row small">
                  {tlThumb && (
                    <button
                      type="button"
                      className="mon-tl-thumb"
                      disabled={!canPreview}
                      onClick={() => canPreview && setTlPlayerOpen(true)}
                      title={canPreview ? "Open timelapse so far" : undefined}
                    >
                      <img src={tlThumb} alt="Latest timelapse frame" />
                    </button>
                  )}
                  <div className="mon-tl-info">
                    <div><b>Timelapse:</b> {statusText}</div>
                    {!isRec && tlSkipped && <div className="muted">Timelapse skipped: {tlSkipped}</div>}
                    {!isRec && !tlSkipped && !tl.can_start && cannotStartText && (
                      <div className="muted">
                        {cannotStartText}
                        {entry.needs && !inHub && (
                          <> <button type="button" className="linkish small" onClick={() => ws.go("my-printers", `${entry.id}:live`)}>Live status settings</button></>
                        )}
                      </div>
                    )}
                    {tlError && <div className="bad-text">{tlError}</div>}
                  </div>
                  <div className="mon-tl-actions">
                    {canPreview && !tlThumb && (
                      <button type="button" className="btn small-btn" onClick={() => setTlPlayerOpen(true)}>
                        Watch
                      </button>
                    )}
                    {!wallLink && (isRec ? (
                      <button
                        type="button"
                        className="btn small-btn"
                        disabled={tlBusy}
                        onClick={() => controlTimelapse("stop")}
                      >
                        {tlBusy ? "Stopping…" : "Stop recording"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn small-btn"
                        disabled={tlBusy || !tl.can_start}
                        title={!tl.can_start ? (tl.cannot_start_reason ?? undefined) : "Start recording a timelapse for this print"}
                        onClick={() => controlTimelapse("start")}
                      >
                        {tlBusy ? "Starting…" : "Start recording"}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>,
          <span className="muted">{[st.head, l.file ? fileName(l.file) : ""].filter(Boolean).join(" · ")}</span>,
        );
      }
      case "panels":
        if (!l.online || !l.temps.length) return null;
        return box(
          "Temperatures",
          <Panels l={l} trend={trend} lines={layout.lines} />,
          <span className="mon-mini">
            {l.temps.map((t) => <span key={t.name}>{tempLabel(t.name)} {Math.round(t.actual)}°</span>)}
          </span>,
        );
      case "chart":
        if (!l.online || !l.temps.length) return null;
        return box("Temperature chart", <TempChart trend={trend} />);
      case "watch":
        return box("Camera watch", <WatchBoxBody printer={entry.id} nickname={entry.nickname} liveEntry={entry} />, <WatchSummary printer={entry.id} liveEntry={entry} />);
      case "fans":
        if (!l.fans?.length) return null;
        return box(
          "Fans",
          <Fans fans={l.fans} printerId={entry.id} canSet={!!l.control} />,
          <span className="mon-mini">{l.fans.map((f) => <span key={f.id}>{f.name} {Math.round(f.pct)}%</span>)}</span>,
        );
      case "feeders": {
        if (!l.slots.length) return null;
        const dots = (slots: LiveSlot[]) => <span className="live-dots">{slots.map((s) => <span key={s.index} className="live-dot" style={{ background: s.status === "empty" ? "transparent" : s.color ?? "var(--line)" }} />)}</span>;
        const heads = Math.max(1, printer.heads ?? 1);
        const nozzleTemps = l.temps.filter((t) => t.name.startsWith("nozzle"));
        const feedGroups: FeedGroup[] = groups.map(([unit, slots], i) => {
          const feeder = l.feeders?.find((f) => f.unit === unit);
          const name = unit === "External spool" ? "Spool holder" : unit || "Slots";
          const feedRec = printer.feeds?.[i];
          const caps = feedRec
            ? capabilities(printer, feedRec, {
                tickets: ws.tickets.map((t) => t.record),
                storageUnits: ws.catalog?.storage_units,
              })
            : undefined;
          return {
            key: name,
            name,
            head: Math.min(heads, feedRec?.head ?? 1),
            slots: slots.map((s) => s.index),
            env: feeder ? (
              <FeederEnv
                f={feeder}
                printerId={entry.id}
                canDry={l.control === "anycubic"}
                loaded={loadedForDry(slots)}
                dryDisabledReason={caps?.disabled.dry?.reason}
                maxDryC={caps?.max_dry_c}
              />
            ) : undefined,
          };
        });
        const colors: Record<number, string> = {};
        for (const s of l.slots) {
          if (s.status !== "loaded") continue;
          const sp = spoolIn(s);
          colors[s.index] = (sp ? spoolColor(ws.stash, sp.record).hex : undefined) ?? s.color ?? "#9a9a9a";
        }
        return box(
          "Filament",
          <FeedMap
            groups={feedGroups}
            nozzles={Array.from({ length: heads }, (_, i) => {
              const t = nozzleTemps[i];
              const gear = nozzleOnHead(printer, printer.catalog_id ? ws.catalog?.printers.find((p) => p.id === printer.catalog_id) : undefined, i + 1);
              const mm = gear?.size;
              return { label: heads > 1 ? `Nozzle ${i + 1}` : "Nozzle", actual: t?.actual, target: t?.target, size: mm ? String(mm).replace(/^0\./, ".") : undefined, about: gear ? gearLabel(gear) : undefined, temp: !t ? "—" : heads > 1 ? `${Math.round(t.actual)}${t.target ? `→${Math.round(t.target)}` : ""}°${t.target ? "" : " off"}` : `${Math.round(t.actual)}°${t.target ? ` → ${Math.round(t.target)}°` : " · off"}` };
            })}
            active={l.active_slot}
            loaded={l.nozzle_slots}
            channels={heads === 1 ? channelsOf(printer) : undefined}
            warn={[
              heads === 1 && channelsOf(printer) ? sharedHeatWarning(l.slots.filter((s) => s.status === "loaded").map((s) => { const sp = spoolIn(s); const rg = sp ? ws.reagentById.get(sp.record.reagent_id)?.reagent : undefined; return { material: rg?.material ?? s.material, temp: rg?.nozzle_temp }; })) : undefined,
              ...new Set(l.slots.filter((s) => s.status === "loaded").map((s) => { const sp = spoolIn(s); const rg = sp ? ws.reagentById.get(sp.record.reagent_id)?.reagent : undefined; return nozzleWarning(s, rg?.material ?? s.material, rg?.abrasive); })),
            ].filter(Boolean).join(" ") || undefined}
            activeNozzle={l.active_nozzle}
            oneHead={printer.head_kind === "dual"}
            feeding={l.state === "printing"}
            reverse={retracting}
            fills={Object.fromEntries(l.slots.map((s) => { const sp = spoolIn(s); const pct = sp ? amountLeft(sp.record).pct : s.remain_pct; return [s.index, pct === undefined ? undefined : pct / 100]; }))}
            colors={colors}
            tile={(i, _side, spin) => { const s = l.slots.find((x) => x.index === i); return s ? slotTile(s, spin) : null; }}
          />,
          dots(l.slots),
        );
      }
      case "recent":
        if (!l.online) return null;
        return box(
          "Recent prints",
          <div className="live-jobs small">
            {jobs === null && <span className="muted">Loading…</span>}
            {jobs?.length === 0 && <span className="muted">No prints yet, in the printer's history or SpoolBook's print log.</span>}
            {jobs?.map((j) => (
              <div key={j.id} className="live-jobrow">
                <span className={`live-jobstatus ${j.status}`}>{j.status === "completed" ? "✓" : j.status === "in_progress" ? "…" : "✕"}</span>
                <span className="live-file" title={j.file}>{fileName(j.file)}</span>
                <span className="muted">{j.end ? new Date(j.end * 1000).toLocaleDateString([], { month: "short", day: "numeric" }) : ""}</span>
                <span className="muted">{duration(j.print_s)}</span>
                <span className="muted">{j.used_g !== undefined ? `${j.used_g.toFixed(1)} g` : j.used_mm !== undefined ? `${(j.used_mm / 1000).toFixed(1)} m` : ""}</span>
              </div>
            ))}
          </div>,
        );
    }
    return null;
  };
  // Wide screens: the filament and fans sit under the camera, the rest beside it.
  const visible = layout.order.filter((id) => !layout.hidden.includes(id));
  const underCamera: SectionId[] = wide ? visible.filter((id) => id === "feeders" || id === "fans") : [];
  // Phones: the Print box (status, progress) sits right under the camera.
  const jobFirst = !wide && visible.includes("job");
  const rightIds = visible.filter((id) => !underCamera.includes(id) && !(jobFirst && id === "job"));

  return (
    <div className="live-detail">
      <div className="live-screen">
        <div className="live-picture">
          {view === "off" ? (
            <span className="live-picture-note">
              {detailCameraNote(entry, inHub)}
            </span>
          ) : inDemo && view === "camera" && l.camera ? (
            <DemoCameraCanvas printerId={entry.id} nickname={entry.nickname} live={l} />
          ) : shown ? (
            <img src={shown} alt={view === "camera" ? `${entry.nickname} camera` : fileName(l.file)} onError={() => streamUrl && setStreamOk(false)} />
          ) : (
            <span className="live-picture-note">{imgError ?? (view === "camera" ? "Starting the camera…" : "Loading the picture…")}</span>
          )}
          <span className={`live-state live-picture-state ${l.state}`}>{STATE_LABEL[l.state] ?? l.state}</span>
            <CameraHealthDot id={entry.id} active={!inDemo && view === "camera" && l.camera} />
        </div>
        <WatchAlertCard printer={entry.id} />
        <div className="live-picture-row">
        <div className="seg live-picture-pick" role="tablist" aria-label="Picture">
          {l.camera && <button role="tab" aria-selected={view === "camera"} className={view === "camera" ? "on" : ""} onClick={() => setView("camera")}>Camera</button>}
          {l.file && <button role="tab" aria-selected={view === "file"} className={view === "file" ? "on" : ""} onClick={() => setView("file")}>File picture</button>}
          <button role="tab" aria-selected={view === "off"} className={view === "off" ? "on" : ""} onClick={() => setView("off")}>Off</button>
        </div>
        {view === "camera" && l.camera && <SavePictureBtn printer={entry.id} />}
        {(shown || (inDemo && view === "camera" && l.camera)) && view !== "off" && (
          <button className="btn small-btn" title="Full screen (pinch or scroll to zoom)" aria-label="Full screen" onClick={() => setFull(true)}>⛶</button>
        )}
        {full && (shown || (inDemo && view === "camera" && l.camera)) && (
          <ZoomView
            src={shown ?? ""}
            alt={view === "camera" ? `${entry.nickname} camera` : fileName(l.file)}
            onClose={() => setFull(false)}
            media={inDemo && view === "camera" ? <DemoCameraCanvas printerId={entry.id} nickname={entry.nickname} live={l} fullscreen /> : undefined}
          >
            {view === "camera" && <CameraOverlay entry={entry} printer={printer} style={overlay.camera} prefs={overlay} />}
            {view === "camera" && l.camera && (
              <div style={{ position: "fixed", left: "max(12px, env(safe-area-inset-left))", bottom: "max(12px, env(safe-area-inset-bottom))", zIndex: 1003, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <SavePictureBtn printer={entry.id} />
              </div>
            )}
          </ZoomView>
        )}
        {light !== undefined && (
          <button
            className={`btn small-btn live-light ${light ? "on" : ""}`}
            disabled={lightBusy}
            aria-pressed={light}
            title={`Light: ${light ? "on" : "off"} (click to switch)`}
            onClick={async () => {
              setLightBusy(true);
              setLightError(null);
              try {
                setLightNow(await api.printerLight(entry.id, !light));
              } catch (e) {
                setLightError(String(e).replace(/^Error:\s*/, ""));
              } finally {
                setLightBusy(false);
              }
            }}
          >
            💡
          </button>
        )}
        </div>
        {lightError && <div className="small bad-text" role="alert" style={{ marginTop: 4 }}>{lightError}</div>}
        {underCamera.length > 0 && <div className="mon-under">{underCamera.map(section)}</div>}
      </div>

      <div className="live-info">
        {jobFirst && section("job")}
        {!wide && busy && jobAway && (
          <div className="mon-sticky" role="status">
            <b>{l.progress !== undefined ? `${Math.round(l.progress * 100)}%` : STATE_LABEL[l.state]}</b>
            {l.progress !== undefined && <span className="mon-march" aria-hidden><span style={{ width: `${l.progress * 100}%` }} /></span>}
            <span className="muted">{[l.layer !== undefined && l.layers ? `${l.layer}/${l.layers}` : "", l.remaining_s !== undefined ? `${duration(l.remaining_s)} left` : ""].filter(Boolean).join(" · ")}</span>
          </div>
        )}
        <div className="muted small">{[l.model, entry.host].filter(Boolean).join(" · ")}</div>
        {(entry.needs || l.problem) && (
          <div className="notice small">
            {offlineStatusNote(entry, inHub)}
            {entry.needs && !inHub && (
              <>
                {" "}
                <button type="button" className="btn small-btn" onClick={() => ws.go("my-printers", `${entry.id}:live`)}>
                  Live status settings
                </button>
              </>
            )}
          </div>
        )}
        {endedLine(l) && <div className="small muted">{endedLine(l)}{l.ended?.file ? `: ${fileName(l.ended.file)}` : ""}</div>}
        {(l.state === "complete" || l.state === "cancelled") && (
          <div className="row" style={{ gap: 8, alignItems: "center" }}>
            <button className="btn" onClick={() => { acknowledgeEnded(entry.id); setCleared(true); }} disabled={cleared} title="Show this printer as idle now. Nothing is sent to the printer.">
              {cleared ? "Cleared" : "Bed cleared"}
            </button>
            <span className="small muted">
              {l.plate_watch?.state === "objects" || l.plate_watch?.state === "waiting"
                ? "Plate not cleared yet."
                : "Back to Idle on its own after the time set in Device Settings › Scanning and labels."}
            </span>
          </div>
        )}
        {l.message && l.state !== "offline" && <div className={`small ${l.state === "error" ? "bad-text" : "muted"}`}>{l.message}</div>}

        {queue.length > 0 && (
          <div className="mon-queue" role="status">
            <div className="mon-queue-head">
              <b>Queue</b> <span className="muted small">{queue.length} waiting</span>
              <span style={{ flex: 1 }} />
              {!busy && l.online && (
                <>
                  {maint && <MaintenanceBadge title={maintTip} />}
                  <button
                    className="btn small-btn primary"
                    disabled={queueBusy || maint}
                    onClick={startNext}
                    title={maint ? maintTip : l.plate_watch?.state === "clear" ? "Plate check says the plate is clear. Starts the first queued file." : "Starts the first file with the slots and options chosen for it. Only press it once the plate is clear."}
                  >
                    {nextPrintButtonLabel({
                      queueBusy,
                      state: l.state,
                      plateWatchState: l.plate_watch?.state,
                      hasReadyNext: queueStatusLabel(queue[0], usable) === "ready",
                    })}
                  </button>
                </>
              )}
            </div>
            {queue.map((j, i) => {
              const qStatus = queueStatusLabel(j, usable);
              return (
              <div key={j.job} className="mon-queue-row">
                <span className="mon-queue-n">{i + 1}</span>
                <span className="mon-queue-name" title={j.file.name}>{(j.choices?.name || j.file.name).replace(/\.gcode\.3mf$|\.3mf$|\.gcode$/i, "")}</span>
                <span className="small muted">{[j.from?.replace(/ → .*$/, ""), qStatus].filter(Boolean).join(" · ")}</span>
                <button className="btn small-btn" onClick={() => { setQueueOpen(j); setQueueOpenReason(undefined); setQueueOpenFocus(false); }}>{j.choices ? "Edit" : "Set up"}…</button>
                <button className="btn small-btn" disabled={queueBusy} onClick={async () => { await api.queueRemove(entry.id, j.job).catch(() => {}); loadQueue(); }} title="Take it out of the queue">Remove</button>
              </div>
            );})}
          </div>
        )}
        {l.online && (
          <div className="live-controls">
            {(l.control === "anycubic" || l.control === "bambu") && !inHub && (
              <button
                className={`btn ${busy ? "" : "primary"}`}
                disabled={!busy && maint}
                onClick={() => setStarting(true)}
                title={!busy && maint ? maintTip : busy ? "Choose a file and its slots now; it waits in the queue" : undefined}
              >
                {busy ? "Queue a file…" : "Print a file…"}
              </button>
            )}
            {busy && !ask && l.control && (
              <>
                {l.state === "paused" ? (
                  <button className="btn" disabled={jobBusy} onClick={() => setAsk("resume")}>Resume</button>
                ) : (
                  <button className="btn" disabled={jobBusy} onClick={() => setAsk("pause")}>Pause</button>
                )}
                <button className="btn danger" disabled={jobBusy} onClick={() => setAsk("stop")}>Stop</button>
              </>
            )}
            {ask && (
              <div className="live-ask" role="alertdialog" aria-label="Confirm">
                <span>{ask === "stop" ? `Stop the print on ${entry.nickname}? It can't be picked up again.` : ask === "pause" ? `Pause ${entry.nickname}?` : `Resume ${entry.nickname}?`}</span>
                <button className={`btn ${ask === "stop" ? "danger" : "primary"}`} disabled={jobBusy} onClick={() => runJob(ask)}>{jobBusy ? "Sending…" : ask === "stop" ? "Yes, stop" : ask === "pause" ? "Pause" : "Resume"}</button>
                <button className="btn" disabled={jobBusy} onClick={() => setAsk(null)}>{ask === "stop" ? "Keep printing" : "Cancel"}</button>
              </div>
            )}
            {jobNote && <span className="small muted">{jobNote}</span>}
          </div>
        )}
        {starting && <StartPrint onMonitor entry={entry} printer={printer} onClose={() => setStarting(false)} onStarted={(m) => setJobNote(m)} />}
        {queueOpen && (
          <StartPrint onMonitor key={queueOpen.job} entry={entry} printer={printer} pending={queueOpen} autoReason={queueOpenReason} focusStart={queueOpenFocus} onClose={() => { setQueueOpen(null); setQueueOpenReason(undefined); setQueueOpenFocus(false); loadQueue(); }} onDiscarded={loadQueue} onStarted={(m) => { setJobNote(m); loadQueue(); }} />
        )}

        {arranging && <Arrange layout={layout} onChange={setLayout} onClose={() => setArranging(false)} />}
        {spoolOpen && <SpoolDetail id={spoolOpen} onClose={() => setSpoolOpen(null)} />}
        {tlPlayerOpen && tl && (tl.folder || tl.sidecar_path) && (
          <TimelapsePlayer
            item={{
              kind: "timelapse",
              role: "timelapse",
              path: tl.folder ?? tl.sidecar_path ?? null,
              companion: entry.id,
              file: l.file,
              status: tl.state === "stopped" ? "stopped" : "recording",
              taken_at: tl.started_at ?? new Date().toISOString(),
              frame_count: tl.frame_count,
              interval_secs: tl.interval_secs ?? undefined,
              last_frame: tl.last_frame ?? undefined,
            }}
            title={l.file ? fileName(l.file) : entry.nickname}
            subtitle={`${entry.nickname} · ${tl.frame_count} ${tl.frame_count === 1 ? "frame" : "frames"} so far`}
            onClose={() => setTlPlayerOpen(false)}
          />
        )}
        {rightIds.map(section)}
        {!arranging && <button className="btn small-btn mon-arrange-btn" onClick={() => setArranging(true)}>Arrange…</button>}
      </div>
    </div>
  );
}

export { channelsOf } from "../gear";

/** Filaments that sit in one heated nozzle together must print at a temperature they share. */
export function sharedHeatWarning(loaded: { material?: string; temp?: { min?: number; max?: number } }[]): string | undefined {
  const ranges = loaded.filter((x) => x.temp?.min && x.temp?.max) as { material?: string; temp: { min: number; max: number } }[];
  if (ranges.length < 2) return undefined;
  const lo = Math.max(...ranges.map((x) => x.temp.min));
  const hi = Math.min(...ranges.map((x) => x.temp.max));
  if (lo <= hi) return undefined;
  const names = [...new Set(ranges.map((x) => x.material).filter(Boolean))];
  return `${names.join(", ") || "These filaments"} share one heated nozzle but have no temperature in common (needs ${lo}° and at most ${hi}°).`;
}

/** The monitor's "All cameras" screen (the multiviewer). */
export const WALL = "~cameras";
const WALL_ORDER_KEY = "spoolbook.wall.order";
const WALL_SNAP_KEY = "spoolbook.wall.snapshots";

function readPref<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}
function writePref(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* private mode */
  }
}

/** Columns for n tiles: 1, 2, 2x2, 3x2, 3x3, then 4 wide. */
const wallCols = (n: number) => (n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4);

/** Wall layouts: how many tiles a page holds, and its columns. "10" = 8 small on top, 2 big below. */
const LAYOUTS: { id: string; label: string; per: number; cols: number }[] = [
  { id: "auto", label: "Fit all", per: 0, cols: 0 },
  { id: "1", label: "1", per: 1, cols: 1 },
  { id: "2", label: "2", per: 2, cols: 2 },
  { id: "4", label: "4 (2×2)", per: 4, cols: 2 },
  { id: "6", label: "6 (3×2)", per: 6, cols: 3 },
  { id: "9", label: "9 (3×3)", per: 9, cols: 3 },
  { id: "16", label: "16 (4×4)", per: 16, cols: 4 },
  { id: "10", label: "8 + 2 big", per: 8, cols: 4 },
];
const WALL_LAYOUT_KEY = "spoolbook.wall.layout";
const WALL_BIG_KEY = "spoolbook.wall.big";
const WALL_CYCLE_KEY = "spoolbook.wall.cycle";

/** layout and page from a "#wall&layout=9&page=2" address, so a page can be bookmarked. */
function wallHash(): { layout?: string; page?: number } {
  if (typeof location === "undefined" || !location.hash.startsWith("#wall")) return {};
  const q = new URLSearchParams(location.hash.slice(1));
  const page = Number(q.get("page"));
  return { layout: q.get("layout") ?? undefined, page: page > 0 ? page : undefined };
}

/**
 * Every printer with a camera in one grid, each with its status on top.
 * Through the Hub each tile is the live stream (the Hub pulls each camera once
 * however many screens watch); on the desktop, or with "Snapshots" on for a
 * slow link, each tile is a picture every few seconds. Read-only.
 */
function Wall(props: { list: LiveEntry[] | null; at: number; error: string | null; kiosk: boolean; goKiosk: (on: boolean) => void }) {
  const ws = useWorkshop();
  const [order, setOrder] = useState<string[]>(() => readPref(WALL_ORDER_KEY, []));
  const [snaps, setSnaps] = useState<boolean>(() => readPref(WALL_SNAP_KEY, false));
  const { kiosk, goKiosk } = props;
  const [share, setShare] = useState(false);
  const [big, setBig] = useState<string | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [layoutId, setLayoutId] = useState<string>(() => wallHash().layout ?? readPref(WALL_LAYOUT_KEY, "auto"));
  const [page, setPage] = useState<number>(() => wallHash().page ?? 1);
  const [bigs, setBigs] = useState<[string | null, string | null]>(() => readPref(WALL_BIG_KEY, [null, null]));
  const [cycle, setCycle] = useState<number>(() => readPref(WALL_CYCLE_KEY, 0));
  const layout = LAYOUTS.find((x) => x.id === layoutId) ?? LAYOUTS[0];
  const cams = (props.list ?? []).filter((e) => e.live.camera);
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? 1000 : i;
  };
  const tiles = [...cams].sort((a, b) => rank(a.id) - rank(b.id) || byActivity(a, b));
  const pages = layout.per ? Math.max(1, Math.ceil(tiles.length / layout.per)) : 1;
  const pageNow = Math.min(page, pages);
  const shown = big ? tiles.filter((t) => t.id === big) : layout.per ? tiles.slice((pageNow - 1) * layout.per, pageNow * layout.per) : tiles;
  const spotlight = layout.id === "10" && !big;
  // The two big viewers of "8 + 2 big": what was sent there, else the first cameras.
  const bigIds = spotlight ? ([0, 1] as const).map((i) => (bigs[i] && tiles.some((t) => t.id === bigs[i]) ? bigs[i] : tiles[i]?.id ?? null)) : [];
  const sendBig = (i: 0 | 1, id: string) => {
    const next: [string | null, string | null] = [...bigs] as [string | null, string | null];
    next[i] = id;
    setBigs(next);
    writePref(WALL_BIG_KEY, next);
  };
  const pickLayout = (id: string) => {
    setLayoutId(id);
    setPage(1);
    writePref(WALL_LAYOUT_KEY, id);
  };
  const turn = (d: number) => setPage((p) => ((Math.min(p, pages) - 1 + d + pages) % pages) + 1);
  // In a browser the address follows the layout and page, so each page can be bookmarked.
  useEffect(() => {
    if (!inHub) return;
    history.replaceState(null, "", `${location.pathname}#wall&layout=${layout.id}&page=${pageNow}`);
  }, [layout.id, pageNow]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input, select, textarea")) return;
      if (e.key === "ArrowRight") turn(1);
      if (e.key === "ArrowLeft") turn(-1);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages]);
  // Turn the pages by themselves, for a wall nobody touches.
  useEffect(() => {
    if (!cycle || pages < 2) return;
    const t = setInterval(() => turn(1), cycle * 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cycle, pages]);
  const { needsSetup, offline, noCamera } = partitionWallNoCamera(props.list ?? []);

  const moveTo = (id: string, before: string) => {
    if (id === before) return;
    const ids = tiles.map((t) => t.id).filter((x) => x !== id);
    ids.splice(ids.indexOf(before), 0, id);
    setOrder(ids);
    writePref(WALL_ORDER_KEY, ids);
  };


  const live = inHub && !snaps;
  const tileFor = (e: LiveEntry, extra: { className?: string; onPick?: () => void; onPickRight?: () => void } = {}) => (
          <WallTile
            key={`${extra.className ?? ""}${e.id}`}
            entry={e}
            printer={ws.companions.find((c) => c.record.id === e.id)?.record}
            prefs={prefs}
            live={live}
            every={every}
            dragging={drag === e.id}
            className={extra.className}
            compact={(layout.id === "10" && !extra.className) || layout.id === "16"}
            onPick={extra.onPick}
            onPickRight={extra.onPickRight}
            onOpen={() => ws.go("monitor", e.id)}
            onBig={() => setBig(big ? null : e.id)}
            onDragStart={() => setDrag(e.id)}
            onDragEnd={() => setDrag(null)}
            onDropHere={() => drag && moveTo(drag, e.id)}
          />
        );
  const prefs = useOverlayPrefs();

  // More tiles = a slower picture each, so a weak computer or link keeps up.
  const every = shown.length > 4 ? 3000 : shown.length > 1 ? 1500 : 800;

  // Full screen, the wall is lifted out of the page (like the full-screen camera), so the
  // app's top bar and tab bar can't sit over it.
  const view = (
    <div className={`wall ${kiosk ? "wall-kiosk" : ""}`}>
      {!kiosk && (
        <div className="page-head monitor-head">
          <button className="btn" onClick={() => (big ? setBig(null) : ws.go("monitor"))} aria-label="Back">‹ {big ? "All cameras" : "Monitor"}</button>
          <h1>All cameras</h1>
          <span style={{ flex: 1 }} />
          <Updated at={props.at} />
          {inHub && (
            <label className="small wall-snaps" title="A picture every few seconds instead of live video: easier on a slow link, like away from home">
              <input type="checkbox" checked={snaps} onChange={(e) => { setSnaps(e.target.checked); writePref(WALL_SNAP_KEY, e.target.checked); }} /> Snapshots
            </label>
          )}
          <select className="select" value={layout.id} onChange={(e) => pickLayout(e.target.value)} aria-label="Layout" title="How many cameras on a page">
            {LAYOUTS.map((x) => (
              <option key={x.id} value={x.id}>{x.label}</option>
            ))}
          </select>
          {pages > 1 && (
            <select className="select" value={cycle} onChange={(e) => { setCycle(Number(e.target.value)); writePref(WALL_CYCLE_KEY, Number(e.target.value)); }} aria-label="Turn pages" title="Turn the pages by themselves">
              <option value={0}>Pages: by hand</option>
              <option value={15}>Next page every 15 s</option>
              <option value={30}>Every 30 s</option>
              <option value={60}>Every minute</option>
            </select>
          )}
          {!inHub && !inDemo && <button className="btn" onClick={() => setShare(true)} title="A link that opens this wall on a TV, a Raspberry Pi or any browser">Link for another screen</button>}
          <button className="btn" onClick={() => goKiosk(true)} title="Fill the screen, for a spare monitor. Esc to leave.">Full screen</button>
        </div>
      )}
      {share && <WallLink hash={`layout=${layout.id}&page=${pageNow}`} onClose={() => setShare(false)} />}
      {kiosk && <button className="btn small-btn wall-exit" onClick={() => goKiosk(false)} aria-label="Leave full screen">✕</button>}
      {props.error && <div className="notice error">{props.error}</div>}
      {props.list === null && !props.error && <div className="muted">Asking your printers…</div>}
      {props.list !== null && tiles.length === 0 && needsSetup.length === 0 && offline.length === 0 && (
        <div className="empty"><p>None of your watched printers has a camera SpoolBook can show.</p></div>
      )}
      <div className={`wall-grid ${spotlight ? "wall-spotlight" : ""}`} style={{ ["--wall-cols" as string]: String(big ? 1 : layout.cols || wallCols(shown.length)) }}>
        {shown.map((e) => tileFor(e, spotlight ? { onPick: () => sendBig(0, e.id), onPickRight: () => sendBig(1, e.id) } : {}))}
        {spotlight &&
          bigIds.map((id, i) => {
            const e = tiles.find((t) => t.id === id);
            return e ? tileFor(e, { className: `wall-big wall-big-${i}` }) : <div key={`big${i}`} className={`wall-tile wall-big wall-big-${i}`}><span className="wall-note">Click a camera to show it here{i ? " (right-click)" : ""}</span></div>;
          })}
      </div>
      {pages > 1 && !big && (
        <div className={`wall-pager ${kiosk ? "wall-pager-kiosk" : ""}`}>
          <button className="btn small-btn" onClick={() => turn(-1)} aria-label="Previous page">‹</button>
          <span className="small">Page {pageNow} of {pages}</span>
          <button className="btn small-btn" onClick={() => turn(1)} aria-label="Next page">›</button>
        </div>
      )}
      {!kiosk && !big && needsSetup.map((e) => (
        <div key={e.id} className="muted small">
          {printerNeedsMessage(e.nickname, e.needs!, inHub)}.
          {!inHub && (
            <>
              {" "}
              <button type="button" className="btn small-btn" onClick={() => ws.go("my-printers", `${e.id}:live`)}>
                Live status settings
              </button>
            </>
          )}
        </div>
      ))}
      {!kiosk && !big && offline.length > 0 && (
        <div className="muted small">Not connected: {offline.map((e) => e.nickname).join(", ")}.</div>
      )}
      {!kiosk && !big && noCamera.length > 0 && (
        <div className="muted small">No camera: {noCamera.map((e) => e.nickname).join(", ")}.</div>
      )}
      {!kiosk && !big && tiles.length > 1 && (
        <div className="muted small">
          Drag a tile to move it. Double-click a tile to show just that one; click its name for the printer's own screen.
          {spotlight ? " Click a small tile to show it in the left big viewer, right-click (or long-press) for the right one." : ""}
          {pages > 1 ? " ← and → turn the pages." : ""}
        </div>
      )}
    </div>
  );
  return kiosk ? portal(view) : view;
}

function WallTile(props: {
  entry: LiveEntry;
  printer?: Companion;
  prefs: OverlayPrefs;
  live: boolean;
  every: number;
  dragging: boolean;
  className?: string;
  compact?: boolean;
  /** "8 + 2 big": a click sends this camera to the left big viewer, a right-click to the right one. */
  onPick?: () => void;
  onPickRight?: () => void;
  onOpen: () => void;
  onBig: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDropHere: () => void;
}) {
  const { entry: e } = props;
  const l = e.live;
  const [img, setImg] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [streamOk, setStreamOk] = useState(true);
  const [seen, setSeen] = useState(() => document.visibilityState === "visible");
  const [seenN, setSeenN] = useState(0);
  useEffect(() => {
    const f = () => {
      const v = document.visibilityState === "visible";
      setSeen(v);
      if (v) setSeenN((n) => n + 1);
    };
    document.addEventListener("visibilitychange", f);
    return () => document.removeEventListener("visibilitychange", f);
  }, []);
  useEffect(() => {
    if (streamOk) return;
    const t = setTimeout(() => setStreamOk(true), 60000);
    return () => clearTimeout(t);
  }, [streamOk]);
  const streaming = props.live && streamOk && seen && l.online;
  const url = streaming ? `/camera/${encodeURIComponent(e.id)}/stream?t=${encodeURIComponent(hubToken() ?? "")}&n=${seenN}` : null;
  usePoll(async () => {
    try {
      setImg(await within(api.printerCamera(e.id), 8000));
      setProblem(null);
    } catch (err) {
      setProblem(String(err).replace(/^Error: /, ""));
    }
  }, props.every, !inDemo && !streaming && l.online, [e.id]);
  const pic = url ?? img;
  // Small tiles (8 + 2 big, 16 to a page) start with the minimal overlay so the picture shows.
  const ws = useWorkshop();
  const style: OverlayStyle = props.prefs.tiles[e.id] ?? (props.compact && props.prefs.wall === "full" ? "minimal" : props.prefs.wall);
  const watchAlert = openAlert(useWatch(), e.id);
  const maint = underMaintenance(e.id, ws.tickets);
  const alarm = l.state === "error" || l.state === "paused" || !!watchAlert;
  return (
    <div
      className={`wall-tile state-${l.state} ${alarm ? "alarm" : ""} ${watchAlert ? "watch-alarm" : ""} ${props.dragging ? "dragging" : ""} ${props.className ?? ""} ${props.onPick ? "pickable" : ""}`}
      onClick={props.onPick}
      onContextMenu={props.onPickRight ? (ev) => { ev.preventDefault(); props.onPickRight!(); } : undefined}
      draggable
      onDragStart={(ev) => { ev.dataTransfer.effectAllowed = "move"; props.onDragStart(); }}
      onDragEnd={props.onDragEnd}
      onDragOver={(ev) => ev.preventDefault()}
      onDrop={(ev) => { ev.preventDefault(); props.onDropHere(); }}
      onDoubleClick={props.onBig}
    >
      {inDemo && l.online ? (
        <DemoCameraCanvas printerId={e.id} nickname={e.nickname} live={l} compact={props.compact} />
      ) : pic ? (
        <img src={pic} alt={`${e.nickname} camera`} draggable={false} onError={() => url && setStreamOk(false)} />
      ) : (
        <span className="wall-note">{!l.online ? (offlineStatusNote(e, inHub) ?? "Not connected") : problem ?? "Starting the camera…"}</span>
      )}
      <CameraOverlay entry={e} printer={props.printer} style={style} prefs={props.prefs} />
      {maint && <MaintenanceBadge />}
      {watchAlert && <span className="watch-tile-label" title="Camera watch: open the printer to Pause, Ignore or say Not a problem">{alertLabel(watchAlert)}</span>}
      {(l.state === "complete" || l.state === "cancelled") && (l.plate_watch?.state === "objects" || l.plate_watch?.state === "waiting") && (
        <span className="wall-plate-note small">Plate not cleared yet</span>
      )}
      <CameraHealthDot id={e.id} active={l.online} className="wall-cam-health" />
      <span className="wall-tile-actions" style={{ position: "absolute", right: 6, top: 42, display: "flex", alignItems: "center", gap: 4, zIndex: 3 }} onClick={(ev) => ev.stopPropagation()}>
        <SavePictureBtn printer={e.id} />
      </span>
      <button className="wall-style small" onClick={(ev) => { ev.stopPropagation(); saveOverlayPrefs({ tiles: { ...props.prefs.tiles, [e.id]: nextStyle(style) } }); }} title="Overlay on this tile: Full, Minimal or Off. The default is in Device Settings › Camera view.">
        {STYLE_LABEL[style]}
      </button>
    </div>
  );
}

const ROUTE_LABEL: Record<string, string> = { moonraker: "Klipper", bambu: "Bambu LAN" };

/**
 * Status over a printer's camera: printer and status on top; file, progress,
 * layer and times, temperatures and filament slots below. What shows, and how,
 * is set per device in Device Settings › Camera view.
 */
export function CameraOverlay(props: { entry: LiveEntry; printer?: Companion; style: OverlayStyle; prefs: OverlayPrefs }) {
  const ws = useWorkshop();
  const { entry: e, prefs, style, printer } = props;
  const [shown, setShown] = useState(false);
  if (style === "off") return null;
  const l = e.live;
  const it = style === "full" ? prefs.items : { status: true, file: false, progress: true, times: false, temps: false, filaments: false, warnings: true };
  const busy = active(l);
  const map = printer ? slotSpools(ws, printer, l) : undefined;
  const route = printer?.scrying?.kind;
  const low = lowPct(ws);
  const temps = l.temps.filter((t) => t.actual > 0 || t.target);
  const slotWarn = (s: LiveSlot) => {
    const sp = map?.spoolIn(s);
    if (!sp || s.status !== "loaded") return null;
    if (!map!.looksLikeSpool(s, sp)) return "Doesn't match the spool SpoolBook has here";
    const { pct } = amountLeft(sp.record);
    return pct !== undefined && pct <= low ? `Low: ${pct}% left` : null;
  };
  const top = (
    <div className="ov-row ov-top">
      <b className="ov-name">{e.nickname}</b>
      {it.status && <span className={`live-state ${l.state}`}>{stateText(l)}</span>}
      {it.status && route && style === "full" && <span className="ov-route">{ROUTE_LABEL[route] ?? route}</span>}
      {busy && it.progress && l.progress !== undefined && <span className="ov-pct">{Math.round(l.progress * 100)}%</span>}
    </div>
  );
  const details = (
    <>
      {it.file && l.file && (busy || l.state === "complete" || l.state === "error") && <div className="ov-row ov-file">{fileName(l.file)}</div>}
      {busy && it.times && (
        <div className="ov-row">
          {l.layer !== undefined && l.layers ? <span>Layer {l.layer}/{l.layers}</span> : null}
          {l.remaining_s !== undefined && <span>{duration(l.remaining_s)} left · done {finishesAt(l.remaining_s)}</span>}
        </div>
      )}
      {it.temps && temps.length > 0 && (
        <div className="ov-row">
          {temps.map((t) => (
            <span key={t.name}>{short(t.name)} {Math.round(t.actual)}°{t.target ? `/${Math.round(t.target)}°` : ""}</span>
          ))}
        </div>
      )}
      {it.filaments && l.slots.length > 0 && (
        <div className="ov-slots">
          {l.slots.map((s) => {
            const sp = map?.spoolIn(s);
            const warn = it.warnings ? slotWarn(s) : null;
            const code = sp ? (labelOf(ws.labels, { kind: "spool", id: sp.record.id }) ? showCode(labelOf(ws.labels, { kind: "spool", id: sp.record.id })!.record.id) : `#${spoolNo(sp.record)}`) : "";
            return (
              <span key={s.index} className={`ov-slot ${l.active_slot === s.index ? "on" : ""} slot-${s.status}`} title={warn ?? undefined}>
                <span className="live-dot" style={{ background: s.status === "empty" ? "transparent" : s.color ?? "var(--line)" }} />
                <span>{s.unit === "External spool" ? "Ext" : s.index + 1}</span>
                {s.status !== "empty" && <span>{s.material ?? ""}</span>}
                {sp && <span className="ov-dim">{code} · {left(sp)}</span>}
                {warn && <span className="ov-warn" aria-label={warn}>⚠</span>}
              </span>
            );
          })}
        </div>
      )}
      {it.warnings && l.problem && l.online && <div className="ov-row ov-problem">⚠ {l.problem}</div>}
    </>
  );
  const bar = busy && it.progress && l.progress !== undefined ? <span className="wall-bar"><span style={{ width: `${l.progress * 100}%` }} /></span> : null;
  const cls = `cam-ov ov-${prefs.size} ${prefs.autohide && !shown ? "ov-autohide" : ""} ${prefs.position === "bottom" ? "ov-at-bottom" : ""}`;
  return (
    <div className={cls} style={{ ["--ov-bg" as string]: `rgba(0,0,0,${prefs.opacity / 100})` }} onClick={() => prefs.autohide && setShown((x) => !x)}>
      {prefs.position === "edges" ? (
        <>
          <div className="ov-box ov-box-top">{top}</div>
          {style === "full" && <div className="ov-box ov-box-bottom">{details}</div>}
        </>
      ) : (
        <div className="ov-box ov-box-bottom">
          {top}
          {style === "full" && details}
        </div>
      )}
      {bar}
    </div>
  );
}

/**
 * Makes a link that opens All cameras full screen on another screen. Each link
 * is its own view-only device on the Hub: it can watch printers and cameras and
 * change nothing, and Hub Settings › Paired devices removes it.
 */
function WallLink(props: { hash: string; onClose: () => void }) {
  if (inDemo) return null;
  const [name, setName] = useState("Wall screen");
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const make = async () => {
    setError(null);
    try {
      setLink(`${await api.hubWallLink(name)}&${props.hash}`);
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    }
  };
  const qr = link ? qrSvgPath(link) : null;
  return (
    <div className="notice wall-link">
      <b>Link for another screen</b>
      {!link ? (
        <>
          <span className="small muted">Opens All cameras full screen in any browser on your network: a TV, a Raspberry Pi, a spare laptop. The screen can only watch, never change anything. Remove it any time in Hub Settings › Paired devices.</span>
          <label className="field">
            Name this screen
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="row">
            <button className="btn primary" onClick={make}>Make link</button>
            <button className="btn" onClick={props.onClose}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <div className="wall-link-body">
            {qr && (
              <svg viewBox={`-2 -2 ${qr.n + 4} ${qr.n + 4}`} width={150} height={150} role="img" aria-label="QR code of the link" shapeRendering="crispEdges">
                <rect x={-2} y={-2} width={qr.n + 4} height={qr.n + 4} fill="#fff" />
                <path d={qr.d} fill="#000" />
              </svg>
            )}
            <div className="wall-link-text">
              <code className="path">{link}</code>
              <div className="row">
                <button className="btn" onClick={() => navigator.clipboard?.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); })}>{copied ? "Copied" : "Copy link"}</button>
                <a className="btn" href={link} target="_blank" rel="noreferrer">Open in browser</a>
                <button className="btn" onClick={props.onClose}>Done</button>
              </div>
              <span className="small muted">
                The link holds this screen's key, so share it only with screens you own. Once opened, bookmarking the page keeps working on that browser. The first time, the browser may warn that the Hub's certificate isn't trusted: choose to continue, or trust the Hub as the pairing page explains.
              </span>
            </div>
          </div>
        </>
      )}
      {error && <div className="small" style={{ color: "var(--bad)" }}>{error}</div>}
    </div>
  );
}

function CameraHealthDot(props: { id: string; active: boolean; className?: string }) {
  const [health, setHealth] = useState<CameraHealth | null>(null);
  usePoll(
    async () => {
      const h = await api.cameraHealth(props.id).catch(() => null);
      setHealth(h);
    },
    2500,
    props.active,
    [props.id],
  );
  if (!props.active || !health) return null;
  let state: "ok" | "warn" | "bad";
  let title: string;
  if (health.connected && health.last_frame_age_ms !== null && health.last_frame_age_ms < 3000) {
    state = "ok";
    title = `Camera connected · ${health.fps.toFixed(1)} fps`;
  } else if (!health.connected && (health.fails > 0 || !!health.last_error)) {
    state = "bad";
    title = health.last_error ?? "Camera failing";
  } else {
    state = "warn";
    title = health.last_error ?? "Camera reconnecting…";
  }
  return (
    <span
      className={`cam-health-dot ${state}${props.className ? ` ${props.className}` : ""}`}
      title={title}
      aria-label={title}
    />
  );
}
