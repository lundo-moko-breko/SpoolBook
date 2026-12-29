import { useEffect, useRef } from "react";
import { api, inTauri } from "../api";
import { hasNews, newsTitle } from "../tester.pure";
import type { Notice } from "../types";
import { useWorkshop } from "../workshop";

const TOLD = "spoolbook-tester-told";
const EVERY = 4 * 3600_000;

/**
 * Tells someone who sent a printer report when there's a fix or a question.
 * Only the computer that sent one asks, and only when it has sent one: the
 * inbox knows nobody's name, so SpoolBook looks instead of being told.
 */
export default function TesterWatcher() {
  const ws = useWorkshop();
  const latest = useRef(ws);
  latest.current = ws;
  useEffect(() => {
    if (!inTauri) return;
    const look = async () => {
      if (!latest.current.status?.library) return;
      const list = await api.testerReports(true).catch(() => []);
      let told: Record<string, string> = {};
      try {
        told = JSON.parse(localStorage.getItem(TOLD) ?? "{}");
      } catch {
        // Unreadable: tell again rather than never.
      }
      let any = false;
      for (const s of list) {
        if (!hasNews(s) || told[s.id] === s.changed) continue;
        const notice: Notice = {
          id: `tester-${s.id}-${s.changed.replace(/\D/g, "")}`,
          kind: "other",
          level: "info",
          mode: "event",
          title: newsTitle(s),
          text: [s.message, s.version && `In SpoolBook ${s.version}.`].filter(Boolean).join(" ") || undefined,
          at: new Date().toISOString(),
          link: { page: "my-printers", label: "Open My printers" },
        };
        try {
          await api.saveRecord("notice", notice);
          told[s.id] = s.changed;
          any = true;
        } catch {
          // The library is busy; next time.
        }
      }
      if (any) {
        localStorage.setItem(TOLD, JSON.stringify(told));
        latest.current.reload();
      }
    };
    const first = setTimeout(look, 45_000);
    const t = setInterval(look, EVERY);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);
  return null;
}
