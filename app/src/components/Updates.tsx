import { useCallback, useEffect, useState } from "react";
import { api, inDemo } from "../api";
import MarkdownView from "../markdown";
import { showWhen } from "../time";
import type { UpdateStatus } from "../types";
import { useWorkshop } from "../workshop";
import CloseX from "./CloseX";
import { portal } from "./portal";

const DOWNLOAD_PAGE = "https://spoolbook.net/download";

const plain = (e: unknown) => String(e).replace(/^\w*Error:\s*/, "");

/** This computer's update status, read again as it changes. */
function useUpdate(): [UpdateStatus | null, (s: UpdateStatus) => void] {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const working = !!status && status.phase !== "idle";
  useEffect(() => {
    let alive = true;
    const read = () =>
      api
        .updateStatus()
        .then((s) => alive && setStatus(s))
        .catch(() => {});
    read();
    const t = setInterval(read, working ? 500 : 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [working]);
  return [status, setStatus];
}

/** In the sidebar, only when there's a new version you haven't skipped. */
export function UpdateButton() {
  if (inDemo) return null;
  return <UpdateButtonInner />;
}

function UpdateButtonInner() {
  const [status, setStatus] = useUpdate();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  if (!status?.available) return null;
  return (
    <>
      {!status.skipped && (
        <button className="update-btn" onClick={() => setOpen(true)}>
          <b>SpoolBook {status.available.version}</b> is out
        </button>
      )}
      {open && <UpdateDialog status={status} onStatus={setStatus} onClose={close} />}
    </>
  );
}

function UpdateDialog(props: { status: UpdateStatus; onStatus: (s: UpdateStatus) => void; onClose: () => void }) {
  const { status, onStatus, onClose } = props;
  const ws = useWorkshop();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const v = status.available;
  if (!v) return null;
  const working = starting || status.phase === "downloading" || status.phase === "installing";

  const install = async () => {
    setError(null);
    setStarting(true);
    try {
      const done = api.updateInstall(v.version);
      onStatus({ ...status, phase: "downloading", downloaded: 0, total: null });
      await done;
      // SpoolBook restarts now, so the dialog stays as it is.
    } catch (e) {
      setError(plain(e));
      setStarting(false);
      api.updateStatus().then(onStatus).catch(() => {});
    }
  };
  const skip = async () => {
    try {
      onStatus(await api.updateSet({ skip: v.version }));
      onClose();
    } catch (e) {
      setError(plain(e));
    }
  };

  const mb = (n: number) => `${Math.round(n / 1e6)} MB`;
  const step =
    status.phase === "installing"
      ? "Installing. SpoolBook restarts by itself."
      : status.downloaded > 0
        ? `Downloading: ${mb(status.downloaded)}${status.total ? ` of ${mb(status.total)}` : ""}`
        : "Checking that no print is running…";

  return portal(
    <div className="overlay center" onClick={working ? undefined : onClose}>
      <div className="modal" role="dialog" aria-labelledby="update-title" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
        {!working && <CloseX />}
        <h2 id="update-title">SpoolBook {v.version} is out</h2>
        <div className="small muted">
          You have {status.current}.{v.date ? ` Released: ${showWhen(v.date)}.` : ""}
        </div>
        <div className="update-notes">
          <MarkdownView source={v.notes || "No notes for this version."} ws={ws} artifacts={[]} noLinks />
        </div>
        {status.way === "itself" && !working && (
          <div className="small muted" style={{ marginBottom: 8 }}>SpoolBook closes and opens again. Phones and Familiars connected to this computer lose it for a minute.</div>
        )}
        {status.way === "package" && status.apt && (
          <div className="small">
            Update it with your other Linux software, or run <code>sudo apt update &amp;&amp; sudo apt install spool-book</code>
          </div>
        )}
        {status.way === "package" && !status.apt && <div className="small">Download the new package, or set up apt once so SpoolBook updates with your other software.</div>}
        {status.way === "manual" && <div className="small">This copy can't update itself. Download the new version instead.</div>}
        {working && (
          <div role="status">
            <progress className="update-progress" value={status.phase === "installing" ? 1 : status.total ? status.downloaded / status.total : undefined} />
            <div className="small muted">{step}</div>
          </div>
        )}
        {error && !working && <div className="notice error" role="alert">{error}</div>}
        <div className="modal-foot" style={{ flexWrap: "wrap" }}>
          <button className="btn ghost" onClick={skip} disabled={working}>
            Skip this version
          </button>
          <button className="btn" onClick={onClose} disabled={working}>
            Later
          </button>
          {status.way === "itself" ? (
            <button className="btn primary" onClick={install} disabled={working}>
              {working ? "Updating…" : "Update and restart"}
            </button>
          ) : (
            !status.apt && (
              <a className="btn primary" href={status.way === "package" ? `${DOWNLOAD_PAGE}#apt` : DOWNLOAD_PAGE} target="_blank" rel="noopener noreferrer">
                Download page…
              </a>
            )
          )}
        </div>
      </div>
    </div>,
  );
}

/** Device Settings › Updates and About. */
export function UpdateSettings() {
  if (inDemo) {
    return (
      <>
        <h2>Updates</h2>
        <p className="muted small">Not in the demo.</p>
      </>
    );
  }
  return <UpdateSettingsInner />;
}

function UpdateSettingsInner() {
  const [status, setStatus] = useUpdate();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  if (!status) return null;

  const run = async (what: () => Promise<UpdateStatus>) => {
    setError(null);
    try {
      setStatus(await what());
    } catch (e) {
      setError(plain(e));
    }
  };
  const checkNow = async () => {
    setAsking(true);
    // Asking again also brings back a version you skipped.
    await run(async () => {
      if (status.skipped) await api.updateSet({ skip: "" });
      return api.updateCheck();
    });
    setAsking(false);
  };

  const v = status.available;
  const problem = error ?? status.error;
  return (
    <>
      <h2>Updates</h2>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <b>SpoolBook {status.current}</b>
          <div className="small muted">
            {v ? `${v.version} is out${status.skipped ? " (you skipped it)" : ""}.` : status.last_checked ? "This was the newest version when last checked." : "Not checked yet."}
            {status.last_checked ? ` Checked ${showWhen(status.last_checked)}.` : ""}
          </div>
        </div>
        {v && (
          <button className="btn small primary" onClick={() => setOpen(true)}>
            See what's new
          </button>
        )}
        <button className="btn small" onClick={checkNow} disabled={asking || status.phase !== "idle"}>
          {asking || status.phase === "checking" ? "Checking…" : "Check now"}
        </button>
      </div>
      {problem && <div className="notice error" role="alert" style={{ marginTop: 8 }}>{problem}</div>}
      <label className="check" style={{ marginTop: 12, display: "block" }}>
        <input type="checkbox" checked={status.auto} onChange={(e) => void run(() => api.updateSet({ auto: e.target.checked }))} />
        Check for new versions once a day
      </label>
      <div className="small muted" style={{ marginTop: 4 }}>
        Asks GitHub which version is newest. Nothing about you or your library is sent. Nothing installs until you say so, and only downloads signed by SpoolBook are accepted.
      </div>
      {open && <UpdateDialog status={status} onStatus={setStatus} onClose={() => setOpen(false)} />}
    </>
  );
}
