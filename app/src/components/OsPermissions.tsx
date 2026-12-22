import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import type { PermissionCheck, PermissionGroup, PermissionGroupKind, PermissionState } from "../types";

const STATE_LABELS: Record<PermissionState, string> = {
  ok: "Allowed",
  blocked: "Blocked",
  unknown: "Check",
  not_needed: "Not needed",
};

const KIND_LABELS: Record<PermissionGroupKind, string> = {
  app: "Desktop app",
  launch_agent: "Launch Agent",
  launch_daemon: "Launch Daemon",
  windows_service: "Windows Service",
  systemd_unit: "systemd Unit",
};

function groupStatusText(group: PermissionGroup): string {
  if (!group.installed) return "Not installed";
  if (group.running === true) return "Running";
  if (group.running === false) return "Installed · not running";
  return "Installed";
}

export default function OsPermissions() {
  const [groups, setGroups] = useState<PermissionGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.osPermissions();
      setGroups(data);
    } catch (e) {
      setError(String(e).replace(/^\w*Error:\s*/, ""));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openSettings = async (check: PermissionCheck) => {
    setOpenError(null);
    setOpeningId(check.id);
    try {
      await api.osOpenSettings(check.id);
    } catch (e) {
      setOpenError(`Couldn't open settings for ${check.label}: ${String(e).replace(/^\w*Error:\s*/, "")}`);
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <div className="os-perm">
      <div className="os-perm-bar">
        <button className="btn" onClick={() => void load()} disabled={loading}>
          {loading ? "Checking…" : "Check again"}
        </button>
      </div>

      {error && <div className="notice error">{error}</div>}
      {openError && <div className="notice error">{openError}</div>}

      {!loading && !error && groups.length === 0 && (
        <div className="notice">No permission checks are available for this computer.</div>
      )}

      {groups.map((group) => (
        <section key={group.id} className="card os-perm-group" aria-label={group.label}>
          <div className="os-perm-group-head">
            <div className="os-perm-group-title">
              <h2>{group.label}</h2>
              <span className="tag">{KIND_LABELS[group.kind] ?? group.kind}</span>
            </div>
            <span className={`os-perm-status ${group.running ? "running" : ""}`}>
              {groupStatusText(group)}
            </span>
          </div>

          <div className="os-perm-list">
            {group.checks.map((check) => (
              <div key={check.id} className={`os-perm-row state-${check.state}`}>
                <div className="os-perm-row-main">
                  <div className="os-perm-row-head">
                    <span
                      className={`os-perm-dot state-${check.state}`}
                      aria-hidden="true"
                    />
                    <span className="os-perm-label">{check.label}</span>
                    <span className={`os-perm-state state-${check.state}`}>
                      {STATE_LABELS[check.state]}
                    </span>
                  </div>
                  <p className="os-perm-detail">{check.detail}</p>
                  {check.fix && <p className="os-perm-fix small">{check.fix}</p>}
                </div>

                {check.settings_url && (
                  <div className="os-perm-row-action">
                    <button
                      className="btn small"
                      onClick={() => void openSettings(check)}
                      disabled={openingId === check.id}
                    >
                      {openingId === check.id ? "Opening…" : "Open settings"}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
