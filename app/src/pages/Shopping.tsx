import { useMemo, useRef, useState } from "react";
import { api } from "../api";
import { colorGroups, colorHex, GROUP_SWATCH, guessHex, type ColorGroup } from "../colors";
import { identify } from "../identify";
import { findBarcode, parseLabelText } from "../labels";
import { isSafeHttpUrl } from "../reports.pure";
import {
  buildInventoryRows,
  buildSuggestions,
  checkDoIHave,
  countByColorFamily,
  filterAndSortInventory,
  planBoughtSpools,
  SHOPPING_COLOR_FAMILIES,
  shoppingItemId,
  type InventoryRow,
  type ShoppingColorFamily,
  type ShoppingColorHelpers,
  type ShoppingData,
  type ShoppingSort,
  type ShoppingSuggestion,
} from "../shopping.pure";
import type { LabelRecord, ShoppingItem, SpoolRecord, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";

const COLOR_HELPERS: ShoppingColorHelpers = {
  colorGroups: (c) => colorGroups(c),
  colorHex: (c) => colorHex(c),
  guessHex: (n) => guessHex(n),
  familySwatch: (fam) =>
    fam === "Other" ? "#9ca3af" : GROUP_SWATCH[fam as ColorGroup] || "#9ca3af",
};

const MATERIALS = ["PLA", "PETG", "ASA", "ABS", "TPU", "PA", "PC", "Other"];

function formatPrice(price?: number, currency = "USD"): string {
  if (typeof price !== "number" || !Number.isFinite(price)) return "";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(price);
  } catch {
    return `${currency} ${price.toFixed(2)}`;
  }
}

function buyAgainLabel(v?: "yes" | "maybe" | "no"): string {
  if (v === "yes") return "Buy again";
  if (v === "maybe") return "Maybe buy again";
  if (v === "no") return "Don't buy again";
  return "";
}

function nextLabelCode(taken: Set<string>): string {
  const alphabet = "23456789abcdefghjkmnpqrstuvwxyz";
  for (let attempt = 0; attempt < 200; attempt += 1) {
    let code = "";
    for (let i = 0; i < 6; i += 1) {
      code += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    if (!taken.has(code)) {
      taken.add(code);
      return code;
    }
  }
  throw new Error("Could not generate a unique label code.");
}

export default function Shopping() {
  const ws = useWorkshop();
  const currency = (ws.stashSettings?.record as { currency?: string } | undefined)?.currency || "USD";
  const [tab, setTab] = useState<"have" | "list">("have");
  const [sort, setSort] = useState<ShoppingSort>("low");
  const [query, setQuery] = useState("");
  const [colorFilter, setColorFilter] = useState<ShoppingColorFamily | "All">("All");

  // "Do I have this?" state
  const [checkColor, setCheckColor] = useState("Black");
  const [checkMaterial, setCheckMaterial] = useState("PETG");
  const [checkHex, setCheckHex] = useState<string | undefined>(undefined);
  const [scanText, setScanText] = useState("");
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  // Add item by hand state
  const [manualOpen, setManualOpen] = useState(false);
  const [mName, setMName] = useState("");
  const [mColor, setMColor] = useState("");
  const [mMaterial, setMMaterial] = useState("PLA");
  const [mQty, setMQty] = useState(1);
  const [mStore, setMStore] = useState("");
  const [mNote, setMNote] = useState("");

  // Bought check modal state
  const [buying, setBuying] = useState<StoredRecord<ShoppingItem> | null>(null);
  const [buyQty, setBuyQty] = useState(1);
  const [buyPrice, setBuyPrice] = useState("");
  const [buyStore, setBuyStore] = useState("");
  const [buyPrintLabels, setBuyPrintLabels] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const buyingGuard = useRef<Set<string>>(new Set());

  const data: ShoppingData = useMemo(
    () => ({
      reagents: ws.loaded?.reagents ?? [],
      stash: ws.stash.map((s) => s.record),
      spools: ws.spools.map((s) => s.record),
      prints: ws.prints.map((p) => p.record),
      items: ws.shoppingItems,
    }),
    [ws.loaded, ws.stash, ws.spools, ws.prints, ws.shoppingItems],
  );

  const inventoryRows = useMemo(
    () => buildInventoryRows(data, Date.now(), COLOR_HELPERS),
    [data],
  );
  const filteredRows = useMemo(
    () => filterAndSortInventory(inventoryRows, sort, query, colorFilter),
    [inventoryRows, sort, query, colorFilter],
  );
  const familyCounts = useMemo(
    () => countByColorFamily(data.spools, COLOR_HELPERS),
    [data.spools],
  );
  const suggestions = useMemo(
    () => buildSuggestions(data, Date.now(), COLOR_HELPERS),
    [data],
  );
  const checkAnswer = useMemo(
    () =>
      checkDoIHave(
        data,
        { color: checkColor, hex: checkHex, material: checkMaterial },
        Date.now(),
        COLOR_HELPERS,
      ),
    [data, checkColor, checkHex, checkMaterial],
  );

  const visibleItems = useMemo(
    () =>
      data.items
        .filter((r) => !r.record.deleted_at)
        .sort((a, b) => {
          const bt = a.record.ticked ? 1 : 0;
          const bt2 = b.record.ticked ? 1 : 0;
          if (bt !== bt2) return bt - bt2;
          return (b.record.added_at || "").localeCompare(a.record.added_at || "");
        }),
    [data.items],
  );
  const openCount = visibleItems.filter((r) => !r.record.ticked).length;
  const tickedItems = visibleItems.filter((r) => r.record.ticked);

  async function saveItem(rec: ShoppingItem, existing?: StoredRecord<ShoppingItem>) {
    setError(null);
    const saved = await api.saveRecord<ShoppingItem>(
      "shopping_item",
      rec,
      existing?.path,
      existing?.version,
    );
    ws.patchRecord("shopping_item", saved);
    return saved;
  }

  async function addFromRow(row: InventoryRow) {
    setSaving(true);
    setNotice(null);
    try {
      const id = shoppingItemId(`${row.label}-${row.color}`);
      await saveItem({
        id,
        schema: 1,
        reagent_id: row.reagentId,
        brand: row.brand,
        material: row.material,
        name: row.label,
        color: row.color,
        hex: row.hex,
        qty: 1,
        store_url: isSafeHttpUrl(row.storeUrl) ? row.storeUrl : undefined,
        price: row.price,
        buy_again: row.buyAgain,
        ticked: false,
        added_at: new Date().toISOString(),
      });
      setNotice(`Added ${row.label} (${row.color}) to List.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function addFromSuggestion(s: ShoppingSuggestion) {
    setSaving(true);
    setNotice(null);
    try {
      const id = shoppingItemId(`${s.label}-${s.color || "any"}`);
      await saveItem({
        id,
        schema: 1,
        reagent_id: s.reagentId,
        brand: s.brand,
        material: s.material,
        name: s.label,
        color: s.color,
        hex: s.hex,
        qty: s.suggestedQty,
        note: s.reason,
        store_url: isSafeHttpUrl(s.storeUrl) ? s.storeUrl : undefined,
        price: s.price,
        buy_again: s.buyAgain,
        ticked: false,
        added_at: new Date().toISOString(),
      });
      setNotice(`Added ${s.label}${s.color ? ` (${s.color})` : ""} × ${s.suggestedQty} to List.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function addManual(e: React.FormEvent) {
    e.preventDefault();
    const name = mName.trim();
    if (!name) return;
    setSaving(true);
    setNotice(null);
    try {
      const color = mColor.trim() || undefined;
      await saveItem({
        id: shoppingItemId(`${name}-${color || ""}`),
        schema: 1,
        name,
        material: mMaterial || undefined,
        color,
        hex: color ? guessHex(color) : undefined,
        qty: Math.max(1, Math.min(100, Number(mQty) || 1)),
        store: mStore.trim() || undefined,
        note: mNote.trim() || undefined,
        ticked: false,
        added_at: new Date().toISOString(),
      });
      setMName("");
      setMColor("");
      setMQty(1);
      setMStore("");
      setMNote("");
      setManualOpen(false);
      setNotice(`Added ${name} to List.`);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  async function toggleTick(entry: StoredRecord<ShoppingItem>) {
    setSaving(true);
    setNotice(null);
    try {
      const ticked = !entry.record.ticked;
      await saveItem(
        {
          ...entry.record,
          ticked,
          ticked_at: new Date().toISOString(),
        },
        entry,
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function removeItem(entry: StoredRecord<ShoppingItem>) {
    setSaving(true);
    setNotice(null);
    try {
      await saveItem(
        {
          ...entry.record,
          deleted_at: new Date().toISOString(),
        },
        entry,
      );
      setNotice(`Removed ${entry.record.name}.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  async function clearTicked() {
    setSaving(true);
    setNotice(null);
    try {
      const nowIso = new Date().toISOString();
      for (const entry of tickedItems) {
        await saveItem({ ...entry.record, deleted_at: nowIso }, entry);
      }
      setNotice(`Cleared ${tickedItems.length} ticked ${tickedItems.length === 1 ? "item" : "items"}.`);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  }

  function openBought(entry: StoredRecord<ShoppingItem>) {
    setBuying(entry);
    setBuyQty(entry.record.qty || 1);
    setBuyPrice(typeof entry.record.price === "number" ? String(entry.record.price) : "");
    setBuyStore(entry.record.store || "");
    setBuyPrintLabels(false);
    setError(null);
  }

  async function confirmBought(e: React.FormEvent) {
    e.preventDefault();
    if (!buying) return;
    const itemId = buying.record.id;
    if (buyingGuard.current.has(itemId) || buying.record.bought_at) {
      setNotice("Already added to your spools.");
      setBuying(null);
      return;
    }
    buyingGuard.current.add(itemId);
    setSaving(true);
    setError(null);
    try {
      const parsedPrice = buyPrice.trim() ? Number(buyPrice) : undefined;
      const plan = planBoughtSpools(buying.record, {
        qty: Math.max(1, Math.min(100, Number(buyQty) || 1)),
        price: parsedPrice !== undefined && Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : undefined,
        store: buyStore.trim() || undefined,
        existingSpoolIds: ws.spools.map((s) => s.record.id),
      });
      if (plan.alreadyBought) {
        setNotice("Already added to your spools.");
        setBuying(null);
        return;
      }

      const createdSpools: StoredRecord<SpoolRecord>[] = [];
      for (const sp of plan.spools) {
        const saved = await api.saveRecord<SpoolRecord>("spool", sp);
        ws.patchRecord("spool", saved);
        createdSpools.push(saved);
      }

      if (buyPrintLabels && createdSpools.length > 0) {
        const taken = new Set(ws.labels.map((l) => l.record.id));
        for (const sp of createdSpools) {
          const code = nextLabelCode(taken);
          const lbl: LabelRecord = {
            id: code,
            target: { kind: "spool", id: sp.record.id },
            created: new Date().toISOString(),
          };
          const savedLbl = await api.saveRecord<LabelRecord>("label", lbl);
          ws.patchRecord("label", savedLbl);
        }
      }

      await saveItem(plan.updatedItem, buying);
      setNotice(
        `Added ${createdSpools.length} ${createdSpools.length === 1 ? "spool" : "spools"} to your stash${buyPrintLabels ? " and created labels" : ""}.`,
      );
      setBuying(null);
    } catch (err) {
      setError(String(err));
    } finally {
      buyingGuard.current.delete(itemId);
      setSaving(false);
    }
  }

  function runScanCheck(e: React.FormEvent) {
    e.preventDefault();
    const raw = scanText.trim();
    if (!raw) return;
    setChecking(true);
    setScanMsg(null);
    try {
      const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const direct = /^\d{8,14}$/.test(raw) ? findBarcode(ws, raw) : null;
      const parsed = parseLabelText(lines);
      const codes = [raw, parsed.sku].filter((c): c is string => Boolean(c));
      const res = identify(ws, codes, lines);
      const top = direct
        ? { r: direct.r, color: direct.color, hex: direct.hex }
        : res.candidates[0]
          ? { r: res.candidates[0].r, color: res.candidates[0].color, hex: res.candidates[0].hex }
          : null;
      if (top) {
        const mat = top.r.reagent.material || top.r.reagent.family;
        if (mat) setCheckMaterial(mat);
        if (top.color) setCheckColor(top.color);
        setCheckHex(top.hex);
        setScanMsg(`Matched ${top.r.reagent.brand} ${top.r.reagent.name}${top.color ? ` (${top.color})` : ""}.`);
      } else {
        setScanMsg("No exact box match found. Pick the color and material below.");
      }
    } catch (err) {
      setScanMsg(`Couldn't read that label: ${String(err)}`);
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="page">
      <div className="page-head" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1 style={{ margin: 0 }}>Shopping</h1>
          <p className="muted" style={{ margin: "4px 0 0" }}>
            Check what you already have, see what's running low, and share one list across your devices.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            type="button"
            className={tab === "have" ? "btn primary" : "btn"}
            onClick={() => setTab("have")}
          >
            What I have
          </button>
          <button
            type="button"
            className={tab === "list" ? "btn primary" : "btn"}
            onClick={() => setTab("list")}
          >
            List{openCount > 0 ? ` (${openCount})` : ""}
          </button>
        </div>
      </div>

      {notice && (
        <div className="panel" role="status" style={{ marginTop: 12, padding: "10px 14px", borderLeft: "4px solid var(--ok, #3b8c52)" }}>
          {notice}
        </div>
      )}
      {error && (
        <div className="panel" role="alert" style={{ marginTop: 12, padding: "10px 14px", borderLeft: "4px solid var(--bad, #c93b32)" }}>
          {error}
        </div>
      )}

      {tab === "have" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 16 }}>
          <section className="panel" style={{ padding: 16 }}>
            <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>Do I have this?</h2>
            <form onSubmit={runScanCheck} style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
              <input
                type="text"
                aria-label="Scan barcode or paste label text"
                placeholder="Scan a box barcode or paste label text"
                value={scanText}
                onChange={(e) => setScanText(e.target.value)}
                style={{ flex: "1 1 240px", minWidth: 0 }}
              />
              <button type="submit" className="btn" disabled={checking}>
                Check label
              </button>
            </form>
            {scanMsg && <p className="muted" style={{ margin: "0 0 12px" }}>{scanMsg}</p>}

            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "end", marginBottom: 12 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>Color</span>
                <select
                  value={checkColor}
                  onChange={(e) => {
                    setCheckColor(e.target.value);
                    setCheckHex(undefined);
                  }}
                >
                  {SHOPPING_COLOR_FAMILIES.map((f) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="muted" style={{ fontSize: 12 }}>Material</span>
                <select value={checkMaterial} onChange={(e) => setCheckMaterial(e.target.value)}>
                  {MATERIALS.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </label>
            </div>

            <div style={{ display: "grid", gap: 6, padding: 12, borderRadius: 8, background: "var(--surface-2, rgba(127,127,127,0.08))" }}>
              <div><strong>{checkAnswer.exactLine}</strong></div>
              <div>{checkAnswer.sameColorLine}</div>
              <div>{checkAnswer.sameMaterialLine}</div>
              <div className="muted">{checkAnswer.verdict}</div>
            </div>
          </section>

          <section className="panel" style={{ padding: 16 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
              <input
                type="search"
                aria-label="Search inventory"
                placeholder="Search brand, material, color..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                style={{ flex: "1 1 220px", minWidth: 0 }}
              />
              <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span className="muted" style={{ fontSize: 13 }}>Sort</span>
                <select value={sort} onChange={(e) => setSort(e.target.value as ShoppingSort)}>
                  <option value="low">Low first</option>
                  <option value="color">Color</option>
                  <option value="material">Material</option>
                  <option value="brand">Brand</option>
                </select>
              </label>
            </div>

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14 }}>
              <button
                type="button"
                className={colorFilter === "All" ? "btn primary" : "btn"}
                onClick={() => setColorFilter("All")}
                style={{ padding: "4px 10px", fontSize: 13 }}
              >
                All ({familyCounts.uniqueTotal})
              </button>
              {SHOPPING_COLOR_FAMILIES.filter((f) => familyCounts.byFamily[f] > 0).map((fam) => (
                <button
                  key={fam}
                  type="button"
                  className={colorFilter === fam ? "btn primary" : "btn"}
                  onClick={() => setColorFilter(fam)}
                  style={{ padding: "4px 10px", fontSize: 13, display: "inline-flex", alignItems: "center", gap: 6 }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: "50%",
                      background: COLOR_HELPERS.familySwatch?.(fam) || "#9ca3af",
                      border: "1px solid rgba(0,0,0,0.2)",
                      display: "inline-block",
                    }}
                  />
                  <span>{fam} ({familyCounts.byFamily[fam]})</span>
                </button>
              ))}
            </div>

            {filteredRows.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>No spools match this filter.</p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {filteredRows.map((row) => {
                  const swatch = row.hex || COLOR_HELPERS.familySwatch?.(row.colorFamilies[0] || "Other") || "#9ca3af";
                  const priceText = formatPrice(row.price, currency);
                  const ba = buyAgainLabel(row.buyAgain);
                  return (
                    <div
                      key={row.key}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        flexWrap: "wrap",
                        padding: "10px 12px",
                        borderRadius: 8,
                        border: "1px solid var(--border, rgba(127,127,127,0.2))",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: "1 1 220px" }}>
                        <span
                          aria-label={`Color swatch ${row.color}`}
                          style={{
                            width: 18,
                            height: 18,
                            borderRadius: "50%",
                            background: swatch,
                            border: "1px solid rgba(0,0,0,0.25)",
                            flexShrink: 0,
                          }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <strong>{row.label}</strong>
                            <span className="muted">{row.color}</span>
                            <span className="muted" style={{ fontSize: 12 }}>{row.material}</span>
                            {row.statusLabel && (
                              <span
                                style={{
                                  fontSize: 12,
                                  fontWeight: 600,
                                  padding: "1px 6px",
                                  borderRadius: 4,
                                  border: "1px solid currentColor",
                                }}
                              >
                                {row.statusLabel}
                              </span>
                            )}
                          </div>
                          <div className="muted" style={{ fontSize: 13 }}>
                            {row.unopened} unopened, {row.open} open ({row.remainingG} g)
                            {priceText ? ` · Last price ${priceText}` : ""}
                            {ba ? ` · ${ba}` : ""}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn"
                        disabled={saving}
                        onClick={() => addFromRow(row)}
                      >
                        Add to list
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {tab === "list" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 16 }}>
          <section className="panel" style={{ padding: 16 }}>
            <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>Suggested to buy</h2>
            {suggestions.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>
                Nothing is below its minimum or running out soon.
              </p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {suggestions.map((s) => {
                  const priceText = formatPrice(s.price, currency);
                  const ba = buyAgainLabel(s.buyAgain);
                  return (
                    <div
                      key={s.key}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        flexWrap: "wrap",
                        padding: "10px 12px",
                        borderRadius: 8,
                        border: "1px solid var(--border, rgba(127,127,127,0.2))",
                      }}
                    >
                      <div style={{ minWidth: 0, flex: "1 1 240px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong>{s.label}{s.color ? ` (${s.color})` : ""}</strong>
                          <span style={{ fontSize: 12, fontWeight: 600 }}>
                            {s.status === "out" ? "Out" : s.status === "low" ? "Low" : "Soon"}
                          </span>
                          <span className="muted" style={{ fontSize: 12 }}>Buy {s.suggestedQty}</span>
                        </div>
                        <div className="muted" style={{ fontSize: 13 }}>
                          {s.reason} · {s.daysLeftLabel}
                          {priceText ? ` · Last price ${priceText}` : ""}
                          {ba ? ` · ${ba}` : ""}
                        </div>
                        {isSafeHttpUrl(s.storeUrl) && (
                          <a href={s.storeUrl} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>
                            Store link
                          </a>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn"
                        disabled={saving}
                        onClick={() => addFromSuggestion(s)}
                      >
                        Add to list
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="panel" style={{ padding: 16 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
              <h2 style={{ margin: 0, fontSize: 18 }}>Shopping list</h2>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button type="button" className="btn primary" onClick={() => setManualOpen((v) => !v)}>
                  {manualOpen ? "Close form" : "Add item"}
                </button>
                {tickedItems.length > 0 && (
                  <button type="button" className="btn" disabled={saving} onClick={clearTicked}>
                    Clear ticked ({tickedItems.length})
                  </button>
                )}
              </div>
            </div>

            {manualOpen && (
              <form
                onSubmit={addManual}
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                  gap: 10,
                  padding: 12,
                  marginBottom: 14,
                  borderRadius: 8,
                  background: "var(--surface-2, rgba(127,127,127,0.08))",
                }}
              >
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span className="muted" style={{ fontSize: 12 }}>Name</span>
                  <input value={mName} onChange={(e) => setMName(e.target.value)} placeholder="e.g. SUNLU PLA+" required />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span className="muted" style={{ fontSize: 12 }}>Color</span>
                  <input value={mColor} onChange={(e) => setMColor(e.target.value)} placeholder="Black" />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span className="muted" style={{ fontSize: 12 }}>Material</span>
                  <select value={mMaterial} onChange={(e) => setMMaterial(e.target.value)}>
                    {MATERIALS.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span className="muted" style={{ fontSize: 12 }}>Quantity</span>
                  <input type="number" min={1} max={100} value={mQty} onChange={(e) => setMQty(Number(e.target.value))} />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span className="muted" style={{ fontSize: 12 }}>Store</span>
                  <input value={mStore} onChange={(e) => setMStore(e.target.value)} placeholder="Optional" />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span className="muted" style={{ fontSize: 12 }}>Note</span>
                  <input value={mNote} onChange={(e) => setMNote(e.target.value)} placeholder="Optional" />
                </label>
                <div style={{ display: "flex", alignItems: "end" }}>
                  <button type="submit" className="btn primary" disabled={saving}>Save to list</button>
                </div>
              </form>
            )}

            {visibleItems.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>Your shopping list is empty.</p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {visibleItems.map((entry) => {
                  const it = entry.record;
                  const priceText = formatPrice(it.price, currency);
                  const ba = buyAgainLabel(it.buy_again);
                  return (
                    <div
                      key={it.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        flexWrap: "wrap",
                        padding: "10px 12px",
                        borderRadius: 8,
                        border: "1px solid var(--border, rgba(127,127,127,0.2))",
                        opacity: it.ticked ? 0.72 : 1,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "start", gap: 10, minWidth: 0, flex: "1 1 240px" }}>
                        <input
                          type="checkbox"
                          checked={Boolean(it.ticked)}
                          onChange={() => toggleTick(entry)}
                          aria-label={`Mark ${it.name} ${it.ticked ? "not done" : "done"}`}
                          style={{ marginTop: 4 }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                            <strong style={{ textDecoration: it.ticked ? "line-through" : "none" }}>
                              {it.name}{it.color ? ` (${it.color})` : ""} × {it.qty}
                            </strong>
                            {it.bought_at && <span className="muted" style={{ fontSize: 12 }}>Added to stash</span>}
                          </div>
                          <div className="muted" style={{ fontSize: 13 }}>
                            {[
                              it.material,
                              it.store,
                              priceText ? `Last price ${priceText}` : "",
                              ba,
                              it.note,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                          {isSafeHttpUrl(it.store_url) && (
                            <a href={it.store_url} target="_blank" rel="noreferrer" style={{ fontSize: 13 }}>
                              Store link
                            </a>
                          )}
                        </div>
                      </div>

                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {!it.bought_at && (
                          <button type="button" className="btn primary" disabled={saving} onClick={() => openBought(entry)}>
                            Bought
                          </button>
                        )}
                        <button type="button" className="btn" disabled={saving} onClick={() => toggleTick(entry)}>
                          {it.ticked ? "Undo" : "Tick off"}
                        </button>
                        <button type="button" className="btn" disabled={saving} onClick={() => removeItem(entry)}>
                          Remove
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {buying && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Mark as bought"
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.45)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
            zIndex: 50,
          }}
        >
          <form
            onSubmit={confirmBought}
            className="panel"
            style={{ width: "100%", maxWidth: 420, padding: 20, display: "flex", flexDirection: "column", gap: 12 }}
          >
            <h2 style={{ margin: 0, fontSize: 18 }}>Add bought spools</h2>
            <p className="muted" style={{ margin: 0 }}>
              {buying.record.name}{buying.record.color ? ` (${buying.record.color})` : ""}
            </p>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="muted" style={{ fontSize: 12 }}>How many spools?</span>
              <input
                type="number"
                min={1}
                max={100}
                value={buyQty}
                onChange={(e) => setBuyQty(Number(e.target.value))}
                required
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="muted" style={{ fontSize: 12 }}>Price per spool ({currency})</span>
              <input
                type="number"
                min={0}
                step="0.01"
                value={buyPrice}
                onChange={(e) => setBuyPrice(e.target.value)}
                placeholder="Optional"
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <span className="muted" style={{ fontSize: 12 }}>Store or place</span>
              <input
                type="text"
                value={buyStore}
                onChange={(e) => setBuyStore(e.target.value)}
                placeholder="Optional"
              />
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="checkbox"
                checked={buyPrintLabels}
                onChange={(e) => setBuyPrintLabels(e.target.checked)}
              />
              <span>Create blank labels for these spools</span>
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <button type="button" className="btn" onClick={() => setBuying(null)} disabled={saving}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={saving}>
                {saving ? "Adding..." : "Add spools"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
