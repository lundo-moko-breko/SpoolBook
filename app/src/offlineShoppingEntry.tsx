import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { applyAppearance, cleanAppearance } from "./theme";
import { findBarcode, identify, parseLabelText } from "./identify.pure";
import {
  DoIHavePanel,
  InventoryRowItem,
  SHOPPING_COLOR_HELPERS,
  ShoppingListRow,
} from "./components/ShoppingShared";
import {
  buildInventoryRows,
  checkDoIHave,
  countByColorFamily,
  filterAndSortInventory,
  isOnShoppingList,
  SHOPPING_COLOR_FAMILIES,
  shoppingItemId,
  type InventoryRow,
  type ShoppingColorFamily,
  type ShoppingSort,
} from "./shopping.pure";
import {
  applyOfflineQueueToCopyData,
  formatCopyAge,
  readShoppingCopy,
  type ShoppingCopySuggestion,
  type ShoppingOfflineChange,
} from "./shoppingCopy.pure";
import type { ResolvedReagent } from "./types";

// The phone's light/dark setting until the copy is read; the copy carries the look chosen in SpoolBook.
applyAppearance(cleanAppearance(null));

/**
 * Restricted native bridge injected ONLY into the offline Shopping WebView.
 * Never has access to the full Bridge, tokens, or network.
 */
interface OfflineBridge {
  readCopy(): Promise<string>;
  readQueue(): Promise<string>;
  saveEntry(entryJson: string): Promise<boolean>;
  scanOnce(): Promise<{ codes?: { text: string }[]; lines?: string[] } | null>;
  copyText(text: string): Promise<boolean>;
  leave(): void;
  openLiveShopping?(): void;
  getHubBack?(): Promise<boolean>;
}

function getOfflineBridge(): OfflineBridge | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { spoolbookOffline?: OfflineBridge }).spoolbookOffline ?? null;
}

function makeEntryId(): string {
  return `off-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function OfflineShoppingApp() {
  const bridge = useMemo(() => getOfflineBridge(), []);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rawCopy, setRawCopy] = useState<string | null>(null);
  const [queue, setQueue] = useState<ShoppingOfflineChange[]>([]);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const [queueUnreadable, setQueueUnreadable] = useState(false);
  const [hubBack, setHubBack] = useState(false);

  const [tab, setTab] = useState<"list" | "have">("list");
  const [sort, setSort] = useState<ShoppingSort>("low");
  const [query, setQuery] = useState("");
  const [colorFilter, setColorFilter] = useState<ShoppingColorFamily | "All">("All");

  // "Do I have this?" state
  const [checkFamily, setCheckFamily] = useState<ShoppingColorFamily>("Black");
  const [checkMaterial, setCheckMaterial] = useState("PLA");
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  // After an unknown box, no answer until a color or material is picked for it.
  const [noMatch, setNoMatch] = useState(false);
  const [matched, setMatched] = useState<{ id: string; label: string; color?: string; hex?: string } | null>(null);

  // Add by hand
  const [addName, setAddName] = useState("");
  const [addColor, setAddColor] = useState("");
  const [addMaterial, setAddMaterial] = useState("PLA");
  const [addQty, setAddQty] = useState("1");

  // Feedback
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function init() {
      if (!bridge) {
        if (active) {
          setLoadError("Connect once to refresh.");
          setLoading(false);
        }
        return;
      }
      try {
        const [copyStr, queueStr, initialHubBack] = await Promise.all([
          bridge.readCopy(),
          bridge.readQueue(),
          bridge.getHubBack ? bridge.getHubBack().catch(() => false) : Promise.resolve(false),
        ]);
        if (!active) return;
        setRawCopy(copyStr || "");
        setHubBack(Boolean(initialHubBack));
        try {
          const parsed = JSON.parse(queueStr || "[]");
          if (Array.isArray(parsed)) {
            setQueue(parsed);
            setQueueUnreadable(false);
          } else {
            setQueue([]);
            setQueueUnreadable(true);
          }
        } catch {
          setQueue([]);
          setQueueUnreadable(true);
        }
      } catch {
        if (active) setLoadError("Connect once to refresh.");
      } finally {
        if (active) setLoading(false);
      }
    }
    init();

    const onHubBack = (e: Event) => {
      const detail = (e as CustomEvent<{ online?: boolean }>).detail;
      if (detail && typeof detail.online === "boolean") {
        setHubBack(detail.online);
      } else {
        setHubBack(true);
      }
    };
    window.addEventListener("spoolbook-hub-back", onHubBack);
    return () => {
      active = false;
      window.removeEventListener("spoolbook-hub-back", onHubBack);
    };
  }, [bridge]);

  // Once connected, the app behind this page sends the waiting changes and saves a new copy: follow along.
  useEffect(() => {
    if (!bridge || !hubBack) return;
    const timer = window.setInterval(async () => {
      try {
        const [copyStr, queueStr] = await Promise.all([bridge.readCopy(), bridge.readQueue()]);
        const waiting = JSON.parse(queueStr || "[]");
        if (!copyStr || !Array.isArray(waiting)) return;
        setRawCopy(copyStr);
        setQueue((prev) => (JSON.stringify(prev) === JSON.stringify(waiting) ? prev : waiting));
        // "Will sync when connected" is no longer true once everything was sent.
        if (waiting.length === 0 && queueRef.current.length > 0) setNotice(null);
      } catch {
        // Keep what is on screen; the next round tries again.
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [bridge, hubBack]);

  const parsed = useMemo(() => {
    if (rawCopy === null) return null;
    if (!rawCopy.trim()) {
      return { ok: false as const, reason: "invalid" as const, message: "Connect once to refresh." };
    }
    return readShoppingCopy(rawCopy);
  }, [rawCopy]);

  const look = parsed?.ok ? JSON.stringify(parsed.copy.appearance ?? null) : null;
  useLayoutEffect(() => {
    if (look) applyAppearance(cleanAppearance(JSON.parse(look)));
  }, [look]);

  const mergedData = useMemo(() => {
    if (!parsed || !parsed.ok) return null;
    return {
      ...parsed.data,
      items: applyOfflineQueueToCopyData(parsed.data.items, queue),
    };
  }, [parsed, queue]);

  const age = useMemo(() => {
    if (!parsed || !parsed.ok) return null;
    return formatCopyAge(parsed.copy.savedAt);
  }, [parsed]);

  const materialChoices = useMemo(() => {
    const set = new Set<string>(["PLA", "PETG", "ABS", "ASA", "TPU"]);
    for (const r of mergedData?.reagents ?? []) {
      const m = (r.reagent.material || r.reagent.family || "").trim();
      if (m) set.add(m);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [mergedData]);

  const inventoryRows = useMemo(
    () => (mergedData ? buildInventoryRows(mergedData, undefined, SHOPPING_COLOR_HELPERS) : []),
    [mergedData],
  );
  const visibleRows = useMemo(
    () => filterAndSortInventory(inventoryRows, sort, query, colorFilter),
    [inventoryRows, sort, query, colorFilter],
  );
  const colorCounts = useMemo(
    () =>
      mergedData
        ? countByColorFamily(mergedData.spools, SHOPPING_COLOR_HELPERS, mergedData.stash, mergedData.reagents)
        : null,
    [mergedData],
  );
  const doIHave = useMemo(
    () =>
      mergedData
        ? checkDoIHave(mergedData, {
            colorFamily: checkFamily,
            material: checkMaterial,
            reagentId: matched?.id,
            reagentColor: matched?.color,
            hex: matched?.hex,
          }, undefined, SHOPPING_COLOR_HELPERS)
        : null,
    [mergedData, checkFamily, checkMaterial, matched],
  );

  const visibleItems = useMemo(
    () =>
      (mergedData?.items ?? [])
        .filter((r) => !r.record.deleted_at)
        .sort((a, b) => {
          const bt = a.record.ticked ? 1 : 0;
          const bt2 = b.record.ticked ? 1 : 0;
          if (bt !== bt2) return bt - bt2;
          return (b.record.added_at || "").localeCompare(a.record.added_at || "");
        }),
    [mergedData],
  );
  const openCount = visibleItems.filter((r) => !r.record.ticked).length;
  const suggestions: ShoppingCopySuggestion[] = parsed && parsed.ok ? parsed.copy.suggestions : [];

  async function enqueue(entry: ShoppingOfflineChange, okMsg?: string) {
    if (!bridge) return;
    if (queueUnreadable) {
      setNotice("Could not read waiting changes on this phone. Reconnect to avoid overwriting them.");
      return;
    }
    const saved = await bridge.saveEntry(JSON.stringify(entry));
    if (saved) {
      setQueue((prev) => (prev.some((e) => e.entry_id === entry.entry_id) ? prev : [...prev, entry]));
      if (okMsg) setNotice(okMsg);
    } else {
      setNotice("Could not save change on this phone.");
    }
  }

  async function handleScanBox() {
    if (!bridge || !mergedData) return;
    setScanMsg(null);
    const reading = await bridge.scanOnce();
    if (!reading) return;
    const codes = (reading.codes ?? []).map((c) => c.text.trim()).filter(Boolean);
    const lines = (reading.lines ?? []).map((l) => l.trim()).filter(Boolean);

    const reagentById = new Map<string, ResolvedReagent>(
      mergedData.reagents.map((r) => [r.id, r]),
    );
    const source = {
      loaded: { reagents: mergedData.reagents },
      stash: mergedData.stash.map((s) => ({ path: "", version: "", record: s })),
      reagentById,
      labels: [],
    };

    const parsedLabel = parseLabelText(lines);
    const direct = codes
      .map((code) => findBarcode(source, code))
      .find((hit): hit is NonNullable<typeof hit> => hit !== null);
    const allCodes = [...codes, ...(parsedLabel.sku ? [parsedLabel.sku] : [])];
    const res = identify(source, allCodes, lines);
    const top = direct
      ? { r: direct.r, color: direct.color, hex: direct.hex }
      : res.candidates[0]
        ? { r: res.candidates[0].r, color: res.candidates[0].color, hex: res.candidates[0].hex }
        : null;

    if (top) {
      const mat = (top.r.reagent.material || top.r.reagent.family || "").trim();
      if (mat) setCheckMaterial(mat);
      setMatched({
        id: top.r.id,
        label: `${top.r.reagent.brand} ${top.r.reagent.name}`,
        color: top.color,
        hex: top.hex,
      });
      const name = `${top.r.reagent.brand} ${top.r.reagent.name}${top.color ? ` (${top.color})` : ""}`;
      // This copy only knows your own filaments, so words alone can't rule out one you don't have.
      setScanMsg(direct || res.candidates[0]?.sure
        ? `Matched ${name}.`
        : `Closest of yours: ${name}. Check that the name on the box is the same.`);
      setNoMatch(false);
    } else {
      setMatched(null);
      setNoMatch(true);
      setScanMsg("This box isn't in your offline copy. Pick its color and material below.");
    }
  }

  async function addFromRow(row: InventoryRow) {
    if (!mergedData || isOnShoppingList(mergedData.items, row.reagentId, row.color)) return;
    const now = new Date().toISOString();
    await enqueue(
      {
        entry_id: makeEntryId(),
        item_id: shoppingItemId(`${row.label}-${row.color}`),
        at: now,
        kind: "add",
        patch: {
          reagent_id: row.reagentId,
          brand: row.brand,
          material: row.material,
          name: row.label,
          color: row.color,
          hex: row.hex,
          qty: 1,
          ticked: false,
          added_at: now,
        },
      },
      `Added ${row.label} (${row.color}). Will sync when connected.`,
    );
  }

  async function addFromSuggestion(s: ShoppingCopySuggestion) {
    if (!mergedData || isOnShoppingList(mergedData.items, s.reagentId, s.color)) return;
    const now = new Date().toISOString();
    await enqueue(
      {
        entry_id: makeEntryId(),
        item_id: shoppingItemId(`${s.label}-${s.color || "any"}`),
        at: now,
        kind: "add",
        patch: {
          reagent_id: s.reagentId,
          brand: s.brand,
          material: s.material,
          name: s.label,
          color: s.color,
          hex: s.hex,
          qty: s.suggestedQty,
          ticked: false,
          added_at: now,
        },
      },
      `Added ${s.label}. Will sync when connected.`,
    );
  }

  async function addByHand(e: React.FormEvent) {
    e.preventDefault();
    const name = addName.trim();
    if (!name) return;
    const now = new Date().toISOString();
    const qty = Math.max(1, Math.min(100, Number(addQty) || 1));
    await enqueue(
      {
        entry_id: makeEntryId(),
        item_id: shoppingItemId(name),
        at: now,
        kind: "add",
        patch: {
          name,
          color: addColor.trim() || undefined,
          material: addMaterial.trim() || undefined,
          qty,
          ticked: false,
          added_at: now,
        },
      },
      `Added ${name}. Will sync when connected.`,
    );
    setAddName("");
    setAddColor("");
    setAddQty("1");
  }

  if (loading) {
    return (
      <div className="shop-page">
        <div className="shop-panel">Loading offline copy…</div>
      </div>
    );
  }

  if (loadError || !parsed || !parsed.ok || !mergedData) {
    return (
      <div className="shop-page">
        <div className="shop-head">
          <h1>Shopping (offline)</h1>
          {bridge && (
            <button type="button" className="btn small" onClick={() => bridge.leave()}>
              Back
            </button>
          )}
        </div>
        <div className="shop-panel">
          <p>{loadError || (!parsed?.ok ? parsed?.message : "Connect once to refresh.")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="shop-page">
      <div className="shop-head">
        <div>
          <h1>Shopping</h1>
          {age && (
            <div className={age.isStale ? "shop-err" : "shop-row-sub"}>
              {age.label}
              {queueUnreadable
                ? " · Waiting changes unreadable"
                : queue.length > 0
                  ? ` · ${queue.length} waiting to sync`
                  : ""}
            </div>
          )}
        </div>
        {bridge && (
          <button type="button" className="btn small" onClick={() => bridge.leave()}>
            Back
          </button>
        )}
      </div>

      {queueUnreadable && (
        <div className="shop-err">
          Could not read waiting offline changes on this phone. New offline changes are paused so nothing is lost.
        </div>
      )}

      {hubBack && (
        <div className="shop-note">
          Connected again.{" "}
          <button
            type="button"
            className="btn small primary"
            onClick={() => (bridge?.openLiveShopping ? bridge.openLiveShopping() : bridge?.leave())}
          >
            Open live Shopping
          </button>
        </div>
      )}

      <div className="lore-tabs" role="tablist" aria-label="Shopping">
        <button role="tab" aria-selected={tab === "list"} className={tab === "list" ? "on" : ""} onClick={() => setTab("list")}>
          List {openCount > 0 && <span className="lore-tab-count">{openCount}</span>}
        </button>
        <button role="tab" aria-selected={tab === "have"} className={tab === "have" ? "on" : ""} onClick={() => setTab("have")}>
          What I have
        </button>
      </div>

      {notice && <div className="shop-note">{notice}</div>}

      {tab === "list" && (
        <>
          <section className="shop-panel">
            <h2>Your list</h2>
            <div className="shop-row-sub">Mark as bought when you're connected.</div>
            {visibleItems.length === 0 ? (
              <div className="shop-row-sub">Your shopping list is empty.</div>
            ) : (
              visibleItems.map((rec) => {
                const it = rec.record;
                return (
                  <ShoppingListRow
                    key={it.id}
                    item={it}
                    subtitle={it.material || ""}
                    actions={
                      <>
                        {!it.bought_at && (
                          <>
                            <button
                              type="button"
                              className="btn small"
                              disabled={queueUnreadable}
                              onClick={() =>
                                enqueue({
                                  entry_id: makeEntryId(),
                                  item_id: it.id,
                                  at: new Date().toISOString(),
                                  kind: "qty",
                                  patch: { qty: Math.max(1, it.qty - 1), was_qty: it.qty },
                                })
                              }
                            >
                              −
                            </button>
                            <button
                              type="button"
                              className="btn small"
                              disabled={queueUnreadable}
                              onClick={() =>
                                enqueue({
                                  entry_id: makeEntryId(),
                                  item_id: it.id,
                                  at: new Date().toISOString(),
                                  kind: "qty",
                                  patch: { qty: Math.min(100, it.qty + 1), was_qty: it.qty },
                                })
                              }
                            >
                              +
                            </button>
                            <button
                              type="button"
                              className="btn small"
                              disabled={queueUnreadable}
                              onClick={() => {
                                const now = new Date().toISOString();
                                enqueue({
                                  entry_id: makeEntryId(),
                                  item_id: it.id,
                                  at: now,
                                  kind: "tick",
                                  patch: { ticked: !it.ticked, ticked_at: now },
                                });
                              }}
                            >
                              {it.ticked ? "Undo" : "Tick"}
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="btn small"
                          disabled={queueUnreadable}
                          onClick={() => {
                            const now = new Date().toISOString();
                            enqueue({
                              entry_id: makeEntryId(),
                              item_id: it.id,
                              at: now,
                              kind: "remove",
                              patch: { deleted_at: now },
                            });
                          }}
                        >
                          Remove
                        </button>
                      </>
                    }
                  />
                );
              })
            )}
          </section>

          <section className="shop-panel">
            <h2>Suggested to buy</h2>
            {suggestions.length === 0 ? (
              <div className="shop-row-sub">Nothing is below your minimums.</div>
            ) : (
              suggestions.map((s) => {
                const onList = isOnShoppingList(mergedData.items, s.reagentId, s.color);
                return (
                  <div className="shop-row" key={s.key}>
                    <div className="shop-row-main">
                      <span className="shop-swatch" style={{ background: s.hex || "#9ca3af" }} />
                      <div className="shop-row-text">
                        <div className="shop-row-title">
                          {s.label}
                          {s.color ? ` — ${s.color}` : ""}
                          <span className={`shop-badge ${s.status === "out" ? "out" : "low"}`}>
                            {s.status === "out" ? "Out" : "Low"}
                          </span>
                        </div>
                        <div className="shop-row-sub">
                          {s.reason} · {s.daysLeftLabel} · Suggest {s.suggestedQty} × {s.spoolWeightG} g
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn small"
                      disabled={queueUnreadable || onList}
                      onClick={() => addFromSuggestion(s)}
                    >
                      {onList ? "On the list" : "Add to list"}
                    </button>
                  </div>
                );
              })
            )}
          </section>

          <section className="shop-panel">
            <h2>Add by hand</h2>
            <form className="shop-form" onSubmit={addByHand}>
              <div className="shop-field">
                <label htmlFor="off-name">Name</label>
                <input id="off-name" required value={addName} onChange={(e) => setAddName(e.target.value)} placeholder="e.g. Matte Teal PLA" />
              </div>
              <div className="shop-field">
                <label htmlFor="off-color">Color</label>
                <input id="off-color" value={addColor} onChange={(e) => setAddColor(e.target.value)} placeholder="Optional" />
              </div>
              <div className="shop-field">
                <label htmlFor="off-mat">Material</label>
                <select id="off-mat" value={addMaterial} onChange={(e) => setAddMaterial(e.target.value)}>
                  {materialChoices.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </div>
              <div className="shop-field">
                <label htmlFor="off-qty">Spools</label>
                <input id="off-qty" type="number" min={1} max={100} value={addQty} onChange={(e) => setAddQty(e.target.value)} />
              </div>
              <div className="shop-field" style={{ justifyContent: "flex-end" }}>
                <button type="submit" className="btn primary" disabled={queueUnreadable || !addName.trim()}>Add</button>
              </div>
            </form>
          </section>
        </>
      )}

      {tab === "have" && (
        <>
          <DoIHavePanel
            onScanBox={bridge ? handleScanBox : undefined}
            scanMsg={scanMsg}
            matched={matched}
            onClearMatch={() => {
              setMatched(null);
              setScanMsg(null);
            }}
            checkFamily={checkFamily}
            onChangeFamily={(f) => {
              setCheckFamily(f);
              setMatched(null);
              setNoMatch(false);
            }}
            checkMaterial={checkMaterial}
            onChangeMaterial={(m) => {
              setCheckMaterial(m);
              setMatched(null);
              setNoMatch(false);
            }}
            materialChoices={materialChoices}
            doIHave={noMatch ? null : doIHave}
            familyInputId="off-fam"
            materialInputId="off-cmat"
          />

          <section className="shop-panel">
            <h2>Browse what you have</h2>
            {colorCounts && (
              <div className="shop-chips">
                <button type="button" className={`shop-chip ${colorFilter === "All" ? "on" : ""}`} onClick={() => setColorFilter("All")}>
                  All ({colorCounts.uniqueTotal})
                </button>
                {SHOPPING_COLOR_FAMILIES.filter((f) => colorCounts.byFamily[f] > 0 || colorFilter === f).map((f) => (
                  <button key={f} type="button" className={`shop-chip ${colorFilter === f ? "on" : ""}`} onClick={() => setColorFilter(f)}>
                    {f} ({colorCounts.byFamily[f]})
                  </button>
                ))}
              </div>
            )}
            <div className="shop-controls">
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search brand, name, color" />
              <select value={sort} onChange={(e) => setSort(e.target.value as ShoppingSort)}>
                <option value="low">Low / out first</option>
                <option value="color">Color family</option>
                <option value="material">Material</option>
                <option value="brand">Brand</option>
              </select>
            </div>
            {visibleRows.map((row) => (
              <InventoryRowItem
                key={row.key}
                row={row}
                onList={isOnShoppingList(mergedData.items, row.reagentId, row.color)}
                disabled={queueUnreadable}
                onAdd={() => addFromRow(row)}
              />
            ))}
          </section>
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <OfflineShoppingApp />
  </React.StrictMode>,
);
