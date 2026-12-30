import type { ReactNode } from "react";
import { GROUP_SWATCH, type ColorGroup } from "../colors";
import { familyColor } from "../util";
import { countSpools, NO_FILTER, QUICK_FILTERS, type FilterEntry, type QuickFilter, type SpoolFilter } from "../spoolFilter.pure";
import { AreaFilter } from "./HerePicker";

function Row(props: { on: boolean; n: number; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={props.on} className={`vault-tree-shortcut${props.on ? " active" : ""}`} onClick={props.onClick}>
      <span className="vault-tree-label">{props.children}</span>
      <span className="vault-tree-count">{props.n}</span>
    </button>
  );
}

/** The Filters tab of My filaments. Each count is what you'd see after picking that line. */
export function FilamentFilters(props: {
  filter: SpoolFilter;
  onFilter: (f: SpoolFilter) => void;
  entries: FilterEntry[];
  families: string[];
  spots: { id: string; label: string }[];
  colors: ColorGroup[];
  quick: QuickFilter[];
  colorsOnly: boolean;
  area: string;
  onArea: (id: string) => void;
  /** On a phone: which view, as the bar on top has no room for it. */
  viewSwitch?: ReactNode;
}) {
  const { filter: f, onFilter } = props;
  const n = (over: Partial<SpoolFilter>) => countSpools(props.entries, { ...f, ...over });
  const set = (over: Partial<SpoolFilter>) => onFilter({ ...f, ...over });
  const none = f.quick === "all" && !f.family && !f.where && !f.color;
  return (
    <div className="fs-filters">
      {props.viewSwitch}
      <section>
        <Row on={none} n={countSpools(props.entries, { ...NO_FILTER, query: f.query })} onClick={() => onFilter({ ...NO_FILTER, query: f.query })}>
          {props.colorsOnly ? "All colors" : "All spools"}
        </Row>
        {QUICK_FILTERS.filter((q) => q.id !== "all" && props.quick.includes(q.id)).map((q) => (
          <Row key={q.id} on={f.quick === q.id} n={n({ quick: q.id })} onClick={() => set({ quick: f.quick === q.id ? "all" : q.id })}>{q.label}</Row>
        ))}
      </section>
      {props.families.length > 1 && (
        <section>
          <h3>Material</h3>
          {props.families.map((x) => (
            <Row key={x} on={f.family === x} n={n({ family: x })} onClick={() => set({ family: f.family === x ? null : x })}>
              <span className="swatch-dot" style={{ background: familyColor(x) }} /> {x}
            </Row>
          ))}
        </section>
      )}
      {!props.colorsOnly && (props.spots.length > 1 || props.area) && (
        <section>
          <h3>Where</h3>
          <AreaFilter value={props.area} onChange={props.onArea} />
          {props.spots.map((s) => (
            <Row key={s.id} on={f.where === s.id} n={n({ where: s.id })} onClick={() => set({ where: f.where === s.id ? null : s.id })}>{s.label}</Row>
          ))}
        </section>
      )}
      {props.colors.length > 1 && (
        <section>
          <h3>Color</h3>
          <div className="fs-colors">
            {props.colors.map((g) => (
              <button key={g} type="button" title={g} aria-label={g} aria-pressed={f.color === g} className={f.color === g ? "on" : ""} style={{ background: GROUP_SWATCH[g] }} onClick={() => set({ color: f.color === g ? null : g })} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/** The Tools tab of My filaments: ways to add and organize, and how this device groups the list. */
export function FilamentTools(props: {
  colorsOnly: boolean;
  noLibrary: boolean;
  onBulkAdd: () => void;
  onProductPage: () => void;
  onPlaces: () => void;
  onLabels?: () => void;
  labelCount: number;
  group: ReactNode;
  summary: string;
}) {
  const tool = (title: string, text: string, go: () => void, off = props.noLibrary) => (
    <button type="button" className="vault-tool" disabled={off} onClick={go}>
      <b>{title}</b>
      <span>{text}</span>
    </button>
  );
  return (
    <div className="vault-tools">
      <section>
        <h3>Add</h3>
        {tool(props.colorsOnly ? "Bulk add colors…" : "Bulk add spools…", "Scan barcodes to add a whole shelf at once.", props.onBulkAdd)}
        {tool("From a product page…", "Paste a store's page: SpoolBook keeps its codes, temperatures and spool size.", props.onProductPage)}
      </section>
      {!props.colorsOnly && (
        <section>
          <h3>Organize</h3>
          {tool("Locations…", "Shelves, dry boxes, dryers and bins where you keep spools.", props.onPlaces)}
          {props.onLabels && tool("Print labels…", `For the ${props.labelCount === 1 ? "spool" : `${props.labelCount} spools`} shown now.`, props.onLabels, props.noLibrary || !props.labelCount)}
        </section>
      )}
      <section>
        <h3>Filaments view</h3>
        {props.group}
        <p className="muted small">Only for this device.</p>
      </section>
      <section>
        <h3>{props.colorsOnly ? "What you have" : "On the shelf"}</h3>
        <p className="small">{props.summary}</p>
      </section>
    </div>
  );
}
