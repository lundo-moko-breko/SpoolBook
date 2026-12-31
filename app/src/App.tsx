import { setCustomLayouts, type Layout } from "./labels";
import { DOCK_QUERY } from "./dock";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, bridgePrinter, hubToken, inDemo, inHub, isPreview, NotPaired, onComputer, onHubLink, wallLink } from "./api";
import PairPage from "./pages/Pair";
import PhoneBack from "./components/PhoneBack";
import RunWatcher from "./components/RunWatcher";
import NoticeWatcher from "./components/NoticeWatcher";
import TesterWatcher from "./components/TesterWatcher";
import DonatePrompt from "./components/DonatePrompt";
import { currentModelFolderEnv, ModelFolderPromptModal, notifyVaultStoreChanged } from "./components/ModelFolderPrompt";
import { shouldPromptAfterOpenLibrary } from "./modelFolderReminder.pure";
import { DemoBar } from "./components/DemoBar";
import { UpdateButton } from "./components/Updates";
import WizardBell from "./components/WizardBell";
import { openNotices } from "./notices";
import type { PrintRecord } from "./prints";
import type { AlertLog, Catalog, Companion, HubRecord, JournalEntry, LabelRecord, LabelSettings, Loaded, LoreSettings, Maintenance, NoteRecord, Notice, PackRecord, Place, RecordKind, ShoppingItem, StashSettings, SpoolRecord, StashFilament, Status, StoredRecord, Ticket } from "./types";
import { WorkshopContext, type Page, type Workshop } from "./workshop";
import { LoreContextProvider } from "./loreContext";
import LoreSidebar, { useLoreSidebar } from "./components/LoreSidebar";
import { filamentCount, repairOrphanSpools } from "./spools";
import MyPrintersPage from "./pages/MyPrinters";
import MonitorPage, { WALL } from "./pages/Monitor";
import ScanPage, { type Mode as ScanMode } from "./pages/Scan";
import SettingsPage from "./pages/Settings";
import Icon from "./components/Icon";
import { NAV } from "./nav";
import { deviceWorkflow, libraryWorkflow } from "./workflow";
import { useNavPrefs } from "./theme";
import MyFilamentsPage from "./pages/MyFilaments";
import LorePage, { isLoreTab, LORE_REDIRECTS, savedLoreTab, saveLoreTab, type LoreTab } from "./pages/Lore";
import HomePage from "./pages/Home";
import HubLink from "./components/HubLink";
import { HubAwayBanner } from "./components/HubConnect";
import SetupWizard from "./components/SetupWizard";
import { applyHubLinkSignal, desktopHubFooterCopy, hubStatusPollMs, shouldDeferHubReload, type HubLink as HubLinkState } from "./hubLink.pure";
import { shouldShowSetupWizard } from "./setupWizard.pure";
import { pluginsApi } from "./plugins.api";
import { canShowHubSettings, getSettingsPage, resolveSettingsPageId } from "./settingsPages.pure";
import HerePicker from "./components/HerePicker";
import FieldNav from "./components/FieldNav";
import ToolPage from "./tools/ToolPage";
import LabelsPage from "./pages/Labels";
import ShoppingPage from "./pages/Shopping";
import ShoppingOfflineSync from "./components/ShoppingOfflineSync";
import PresetsPage from "./pages/Presets";
import PlacesPage from "./pages/Places";
import VaultPage from "./pages/Vault";
import MediaPage from "./pages/Media";
import TrashPage from "./pages/Trash";
import SitesPage from "./pages/Sites";
import { setSiteDownload, type SiteDownload } from "./siteDownloads";

// A label's QR opens /L/<code> on the Hub; the Scan station looks it up.
const labelLink = inHub ? location.pathname.match(/^\/l\/([a-z0-9]{6})\/?$/i)?.[1] : undefined;
// A phone or tablet opening the Hub starts on Home (or the Scan station).
const phone = typeof matchMedia !== "undefined" && matchMedia(DOCK_QUERY).matches;

export default function App() {
  const [page, setPage] = useState<Page>(wallLink ? "monitor" : labelLink ? "scan" : (inHub || inDemo) && phone ? (deviceWorkflow().start === "scan" ? "tool" : "home") : "my-printers");
  // A new page starts at its top, not where the last one was scrolled to.
  useLayoutEffect(() => {
    document.querySelector(".main")?.scrollTo({ top: 0 });
  }, [page]);
  const [focus, setFocus] = useState<string | undefined>(() => (wallLink ? WALL : !labelLink && inHub && phone && deviceWorkflow().start === "scan" ? "look" : undefined));
  const [loreTab, setLoreTabState] = useState<LoreTab>(() => savedLoreTab());
  const setLoreTab = useCallback((t: LoreTab) => {
    setLoreTabState(t);
    saveLoreTab(t);
  }, []);
  // On a phone: show the pairing page until this device is paired.
  const [pairing, setPairing] = useState<{ message?: string } | null>(inHub && (location.pathname === "/pair" || !hubToken()) ? {} : null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [companions, setCompanions] = useState<StoredRecord<Companion>[]>([]);
  const [stash, setStash] = useState<StoredRecord<StashFilament>[]>([]);
  const [spoolRecs, setSpoolRecs] = useState<StoredRecord<SpoolRecord>[]>([]);
  const [places, setPlaces] = useState<StoredRecord<Place>[]>([]);
  const [settings, setSettings] = useState<StoredRecord<StashSettings | LabelSettings | LoreSettings>[]>([]);
  const [labels, setLabels] = useState<StoredRecord<LabelRecord>[]>([]);
  const [journal, setJournal] = useState<StoredRecord<JournalEntry>[]>([]);
  const [packs, setPacks] = useState<StoredRecord<PackRecord>[]>([]);
  const [notices, setNotices] = useState<StoredRecord<Notice>[]>([]);
  const [tickets, setTickets] = useState<StoredRecord<Ticket>[]>([]);
  const [maintenance, setMaintenance] = useState<StoredRecord<Maintenance>[]>([]);
  const [prints, setPrints] = useState<StoredRecord<PrintRecord>[]>([]);
  const [notes, setNotes] = useState<StoredRecord<NoteRecord>[]>([]);
  const [shoppingItems, setShoppingItems] = useState<StoredRecord<ShoppingItem>[]>([]);
  const [alertLogs, setAlertLogs] = useState<StoredRecord<AlertLog>[]>([]);
  const [offlineCopyReady, setOfflineCopyReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pluginNotice, setPluginNotice] = useState<string | null>(null);
  const [modelFolderPromptOpen, setModelFolderPromptOpen] = useState<boolean>(() => {
    if (!isPreview || typeof location === "undefined") return false;
    return new URLSearchParams(location.search).get("preview_model_folder") === "prompt";
  });
  const [hubLink, setHubLink] = useState<HubLinkState | null>(() => {
    if (!isPreview || typeof location === "undefined") return null;
    const mode = new URLSearchParams(location.search).get("preview_hub_link");
    if (mode === "offline" || mode === "not_paired" || mode === "online") {
      return {
        mode: "hub",
        library_name: "Workshop Library",
        hub_name: "Shop Mini",
        address: "https://workshop.local:7130",
        state: mode,
        last_seen: "2026-12-28T10:15:00Z",
      };
    }
    return null;
  });
  const [hubLinkState, setHubLinkState] = useState<"loading" | "ready" | "error">(() => {
    if (inHub || inDemo || phone) return "ready";
    if (isPreview && typeof location !== "undefined" && new URLSearchParams(location.search).has("preview_hub_link")) {
      return "ready";
    }
    return "loading";
  });
  const [wizardDismissed, setWizardDismissed] = useState(false);
  const [wizardForceOpen, setWizardForceOpen] = useState<boolean>(() => {
    if (!isPreview || typeof location === "undefined") return false;
    return new URLSearchParams(location.search).has("preview_wizard");
  });
  const loreSidebar = useLoreSidebar();

  const patchRecord = useCallback(<T extends { id: string }>(kind: RecordKind, item: StoredRecord<T>) => {
    const upsert = <R extends { id: string }>(list: StoredRecord<R>[], nextItem: StoredRecord<R>) => {
      const i = list.findIndex((x) => x.path === nextItem.path || x.record.id === nextItem.record.id);
      if (i >= 0) {
        const copy = list.slice();
        copy[i] = nextItem;
        return copy;
      }
      return [...list, nextItem];
    };
    switch (kind) {
      case "companion":
        setCompanions((prev) => upsert(prev, item as unknown as StoredRecord<Companion>));
        break;
      case "stash_filament":
        setStash((prev) => upsert(prev, item as unknown as StoredRecord<StashFilament>));
        break;
      case "spool":
        setSpoolRecs((prev) => upsert(prev, item as unknown as StoredRecord<SpoolRecord>));
        break;
      case "place":
        setPlaces((prev) => upsert(prev, item as unknown as StoredRecord<Place>).sort((a, b) => a.record.name.localeCompare(b.record.name)));
        break;
      case "setting":
        setSettings((prev) => upsert(prev, item as unknown as StoredRecord<StashSettings | LabelSettings | LoreSettings>));
        break;
      case "label":
        setLabels((prev) => upsert(prev, item as unknown as StoredRecord<LabelRecord>));
        break;
      case "journal":
        setJournal((prev) => upsert(prev, item as unknown as StoredRecord<JournalEntry>).sort((a, b) => b.record.at.localeCompare(a.record.at)));
        break;
      case "pack":
        setPacks((prev) => upsert(prev, item as unknown as StoredRecord<PackRecord>));
        break;
      case "notice":
        setNotices((prev) => upsert(prev, item as unknown as StoredRecord<Notice>));
        break;
      case "ticket":
        setTickets((prev) => upsert(prev, item as unknown as StoredRecord<Ticket>).sort((a, b) => b.record.opened_at.localeCompare(a.record.opened_at)));
        break;
      case "maintenance":
        setMaintenance((prev) => upsert(prev, item as unknown as StoredRecord<Maintenance>));
        break;
      case "print":
        setPrints((prev) => upsert(prev, item as unknown as StoredRecord<PrintRecord>).sort((a, b) => b.record.start.localeCompare(a.record.start)));
        break;
      case "note":
        setNotes((prev) => upsert(prev, item as unknown as StoredRecord<NoteRecord>));
        break;
      case "shopping_item":
        setShoppingItems((prev) => upsert(prev, item as unknown as StoredRecord<ShoppingItem>));
        break;
      case "alert_log":
        setAlertLogs((prev) => upsert(prev, item as unknown as StoredRecord<AlertLog>).sort((a, b) => b.record.at.localeCompare(a.record.at)));
        break;
      default:
        break;
    }
  }, []);

  const reload = useCallback(async () => {
    try {
      const [r, c, s, sp, pl, st, lb, jn, pk, nt, tk, mt, pr, no, al, si] = await Promise.all([
        api.reagents(),
        api.listRecords<Companion>("companion"),
        api.listRecords<StashFilament>("stash_filament"),
        api.listRecords<SpoolRecord>("spool"),
        api.listRecords<Place>("place"),
        api.listRecords<StashSettings | LabelSettings | LoreSettings>("setting"),
        api.listRecords<LabelRecord>("label"),
        api.listRecords<JournalEntry>("journal"),
        // An older Hub doesn't know packs yet: just none.
        api.listRecords<PackRecord>("pack").catch(() => ({ records: [] as StoredRecord<PackRecord>[], problems: [] })),
        // Nor notices.
        api.listRecords<Notice>("notice").catch(() => ({ records: [] as StoredRecord<Notice>[], problems: [] })),
        // Nor tickets.
        api.listRecords<Ticket>("ticket").catch(() => ({ records: [] as StoredRecord<Ticket>[], problems: [] })),
        // Nor maintenance schedules.
        api.listRecords<Maintenance>("maintenance").catch(() => ({ records: [] as StoredRecord<Maintenance>[], problems: [] })),
        // Nor print log records.
        api.listRecords<PrintRecord>("print").catch(() => ({ records: [] as StoredRecord<PrintRecord>[], problems: [] })),
        // Nor notes.
        api.listRecords<NoteRecord>("note").catch(() => ({ records: [] as StoredRecord<NoteRecord>[], problems: [] })),
        // Nor alert logs.
        api.listRecords<AlertLog>("alert_log").catch(() => ({ records: [] as StoredRecord<AlertLog>[], problems: [] })),
        // Nor shopping list items (track real success so offline copy never saves partial data).
        api.listRecords<ShoppingItem>("shopping_item").then(
          (res) => ({ ...res, _ok: true as const }),
          () => ({ records: [] as StoredRecord<ShoppingItem>[], problems: [], _ok: false as const }),
        ),
      ]);
      setNotices(nt.records);
      setTickets(tk.records.sort((a, b) => b.record.opened_at.localeCompare(a.record.opened_at)));
      setMaintenance(mt.records);
      setPrints(pr.records.sort((a, b) => b.record.start.localeCompare(a.record.start)));
      setNotes(no.records);
      setShoppingItems(si.records);
      setAlertLogs(al.records.sort((a, b) => b.record.at.localeCompare(a.record.at)));
      setPacks(pk.records);
      setJournal(jn.records.sort((a, b) => b.record.at.localeCompare(a.record.at)));
      setLabels(lb.records);
      setLoaded(r);
      setCompanions(c.records);
      // Spools whose filament lost its "you own this" record would be invisible: make it again.
      const fixed = await repairOrphanSpools(s.records, sp.records).catch(() => []);
      setStash(fixed.length ? (await api.listRecords<StashFilament>("stash_filament")).records : s.records);
      setSpoolRecs(sp.records);
      setSettings(st.records);
      setPlaces(pl.records.sort((a, b) => a.record.name.localeCompare(b.record.name)));
      setOfflineCopyReady(si._ok);
      // It worked: an old "can't reach the Hub" note no longer applies.
      setError(null);
    } catch (e) {
      setOfflineCopyReady(false);
      if (e instanceof NotPaired) setPairing({ message: e.message });
      else setError(String(e));
    }
  }, []);

  const start = useCallback(async (first: boolean) => {
    try {
      const s = await api.status();
      setStatus(s);
      if (first && !s.library) setPage(inHub ? "settings" : "library");
      setCatalog(await api.printers());
      await reload();
    } catch (e) {
      if (e instanceof NotPaired) setPairing({ message: e.message });
      else setError(String(e));
    }
  }, [reload]);

  // The library folder can't be reached (a network drive that isn't connected yet): look again
  // now and then, and open it as soon as it is there.
  useEffect(() => {
    if (!status?.library_error || inHub || inDemo) return;
    const t = window.setInterval(() => {
      api.status().then((s) => { if (s.library || !s.library_error) start(false); }).catch(() => {});
    }, 10000);
    return () => window.clearInterval(t);
  }, [status?.library_error, start]);

  const refreshHubLink = useCallback(async (): Promise<HubLinkState | null> => {
    if (inHub || inDemo || phone) return null;
    if (isPreview && typeof location !== "undefined" && new URLSearchParams(location.search).has("preview_hub_link")) {
      return hubLink;
    }
    try {
      const link = await api.hubLinkStatus();
      setHubLink(link);
      setHubLinkState("ready");
      return link;
    } catch {
      return null;
    }
  }, [hubLink]);

  useEffect(() => {
    if (pairing) return;
    start(true);
  }, [start, pairing]);

  useEffect(() => {
    if (pairing || inHub || inDemo || phone) return;
    if (isPreview && typeof location !== "undefined" && new URLSearchParams(location.search).has("preview_hub_link")) return;
    api
      .hubLinkStatus()
      .then((link) => {
        setHubLink(link);
        setHubLinkState("ready");
      })
      .catch(() => {
        setHubLinkState("error");
      });
  }, [pairing]);

  // Defer library reloads while a form field is focused so typed text is never lost.
  const pendingReloadRef = useRef<"none" | "reload" | "start">("none");
  const runOrDeferReload = useCallback(
    (kind: "reload" | "start") => {
      if (shouldDeferHubReload(document.activeElement as HTMLElement | null)) {
        if (pendingReloadRef.current !== "start") pendingReloadRef.current = kind;
        return;
      }
      pendingReloadRef.current = "none";
      if (kind === "start") start(false);
      else reload();
    },
    [start, reload],
  );
  useEffect(() => {
    const onBlur = () => {
      const pending = pendingReloadRef.current;
      if (pending === "none") return;
      // Wait one tick so focus moving between two inputs stays deferred.
      window.setTimeout(() => {
        if (pendingReloadRef.current === "none") return;
        if (shouldDeferHubReload(document.activeElement as HTMLElement | null)) return;
        const next = pendingReloadRef.current;
        pendingReloadRef.current = "none";
        if (next === "start") start(false);
        else reload();
      }, 0);
    };
    document.addEventListener("focusout", onBlur);
    return () => document.removeEventListener("focusout", onBlur);
  }, [start, reload]);

  // The Hub answers again (pull to refresh, the network came back, Reconnect),
  // or this device's pairing was removed: react right away without clobbering typed text.
  const errorRef = useRef(error);
  errorRef.current = error;
  const hubSeenRef = useRef("online");
  useEffect(() => {
    if (inDemo || pairing) return;
    return onHubLink((l) => {
      if (l.state === "not_paired") {
        if (inHub) {
          setPairing({ message: l.error ?? "This device isn't paired with the Hub." });
          return;
        }
        setHubLink((prev) => applyHubLinkSignal(prev, "not_paired"));
      } else if (l.state === "offline" && !inHub) {
        setHubLink((prev) => applyHubLinkSignal(prev, "offline"));
      } else if (l.state === "online") {
        if (!inHub) setHubLink((prev) => applyHubLinkSignal(prev, "online"));
        if (errorRef.current) {
          setError(null);
          runOrDeferReload("start");
        }
      }
      // A computer that joined a Hub: confirm status when the Hub goes away or comes back.
      const was = hubSeenRef.current;
      hubSeenRef.current = l.state;
      if (!inHub && was !== l.state) refreshHubLink();
    });
  }, [pairing, refreshHubLink, runOrDeferReload]);

  // On a joined desktop computer: keep checking the Hub's status even while typing in a field,
  // so a removed pairing is noticed right away and an offline Hub is found again automatically.
  const hubLinkRef = useRef(hubLink);
  hubLinkRef.current = hubLink;
  const hubPollInFlightRef = useRef(false);
  const pollHubLink = useCallback(async () => {
    if (hubPollInFlightRef.current) return;
    hubPollInFlightRef.current = true;
    const prevState = hubLinkRef.current?.state;
    try {
      const next = await refreshHubLink();
      if (next?.mode === "hub" && next.state === "online" && prevState === "offline") {
        setError(null);
        runOrDeferReload("start");
      }
    } finally {
      hubPollInFlightRef.current = false;
    }
  }, [refreshHubLink, runOrDeferReload]);
  useEffect(() => {
    if (inHub || inDemo || phone || pairing || hubLink?.mode !== "hub") return;
    if (isPreview && typeof location !== "undefined" && new URLSearchParams(location.search).has("preview_hub_link")) return;
    const ms = hubStatusPollMs(hubLink.state);
    const check = () => {
      if (document.visibilityState === "visible") pollHubLink();
    };
    const timer = ms ? window.setInterval(check, ms) : undefined;
    window.addEventListener("online", pollHubLink);
    document.addEventListener("visibilitychange", check);
    return () => {
      if (timer) window.clearInterval(timer);
      window.removeEventListener("online", pollHubLink);
      document.removeEventListener("visibilitychange", check);
    };
  }, [pairing, hubLink?.mode, hubLink?.state, pollHubLink]);

  // Changes made elsewhere (the phone through the Hub, another computer on the same library):
  // read the library again when this window comes back to the front, unless you're typing in a field.
  useEffect(() => {
    if (pairing) return;
    let last = Date.now();
    const again = (min: number) => {
      if (document.hidden || Date.now() - last < min) return;
      if (shouldDeferHubReload(document.activeElement as HTMLElement | null)) return;
      last = Date.now();
      reload();
    };
    const onFront = () => again(3000);
    // The desktop reads its own library folder (cheap), or asks the Hub it joined over the home
    // network: check every 30 s for other computers' changes. Phones and browsers fetch over the network, so they refresh when brought back.
    const desktop = "__TAURI_INTERNALS__" in window;
    const tick = desktop ? setInterval(() => again(30000), 5000) : undefined;
    // On the computer running the Hub, a save from the phone says so right away.
    let soon: ReturnType<typeof setTimeout> | undefined;
    let unlisten: (() => void) | undefined;
    let gone = false;
    if (desktop)
      import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen("library-changed", () => {
            clearTimeout(soon);
            soon = setTimeout(() => {
              last = Date.now();
              reload();
            }, 400);
          }),
        )
        .then((u) => (gone ? u() : (unlisten = u)))
        .catch(() => {});
    window.addEventListener("focus", onFront);
    document.addEventListener("visibilitychange", onFront);
    return () => {
      clearInterval(tick);
      clearTimeout(soon);
      gone = true;
      unlisten?.();
      window.removeEventListener("focus", onFront);
      document.removeEventListener("visibilitychange", onFront);
    };
  }, [reload, pairing]);

  const stashSettings = settings.find((x) => x.record.id === "stash") as StoredRecord<StashSettings> | undefined;
  const labelSettings = settings.find((x) => x.record.id === "labels") as StoredRecord<LabelSettings> | undefined;
  const loreSettings = settings.find((x) => x.record.id === "lore") as StoredRecord<LoreSettings> | undefined;
  // Your own label stocks join the built-in ones everywhere a stock is picked.
  setCustomLayouts(labelSettings?.record.stocks as Layout[] | undefined);
  const hubRecord = (settings.find((x) => x.record.id === ("hub" as string)) as StoredRecord<HubRecord> | undefined)?.record;
  const colorsOnly = stashSettings?.record.inventory === "colors";
  const ws: Workshop = useMemo(
    () => ({
      stashSettings,
      loreSettings,
      colorsOnly,
      workflow: libraryWorkflow(stashSettings?.record),
      labels,
      labelSettings,
      hubRecord,
      journal,
      packs,
      notices,
      tickets,
      maintenance,
      prints,
      notes,
      shoppingItems,
      alertLogs,
      currency: stashSettings?.record.currency ?? "USD",
      status,
      loaded,
      catalog,
      companions,
      stash,
      spools: spoolRecs,
      places,
      reagentById: new Map((loaded?.reagents ?? []).map((r) => [r.id, r])),
      stashById: new Map(stash.map((s) => [s.record.id, s])),
      reload,
      patchRecord,
      go: (p, f) => {
        const redir = LORE_REDIRECTS[p];
        let nextPage: Page = p;
        let nextLoreTab: LoreTab = loreTab;
        let nextFocus: string | undefined = f;
        if (redir) {
          nextLoreTab = redir;
          nextPage = "lore";
          setLoreTab(redir);
          setPage("lore");
          setFocus(f);
        } else if (p === "lore" && (f === "help" || f?.startsWith("help:"))) {
          nextPage = "settings";
          nextFocus = f;
          setPage("settings");
          setFocus(f);
        } else if (p === "lore" && isLoreTab(f)) {
          nextLoreTab = f;
          nextPage = "lore";
          nextFocus = undefined;
          setLoreTab(f);
          setPage("lore");
          setFocus(undefined);
        } else if (p === "edit-spools") {
          // Now the Spools view of My filaments.
          nextPage = "my-filaments";
          nextFocus = f ? `spools:${f}` : "spools";
          setPage(nextPage);
          setFocus(nextFocus);
        } else {
          setPage(p);
          setFocus(f);
        }
        if (!wallLink && !bridgePrinter && !labelLink && typeof window !== "undefined") {
          try {
            const url = new URL(window.location.href);
            url.searchParams.set("page", nextPage === "lore" && nextLoreTab === "prints" ? "prints" : nextPage);
            if (nextPage === "lore" && nextLoreTab === "prints" && nextFocus?.startsWith("model:")) {
              url.searchParams.set("model", nextFocus.slice("model:".length));
            } else if (nextPage === "vault" && nextFocus) {
              url.searchParams.set("model", nextFocus);
            } else {
              url.searchParams.delete("model");
            }
            window.history.pushState(
              { page: nextPage, loreTab: nextLoreTab, focus: nextFocus },
              "",
              url.toString(),
            );
          } catch {
            // ignore history errors in restricted webviews
          }
        }
        setMenuOpen(false);
      },
    }),
    [status, loaded, catalog, companions, stash, spoolRecs, places, stashSettings, loreSettings, colorsOnly, labels, labelSettings, hubRecord, journal, packs, notices, tickets, maintenance, prints, notes, shoppingItems, alertLogs, reload, patchRecord, setLoreTab, loreTab],
  );

  // Sync browser/app Back & Forward navigation with page, loreTab, and focus (including Vault model <-> Print log).
  useEffect(() => {
    if (wallLink || bridgePrinter || labelLink) return;
    const onPop = (e: PopStateEvent) => {
      const st = e.state as { page?: Page; loreTab?: LoreTab; focus?: string } | null;
      if (st?.page) {
        if (st.loreTab) setLoreTab(st.loreTab);
        setPage(st.page === "edit-spools" ? "my-filaments" : st.page);
        setFocus(st.focus);
        return;
      }
      const params = new URLSearchParams(window.location.search);
      const qp = params.get("page");
      const qm = params.get("model");
      if (qp === "prints") {
        setLoreTab("prints");
        setPage("lore");
        setFocus(qm ? `model:${qm}` : undefined);
      } else if (qp === "vault") {
        setPage("vault");
        setFocus(qm || undefined);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [setLoreTab]);

  // A plug-in's file opened in Finder or Explorer: to the page that asks about it.
  // Wait for hubLinkState so a joined computer doesn't open an empty Settings page.
  const joinedHub = hubLink?.mode === "hub";
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    if (!inDemo && hubLinkState === "loading") return;
    const look = () =>
      pluginsApi.opened(false).then(
        (file) => {
          if (!file) return;
          if (joinedHub || inDemo) {
            setPluginNotice("Plug-ins are installed on the Hub's computer. Open this file there.");
            pluginsApi.opened(true).catch(() => {});
            return;
          }
          setPage("settings");
          setFocus("plugins");
        },
        (e) => setError(String(e)),
      );
    const off = pluginsApi.onOpened(look);
    off.then(look);
    return () => {
      off.then((f) => f());
    };
  }, [hubLinkState, joinedHub]);

  // A model downloaded in a model site's window: to the Vault's Add model.
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let un: (() => void) | undefined;
    let gone = false;
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<SiteDownload>("portal-download", (e) => {
          setSiteDownload(e.payload);
          if (e.payload.ok) {
            setPage("vault");
            setFocus(undefined);
          }
        }),
      )
      .then((f) => (gone ? f() : (un = f)))
      .catch(() => {});
    return () => {
      gone = true;
      un?.();
    };
  }, []);

  // Notices change on their own (a print ends): every device looks again now and then, cheaply.
  useEffect(() => {
    if (pairing || !status?.library) return;
    const look = () => {
      if (document.visibilityState !== "visible") return;
      api.listRecords<Notice>("notice").then((r) => setNotices(r.records)).catch(() => {});
    };
    const t = window.setInterval(look, 30000);
    return () => window.clearInterval(t);
  }, [pairing, status?.library]);
  const waiting = openNotices(notices).map((n) => n.record);
  const bell = (size?: number) => <WizardBell open={waiting} active={loreSidebar.open} size={size} onClick={() => { setMenuOpen(false); loreSidebar.toggle(); }} />;

  // Models waiting for a look (Incoming review), shown on the Vault's menu item.
  const [toReview, setToReview] = useState(0);
  useEffect(() => {
    if (!status?.library) return;
    const look = () => api.vaultReviewCount().then(setToReview).catch(() => {});
    look();
    const t = window.setInterval(() => document.visibilityState === "visible" && look(), 60000);
    window.addEventListener("focus", look);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("focus", look);
    };
  }, [status?.library, page]);
  const spools = stash.reduce((n, s) => n + filamentCount(spoolRecs, s.record), 0);
  const nav = useNavPrefs();
  const [bounce, setBounce] = useState<{ id: string; n: number } | null>(null);
  const counts: Partial<Record<Page, string | undefined>> = {
    "my-printers": String(companions.length),
    "my-filaments": colorsOnly ? `${stash.length}` : `${spools}`,
    scan: labels.length ? `${labels.length}` : undefined,
    vault: toReview ? `${toReview} new` : undefined,
  };
  // The iPhone app asks for a page (Show, after a model site sent a download to the Vault).
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ page?: Page; focus?: string }>).detail;
      if (d?.page) {
        setMenuOpen(false);
        ws.go(d.page, d.focus || undefined);
      }
    };
    window.addEventListener("spoolbook-go", on);
    return () => window.removeEventListener("spoolbook-go", on);
  }, [ws]);

  const navBtn = (id: Page, label: string, icon: string, count?: string) => (
    <button key={id} className={`nav-btn ${page === id || (id === "settings" && page === "library") ? "active" : ""}`} onClick={() => ws.go(id)}>
      <Icon name={icon} />
      <span className="nav-label">{label}</span>
      {count !== undefined && <span className={`nav-count ${id === "vault" ? "attention" : ""}`} title={id === "vault" ? "Incoming review" : undefined}>{count}</span>}
    </button>
  );

  // A slicer's Device tab: this printer's page only, no menus, and no pairing (a slicer can't scan a code).
  if (bridgePrinter) {
    if (pairing)
      return (
        <div className="bridge-page">
          <div className="notice error">{pairing.message ?? "This page needs the printer's slicer key."} In SpoolBook, open Printers, this printer, Send from your slicer, and copy the Device UI address again.</div>
        </div>
      );
    return (
      <WorkshopContext.Provider value={ws}>
        <MonitorPage focus={bridgePrinter} />
      </WorkshopContext.Provider>
    );
  }

  if (pairing)
    return (
      <PairPage
        message={pairing.message}
        onPaired={() => {
          setPairing(null);
          setError(null);
        }}
      />
    );

  const showSetupWizard =
    (wizardForceOpen || status !== null) &&
    shouldShowSetupWizard({
      env: { inHub, inDemo, isPhone: phone },
      hasLibrary: Boolean(status?.library || hubLink?.mode === "hub"),
      hasLibraryError: Boolean(status?.library_error),
      hubLinkResolved: hubLinkState === "ready",
      hubLinkFailed: hubLinkState === "error",
      dismissed: wizardDismissed,
      forceOpen: wizardForceOpen,
    });

  if (showSetupWizard) {
    return (
      <WorkshopContext.Provider value={ws}>
        <SetupWizard
          onLater={() => {
            setWizardDismissed(true);
            setWizardForceOpen(false);
          }}
          onNewSystemDone={async (nextStatus) => {
            setWizardDismissed(true);
            setWizardForceOpen(false);
            if (nextStatus) setStatus(nextStatus);
            await start(false);
            notifyVaultStoreChanged();
          }}
          onJoinDone={async (link) => {
            setHubLink(link);
            setWizardDismissed(true);
            setWizardForceOpen(false);
            await start(false);
            notifyVaultStoreChanged();
          }}
        />
      </WorkshopContext.Provider>
    );
  }

  const desktopHubFoot = !inDemo && !inHub ? desktopHubFooterCopy(hubLink) : null;

  const title = NAV.flatMap((s) => s.items).find((n) => n.id === page)?.label ?? (page === "notices" ? "Notifications" : page === "settings" ? "Settings" : page === "library" ? "Settings" : page === "home" ? "SpoolBook" : "SpoolBook");
  return (
    <WorkshopContext.Provider value={ws}>
      <LoreContextProvider>
        <RunWatcher />
        <NoticeWatcher />
        <TesterWatcher />
        <ShoppingOfflineSync
          ready={offlineCopyReady && !pairing && !error}
          data={{
            reagents: loaded?.reagents ?? [],
            stash: stash.map((s) => s.record),
            spools: spoolRecs.map((s) => s.record),
            prints: prints.map((p) => p.record),
            items: shoppingItems,
          }}
          places={places.map((p) => ({
            id: p.record.id,
            name: p.record.name,
            kind: p.record.kind,
            in: p.record.in,
            default: p.record.default,
          }))}
          patchShoppingItem={(it) => patchRecord("shopping_item", it)}
        />
        {inDemo && <DemoBar />}
        <div className={`app ${menuOpen ? "menu-open" : ""} ${loreSidebar.open ? "lore-open" : ""}`}>
          <div className="phone-bar">
            <button className="phone-menu" aria-label="Menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
              <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            </button>
            {bell(44)}
            <span className="phone-title">{title}</span>
            <span id="phone-help" />
            <span className="phone-bar-gap" />
            {!colorsOnly && <HerePicker compact />}
            <HubLink compact />
            <PhoneBack />
          </div>
        {menuOpen && <div className="menu-scrim" onClick={() => setMenuOpen(false)} />}
        <aside className="sidebar">
          <div className="brand">
            {bell()}
            <div>
              <div className="brand-name">SpoolBook</div>
              <div className="brand-tag">Your filament spellbook</div>
            </div>
          </div>
          <nav className="nav-scroll">
            {NAV.map((sec) => {
              const items = nav.sorted(sec.items).filter((n) => !nav.hidden.has(n.id) && !(colorsOnly && n.spoolsOnly) && !(n.id === "labels" && !ws.workflow.qr && !ws.workflow.nfc) && !(inHub && n.id === "trash") && !(inDemo && n.id === "presets"));
              if (!items.length) return null;
              const holdsPage = items.some((n) => n.id === page);
              const shut = nav.collapsed.has(sec.id) && !holdsPage;
              const bouncing = bounce?.id === sec.id;
              return (
                <div key={sec.id} className={`nav-group ${bouncing ? "bounce" : ""}`} onAnimationEnd={(e) => { if (e.animationName === "nav-bounce") setBounce(null); }}>
                  <button
                    className="nav-section"
                    aria-expanded={!shut}
                    title={holdsPage ? "Stays open while you're on one of its pages" : undefined}
                    onClick={() => {
                      // A section holding the page you're on can't fold: show it trying.
                      if (holdsPage) {
                        if (nav.collapsed.has(sec.id)) nav.toggleSection(sec.id);
                        setBounce({ id: sec.id, n: (bounce?.n ?? 0) + 1 });
                      } else nav.toggleSection(sec.id);
                    }}
                  >
                    <svg key={bouncing ? `c${bounce.n}` : "caret"} className={`nav-caret ${shut ? "" : "open"}`} viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                      <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    {sec.title}
                  </button>
                  {!shut && (
                    <div className="nav-items" key={bouncing ? `b${bounce.n}` : "items"}>
                      {items.map((n) => navBtn(n.id, colorsOnly && n.colorsLabel ? n.colorsLabel : n.label, n.icon, counts[n.id]))}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
          <div className="nav-bottom">
            {onComputer && <UpdateButton />}
            {(() => {
              const activeSettingsId = page === "library" ? "hub-library" : page === "settings" ? (resolveSettingsPageId(focus) ?? "look-and-layout") : null;
              const activeSettingsArea = activeSettingsId ? getSettingsPage(activeSettingsId).area : null;
              const showHubBtn = canShowHubSettings({ inHub, inDemo, onComputer, isPhone: phone, hasLibrary: !!status?.library, isHubHost: !inHub && !inDemo && onComputer });
              return (
                <>
                  <button
                    className={`nav-btn ${activeSettingsArea === "device" ? "active" : ""}`}
                    onClick={() => ws.go("settings", "look-and-layout")}
                  >
                    <Icon name="rune" />
                    <span className="nav-label">Device Settings</span>
                  </button>
                  {showHubBtn && (
                    <button
                      className={`nav-btn ${activeSettingsArea === "hub" ? "active" : ""}`}
                      onClick={() => ws.go("settings", inHub ? "what-to-track" : inDemo ? "hub-library" : status?.library ? "hub-overview" : "hub-library")}
                    >
                      <Icon name="tower" />
                      <span className="nav-label">Hub Settings</span>
                    </button>
                  )}
                </>
              );
            })()}
          </div>
          <div className="sidebar-foot">
            {inDemo ? (
              <span className="lib-none">Demo · nothing is saved</span>
            ) : desktopHubFoot ? (
              <button className="lib-name" onClick={() => ws.go("settings", "hub-connection")} title={desktopHubFoot.title}>
                <span className={desktopHubFoot.online ? "lib-ok" : hubLink?.state === "not_paired" ? "lib-bad" : "lib-warn"}>●</span> Hub: <b>{desktopHubFoot.label}</b>
              </button>
            ) : isPreview ? (
              <span className="lib-none">Browser preview: changes aren't saved</span>
            ) : inHub && status?.library ? (
              <span className="lib-name">
                <HubLink compact inSidebar /> Hub: <b>{status.library.name}</b>
              </span>
            ) : status?.library ? (
              <button className="lib-name" onClick={() => ws.go("settings", "hub-library")} title="Your library's name. Rename it in Hub Settings › Library.">
                <span className="lib-ok">●</span> Library: <b>{status.library.name}</b>
              </button>
            ) : (
              <span className="lib-none">{status?.library_error ? "Can't reach your library folder" : "No library folder yet"}</span>
            )}
          </div>
        </aside>
        <main className="main">
          <HubAwayBanner
            link={hubLink}
            onRetry={async () => {
              const next = await refreshHubLink();
              if (next?.state === "online") await start(false);
            }}
            onPairAgain={() => ws.go("settings", "hub-connection")}
          />
          {pluginNotice && (
            <div className="notice app-error" role="status">
              <span>{pluginNotice}</span>
              <button type="button" className="btn small" onClick={() => setPluginNotice(null)}>Dismiss</button>
            </div>
          )}
          {error && <div className="notice error app-error" role="alert"><span>{error.replace(/^Error: /, "")}</span></div>}
          {page === "my-printers" && <MyPrintersPage focus={focus} />}
          {page === "monitor" && <MonitorPage focus={focus} />}
          {page === "vault" && <VaultPage key={focus ?? ""} focus={focus} />}
          {page === "media" && <MediaPage key={focus ?? ""} focus={focus} />}
          {page === "trash" && !inHub && <TrashPage />}
          {page === "my-filaments" && <MyFilamentsPage focus={focus} />}
          {page === "home" && <HomePage />}
          {page === "tool" && <ToolPage key={focus ?? ""} tool={focus} />}
          {page === "labels" && <LabelsPage />}
          {page === "shopping" && <ShoppingPage />}
          {page === "places" && <PlacesPage focus={focus} />}
          {page === "presets" && (inDemo ? (<><div className="page-head"><h1>Print setup</h1></div><div className="grid-wrap"><p className="muted">Not in the demo.</p></div></>) : <PresetsPage key={focus ?? ""} focus={focus} />)}
          {page === "scan" && <ScanPage key={`scan-${focus ?? ""}`} initial={labelLink} startMode={focus as ScanMode | undefined} />}
          {page === "bulk-add" && <ScanPage key="bulk" bulk />}
          {(page === "settings" || page === "library") && (
            <SettingsPage
              tab={page === "library" ? "library" : focus}
              hubLink={hubLink}
              onHubLinkChanged={async (link) => {
                setHubLink(link);
                await start(false);
                notifyVaultStoreChanged();
              }}
              onOpenWizard={() => {
                setWizardDismissed(false);
                setWizardForceOpen(true);
              }}
              onChanged={async (s, opts) => {
                setStatus(s);
                await reload();
                notifyVaultStoreChanged();
                if (opts?.openedExisting && s.library) {
                  try {
                    const store = await api.vaultStore();
                    if (shouldPromptAfterOpenLibrary(currentModelFolderEnv(), store)) {
                      setModelFolderPromptOpen(true);
                    }
                  } catch {
                    /* Vault store status will still surface in Vault/Settings */
                  }
                }
              }}
            />
          )}
          {page === "lore" && (
            <LorePage
              tab={loreTab}
              focus={focus}
              onTabChange={(t) => {
                setLoreTab(t);
                setFocus(undefined);
              }}
            />
          )}
          {page === "sites" && <SitesPage />}
        </main>
        <LoreSidebar open={loreSidebar.open} onClose={() => loreSidebar.setOpen(false)} />
        {!inDemo && !inHub && !wallLink && !bridgePrinter && <DonatePrompt page={page} />}
        <ModelFolderPromptModal
          open={modelFolderPromptOpen}
          libraryId={status?.library?.id}
          onDone={() => setModelFolderPromptOpen(false)}
        />
        {/* Touch screens: the everyday pages one thumb away; everything else under More. */}
        <FieldNav />
        <nav className="tab-bar" aria-label="Main">
          {/* More sits on the left, the side its menu slides out from. */}
          <button className={menuOpen ? "on" : ""} aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            <span>More</span>
          </button>
          {([
            ["home", "Home", "tower"],
            ["tool", "Scan", "orb"],
            ["monitor", "Printers", "anvil"],
            ["my-filaments", "Filaments", "flask"],
            // Big phones and tablets have room for two more.
            ["vault", "Vault", "vault", true],
            ["sites", "Model sites", "portal", true],
          ] as [Page, string, string, boolean?][]).map(([id, label, icon, wide]) => (
            <button key={id} className={`${wide ? "dock-wide" : ""} ${page === id && !menuOpen && (id !== "tool" || focus === "look" || !focus) ? "on" : ""}`.trim()} onClick={() => { setMenuOpen(false); ws.go(id, id === "tool" ? "look" : undefined); }}>
              <Icon name={icon} size={22} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
      </div>
      </LoreContextProvider>
    </WorkshopContext.Provider>
  );
}
