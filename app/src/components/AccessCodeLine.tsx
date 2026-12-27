import { useEffect, useState } from "react";
import { api, inHub } from "../api";
import { homeAccessCodeReminder } from "../printerNeeds.pure";
import type { LiveEntry } from "../types";
import { useWorkshop } from "../workshop";

/**
 * One quiet line when a Bambu printer needs its access code on this computer.
 * On Home (phones) and My printers (the page computers open to). `refresh`
 * changing reads the printers again, such as after the printer's form closes.
 */
export default function AccessCodeLine(props: { onOpen: (id: string) => void; refresh?: unknown }) {
  const ws = useWorkshop();
  const hasBambu = ws.companions.some((c) => c.record.scrying?.kind === "bambu");
  const [list, setList] = useState<LiveEntry[]>([]);
  useEffect(() => {
    if (!hasBambu) {
      setList([]);
      return;
    }
    let gone = false;
    const read = () => {
      api.printersLive().then((l) => { if (!gone) setList(l); }).catch(() => {});
    };
    read();
    window.addEventListener("focus", read);
    return () => {
      gone = true;
      window.removeEventListener("focus", read);
    };
  }, [hasBambu, ws.companions, props.refresh]);

  const reminder = homeAccessCodeReminder(list, inHub);
  if (!reminder) return null;
  const one = reminder.printers.length === 1;
  return (
    <div className="model-folder-line" role="status">
      <span className="model-folder-line-text">{reminder.text}</span>
      {!inHub && (
        <span className="model-folder-line-actions">
          {reminder.printers.slice(0, 3).map((p) => (
            <button key={p.id} type="button" className="btn small-btn" onClick={() => props.onOpen(p.id)}>
              {one ? "Live status settings" : p.nickname}
            </button>
          ))}
        </span>
      )}
    </div>
  );
}
