import { deviceWorkflow } from "../workflow";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import CameraScanner, { beep } from "../components/CameraScanner";
import Spool from "../components/Spool";
import { native, visionFormat, type NativeScanEvent, type NativeTag } from "../native";
import { feedSlots, placeParents, placesWithin, slotLabel, spoolColor, whereIs, type SpoolRec } from "../spools";
import type { LabelTarget } from "../types";
import { defaultShelf, here } from "../sites";
import type { Workshop } from "../workshop";

/**
 * A guided phone tool: one question per screen, a title, where you are in the
 * steps, and the main buttons at the bottom within thumb reach.
 */
export function Flow(props: { title: string; step?: string; onClose?: () => void; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="flow">
      <div className="flow-head">
        <div>
          <div className="flow-title">{props.title}</div>
          {props.step && <div className="flow-step">{props.step}</div>}
        </div>
        {props.onClose && (
          <button className="flow-close" onClick={props.onClose} aria-label="Close">
            ✕
          </button>
        )}
      </div>
      <div className="flow-body">{props.children}</div>
      {props.footer && <div className="flow-foot">{props.footer}</div>}
    </div>
  );
}

/** What a scan window read: a code (with the printed text around it, from the iPhone app), a whole label, or a chip. */
export type Scanned =
  | { kind: "code"; text: string; format?: string; lines?: string[] }
  | { kind: "label"; codes: { text: string; format: string }[]; lines: string[] }
  | { kind: "chip"; uid: string; tag: NativeTag };

/**
 * The scanner as its own window: the phone's camera (the iPhone app's own
 * scanner, or the browser camera), the chip reader in the app, typing a code,
 * and Search for when there's nothing to scan. Reports the first thing read.
 */
export function ScanWindow(props: { prompt: string; onScan: (s: Scanned) => void; search?: ReactNode; searchLabel?: string; chip?: boolean; busy?: boolean }) {
  const nat = native();
  const [typed, setTyped] = useState("");
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = useRef(false);
  const report = (s: Scanned) => {
    if (done.current) return;
    done.current = true;
    if (deviceWorkflow().sound) beep(true);
    nat?.haptic("success").catch(() => {});
    props.onScan(s);
  };
  const reportRef = useRef(report);
  reportRef.current = report;

  // The iPhone app's scanner opens above the page while this window is showing.
  useEffect(() => {
    if (!nat || searching) return;
    const onScan = (e: Event) => {
      const d = (e as CustomEvent<NativeScanEvent>).detail;
      if (d.kind === "label") reportRef.current({ kind: "label", codes: d.codes.map((c) => visionFormat(c.format, c.text)), lines: d.lines });
      else if (d.codes[0]) {
        const c = visionFormat(d.codes[0].format, d.codes[0].text);
        reportRef.current({ kind: "code", text: c.text, format: c.format, lines: d.lines });
      }
    };
    window.addEventListener("spoolbook-scan", onScan);
    nat.startScanning("codes").catch((x) => setError(String(x).replace(/^Error: /, "")));
    return () => {
      window.removeEventListener("spoolbook-scan", onScan);
      nat.stopScanning().catch(() => {});
    };
  }, [nat, searching]);

  const readChip = async () => {
    if (!nat) return;
    setError(null);
    try {
      const tag = await nat.readTag();
      if (tag.cancelled || !tag.uid) return;
      report({ kind: "chip", uid: tag.uid, tag });
    } catch (x) {
      setError(String(x).replace(/^Error: /, ""));
    }
  };

  return (
    <div className="scan-window">
      <div className="scan-prompt">{props.prompt}</div>
      {!searching && !nat && (
        <CameraScanner
          onScan={(text, format) => report({ kind: "code", text, format })}
          onLabel={api.canReadLabels ? async (img) => { const r = await api.readLabel(img); report({ kind: "label", codes: r.codes.map((c) => visionFormat(c.format, c.text)), lines: r.lines }); } : undefined}
          assist={api.canReadLabels ? async (img) => { const r = await api.readLabel(img); const c = r.codes[0]; return c ? visionFormat(c.format, c.text) : null; } : undefined}
        />
      )}
      {!searching && nat && <div className="small muted">The scanner is at the top of the screen. Tap a code to use it, or Read the label for everything on it.</div>}
      {error && <div className="notice error">{error}</div>}
      <div className="scan-window-tools">
        {props.chip !== false && nat && !searching && (
          <button className="btn big" onClick={readChip} disabled={props.busy}>
            Read a chip (NFC)
          </button>
        )}
        {props.search && (
          <button className={`btn big ${searching ? "on" : ""}`} onClick={() => setSearching(!searching)}>
            {searching ? "Back to the scanner" : (props.searchLabel ?? "Search")}
          </button>
        )}
      </div>
      {searching && props.search}
      {!searching && (
        <form
          className="scan-type"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) report({ kind: "code", text: typed.trim() });
          }}
        >
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Or type a code" autoCapitalize="none" spellCheck={false} />
          <button className="btn" disabled={!typed.trim()}>Go</button>
        </form>
      )}
    </div>
  );
}

/** A spool as a card: color, name, number, where it is. */
export function SpoolCard(props: { ws: Workshop; s: SpoolRec["record"]; note?: ReactNode }) {
  const { ws, s } = props;
  const r = ws.reagentById.get(s.reagent_id)?.reagent;
  const no = s.id.match(/-(\d+)$/)?.[1];
  return (
    <div className="flow-card">
      <Spool color={spoolColor(ws.stash, s)} size={48} traits={r?.traits} />
      <div className="flow-card-text">
        <b>{r ? `${r.brand} ${r.name}` : s.reagent_id} {s.color}{no ? ` #${no}` : ""}</b>
        <span className="small muted">{whereIs(s, ws.companions, ws.places)}</span>
        {props.note}
      </div>
    </div>
  );
}

/** Search your spools by brand, filament, color or number. */
export function SpoolSearch(props: { ws: Workshop; onPick: (s: SpoolRec) => void; among?: SpoolRec[] }) {
  const { ws } = props;
  const [q, setQ] = useState("");
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = props.among ?? ws.spools.filter((s) => !s.record.emptied);
  const text = (s: SpoolRec) => {
    const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
    return `${r?.brand ?? ""} ${r?.name ?? ""} ${r?.material ?? ""} ${s.record.color} #${s.record.id.match(/-(\d+)$/)?.[1] ?? ""} ${whereIs(s.record, ws.companions, ws.places)}`.toLowerCase();
  };
  const found = all.filter((s) => words.every((w) => text(s).includes(w))).slice(0, 40);
  return (
    <div className="flow-search">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your spools, e.g. petg black" autoFocus={!props.among} />
      <div className="flow-list">
        {found.map((s) => (
          <button key={s.record.id} className="flow-row" onClick={() => props.onPick(s)}>
            <SpoolCard ws={ws} s={s.record} />
          </button>
        ))}
        {!found.length && <div className="muted small">No spools match.</div>}
      </div>
    </div>
  );
}

/** A destination: the shelf, one of your locations, or a printer slot. */
export interface Dest {
  target: LabelTarget | null;
  title: string;
  sub?: string;
}

export function destinations(ws: Workshop): Dest[] {
  // The default shelf where this device is comes first; with none set up, "the shelf".
  const home = defaultShelf(ws.places, here() || undefined) ?? defaultShelf(ws.places);
  const out: Dest[] = home ? [] : [{ target: null, title: "Shelf", sub: "No particular place" }];
  const sorted = home ? [...ws.places].sort((a, b) => Number(b.record.id === home.id) - Number(a.record.id === home.id)) : ws.places;
  for (const p of sorted) {
    const up = placeParents(ws.places, p.record.id).map((x) => x.name).join(" › ");
    out.push({ target: { kind: "place", id: p.record.id }, title: p.record.name, sub: `${p.record.id === home?.id ? "Default shelf · " : ""}${up || "Location"}` });
  }
  for (const c of ws.companions) {
    for (const x of feedSlots(c.record)) {
      out.push({ target: { kind: "slot", id: c.record.id, feed: x.feed.id, slot: x.slot }, title: c.record.nickname, sub: slotLabel(c.record, x.feed.id, x.slot) || "Spool holder" });
    }
  }
  return out;
}

export function DestSearch(props: { ws: Workshop; onPick: (d: Dest) => void; noPrinters?: boolean; exclude?: string }) {
  const [q, setQ] = useState("");
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const inside = props.exclude ? placesWithin(props.ws.places, props.exclude) : new Set<string>();
  const all = destinations(props.ws).filter(
    (d) => (!props.noPrinters || !d.target || d.target.kind === "place") && !(d.target?.kind === "place" && (d.target.id === props.exclude || inside.has(d.target.id))),
  );
  const found = all.filter((d) => words.every((w) => `${d.title} ${d.sub ?? ""}`.toLowerCase().includes(w)));
  return (
    <div className="flow-search">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search locations and printers" />
      <div className="flow-list">
        {found.map((d, i) => (
          <button key={i} className="flow-row" onClick={() => props.onPick(d)}>
            <div className="flow-card">
              <span className="flow-dest-icon">{d.target?.kind === "slot" ? "⎔" : d.target ? "▤" : "▭"}</span>
              <div className="flow-card-text">
                <b>{d.title}</b>
                {d.sub && <span className="small muted">{d.sub}</span>}
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
