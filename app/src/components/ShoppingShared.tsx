import type { ReactNode } from "react";
import { colorGroups, colorHex, GROUP_SWATCH, guessHex, type ColorGroup } from "../colors";
import {
  SHOPPING_COLOR_FAMILIES,
  type DoIHaveResult,
  type InventoryRow,
  type ShoppingColorFamily,
  type ShoppingColorHelpers,
} from "../shopping.pure";
import type { ShoppingItem } from "../types";

/** One color rule for the connected and the offline page, so both give the same answer. */
export const SHOPPING_COLOR_HELPERS: ShoppingColorHelpers = {
  colorGroups: (c) => colorGroups(c),
  colorHex: (c) => colorHex(c),
  guessHex: (n) => guessHex(n),
  familySwatch: (fam) =>
    GROUP_SWATCH[(fam === "Other" ? "Unknown" : fam) as ColorGroup] || "#9ca3af",
};

export interface DoIHavePanelProps {
  onScanBox?: () => void;
  scanDisabled?: boolean;
  scanMsg?: string | null;
  matched?: { id: string; label: string; color?: string; hex?: string } | null;
  onClearMatch?: () => void;
  checkFamily: ShoppingColorFamily;
  onChangeFamily: (family: ShoppingColorFamily) => void;
  checkMaterial: string;
  onChangeMaterial: (material: string) => void;
  materialChoices: string[];
  doIHave: DoIHaveResult | null;
  familyInputId: string;
  materialInputId: string;
  /** Optional extra controls (e.g. text-check input on the live page). */
  extraTop?: ReactNode;
}

export function DoIHavePanel({
  onScanBox,
  scanDisabled,
  scanMsg,
  matched,
  onClearMatch,
  checkFamily,
  onChangeFamily,
  checkMaterial,
  onChangeMaterial,
  materialChoices,
  doIHave,
  familyInputId,
  materialInputId,
  extraTop,
}: DoIHavePanelProps) {
  return (
    <section className="shop-panel">
      <div className="shop-head">
        <h2>Do I have this?</h2>
        <div className="shop-controls">
          {onScanBox && (
            <button type="button" className="btn small" disabled={scanDisabled} onClick={onScanBox}>
              Scan box
            </button>
          )}
          {matched && onClearMatch && (
            <button type="button" className="btn small" onClick={onClearMatch}>
              Clear match
            </button>
          )}
        </div>
      </div>

      {extraTop}
      {scanMsg && <div className="shop-row-sub">{scanMsg}</div>}
      {matched && (
        <div className="shop-row-sub">
          Checking exact match:{" "}
          <strong>
            {matched.label}
            {matched.color ? ` (${matched.color})` : ""}
          </strong>
        </div>
      )}

      <div className="shop-controls">
        <div className="shop-field">
          <label htmlFor={familyInputId}>Color family</label>
          <select
            id={familyInputId}
            value={checkFamily}
            onChange={(e) => onChangeFamily(e.target.value as ShoppingColorFamily)}
          >
            {SHOPPING_COLOR_FAMILIES.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </div>
        <div className="shop-field">
          <label htmlFor={materialInputId}>Material</label>
          <select
            id={materialInputId}
            value={checkMaterial}
            onChange={(e) => onChangeMaterial(e.target.value)}
          >
            {materialChoices.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
      </div>

      {doIHave && (
        <div className="shop-verdict">
          <div>{doIHave.exactLine}</div>
          <div>{doIHave.sameColorLine}</div>
          <div>{doIHave.sameMaterialLine}</div>
          <div>
            <strong>{doIHave.verdict}</strong>
          </div>
        </div>
      )}
    </section>
  );
}

export interface InventoryRowItemProps {
  row: InventoryRow;
  onList: boolean;
  disabled?: boolean;
  subtitleExtra?: string;
  extraActions?: ReactNode;
  onAdd: () => void;
}

export function InventoryRowItem({
  row,
  onList,
  disabled,
  subtitleExtra,
  extraActions,
  onAdd,
}: InventoryRowItemProps) {
  return (
    <div className="shop-row">
      <div className="shop-row-main">
        <span className="shop-swatch" style={{ background: row.hex || "#9ca3af" }} />
        <div className="shop-row-text">
          <div className="shop-row-title">
            {row.label} — {row.color}
            {row.statusLabel && <span className={`shop-badge ${row.status}`}>{row.statusLabel}</span>}
          </div>
          <div className="shop-row-sub">
            {row.material} · {row.unopened} unopened, {row.open} open ({row.remainingG} g)
            {subtitleExtra ? ` · ${subtitleExtra}` : ""}
          </div>
        </div>
      </div>
      <div className="shop-row-actions">
        {extraActions}
        <button type="button" className="btn small" disabled={disabled || onList} onClick={onAdd}>
          {onList ? "On the list" : "Add to list"}
        </button>
      </div>
    </div>
  );
}

export interface ShoppingListRowProps {
  item: ShoppingItem;
  subtitle: ReactNode;
  warning?: ReactNode;
  actions: ReactNode;
}

export function ShoppingListRow({ item, subtitle, warning, actions }: ShoppingListRowProps) {
  const showColorSuffix =
    item.color && !item.name.toLowerCase().includes(item.color.toLowerCase());
  return (
    <div className={`shop-row ${item.ticked ? "shop-ticked" : ""}`}>
      <div className="shop-row-main">
        <span className="shop-swatch" style={{ background: item.hex || "#9ca3af" }} />
        <div className="shop-row-text">
          <div className="shop-row-title">
            {item.name}
            {showColorSuffix ? ` — ${item.color}` : ""}
            <span className="shop-badge">× {item.qty}</span>
          </div>
          {subtitle && <div className="shop-row-sub">{subtitle}</div>}
          {warning}
        </div>
      </div>
      <div className="shop-row-actions">{actions}</div>
    </div>
  );
}
