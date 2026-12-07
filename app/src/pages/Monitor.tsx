import { useEffect, useState } from "react";
import { api } from "../api";
import type { Companion, LiveEntry, LiveSlot, PrinterJob } from "../types";
import { useWorkshop } from "../workshop";
import Spool from "../components/Spool";
import { feedsOf, isAt, spoolColor } from "../spools";

/** How often the page reads the printers while it's on screen. */
const EVERY_MS = 3000;

const STATE_LABEL: Record<string, string> = {
  idle: "Idle",
  printing: "Printing",
  paused: "Paused",
  complete: "Finished",
  cancelled: "Cancelled",
  error: "Error",
  offline: "Can't reach it",
};

function duration(s?: number): string {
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
const fileName = (f?: string) => f?.split("/").pop() ?? "";

/**
 * Printer monitor (Scrying): every printer with live status, read through this
 * computer (on a phone, through the Hub). Read-only.
 */
export default function MonitorPage() {
  const ws = useWorkshop();
  const [list, setList] = useState<LiveEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One read at a time; the next waits for this one to finish.
    const tick = async () => {
      if (stop) return;
      if (document.visibilityState === "visible") {
        try {
          const l = await api.printersLive();
          if (!stop) {
            setList(l);
            setError(null);
          }
        } catch (e) {
          if (!stop) setError(String(e).replace(/^Error: /, ""));
        }
      }
      if (!stop) timer = setTimeout(tick, EVERY_MS);
    };
    tick();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  const watched = ws.companions.filter((c) => c.record.scrying);
  const notWatched = ws.companions.filter((c) => !c.record.scrying);

  return (
    <>
      <div className="page-head">
        <h1>Printer monitor</h1>
        <span className="muted small">Live from your printers. Only reads; nothing here changes what a printer does.</span>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={() => ws.go("my-printers")}>All printers</button>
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
      <div className="monitor-grid">
        {(list ?? []).map((e) => (
          <LiveCard key={e.id} entry={e} printer={ws.companions.find((c) => c.record.id === e.id)?.record} />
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

function LiveCard(props: { entry: LiveEntry; printer?: Companion }) {
  const ws = useWorkshop();
  const { entry, printer } = props;
  const l = entry.live;
  const [picture, setPicture] = useState<"none" | "file" | "camera">("none");
  const [img, setImg] = useState<string | null>(null);
  const [imgError, setImgError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<PrinterJob[] | null>(null);
  const [showJobs, setShowJobs] = useState(false);
  const active = l.state === "printing" || l.state === "paused";

  // The file's picture: fetched once per file.
  useEffect(() => {
    if (picture !== "file") return;
    let stop = false;
    api.printerThumbnail(entry.id).then((t) => !stop && (t ? setImg(t) : setImgError("The file has no picture."))).catch((e) => !stop && setImgError(String(e).replace(/^Error: /, "")));
    return () => { stop = true; };
  }, [picture, entry.id, l.file]);

  // The camera: a new picture every few seconds while it's open.
  useEffect(() => {
    if (picture !== "camera") return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const snap = async () => {
      try {
        const s = await api.printerCamera(entry.id);
        if (!stop) { setImg(s); setImgError(null); }
      } catch (e) {
        if (!stop) setImgError(String(e).replace(/^Error: /, ""));
      }
      if (!stop) timer = setTimeout(snap, 4000);
    };
    snap();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [picture, entry.id]);

  useEffect(() => {
    if (!showJobs) return;
    api.printerHistory(entry.id, 8).then(setJobs).catch(() => setJobs([]));
  }, [showJobs, entry.id, l.state]);

  const show = (p: "file" | "camera") => {
    setImg(null);
    setImgError(null);
    setPicture(picture === p ? "none" : p);
  };

  // Which SpoolBook spool sits in each slot the printer reports: the printer's first unit (ACE, AMS).
  const unit = printer ? feedsOf(printer).find((f) => f.kind === "unit") : undefined;
  const spoolIn = (slot: LiveSlot) => (printer && unit ? ws.spools.find((s) => !s.record.emptied && isAt(s.record, printer, unit.id, slot.index + 1)) : undefined);
  const nameOf = (id: string) => {
    const r = ws.reagentById.get(id)?.reagent;
    return r ? `${r.brand} ${r.name}` : id;
  };

  return (
    <div className={`live-card state-${l.state}`}>
      <div className="live-head">
        <b className="live-name">{entry.nickname}</b>
        <span className={`live-state ${l.state}`}>{STATE_LABEL[l.state] ?? l.state}</span>
      </div>
      <div className="muted small">{[l.model, entry.host].filter(Boolean).join(" · ")}</div>

      {l.problem && <div className="notice small">{l.problem}</div>}
      {l.message && l.state !== "offline" && <div className={`small ${l.state === "error" ? "bad-text" : "muted"}`}>{l.message}</div>}

      {l.file && (
        <div className="live-job">
          <div className="live-file" title={l.file}>{fileName(l.file)}</div>
          {l.progress !== undefined && (
            <div className="live-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(l.progress * 100)}>
              <span style={{ width: `${l.progress * 100}%` }} />
            </div>
          )}
          <div className="live-facts small">
            {l.progress !== undefined && <span><b>{Math.round(l.progress * 100)}%</b></span>}
            {l.layer !== undefined && l.layers ? <span>Layer {l.layer} of {l.layers}</span> : null}
            {active && l.elapsed_s !== undefined && <span>{duration(l.elapsed_s)} in</span>}
            {active && l.remaining_s !== undefined && <span>{duration(l.remaining_s)} left, done about {finishesAt(l.remaining_s)}</span>}
            {l.used_g !== undefined && <span>{l.used_g.toFixed(1)} g{l.total_g ? ` of ${l.total_g.toFixed(0)} g` : ""}</span>}
          </div>
        </div>
      )}

      {l.temps.length > 0 && (
        <div className="live-temps small">
          {l.temps.map((t) => (
            <span key={t.name} className="live-temp">
              <span className="muted">{t.name[0].toUpperCase() + t.name.slice(1)}</span> {Math.round(t.actual)}°{t.target ? <span className="muted"> / {Math.round(t.target)}°</span> : null}
            </span>
          ))}
        </div>
      )}

      {l.slots.length > 0 && (
        <div className="live-slots">
          {l.slots.map((s) => {
            const sp = spoolIn(s);
            const c = sp ? spoolColor(ws.stash, sp.record) : undefined;
            return (
              <div key={s.index} className={`live-slot ${l.active_slot === s.index ? "on" : ""} ${s.status}`} title={[s.vendor, s.name, s.material].filter(Boolean).join(" ") || undefined}>
                <span className="live-slot-n">{s.index + 1}</span>
                <span className="live-swatch" style={{ background: s.status === "empty" ? "transparent" : s.color ?? "var(--line)" }} />
                <span className="live-slot-text">
                  <span>{s.status === "empty" ? "Empty" : s.material ?? "Loaded"}</span>
                  {sp ? (
                    <span className="muted small">{c && <Spool color={c} size={12} />} {nameOf(sp.record.reagent_id)} {sp.record.color}</span>
                  ) : s.status === "loaded" && s.name ? (
                    <span className="muted small">{s.name}</span>
                  ) : null}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="live-actions">
        {l.online && l.file && <button className={`btn small-btn ${picture === "file" ? "on" : ""}`} onClick={() => show("file")}>Picture</button>}
        {l.online && l.camera && <button className={`btn small-btn ${picture === "camera" ? "on" : ""}`} onClick={() => show("camera")}>Camera</button>}
        {l.online && <button className={`btn small-btn ${showJobs ? "on" : ""}`} onClick={() => setShowJobs(!showJobs)}>Recent prints</button>}
      </div>
      {picture !== "none" && (
        <div className="live-picture">
          {img ? <img src={img} alt={picture === "camera" ? `${entry.nickname} camera` : fileName(l.file)} /> : <span className="muted small">{imgError ?? "Loading…"}</span>}
        </div>
      )}
      {showJobs && (
        <div className="live-jobs small">
          {jobs === null && <span className="muted">Loading…</span>}
          {jobs?.length === 0 && <span className="muted">No prints in the printer's history yet.</span>}
          {jobs?.map((j) => (
            <div key={j.id} className="live-jobrow">
              <span className={`live-jobstatus ${j.status}`}>{j.status === "completed" ? "✓" : j.status === "in_progress" ? "…" : "✕"}</span>
              <span className="live-file" title={j.file}>{fileName(j.file)}</span>
              <span className="muted">{j.end ? new Date(j.end * 1000).toLocaleDateString([], { month: "short", day: "numeric" }) : ""}</span>
              <span className="muted">{duration(j.print_s)}</span>
              <span className="muted">{j.used_g !== undefined ? `${j.used_g.toFixed(1)} g` : j.used_mm !== undefined ? `${(j.used_mm / 1000).toFixed(1)} m` : ""}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
