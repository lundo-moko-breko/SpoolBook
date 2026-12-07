import Icon from "../components/Icon";
import DesiccantCard from "../components/DesiccantCard";
import { holders } from "../desiccant";
import { useWorkshop, type Page } from "../workshop";
import { byActivity, CompactCard, STATE_LABEL, useLive } from "./Monitor";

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

/**
 * The phone's home: the jobs people do with a phone in hand, one tap each.
 * Each opens a guided tool for that job, one step per screen.
 */
export default function HomePage() {
  const ws = useWorkshop();
  const go = (p: Page, f?: string) => ws.go(p, f);
  const spools = ws.spools.filter((s) => !s.record.emptied);
  const name = ws.status?.library?.name;
  const due = ws.colorsOnly ? [] : holders(ws).filter((h) => h.due);
  const watching = ws.companions.some((c) => c.record.scrying);
  const { list } = useLive(watching);
  const live = [...(list ?? [])].sort(byActivity);
  // The count by state, e.g. "1 printing · 2 idle".
  const counts = Object.entries(live.reduce<Record<string, number>>((m, e) => ({ ...m, [e.live.state]: (m[e.live.state] ?? 0) + 1 }), {}))
    .map(([st, n]) => `${n} ${(STATE_LABEL[st] ?? st).toLowerCase()}`)
    .join(" · ");
  return (
    <div className="home-page">
      {name && <div className="home-lib">{name}</div>}
      {!ws.colorsOnly && (
        <div className="home-stats">
          <span><b>{spools.length}</b> spools</span>
          <span><b>{ws.companions.length}</b> printers</span>
          <span><b>{ws.labels.length}</b> labels</span>
        </div>
      )}
      {watching && (
        <div className="home-live">
          <div className="home-live-head">
            <span className="home-due-title">Printers</span>
            <button className="linkish small" onClick={() => go("monitor")}>{counts || "Monitor"} ›</button>
          </div>
          {live.map((e) => <CompactCard key={e.id} entry={e} onOpen={() => go("monitor", e.id)} />)}
          {list === null && <div className="muted small">Asking your printers…</div>}
        </div>
      )}
      {due.length > 0 && (
        <div className="home-due">
          <div className="home-due-title">Needs attention</div>
          {due.map((h) => <DesiccantCard key={h.key} h={h} compact onSaved={() => ws.reload()} />)}
        </div>
      )}
      <div className="home-grid">
        <Tile wide icon="chest" title={ws.colorsOnly ? "Add colors" : "Add spools"} text="Scan boxes as they arrive, step by step." onClick={() => go("tool", "add")} />
        <Tile icon="orb" title="Look up" text="What is this spool, and where does it live?" onClick={() => go("tool", "look")} />
        {!ws.colorsOnly && (
          <>
            <Tile icon="" glyph="⇄" title="Move" text="To a shelf, dry box or printer slot" onClick={() => go("tool", "move")} />
            <Tile icon="" glyph="✂" title="Opened" text="Mark spools opened today" onClick={() => go("tool", "opened")} />
            <Tile icon="" glyph="☀" title="Dried" text="Mark spools dried today" onClick={() => go("tool", "dried")} />
            <Tile icon="" glyph="∅" title="Used up" text="Spools that ran out" onClick={() => go("tool", "used")} />
            <Tile icon="" glyph="◍" title="Desiccant" text="Fresh packs in a dry box or filament unit" onClick={() => go("tool", "desiccant")} />
          </>
        )}
        <Tile icon="tome" title="Scan station" text="Everything at once, for a desk with a scanner" onClick={() => go("scan")} />
        {!ws.colorsOnly && <Tile icon="sigil" title="Labels" text="Your sticker sheets: add more, print, relink" onClick={() => go("labels")} />}
        {!ws.colorsOnly && <Tile icon="spire" title="Locations" text="Sites, rooms, shelves and boxes, and what's in them" onClick={() => go("places")} />}
        <Tile icon="mirror" title="Printer monitor" text={counts || "Live prints, temperatures and cameras"} onClick={() => go("monitor")} />
        <Tile icon="anvil" title="Printers" text="What's loaded where" onClick={() => go("my-printers")} />
        <Tile icon="flask" title="My filaments" text="Everything you have, by color" onClick={() => go("my-filaments")} />
      </div>
    </div>
  );
}
