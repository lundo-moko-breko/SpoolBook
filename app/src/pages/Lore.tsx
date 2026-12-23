import { openNotices } from "../notices";
import { openTickets } from "../tickets";
import { scheduleDueState } from "../maintenance.pure";
import { useWorkshop, type Page } from "../workshop";
import ReagentsPage from "./Reagents";
import PrintersPage from "./Printers";
import PrintsPage from "./Prints";
import NoticesPage from "./Notices";
import TicketsTab from "../components/lore/Tickets";
import MaintenanceTab from "../components/lore/Maintenance";
import NotesTab from "../components/lore/Notes";
import ReportsTab from "../components/lore/Reports";
import LoreSources from "../components/lore/Sources";
import HelpTab from "../components/lore/Help";

export type LoreTab =
  | "prints"
  | "alerts"
  | "tickets"
  | "maintenance"
  | "notes"
  | "reports"
  | "sources"
  | "filaments"
  | "printers"
  | "help";

export const LORE_TABS: { id: LoreTab; label: string }[] = [
  { id: "prints", label: "Print log" },
  { id: "alerts", label: "Alerts" },
  { id: "tickets", label: "Tickets" },
  { id: "maintenance", label: "Maintenance" },
  { id: "notes", label: "Notes" },
  { id: "reports", label: "Reports" },
  { id: "sources", label: "Sources" },
  { id: "filaments", label: "Filaments" },
  { id: "printers", label: "Printers" },
  { id: "help", label: "Help" },
];

/** Old top-level page ids that now open a tab inside Lore. */
export const LORE_REDIRECTS: Partial<Record<Page, LoreTab>> = {
  filaments: "filaments",
  printers: "printers",
  prints: "prints",
  notices: "alerts",
  tickets: "tickets",
  maintenance: "maintenance",
  notes: "notes",
  reports: "reports",
};

const TAB_KEY = "spoolbook.loreTab";

export function isLoreTab(value: string | undefined | null): value is LoreTab {
  return !!value && LORE_TABS.some((t) => t.id === value);
}

export function savedLoreTab(): LoreTab {
  try {
    const v = localStorage.getItem(TAB_KEY);
    if (isLoreTab(v)) return v;
  } catch {
    /* private mode */
  }
  return "prints";
}

export function saveLoreTab(tab: LoreTab): void {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    /* private mode */
  }
}

/** Lore shell: one area with tabs for Print log, Alerts, Tickets, Maintenance, Notes, Reports, Sources, Filaments, Printers, and Help. */
export default function LorePage(props: { tab: LoreTab; focus?: string; onTabChange: (tab: LoreTab) => void }) {
  const ws = useWorkshop();
  const openAlerts = openNotices(ws.notices).length;
  const openTicketCount = openTickets(ws.tickets).length;
  const printRecords = ws.prints.map((p) => p.record);
  const dueMaintCount = ws.maintenance.filter((m) => {
    const st = scheduleDueState(m.record, printRecords);
    return st.status === "due" || st.status === "overdue";
  }).length;
  const { tab, focus, onTabChange } = props;

  return (
    <>
      <div className="lore-bar">
        <div className="lore-tabs" role="tablist" aria-label="Lore">
          {LORE_TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              className={tab === t.id ? "on" : ""}
              onClick={() => onTabChange(t.id)}
            >
              {t.label}
              {t.id === "alerts" && openAlerts > 0 && <span className="lore-tab-count">{openAlerts}</span>}
              {t.id === "tickets" && openTicketCount > 0 && <span className="lore-tab-count">{openTicketCount}</span>}
              {t.id === "maintenance" && dueMaintCount > 0 && <span className="lore-tab-count">{dueMaintCount}</span>}
            </button>
          ))}
        </div>
      </div>
      {tab === "prints" && <PrintsPage focus={focus} />}
      {tab === "alerts" && <NoticesPage focus={focus} />}
      {tab === "tickets" && <TicketsTab focus={focus} />}
      {tab === "maintenance" && <MaintenanceTab focus={focus} />}
      {tab === "notes" && <NotesTab focus={focus} />}
      {tab === "reports" && <ReportsTab focus={focus} />}
      {tab === "sources" && <LoreSources />}
      {tab === "filaments" && <ReagentsPage focus={focus} />}
      {tab === "printers" && <PrintersPage focus={focus} />}
      {tab === "help" && <HelpTab focus={focus} />}
    </>
  );
}
