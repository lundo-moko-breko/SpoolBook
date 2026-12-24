import { useEffect, useState } from "react";
import { api, bridgePrinter, inDemo, inHub, wallLink } from "../api";
import { DOCK_QUERY } from "../dock";
import { DONATE_IDLE_MS, DONATE_URL, shouldPromptDonate } from "../donate";
import type { DonateStatus } from "../types";
import { portal } from "./portal";
import CloseX from "./CloseX";

function hasOpenModalOrStartingPrint(): { hasOpenDialog: boolean; isPrintStarting: boolean } {
  if (typeof document === "undefined") {
    return { hasOpenDialog: false, isPrintStarting: false };
  }
  const hasOpenDialog = !!document.querySelector(".overlay, [role='dialog'], [role='alertdialog']");
  const isPrintStarting = !!document.querySelector(".start-print");
  return { hasOpenDialog, isPrintStarting };
}

/**
 * Desktop-only, once-per-version "Enjoying SpoolBook?" pop-up.
 * Waits 10 s idle on Home after >= 3 distinct use days, never over another dialog
 * or while a print is starting, and never on phones, viewers, or the Familiar.
 */
export default function DonatePrompt(props: { page: string }) {
  const isPhone = typeof matchMedia !== "undefined" && matchMedia(DOCK_QUERY).matches;
  const [status, setStatus] = useState<DonateStatus | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (inDemo || inHub || wallLink || bridgePrinter || isPhone) return;
    let alive = true;
    api
      .donateGet()
      .then((s) => {
        if (alive) setStatus(s);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [isPhone]);

  const eligible = shouldPromptDonate({
    desktop: !!status?.desktop,
    inHub,
    wallLink,
    bridgePrinter,
    isPhone,
    status,
    page: props.page,
    hasOpenDialog: false,
    isPrintStarting: false,
  });

  useEffect(() => {
    if (!eligible || open) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const { hasOpenDialog, isPrintStarting } = hasOpenModalOrStartingPrint();
        if (
          shouldPromptDonate({
            desktop: !!status?.desktop,
            inHub,
            wallLink,
            bridgePrinter,
            isPhone,
            status,
            page: props.page,
            hasOpenDialog,
            isPrintStarting,
          })
        ) {
          setOpen(true);
        }
      }, DONATE_IDLE_MS);
    };
    const events: (keyof WindowEventMap)[] = ["mousemove", "keydown", "mousedown", "touchstart", "wheel"];
    for (const ev of events) window.addEventListener(ev, arm, { passive: true });
    arm();
    return () => {
      if (timer) clearTimeout(timer);
      for (const ev of events) window.removeEventListener(ev, arm);
    };
  }, [eligible, open, props.page, status, isPhone]);

  if (inDemo || !open || !status) return null;

  const dismissForVersion = async () => {
    setOpen(false);
    try {
      const next = await api.donateSet({ lastPromptVersion: status.app_version });
      setStatus(next);
    } catch {
      setStatus({ ...status, last_prompt_version: status.app_version });
    }
  };

  const markDonated = async () => {
    setOpen(false);
    try {
      const next = await api.donateSet({
        lastPromptVersion: status.app_version,
        donated: true,
      });
      setStatus(next);
    } catch {
      setStatus({ ...status, donated: true, last_prompt_version: status.app_version });
    }
  };

  return portal(
    <div className="overlay center" onClick={dismissForVersion}>
      <div className="modal" role="dialog" aria-labelledby="donate-prompt-title" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
        <CloseX />
        <h2 id="donate-prompt-title">Enjoying SpoolBook?</h2>
        <p className="muted" style={{ marginTop: 4 }}>
          SpoolBook is free and open source. If it's useful to you, you can help keep it going.
        </p>
        <div className="modal-foot" style={{ flexWrap: "wrap", gap: 8 }}>
          <button type="button" className="btn" onClick={dismissForVersion}>
            Not now
          </button>
          <button type="button" className="btn" onClick={dismissForVersion}>
            Don't ask for this version
          </button>
          <a
            className="btn primary"
            href={DONATE_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={dismissForVersion}
          >
            Donate…
          </a>
        </div>
        <div style={{ marginTop: 10, textAlign: "right" }}>
          <button type="button" className="linkish small muted" onClick={markDonated}>
            I've already donated
          </button>
        </div>
      </div>
    </div>,
  );
}
