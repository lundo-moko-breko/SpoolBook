import { useEffect, useMemo, useRef, useState } from "react";
import { api, inDemo } from "../api";
import { native } from "../native";
import CameraScanner from "../components/CameraScanner";
import CloseX from "../components/CloseX";
import FilamentPicker from "../components/FilamentPicker";
import { StoreInput } from "../components/StoreInput";
import { colorGroups, colorHex, GROUP_SWATCH, guessHex, type ColorGroup } from "../colors";
import { identify } from "../identify";
import { findBarcode, parseLabelText } from "../labels";
import { isSafeHttpUrl } from "../reports.pure";
import {
  buildInventoryRows,
  buildSuggestions,
  checkDoIHave,
  colorFamiliesOf,
  countByColorFamily,
  executeBoughtFlow,
  familySwatch,
  filterAndSortInventory,
  isChangedError,
  isOnShoppingList,
  mergeShoppingItems,
  missingBoughtIds,
  nextSpoolNo,
  packageForReagentColor,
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
import { buildShoppingCopy, syncOfflineQueue, type ShoppingOfflineChange } from "../shoppingCopy.pure";
import type { LabelRecord, ResolvedReagent, ShoppingItem, SpoolRecord, StoredRecord } from "../types";
import { useWorkshop } from "../workshop";
import { addFromBarcode } from "./Scan";

const COLOR_HELPERS: ShoppingColorHelpers = {
  colorGroups: (c) => colorGroups(c),
  colorHex: (c) => colorHex(c),
  guessHex: (n) => guessHex(n),
  familySwatch: (fam) =>
    GROUP_SWATCH[(fam === "Other" ? "Unknown" : fam) as ColorGroup] || "#9ca3af",
};

function formatPrice(price: number | undefined, currency: string): string {
  if (typeof price !== "number" || !Number.isFinite(price)) return "";
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(price);
  } catch {
    return `$${price.toFixed(2)}`;
  }
}

function buyAgainLabel(v?: "yes" | "maybe" | "no"): string {
  if (v === "yes") return "Buy again";
  if (v === "maybe") return "Maybe";
  if (v === "no") return "Skip";
  return "";
}

function nextLabelCode(taken: Set<string>): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let tries = 0; tries < 200; tries++) {
    let code = "";
    for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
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
  const [checkFamily, setCheckFamily] = useState<ShoppingColorFamily>("Black");
  const [checkMaterial, setCheckMaterial] = useState("PLA");
  const [matchedReagent, setMatchedReagent] = useState<{
    id: string;
    label: string;
    color?: string;
    hex?: string;
  } | null>(null);
  const [scanText, setScanText] = useState("");
  const [scanOpen, setScanOpen] = useState(false);
  const [scanMsg, setScanMsg] = useState<string | null>(null);

  // Add-by-hand form
  const [addName, setAddName] = useState("");
  const [addColor, setAddColor] = useState("");
  const [addMaterial, setAddMaterial] = useState("PLA");
  const [addQty, setAddQty] = useState("1");
  const [addNote, setAddNote] = useState("");

  // Feedback & action state
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [createdLabelsReady, setCreatedLabelsReady] = useState(false);

  // Bought modal state
  const [buying, setBuying] = useState<StoredRecord<ShoppingItem> | null>(null);
  const [buyReagentId, setBuyReagentId] = useState("");
  const [buyColor, setBuyColor] = useState("");
  const [buyQty, setBuyQty] = useState("1");
  const [buyPrice, setBuyPrice] = useState("");
  const [buyStore, setBuyStore] = useState("");
  const [buyPlaceId, setBuyPlaceId] = useState("");
  const [buyPrintLabels, setBuyPrintLabels] = useState(false);
  const [showBuyPicker, setShowBuyPicker] = useState(false);
  const buyingGuard = useRef(new Set<string>());
  const lastCopyPushRef = useRef(0);
  const syncRanRef = useRef(false);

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

  const materialChoices = useMemo(() => {
    const set = new Set<string>(["PLA", "PETG", "ABS", "ASA", "TPU"]);
    for (const r of data.reagents) {
      const m = (r.reagent.material || r.reagent.family || "").trim();
      if (m) set.add(m);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [data.reagents]);

  const inventoryRows = useMemo(() => buildInventoryRows(data, Date.now(), COLOR_HELPERS), [data]);
  const visibleRows = useMemo(
    () => filterAndSortInventory(inventoryRows, sort, query, colorFilter),
    [inventoryRows, sort, query, colorFilter],
  );
  const colorCounts = useMemo(
    () => countByColorFamily(data.spools, COLOR_HELPERS, data.stash, data.reagents),
    [data.spools, data.stash, data.reagents],
  );
  const suggestions = useMemo(() => buildSuggestions(data, Date.now(), COLOR_HELPERS), [data]);

  // Quietly sync queued offline edits once when connected inside a capable phone app.
  useEffect(() => {
    if (inDemo || syncRanRef.current) return;
    const n = native();
    if (!n?.shoppingOfflineReadQueue || !n.shoppingOfflineConfirmEntry) return;
    syncRanRef.current = true;
    let cancelled = false;
    (async () => {
      try {
        const raw = await n.shoppingOfflineReadQueue!();
        const parsed = JSON.parse(raw || "[]");
        if (!Array.isArray(parsed) || parsed.length === 0) return;
        const res = await syncOfflineQueue(parsed as ShoppingOfflineChange[], {
          listItems: async () => (await api.listRecords<ShoppingItem>("shopping_item")).records,
          saveItem: async (it, existing) => {
            const saved = await api.saveRecord<ShoppingItem>("shopping_item", it, existing?.path, existing?.version);
            ws.patchRecord("shopping_item", saved);
            return saved;
          },
          confirmEntry: async (entryId) => {
            await n.shoppingOfflineConfirmEntry!(entryId);
          },
        });
        if (cancelled) return;
        if (res.failed.length > 0) {
          setError(`${res.failed.length} offline change(s) could not sync yet: ${res.failed[0].reason}`);
        } else if (res.appliedIds.length > 0) {
          setNotice(`Synced ${res.appliedIds.length} offline change(s).`);
        }
      } catch (err) {
        if (!cancelled) setError(`Could not read offline changes: ${String(err)}`);
      }
    })();
    return () => { cancelled = true; };
  }, [ws]);

  // Quietly refresh the phone's allow-listed offline copy (on load, and at most once a minute after changes).
  useEffect(() => {
    if (inDemo) return;
    const n = native();
    if (!n?.shoppingOfflineSaveCopy) return;
    const now = Date.now();
    const elapsed = now - lastCopyPushRef.current;
    const delay = lastCopyPushRef.current === 0 ? 0 : Math.max(0, 60_000 - elapsed);
    const timer = window.setTimeout(() => {
      lastCopyPushRef.current = Date.now();
      const copy = buildShoppingCopy(
        data,
        Date.now(),
        COLOR_HELPERS,
        ws.places.map((p) => ({
          id: p.record.id,
          name: p.record.name,
          kind: p.record.kind,
          in: p.record.in,
          default: p.record.default,
        })),
      );
      try {
        void n.shoppingOfflineSaveCopy!(JSON.stringify(copy));
      } catch {
        // Quiet best-effort refresh.
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [data, ws.places]);

  const doIHave = useMemo(
    () =>
      checkDoIHave(
        data,
        {
          colorFamily: checkFamily,
          material: checkMaterial,
          reagentId: matchedReagent?.id,
          reagentColor: matchedReagent?.color,
          hex: matchedReagent?.hex,
        },
        Date.now(),
        COLOR_HELPERS,
      ),
    [data, checkFamily, checkMaterial, matchedReagent],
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
  const existingSpoolIds = useMemo(() => new Set(data.spools.map((s) => s.id)), [data.spools]);
  // A bought item stays until all its spools are added.
  const tickedItems = visibleItems.filter((r) => r.record.ticked && missingBoughtIds(r.record, existingSpoolIds).length === 0);
  const buyResolved = useMemo(
    () => data.reagents.find((r) => r.id === buyReagentId),
    [data.reagents, buyReagentId],
  );
  const buyPkg = useMemo(
    () => packageForReagentColor(buyResolved?.reagent, buyColor),
    [buyResolved, buyColor],
  );

  /** Saves a shopping item; on version conflict, reloads once, merges with `mergeShoppingItems`, and retries once. */
  async function saveItemWithMerge(
    rec: ShoppingItem,
    existing?: StoredRecord<ShoppingItem>,
  ): Promise<StoredRecord<ShoppingItem>> {
    setError(null);
    const stamped: ShoppingItem = { ...rec, updated_at: new Date().toISOString() };
    try {
      const saved = await api.saveRecord<ShoppingItem>("shopping_item", stamped, existing?.path, existing?.version);
      ws.patchRecord("shopping_item", saved);
      return saved;
    } catch (err) {
      if (!existing || !isChangedError(err)) throw err;
      const latest = await api.listRecords<ShoppingItem>("shopping_item");
      const remote = latest.records.find((r) => r.record.id === rec.id);
      if (!remote) throw err;
      const merged = mergeShoppingItems(stamped, remote.record);
      const saved = await api.saveRecord<ShoppingItem>("shopping_item", merged, remote.path, remote.version);
      ws.patchRecord("shopping_item", saved);
      return saved;
    }
  }

  async function addFromRow(row: InventoryRow) {
    if (isOnShoppingList(data.items, row.reagentId, row.color)) return;
    setSaving(true);
    setNotice(null);
    try {
      const id = shoppingItemId(`${row.label}-${row.color}`);
      const item: ShoppingItem = {
        id,
        schema: 1,
        reagent_id: row.reagentId,
        brand: row.brand,
        material: row.material,
        name: row.label,
        color: row.color,
        hex: row.hex,
        qty: 1,
        store_url: row.storeUrl,
        price: row.price,
        buy_again: row.buyAgain,
        ticked: false,
        added_at: new Date().toISOString(),
      };
      await saveItemWithMerge(item);
      setNotice(`Added ${row.label} (${row.color}) to your list.`);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  async function addFromSuggestion(s: ShoppingSuggestion) {
    if (isOnShoppingList(data.items, s.reagentId, s.color)) return;
    setSaving(true);
    setNotice(null);
    try {
      const id = shoppingItemId(`${s.label}-${s.color || "any"}`);
      const item: ShoppingItem = {
        id,
        schema: 1,
        reagent_id: s.reagentId,
        brand: s.brand,
        material: s.material,
        name: s.label,
        color: s.color,
        hex: s.hex,
        qty: s.suggestedQty,
        store_url: s.storeUrl,
        price: s.price,
        buy_again: s.buyAgain,
        ticked: false,
        added_at: new Date().toISOString(),
      };
      await saveItemWithMerge(item);
      setNotice(`Added ${s.label}${s.color ? ` (${s.color})` : ""} to your list.`);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  async function addByHand(e: React.FormEvent) {
    e.preventDefault();
    const name = addName.trim();
    if (!name) return;
    setSaving(true);
    setNotice(null);
    try {
      const qty = Math.max(1, Math.min(100, Number(addQty) || 1));
      const color = addColor.trim() || undefined;
      const item: ShoppingItem = {
        id: shoppingItemId(name),
        schema: 1,
        name,
        color,
        hex: color ? guessHex(color) : undefined,
        material: addMaterial.trim() || undefined,
        qty,
        note: addNote.trim() || undefined,
        ticked: false,
        added_at: new Date().toISOString(),
      };
      await saveItemWithMerge(item);
      setAddName("");
      setAddColor("");
      setAddQty("1");
      setAddNote("");
      setNotice(`Added ${name} to your list.`);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  async function toggleTick(rec: StoredRecord<ShoppingItem>) {
    if (rec.record.bought_at) return;
    setSaving(true);
    setNotice(null);
    try {
      const now = new Date().toISOString();
      const nextTicked = !rec.record.ticked;
      await saveItemWithMerge({ ...rec.record, ticked: nextTicked, ticked_at: now }, rec);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  async function removeItem(rec: StoredRecord<ShoppingItem>) {
    setSaving(true);
    setNotice(null);
    try {
      await saveItemWithMerge({ ...rec.record, deleted_at: new Date().toISOString() }, rec);
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  async function clearTicked() {
    setSaving(true);
    setNotice(null);
    try {
      const now = new Date().toISOString();
      for (const rec of tickedItems) {
        await saveItemWithMerge({ ...rec.record, deleted_at: now }, rec);
      }
      setNotice("Cleared ticked items.");
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  }

  function openBoughtModal(rec: StoredRecord<ShoppingItem>) {
    setError(null);
    setNotice(null);
    setCreatedLabelsReady(false);
    setBuying(rec);
    const hasValidReagent = rec.record.reagent_id && data.reagents.some((r) => r.id === rec.record.reagent_id);
    setBuyReagentId(hasValidReagent ? rec.record.reagent_id! : "");
    setBuyColor(rec.record.color || "");
    setBuyQty(String(rec.record.qty || 1));
    setBuyPrice(typeof rec.record.price === "number" ? String(rec.record.price) : "");
    setBuyStore(rec.record.store || "");
    setBuyPlaceId(rec.record.bought_place || ws.places.find((p) => p.record.default)?.record.id || "");
    setBuyPrintLabels(false);
  }

  async function confirmBoughtColorsOnly(rec: StoredRecord<ShoppingItem>) {
    const resolved = data.reagents.find((r) => r.id === buyReagentId);
    if (!resolved) {
      setError("Pick which filament this is before marking it bought.");
      return;
    }
    const colorName = buyColor.trim() || resolved.reagent.colors?.[0]?.name || "Default";
    const nowIso = new Date().toISOString();
    const hex = rec.record.hex || colorHex({ name: colorName }) || guessHex(colorName);
    await addFromBarcode(ws, resolved, colorName, hex, 0);
    const saved = await api.saveRecord<ShoppingItem>(
      "shopping_item",
      {
        ...rec.record,
        reagent_id: resolved.id,
        brand: resolved.reagent.brand,
        material: resolved.reagent.material || resolved.reagent.family,
        color: colorName,
        hex,
        ticked: true,
        ticked_at: rec.record.ticked_at || nowIso,
        bought_at: nowIso,
      },
      rec.path,
      rec.version,
    );
    ws.patchRecord("shopping_item", saved);
    setNotice(`Added ${resolved.reagent.brand} ${resolved.reagent.name} (${colorName}) to your colors.`);
    setBuying(null);
  }

  /** A spool shows under its filament in My filaments, so the filament and color must be there first. */
  async function ownFilament(it: ShoppingItem) {
    const r = data.reagents.find((x) => x.id === it.reagent_id);
    if (r && it.color) await addFromBarcode(ws, r, it.color, it.hex, 0);
  }

  /** Only a note for later: the spools are in, so a failed save here is no error. */
  async function markAllAdded(rec: StoredRecord<ShoppingItem>) {
    await saveItemWithMerge({ ...rec.record, bought_done: true }, rec).catch(() => {});
  }

  async function confirmBought(e: React.FormEvent) {
    e.preventDefault();
    if (!buying) return;
    const itemId = buying.record.id;
    if (buyingGuard.current.has(itemId)) return;
    buyingGuard.current.add(itemId);
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (ws.colorsOnly) {
        await confirmBoughtColorsOnly(buying);
        return;
      }

      const qty = Math.max(1, Math.min(100, Number(buyQty) || 1));
      const priceNum = buyPrice.trim() ? Number(buyPrice) : undefined;
      const plan = planBoughtSpools(buying.record, {
        reagents: data.reagents,
        reagentId: buyReagentId || undefined,
        color: buyColor.trim() || undefined,
        hex: buying.record.hex,
        qty,
        price: typeof priceNum === "number" && Number.isFinite(priceNum) ? priceNum : undefined,
        store: buyStore.trim() || undefined,
        placeId: buyPlaceId || undefined,
        existingSpoolIds: data.spools.map((s) => s.id),
        firstNo: nextSpoolNo(data.spools, buyReagentId, buyColor || buyResolved?.reagent.colors?.[0]?.name || "Default"),
      });

      if (plan.alreadyBought) {
        setNotice("All spools for this item are already added.");
        setBuying(null);
        return;
      }

      await ownFilament(plan.updatedItem);
      const itemNeedsSave = !buying.record.bought_at;
      const outcome = await executeBoughtFlow(plan, itemNeedsSave, {
        saveItem: async (it) => {
          const saved = await api.saveRecord<ShoppingItem>("shopping_item", it, buying.path, buying.version);
          ws.patchRecord("shopping_item", saved);
          return saved;
        },
        saveSpool: async (sp) => {
          const saved = await api.saveRecord<SpoolRecord>("spool", sp);
          ws.patchRecord("spool", saved);
          return saved;
        },
      });

      if (outcome.status === "conflict") {
        setBuying(null);
        await ws.reload();
        setError(
          isChangedError(outcome.error)
            ? "Another device changed this item first, so no spools were added. The list is up to date now. Check the item and try again."
            : `Nothing was added: ${outcome.error}`,
        );
        return;
      }

      if (buyPrintLabels && outcome.createdSpools.length > 0) {
        const taken = new Set(ws.labels.map((l) => l.record.id));
        for (const sp of outcome.createdSpools) {
          const code = nextLabelCode(taken);
          const lbl: LabelRecord = {
            id: code,
            target: { kind: "spool", id: sp.record.id },
            created: new Date().toISOString(),
          };
          const savedLbl = await api.saveRecord<LabelRecord>("label", lbl);
          ws.patchRecord("label", savedLbl);
        }
        setCreatedLabelsReady(true);
      }

      if (outcome.status === "done") await markAllAdded(outcome.savedItem ?? buying);
      if (outcome.status === "partial") {
        setError(
          `Added ${outcome.createdSpools.length} spools, but ${outcome.failedIds.length} could not be saved. Use "Finish adding" on the item to retry only the missing spools.`,
        );
      } else {
        setNotice(
          `Added ${outcome.createdSpools.length} ${outcome.createdSpools.length === 1 ? "spool" : "spools"} (${plan.weightG} g each)${buyPrintLabels ? " and created labels" : ""}.`,
        );
      }
      setBuying(null);
    } catch (err) {
      setError(String(err));
    } finally {
      buyingGuard.current.delete(itemId);
      setSaving(false);
    }
  }

  async function finishAddingMissing(rec: StoredRecord<ShoppingItem>) {
    if (buyingGuard.current.has(rec.record.id)) return;
    buyingGuard.current.add(rec.record.id);
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const plan = planBoughtSpools(rec.record, {
        reagents: data.reagents,
        qty: rec.record.bought_spools?.length || rec.record.qty,
        price: rec.record.price,
        store: rec.record.store,
        placeId: rec.record.bought_place,
        existingSpoolIds: data.spools.map((s) => s.id),
      });
      await ownFilament(rec.record);
      const outcome = await executeBoughtFlow(plan, false, {
        saveItem: async (it) => it as unknown as StoredRecord<ShoppingItem>,
        saveSpool: async (sp) => {
          const saved = await api.saveRecord<SpoolRecord>("spool", sp);
          ws.patchRecord("spool", saved);
          return saved;
        },
      });
      if (outcome.status === "partial") {
        setError(`Still missing ${outcome.failedIds.length} spool(s): ${outcome.error || "save failed"}.`);
      } else {
        await markAllAdded(rec);
        await ws.reload();
        setNotice("All spools are added.");
      }
    } catch (err) {
      setError(String(err));
    } finally {
      buyingGuard.current.delete(rec.record.id);
      setSaving(false);
    }
  }

  function applyScanText(rawInput: string) {
    const raw = rawInput.trim();
    if (!raw) return;
    setScanMsg(null);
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
      const mat = (top.r.reagent.material || top.r.reagent.family || "").trim();
      if (mat) setCheckMaterial(mat);
      const fam = colorFamiliesOf({ name: top.color || "Other", hex: top.hex }, COLOR_HELPERS)[0];
      setCheckFamily(fam);
      setMatchedReagent({
        id: top.r.id,
        label: `${top.r.reagent.brand} ${top.r.reagent.name}`,
        color: top.color,
        hex: top.hex,
      });
      setScanMsg(`Matched ${top.r.reagent.brand} ${top.r.reagent.name}${top.color ? ` (${top.color})` : ""}.`);
    } else {
      setMatchedReagent(null);
      setScanMsg("No exact box match found. Pick the color family and material below.");
    }
  }

  function runScanCheck(e: React.FormEvent) {
    e.preventDefault();
    applyScanText(scanText);
  }

  function handleCameraButton() {
    if (inDemo) {
      setScanMsg("Not in the demo.");
      return;
    }
    setScanOpen(true);
  }

  return (
    <>
      <div className="page-head">
        <h1>Shopping</h1>
        <span className="shop-row-sub">
          {openCount} open on your list · {colorCounts.uniqueTotal} spools on hand
        </span>
      </div>

      <div className="shop-page">
      <div className="lore-tabs" role="tablist" aria-label="Shopping">
        <button
          role="tab"
          aria-selected={tab === "have"}
          className={tab === "have" ? "on" : ""}
          onClick={() => setTab("have")}
        >
          What I have
        </button>
        <button
          role="tab"
          aria-selected={tab === "list"}
          className={tab === "list" ? "on" : ""}
          onClick={() => setTab("list")}
        >
          List
          {openCount > 0 && <span className="lore-tab-count">{openCount}</span>}
        </button>
      </div>

      {error && <div className="shop-err">{error}</div>}
      {notice && (
        <div className="shop-note">
          {notice}{" "}
          {createdLabelsReady && (
            <button type="button" className="btn small" onClick={() => ws.go("labels")}>
              Print labels
            </button>
          )}
        </div>
      )}

      {tab === "have" && (
        <>
          <section className="shop-panel">
            <div className="shop-head">
              <h2>Do I have this?</h2>
              <div className="shop-controls">
                <button type="button" className="btn small" onClick={handleCameraButton}>
                  Scan box
                </button>
                {matchedReagent && (
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => {
                      setMatchedReagent(null);
                      setScanMsg(null);
                    }}
                  >
                    Clear match
                  </button>
                )}
              </div>
            </div>

            <form className="shop-controls" onSubmit={runScanCheck}>
              <input
                type="text"
                value={scanText}
                onChange={(e) => setScanText(e.target.value)}
                placeholder="Paste barcode, SKU, or box label text"
              />
              <button type="submit" className="btn small">
                Check text
              </button>
            </form>
            {scanMsg && <div className="shop-row-sub">{scanMsg}</div>}
            {matchedReagent && (
              <div className="shop-row-sub">
                Checking exact match:{" "}
                <strong>
                  {matchedReagent.label}
                  {matchedReagent.color ? ` (${matchedReagent.color})` : ""}
                </strong>
              </div>
            )}

            <div className="shop-controls">
              <div className="shop-field">
                <label htmlFor="shop-check-color">Color family</label>
                <select
                  id="shop-check-color"
                  value={checkFamily}
                  onChange={(e) => {
                    setCheckFamily(e.target.value as ShoppingColorFamily);
                    setMatchedReagent(null);
                  }}
                >
                  {SHOPPING_COLOR_FAMILIES.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </div>
              <div className="shop-field">
                <label htmlFor="shop-check-mat">Material</label>
                <select
                  id="shop-check-mat"
                  value={checkMaterial}
                  onChange={(e) => {
                    setCheckMaterial(e.target.value);
                    setMatchedReagent(null);
                  }}
                >
                  {materialChoices.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="shop-verdict">
              <div>{doIHave.exactLine}</div>
              <div>{doIHave.sameColorLine}</div>
              <div>{doIHave.sameMaterialLine}</div>
              <div>
                <strong>{doIHave.verdict}</strong>
              </div>
            </div>
          </section>

          <section className="shop-panel">
            <h2>Browse what you have</h2>
            <div className="shop-chips">
              <button
                type="button"
                className={`shop-chip ${colorFilter === "All" ? "on" : ""}`}
                onClick={() => setColorFilter("All")}
              >
                All ({colorCounts.uniqueTotal})
              </button>
              {SHOPPING_COLOR_FAMILIES.filter((f) => colorCounts.byFamily[f] > 0 || colorFilter === f).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`shop-chip ${colorFilter === f ? "on" : ""}`}
                  onClick={() => setColorFilter(f)}
                >
                  <span
                    className="shop-chip-dot"
                    style={{ background: familySwatch(f, COLOR_HELPERS) }}
                  />
                  {f} ({colorCounts.byFamily[f]})
                </button>
              ))}
            </div>

            <div className="shop-controls">
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search brand, name, color, material"
              />
              <select
                aria-label="Sort by"
                value={sort}
                onChange={(e) => setSort(e.target.value as ShoppingSort)}
              >
                <option value="low">Low / out first</option>
                <option value="color">Color family</option>
                <option value="material">Material</option>
                <option value="brand">Brand</option>
              </select>
            </div>

            {visibleRows.length === 0 ? (
              <div className="shop-row-sub">No matching filaments found.</div>
            ) : (
              visibleRows.map((row) => {
                const onList = isOnShoppingList(data.items, row.reagentId, row.color);
                return (
                  <div className="shop-row" key={row.key}>
                    <div className="shop-row-main">
                      <span
                        className="shop-swatch"
                        style={{ background: row.hex || "#9ca3af" }}
                      />
                      <div className="shop-row-text">
                        <div className="shop-row-title">
                          {row.label} — {row.color}
                          {row.statusLabel && (
                            <span className={`shop-badge ${row.status}`}>
                              {row.statusLabel}
                            </span>
                          )}
                        </div>
                        <div className="shop-row-sub">
                          {row.material} · {row.unopened} unopened, {row.open} open ({row.remainingG} g)
                          {row.price !== undefined ? ` · ${formatPrice(row.price, currency)}` : ""}
                          {row.buyAgain ? ` · ${buyAgainLabel(row.buyAgain)}` : ""}
                        </div>
                      </div>
                    </div>
                    <div className="shop-row-actions">
                      {row.storeUrl && isSafeHttpUrl(row.storeUrl) && (
                        <a
                          className="btn small"
                          href={row.storeUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Store
                        </a>
                      )}
                      <button
                        type="button"
                        className="btn small"
                        disabled={saving || onList}
                        onClick={() => addFromRow(row)}
                      >
                        {onList ? "On the list" : "Add to list"}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </section>
        </>
      )}

      {tab === "list" && (
        <>
          <section className="shop-panel">
            <div className="shop-head">
              <h2>Your list</h2>
              {tickedItems.length > 0 && (
                <button type="button" className="btn small" disabled={saving} onClick={clearTicked}>
                  Clear ticked ({tickedItems.length})
                </button>
              )}
            </div>
            {visibleItems.length === 0 ? (
              <div className="shop-row-sub">Your shopping list is empty.</div>
            ) : (
              visibleItems.map((rec) => {
                const it = rec.record;
                const isBought = Boolean(it.bought_at);
                const plannedIds = it.bought_spools ?? [];
                const missingIds = missingBoughtIds(it, existingSpoolIds);
                const showColorSuffix =
                  it.color && !it.name.toLowerCase().includes(it.color.toLowerCase());
                return (
                  <div className={`shop-row ${it.ticked ? "shop-ticked" : ""}`} key={it.id}>
                    <div className="shop-row-main">
                      <span
                        className="shop-swatch"
                        style={{ background: it.hex || "#9ca3af" }}
                      />
                      <div className="shop-row-text">
                        <div className="shop-row-title">
                          {it.name}
                          {showColorSuffix ? ` — ${it.color}` : ""}
                          <span className="shop-badge">× {it.qty}</span>
                        </div>
                        <div className="shop-row-sub">
                          {it.material ? `${it.material} · ` : ""}
                          {it.price !== undefined ? `${formatPrice(it.price, currency)} · ` : ""}
                          {it.buy_again ? `${buyAgainLabel(it.buy_again)} · ` : ""}
                          {it.note ? `${it.note}${isBought ? " · " : ""}` : ""}
                          {isBought && !ws.colorsOnly && (
                            <>
                              {plannedIds.length > 0
                                ? `${plannedIds.length - missingIds.length} of ${plannedIds.length} spools added`
                                : "Bought"}
                            </>
                          )}
                          {isBought && ws.colorsOnly && "Added to colors"}
                        </div>
                      </div>
                    </div>
                    <div className="shop-row-actions">
                      {it.store_url && isSafeHttpUrl(it.store_url) && (
                        <a
                          className="btn small"
                          href={it.store_url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Store
                        </a>
                      )}
                      {isBought ? (
                        <>
                          {missingIds.length > 0 && !ws.colorsOnly && (
                            <button
                              type="button"
                              className="btn small primary"
                              disabled={saving}
                              onClick={() => finishAddingMissing(rec)}
                            >
                              Finish adding ({missingIds.length})
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn small"
                            onClick={() => ws.go(ws.colorsOnly ? "my-filaments" : "edit-spools")}
                          >
                            {ws.colorsOnly ? "View colors" : "View spools"}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn small"
                            disabled={saving}
                            onClick={() => toggleTick(rec)}
                          >
                            {it.ticked ? "Undo" : "Tick"}
                          </button>
                          <button
                            type="button"
                            className="btn small primary"
                            disabled={saving}
                            onClick={() => openBoughtModal(rec)}
                          >
                            Bought
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn small"
                        disabled={saving}
                        onClick={() => removeItem(rec)}
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </section>

          <section className="shop-panel">
            <h2>Suggested to buy</h2>
            {suggestions.length === 0 ? (
              <div className="shop-row-sub">Nothing is below your minimums right now.</div>
            ) : (
              suggestions.map((s) => {
                const onList = isOnShoppingList(data.items, s.reagentId, s.color);
                return (
                  <div className="shop-row" key={s.key}>
                    <div className="shop-row-main">
                      <span
                        className="shop-swatch"
                        style={{ background: s.hex || "#9ca3af" }}
                      />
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
                    <div className="shop-row-actions">
                      <button
                        type="button"
                        className="btn small"
                        disabled={saving || onList}
                        onClick={() => addFromSuggestion(s)}
                      >
                        {onList ? "On the list" : "Add to list"}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </section>

          <section className="shop-panel">
            <h2>Add by hand</h2>
            <form className="shop-form" onSubmit={addByHand}>
              <div className="shop-field">
                <label htmlFor="shop-add-name">Name</label>
                <input
                  id="shop-add-name"
                  required
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  placeholder="e.g. Matte Teal PLA"
                />
              </div>
              <div className="shop-field">
                <label htmlFor="shop-add-color">Color</label>
                <input
                  id="shop-add-color"
                  value={addColor}
                  onChange={(e) => setAddColor(e.target.value)}
                  placeholder="Optional"
                />
              </div>
              <div className="shop-field">
                <label htmlFor="shop-add-mat">Material</label>
                <select
                  id="shop-add-mat"
                  value={addMaterial}
                  onChange={(e) => setAddMaterial(e.target.value)}
                >
                  {materialChoices.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div className="shop-field">
                <label htmlFor="shop-add-qty">Spools</label>
                <input
                  id="shop-add-qty"
                  type="number"
                  min={1}
                  max={100}
                  value={addQty}
                  onChange={(e) => setAddQty(e.target.value)}
                />
              </div>
              <div className="shop-field">
                <label htmlFor="shop-add-note">Note</label>
                <input
                  id="shop-add-note"
                  value={addNote}
                  onChange={(e) => setAddNote(e.target.value)}
                  placeholder="Optional"
                />
              </div>
              <div className="shop-field" style={{ justifyContent: "flex-end" }}>
                <button type="submit" className="btn primary" disabled={saving || !addName.trim()}>
                  Add
                </button>
              </div>
            </form>
          </section>
        </>
      )}

      {scanOpen && (
        <div className="overlay center" onClick={() => setScanOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <CloseX />
            <h2>Scan box</h2>
            <CameraScanner
              onScan={(text) => {
                setScanText(text);
                applyScanText(text);
                setScanOpen(false);
              }}
            />
          </div>
        </div>
      )}

      {buying && (
        <div className="overlay center" onClick={() => setBuying(null)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={confirmBought}>
            <CloseX />
            <h2>{ws.colorsOnly ? "Mark bought & add color" : "Mark bought & add spools"}</h2>
            <p className="shop-row-sub">
              {buying.record.name}
              {buying.record.color ? ` — ${buying.record.color}` : ""}
            </p>

            <div className="shop-field">
              <label>Filament</label>
              <div className="shop-controls">
                <span>
                  {buyResolved
                    ? `${buyResolved.reagent.brand} ${buyResolved.reagent.name}`
                    : "None picked yet"}
                </span>
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setShowBuyPicker(true)}
                >
                  {buyResolved ? "Change filament" : "Pick filament"}
                </button>
              </div>
            </div>

            {buyResolved && (
              <div className="shop-field">
                <label htmlFor="buy-color">Color</label>
                <input
                  id="buy-color"
                  list="buy-color-choices"
                  value={buyColor}
                  onChange={(e) => setBuyColor(e.target.value)}
                  placeholder="Color name"
                  required
                />
                <datalist id="buy-color-choices">
                  {(buyResolved.reagent.colors ?? []).map((c) => (
                    <option key={c.name} value={c.name} />
                  ))}
                </datalist>
              </div>
            )}

            {!ws.colorsOnly && (
              <>
                <div className="shop-row-sub">
                  Spool size from catalog: <strong>{buyPkg.weight_g} g</strong>
                  {buyPkg.spool_weight_g ? ` (empty spool ${buyPkg.spool_weight_g} g)` : ""}
                </div>
                <div className="shop-form">
                  <div className="shop-field">
                    <label htmlFor="buy-qty">Spools</label>
                    <input
                      id="buy-qty"
                      type="number"
                      min={1}
                      max={100}
                      value={buyQty}
                      onChange={(e) => setBuyQty(e.target.value)}
                    />
                  </div>
                  <div className="shop-field">
                    <label htmlFor="buy-price">Price per spool</label>
                    <input
                      id="buy-price"
                      type="number"
                      step="0.01"
                      min={0}
                      value={buyPrice}
                      onChange={(e) => setBuyPrice(e.target.value)}
                      placeholder="Optional"
                    />
                  </div>
                  <div className="shop-field">
                    <label>Store</label>
                    <StoreInput
                      value={buyStore}
                      onChange={setBuyStore}
                      placeholder="Optional"
                    />
                  </div>
                  <div className="shop-field">
                    <label htmlFor="buy-place">Where it goes</label>
                    <select
                      id="buy-place"
                      value={buyPlaceId}
                      onChange={(e) => setBuyPlaceId(e.target.value)}
                    >
                      <option value="">No place</option>
                      {ws.places.map((p) => (
                        <option key={p.record.id} value={p.record.id}>
                          {p.record.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <label className="shop-controls">
                  <input
                    type="checkbox"
                    checked={buyPrintLabels}
                    onChange={(e) => setBuyPrintLabels(e.target.checked)}
                  />
                  <span>Create labels for these spools</span>
                </label>
              </>
            )}

            <div className="shop-row-actions">
              <button type="button" className="btn" onClick={() => setBuying(null)}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn primary"
                disabled={saving || !buyResolved}
              >
                {ws.colorsOnly ? "Add color" : "Add spools"}
              </button>
            </div>
          </form>
        </div>
      )}

      {showBuyPicker && (
        <FilamentPicker
          title="Pick filament"
          onPick={(r: ResolvedReagent) => {
            setBuyReagentId(r.id);
            if (!buyColor && r.reagent.colors?.[0]?.name) {
              setBuyColor(r.reagent.colors[0].name);
            }
            setShowBuyPicker(false);
          }}
          onClose={() => setShowBuyPicker(false)}
        />
      )}
      </div>
    </>
  );
}
