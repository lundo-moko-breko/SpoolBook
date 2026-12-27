import { useEffect } from "react";
import AccessCodeLine from "../components/AccessCodeLine";
import Icon from "../components/Icon";
import DesiccantCard from "../components/DesiccantCard";
import { ModelFolderHomeLine } from "../components/ModelFolderPrompt";
import PullRefresh from "../components/PullRefresh";
import { holders } from "../desiccant";
import { readLastPrinterCount, readShowMonitor, writeLastPrinterCount } from "../homeMonitor.pure";
import { homePrinters } from "../printerPrefs";
import { spoolColor, spoolNo } from "../spools";
import type { LiveEntry } from "../types";
import { useWorkshop, type Page, type Workshop } from "../workshop";
import { byActivity, STATE_LABEL, useLive } from "./Monitor";

/** One big button: a task you'd do standing at the shelf with a phone. */
function Tile(props: { icon: string; glyph?: string; title: string; text: string; onClick: () => void; wide?: boolean }) {
  return (
    <button className={`home-tile ${props.wide ? "wide" : ""}`} onClick={props.onClick}>
      <span className="home-icon">{props.glyph ? <span className="home-glyph">{props.glyph}</span> : <Icon name={props.icon} size={26} />}</span>
      <span className="home-title">{props.title}</span>
      <span className="home-text">{props.text}</span>
    </button>
  );
}

/** States that deserve a warning on top of the monitor box. */
const TROUBLE = new Set(["error", "paused"]);

/** Soonest finish among printing printers, as "done 4:10 PM". */
function soonest(list: LiveEntry[]): string | null {
  const left = list.filter((e) => e.live.state === "printing" && e.live.remaining_s !== undefined).map((e) => e.live.remaining_s!);
  if (!left.length) return null;
  const t = new Date(Date.now() + Math.min(...left) * 1000);
  return `next done ${t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

/**
 * The monitor on Home: one big tile. Its top (the summary, and a warning when
 * a printer needs you) opens the Printer monitor; below it each printer is a
 * small button with its name and state, filling up as it prints, that opens
 * that printer's screen.
 */
function MonitorBox(props: { list: LiveEntry[] | null; placeholderCount?: number; order: string[]; error: string | null; onOpen: () => void; onPrinter: (id: string) => void }) {
  const rank = (id: string) => {
    const i = props.order.indexOf(id);
    return i < 0 ? 1000 : i;
  };
  const list = [...(props.list ?? [])].sort((a, b) => byActivity(a, b) || rank(a.id) - rank(b.id));
  const trouble = list.filter((e) => TROUBLE.has(e.live.state));
  const counts = Object.entries(list.reduce<Record<string, number>>((m, e) => ({ ...m, [e.live.state]: (m[e.live.state] ?? 0) + 1 }), {}))
    .map(([st, n]) => `${n} ${(STATE_LABEL[st] ?? st).toLowerCase()}`)
    .join(" · ");
  const next = soonest(list);
  // Enough to read at a glance; the rest are a tap away on the monitor.
  const MAX = 9;
  const shown = list.slice(0, list.length > MAX ? MAX - 1 : MAX);
  const more = list.length - shown.length;
  const placeholders = props.list === null ? Math.min(MAX, Math.max(0, props.placeholderCount ?? 0)) : 0;
  return (
    <div className={`home-monitor ${trouble.length ? "trouble" : ""}`}>
      <button className="home-monitor-top" onClick={props.onOpen} aria-label={`Printer monitor: ${counts || "asking your printers"}`}>
        <span className="home-icon"><Icon name="mirror" size={26} /></span>
        <span className="home-monitor-sum">
          <span className="home-title">Monitor</span>
          <span className="home-text">{props.list === null ? (props.error ? "Can't reach the printers" : "Asking your printers…") : [counts, next].filter(Boolean).join(" · ")}</span>
          {trouble.length > 0 && (
            <span className="home-monitor-alert">
              <span aria-hidden="true">⚠</span> {trouble.map((e) => `${e.nickname} ${(STATE_LABEL[e.live.state] ?? e.live.state).toLowerCase()}`).join(", ")}
            </span>
          )}
        </span>
      </button>
      {(shown.length > 0 || placeholders > 0) && (
        <span className="home-chips">
          {shown.length > 0
            ? shown.map((e) => {
                const l = e.live;
                const busy = l.state === "printing" || l.state === "paused";
                const pct = busy && l.progress !== undefined ? Math.round(l.progress * 100) : undefined;
                return (
                  <button key={e.id} className={`home-chip state-${l.state}`} style={pct !== undefined ? { ["--p" as string]: `${pct}%` } : undefined} onClick={() => props.onPrinter(e.id)} title={`${e.nickname}: ${STATE_LABEL[l.state] ?? l.state}`}>
                    <span className="home-chip-name">{e.nickname}</span>
                    <span className="home-chip-state">{pct !== undefined ? `${pct}%` : STATE_LABEL[l.state] ?? l.state}</span>
                  </button>
                );
              })
            : Array.from({ length: placeholders }, (_, i) => (
                <span key={`ph-${i}`} className="home-chip home-chip-ph" aria-hidden="true">
                  <span className="home-chip-name">&nbsp;</span>
                  <span className="home-chip-state">…</span>
                </span>
              ))}
          {more > 0 && (
            <button className="home-chip more" onClick={props.onOpen}>
              <span className="home-chip-name">+{more} more</span>
            </button>
          )}
        </span>
      )}
    </div>
  );
}

/** What happened lately, newest first: prints that ended, spools added, opened, dried, moved, used up, and notes. */
function activity(ws: Workshop, live: LiveEntry[]): { at: string; text: string; go?: () => void }[] {
  const out: { at: string; text: string; go?: () => void }[] = [];
  const name = (s: (typeof ws.spools)[number]["record"]) => {
    const r = ws.reagentById.get(s.reagent_id)?.reagent;
    return `${spoolColor(ws.stash, s).name}${r ? ` ${r.brand} ${r.material ?? ""}`.trimEnd() : ""} #${spoolNo(s)}`;
  };
  for (const s of ws.spools) {
    const r = s.record;
    const open = () => ws.go("edit-spools", r.id);
    if (r.added) out.push({ at: r.added, text: `Added ${name(r)}`, go: open });
    if (r.opened) out.push({ at: r.opened, text: `Opened ${name(r)}`, go: open });
    if (r.dried_at || r.dried) out.push({ at: (r.dried_at ?? r.dried)!, text: `Dried ${name(r)}`, go: open });
    if (typeof r.moved === "string") out.push({ at: r.moved, text: `Moved ${name(r)}`, go: open });
    if (r.emptied) out.push({ at: r.emptied, text: `Used up ${name(r)}`, go: open });
  }
  for (const j of ws.journal.slice(0, 10)) if (j.record.text) out.push({ at: j.record.at, text: `Note: ${j.record.text}` });
  for (const e of live) {
    const end = e.live.ended;
    if (end) out.push({ at: end.at, text: `${e.nickname} ${end.state === "complete" ? "finished" : "cancelled"} ${end.file?.split("/").pop() ?? "a print"}`, go: () => ws.go("monitor", e.id) });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5);
}

/** "2:14 PM" today, "Yesterday", or the date. */
function when(at: string): string {
  const d = new Date(at.length <= 10 ? `${at}T12:00:00` : at);
  if (isNaN(d.getTime())) return at;
  const day = (x: Date) => x.toDateString();
  const now = new Date();
  const yesterday = new Date(now.getTime() - 86400000);
  if (day(d) === day(now)) return at.length <= 10 ? "Today" : d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (day(d) === day(yesterday)) return "Yesterday";
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/**
 * The phone's home: the printers at a glance, your favorite printers, Scan,
 * what happened lately, and the two big lists.
 */
export default function HomePage() {
  const ws = useWorkshop();
  const go = (p: Page, f?: string) => ws.go(p, f);
  const spools = ws.spools.filter((s) => !s.record.emptied);
  const name = ws.status?.library?.name;
  const due = ws.colorsOnly || !ws.workflow.desiccant ? [] : holders(ws).filter((h) => h.due);
  const storage = typeof localStorage !== "undefined" ? localStorage : null;
  const showMonitor = readShowMonitor(storage);
  const lastCount = readLastPrinterCount(storage);
  const watched = ws.companions.filter((c) => c.record.scrying);
  const loaded = !!ws.loaded;
  useEffect(() => {
    if (loaded) writeLastPrinterCount(storage, watched.length);
  }, [loaded, watched.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const { list, error } = useLive(showMonitor && watched.length > 0);
  const live = list ?? [];
  const { ids } = homePrinters(watched.map((c) => c.record.id));
  const recent = activity(ws, live);
  const reserveMonitor = showMonitor && !loaded && lastCount > 0;
  return (
    <PullRefresh onRefresh={() => ws.reload()}>
    <div className="home-container">
    <div className="home-page">
      {name && <div className="home-lib">{name}</div>}
      <ModelFolderHomeLine />
      <AccessCodeLine onOpen={(id) => go("my-printers", `${id}:live`)} />
      {showMonitor && (watched.length > 0 || reserveMonitor) ? (
        <MonitorBox list={watched.length > 0 ? list : null} placeholderCount={watched.length > 0 ? watched.length : lastCount} order={ids} error={error} onOpen={() => go("monitor")} onPrinter={(id) => go("monitor", id)} />
      ) : (
        showMonitor && loaded && !ws.colorsOnly && ws.companions.length > 0 && (
          <button className="home-monitor empty" onClick={() => go("my-printers")}>
            <span className="home-monitor-head"><Icon name="mirror" size={20} /><b>Monitor</b></span>
            <span className="small muted">Watch prints live: open a printer, Edit, and turn on Live status.</span>
          </button>
        )
      )}
      {due.length > 0 && (
        <div className="home-due">
          <div className="home-due-title">Needs attention</div>
          {due.map((h) => <DesiccantCard key={h.key} h={h} compact onSaved={() => ws.reload()} />)}
        </div>
      )}
      <div className="home-grid">
        <Tile wide icon="orb" title="Scan" text="A spool, a shelf, a slot or a printer: see it and what you can do" onClick={() => go("tool", "look")} />
        <Tile icon="" glyph="⚡" title="Quick actions" text={ws.colorsOnly ? "Add colors, look up, scan station" : "Add, move, used up and more"} onClick={() => go("tool", "actions")} />
        <Tile icon="anvil" title="Printers" text={`${ws.companions.length} · what's loaded where`} onClick={() => go("my-printers")} />
        <Tile icon={ws.colorsOnly ? "flask" : "quill"} title={ws.colorsOnly ? "Filaments" : "Spools"} text={ws.colorsOnly ? `${ws.stash.length} colors` : `${spools.length} spools`} onClick={() => go(ws.colorsOnly ? "my-filaments" : "edit-spools")} />
        <Tile icon="flask" title="My filaments" text="Everything you have, by color" onClick={() => go("my-filaments")} />
        <Tile icon="chest" title="Shopping" text="What you have, what is low, and your list" onClick={() => go("shopping")} />
      </div>
      {recent.length > 0 && (
        <div className="home-activity">
          <div className="home-due-title">Activity</div>
          {recent.map((a, i) => (
            <button key={i} className="home-activity-row" onClick={a.go} disabled={!a.go}>
              <span className="home-activity-text">{a.text}</span>
              <span className="muted small">{when(a.at)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
    </div>
    </PullRefresh>
  );
}

/** Every quick task, one tap each: the old Home grid, now a screen of its own. */
export function QuickActions() {
  const ws = useWorkshop();
  const go = (p: Page, f?: string) => ws.go(p, f);
  return (
    <div className="home-grid">
      <Tile wide icon="chest" title={ws.colorsOnly ? "Add colors" : "Add spools"} text="Scan boxes as they arrive, step by step." onClick={() => go("tool", "add")} />
      <Tile icon="orb" title="Look up" text="What is this spool, and where does it live?" onClick={() => go("tool", "look")} />
      {!ws.colorsOnly && (
        <>
          <Tile icon="" glyph="⇄" title="Move" text="To a shelf, dry box or printer slot" onClick={() => go("tool", "move")} />
          {ws.workflow.opened && <Tile icon="" glyph="✂" title="Opened" text="Mark spools opened today" onClick={() => go("tool", "opened")} />}
          {ws.workflow.drying && <Tile icon="" glyph="☀" title="Dried" text="Mark spools dried today" onClick={() => go("tool", "dried")} />}
          <Tile icon="" glyph="∅" title="Used up" text="Spools that ran out" onClick={() => go("tool", "used")} />
          {ws.workflow.desiccant && <Tile icon="" glyph="◍" title="Desiccant" text="Fresh packs in a dry box or filament unit" onClick={() => go("tool", "desiccant")} />}
        </>
      )}
      <Tile icon="tome" title="Scan station" text="Everything at once, for a desk with a scanner" onClick={() => go("scan")} />
      {!ws.colorsOnly && (ws.workflow.qr || ws.workflow.nfc) && <Tile icon="sigil" title="Labels" text="Your sticker sheets: add more, print, relink" onClick={() => go("labels")} />}
      {!ws.colorsOnly && <Tile icon="spire" title="Locations" text="Sites, rooms, shelves and boxes, and what's in them" onClick={() => go("places")} />}
    </div>
  );
}
