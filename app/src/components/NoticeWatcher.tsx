import { carriedRule } from "../finishedRule.pure";
import { deviceWorkflow } from "../workflow";
import { useEffect, useRef } from "react";
import { api, inHub, isPreview } from "../api";
import { watchNotices } from "../notices";
import { lowPct } from "../tools/smart";
import { useWorkshop } from "../workshop";

/**
 * Looks for things that want your attention (a print ended, a printer error,
 * a low spool, models to look at) and keeps the notice list in the library
 * up to date. Only the computer that keeps the library does this (phones and
 * the preview don't): every device then reads the same list.
 */
export default function NoticeWatcher() {
  const ws = useWorkshop();
  const latest = useRef(ws);
  latest.current = ws;
  useEffect(() => {
    if (inHub || isPreview) return;
    let stop = false;
    let running = false;
    let carried = false;
    const tick = async () => {
      const w = latest.current;
      if (running || stop || !w.status?.library) return;
      running = true;
      try {
        if (!carried) {
          // A joined computer's own time isn't the Hub's.
          const rule = carriedRule(w.stashSettings?.record, deviceWorkflow().finished_min);
          if (rule && (await api.hubLinkStatus()).mode !== "hub") {
            const s = w.stashSettings;
            w.patchRecord("setting", await api.saveRecord("setting", { ...(s?.record ?? {}), id: "stash", finished: rule }, s?.path, s?.version));
          }
          carried = true;
        }
        const [live, toReview] = await Promise.all([api.printersLive().catch(() => []), api.vaultReviewCount().catch(() => 0)]);
        const changed = await watchNotices({
          notices: w.notices,
          companions: w.companions,
          spools: w.spools,
          stash: w.stash,
          live,
          toReview,
          lowPct: lowPct(w),
          spoolName: (s) => {
            const r = w.reagentById.get(s.reagent_id)?.reagent;
            const no = s.id.match(/-(\d+)$/)?.[1];
            return `${r ? `${r.brand} ${r.name}` : s.reagent_id} ${s.color}${no ? ` #${no}` : ""}`;
          },
          alertHistoryMonths: w.loreSettings?.record.alert_history_months,
          maintenance: w.maintenance,
          prints: w.prints,
          reagents: w.loaded?.reagents,
          places: w.places,
        });
        if (changed) w.reload();
      } catch {
        // The printer or library is busy; next time.
      } finally {
        running = false;
      }
    };
    const t = setInterval(tick, 20000);
    const first = setTimeout(tick, 6000);
    return () => {
      stop = true;
      clearInterval(t);
      clearTimeout(first);
    };
  }, []);
  return null;
}
