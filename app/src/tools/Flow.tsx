import { deviceWorkflow } from "../workflow";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import CameraScanner, { beep, FORMAT_NAME, showBarcode } from "../components/CameraScanner";
import { portal } from "../components/portal";
import { isWebLink, makerFromWebLink } from "../identify";
import { resolveScan } from "./resolve";
import { useTrailSlot } from "./trail";
import Spool from "../components/Spool";
import { native, visionFormat, type NativeScanEvent, type NativeTag } from "../native";
import { feedSlots, placeParents, placesWithin, slotLabel, spoolColor, whereIs, type SpoolRec } from "../spools";
import type { LabelTarget } from "../types";
import { defaultShelf, here } from "../sites";
import { useWorkshop, type Workshop } from "../workshop";

/**
 * A guided phone tool: one question per screen, a title, where you are in the
 * steps, and the main buttons at the bottom within thumb reach.
 */
export function Flow(props: { title: string; step?: string; onClose?: () => void; children: ReactNode; footer?: ReactNode }) {
  const trail = useTrailSlot();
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
      <div className="flow-body">
        {trail}
        {props.children}
      </div>
      {props.footer && <div className="flow-foot">{props.footer}</div>}
    </div>
  );
}

/** What a scan window read: a code (with the printed text around it, from the iPhone app), a whole label, or a chip. */
export type Scanned =
  | { kind: "code"; text: string; format?: string; lines?: string[] }
  | { kind: "label"; codes: { text: string; format: string }[]; lines: string[] }
  | { kind: "chip"; uid: string; tag: NativeTag };

/** What a read turned out to be, in words, for the frozen "is this right?" screen. */
export interface ScanSaid {
  kind: string;
  title: string;
  sub?: string;
  /** What was read, as read: "QR code · SB-0012". */
  read: string;
}

export function describeScan(ws: Workshop, s: Scanned): ScanSaid {
  const codes = s.kind === "label" ? s.codes.filter((c) => !isWebLink(c.text)) : [];
  const read =
    s.kind === "chip"
      ? `NFC chip · ${s.uid}`
      : s.kind === "label"
        ? `Label · ${codes.length ? codes.map((c) => showBarcode(c.text)).join(", ") : s.lines.slice(0, 3).join(", ") || "nothing read"}`
        : `${FORMAT_NAME[s.format ?? ""] ?? "Code"} · ${showBarcode(s.text)}`;
  const f = resolveScan(ws, s);
  switch (f.kind) {
    case "spools": {
      if (f.spools.length > 1) return { kind: "Filament", title: f.why, sub: `You have ${f.spools.length} spools of it. Next, pick the one in your hand.`, read };
      const sp = f.spools[0].record;
      const r = ws.reagentById.get(sp.reagent_id)?.reagent;
      const no = sp.id.match(/-(\d+)$/)?.[1];
      return { kind: "Spool", title: `${r ? `${r.brand} ${r.name}` : sp.reagent_id} ${sp.color}${no ? ` #${no}` : ""}`, sub: whereIs(sp, ws.companions, ws.places), read };
    }
    case "dest":
      return f.dest.target?.kind === "slot"
        ? { kind: "Printer slot", title: `${f.dest.title}, ${f.dest.sub}`, sub: f.spools.length ? `Has ${f.spools.length === 1 ? "a spool" : `${f.spools.length} spools`}` : "Empty", read }
        : { kind: "Location", title: f.dest.title, sub: f.spools.length ? `${f.spools.length} spool${f.spools.length === 1 ? "" : "s"} in it` : "Nothing in it", read };
    case "printer": {
      const c = ws.companions.find((x) => x.record.id === f.id)?.record;
      return { kind: "Printer", title: c?.nickname ?? "Printer", sub: `${f.spools.length} spool${f.spools.length === 1 ? "" : "s"} loaded`, read };
    }
    default: {
      const kind =
        f.reason === "blank-label" ? "Blank label"
        : f.reason === "chip-unread" ? "Couldn't read chip"
        : f.reason === "blank-chip" ? "Blank chip"
        : f.reason === "chip" ? "Maker's chip"
        : f.reason === "used-up" ? "Used-up spool"
        : f.reason === "none-owned" ? "Filament you don't have"
        : f.reason === "foreign" ? "Another library's label"
        : f.reason === "web-link" ? "Web link"
        : f.reason === "unknown-label" ? "Unknown label"
        : "Not known yet";
      return { kind, title: f.message, read };
    }
  }
}

type Mode = "start" | "camera" | "confirm";

/**
 * The scanner (spec §6e, "Scan, thing first"): three ways in, Camera, NFC
 * chip, or type in the box (a code, or words to search). The camera opens
 * full screen; on a read it beeps, freezes, and says in words what it read,
 * with Next and Scan again. Trusted scan (Settings) skips that check.
 */
export function ScanWindow(props: {
  prompt: string;
  onScan: (s: Scanned) => void;
  /** Results for what's typed in the box (live), or a list to open with a button. */
  search?: ReactNode | ((q: string) => ReactNode);
  searchLabel?: string;
  chip?: boolean;
  /** Only the NFC button: nothing else makes sense here. */
  chipOnly?: boolean;
  busy?: boolean;
  /** Preferred native scanner mode when opening the camera. */
  startMode?: "codes" | "label";
  /** A maker's link read from this box just before: goes along with its label as a clue. */
  boxLink?: string;
  /** Open the camera immediately on mount. */
  autoOpen?: boolean;
}) {
  const ws = useWorkshop();
  const nat = native();
  const [mode, setMode] = useState<Mode>(props.autoOpen ? "camera" : "start");
  const [typed, setTyped] = useState("");
  const [listOpen, setListOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [read, setRead] = useState<{ s: Scanned; still?: string; from: "camera" | "chip" } | null>(null);
  const grab = useRef<(() => Promise<Blob>) | null>(null);
  const done = useRef(false);
  const catching = useRef(false);

  const finish = (s: Scanned) => {
    if (done.current) return;
    done.current = true;
    props.onScan(s);
  };
  const clearStill = () => {
    if (read?.still) URL.revokeObjectURL(read.still);
  };
  useEffect(() => () => clearStill(), [read]); // eslint-disable-line react-hooks/exhaustive-deps

  /** A read: beep and buzz, then freeze and ask (or straight on, with Trusted scan). */
  const caught = async (s: Scanned, from: "camera" | "chip") => {
    if (catching.current || done.current) return;
    catching.current = true;
    const dev = deviceWorkflow();
    if (dev.sound) beep(true);
    nat?.haptic("success").catch(() => {});
    if (nat && from === "camera") nat.stopScanning().catch(() => {});
    if (dev.trusted) {
      setMode("start");
      return finish(s);
    }
    let still: string | undefined;
    if (from === "camera" && grab.current) {
      try {
        still = URL.createObjectURL(await grab.current());
      } catch {
        /* no picture: the words are enough */
      }
    }
    setRead({ s, still, from });
    setMode("confirm");
    catching.current = false;
  };
  const caughtRef = useRef(caught);
  caughtRef.current = caught;

  // The iPhone app's own scanner opens above the page only while Camera is on.
  const startMode = props.startMode ?? "codes";
  useEffect(() => {
    if (!nat || mode !== "camera") return;
    const onScan = (e: Event) => {
      const d = (e as CustomEvent<NativeScanEvent>).detail;
      if (d.kind === "label") {
        const codes = d.codes.map((c) => visionFormat(c.format, c.text));
        if (props.boxLink) codes.push(visionFormat("qr", props.boxLink));
        caughtRef.current({ kind: "label", codes, lines: d.lines }, "camera");
      }
      else if (d.codes[0]) {
        const c = visionFormat(d.codes[0].format, d.codes[0].text);
        if (isWebLink(c.text) && !makerFromWebLink(c.text)) {
          setError("That's a web link, not a filament code.");
          return;
        }
        caughtRef.current({ kind: "code", text: c.text, format: c.format, lines: d.lines }, "camera");
      }
    };
    window.addEventListener("spoolbook-scan", onScan);
    nat.startScanning(startMode).catch((x) => {
      setError(String(x).replace(/^Error: /, ""));
      setMode("start");
    });
    return () => {
      window.removeEventListener("spoolbook-scan", onScan);
      nat.stopScanning().catch(() => {});
    };
  }, [nat, mode, startMode, props.boxLink]);

  const readChip = async () => {
    if (!nat) return;
    setError(null);
    try {
      const tag = await nat.readTag();
      if (tag.cancelled || !tag.uid) return;
      caught({ kind: "chip", uid: tag.uid, tag }, "chip");
    } catch (x) {
      setError(String(x).replace(/^Error: /, ""));
    }
  };

  const again = () => {
    const from = read?.from;
    clearStill();
    setRead(null);
    if (from === "chip") {
      setMode("start");
      readChip();
    } else setMode("camera");
  };
  const closeCamera = () => {
    clearStill();
    setRead(null);
    setMode("start");
  };

  const live = typeof props.search === "function" ? props.search : null;
  const list = props.search && !live ? props.search : null;
  const chipOk = props.chip !== false && !!nat;
  const said = read ? describeScan(ws, read.s) : null;

  return (
    <div className="scan-window">
      <div className="scan-prompt">{props.prompt}</div>
      {error && <div className="notice error">{error}</div>}
      {mode === "camera" && nat ? (
        <div className="scan-native">
          <div>The camera is open at the top of the screen. Use Barcode to scan a code, or switch to Label and tap Read this label.</div>
          <button className="btn big wide" onClick={closeCamera}>Stop the camera</button>
        </div>
      ) : (
        <div className={`scan-ways ${chipOk && !props.chipOnly ? "three" : ""}`}>
          {!props.chipOnly && <button className="scan-way primary" disabled={props.busy} onClick={() => { setError(null); setListOpen(false); setMode("camera"); }}>
            <span className="scan-way-icon" aria-hidden>
              <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3" /><path d="M8 9h3v3H8zM13 13h3v3h-3zM13 9h3M8 15h3" /></svg>
            </span>
            <b>Camera</b>
            <span className="small">QR code or barcode</span>
          </button>}
          {chipOk && (
            <button className={`scan-way ${props.chipOnly ? "primary" : ""}`} disabled={props.busy} onClick={readChip}>
              <span className="scan-way-icon" aria-hidden>
                <svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 8a8 8 0 0 1 0 8M10 6a12 12 0 0 1 0 12M14 4a16 16 0 0 1 0 16" /></svg>
              </span>
              <b>NFC chip</b>
              <span className="small">Hold the phone to it</span>
            </button>
          )}
        </div>
      )}
      {!props.chipOnly && <form
        className="scan-type"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed.trim()) finish({ kind: "code", text: typed.trim() });
        }}
      >
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder={live ? (props.searchLabel ? `${props.searchLabel}, or type a code` : "Search, or type a code") : "Type a code"}
          aria-label={live ? "Search, or type a code" : "Type a code"}
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="go"
        />
        <button className="btn" disabled={!typed.trim()}>Go</button>
      </form>}
      {live && typed.trim() && <div className="scan-results">{live(typed)}</div>}
      {list && (
        <>
          <button className={`btn big wide ${listOpen ? "on" : ""}`} onClick={() => setListOpen(!listOpen)}>
            {listOpen ? "Hide the list" : (props.searchLabel ?? "Pick from a list")}
          </button>
          {listOpen && list}
        </>
      )}
      {(mode === "confirm" || (mode === "camera" && !nat)) &&
        portal(
          <div className="scan-full" role="dialog" aria-label="Camera">
            <div className="scan-full-head">
              <span>{mode === "confirm" ? "Is this the right one?" : props.prompt}</span>
              <button className="flow-close" onClick={closeCamera} aria-label="Close the camera">✕</button>
            </div>
            {mode === "camera" && !nat && (
              <CameraScanner
                grab={grab}
                onScan={(text, format) => caught({ kind: "code", text, format }, "camera")}
                onLabel={api.canReadLabels ? async (img) => { const r = await api.readLabel(img); caught({ kind: "label", codes: r.codes.map((c) => visionFormat(c.format, c.text)), lines: r.lines }, "camera"); } : undefined}
                assist={api.canReadLabels ? async (img) => { const r = await api.readLabel(img); const c = r.codes[0]; return c ? visionFormat(c.format, c.text) : null; } : undefined}
              />
            )}
            {mode === "confirm" && read && said && (
              <div className="scan-confirm">
                <div className={`scan-still ${read.still ? "" : "none"}`}>
                  {read.still ? <img src={read.still} alt="What the camera saw" /> : <span aria-hidden>{read.from === "chip" ? "◉" : "▦"}</span>}
                  {read.still && (
                    <div className="scan-aim locked">
                      <i className="c tl" /><i className="c tr" /><i className="c bl" /><i className="c br" />
                    </div>
                  )}
                </div>
                <div className="scan-said">
                  <div className="scan-said-kind">{said.kind}</div>
                  <div className="scan-said-title">{said.title}</div>
                  {said.sub && <div className="scan-said-sub">{said.sub}</div>}
                  <div className="scan-said-read">Read: <span className="mono">{said.read}</span></div>
                </div>
                <div className="scan-confirm-btns">
                  <button className="btn big" onClick={again}>Scan again</button>
                  <button className="btn primary big" onClick={() => { clearStill(); finish(read.s); }} autoFocus>Next</button>
                </div>
              </div>
            )}
          </div>,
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
export function SpoolSearch(props: { ws: Workshop; onPick: (s: SpoolRec) => void; among?: SpoolRec[]; q?: string }) {
  const { ws } = props;
  const [own, setQ] = useState("");
  const q = props.q ?? own;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = props.among ?? ws.spools.filter((s) => !s.record.emptied);
  const text = (s: SpoolRec) => {
    const r = ws.reagentById.get(s.record.reagent_id)?.reagent;
    return `${r?.brand ?? ""} ${r?.name ?? ""} ${r?.material ?? ""} ${s.record.color} #${s.record.id.match(/-(\d+)$/)?.[1] ?? ""} ${whereIs(s.record, ws.companions, ws.places)}`.toLowerCase();
  };
  const found = all.filter((s) => words.every((w) => text(s).includes(w))).slice(0, 40);
  return (
    <div className="flow-search">
      {props.q === undefined && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your spools" autoFocus={!props.among} />}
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

export function DestSearch(props: { ws: Workshop; onPick: (d: Dest) => void; noPrinters?: boolean; exclude?: string; q?: string }) {
  const [own, setQ] = useState("");
  const q = props.q ?? own;
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const inside = props.exclude ? placesWithin(props.ws.places, props.exclude) : new Set<string>();
  const all = destinations(props.ws).filter(
    (d) => (!props.noPrinters || !d.target || d.target.kind === "place") && !(d.target?.kind === "place" && (d.target.id === props.exclude || inside.has(d.target.id))),
  );
  const found = all.filter((d) => words.every((w) => `${d.title} ${d.sub ?? ""}`.toLowerCase().includes(w)));
  return (
    <div className="flow-search">
      {props.q === undefined && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search locations and printers" />}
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
