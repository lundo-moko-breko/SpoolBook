import { useEffect, useRef } from "react";
import { api, inDemo, onHubLink } from "../api";
import { colorGroups, colorHex, GROUP_SWATCH, guessHex, type ColorGroup } from "../colors";
import { native } from "../native";
import type { ShoppingColorHelpers, ShoppingData } from "../shopping.pure";
import { buildShoppingCopy, syncOfflineQueue, type ShoppingOfflineChange } from "../shoppingCopy.pure";
import type { ShoppingItem, StoredRecord } from "../types";

export const SHOPPING_COLOR_HELPERS: ShoppingColorHelpers = {
  colorGroups: (c) => colorGroups(c),
  colorHex: (c) => colorHex(c),
  guessHex: (n) => guessHex(n),
  familySwatch: (fam) =>
    GROUP_SWATCH[(fam === "Other" ? "Unknown" : fam) as ColorGroup] || "#9ca3af",
};

export interface OfflineSyncBannerState {
  appliedCount: number;
  failed: { entry: ShoppingOfflineChange; reason: string }[];
  queueError: string | null;
}

const EMPTY_BANNER: OfflineSyncBannerState = { appliedCount: 0, failed: [], queueError: null };
let latestBanner: OfflineSyncBannerState = EMPTY_BANNER;
const bannerListeners = new Set<(s: OfflineSyncBannerState) => void>();

export function getOfflineSyncBanner(): OfflineSyncBannerState {
  return latestBanner;
}

export function subscribeOfflineSyncBanner(fn: (s: OfflineSyncBannerState) => void): () => void {
  bannerListeners.add(fn);
  return () => {
    bannerListeners.delete(fn);
  };
}

function setOfflineSyncBanner(next: OfflineSyncBannerState) {
  latestBanner = next;
  for (const fn of bannerListeners) fn(next);
}

export async function dismissOfflineEntry(entryId: string): Promise<void> {
  const n = native();
  if (!n?.shoppingOfflineConfirmEntry) return;
  await n.shoppingOfflineConfirmEntry(entryId);
  setOfflineSyncBanner({
    ...latestBanner,
    failed: latestBanner.failed.filter((f) => f.entry.entry_id !== entryId),
  });
}

export interface ShoppingOfflineSyncProps {
  /** True only when reagents, stash, spools, places, and shopping_items all loaded without error. */
  ready: boolean;
  data: ShoppingData;
  places: { id: string; name: string; kind?: string; in?: string; default?: boolean }[];
  patchShoppingItem: (item: StoredRecord<ShoppingItem>) => void;
}

/**
 * App-level quiet sync & offline copy refresh for Shopping (Part E2).
 * - Syncs queued offline edits FIRST, then saves a fresh allow-listed copy.
 * - Never saves a copy unless all required parts loaded without error (B.10).
 * - Re-syncs on every return to online, with a single in-flight guard (B.8).
 * - Never lets a `ws` update cancel or swallow sync results (B.9).
 * - Refreshes the copy at most once per minute after changes (B.7).
 */
export default function ShoppingOfflineSync({
  ready,
  data,
  places,
  patchShoppingItem,
}: ShoppingOfflineSyncProps) {
  const dataRef = useRef(data);
  dataRef.current = data;
  const placesRef = useRef(places);
  placesRef.current = places;
  const patchRef = useRef(patchShoppingItem);
  patchRef.current = patchShoppingItem;
  const readyRef = useRef(ready);
  readyRef.current = ready;

  const syncInFlightRef = useRef(false);
  const lastCopyPushRef = useRef(0);
  const copyTimerRef = useRef<number | undefined>(undefined);

  const pushCopyNow = useRef(() => {
    if (inDemo || !readyRef.current) return;
    const n = native();
    if (!n?.shoppingOfflineSaveCopy) return;
    lastCopyPushRef.current = Date.now();
    const copy = buildShoppingCopy(
      dataRef.current,
      Date.now(),
      SHOPPING_COLOR_HELPERS,
      placesRef.current,
    );
    try {
      void n.shoppingOfflineSaveCopy(JSON.stringify(copy));
    } catch {
      // Best-effort quiet refresh.
    }
  });

  const runSyncThenCopy = useRef(async () => {
    if (inDemo || syncInFlightRef.current) return;
    const n = native();
    if (!n?.shoppingOfflineReadQueue || !n.shoppingOfflineConfirmEntry) {
      pushCopyNow.current();
      return;
    }
    syncInFlightRef.current = true;
    try {
      const raw = await n.shoppingOfflineReadQueue();
      const parsed = JSON.parse(raw || "[]");
      if (!Array.isArray(parsed)) {
        setOfflineSyncBanner({
          appliedCount: 0,
          failed: [],
          queueError: "Could not read waiting offline changes on this phone.",
        });
        return;
      }
      if (parsed.length > 0) {
        const res = await syncOfflineQueue(parsed as ShoppingOfflineChange[], {
          listItems: async () => (await api.listRecords<ShoppingItem>("shopping_item")).records,
          saveItem: async (it, existing) => {
            const saved = await api.saveRecord<ShoppingItem>(
              "shopping_item",
              it,
              existing?.path,
              existing?.version,
            );
            patchRef.current(saved);
            return saved;
          },
          confirmEntry: async (entryId) => {
            await n.shoppingOfflineConfirmEntry!(entryId);
          },
        });
        setOfflineSyncBanner({
          appliedCount: res.appliedIds.length,
          failed: res.failed,
          queueError: null,
        });
      } else {
        setOfflineSyncBanner(EMPTY_BANNER);
      }
      // Queue first, then fresh copy.
      pushCopyNow.current();
    } catch (err) {
      setOfflineSyncBanner({
        ...latestBanner,
        queueError: `Could not sync offline changes: ${String(err)}`,
      });
    } finally {
      syncInFlightRef.current = false;
    }
  });

  // Initial sync-then-copy when ready.
  useEffect(() => {
    if (!ready || inDemo) return;
    void runSyncThenCopy.current();
  }, [ready]);

  // Re-sync on every return to online (both Hub link watcher and browser online event).
  useEffect(() => {
    if (inDemo) return;
    let wasOffline = false;
    const offHub = onHubLink((l) => {
      if (l.state === "online") {
        if (wasOffline) {
          wasOffline = false;
          void runSyncThenCopy.current();
        }
      } else {
        wasOffline = true;
      }
    });
    const onOnline = () => {
      void runSyncThenCopy.current();
    };
    window.addEventListener("online", onOnline);
    return () => {
      offHub();
      window.removeEventListener("online", onOnline);
    };
  }, []);

  // Throttled copy refresh after data changes (at most once per minute).
  useEffect(() => {
    if (!ready || inDemo) return;
    const n = native();
    if (!n?.shoppingOfflineSaveCopy) return;
    const elapsed = Date.now() - lastCopyPushRef.current;
    const delay = lastCopyPushRef.current === 0 ? 0 : Math.max(0, 60_000 - elapsed);
    if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = undefined;
      pushCopyNow.current();
    }, delay);
    return () => {
      if (copyTimerRef.current !== undefined) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = undefined;
      }
    };
  }, [ready, data, places]);

  return null;
}
